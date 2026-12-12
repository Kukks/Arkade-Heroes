// The hero page's own panels: Play, every offer withdrawn, a bag round trip, a stash payment taken back with its units, and a fresh hero retired.
import assert from "node:assert/strict";
import { ArkAddress } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import type { Locator, Page } from "playwright-core";
import { issueTrophy } from "../../../src/world/genesis.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { coinAt, coinsAt, held } from "../../../src/world/ledger.ts";
import { serializeManifest } from "../../../src/world/manifest.ts";
import { fundCoins } from "../../../src/web/panels/purse.ts";
import { assetTotals } from "../../../src/web/wallet.ts";
import { fundedWallet } from "../../../tools/regtest.ts";
import { LONG, NARROW, SHORT, WIDE, label, text, waitFor, type Act } from "../kit.ts";
import { stack } from "../lib.ts";

async function fits(page: Page, sheet: Locator) {
  await page.setViewportSize({ width: NARROW, height: WIDE.height });
  const box = await sheet.evaluate((d) => ({ left: d.getBoundingClientRect().left, right: d.getBoundingClientRect().right, inner: d.scrollWidth - d.clientWidth, width: innerWidth }));
  assert.ok(box.left >= 0 && box.right <= box.width && box.inner <= 0, `the sheet fits at ${NARROW} px: ${JSON.stringify(box)}`);
  await page.setViewportSize(WIDE);
}

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  const operator = kit.world.manifest.operator;
  await kit.fund(a, 30_000);
  const address = (await page.getByTestId("address").filter({ hasText: /^tark1/ }).textContent({ timeout: LONG.timeout }))!;
  const script = hex.encode(ArkAddress.decode(address).pkScript);
  const serial = await kit.summon(a);
  await kit.hatched(serial);
  const fresh = await kit.summon(a);
  const n = label(serial);
  const live = async () => (await heroBySerial(kit.world, serial))!;
  const sheet = (name: string) => page.getByRole("dialog", { name });
  const confirm = (name: string) => sheet(name).getByRole("button", { name, exact: true }).click();

  await page.goto(`${kit.base}#/hero/${serial}?panel=training`);
  const breeding = page.getByRole("region", { name: "Breeding", exact: true });
  const partner = breeding.getByRole("link", { name: "Choose a partner", exact: true });
  await partner.waitFor(LONG);
  assert.equal(await partner.getAttribute("href"), `#/breed?hero=${serial}`);
  assert.equal(await breeding.getByRole("link", { name: "Offer as stud", exact: true }).getAttribute("href"), `#/breed?hero=${serial}&tab=stud`);
  const challenge = page.getByRole("region", { name: "Arena", exact: true }).getByRole("link", { name: "Challenge a player", exact: true });
  assert.equal(await challenge.getAttribute("href"), `#/arena?hero=${serial}`);
  const hunt = page.getByRole("navigation", { name: "Solo activities" }).getByRole("link", { name: "Choose a hunt", exact: true });
  assert.equal(await hunt.getAttribute("href"), `#/hunt?hero=${serial}`);
  const play = page.getByRole("navigation", { name: "Hero sections" }).getByRole("link", { name: "Play", exact: true });
  assert.equal(await play.getAttribute("aria-current"), "page", "an old training link opens the hero's Play tab");
  assert.equal(await page.getByRole("link", { name: "Train without a hunt" }).count(), 0);
  const beforeWithdraw = await live();
  await kit.shot(page, "hero-play");

  await page.getByRole("link", { name: "Manage", exact: true }).click();
  await page.getByRole("region", { name: "Withdraw all", exact: true }).getByRole("button", { name: `Withdraw all for ${n}`, exact: true }).click();
  await sheet(`Withdraw all for hero ${n}`).getByText(`Withdraws every open challenge and stud offer of ${n} at once.`).waitFor(LONG);
  await kit.shot(page, "withdraw-all-sheet", false);
  await confirm(`Withdraw all for hero ${n}`);
  await text(page, `Withdrew every open challenge and stud offer of ${n}.`);
  assert.equal((await live()).state.epoch, (beforeWithdraw.state.epoch as bigint) + 1n, "withdrawing all moves the hero's epoch by one");
  await kit.shot(page, "withdrawn");

  const issuer = await fundedWallet(stack, 3_000);
  const assetId = await issueTrophy(stack.arkdUrl, issuer, 21n);
  const asset = `Asset ${assetId.slice(0, 8)}…`;
  let sats = 30_000 - 2 * (Number(kit.world.manifest.lanes[0]!.price) + 330);
  const wallet = (by: number, units: bigint) => {
    const want = (sats += by);
    return waitFor(`A's wallet to hold ${want} sat and ${units} units`, async () => {
      const coins = await coinsAt(operator, [script], true);
      return coins.reduce((s, c) => s + c.value, 0) === want && (assetTotals(coins).get(assetId) ?? 0n) === units ? true : undefined;
    });
  };
  await issuer.send({ recipients: [{ address, amount: 1_000, assets: [{ assetId, amount: 21n }] }] });
  await wallet(1_000, 21n);

  const heroTab = (name: string) => page.getByRole("navigation", { name: "Hero sections" }).getByRole("link", { name, exact: true }).click();
  await heroTab("Kit");
  const bag = page.getByRole("region", { name: "Bag", exact: true });
  const amount = bag.getByLabel("Units", { exact: true });
  await bag.getByRole("button", { name: `${asset}, 21 in your wallet` }).click(LONG);
  await bag.getByRole("button", { name: "Max", exact: true }).click();
  assert.equal(await amount.inputValue(), "21");
  await bag.getByRole("button", { name: "Stash 21 units", exact: true }).click();
  const pay = sheet(`Fund a stash for hero ${n}`);
  await pay.getByText(`Pays 21 units of ${asset} and a 330 sat carrier from your wallet to your fund address, toward ${n}'s bag.`).waitFor(LONG);
  await pay.getByText("Your wallet signs this payment.").waitFor(SHORT);
  await kit.shot(page, "stash-pay-sheet", false);
  await confirm(`Fund a stash for hero ${n}`);
  const into = sheet(`Stash into hero ${n}`);
  await into.getByText(`Moves the 21 units of ${asset} at your fund address into ${n}'s bag, and its 330 sat carrier into ${n}'s purse.`).waitFor(LONG);
  await kit.shot(page, "stash-sheet", false);
  await confirm(`Stash into hero ${n}`);
  await text(page, `Stashed 21 units of ${asset} in ${n}'s bag.`);
  await wallet(-330, 0n);
  const stashed = await live();
  assert.deepEqual([held(stashed.coin, assetId), stashed.coin.value], [21n, 660], "the hero's coin carries the 21 units and the stash's carrier");
  await bag.getByTestId("bag").getByText("21", { exact: true }).waitFor(LONG);
  await heroTab("Manage");
  await page.getByTestId("retire-reason").filter({ hasText: "Its bag holds 1 kind of asset. Unstash it first." }).waitFor(LONG);
  assert.equal(await page.getByRole("button", { name: `Retire ${n}`, exact: true }).isDisabled(), true, "retire waits for an empty bag");
  await kit.shot(page, "stashed");

  await heroTab("Kit");
  await amount.fill("21");
  await bag.getByRole("button", { name: "Unstash 21 units", exact: true }).click();
  const out = sheet(`Unstash from hero ${n}`);
  await out.getByText(`Moves 21 units of ${asset} from ${n}'s bag to your wallet, with a 330 sat carrier from ${n}'s purse.`).waitFor(LONG);
  await kit.shot(page, "unstash-sheet", false);
  await confirm(`Unstash from hero ${n}`);
  await text(page, `Unstashed 21 units of ${asset} to your wallet.`);
  await wallet(330, 21n);
  const unstashed = await live();
  assert.deepEqual([held(unstashed.coin, assetId), unstashed.coin.value], [0n, 330], "the unstash takes the units and a carrier off the hero's coin");
  await bag.getByText("Empty.", { exact: true }).waitFor(LONG);
  await kit.shot(page, "unstashed");

  await amount.fill("5");
  await bag.getByRole("button", { name: "Stash 5 units", exact: true }).click();
  await confirm(`Fund a stash for hero ${n}`);
  await into.waitFor(LONG);
  await into.getByRole("button", { name: "Cancel", exact: true }).click();
  await into.waitFor({ state: "detached", ...SHORT });
  const row = bag.locator(".bag-funds li").filter({ hasText: `5 units of ${asset}` });
  await row.waitFor(LONG);
  await wallet(-330, 16n);
  const listed = await fundCoins(kit.world, a.key);
  assert.deepEqual(listed.map((c) => [c.value, c.assets]), [[330, [{ assetId, amount: "5" }]]], "the ledger lists the one stash payment at A's fund address");
  await kit.shot(page, "stash-payment");
  await row.getByRole("button", { name: "Take back", exact: true }).click();
  const back = sheet(`Take back a stash payment for hero ${n}`);
  await back.getByText(`Moves the 5 units of ${asset} and the 330 sat waiting at your fund address back to your wallet.`).waitFor(LONG);
  await fits(page, back);
  await kit.shot(page, "take-back-sheet", false);
  await confirm(`Take back a stash payment for hero ${n}`);
  await text(page, `Took back 5 units of ${asset} and 330 sat to your wallet.`);
  await row.waitFor({ state: "detached", ...LONG });
  assert.equal((await coinAt(operator, listed[0]!.txid, listed[0]!.vout))?.isSpent, true, "the stash payment is spent");
  await wallet(330, 21n);
  await page.goto(`${kit.base}#/wallet`);
  await page.getByTestId("assets").filter({ hasText: new RegExp(`^${asset}21$`) }).waitFor(LONG);
  await kit.shot(page, "units-back");

  await kit.hatched(fresh);
  const visitor = await page.context().browser()!.newContext({ viewport: WIDE });
  try {
    const writes: string[] = [];
    await visitor.route("**/*", (route) => {
      if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) return route.continue();
      writes.push(route.request().method());
      return route.abort();
    });
    await visitor.route("**/world.json", (route) => route.fulfill({
      contentType: "application/json", body: serializeManifest(kit.world.manifest),
    }));
    const record = await visitor.newPage();
    await record.goto(`${kit.base}#/hero/${serial}?panel=record`);
    await record.getByRole("heading", { name: "Genome", exact: true }).waitFor(LONG);
    await record.getByRole("link", { name: "View family tree" }).click();
    await record.getByRole("heading", { name: `Family tree for ${label(serial)}` }).waitFor(LONG);
    await text(record, "Generation 0 heroes start their own family line.");
    await record.getByRole("link", { name: /Hero record/i }).click();
    await record.getByRole("link", { name: "Compare heroes", exact: true }).click();
    await record.getByRole("textbox", { name: "Hero link or serial", exact: true }).fill(`${kit.base}#/hero/${fresh}?panel=record`);
    await record.getByRole("button", { name: "Compare", exact: true }).click();
    await record.getByRole("heading", { name: `Hero ${label(serial)}`, exact: true }).waitFor(LONG);
    await record.getByRole("heading", { name: `Hero ${label(fresh)}`, exact: true }).waitFor(LONG);
    await record.getByRole("table", { name: "Base combat stats", exact: true }).waitFor(LONG);
    assert.deepEqual(writes, [], "signed-out records, family trees and comparisons only read");
  } finally {
    await visitor.close();
  }
  const m = label(fresh);
  const value = (await heroBySerial(kit.world, fresh))!.coin.value;
  await page.goto(`${kit.base}#/hero/${fresh}?panel=manage`);
  await page.getByRole("region", { name: "Retire", exact: true }).getByRole("button", { name: `Retire ${m}`, exact: true }).click();
  const last = sheet(`Retire hero ${m}`);
  await last.getByText(`Its HERO units burn and its whole value ${value.toLocaleString("en-US")} sat goes to your wallet; it leaves the world for good.`).waitFor(LONG);
  await fits(page, last);
  await kit.shot(page, "retire-sheet", false);
  await confirm(`Retire hero ${m}`);
  const roster = page.getByTestId("roster");
  await roster.getByText(n, { exact: true }).waitFor(LONG);
  await waitFor(`${m} to leave the roster`, async () => ((await roster.getByText(m, { exact: true }).count()) === 0 ? true : undefined));
  assert.equal(await heroBySerial(kit.world, fresh), undefined, "no live coin holds the retired hero");
  await wallet(value, 21n);
  await kit.shot(page, "retired");
};
export default act;
