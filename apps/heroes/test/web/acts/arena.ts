// Two players duel: a staked duel the loser's page concedes, a challenge withdrawn under an open accept sheet, and a duel accepted by link and fought step by step.
import assert from "node:assert/strict";
import { Mode } from "@arkade/packet-state";
import { heroBySerial } from "../../../src/world/heroes.ts";
import type { Hero } from "../../../src/world/ledger.ts";
import { LONG, SHORT, balance, label, text, waitFor, type Act, type Kit, type Player } from "../kit.ts";
import { log } from "../lib.ts";

export const server = true;

const DUEL = 20 * 60_000;
const REFUSED_STEP = [/^http [45]\d\d POST \S+\/v1\/tx\/(submit|finalize)$/, /console\.error Failed to load resource: the server responded with a status of [45]\d\d /];

const hero = async (kit: Kit, serial: bigint): Promise<Hero> => waitFor(`hero ${serial} on the ledger`, () => heroBySerial(kit.world, serial));
const sheet = (p: Player, name: string) => p.page.getByRole("dialog", { name });
const confirm = (p: Player, name: string) => sheet(p, name).getByRole("button", { name }).click();
const panel = (p: Player) => p.page.getByTestId("duel");

async function deposit(kit: Kit, p: Player, serial: bigint, sats: number) {
  const n = label(serial), shown = sats.toLocaleString("en-US");
  await p.page.goto(`${kit.base}#/hero/${serial}`);
  await p.page.getByTestId("purse").filter({ hasText: /^0 sat$/ }).waitFor(LONG);
  await p.page.getByLabel("Amount in sats").fill(String(sats));
  await p.page.getByRole("button", { name: `Deposit ${shown} sat` }).click();
  await confirm(p, `Fund hero ${n}`);
  await sheet(p, `Deposit into hero ${n}`).waitFor(LONG);
  await confirm(p, `Deposit into hero ${n}`);
  await p.page.getByTestId("purse").filter({ hasText: new RegExp(`^${shown} sat$`) }).waitFor(LONG);
  assert.equal((await hero(kit, serial)).coin.value, 330 + sats, "the deposit is on the ledger");
}

async function served(kit: Kit, serial: bigint) {
  await waitFor(`the server's view of hero ${serial}`, async () => {
    const res = await fetch(new URL(`/api/heroes/${serial}`, kit.base));
    const seen = res.ok ? ((await res.json()) as { txid?: string }).txid : undefined;
    return seen === (await hero(kit, serial)).coin.txid ? true : undefined;
  });
}

async function post(kit: Kit, p: Player, serial: bigint, o: { stake: number; auto: boolean }) {
  const n = label(serial);
  await served(kit, serial);
  await p.page.goto(`${kit.base}#/arena`);
  await p.page.getByLabel("Stake in sats").fill(String(o.stake));
  await p.page.getByLabel("Auto-concede in this challenge").setChecked(o.auto);
  await p.page.getByRole("button", { name: "Post challenge" }).click();
  const s = sheet(p, `Post a challenge for hero ${n}`);
  await s.getByText(new RegExp(`^Anyone can start this duel with ${n} until .+, until ${n} enters any session, or until you withdraw\\.$`)).waitFor(LONG);
  const staked = o.stake ? `Stake ${o.stake} sat from ${n}'s purse. If ${n} loses: −${o.stake} sat.` : "Nothing is staked.";
  await s.getByText(`Once started, ${n} is locked up to 1 h. ${staked} ${n} cannot die. It spends no energy.`).waitFor(SHORT);
  assert.equal(await s.getByText(/^Auto-concede: /).count(), o.auto ? 1 : 0, "the auto-concede line follows the choice");
  return s;
}

async function accept(p: Player, from: bigint, serial: bigint, stake: number, auto: boolean, where = p.page.getByRole("listitem", { name: `Challenge from hero ${label(from)}` })) {
  const k = label(serial);
  await p.page.getByLabel("Auto-concede in duels I accept").setChecked(auto);
  await where.getByRole("button", { name: `Accept with ${k}` }).click({ timeout: LONG.timeout });
  const s = sheet(p, `Accept with hero ${k}`);
  await s.getByText(stake ? `${k} accepts: stake ${stake} sat from ${k}'s purse.` : `${k} accepts: nothing is staked.`).waitFor(LONG);
  await s.getByText(/^Anyone holding both signatures can start it until \d\d:\d\d:\d\d; this page starts it now\.$/).waitFor(SHORT);
  const facts = s.getByTestId("facts");
  await facts.getByText(`${stake} sat`).waitFor(SHORT);
  assert.match((await facts.textContent()) ?? "", /Can dieNoEnergyNoneEnds by/, "the four facts");
  assert.equal(await s.getByText(/^Auto-concede: /).count(), auto ? 1 : 0, "the auto-concede line follows the choice");
  return s;
}

