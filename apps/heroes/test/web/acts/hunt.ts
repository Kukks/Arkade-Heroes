// The hunt: a depth-0 hunt from its own screen, the sheet's facts, the drand wait, the fight and the page's own settlement, each against the ledger.
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { levelOf } from "../../../src/engine/fight.ts";
import { p2tr } from "../../../src/world/address.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { assetsOf, coinAt } from "../../../src/world/ledger.ts";
import { huntRound, readHunter, resolveHunt } from "../../../src/world/wilds.ts";
import { fightPath } from "../../../src/web/fight-link.ts";
import { LONG, NARROW, SHORT, WIDE, balance, label, waitFor, type Act } from "../kit.ts";
import { log } from "../lib.ts";

const WAITING = /^(Waiting for drand round \d+: (in|late by) \d+ s|Drand round \d+ is drawn\. Fetching it…)$/;
const FACTS = /^Most you can lose10 energyCan dieNoEnergy100 → 90 \(\+100 XP\)Ends by(\d\d)\/(\d\d)\/(\d{4}), (\d\d):(\d\d):(\d\d)$/;

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  const go = (route: string) => page.goto(`${kit.base}#${route}`);
  await kit.fund(a, 20_000);
  const serial = await kit.summon(a);
  await kit.hatched(serial);
  const n = label(serial);

  await go("/hunt");
  const pick = page.getByTestId("hunt-pick");
  await pick.waitFor(LONG);
  await kit.shot(page, "pick");
  await pick.getByRole("button").first().click();
  await page.getByTestId("energy").filter({ hasText: /^100 of 100$/ }).waitFor(LONG);
  assert.equal(new URL(page.url()).hash, `#/hunt?hero=${serial}`);
  const loot = page.getByTestId("loot"), odds = page.getByTestId("odds");
  assert.equal(await loot.textContent(), "330 sat and 3 TROPHY", "a depth-0 win's loot");
  const shallow = (await odds.textContent()) ?? "";
  assert.match(shallow, /^\d{1,3}%$/, "the win chance from local fights");
  await go(`/hunt?hero=${serial}&element=5&depth=8`);
  await page.getByRole("heading", { name: "Frost Wilds" }).waitFor(SHORT);
  assert.equal(await loot.textContent(), "330 sat and 11 TROPHY");
  await page.getByRole("button", { name: "Scout for free" }).click();
  const scout = page.getByRole("dialog", { name: "Practice fight" });
  await scout.getByText("Practice · 3 rounds").waitFor(SHORT);
  await scout.getByText("Depth 8", { exact: false }).first().waitFor(SHORT);
  await scout.getByText(`Side A · Lv ${levelOf(100n)}`).waitFor(SHORT);
  await scout.getByRole("button", { name: "Jump to the end" }).click();
  await scout.getByTestId("fight-verdict").waitFor(SHORT);
  await page.keyboard.press("Escape");
  await scout.waitFor({ state: "hidden", ...SHORT });
  assert.equal((await heroBySerial(kit.world, serial))?.state.xp, 0n, "scouting earns no XP");
  await go(`/hunt?hero=${serial}&element=8&depth=33`);
  await page.getByRole("heading", { name: "Ember Wilds" }).waitFor(SHORT);
  assert.equal(await loot.textContent(), "330 sat and 3 TROPHY", "malformed targets fall back to default depth");
  const ember = page.getByRole("radio", { name: "Ember", exact: true });
  assert.ok(await ember.isChecked(), "the hunt defaults to Ember");
  await page.getByRole("radio", { name: "Gale", exact: true }).click();
  await page.getByRole("heading", { name: "Gale Wilds" }).waitFor(SHORT);
  await ember.click();
  await page.getByText("10 energy for +100 XP", { exact: true }).waitFor(SHORT);
  const depth = page.getByRole("slider", { name: /^Depth/ });
  await depth.fill("32");
  await loot.filter({ hasText: /^330 sat and 35 TROPHY$/ }).waitFor(SHORT);
  log(`hunt: win chance ${shallow} at depth 0, ${await odds.textContent()} at depth 32`);
  await kit.shot(page, "depth-32");
  await depth.fill("0");
  await loot.filter({ hasText: /^330 sat and 3 TROPHY$/ }).waitFor(SHORT);
  await kit.shot(page, "form");

  await page.getByRole("button", { name: "Start the hunt" }).click();
  const sheet = page.getByRole("dialog", { name: `Hunt with hero ${n}` });
  const facts = sheet.getByTestId("facts");
  await facts.waitFor(LONG);
  const m = FACTS.exec((await facts.textContent()) ?? "");
  assert.ok(m, `the sheet's four facts: ${await facts.textContent()}`);
  const endsBy = new Date(+m[3]!, +m[2]! - 1, +m[1]!, +m[4]!, +m[5]!, +m[6]!).getTime() / 1000;
  await sheet.getByText(/^Signs [0-9a-f]{8}…[0-9a-f]{6}$/).waitFor(SHORT);
  await kit.shot(page, "sheet", false);
  await page.setViewportSize({ width: NARROW, height: WIDE.height });
  const box = await sheet.evaluate((d) => ({ left: d.getBoundingClientRect().left, right: d.getBoundingClientRect().right, inner: d.scrollWidth - d.clientWidth, width: innerWidth }));
  assert.ok(box.left >= 0 && box.right <= box.width && box.inner <= 0, `the sheet fits at ${NARROW} px: ${JSON.stringify(box)}`);
  await page.setViewportSize(WIDE);

  const before = await balance(page);
  await sheet.getByRole("button", { name: `Hunt with hero ${n}` }).click();
  await sheet.waitFor({ state: "detached", ...LONG });
  const status = page.getByText(WAITING);
  await status.waitFor(LONG);
  log(`hunt: ${await status.textContent()}`);
  assert.equal(await page.getByRole("button", { name: "Start the hunt" }).count(), 0, "no second hunt while one runs");
  await kit.shot(page, "waiting");

  const live = await heroBySerial(kit.world, serial);
  assert.ok(live && live.state.mode === Mode.SESSION, "the hero is hunting on the ledger");
  assert.equal(live.state.xp, 100n, "hunts award XP before the outcome");
  const hunter = await readHunter(kit.world, live.coin);
  assert.deepEqual([...hunter.terms.subarray(0, 2)], [0, 0], "the Ember zone at depth 0");
  const start = Number(hunter.state.sessionStart), deadline = Number(hunter.state.sessionExpiry);
  assert.equal(deadline - start, 3600, "a hunt of an hour");
  assert.ok(deadline <= endsBy && endsBy - deadline <= 122, `the sheet's end ${endsBy} bounds the deadline ${deadline}`);
  const round = huntRound(start);
  assert.match((await status.textContent()) ?? "", new RegExp(`round ${round}\\b`), "the page waits for the round the script computes");

  await go(`/hero/${serial}`);
  await page.getByRole("heading", { name: "Hunting in the Ember zone, depth 0" }).waitFor(LONG);
  await kit.shot(page, "hero-page");
  await go(`/hunt?hero=${serial}`);

  const due = timeOfRound(round, EVMNET);
  const beacon = await waitFor(`drand round ${round}`, async () =>
    (Date.now() / 1000 >= due + 2 ? fetchRound(round).catch(() => undefined) : undefined), (due + 120) * 1000 - Date.now());
  const expected = resolveHunt(hunter, hex.decode(beacon.signature));
  log(`hunt: drand round ${round} decides a ${expected.won ? "win" : "loss"}`);
  await page.getByRole("log", { name: "The fight" }).locator("li").first().waitFor(LONG);
  await kit.shot(page, "fight");

  const result = page.getByTestId("hunt-result");
  const payout = expected.won ? `Won. 330 sat and ${expected.reward} TROPHY went to your wallet.` : "Lost. Loot requires a win.";
  const said = `${payout} You earned 100 XP on entry.`;
  await result.waitFor({ timeout: Math.max(LONG.timeout, (deadline + 60) * 1000 - Date.now()) });
  assert.equal(await result.textContent(), said);
  const settled = await heroBySerial(kit.world, serial);
  assert.ok(settled?.state.mode === Mode.IDLE && settled.roll, "the hero is idle again, with the outcome roll");
  assert.equal(settled.state.xp, live.state.xp, "settlement preserves XP from entering the hunt");
  assert.equal(hex.encode(settled.roll.data as Uint8Array), hex.encode(expected.outcome.data as Uint8Array), "the ledger holds the outcome drand decides");
  assert.equal(await page.getByTestId("energy").textContent(), "90 of 100");
  await page.getByTestId("verdict").filter({ hasText: /^Verified: drand round \d+ decided this hunt/ }).waitFor(LONG);
  await page.getByText("How your browser checked it").click();
  await kit.shot(page, "settled");
  const link = page.getByRole("link", { name: "Replay the fight" });
  const path = fightPath({
    seed: expected.seed, a: { genome: hunter.sheet.genome as Uint8Array, level: levelOf(hunter.state.xp as bigint) }, b: { element: 0, depth: 0 }, rounds: 3,
  });
  assert.equal(await link.getAttribute("href"), `#${path}`, "the replay link is the fight the ledger settled");

  await go(`/hero/${serial}`);
  await page.getByTestId("hunt-result").filter({ hasText: said }).waitFor(LONG);
  await kit.shot(page, "hero-page-settled");
  await go(`/hunt?hero=${serial}`);
  await link.click();
  await page.getByRole("button", { name: "Jump to the end" }).click();
  await page.getByTestId("headline").filter({ hasText: expected.won ? /^You won$/ : /^You lost$/ }).waitFor(LONG);
  await kit.shot(page, "replay");

  if (!expected.won) return;
  const paid = await coinAt(kit.world.manifest.operator, settled.coin.txid, 2);
  assert.ok(paid, "the settlement's loot output");
  assert.equal(paid.script, hex.encode(p2tr(hunter.sheet.ownerProgram as Uint8Array)), "the loot pays the wallet");
  assert.equal(paid.value, 330);
  assert.deepEqual(assetsOf(paid), { [kit.world.manifest.wilds.trophy]: expected.reward });
  await go("/wallet");
  await page.reload();
  await page.getByTestId("assets").filter({ hasText: `TROPHY${expected.reward}` }).waitFor(LONG);
  await page.locator(".pill .bal").filter({ hasText: /\d/ }).waitFor(LONG);
  await page.waitForTimeout(2 * 3_000 + 1_000);
  const after = await balance(page);
  log(`hunt: the balance pill read ${before} before the win and ${after} after a reload`);
  // The wallet's spendable balance holds back one dust carrier once it holds an asset, which the loot coin's 330 sat pay for.
  assert.equal(after, before, "the pill nets the loot coin against the carrier the wallet keeps for its assets");
  await kit.shot(page, "wallet");
};
export default act;
