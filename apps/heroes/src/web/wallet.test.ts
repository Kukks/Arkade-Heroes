import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, Wallet } from "@arkade-os/sdk";
import { p2tr } from "../world/address.ts";
import { encodeDestination, signCard } from "../world/card.ts";
import { handleMethod, resolveHandle } from "../world/handles.ts";
import type { Manifest } from "../world/manifest.ts";
import {
  addressOf, assetLabel, assetTotals, isHandle, keyTail, newPhrase, normalPhrase, openPlayer, pinCheck, pinKey, pinnedSolver, pinnedWorld, pins, storePhrase, storedPhrase, walletAssets,
  worldRefusal,
} from "./wallet.ts";

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });

const A = newPhrase(), B = newPhrase();
const net = { operator: "http://operator.test", explorer: "http://explorer.test", mainnet: false, renewWindow: 43_200 };

type Config = Parameters<typeof Wallet.create>[0];
const addressAt = (program: number) => new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(program), "tark").encode();
function captureCreate(t: import("node:test").TestContext): { config?: Config } {
  const seen: { config?: Config } = {};
  t.mock.method(Wallet, "create", async (config: Config) => {
    seen.config = config;
    return { identity: config.identity, getAddress: async () => addressAt(3), getOwnAddress: async () => addressAt(4) };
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

test("the player's program is the wallet's own address, not the address it receives at", async (t) => {
  captureCreate(t);
  assert.equal(hex.encode((await openPlayer(A, net)).program), "04".repeat(32));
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

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("a pinned page opens the /world.json whose SHA-256 is its pin, and refuses one changed byte naming both digests", async () => {
  const bytes = new TextEncoder().encode('{\n  "network": "regtest"\n}\n');
  const pin = pinnedWorld({ VITE_WORLD: sha256(bytes) });
  assert.equal(await worldRefusal(bytes, pin), undefined);
  const changed = bytes.slice();
  changed[5] = bytes[5]! ^ 1;
  assert.equal(await worldRefusal(changed, pin),
    `This page was built for the /world.json with SHA-256 ${sha256(bytes)}, but was served one with SHA-256 ${sha256(changed)}.`);
});

test("without VITE_WORLD the page hashes nothing and opens what it is served", async (t) => {
  const digest = t.mock.method(crypto.subtle, "digest");
  assert.equal(pinnedWorld({}), undefined);
  assert.equal(pinnedWorld({ VITE_WORLD: "" }), undefined);
  assert.equal(await worldRefusal(new Uint8Array([1, 2, 3]), undefined), undefined);
  assert.equal(digest.mock.callCount(), 0);
});

test("VITE_WORLD is read in lowercase without surrounding space; a value that is not 64 hex digits is refused", () => {
  const pin = "ab".repeat(32);
  assert.equal(pinnedWorld({ VITE_WORLD: pin.toUpperCase() }), pin);
  assert.equal(pinnedWorld({ VITE_WORLD: ` ${pin}\n` }), pin);
  for (const bad of [pin.slice(2), pin + "ab", "g" + pin.slice(1), `${pin}  world.json`, " "]) {
    assert.throws(() => pinnedWorld({ VITE_WORLD: bad }), { message: `This page was built with VITE_WORLD set to ${JSON.stringify(bad)}, which is not a SHA-256 in hex.` });
  }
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

test("the wallet's assets add up the coins at every script the wallet answers", async (t) => {
  const own = hex.encode(p2tr(new Uint8Array(32).fill(4))), twin = hex.encode(p2tr(new Uint8Array(32).fill(5)));
  const units = new Map([[own, "3"], [twin, "4"]]);
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json({
    vtxos: new URL(url).searchParams.getAll("scripts").map((script, vout) => ({
      outpoint: { txid: "01".repeat(32), vout }, amount: "330", script, assets: [{ assetId: "t", amount: units.get(script) }],
    })),
  }));
  const world = { manifest: { operator: "http://operator.test" } as Manifest };
  assert.deepEqual(await walletAssets(world, { getWalletScripts: async () => [own, twin] }), new Map([["t", 7n]]));
});
