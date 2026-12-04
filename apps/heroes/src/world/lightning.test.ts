import { test } from "node:test";
import assert from "node:assert/strict";
import type { Outcome, Swap, SwapClient } from "@arkade-os/swap";
import { payLightning, receiveLightning } from "./lightning.ts";

/** A client whose updates the test drives; like the real one, subscribing replays what already happened. */
function fakeClient(pay: "swap" | "payment" = "swap") {
  const seen: { swap: Swap; outcome: Outcome }[] = [];
  const listeners = new Set<(u: { swap: Swap; outcome: Outcome }) => void>();
  const swap = (id: string) => ({ id, fee: { amount: 7n }, artifact: { kind: "invoice", bolt11: "lnbcrt1fake" } }) as unknown as Swap;
  const client = {
    onUpdate(fn: (u: { swap: Swap; outcome: Outcome }) => void) {
      seen.forEach(fn);
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    receive: async () => swap("r"),
    pay: async () => (pay === "swap" ? { kind: "swap", swap: swap("p") } : { kind: "payment", txid: "00" }),
  } as unknown as SwapClient;
  const emit = (id: string, outcome: Outcome) => {
    seen.push({ swap: swap(id), outcome });
    listeners.forEach((fn) => fn({ swap: swap(id), outcome }));
  };
  return { client, emit, listeners };
}

test("a receive settles on its own swap's claim, not another swap's, and then stops listening", async () => {
  const { client, emit, listeners } = fakeClient();
  const r = await receiveLightning(client, 1_000n);
  assert.equal(r.invoice, "lnbcrt1fake");
  assert.equal(r.fee, 7n);
  emit("other", "refunded");
  emit("r", "funded");
  emit("r", "claimed");
  assert.equal((await r.settled).id, "r");
  assert.equal(listeners.size, 0);
});

test("a swap that already ended is read from the replay", async () => {
  const { client, emit, listeners } = fakeClient();
  emit("r", "claimed");
  assert.equal((await (await receiveLightning(client, 1_000n)).settled).id, "r");
  assert.equal(listeners.size, 0);
});

test("a pay that ends refunded rejects with the outcome", async () => {
  const { client, emit } = fakeClient();
  const p = await payLightning(client, "lnbcrt1fake");
  emit("p", "refunded");
  await assert.rejects(p.settled, /swap p ended refunded/);
});

test("pay refuses what is not an invoice, and an answer that is not a swap", async () => {
  await assert.rejects(payLightning(fakeClient().client, "tark1qq"), /not a Lightning invoice/);
  await assert.rejects(payLightning(fakeClient("payment").client, "lnbcrt1fake"), /expected a swap, got a payment/);
});
