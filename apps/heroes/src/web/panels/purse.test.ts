import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { purseFunding, withdraw } from "../../world/actions.ts";
import { p2tr } from "../../world/address.ts";
import { CARRIER, PURSE_CAP, eggSheet, eggState, serialOf } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { amountOf, anyClaimed, depositRefusal, fundCoins, roomRefusal, withdrawRefusal } from "./purse.ts";

const KEY = new Uint8Array(32).fill(3);
const FUND = p2tr(new Uint8Array(32).fill(9));
const world = {
  manifest: { operator: "http://operator" }, hero: () => ({}), heroScript: () => p2tr(new Uint8Array(32).fill(4)),
  fund: () => ({ address: "fund", pkScript: FUND }),
} as unknown as World;

function hero(value: bigint): Hero {
  const serial = serialOf(0n, 1n);
  return {
    serial, slot: 0, sheet: eggSheet(serial, KEY, KEY), state: { ...eggState(serial, 0n), mode: Mode.IDLE },
    coin: { txid: "aa".repeat(32), vout: 0, value: Number(value), script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [], commitmentTxids: [] },
  };
}

const throws = (fn: () => unknown) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

test("the page refuses before signing exactly the amounts the builders refuse", () => {
  const top = CARRIER + PURSE_CAP;
  for (const value of [CARRIER, 2n * CARRIER - 1n, 2n * CARRIER, 1_330n, top - 1_000n, top]) {
    const h = hero(value), purse = value - CARRIER;
    for (const amount of [0n, CARRIER - 1n, CARRIER, CARRIER + 1n, purse - 1n, purse, purse + 1n, top - value, top - value + 1n]) {
      if (amount < 0n) continue;
      const out = { amount, toProgram: KEY, notAfter: 9n, sig: new Uint8Array(64) };
      assert.equal(withdrawRefusal(h, amount) !== null, throws(() => withdraw(world, h, out)), `withdraw ${amount} from ${value}`);
      assert.equal(roomRefusal(h, amount) !== null, throws(() => purseFunding(world, h, amount)), `deposit ${amount} into ${value}`);
    }
  }
});

test("each refusal says what stops it, and a deposit also needs the carrier and the balance", () => {
  assert.equal(depositRefusal(hero(CARRIER), 329n, 50_000), "A deposit is at least 330 sat.");
  assert.equal(depositRefusal(hero(CARRIER + 999_000n), 1_001n, 50_000), "A purse holds at most 1,000,000 sat. This one has room for 1,000 sat more.");
  assert.equal(depositRefusal(hero(CARRIER), 1_000n, 999), "Your balance does not cover it.");
  assert.equal(depositRefusal(hero(CARRIER), 1_000n, 1_000), null);
  assert.equal(depositRefusal(hero(CARRIER), 1_000n, null), null, "an unread balance is the wallet's to refuse");
  assert.equal(withdrawRefusal(hero(1_330n), 329n), "A withdrawal is at least 330 sat.");
  assert.equal(withdrawRefusal(hero(830n), 501n), "This purse holds 500 sat.");
  assert.equal(withdrawRefusal(hero(830n), 500n), null);
});

test("an amount is whole sats, with commas and spaces allowed", () => {
  for (const [typed, sats] of [["1000", 1_000n], ["1,000", 1_000n], [" 1 000 ", 1_000n], ["0", 0n]] as const) assert.equal(amountOf(typed), sats, typed);
  for (const typed of ["", "1.5", "-5", "1e3", "ten", "0x10"]) assert.equal(amountOf(typed), undefined, typed);
});

interface Listed { readonly txid: string; readonly script?: Uint8Array; readonly isSpent?: boolean; readonly arkTxid?: string }

function serve(t: TestContext, coins: readonly Listed[] | number) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    if (typeof coins === "number") return new Response("down", { status: coins });
    return Response.json({ vtxos: coins.map((c) => ({
      outpoint: { txid: c.txid, vout: 0 }, amount: "700", script: hex.encode(c.script ?? FUND), isSpent: c.isSpent ?? false, arkTxid: c.arkTxid,
    })) });
  });
  t.mock.method(console, "warn", () => {});
  return asked;
}

const waiting = { txid: "01".repeat(32) };
const spent = { txid: "02".repeat(32), isSpent: true };
const claimed = { txid: "03".repeat(32), arkTxid: "ff".repeat(32) };
const elsewhere = { txid: "04".repeat(32), script: p2tr(new Uint8Array(32).fill(8)) };

test("the Fund-coin listing keeps the payments no deposit or take-back has spent or claimed", async (t) => {
  const asked = serve(t, [waiting, spent, claimed, elsewhere]);
  assert.deepEqual((await fundCoins(world, KEY)).map((c) => c.txid), [waiting.txid]);
  assert.match(asked[0]!, new RegExp(`scripts=${hex.encode(FUND)}&spendableOnly=true`));
});

test("a failed Fund-coin read throws, so the panel never shows it as an empty list", async (t) => {
  serve(t, 503);
  await assert.rejects(fundCoins(world, KEY), /HTTP 503/);
});

test("a submit that threw counts as sent only when the ledger shows an input spent or claimed", async (t) => {
  serve(t, [waiting, spent, claimed]);
  assert.equal(await anyClaimed(world, [{ ...waiting, vout: 0 }], 0), false);
  assert.equal(await anyClaimed(world, [{ ...waiting, vout: 0 }, { ...spent, vout: 0 }], 0), true);
  assert.equal(await anyClaimed(world, [{ ...claimed, vout: 0 }], 0), true);
});

test("a claim the indexer lists a moment late still counts as sent", async (t) => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ vtxos: [{
    outpoint: { txid: waiting.txid, vout: 0 }, amount: "700", script: hex.encode(FUND), isSpent: false, arkTxid: ++reads > 2 ? "ff".repeat(32) : undefined,
  }] }));
  assert.equal(await anyClaimed(world, [{ ...waiting, vout: 0 }]), true);
  assert.equal(reads, 3);
});
