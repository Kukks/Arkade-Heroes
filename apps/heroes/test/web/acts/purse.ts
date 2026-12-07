// The purse: a deposit into a fresh hero in two signed steps, a withdrawal to the wallet, and a stray payment taken back.
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { coinAt } from "../../../src/world/ledger.ts";
import { fundCoins } from "../../../src/web/panels/purse.ts";
import { LONG, NARROW, SHORT, WIDE, balance, label, text, waitFor, type Act } from "../kit.ts";

async function fits(page: Page, sheet: Locator) {
  await page.setViewportSize({ width: NARROW, height: WIDE.height });
  const box = await sheet.evaluate((d) => ({ left: d.getBoundingClientRect().left, right: d.getBoundingClientRect().right, inner: d.scrollWidth - d.clientWidth, width: innerWidth }));
  assert.ok(box.left >= 0 && box.right <= box.width && box.inner <= 0, `the sheet fits at ${NARROW} px: ${JSON.stringify(box)}`);
  await page.setViewportSize(WIDE);
}

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  await kit.fund(a, 20_000);
  const serial = await kit.summon(a);
  await kit.hatched(serial);
  const n = label(serial);
  const valueOf = async () => (await heroBySerial(kit.world, serial))?.coin.value;
  const sheet = (name: string) => page.getByRole("dialog", { name });
  const confirm = (name: string) => sheet(name).getByRole("button", { name }).click();
  const moved = (from: number, by: number) =>
    waitFor(`A's balance of ${from + by}`, async () => ((await balance(page)) === from + by ? true : undefined));
  const amount = page.getByLabel("Amount in sats");
  const purse = page.getByTestId("purse");

  await page.goto(`${kit.base}#/hero/${serial}?panel=kit`);
  await purse.filter({ hasText: /^0 sat$/ }).waitFor(LONG);
  await kit.shot(page, "fresh");

  let before = await balance(page);
  await amount.fill("1000");
  await page.getByRole("button", { name: "Deposit 1,000 sat" }).click();
  await sheet(`Fund hero ${n}`).getByText(`Pays 1,000 sat into ${n}'s purse.`).waitFor(LONG);
  await sheet(`Fund hero ${n}`).getByText("Your wallet signs this payment.").waitFor(SHORT);
  await kit.shot(page, "pay-sheet", false);
  await confirm(`Fund hero ${n}`);
  const deposit = sheet(`Deposit into hero ${n}`);
  await deposit.getByText(`Moves the 1,000 sat at your fund address into ${n}'s purse, which then holds 1,000 sat.`).waitFor(LONG);
  await kit.shot(page, "deposit-sheet", false);
  await confirm(`Deposit into hero ${n}`);
  await text(page, `Deposited 1,000 sat. ${n}'s purse holds 1,000 sat.`);
  await purse.filter({ hasText: /^1,000 sat$/ }).waitFor(LONG);
  assert.equal(await valueOf(), 1_330, "the hero's coin on the ledger after the deposit");
  await moved(before, -1_000);
  await kit.shot(page, "deposited");

  await amount.fill("329");
  await page.getByRole("button", { name: "Withdraw 329 sat" }).click();
  await text(page, "A withdrawal is at least 330 sat.");
  assert.equal(await page.getByRole("dialog").count(), 0, "no sheet opens for an amount below the carrier");
  await kit.shot(page, "withdraw-refused");
  before = await balance(page);
  await amount.fill("500");
  await page.getByRole("button", { name: "Withdraw 500 sat" }).click();
  const out = sheet(`Withdraw from hero ${n}`);
  await out.getByText("Moves 500 sat to your wallet.").waitFor(LONG);
  await kit.shot(page, "withdraw-sheet", false);
  const refuse = (path: string) => page.route(`**${path}`, (r) => r.fulfill({ status: 400, contentType: "application/json", body: '{"code":9,"message":"no"}' }), { times: 1 });
  const loadFailed = /console\.error Failed to load resource: the server responded with a status of 400 /;
  await kit.fault(a.seen, [/^http 400 POST \S+\/v1\/tx\/submit$/, loadFailed], async () => {
    await refuse("/v1/tx/submit");
    await confirm(`Withdraw from hero ${n}`);
    await out.getByText("The withdrawal did not go through").waitFor(LONG);
  });
  await kit.shot(page, "withdraw-refused-by-operator", false);
  assert.equal(await valueOf(), 1_330, "a refused withdrawal spends nothing");
  // A refused finalize leaves the spend pending until the page's tick completes it; the roster drops the hero meanwhile, so hero listings wait until the panel has said it was sent.
  const heroListing = (u: URL) => u.pathname === "/v1/indexer/vtxos" && u.searchParams.has("assetIds");
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  await page.route(heroListing, (r) => released.then(() => r.continue()).catch(() => undefined));
  try {
    await kit.fault(a.seen, [/^http 400 POST \S+\/v1\/tx\/finalize$/, loadFailed], async () => {
      await refuse("/v1/tx/finalize");
      await confirm(`Withdraw from hero ${n}`);
      await text(page, "Sent. The operator holds it, and it shows here once it completes.");
      await kit.shot(page, "withdraw-pending");
    });
  } finally {
    release();
    await page.unroute(heroListing);
  }
  await purse.filter({ hasText: /^500 sat$/ }).waitFor(LONG);
  assert.equal(await valueOf(), 830, "the hero's coin on the ledger after the withdrawal");
  await moved(before, 500);
  await kit.shot(page, "withdrawn");

  before = await balance(page);
  await amount.fill("700");
  await page.getByRole("button", { name: "Deposit 700 sat" }).click();
  await confirm(`Fund hero ${n}`);
  await deposit.waitFor(LONG);
  await deposit.getByRole("button", { name: "Cancel" }).click();
  await deposit.waitFor({ state: "detached", ...SHORT });
  const row = page.locator(".funds li").filter({ hasText: "700 sat" });
  await row.waitFor(LONG);
  await moved(before, -700);
  const listed = await fundCoins(kit.world, a.key);
  assert.deepEqual(listed.map((c) => c.value), [700], "the ledger lists the one stray payment at A's fund address");
  const stray = listed[0]!;
  await kit.shot(page, "stray");
  await row.getByRole("button", { name: "Take back" }).click();
  const back = sheet(`Take back a payment for hero ${n}`);
  await back.getByText("Moves the 700 sat waiting at your fund address back to your wallet.").waitFor(LONG);
  await back.getByText(/^Signs [0-9a-f]{8}…[0-9a-f]{6}$/).waitFor(SHORT);
  await fits(page, back);
  await kit.shot(page, "take-back-sheet", false);
  await confirm(`Take back a payment for hero ${n}`);
  await text(page, "Took back 700 sat to your wallet.");
  await row.waitFor({ state: "detached", ...LONG });
  await moved(before, 0);
  assert.equal((await coinAt(kit.world.manifest.operator, stray.txid, stray.vout))?.isSpent, true, "the stray payment is spent");
  assert.equal(await valueOf(), 830, "taking a payment back leaves the purse alone");
  await kit.shot(page, "taken-back");
};
export default act;
