// Two players and a death match: one start refused under a withdrawal, then one at stake 330, posted declaring an item and accepted
// declaring another, that the world's server buries with both pages closed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { ABSORB_CHANCE } from "../../../src/engine/death-match.ts";
import { fateOf } from "../../../src/world/graves.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { CARRIER } from "../../../src/world/kernel.ts";
import { parseFightLink } from "../../../src/web/fight-link.ts";
import { tookOf } from "../../../src/web/panels/death.ts";
import { balance, label, type Act, type Kit, type Player } from "../kit.ts";
import { evidence, log } from "../lib.ts";
import { stashed } from "./arena.ts";

export const server = true;

const REFUSED_STEP = [/^http [45]\d\d POST \S+\/v1\/tx\/(submit|finalize)$/, /console\.error Failed to load resource: the server responded with a status of [45]\d\d /];
const STAKE = 330, BOOTS = 3, CHARM = 4;
/** A hero's coin in the staked match: 330 at hatching, then its deposit and its stashed item's carrier, 330 each. */
const VALUE = 990;

/** Polls with no deadline: the operator is shared and can be slow, so a wait reports itself instead of failing. */
async function until<T>(what: string, check: () => Promise<T | false | undefined>): Promise<T> {
  for (let i = 1; ; i++) {
    const found = await check();
    if (found !== false && found !== undefined) return found;
    if (i % 60 === 0) log(`death: still waiting for ${what}`);
    await sleep(1_000);
  }
}

const sheet = (p: Player, name: string) => p.page.getByRole("dialog", { name });
const confirm = (p: Player, name: string) => sheet(p, name).getByRole("button", { name }).click();
const panel = (p: Player) => p.page.getByTestId("death-match");
const go = (kit: Kit, p: Player, route: string) => p.page.goto(`${kit.base}#${route}`);

/** Waits for sheet `name`; a page that refuses to open it fails the act with its own sentence rather than waiting on. */
async function opened(p: Player, name: string) {
  const s = sheet(p, name), refused = p.page.getByRole("alert");
  await s.or(refused).first().waitFor();
  if (!(await s.isVisible())) throw new Error(`${p.name}'s page did not open "${name}": ${await refused.first().textContent()}`);
  return s;
}

async function lines(p: Player, name: string, want: readonly (string | RegExp)[]) {
  const got = await (await opened(p, name)).locator("ul.allows > li").allTextContents();
  assert.equal(got.length, want.length, `${name}: ${got.join(" | ")}`);
  want.forEach((w, i) => (typeof w === "string" ? assert.equal(got[i], w, name) : assert.match(got[i]!, w, name)));
}

/** The six danger lines for hero `n` at stake 330; the share is the absorb chance out of 256. */
const danger = (n: string): (string | RegExp)[] => [
  `Most you can lose: ${n}, burned for good, plus stake ${STAKE} sat. You get back ${VALUE - STAKE} sat and its bag.`,
  `${n} CAN DIE.`,
  "Energy: none.",
  /^Ends by .+\.$/,
  `If ${n} wins: +${STAKE} sat, and each expressed trait of the loser that outranks ${n}'s carried trait at its locus has a ${(ABSORB_CHANCE * 100) / 256}% chance to become ${n}'s carried trait.`,
  `There is no concession. Your page finishes the match whether ${n} is winning or losing, and so does the server.`,
];

async function deposit(kit: Kit, p: Player, serial: bigint) {
  const n = label(serial);
  await go(kit, p, `/hero/${serial}?panel=kit`);
  await p.page.getByTestId("purse").filter({ hasText: /^0 sat$/ }).waitFor();
  await p.page.getByLabel("Amount in sats").fill(String(STAKE));
  await p.page.getByRole("button", { name: `Deposit ${STAKE} sat` }).click();
  await confirm(p, `Fund hero ${n}`);
  await sheet(p, `Deposit into hero ${n}`).waitFor();
  await confirm(p, `Deposit into hero ${n}`);
  await p.page.getByTestId("purse").filter({ hasText: new RegExp(`^${STAKE} sat$`) }).waitFor();
}

async function post(kit: Kit, p: Player, serial: bigint, stake: number, item?: string) {
  await until(`the server's view of hero ${label(serial)}`, async () => {
    const res = await fetch(new URL(`/api/heroes/${serial}`, kit.base));
    const seen = res.ok ? ((await res.json()) as { txid?: string }).txid : undefined;
    return seen !== undefined && seen === (await heroBySerial(kit.world, serial))?.coin.txid;
  });
  await go(kit, p, "/arena?mode=death");
  await p.page.getByText("It stays open for up to 24 hours, as long as the hero's coin allows.").waitFor();
  await p.page.getByRole("button", { name: "Custom stake" }).click();
  await p.page.getByLabel("Stake in sats").fill(String(stake));
  if (item) await p.page.getByRole("combobox", { name: /^Item/ }).selectOption({ label: item });
  await p.page.getByRole("button", { name: "Post challenge" }).click();
}

