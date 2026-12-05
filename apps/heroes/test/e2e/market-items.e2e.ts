import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { api } from "../../src/server/api.ts";
import { openItems } from "../../src/server/items.ts";
import { openOffers } from "../../src/server/offers.ts";
import { p2tr } from "../../src/world/address.ts";
import { issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import { NO_ASSET, cancelItemOffer, fillItems, itemFunding, itemOffer, itemTermsJson, mirror, type ItemCoin, type ItemTerms } from "../../src/world/items.ts";
import { CARRIER } from "../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, coinsAt } from "../../src/world/ledger.ts";
import { spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const PRICE = 2_000n;
const UNITS = 3n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `market-items-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

const makerOf = async (wallet: FundedWallet) => ({ key: schnorr.getPublicKey(wallet.privateKey), program: ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2) });

async function funded(wallet: FundedWallet, terms: ItemTerms, value: bigint): Promise<ItemCoin> {
  const f = itemFunding(world, terms, value);
  const txid = await wallet.send({ address: f.address, amount: Number(f.amount), ...(f.assets.length > 0 ? { assets: f.assets } : {}) });
  const script = hex.encode(itemOffer(world, terms).pkScript);
  return { coin: await waitFor("the item offer coin", async () => (await coinsAt(url, [script], true)).find((c) => c.txid === txid)), terms };
}

test("an ask filled by its mirror bid, a short payment refused at its statement, and a cancel returning the units", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: pub, price: 10_000n };
  const genesis = await issueGenesis(deps, publisher, pub, [plan]);
  const seller = await fundedWallet(10_000), buyer = await fundedWallet(10_000);
  // The server lists only this world's items and TROPHY, so the seller trades the world's TROPHY.
  const item = await issueTrophy(url, seller, 10n);
  world = await openWorld(await planManifest(deps, url, genesis, pub, [plan], RENEW_WINDOW, { trophy: item, stockWindow: RENEW_WINDOW + 2 * MAX_HUNT }), deps);
  const { maxTxWeight } = await world.operator.getInfo();
  const s = await makerOf(seller), b = await makerOf(buyer);
  const ask: ItemTerms = { giveAsset: item, giveAmount: UNITS, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: PRICE, makerKey: s.key, makerProgram: s.program, notAfter: now() + 3_600n };
  const listed = await funded(seller, ask, CARRIER);
  record("world", { genesis, maxTxWeight, item, ask: itemTermsJson(ask), askCoin: listed.coin });

  const db = new DatabaseSync(":memory:");
  const app = api(world, openOffers(":memory:"), { blockers: () => [], heroes: () => new Map(), stale: () => false }, undefined, undefined, openItems(db));
  const registered = await app.request("/api/items", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...itemTermsJson(ask), address: itemOffer(world, ask).address }),
  });
  const open = ((await (await app.request("/api/items")).json()) as { items: { txid: string; vout: string; value: string }[] }).items;
  record("registration", { status: registered.status, body: await registered.json(), open });
  assert.equal(registered.status, 200);
  assert.deepEqual(open.map((o) => [o.txid, o.vout, o.value]), [[listed.coin.txid, String(listed.coin.vout), String(listed.coin.value)]]);

  const m = mirror(ask, BigInt(listed.coin.value), { key: b.key, program: b.program, notAfter: now() + 3_600n });
  const bid = await funded(buyer, m.terms, m.value);
  const fill = fillItems(world, listed, bid);
  const [toSeller, toBuyer] = fill.spec.outputs;
  const short = { ...fill.spec, outputs: [{ ...toSeller!, amount: toSeller!.amount - 1n }, { ...toBuyer!, amount: toBuyer!.amount + 1n }] };
  const art = compile("item_offer", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  await refused("the seller paid one sat short", spend(world, fill.legs, short), { art, c: fill.legs[0]!.contract, fn: "fill" }, "the sats asked for",
    [listed.coin, bid.coin], (r) => record("refused: the seller paid one sat short", r));

  const sent = await spend(world, fill.legs, fill.spec);
  const [paid, received] = [await coin(url, sent.arkTxid, 0), await coin(url, sent.arkTxid, 1)];
  const filled = { request: weighed(sent.request.arkTx), final: weighed(sent.finalArkTx), maxTxWeight };
  record("fill", { arkTxid: sent.arkTxid, bid: itemTermsJson(m.terms), bidCoin: bid.coin, paid, received, weight: filled });
  assert.deepEqual([paid.script, paid.value, paid.assets], [hex.encode(p2tr(s.program)), Number(PRICE), []]);
  assert.deepEqual([received.script, received.value, assetsOf(received)], [hex.encode(p2tr(b.program)), Number(CARRIER), { [item]: UNITS }]);
  for (const c of [listed.coin, bid.coin]) assert.equal((await coinAt(url, c.txid, c.vout))?.isSpent, true);
  assert.ok(filled.final.weight < Number(maxTxWeight), `fill weighs ${filled.final.weight} of ${maxTxWeight}`);

  const kept = await funded(seller, { ...ask, notAfter: now() + 7_200n }, CARRIER);
  const cancel = cancelItemOffer(world, kept, keySigner(seller.privateKey));
  const back = await spend(world, cancel.legs, cancel.spec);
  const returned = await coin(url, back.arkTxid, 0);
  record("cancel", { arkTxid: back.arkTxid, coin: kept.coin, returned, weight: { request: weighed(back.request.arkTx), final: weighed(back.finalArkTx), maxTxWeight } });
  assert.deepEqual([returned.script, returned.value, assetsOf(returned)], [hex.encode(p2tr(s.program)), Number(CARRIER), { [item]: UNITS }]);
  assert.equal((await coinAt(url, kept.coin.txid, kept.coin.vout))?.isSpent, true);
});
