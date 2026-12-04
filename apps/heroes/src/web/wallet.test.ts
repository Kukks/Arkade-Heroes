import assert from "node:assert/strict";
import { test } from "node:test";
import { ArkAddress, Wallet } from "@arkade-os/sdk";
import { newPhrase, normalPhrase, openPlayer, storePhrase, storedPhrase } from "./wallet.ts";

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