const declares = (n: string, item: string) => `${n} declares ${item}, which counts only while ${n} still holds one when the fight is revealed.`;

const act: Act = async (kit) => {
  const { world } = kit;
  const a = await kit.player("A"), b = await kit.player("B");
  for (const p of [a, b]) p.page.setDefaultTimeout(0);
  const hero = (serial: bigint) => until(`hero ${label(serial)} on the ledger`, () => heroBySerial(world, serial));
  const both = (fn: () => Promise<void>) => kit.fault(a.seen, REFUSED_STEP, () => kit.fault(b.seen, REFUSED_STEP, fn));
  await kit.fund(a, 20_000);
  await kit.fund(b, 20_000);
  const ha = await kit.summon(a), hb = await kit.summon(b);
  await kit.hatched(ha);
  await kit.hatched(hb);
  await deposit(kit, a, ha);
  await deposit(kit, b, hb);
  const na = label(ha), nb = label(hb);
  const posting = `Post a death match for hero ${na}`, accepting = `Accept the death match with hero ${nb}`;

  log("refused: A withdraws all while B's accept sheet is open");
  await post(kit, a, ha, 0);
  await opened(a, posting);
  await confirm(a, posting);
  await a.page.getByText(`Posted. Hero ${na}'s challenge is on the board.`).waitFor();
  await a.page.getByRole("button", { name: `Withdraw all for ${na}` }).click();
  await opened(a, `Withdraw all for hero ${na}`);
  await go(kit, b, "/arena?mode=death");
  const row = b.page.getByRole("listitem", { name: `Challenge from hero ${na}` });
  await row.getByText("permanent", { exact: true }).waitFor();
  await kit.shot(b.page, "death-board");
  await row.getByRole("button", { name: `Accept with ${nb}` }).click();
  await opened(b, accepting);
  const kept = (await hero(hb)).coin.txid, keptBalance = await balance(b.page);
  await confirm(a, `Withdraw all for hero ${na}`);
  await a.page.getByText(`Withdrawn. No open challenge or stud offer of hero ${na} can start any more.`).waitFor();
  await kit.fault(b.seen, REFUSED_STEP, async () => {
    await confirm(b, accepting);
    await panel(b).getByText("This challenge changed before it started. Nothing was spent.").waitFor();
  });
  assert.equal((await hero(hb)).coin.txid, kept, "the refused start spent nothing of B's hero");
  assert.equal(await balance(b.page), keptBalance, "the refused start spent nothing of B's wallet");
  await kit.shot(b.page, "refused");
  await panel(b).getByRole("button", { name: "Back to the death-match tab" }).click();
  await b.page.getByRole("heading", { name: "Death match", exact: true }).waitFor();

  log(`death match: ${STAKE} staked, posted declaring Swift Boots, accepted from a link without the tab in it declaring Lucky Charm`);
  await stashed(kit, a, ha, BOOTS);
  await stashed(kit, b, hb, CHARM);
  await post(kit, a, ha, STAKE, "Swift Boots (initiative +2)");
  await lines(a, posting, [
    new RegExp(`^Anyone can start this death match with ${na} until .+, until ${na} enters any session, or until you withdraw\\.$`), declares(na, "Swift Boots (initiative +2)"), ...danger(na),
  ]);
  await kit.shot(a.page, "post-sheet", false);
  await confirm(a, posting);
  await a.page.getByText(`Posted. Hero ${na}'s challenge is on the board.`).waitFor();
  const yours = a.page.getByRole("listitem", { name: `Your challenge with hero ${na}` });
  await yours.getByRole("button", { name: "Copy link" }).click();
  await yours.getByText("Link copied. Whoever opens it can accept this challenge.").waitFor();
  const link = await a.page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /#\/arena\/accept\?mode=death&o=[\w-]+$/, "the copied link opens the death-match tab");
  await kit.shot(a.page, "death-yours");
  await b.page.goto(link.replace("mode=death&", ""));
  await b.page.waitForURL(link);
  const linked = b.page.getByRole("region", { name: "Challenge from a link" });
  await linked.getByText(/^\d+%$/).waitFor();
  await kit.shot(b.page, "death-link");
  await linked.getByRole("button", { name: `Accept with ${nb}` }).click();
  const odds = new RegExp(`^${na} rates \\d+, and ${nb} won \\d+% of 256 practice fights against it\\.$`);
  const anyone = new RegExp(`^Anyone holding both signatures can start ${nb}'s death match against ${na} until \\d\\d:\\d\\d:\\d\\d; this page starts it now\\.$`);
  await lines(b, accepting, [odds, ...danger(nb), anyone]);
  await sheet(b, accepting).getByRole("combobox", { name: /^Item/ }).selectOption({ label: "Lucky Charm (fortune +2)" });
  await sheet(b, accepting).getByText(declares(nb, "Lucky Charm (fortune +2)"), { exact: true }).waitFor();
  await lines(b, accepting, [odds, declares(nb, "Lucky Charm (fortune +2)"), ...danger(nb), anyone]);
  await kit.shot(b.page, "accept-sheet", false);
  const before = new Map([[a, await balance(a.page)], [b, await balance(b.page)]]);
  let genomes = new Map<bigint, Uint8Array>();
  await both(async () => {
    await confirm(b, accepting);
    const pair = await until(`${na} and ${nb} in the death match`, async () => {
      const hs = await Promise.all([heroBySerial(world, ha), heroBySerial(world, hb)]);
      return hs.every((h) => h?.state.mode === Mode.SESSION) && hs;
    });
    genomes = new Map(pair.map((h) => [h!.serial, h!.sheet.genome as Uint8Array]));
    await panel(b).getByText(/^Waiting for drand round \d+, due in -?\d+ s\.$|^Drand round \d+ /).first().waitFor();
    for (const line of ["Swift Boots, held", "Lucky Charm, held"]) await panel(b).getByText(line, { exact: true }).waitFor();
    await kit.shot(b.page, "death-waiting");
    await go(kit, a, "/");
    await a.page.getByTestId("next").filter({ hasText: /^In a death match$/ }).waitFor();
    await kit.shot(a.page, "roster-death");
    await Promise.all([a.page.goto("about:blank"), b.page.goto("about:blank")]);
  });

  const buried = await until("the world's server to bury the loser", async () => {
    for (const serial of [ha, hb]) {
      const fate = await fateOf(world, serial).catch(() => undefined);
      if (fate?.kind === "buried") return { serial, fate };
    }
    return undefined;
  });
  const l = buried.serial, w = buried.fate.by;
  const [winner, loser] = w === ha ? [a, b] : [b, a];
  log(`death match: ${label(l)} lost to ${label(w)}, buried by ${buried.fate.txid}`);
  const keeps = readFileSync(join(evidence, "coordination-server.log"), "utf8").split("\n").filter((s) => s.startsWith("{")).map((s) => JSON.parse(s) as Record<string, unknown>);
  assert.ok(keeps.some((k) => k.step === "keep" && k.fn === "bury" && k.arkTxid === buried.fate.txid && (k.serials as string[]).includes(String(l))), "the world's server took the burial");

  await go(kit, loser, "/");
  await loser.page.getByText("No heroes yet").waitFor();
  await go(kit, loser, `/hero/${l}`);
  const stone = loser.page.getByTestId("headstone");
  assert.equal(await stone.locator(".cause").textContent(), `Lost a death match to ${label(w)}; ${VALUE - STAKE} sat and its bag went to your wallet.`);
  await kit.shot(loser.page, "headstone");
  await stone.getByRole("link", { name: "Replay the fight" }).click();
  await loser.page.getByRole("button", { name: "Jump to the end" }).click();
  const fight = parseFightLink(new URL(loser.page.url()).hash.slice(1));
  if ("error" in fight) throw new Error(`the headstone's replay link: ${fight.error}`);
  const side = [fight.a, fight.b].findIndex((x) => "genome" in x && hex.encode(x.genome) === hex.encode(genomes.get(w)!));
  assert.notEqual(side, -1, "the replay names the survivor's genome on one side");
  const itemOf = (serial: bigint) => [fight.a, fight.b].flatMap((x) => ("genome" in x && hex.encode(x.genome) === hex.encode(genomes.get(serial)!) ? [x.item] : []));
  assert.deepEqual([itemOf(ha), itemOf(hb)], [[BOOTS], [CHARM]], "the headstone's replay arms each side with the item it declared");
  for (const effect of ["initiative", "fortune"]) await loser.page.getByRole("heading", { name: new RegExp(`^Hero, level \\d+, with an item of \\+2 ${effect}$`) }).waitFor();
  await loser.page.locator(`.frame.side-${side === 0 ? "a" : "b"}.win`).waitFor();
  await kit.shot(loser.page, "replay");

  await go(kit, winner, `/hero/${w}`);
  await panel(winner).getByText("Won the fight.").waitFor();
  const took = tookOf(genomes.get(w)!, (await hero(w)).sheet.genome as Uint8Array);
  const said = (await panel(winner).locator(".took").textContent())!;
  if (!took.length) assert.equal(said, `${label(l)} is dead. ${label(w)} took nothing.`);
  else assert.ok(said.startsWith(`${label(l)} is dead. ${label(w)} took `) && said.split("→").length - 1 === took.length, `${said} names ${took.length} loci`);
  await panel(winner).getByText(`+${STAKE} sat to your wallet`).waitFor();
  await panel(winner).getByRole("button", { name: "Verify the fight" }).click();
  await panel(winner).getByText(/^Verified: drand round \d+ decides this death match as the ledger buried it\.$/).waitFor();
  await kit.shot(winner.page, "death-won");
  for (const p of [winner, loser]) {
    // A wallet holding an asset keeps one carrier's sats out of its available balance; the loser's now holds its hero's item.
    const want = before.get(p)! + (p === winner ? STAKE : VALUE - STAKE - Number(CARRIER));
    await until(`${p.name}'s balance of ${want}`, async () => (await balance(p.page)) === want);
  }
};
export default act;
