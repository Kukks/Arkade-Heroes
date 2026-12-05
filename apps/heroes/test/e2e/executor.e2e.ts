import { test, after } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { ArkAddress, RestExecutorProvider } from "@arkade-os/sdk";
import { issueTrophy } from "../../src/world/genesis.ts";
import { coinsAt, type Coin } from "../../src/world/ledger.ts";
import { MAX_FEE, renewWhileAway } from "../../src/web/wallet.ts";
import { evidence, executorUrl, fundedWallet, keyWallet, saveEvidence, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const skip = executorUrl ? false : "HEROES_E2E_EXECUTOR is not set";
const SATS = 1_000, UNITS = 21n;
// The twin's coin comes due LEAD seconds after it lands; the executor gets LATE seconds past that.
const LEAD = 180, LATE = 900;
const key = crypto.getRandomValues(new Uint8Array(32));
const now = () => Math.floor(Date.now() / 1000);
const at = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;
const scriptOf = (address: string) => hex.encode(ArkAddress.decode(address).pkScript);
const open = () => keyWallet(key, { executorProvider: new RestExecutorProvider(executorUrl!) });

interface Watched { outpoint: string; amount: string; status: string; expiresAt?: string; due?: string; spentBy?: string }
interface Delegation { delegation: { status: string; inputs: { address: string }[] }; coins?: Watched[] }
const delegation = async (address: string) => (await (await fetch(`${executorUrl}/v1/delegation?address=${address}`)).json()) as Delegation;

let window: number, payerAddress: string, assetId: string, twin: string, own: string, funded: Coin, watched: Watched, renewed: Coin;
let reopened: FundedWallet | undefined;

after(async () => {
  if (!executorUrl) return;
  // Leave nothing at the twin for the executor to keep renewing after this run.
  try {
    const wallet = reopened ?? await open();
    if (!reopened && twin) await renewWhileAway(wallet, executorUrl, window);
    const left = twin ? await coinsAt(stack.arkdUrl, [scriptOf(twin)], true) : [];
    const sats = left.reduce((s, c) => s + c.value, 0), units = left.flatMap((c) => c.assets).reduce((s, a) => s + BigInt(a.amount), 0n);
    if (sats) evidence.drained = await wallet.send({ recipients: [{ address: payerAddress, amount: sats, ...(units ? { assets: [{ assetId, amount: units }] } : {}) }] });
    await wallet.dispose();
  } catch (e) {
    evidence.drainFailed = String(e);
  }
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  setTimeout(() => process.exit(), 5_000);
});

test("a wallet registered with the executor receives at a twin the executor watches, not at its own address", { skip }, async () => {
  const payer = await fundedWallet(3 * SATS);
  payerAddress = await payer.getAddress();
  assetId = await issueTrophy(stack.arkdUrl, payer, UNITS);
  const paid = await coinsAt(stack.arkdUrl, [scriptOf(payerAddress)], true);
  window = Math.min(...paid.map((c) => c.expiresAt!)) - now() - LEAD;
  const wallet = await open();
  const served = (await (await fetch(`${stack.arkdUrl}/v1/info`)).json()) as Record<string, unknown>;
  evidence.lifetime = { servedFields: Object.keys(served), served: served.vtxoTreeExpiry ?? null, sdk: String((await wallet.getOperatorInfo()).vtxoTreeExpiry), window };
  assert.deepEqual(await renewWhileAway(wallet, executorUrl!, window), { state: "on", host: new URL(executorUrl!).host });
  [twin, own] = [await wallet.getAddress(), await wallet.getOwnAddress()];
  assert.notEqual(twin, own);
  const d = await delegation(twin);
  evidence.registered = { twin, own, window, maxFee: MAX_FEE, delegation: d.delegation };
  assert.equal(d.delegation.status, "active");
  assert.deepEqual(d.delegation.inputs.map((i) => i.address), [twin]);
  await payer.send({ recipients: [{ address: twin, amount: SATS, assets: [{ assetId, amount: UNITS }] }] });
  await payer.dispose();
  await wallet.dispose();
});

test("with no wallet open, the twin's coin is the executor's to renew", { skip }, async () => {
  funded = await waitFor("the payment at the twin", async () => (await coinsAt(stack.arkdUrl, [scriptOf(twin)], true))[0]);
  assert.equal(funded.value, SATS);
  assert.deepEqual(funded.assets, [{ assetId, amount: String(UNITS) }]);
  watched = await waitFor("the executor to list the coin", async () => (await delegation(twin)).coins?.find((c) => c.outpoint === at(funded)));
  evidence.funded = { coin: funded, watched, dueAfterFunding: Number(watched.due) - (funded.createdAt ?? 0) };
  assert.equal(watched.status, "present");
});

test("the executor renews it at the twin: the same script and asset, its value less at most maxFee, and a later expiry", { skip }, async () => {
  const due = Number(watched.due), end = (due + LATE) * 1000;
  const polls: unknown[] = [];
  evidence.renewal = { due, expiresAt: funded.expiresAt, polls };
  for (;;) {
    const coins = await coinsAt(stack.arkdUrl, [scriptOf(twin)], false);
    const view = await delegation(twin);
    polls.push({ t: now(), coins: coins.map((c) => [at(c), c.isSpent, c.expiresAt]), watched: view.coins?.map((c) => [c.outpoint, c.status, c.due, c.spentBy]) });
    const fresh = coins.find((c) => !c.isSpent && at(c) !== at(funded));
    if (coins.some((c) => at(c) === at(funded) && c.isSpent) && fresh) {
      renewed = fresh;
      evidence.renewal = { due, expiresAt: funded.expiresAt, renewedAt: now(), renewed, watched: view.coins, polls };
      break;
    }
    assert.ok(Date.now() < end, `the executor did not renew ${at(funded)} within ${LATE} s of its due time ${due}; the coin expires at ${funded.expiresAt}`);
    await sleep(10_000);
  }
  assert.equal(renewed.script, scriptOf(twin));
  assert.deepEqual(renewed.assets, funded.assets);
  assert.ok(renewed.value >= funded.value - MAX_FEE, `renewed value ${renewed.value} against ${funded.value} less ${MAX_FEE}`);
  assert.ok(renewed.expiresAt! > funded.expiresAt!, `renewed expiry ${renewed.expiresAt} after ${funded.expiresAt}`);
  assert.deepEqual(await coinsAt(stack.arkdUrl, [scriptOf(own)], false), [], "a wallet's own renewal of a twin's coin pays the own address; none did");
});

test("a wallet reopened from the key with nothing stored holds the renewed coin and still receives at the twin", { skip }, async () => {
  reopened = await open();
  assert.deepEqual(await renewWhileAway(reopened, executorUrl!, window), { state: "on", host: new URL(executorUrl!).host });
  assert.equal(await reopened.getAddress(), twin);
  assert.ok((await reopened.getWalletScripts()).includes(scriptOf(twin)), "the page's asset totals read the twin");
  const wallet = reopened;
  const balance = await waitFor("the reopened wallet's balance", async () => {
    const b = await wallet.getBalance();
    return b.availableAssets.length > 0 && b;
  });
  const held = await coinsAt(stack.arkdUrl, [scriptOf(twin)], true);
  evidence.reopened = { address: twin, balance, held };
  assert.equal(balance.total, held.reduce((s, c) => s + c.value, 0));
  assert.equal(balance.total, SATS);
  assert.deepEqual(balance.availableAssets, [{ assetId, amount: UNITS }], "the reopened wallet can spend the coin's asset");
});
