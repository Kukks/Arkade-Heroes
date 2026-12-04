import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, arkade } from "@arkade-os/sdk";
import type { AssetSwapRepository } from "@arkade-os/swap";
import { nodeSwapRepository } from "@arkade-os/swap/node";
import { Mode, Sheet, State, encode } from "@arkade/packet-state";
import riggedArtifact from "../artifacts/rigged.json" with { type: "json" };
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import { publishHandle, resolveHandle } from "../../src/world/handles.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, heroesOf, held, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { lightningClient, payLightning, receiveLightning } from "../../src/world/lightning.ts";
import { spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { openWorld, type Contract, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidence as env, evidenceDir, fundedWallet, runId, stack } from "./lib/env.ts";
import { emptyWallet, ln, lnurlFetch, lookupInvoice, makeInvoice, payInvoice } from "./lib/lightning.ts";

const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>([["solver", ln.solver.url], ["lnurl", ln.lnurl.baseUrl], ["httpLog", env.httpLog]]);
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `lightning-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

const wallet = await emptyWallet();
// The /node entry declares its own copy of the repository types; the object is the same interface.
const repository = nodeSwapRepository({ network: "regtest", path: join(evidenceDir, `lightning-swaps-${runId}.sqlite`) }) as unknown as AssetSwapRepository;
const client = lightningClient(wallet, repository, ln.solver);
const spendable = async () => BigInt((await wallet.getBalance()).available);
const directory = { baseUrl: ln.lnurl.baseUrl, fetch: lnurlFetch };
const username = `a-${runId.toLowerCase()}`;
const pins = new Map<string, string>();
let world: World;
let handle: string;
let aDest: Destination;

after(async () => {
  record("finishedAt", new Date().toISOString());
  await client[Symbol.asyncDispose]();
  setTimeout(() => process.exit(), 5_000);
});

test("1. receives 20,000 sats over Lightning: the second node pays, the balance rises by the invoice less the fee", async () => {
  const before = await spendable();
  const r = await receiveLightning(client, 20_000n);
  const [swap, payment] = await Promise.all([r.settled, payInvoice(r.invoice)]);
  const rise = (await spendable()) - before;
  record("receive", { invoice: r.invoice, fee: r.fee, swap: swap.id, outcome: swap.outcome, payment, before, rise });
  assert.equal(payment.status, "SUCCEEDED");
  assert.equal(rise, BigInt(payment.value_sat) - r.fee);
  assert.equal(rise, 20_000n);
});

test("2. the same wallet pays a 5,000-sat invoice of the second node, which settles; the balance falls by at most the amount plus the fee", async () => {
  const before = await spendable();
  const invoice = await makeInvoice(5_000, `heroes-${runId}`);
  const p = await payLightning(client, invoice.payment_request);
  const swap = await p.settled;
  const fall = before - (await spendable());
  const looked = await lookupInvoice(invoice.r_hash);
  record("pay", { invoice: invoice.payment_request, fee: p.fee, swap: swap.id, outcome: swap.outcome, state: looked.state, before, fall });
  assert.equal(looked.state, "SETTLED");
  assert.ok(fall >= 5_000n && fall <= 5_000n + p.fee, `fell by ${fall}`);
});

test("3. A publishes a handle; B resolves and pins it, gives A a hero by transfer; a second resolve is the same key", async () => {
  const { reserve, rigged } = await newWorld();
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  aDest = { key: await wallet.identity.xOnlyPublicKey(), program, card: await signCard(world.worldId, program, (m) => wallet.identity.signMessage(m, "schnorr")) };
  handle = await publishHandle(directory, wallet, world, username, aDest);
  assert.equal(handle, `${username}@${ln.lnurl.domain}`);

  const first = await resolveHandle(world, handle, pins, lnurlFetch);
  assert.equal(first.pin, "new");
  assert.deepEqual(first.destination, aDest);
  assert.equal(first.arkadeAddress, await wallet.getAddress());
  assert.equal(pins.get(handle), hex.encode(aDest.key));

  const b = key();
  const hero = await mintIdle(reserve, rigged, { key: b.pub, program: key().pub });
  const notAfter = now() + 3600n;
  const to = first.destination;
  const ownerSig = schnorr.sign(K.transferDigest({
    worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, newKey: to.key, newProgram: to.program, notAfter,
  }), b.priv);
  const t = A.transfer(world, hero, { to, notAfter, ownerSig });
  const { arkTxid } = await spend(world, t.legs, t.spec);
  await coin(url, arkTxid, 0);
  const roster = await heroesOf(world, aDest.key);
  record("handle", { handle, resolved: first, hero: hero.serial, transfer: arkTxid, roster: roster.map((h) => `${h.coin.txid}:${h.coin.vout}`) });
  assert.deepEqual(roster.map((h) => [h.serial, h.coin.txid]), [[hero.serial, arkTxid]]);

  assert.equal((await resolveHandle(world, handle, pins, lnurlFetch)).pin, "same");
});

test("4. a card signed by another key is refused; a handle re-pointed to another key reads changed and stays unpinned; an unknown handle is a clear error", async () => {
  const other = key();
  const forged = { ...aDest, card: await signCard(world.worldId, aDest.program, other.sign) };
  await publishHandle(directory, wallet, world, username, forged);
  await assert.rejects(resolveHandle(world, handle, pins, lnurlFetch), /payout card/);

  const moved = { key: other.pub, program: aDest.program, card: await signCard(world.worldId, aDest.program, other.sign) };
  await publishHandle(directory, wallet, world, username, moved);
  const changed = await resolveHandle(world, handle, pins, lnurlFetch);
  assert.equal(changed.pin, "changed");
  assert.deepEqual(changed.destination, moved);
  assert.equal(pins.get(handle), hex.encode(aDest.key));

  const unknown = `nobody-${runId.toLowerCase()}@${ln.lnurl.domain}`;
  await assert.rejects(resolveHandle(world, unknown, new Map(), lnurlFetch), /cannot resolve nobody-.*Unknown LN address/);
  record("refusals", { forged: "refused", changed: changed.pin, unknown });
});

test("5. every request of this run went to this machine", () => {
  const urls = readFileSync(env.httpLog as string, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { url: string }).url);
  assert.ok(urls.length > 0);
  assert.deepEqual(urls.filter((u) => !/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)), []);
});

const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv), sign: keySigner(priv) };
};

async function newWorld(): Promise<{ reserve: Coin; rigged: Contract }> {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const lanes = [0, 1].map(() => ({ seqSupply: 10n, gen0: 10n, treasury: pub, price: 10_000n }));
  const genesis = await issueGenesis(deps, publisher, pub, lanes);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  world = await openWorld(await planManifest(deps, url, genesis, pub, lanes, 43_200, { trophy, stockWindow: 43_200 + 2 * MAX_HUNT }), deps);
  assert.ok(arkade.isCompilerArtifact(riggedArtifact));
  const rigged = world.client.contract(arkade.programFromArtifact(riggedArtifact), {});
  const { legs, spec } = bindVault(world, await coin(url, genesis, 1), rigged.pkScript, keySigner(publisher.privateKey));
  return { reserve: await coin(url, (await spend(world, legs, spec)).arkTxid, 0), rigged };
}

/** The keyless test module mints an idle hero straight away: the transfer is what is under test, not the hatch. */
async function mintIdle(reserve: Coin, rigged: Contract, owner: { key: Uint8Array; program: Uint8Array }): Promise<Hero> {
  const serial = K.serialOf(1n, 0n);
  const value = 1_000n;
  const ids = world.assets;
  const { arkTxid } = await spend(world, [{ coin: reserve, contract: rigged, fn: "step" }], {
    outputs: [{ script: world.heroScript(serial), amount: value }, { script: world.lane(1n).pkScript, amount: BigInt(reserve.value) - value }],
    assets: [
      { assetId: ids.hero, inputs: [], outputs: [{ vout: 0, amount: serial }] },
      ...[ids.heroCtrl, ids.seq, ids.gen0].map((assetId) => ({
        assetId, inputs: [{ vin: 0, amount: held(reserve, assetId) }],
        outputs: [{ vout: 1, amount: held(reserve, assetId) - (assetId === ids.heroCtrl ? 0n : 1n) }],
      })),
    ],
    packets: {
      [Sheet.type]: encode(Sheet, K.eggSheet(serial, owner.key, owner.program)),
      [State.type]: encode(State, { ...K.eggState(serial, 0n), mode: Mode.IDLE }),
    },
  });
  return readHero(world, await coin(url, arkTxid, 0));
}
