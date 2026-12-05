import { test } from "node:test";
import assert from "node:assert/strict";
import type { Outcome, Quote, QuoteInput, Swap, SwapClient } from "@arkade-os/swap";
import { payLightning, quoteLightning, receiveLightning } from "./lightning.ts";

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

function quotingClient(legs: { give: bigint; take: bigint; fee: bigint }) {
  const { client, emit } = fakeClient();
  const asked: QuoteInput[] = [], accepted: Quote[] = [];
  const quote = {
    id: "q", give: { amount: legs.give }, take: { amount: legs.take }, fee: { amount: legs.fee },
    market: { kind: "card", solver: "Example solver" },
  } as unknown as Quote;
  Object.assign(client, {
    quote: async (input: QuoteInput) => (asked.push(input), quote),
    accept: async (q: Quote) => (accepted.push(q), { id: "p", fee: { amount: legs.fee } } as unknown as Swap),
  });
  return { client, emit, asked, accepted, quote };
}

test("a quote names its solver and shows what the invoice gets, the fee and what leaves the wallet before acceptance", async () => {
  const c = quotingClient({ give: 5_051n, take: 5_000n, fee: 51n });
  const q = await quoteLightning(c.client, " lnbcrt50u1fake ");
  assert.deepEqual([q.amount, q.fee, q.total], [5_000n, 51n, 5_051n]);
  assert.deepEqual(c.asked, [{ to: "lnbcrt50u1fake" }]);
  assert.equal(c.accepted.length, 0);
  const paying = await q.accept();
  assert.deepEqual(c.accepted, [c.quote]);
  c.emit("p", "paid");
  assert.equal((await paying.settled).id, "p");
  assert.equal(q.solver, "Example solver");
});

test("a quote whose total is not the amount plus the fee is refused, and so is what is not an invoice", async () => {
  await assert.rejects(quoteLightning(quotingClient({ give: 5_100n, take: 5_000n, fee: 51n }).client, "lnbcrt1fake"), /takes 5100 sat for 5000 sat plus a fee of 51 sat/);
  const c = quotingClient({ give: 1n, take: 1n, fee: 0n });
  await assert.rejects(quoteLightning(c.client, "tark1qq"), /not a Lightning invoice/);
  assert.equal(c.asked.length, 0);
});
