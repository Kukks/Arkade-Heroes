import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, CSVMultisigTapscript, type Wallet } from "@arkade-os/sdk";
import { waitForGenesisFunds } from "../../tools/genesis-funding.ts";
import { CATALOG, STOCK, createWorld, fundStock, issueGear, planManifest, stockSats, type StockPlan } from "./genesis.ts";
import { openWorld, type Deps, type World } from "./world.ts";

test("a stock coin's default sats pay a carrier for every win its TROPHY can pay, each paying at least 3, and keep one", () => {
  assert.deepEqual([0n, 2n, 3n, 24n, 100n].map(stockSats), [330n, 330n, 660n, 2_970n, 11_220n]);
  assert.equal(STOCK.sats, stockSats(STOCK.trophy));
});

test("a stock plan below that is refused before the operator or the wallet is reached; one without sats takes it", async () => {
  const reached = new Proxy({}, { get: () => { throw new Error("reached the operator or the wallet"); } });
  const create = (stock: Partial<StockPlan>) => createWorld(reached as Deps, {
    operator: "http://operator", wallet: reached as Wallet, publisher: { key: new Uint8Array(32), sign: async () => new Uint8Array(64) },
    lanes: [], renewWindow: 43_200, stock,
  });
  await assert.rejects(fundStock(reached as World, reached as Wallet, { coins: 1, sats: 11_219n, trophy: 100n }),
    { name: "RangeError", message: /a coin with 100 TROPHY needs at least 11220 sats/ });
  await assert.rejects(create({ trophy: 200n, sats: 3_000n }), { name: "RangeError", message: /a coin with 200 TROPHY needs at least 22110 sats/ });
  await assert.rejects(create({ trophy: 200n }), /reached the operator or the wallet/);
});

test("a gear catalog of other than four kinds is refused before the operator or the wallet is reached", async () => {
  const reached = new Proxy({}, { get: () => { throw new Error("reached the operator or the wallet"); } });
  for (const kinds of [CATALOG.slice(1), [...CATALOG, CATALOG[0]!]]) {
    await assert.rejects(issueGear(reached as Deps, reached as Wallet, new Uint8Array(32), "ab".repeat(32) + "0000", kinds),
      { name: "RangeError", message: `gear: the Forge sells 4 kinds, not ${kinds.length}` });
  }
});

test("genesis funding gives the address and stops when the spendable balance is too low", async () => {
  const messages: string[] = [];
  const wallet = {
    getBoardingAddress: async () => "funding-address",
    getSpendableVtxos: async () => [{ value: 200 }],
    getBoardingUtxos: async () => [],
    settle: async () => assert.fail("no deposit to settle"),
  };
  await assert.rejects(waitForGenesisFunds(wallet, 42_440n, 0, (message) => messages.push(message)),
    /Genesis needs 42440 spendable sats, but the wallet holds 200\. Fund funding-address and retry\./);
  assert.deepEqual(messages, ["Genesis needs 42440 spendable sats. The boarding address is funding-address."]);
});

test("genesis funding settles a confirmed deposit and checks the resulting spendable balance", async () => {
  let settled = false;
  const wallet = {
    getBoardingAddress: async () => "funding-address",
    getSpendableVtxos: async () => settled ? [{ value: 42_440 }] : [],
    getBoardingUtxos: async () => [{ txid: "deposit", vout: 0, value: 42_440, status: { confirmed: true } }],
    settle: async () => { settled = true; return "settlement"; },
  };
  await waitForGenesisFunds(wallet, 42_440n, 1_000, () => undefined);
  assert.equal(settled, true);
});

const publisher = schnorr.getPublicKey(new Uint8Array(32).fill(7));
const signer = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(signer), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [signer] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const listingWorld = async () => openWorld(await planManifest(deps, "http://operator", "41".repeat(32), publisher,
  [], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }), deps);
const shortDuel = { id: "duel.2", kind: "duel", artifact: "duel", args: { poolWindow: 68_400, roundCap: 4 }, pool: { coins: 2, sats: 330n }, status: "open" } as const;
const untouchedWallet = new Proxy({}, { get: () => assert.fail("the wallet was reached") }) as Wallet;

test("a new open duel funds only its own script and appends its manifest entry", async (t) => {
  const { listModule } = await import("./genesis.ts");
  const world = await listingWorld();
  const txid = "34".repeat(32);
  type Recipient = { address: string; amount: number };
  const sends: (readonly Recipient[])[] = [];
  const wallet = { send: async ({ recipients }: { recipients: readonly Recipient[] }) => {
    sends.push(recipients);
    return txid;
  } } as unknown as Wallet;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const q = new URL(input).searchParams;
    const coins = sends.flatMap((recipients) => recipients.map((r, vout) => ({
      outpoint: { txid, vout }, script: hex.encode(ArkAddress.decode(r.address).pkScript), amount: String(r.amount),
    })));
    const vtxos = q.has("scripts") ? coins.filter((c) => q.getAll("scripts").includes(c.script))
      : coins.filter((c) => q.getAll("outpoints").includes(txid + ":" + c.outpoint.vout));
    return Response.json({ vtxos });
  });
  const manifest = await listModule(world, wallet, shortDuel);
  assert.deepEqual(manifest.modules?.slice(0, -1), world.manifest.modules);
  const entry = manifest.modules!.at(-1)!;
  assert.equal(entry.id, "duel.2");
  assert.equal(entry.args.roundCap, 4);
  assert.notEqual(entry.script, hex.encode(world.duel.pkScript));
  assert.deepEqual(sends.map((batch) => batch.map((r) => [hex.encode(ArkAddress.decode(r.address).pkScript), r.amount])),
    [[[entry.script, 330], [entry.script, 330]]]);
  assert.deepEqual(await listModule(world, wallet, shortDuel), manifest);
  assert.equal(sends.length, 1);
  await openWorld(manifest, deps);
});

test("a new closed module is listed without funding, and an existing id or script is refused before funding", async (t) => {
  const { listModule } = await import("./genesis.ts");
  const world = await listingWorld();
  t.mock.method(globalThis, "fetch", async () => assert.fail("the coin listing was reached"));
  const manifest = await listModule(world, untouchedWallet, { ...shortDuel, status: "closed" });
  assert.deepEqual(manifest.modules?.slice(0, -1), world.manifest.modules);
  assert.equal(manifest.modules?.at(-1)?.status, "closed");
  await assert.rejects(listModule(world, untouchedWallet, { ...shortDuel, id: "duel.1" }), /duel\.1: already listed/);
  const again = await openWorld(manifest, deps);
  await assert.rejects(listModule(again, untouchedWallet, { ...shortDuel, id: "duel.3" }), /duel\.3: the script of duel\.2/);
});
