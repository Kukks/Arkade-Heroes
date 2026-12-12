// Two players duel: a staked duel the loser's page concedes, a challenge withdrawn under an open accept sheet, a duel accepted by link and
// fought step by step, and a staked duel one page posts declaring an item and the other accepts declaring another.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { hex } from "@scure/base";
import { EsploraProvider, InMemoryContractRepository, InMemoryWalletRepository, RestArkProvider, RestIndexerProvider, SingleKey, Wallet } from "@arkade-os/sdk";
import { Mode } from "@arkade/packet-state";
import * as A from "../../../src/world/actions.ts";
import { kindId } from "../../../src/world/forge.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { stashDigest } from "../../../src/world/kernel.ts";
import { coinsAt, held, type Hero } from "../../../src/world/ledger.ts";
import { parseManifest } from "../../../src/world/manifest.ts";
import { decodeOrder } from "../../../src/world/orders.ts";
import { spend } from "../../../src/world/tx.ts";
import { assetArg } from "../../../src/world/world.ts";
import { acceptorChance, ratingOf } from "../../../src/web/duels.ts";
import { parseFightLink } from "../../../src/web/fight-link.ts";
import { pct } from "../../../src/web/pages/challenges.ts";
import { LONG, SHORT, balance, label, text, waitFor, type Act, type Kit, type Player, type PrepareWorld } from "../kit.ts";
import { appDir, evidence, log, stack, startCoordinator } from "../lib.ts";

export const server = true;

export const prepare: PrepareWorld = async (dir, initial) => {
  const manifest = join(dir, "manifest.json"), entry = join(dir, "duel.2.json");
  const before = readFileSync(manifest, "utf8");
  assert.equal(initial.modules?.find((m) => m.id === "duel.1")?.args.roundCap, 20);
  assert.ok(!initial.modules?.some((m) => m.id === "duel.2"));
  const current = await startCoordinator(dir);
  try {
    const served = () => fetch(new URL("/world.json", current.url)).then((r) => r.text());
    assert.equal(await served(), before);
    writeFileSync(entry, JSON.stringify({
      id: "duel.2", kind: "duel", artifact: "duel", args: { poolWindow: initial.duel.poolWindow, roundCap: 4 },
      pool: { coins: 2, sats: "330" }, status: "open",
    }, null, 2));
    const tool = await promisify(execFile)(process.execPath, [
      "--import", "tsx", "tools/list-module.ts", "--manifest", manifest, "--entry", entry,
      "--esplora", stack.esploraUrl, "--wallet-key", join(dir, "funding.key"),
    ], { cwd: appDir, timeout: LONG.timeout });
    log(tool.stdout.trim());
    const listed = parseManifest(JSON.parse(readFileSync(manifest, "utf8")));
    assert.deepEqual(listed.modules?.slice(0, -1), initial.modules);
    const added = listed.modules?.at(-1);
    assert.ok(added);
    assert.equal(added.id, "duel.2");
    assert.equal(added.args.roundCap, 4);
    const pool = await waitFor("both duel.2 pool coins", async () => {
      const coins = await coinsAt(listed.operator, [added.script], true);
      return coins.length === 2 ? coins : undefined;
    });
    assert.deepEqual(pool.map((coin) => coin.value), [330, 330]);
    assert.equal(await served(), before, "the running server still serves the initial manifest bytes");
    log(`listed ${added.id} at ${added.script}, pool ${pool.map((coin) => `${coin.txid}:${coin.vout}`).join(", ")}`);
  } finally {
    await current.stop();
  }
};

const DUEL = 20 * 60_000;
const BOOTS = 3, CHARM = 4;
const REFUSED_STEP = [/^http [45]\d\d POST \S+\/v1\/tx\/(submit|finalize)$/, /console\.error Failed to load resource: the server responded with a status of [45]\d\d /];

const hero = async (kit: Kit, serial: bigint): Promise<Hero> => waitFor(`hero ${serial} on the ledger`, () => heroBySerial(kit.world, serial));
const sheet = (p: Player, name: string) => p.page.getByRole("dialog", { name });
const confirm = (p: Player, name: string) => sheet(p, name).getByRole("button", { name }).click();
const panel = (p: Player) => p.page.getByTestId("duel");

