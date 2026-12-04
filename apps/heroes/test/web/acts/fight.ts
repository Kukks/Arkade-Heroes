// The fight replay's staging: a knock-out played out, a 20-round link to the bell, reduced motion, and what a hero's owner reads.
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import type { Page } from "playwright-core";
import { ROUND_CAP } from "../../../src/engine/duel.ts";
import { levelOf } from "../../../src/engine/fight.ts";
import { Locus } from "../../../src/engine/genome.ts";
import vectors from "../../../src/engine/fight-vectors.json" with { type: "json" };
import { heroBySerial } from "../../../src/world/heroes.ts";
import { fightPath, type FightLink, type HeroSide } from "../../../src/web/fight-link.ts";
import { PACE, outcome, replay, type FightReplay } from "../../../src/web/fight-replay.ts";
import { log } from "../lib.ts";
import { LONG, label, type Act } from "../kit.ts";

const v = vectors[32]!;
const seed = hex.decode(v.seed);
const heroA: HeroSide = { genome: hex.decode(v.a.genome), level: v.a.level };
const knockout: FightLink = { seed, a: heroA, b: { genome: hex.decode(v.b.genome), level: v.b.level }, rounds: 6 };

// No Might, legendary Vigor and Wit, physical arts: each side hits for single digits, so both reach the bell.
const tank = (genome: Uint8Array, arts: readonly [number, number]): HeroSide => {
  const g = genome.slice();
  const alleles: [number, number][] = [[Locus.MIGHT, 0], [Locus.VIGOR, 255], [Locus.WIT, 255], [Locus.GRACE, 100], [Locus.FORTUNE, 100], [Locus.ELEMENT, 0], [Locus.ART_1, arts[0]], [Locus.ART_2, arts[1]]];
  for (const [locus, allele] of alleles) g[2 * locus] = allele;
  return { genome: g, level: 10 };
};
const bell: FightLink = { seed, a: tank(heroA.genome, [0, 1]), b: tank(hex.decode(v.b.genome), [1, 0]), rounds: ROUND_CAP };

function seedFor(link: Omit<FightLink, "seed">, keep: (r: FightReplay) => boolean): FightLink {
  for (let i = 0; i < 1000; i++) {
    const l = { ...link, seed: sha256(utf8ToBytes(`fight act ${i}`)) };
    if (keep(replay(l))) return l;
  }
  throw new Error("no seed of 1000 gives that fight");
}