async function modes(kit: Kit, serials: readonly bigint[], mode: bigint) {
  await waitFor(`heroes ${serials.join(", ")} in mode ${mode}`, async () =>
    (await Promise.all(serials.map((s) => hero(kit, s)))).every((h) => h.state.mode === mode) ? true : undefined, DUEL);
}

const act: Act = async (kit) => {
  const a = await kit.player("A"), b = await kit.player("B");
  await kit.fund(a, 20_000);
  await kit.fund(b, 20_000);
  const ha = await kit.summon(a), hb = await kit.summon(b);
  await kit.hatched(ha);
  await kit.hatched(hb);
  await deposit(kit, a, ha, 330);
  await deposit(kit, b, hb, 330);
  const na = label(ha), nb = label(hb);
  const both = (fn: () => Promise<void>) => kit.fault(a.seen, REFUSED_STEP, () => kit.fault(b.seen, REFUSED_STEP, fn));

  log("duel 1: 330 staked, auto-concede on");
  const postSheet = await post(kit, a, ha, { stake: 330, auto: true });
  await kit.shot(a.page, "post-sheet", false);
  await confirm(a, `Post a challenge for hero ${na}`);
  await text(a.page, `Posted. Hero ${na}'s challenge is on the board.`);
  await postSheet.waitFor({ state: "detached", ...SHORT });
  await a.page.getByRole("listitem", { name: `Your challenge with hero ${na}` }).waitFor(LONG);
  await kit.shot(a.page, "arena-yours");
  await b.page.goto(`${kit.base}#/arena`);
  await b.page.getByRole("listitem", { name: `Challenge from hero ${na}` }).getByText(/^\d+%$/).waitFor(LONG);
  await kit.shot(b.page, "arena-board");
  await accept(b, ha, hb, 330, true);
  await kit.shot(b.page, "accept-sheet", false);
  const before = { a: await balance(a.page), b: await balance(b.page) };
  await both(async () => {
    await confirm(b, `Accept with hero ${nb}`);
    await panel(b).getByText(/^Starting the duel…$|^Waiting for drand round \d+, due in -?\d+ s\.$/).waitFor(LONG);
    await modes(kit, [ha, hb], Mode.SESSION);
    await a.page.goto(`${kit.base}#/hero/${ha}`);
    await panel(a).getByText(/^Waiting for drand round \d+/).waitFor(LONG);
    await panel(b).getByText(/^Waiting for drand round \d+/).waitFor(LONG);
    await kit.shot(b.page, "duel-waiting");
    await modes(kit, [ha, hb], Mode.IDLE);
  });
  const [ea, eb] = [await hero(kit, ha), await hero(kit, hb)];
  assert.deepEqual([ea.coin.value, eb.coin.value].toSorted((x, y) => x - y), [330, 660], "the loser's purse paid the 330 stake and the winner's kept its own");
  const [winner, loser, w, l] = ea.coin.value === 660 ? [a, b, ha, hb] as const : [b, a, hb, ha] as const;
  log(`duel 1: ${label(w)} won, ${label(l)} lost`);
  await panel(loser).getByText(/^Lost\.$/).waitFor({ timeout: DUEL });
  await panel(loser).getByText(`${label(l)} conceded.`).waitFor(SHORT);
  await panel(loser).getByText(`−330 sat from ${label(l)}'s purse`).waitFor(SHORT);
  await loser.page.getByTestId("purse").filter({ hasText: /^0 sat$/ }).waitFor(LONG);
  await kit.shot(loser.page, "duel-lost");
  await panel(winner).getByText(/^Won\.$/).waitFor({ timeout: DUEL });
  await panel(winner).getByText(`${label(l)} conceded.`).waitFor(SHORT);
  await panel(winner).getByText("+330 sat to your wallet").waitFor(SHORT);
  const gain = winner === a ? before.a + 330 : before.b + 330;
  await waitFor(`the winner's balance of ${gain}`, async () => ((await balance(winner.page)) === gain ? true : undefined));
  assert.equal(await balance(loser.page), loser === a ? before.a : before.b, "the loser's wallet is untouched");
  await panel(winner).getByRole("button", { name: "Verify the fight" }).click();
  await panel(winner).getByText(/^Verified: drand round \d+ decides this duel as the ledger settled it\.$/).waitFor(LONG);
  await kit.shot(winner.page, "duel-won");

  log("refused: A withdraws all while B's accept sheet is open");
  await post(kit, a, ha, { stake: 0, auto: true });
  await confirm(a, `Post a challenge for hero ${na}`);
  await text(a.page, `Posted. Hero ${na}'s challenge is on the board.`);
  await a.page.getByRole("button", { name: `Withdraw all for ${na}` }).click();
  await sheet(a, `Withdraw all for hero ${na}`).getByText(`Withdraws every open challenge and stud offer of ${na} at once.`).waitFor(LONG);
  await kit.shot(a.page, "withdraw-sheet", false);
  await b.page.goto(`${kit.base}#/arena`);
  const open = await accept(b, ha, hb, 0, true);
  const epoch = (await hero(kit, ha)).state.epoch as bigint;
  const kept = (await hero(kit, hb)).coin.txid, keptBalance = await balance(b.page);
  await confirm(a, `Withdraw all for hero ${na}`);
  await text(a.page, `Withdrawn. No open challenge or stud offer of hero ${na} can start any more.`);
  assert.equal((await hero(kit, ha)).state.epoch, epoch + 1n, "withdraw all moves the epoch up by one");
  await kit.fault(b.seen, REFUSED_STEP, async () => {
    await confirm(b, `Accept with hero ${nb}`);
    await open.waitFor({ state: "detached", ...SHORT });
    await panel(b).getByText("This challenge changed before it started. Nothing was spent.").waitFor(LONG);
  });
  assert.equal((await hero(kit, hb)).coin.txid, kept, "the refused start spent nothing of B's hero");
  assert.equal(await balance(b.page), keptBalance, "the refused start spent nothing of B's wallet");
  await kit.shot(b.page, "refused");
  await panel(b).getByRole("button", { name: "Back to the arena" }).click();
  await b.page.getByRole("heading", { name: "Arena", exact: true }).waitFor(SHORT);

  log("duel 2: accepted by link, auto-concede off on both sides");
  await post(kit, a, ha, { stake: 0, auto: false });
  await confirm(a, `Post a challenge for hero ${na}`);
  await text(a.page, `Posted. Hero ${na}'s challenge is on the board.`);
  const yours = a.page.getByRole("listitem", { name: `Your challenge with hero ${na}` });
  await yours.getByRole("button", { name: "Copy link" }).click();
  await yours.getByText("Link copied. Whoever opens it can accept this challenge.").waitFor(SHORT);
  const link = await a.page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /#\/arena\/accept\?o=[\w-]+$/, "the copied link opens the accept view");
  await a.page.goto(`${kit.base}#/hero/${ha}`);
  await panel(a).getByText(/^Listed: #\d+'s challenge is on the board until /).waitFor(LONG);
  await kit.shot(a.page, "duel-listed");
  await b.page.goto(link);
  const linked = b.page.getByRole("region", { name: "Challenge from a link" });
  await linked.getByText(/^\d+%$/).waitFor(LONG);
  await kit.shot(b.page, "link");
  await accept(b, ha, hb, 0, false, linked);
  await both(async () => {
    await confirm(b, `Accept with hero ${nb}`);
    await modes(kit, [ha, hb], Mode.SESSION);
    await a.page.goto(`${kit.base}#/hero/${ha}`);
    await panel(b).getByText(/^Waiting for drand round \d+/).waitFor(LONG);
    const steps = panel(b).getByRole("list", { name: "Steps on the ledger" });
    await steps.getByText("Reveal").waitFor({ timeout: DUEL });
    await steps.getByText(/^Run step \d+$/).first().waitFor(SHORT);
    await kit.shot(b.page, "duel-running");
    await modes(kit, [ha, hb], Mode.IDLE);
  });
  await panel(b).getByText(/^(Won|Lost) the fight\.$/).waitFor({ timeout: DUEL });
  await panel(b).getByText(/^Revealed, then \d+ run steps?\.$/).waitFor(SHORT);
  await panel(b).getByText("Nothing was staked.").waitFor(SHORT);
  await panel(b).getByRole("button", { name: "Verify the fight" }).click();
  await panel(b).getByText(/^Verified: drand round \d+ decides this duel as the ledger settled it\.$/).waitFor(LONG);
  await panel(a).getByText(/^(Won|Lost) the fight\.$/).waitFor({ timeout: DUEL });
  await kit.shot(b.page, "duel-fought");
  await panel(b).getByRole("link", { name: "Watch the fight" }).click();
  await b.page.getByRole("heading", { name: "Fight replay" }).waitFor(LONG);
  await b.page.getByRole("button", { name: "Jump to the end", exact: true }).click();
  assert.match(await b.page.getByTestId("fight-verdict").textContent({ timeout: SHORT.timeout }) ?? "", / wins\.$/);
  await kit.shot(b.page, "duel-replay");
};
export default act;
