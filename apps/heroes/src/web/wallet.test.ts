import assert from "node:assert/strict";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, Wallet } from "@arkade-os/sdk";
import { encodeDestination, signCard } from "../world/card.ts";
import { handleMethod, resolveHandle } from "../world/handles.ts";
import type { Manifest } from "../world/manifest.ts";
import {
  addressOf, assetLabel, assetTotals, isHandle, keyTail, newPhrase, normalPhrase, openPlayer, pinCheck, pinKey, pinnedSolver, pins, storePhrase, storedPhrase,
} from "./wallet.ts";

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });

const A = newPhrase(), B = newPhrase();
const net = { operator: "http://operator.test", explorer: "http://explorer.test", mainnet: false, renewWindow: 43_200 };

type Config = Parameters<typeof Wallet.create>[0];
function captureCreate(t: import("node:test").TestContext): { config?: Config } {
  const seen: { config?: Config } = {};
  const address = new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), "tark").encode();
  t.mock.method(Wallet, "create", async (config: Config) => {
    seen.config = config;
    return { identity: config.identity, getAddress: async () => address };
  });
  return seen;
}

test("a browser keeps the first phrase entered in it, whatever a later tab enters", () => {
  store.clear();
  storePhrase(A);
  storePhrase(B);
  assert.equal(storedPhrase(), normalPhrase(A));
});

test("the open wallet holds its own phrase, not what storage says later", async (t) => {
  captureCreate(t);
  store.clear();
  const player = await openPlayer(` ${A.toUpperCase()} `, net);
  store.set("heroes.phrase", B);
  assert.equal((player as { phrase?: string }).phrase, normalPhrase(A));
});

test("the wallet renews its own coins inside the world's renewal window and sweeps no boarding input", async (t) => {
  const seen = captureCreate(t);
  await openPlayer(A, net);
  assert.deepEqual(seen.config?.settlement, { vtxoThreshold: 43_200, boardingUtxoSweep: false });
  assert.equal(seen.config && "settlementConfig" in seen.config, false);
});

test("addressOf pays the program on the manifest's signer, with the network's prefix", () => {
  const signer = "02" + "ab".repeat(32), program = new Uint8Array(32).fill(5);
  const at = (network: string) => addressOf({ manifest: { signer, network } as Manifest }, program);
  const a = ArkAddress.decode(at("regtest"));
  assert.equal(hex.encode(a.serverPubKey), "ab".repeat(32));
  assert.equal(hex.encode(a.vtxoTaprootKey), hex.encode(program));
  assert.match(at("regtest"), /^tark1/);
  assert.match(at("bitcoin"), /^ark1/);
});

test("Lightning is hidden unless the build pins both the solver's URL and its card", () => {
  const card = { name: "s", discovery_pubkey: "00", transports: {}, markets: [] };
  assert.equal(pinnedSolver({}), undefined);
  assert.equal(pinnedSolver({ VITE_SOLVER: "http://solver.test" }), undefined);
  assert.equal(pinnedSolver({ VITE_SOLVER_CARD: JSON.stringify(card) }), undefined);
  assert.deepEqual(pinnedSolver({ VITE_SOLVER: "http://solver.test", VITE_SOLVER_CARD: JSON.stringify(card) }), { url: "http://solver.test", card });
});

test("a first key asks for a check, the same key proceeds, a changed key blocks; pins outlive the page", () => {
  store.clear();
  const destination = { key: new Uint8Array(32).fill(0xcd), program: new Uint8Array(32), card: new Uint8Array(64) };
  const at = (pin: "new" | "same" | "changed") => pinCheck({ handle: "alice@x.test", pin, destination });
  assert.deepEqual(at("new"), { line: "First time to alice@x.test: its key ends …cdcdcdcd. Check it with them." });
  assert.deepEqual(at("same"), { line: "alice@x.test names the same key as before, ending …cdcdcdcd." });
  assert.deepEqual(at("changed"), { blocked: "The key behind alice@x.test changed. Nothing was sent; ask them whether they changed it." });
  pins.set("alice@x.test", "cd".repeat(32));
  assert.equal(pins.get("alice@x.test"), null, "a lookup never pins");
  pinKey({ handle: "alice@x.test", destination });
  assert.equal(store.get("heroes.pin.alice@x.test"), "cd".repeat(32));
  assert.equal(pins.get("alice@x.test"), "cd".repeat(32));
  assert.equal(pins.get("bob@x.test"), null);
});

test("a cancelled first send leaves no pin, so the next lookup still reads first time; a confirmed one reads same", async () => {
  store.clear();
  const world = { worldId: new Uint8Array(32).fill(7) }, type = handleMethod(world.worldId);
  const priv = new Uint8Array(32).fill(1), program = new Uint8Array(32).fill(9);
  const destination = { key: schnorr.getPublicKey(priv), program, card: await signCard(world.worldId, program, async (m) => schnorr.sign(m, priv)) };
  const directory = async (url: string) => {
    const option = new URL(url).searchParams.get("paymentOption");
    return new Response(JSON.stringify(new URL(url).pathname === "/cb"
      ? { status: "OK", paymentOption: option, paymentDestination: option === "arkade" ? "tark1alice" : encodeDestination(destination) }
      : { tag: "payRequest", callback: "https://x.test/cb", minSendable: 1000, maxSendable: 1e9, metadata: "[]",
        paymentOptions: [{ id: "arkade", type: "arkade" }, { id: `registered:${type}`, type }] }), { headers: { "content-type": "application/json" } });
  };
  const lookUp = async () => pinCheck(await resolveHandle(world, "alice@x.test", pins, directory));
  const first = { line: `First time to alice@x.test: its key ends ${keyTail(destination.key)}. Check it with them.` };
  assert.deepEqual(await lookUp(), first);
  assert.deepEqual(await lookUp(), first);
  pinKey(await resolveHandle(world, "alice@x.test", pins, directory));
  assert.deepEqual(await lookUp(), { line: `alice@x.test names the same key as before, ending ${keyTail(destination.key)}.` });
});

test("a handle is one name, one @ and one domain; an address is not a handle", () => {
  assert.ok(isHandle(" alice@x.test "));
  for (const s of ["tark1qq", "alice@", "@x.test", "a@b@c", "al ice@x.test"]) assert.equal(isHandle(s), false, s);
});

test("assets are summed per asset across the wallet's coins, and the world's trophy is named", () => {
  const coin = (...assets: [string, string][]) => ({ assets: assets.map(([assetId, amount]) => ({ assetId, amount })) });
  assert.deepEqual(assetTotals([coin(["t", "3"]), coin(), coin(["t", "4"], ["u", "1"])]), new Map([["t", 7n], ["u", 1n]]));
  assert.deepEqual(assetTotals([]), new Map());
  const world = { manifest: { wilds: { trophy: "aa".repeat(34) } } as Manifest };
  assert.equal(assetLabel(world, "aa".repeat(34)), "TROPHY");
  assert.equal(assetLabel(world, "0123456789" + "bb".repeat(29)), "Asset 01234567…");
});
