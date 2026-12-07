// Lightning: A pays the second node's invoice once the fee is shown, then receives 2,000 sat over an invoice that node pays.
import assert from "node:assert/strict";
import type { Route } from "playwright-core";
import { ln, lookupInvoice, makeInvoice, payInvoice } from "../../e2e/lib/lightning.ts";
import { LONG, balance, text, waitFor, type Act } from "../kit.ts";

// Read by Vite when the kit starts it, after this module loads.
process.env.VITE_SOLVER = ln.solver.url;
process.env.VITE_SOLVER_CARD = JSON.stringify(ln.solver.card);

const num = (s: string) => Number(s.replace(/,/g, ""));

const act: Act = async (kit) => {
  delete process.env.VITE_SOLVER;
  delete process.env.VITE_SOLVER_CARD;
  const a = await kit.player("A");
  const { page } = a;
  // The solver's HTTP API sends no CORS headers, so a page on another origin cannot read its answers; the act adds the one header.
  await a.ctx.route(`${ln.solver.url}/**`, async (route: Route) => {
    const r = route.request();
    const res = await fetch(r.url(), { method: r.method(), headers: { "content-type": "application/json" }, body: r.postData() });
    await route.fulfill({
      status: res.status, body: Buffer.from(await res.arrayBuffer()),
      headers: { "content-type": res.headers.get("content-type") ?? "application/json", "access-control-allow-origin": new URL(kit.base).origin },
    });
  });
  await kit.fund(a, 10_000);

  // Paying first gives the second node the outbound sats to pay A back, so repeated runs do not drain it.
  const bill = await makeInvoice(3_000, `heroes-ln-act-${Date.now()}`);
  await page.getByLabel("Destination", { exact: true }).fill(`lightning:${bill.payment_request}`);
  assert.equal(await page.getByLabel("Amount in sats").count(), 0, "the invoice carries its amount");
  await page.getByRole("button", { name: "Review payment" }).click();
  const sheet = page.getByRole("dialog", { name: "Pay 3,000 sat over Lightning" });
  const terms = sheet.getByText(/^3,000 sat \+ fee ([\d,]+) sat = ([\d,]+) sat leaves your wallet\.$/);
  await terms.waitFor(LONG);
  await sheet.getByText(`Quote from ${ln.solver.card.name}.`, { exact: true }).waitFor(LONG);
  const [, payFee, total] = /fee ([\d,]+) sat = ([\d,]+) sat/.exec((await terms.textContent())!)!;
  assert.equal(num(total!), 3_000 + num(payFee!));
  await kit.shot(page, "ln-pay-sheet", false);
  const before = await balance(page);
  await sheet.getByRole("button", { name: `Pay ${total} sat` }).click();
  const outcome = page.getByText(/^(Paid\.|The payment did not go through)/);
  await outcome.waitFor(LONG);
  assert.equal(await outcome.textContent(), `Paid. ${total} sat left your wallet.`);
  assert.equal((await lookupInvoice(bill.r_hash)).state, "SETTLED");
  await waitFor(`A's balance to fall by ${total}`, async () => ((await balance(page)) === before - num(total!) ? true : undefined));

  const start = await balance(page);
  await page.getByRole("button", { name: "Lightning", exact: true }).click();
  const invoiceSwitch = page.getByRole("button", { name: "Create an invoice", exact: true });
  if (await invoiceSwitch.isVisible()) await invoiceSwitch.click();
  await page.getByLabel("Sats to receive").fill("2000");
  await page.getByRole("button", { name: "Create invoice" }).click();
  const waiting = page.getByText(/^Waiting for the payment\. The payer pays ([\d,]+) sat: 2,000 sat for you and a fee of ([\d,]+) sat\.$/);
  await waiting.waitFor(LONG);
  await text(page, `Invoice from ${ln.solver.card.name}.`);
  const [, pays, fee] = /pays ([\d,]+) sat: .* fee of ([\d,]+) sat/.exec((await waiting.textContent())!)!;
  assert.equal(num(pays!), 2_000 + num(fee!));
  const invoice = (await page.getByTestId("invoice").textContent())!;
  await kit.shot(page, "ln-invoice");
  const paid = await payInvoice(invoice).catch((e: Error & { stdout?: string }) => { throw new Error(`${e.message}\n${e.stdout ?? ""}`); });
  assert.equal(paid.status, "SUCCEEDED", paid.failure_reason);
  assert.equal(num(paid.value_sat), num(pays!));
  await text(page, "Received 2,000 sat.");
  await waitFor("A's balance to rise by 2,000", async () => ((await balance(page)) === start + 2_000 ? true : undefined));
  await kit.shot(page, "ln-received");
};
export default act;