/** Notes on the page's own clock when the K.O., the verdict and each callout first appear. */
const watchStage = (page: Page) => page.evaluate(() => {
  const g = globalThis as unknown as { stage?: MutationObserver; seen: Record<string, number> };
  g.stage?.disconnect();
  g.seen = {};
  g.stage = new MutationObserver(() => {
    for (const el of document.querySelectorAll('[data-testid="ko"], [data-testid="callout"], [data-testid="fight-verdict"]')) {
      const id = el.getAttribute("data-testid")!;
      g.seen[id === "callout" ? el.textContent! : id] ??= performance.now();
    }
  });
  g.stage.observe(document.body, { childList: true, subtree: true });
});
const stageSeen = (page: Page) => page.evaluate(() => (globalThis as unknown as { seen: Record<string, number> }).seen);

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  await kit.fund(a, 30_000);
  const serial = await kit.summon(a);

  const verdict = page.getByTestId("fight-verdict");
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const hp = async () => [Number(await page.getByTestId("hp-a").textContent()), Number(await page.getByTestId("hp-b").textContent())];
  const loser = (r: FightReplay) => page.locator(`.frame.side-${r.winner === 0 ? "b" : "a"}`);
  const open = async (link: FightLink) => {
    await page.goto(`${kit.base}#${fightPath(link)}`);
    await page.getByRole("heading", { name: "Fight replay" }).waitFor(LONG);
  };

  const ko = replay(knockout);
  assert.ok(ko.over && ko.winner === 0, "the knock-out link: Hero A knocks out Hero B");
  await open(knockout);
  await kit.shot(page, "start", false);
  await watchStage(page);
  await press("Play");
  await page.locator(".frame .dmg").first().waitFor(LONG);
  await press("Pause");
  await page.evaluate(() => document.getAnimations().forEach((x) => { x.pause(); x.currentTime = 240; }));
  await kit.shot(page, "blow", false);
  await page.evaluate(() => document.getAnimations().forEach((x) => x.play()));
  await press("Play");
  await verdict.waitFor(LONG);
  const k = await stageSeen(page);
  log(`knock-out: the K.O. held the stage ${Math.round(k["fight-verdict"]! - k.ko!)} ms; ${JSON.stringify(k)}`);
  assert.ok(k.ko! + PACE.ko <= k["fight-verdict"]!, "the K.O. callout comes first and holds the stage for its pace");
  assert.equal(await loser(ko).getByTestId("ko").count(), 1, "the K.O. callout stays on the loser");
  assert.equal(await page.getByTestId("ko").count(), 1);
  assert.equal(await page.getByTestId("headline").textContent(), "Hero A wins");
  assert.equal(await verdict.textContent(), ko.verdict);
  assert.deepEqual(await hp(), ko.rounds.at(-1)!.state.map((s) => s.hp));
  await kit.shot(page, "knock-out", false);

  const twenty = replay(bell);
  assert.ok(!twenty.over && twenty.rounds.length === ROUND_CAP, "the two tanks reach the bell after round 20");
  await open(bell);
  await page.getByText(`up to ${ROUND_CAP} rounds`).waitFor(LONG);
  await watchStage(page);
  await press("Fast");
  await press("Play");
  await verdict.waitFor({ timeout: 240_000 });
  const d = await stageSeen(page);
  assert.ok(d.Decision! + PACE.decision / 2 <= d["fight-verdict"]!, `the decision callout comes first and holds the stage: ${JSON.stringify(d)}`);
  assert.equal(d.ko, undefined, "no K.O. callout when the bell decides");
  assert.equal(await page.getByTestId("ko").count(), 0);
  assert.equal(await page.getByTestId("log-round").count(), ROUND_CAP);
  assert.equal(await verdict.textContent(), twenty.verdict);
  assert.deepEqual(await hp(), twenty.rounds.at(-1)!.state.map((s) => s.hp));
  await kit.shot(page, "bell-20-rounds", false);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await open({ ...knockout, rounds: ROUND_CAP });
  assert.equal(await verdict.count(), 1, "with reduced motion the verdict shows at once");
  assert.equal(await verdict.textContent(), ko.verdict);
  assert.equal(await loser(ko).getByTestId("ko").count(), 1);
  assert.equal(await page.getByTestId("headline").textContent(), "Hero A wins");
  const moving = await page.getByRole("region", { name: "The fight", exact: true }).evaluate((el) => el.getAnimations({ subtree: true }).length);
  assert.equal(moving, 0, "nothing on the fight card moves with reduced motion");
  await kit.shot(page, "reduced-motion", false);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await kit.hatched(serial);
  const hero = await heroBySerial(kit.world, serial);
  assert.ok(hero, "the summoned hero, read by serial");
  const mine: HeroSide = { genome: hero.sheet.genome as Uint8Array, level: levelOf(hero.state.xp as bigint) };
  const links = [
    [seedFor({ a: mine, b: { element: 0, depth: 0 }, rounds: 6 }, (r) => r.winner === 0), [true, false], "a"],
    [seedFor({ a: heroA, b: mine, rounds: 6 }, (r) => r.winner === 0), [false, true], "b"],
  ] as const;
  for (const [link, owned, side] of links) {
    const want = outcome(replay(link), owned);
    await open(link);
    await press("Jump to the end");
    await page.getByTestId("headline").filter({ hasText: want.headline }).waitFor(LONG);
    assert.equal(await verdict.textContent(), want.line);
    assert.equal(await page.locator(`.corner.side-${side} .chip.mine`).textContent(), `Your hero ${label(serial)}`);
    await kit.shot(page, `owner-${want.you}`, false);
  }
};
export default act;
