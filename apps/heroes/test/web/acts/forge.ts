// The Forge: the catalog with nothing to spend, hunts won for TROPHY, a forge through the sheet, and the item stashed from the Forge's link.
import assert from "node:assert/strict";
import { join } from "node:path";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { p2tr } from "../../../src/world/address.ts";
import { kindId } from "../../../src/world/forge.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { assetsOf, coinsAt } from "../../../src/world/ledger.ts";
import { ITEMS_IN_FIGHTS } from "../../../src/web/pages/forge.ts";
import { assetTotals } from "../../../src/web/wallet.ts";
import { NARROW, WIDE, label, waitFor, type Act } from "../kit.ts";
import { evidence, log } from "../lib.ts";

const BOOTS = 3;
const EFFECTS = ["attack +4%", "defence +8%", "initiative +2", "fortune +2"];
const WON = /^Won\. 330 sat and (\d+) TROPHY went to your wallet\. You earned 100 XP on entry\.$/;
const DIGESTS = /^Signs [0-9a-f]{8}…[0-9a-f]{6}, [0-9a-f]{8}…[0-9a-f]{6}$/;
export const server = true;

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  page.setDefaultTimeout(0);
  page.setDefaultNavigationTimeout(0);
  const go = (route: string) => page.goto(`${kit.base}#${route}`);
  const gear = kit.world.manifest.gear!, trophy = kit.world.manifest.wilds.trophy;
  const boots = gear.kinds[BOOTS - 1]!;
  await kit.fund(a, 20_000);
  const serial = await kit.summon(a);
  await waitFor(`hero ${serial} to hatch`, async () => ((await heroBySerial(kit.world, serial))?.state.mode === Mode.IDLE ? true : undefined), Infinity);
  const n = label(serial);

  await go("/play");
  const card = page.getByRole("link", { name: /^Forge/ });
  await card.waitFor();
  await card.getByText("Trade TROPHY from your hunts for an item, then stash it in a hero's bag.", { exact: true }).waitFor();
  assert.equal(await card.getAttribute("href"), "#/forge");
  await kit.shot(page, "play");
  await card.click();
  const row = (kind: number) => page.getByTestId(`kind-${kind}`);
  const button = (kind: number) => row(kind).getByRole("button", { name: `Forge ${gear.kinds[kind - 1]!.name}` });
  const held = page.getByTestId("trophy");
  await held.filter({ hasText: /^You hold 0 TROPHY$/ }).waitFor();
  assert.equal(await page.locator('nav[aria-label="Main"] a.active').textContent(), "Play");
  await page.getByRole("note").filter({ hasText: ITEMS_IN_FIGHTS }).waitFor();
  for (const [i, k] of gear.kinds.entries()) await row(i + 1).getByText(`${k.price} TROPHY missing`).waitFor();
  assert.deepEqual(await page.locator(".forge-item h3").allTextContents(), gear.kinds.map((k) => k.name));
  assert.deepEqual(await page.locator(".forge-name p").allTextContents(), EFFECTS);
  assert.deepEqual(await page.locator(".forge-price").allTextContents(), gear.kinds.map((k) => `${k.price} TROPHY`));
  for (const k of gear.kinds.keys()) {
    assert.ok(await button(k + 1).isDisabled(), `${gear.kinds[k]!.name} cannot be forged with no TROPHY`);
    assert.equal(await row(k + 1).locator(".forge-held").textContent(), "0 in your wallet");
  }
  await kit.shot(page, "catalog-empty");

  let won = 0n, hunts = 0;
  while (won < boots.price) {
    await go(`/hunt?hero=${serial}`);
    if (hunts > 0) await page.getByRole("button", { name: "Plan another hunt" }).click();
    const start = page.getByRole("button", { name: "Start the hunt" });
    await start.waitFor();
    await page.getByRole("slider", { name: /^Depth/ }).fill("1");
    await page.getByTestId("loot").filter({ hasText: /^330 sat and 4 TROPHY$/ }).waitFor();
    await start.click();
    const sheet = page.getByRole("dialog", { name: `Hunt with hero ${n}` });
    await sheet.getByRole("button", { name: `Hunt with hero ${n}` }).click();
    await sheet.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: /^Hunting in the \w+ zone, depth 1$/ }).waitFor();
    const result = (await page.getByTestId("hunt-result").textContent()) ?? "";
    hunts++;
    log(`forge: hunt ${hunts}: ${result}`);
    const win = WON.exec(result);
    assert.ok(win || result === "Lost. Loot requires a win. You earned 100 XP on entry.", `hunt ${hunts} ends with a result line: ${result}`);
    won += BigInt(win?.[1] ?? 0);
  }

  await go("/forge");
  await held.filter({ hasText: `You hold ${won} TROPHY` }).waitFor();
  await waitFor(`${boots.name} to be forgeable`, async () => ((await button(BOOTS).isEnabled()) ? true : undefined), Infinity);
  const charm = gear.kinds[3]!;
  if (won < charm.price) {
    await row(4).getByText(`${charm.price - won} TROPHY missing`).waitFor();
    assert.ok(await button(4).isDisabled(), `${charm.name} stays shut with ${won} TROPHY`);
  }
  await kit.shot(page, "catalog-ready");

  await button(BOOTS).click();
  const sheet = page.getByRole("dialog", { name: `Forge ${boots.name}` });
  await sheet.getByText(DIGESTS).waitFor();
  const lines = await sheet.locator(".allows li").allTextContents();
  log(`forge: the sheet says ${JSON.stringify(lines)} and ${await sheet.getByText(DIGESTS).textContent()}`);
  assert.deepEqual(lines, [
    `Spends this coin from your wallet: 330 sat and ${won} TROPHY.`,
    `Burns exactly ${boots.price} TROPHY.`,
    `Mints one ${boots.name} to your wallet.`,
    `Returns every other sat and unit to your wallet: ${["330 sat", ...(won > boots.price ? [`${won - boots.price} TROPHY`] : [])].join(", ")}.`,
    "The Forge keeps its control unit.",
  ]);
  await kit.shot(page, "sheet", false);
  await page.setViewportSize({ width: NARROW, height: WIDE.height });
  const box = await sheet.evaluate((d) => ({ left: d.getBoundingClientRect().left, right: d.getBoundingClientRect().right, inner: d.scrollWidth - d.clientWidth, width: innerWidth }));
  assert.ok(box.left >= 0 && box.right <= box.width && box.inner <= 0, `the sheet fits at ${NARROW} px: ${JSON.stringify(box)}`);
  await page.setViewportSize(WIDE);

  await sheet.getByRole("button", { name: `Forge ${boots.name}` }).click();
  await sheet.waitFor({ state: "detached" });
  await page.getByText(`Forged one ${boots.name}. It is in your wallet.`).waitFor();
  await row(BOOTS).locator(".forge-held").filter({ hasText: /^1 in your wallet$/ }).waitFor();
  await held.filter({ hasText: `You hold ${won - boots.price} TROPHY` }).waitFor();
  const program = (await heroBySerial(kit.world, serial))!.sheet.ownerProgram as Uint8Array;
  const wallet = assetTotals(await coinsAt(kit.world.manifest.operator, [hex.encode(p2tr(program))], true));
  assert.equal(wallet.get(kindId(gear, BOOTS)), 1n, "the ledger lists the item in the wallet");
  assert.equal(wallet.get(trophy) ?? 0n, won - boots.price, "the ledger lists the price burned and the rest kept");
  await kit.shot(page, "forged");

  await page.getByRole("link", { name: `Hero ${n}'s bag` }).click();
  const bag = page.getByRole("region", { name: "Bag", exact: true });
  await bag.waitFor();
  await page.waitForTimeout(500);
  const landing = await page.evaluate(() => {
    const h = document.getElementById("bag-title")!.getBoundingClientRect(), bar = document.querySelector(".topbar")!.getBoundingClientRect();
    return { top: h.top, bottom: h.bottom, bar: bar.bottom, height: innerHeight };
  });
  await page.screenshot({ path: join(evidence, `${kit.name}-bag-landing-${WIDE.width}.png`) });
  assert.ok(landing.top >= landing.bar && landing.bottom <= landing.height, `the link opens the hero page with its bag in view: ${JSON.stringify(landing)}`);
  const option = `${boots.name}: 1 in your wallet`;
  await bag.locator("option", { hasText: option }).waitFor({ state: "attached" });
  await bag.getByLabel("Asset").selectOption({ label: option });
  await bag.getByLabel("Units").fill("1");
  await bag.getByRole("button", { name: "Stash 1 unit" }).click();
  const fund = page.getByRole("dialog", { name: `Fund a stash for hero ${n}` });
  await fund.getByText(`Pays 1 unit of ${boots.name}`).waitFor();
  await fund.getByRole("button", { name: `Fund a stash for hero ${n}` }).click();
  const into = page.getByRole("dialog", { name: `Stash into hero ${n}` });
  await into.getByText(`Moves the 1 unit of ${boots.name} at your fund address into ${n}'s bag`).waitFor();
  await into.getByRole("button", { name: `Stash into hero ${n}` }).click();
  await page.getByText(`Stashed 1 unit of ${boots.name} in ${n}'s bag.`).waitFor();
  await bag.getByTestId("bag").filter({ hasText: `${boots.name}1` }).waitFor();
  const carried = await waitFor("the item on the hero's coin", async () => {
    const h = await heroBySerial(kit.world, serial);
    return h && assetsOf(h.coin)[kindId(gear, BOOTS)];
  }, Infinity);
  assert.equal(carried, 1n, "the ledger lists the item in the hero's bag");
  await kit.shot(page, "stashed");
  log(`forge: ${hunts} hunt(s) for ${won} TROPHY, one ${boots.name} forged and stashed in ${n}'s bag`);
};
export default act;