async function deposit(kit: Kit, p: Player, serial: bigint, sats: number) {
  const n = label(serial), shown = sats.toLocaleString("en-US");
  await p.page.goto(`${kit.base}#/hero/${serial}?panel=kit`);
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

const declares = (n: string, item: string) => `${n} declares ${item}, which counts only while ${n} still holds one when the fight is revealed.`;

async function post(kit: Kit, p: Player, serial: bigint, o: { stake: number; auto: boolean; item?: string; version?: "duel.1" | "duel.2" }) {
  const n = label(serial);
  await served(kit, serial);
  await p.page.goto(`${kit.base}#/arena?hero=${serial}`);
  const heroChoice = p.page.getByTestId("challenge-hero");
  assert.equal(await heroChoice.getAttribute("data-serial", LONG), serial.toString());
  assert.equal(await p.page.getByRole("link", { name: "Death matches", exact: true }).getAttribute("href"), `#/arena?mode=death&hero=${serial}`);
  if (o.version) await p.page.getByLabel("Module version").selectOption(o.version, LONG);
  await p.page.getByRole("button", { name: "Custom stake" }).click(LONG);
  await p.page.getByLabel("Stake in sats").fill(String(o.stake));
  await p.page.getByLabel("Auto-concede in this challenge").setChecked(o.auto);
  if (o.item) await p.page.getByRole("group", { name: "Duel gear" }).getByRole("button", { name: o.item, exact: true }).click(LONG);
  await p.page.getByRole("button", { name: "Post challenge" }).click();
  const s = sheet(p, `Post a challenge for hero ${n}`);
  if (o.version) {
    await s.getByTestId("facts").getByText(o.version, { exact: true }).waitFor(SHORT);
    await s.getByTestId("facts").getByText(duelRule(o.version === "duel.1" ? 20 : 4), { exact: true }).waitFor(SHORT);
  }
  await s.getByText(new RegExp(`^Anyone can start this duel with ${n} until .+, until ${n} enters any session, or until you withdraw\\.$`)).waitFor(LONG);
  const staked = o.stake ? `Stake ${o.stake} sat from ${n}'s purse. If ${n} loses: −${o.stake} sat.` : "Nothing is staked.";
  await s.getByText(`Once started, ${n} is locked up to 1 h. ${staked} ${n} cannot die. It spends no energy.`).waitFor(SHORT);
  assert.equal(await s.getByText(/^Auto-concede: /).count(), o.auto ? 1 : 0, "the auto-concede line follows the choice");
  assert.equal(await s.getByText(/ declares /).count(), o.item ? 1 : 0, "the item line follows the choice");
  if (o.item) await s.getByText(declares(n, o.item), { exact: true }).waitFor(SHORT);
  return s;
}

const duelRule = (cap: number) => `Up to ${cap} rounds, then the judges decide.`;

async function versionsOnBoard(kit: Kit, p: Player, versions: readonly { serial: bigint; id: string; cap: number; row: string }[]) {
  const response = await fetch(new URL("/api/orders", kit.base));
  assert.ok(response.ok);
  const { orders } = await response.json() as { orders: string[] };
  const posted = orders.map(decodeOrder);
  for (const { serial, id, cap, row } of versions) {
    const entry = kit.world.manifest.modules?.find((m) => m.id === id);
    const order = posted.find((o) => o.serial === serial);
    assert.ok(entry && order);
    assert.equal(`5120${hex.encode(order.module)}`, entry.script);
    const item = p.page.getByRole("listitem", { name: row });
    await item.getByText(id, { exact: true }).waitFor(LONG);
    await item.getByText(duelRule(cap), { exact: true }).waitFor(LONG);
    log(`board row: ${(await item.innerText()).replace(/\s+/g, " ")}`);
  }
  await kit.shot(p.page, "arena-versions");
}

async function accept(p: Player, from: bigint, serial: bigint, stake: number, auto: boolean, where = p.page.getByRole("listitem", { name: `Challenge from hero ${label(from)}` })) {
  const k = label(serial);
  await p.page.getByLabel("Auto-concede in duels I accept").setChecked(auto);
  await where.getByRole("button", { name: `Scout ${k}`, exact: true }).click({ timeout: LONG.timeout });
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

/** Stashes one unit of `kind` into `serial`'s bag through the world layer: genesis left the funding wallet one of each kind. */
export async function stashed(kit: Kit, p: Player, serial: bigint, kind: number): Promise<Hero> {
  const { world } = kit, id = kindId(world.manifest.gear!, kind), h = await hero(kit, serial);
  const funding = await Wallet.create({
    identity: SingleKey.fromHex(readFileSync(join(evidence, kit.name, "funding.key"), "utf8").trim()),
    operatorProvider: new RestArkProvider(stack.arkdUrl), indexerProvider: new RestIndexerProvider(stack.arkdUrl), onchainProvider: new EsploraProvider(stack.esploraUrl),
    storage: { walletRepository: new InMemoryWalletRepository(), contractRepository: new InMemoryContractRepository() }, settlement: false,
  });
  const to = A.stashFunding(world, h, id, 1n);
  const txid = await funding.send({ address: to.address, amount: Number(to.amount), assets: to.assets });
  const script = hex.encode(world.fund(h.sheet.ownerKey as Uint8Array).pkScript);
  const fund = await waitFor("the Fund coin", async () => (await coinsAt(world.manifest.operator, [script], true)).find((c) => c.txid === txid));
  const notAfter = BigInt(Math.floor(Date.now() / 1000) + 3_600);
  const sig = await p.sign(stashDigest({ worldId: world.worldId, serial, seq: h.state.seq as bigint, notAfter, asset: assetArg(id), amount: 1n, fund: A.fundOutpoint(world, h, fund) }));
  const s = A.stash(world, h, { fund, notAfter, sig });
  await spend(world, s.legs, s.spec);
  return waitFor(`hero ${serial} holding the item`, async () => {
    const x = await hero(kit, serial);
    return held(x.coin, id) === 1n ? x : undefined;
  });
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
  const postSheet = await post(kit, a, ha, { stake: 330, auto: true, version: "duel.1" });
  await kit.shot(a.page, "post-sheet", false);
  await confirm(a, `Post a challenge for hero ${na}`);
  await text(a.page, `Posted. Hero ${na}'s challenge is on the board.`);
  await postSheet.waitFor({ state: "detached", ...SHORT });
  await a.page.getByRole("listitem", { name: `Your challenge with hero ${na}` }).waitFor(LONG);
  await kit.shot(a.page, "arena-yours");
  await post(kit, b, hb, { stake: 0, auto: false, version: "duel.2" });
  await confirm(b, `Post a challenge for hero ${nb}`);
  await text(b.page, `Posted. Hero ${nb}'s challenge is on the board.`);
  await versionsOnBoard(kit, b, [
    { serial: ha, id: "duel.1", cap: 20, row: `Challenge from hero ${na}` },
    { serial: hb, id: "duel.2", cap: 4, row: `Your challenge with hero ${nb}` },
  ]);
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
  await kit.shot(loser.page, "duel-lost");
  await loser.page.getByRole("link", { name: "Kit", exact: true }).click();
  await loser.page.getByTestId("purse").filter({ hasText: /^0 sat$/ }).waitFor(LONG);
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
    const steps = (p: Player) => panel(p).getByRole("list", { name: "Steps on the ledger" });
    const stepper = await Promise.any([a, b].map((p) => steps(p).getByText("Reveal").waitFor({ timeout: DUEL }).then(() => p)))
      .catch((e: AggregateError) => { throw e.errors[0]; });
    await steps(stepper).getByText(/^Run step \d+$/).first().waitFor(SHORT);
    await kit.shot(stepper.page, "duel-running");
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

  log(`duel 3: ${nb}'s page posts a challenge declaring Swift Boots, and ${na}'s page accepts it declaring Lucky Charm`);
  await deposit(kit, loser, l, 330);
  const shod = await stashed(kit, b, hb, BOOTS), charmed = await stashed(kit, a, ha, CHARM);
  const itemPost = await post(kit, b, hb, { stake: 330, auto: false, item: "Swift Boots (initiative +2)" });
  await kit.shot(b.page, "item-post-sheet", false);
  await confirm(b, `Post a challenge for hero ${nb}`);
  await text(b.page, `Posted. Hero ${nb}'s challenge is on the board.`);
  await itemPost.waitFor({ state: "detached", ...SHORT });
  await a.page.goto(`${kit.base}#/arena`);
  const row = a.page.getByRole("listitem", { name: `Challenge from hero ${nb}` });
  await row.getByText("declares Swift Boots", { exact: true }).waitFor(LONG);
  await row.getByText(/^\d+%$/).waitFor(LONG);
  await kit.shot(a.page, "item-board");
  const itemAccept = await accept(a, hb, ha, 330, false);
  const odds = (mine: number) => `${nb} rates ${ratingOf(shod, BOOTS)}, and ${na} won ${pct(acceptorChance(shod, charmed, kit.world.manifest.duel.roundCap, BOOTS, mine))} of 256 practice fights against it.`;
  await itemAccept.getByText(odds(0), { exact: true }).waitFor(SHORT);
  await itemAccept.getByRole("combobox", { name: /^Item/ }).selectOption({ label: "Lucky Charm (fortune +2)" });
  await itemAccept.getByText(declares(na, "Lucky Charm (fortune +2)"), { exact: true }).waitFor(SHORT);
  await itemAccept.getByText(odds(CHARM), { exact: true }).waitFor(SHORT);
  log(`duel 3: the accept sheet reads "${odds(0)}" with no item and "${odds(CHARM)}" with Lucky Charm`);
  await kit.shot(a.page, "item-accept-sheet", false);
  const values = async () => [(await hero(kit, ha)).coin.value, (await hero(kit, hb)).coin.value];
  const start = await values();
  let named = "", watch = "";
  await both(async () => {
    await confirm(a, `Accept with hero ${na}`);
    await modes(kit, [ha, hb], Mode.SESSION);
    await a.page.goto(`${kit.base}#/hero/${ha}`);
    for (const line of ["Swift Boots, held", "Lucky Charm, held"]) await panel(a).getByText(line, { exact: true }).waitFor(LONG);
    const decides = panel(a).getByText(/^Drand round \d+ decides it: #\d+ wins\./);
    await decides.waitFor({ timeout: DUEL });
    named = (await decides.textContent())!.match(/(#\d+) wins/)![1]!;
    watch = (await decides.getByRole("link", { name: "Watch the fight" }).getAttribute("href"))!;
    await kit.shot(a.page, "duel-item-decided");
    await modes(kit, [ha, hb], Mode.IDLE);
  });
  const end = await values();
  const won = end[0] === start[0] ? ha : hb;
  assert.deepEqual([start[0]! - end[0]!, start[1]! - end[1]!].toSorted((x, y) => x - y), [0, 330], "the loser's purse paid the stake");
  assert.equal(named, label(won), "the page named the winner the module paid");
  const fought = parseFightLink(watch.slice(1));
  assert.ok(!("error" in fought) && "genome" in fought.a && fought.a.item === BOOTS && "genome" in fought.b && fought.b.item === CHARM, `the replay arms both sides: ${watch}`);
  await panel(a).getByText(won === ha ? /^Won the fight\.$/ : /^Lost the fight\.$/).waitFor({ timeout: DUEL });
  await panel(a).getByRole("button", { name: "Verify the fight" }).click();
  await panel(a).getByText(/^Verified: drand round \d+ decides this duel as the ledger settled it\.$/).waitFor(LONG);
  await kit.shot(a.page, "duel-item-settled");
  await a.page.getByRole("link", { name: "Record", exact: true }).click();
  const told = await waitFor("the history's replay of duel 3", async () => {
    const href = await a.page.getByTestId("history").getByRole("link", { name: "Replay this fight" }).first().getAttribute("href", { timeout: 1_000 }).catch(() => null);
    const link = href ? parseFightLink(href.slice(1)) : undefined;
    return link && !("error" in link) && hex.encode(link.seed) === hex.encode(fought.seed) ? link : undefined;
  });
  assert.ok("genome" in told.a && told.a.item === BOOTS && "genome" in told.b && told.b.item === CHARM, "the history's replay arms both sides");
  await a.page.getByRole("navigation", { name: "Hero sections" }).getByRole("link", { name: "Play", exact: true }).click();
  await panel(a).getByRole("link", { name: "Watch the fight" }).click();
  await a.page.getByRole("heading", { name: /^Hero, level \d+, with an item of \+2 initiative$/ }).waitFor(LONG);
  await a.page.getByRole("heading", { name: /^Hero, level \d+, with an item of \+2 fortune$/ }).waitFor(SHORT);
  await a.page.getByRole("button", { name: "Jump to the end", exact: true }).click();
  await a.page.locator(`.frame.side-${won === hb ? "a" : "b"}.win`).waitFor(LONG);
  await kit.shot(a.page, "duel-item-replay");
};
export default act;
