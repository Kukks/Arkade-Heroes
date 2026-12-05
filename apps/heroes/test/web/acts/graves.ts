// Graves: a hunt and a breeding in History, the bred hero retired into the Graveyard with its lineage, and a death match's loser under its headstone.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import * as A from "../../../src/world/actions.ts";
import { orderEntry } from "../../../src/world/orders.ts";
import * as DM from "../../../src/world/death-match.ts";
import { MIN_LENGTH, type Pair } from "../../../src/world/duel.ts";
import { fateOf } from "../../../src/world/graves.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import * as K from "../../../src/world/kernel.ts";
import { coin, laneCoin, readHero, type Hero } from "../../../src/world/ledger.ts";
import { spend } from "../../../src/world/tx.ts";
import { enterHunt } from "../../../src/world/wilds.ts";
import { parseFightLink } from "../../../src/web/fight-link.ts";
import { fundedWallet } from "../../../tools/regtest.ts";
import { label, type Act } from "../kit.ts";
import { log, stack } from "../lib.ts";

export const server = true;

const now = () => BigInt(Math.floor(Date.now() / 1000));
const idle = (h: Hero) => h.state.mode === Mode.IDLE;

/** Polls with no deadline: the operator is shared and can be slow, so a wait reports itself instead of failing. */
async function until<T>(what: string, check: () => Promise<T | false | undefined>): Promise<T> {
  for (let i = 1; ; i++) {
    const found = await check();
    if (found !== false && found !== undefined) return found;
    if (i % 60 === 0) log(`graves: still waiting for ${what}`);
    await sleep(1_000);
  }
}

const act: Act = async (kit) => {
  const { world } = kit, url = world.manifest.operator;
  const a = await kit.player("A");
  const { page } = a;
  page.setDefaultTimeout(0);
  const go = (route: string) => page.goto(`${kit.base}#${route}`);
  const live = (serial: bigint, ok: (h: Hero) => boolean) =>
    until(`hero ${label(serial)}`, async () => { const h = await heroBySerial(world, serial); return h !== undefined && ok(h) && h; });
  const out = async (txid: string, vout: number) => readHero(world, await coin(url, txid, vout));
  const history = page.getByTestId("history"), stone = page.getByTestId("headstone");
  const said = (text: string) => history.locator("li p").filter({ hasText: text }).waitFor();

  await kit.fund(a, 24_000);
  const dam = await kit.summon(a);
  let d = await live(dam, idle);
  await page.getByRole("button", { name: /^Pay / }).waitFor();
  const sire = await kit.summon(a);
  let s = await live(sire, idle);

  const funder = await fundedWallet(stack, 6_000);
  const f = A.purseFunding(world, d, 5_500n);
  const fund = await coin(url, await funder.send({ address: f.address, amount: Number(f.amount) }), 0);
  const depositBy = now() + 600n;
  const depositSig = await a.sign(K.depositDigest({ worldId: world.worldId, serial: dam, seq: d.state.seq as bigint, notAfter: depositBy, amount: 5_500n, fund: A.fundOutpoint(world, d, fund) }));
  const deposit = A.deposit(world, d, { fund, notAfter: depositBy, sig: depositSig });
  d = await out((await spend(world, deposit.legs, deposit.spec)).arkTxid, 0);

  const t = now(), round = A.nextRound(Number(t)), fee = world.manifest.lanes[0]!.breedPrice, notAfter = t + 600n;
  const breedSig = await a.sign(K.breedDigest({ worldId: world.worldId, dam, seq: d.state.seq as bigint, sire, sireSheet: s.sheet, round: BigInt(round), fee, studFee: 0n, notAfter }));
  const bred = A.breed(world, d, s, await laneCoin(world, 0n), { t, round, fee, studFee: 0n, notAfter, sig: breedSig });
  const bredTx = (await spend(world, bred.legs, bred.spec)).arkTxid;
  d = await out(bredTx, 0);
  const child = (await out(bredTx, 2)).serial;

  const ht = now();
  const entry = await enterHunt(world, d, { element: 0, depth: 0, length: 600n, t: ht, notAfter: ht + 300n, sign: a.sign });
  const entered = (await spend(world, entry.legs, entry.spec)).arkTxid;
  await live(dam, (h) => idle(h) && h.coin.txid !== bredTx && h.coin.txid !== entered);
  await live(child, idle);

  await go(`/hero/${dam}`);
  const hunt = history.locator("li").filter({ hasText: "a hunt against a wild" });
  await hunt.waitFor();
  await said(`Bred with ${label(sire)} as dam; the egg is ${label(child)}.`);
  const won = (await hunt.locator("p").first().textContent())!.startsWith("Won");
  await kit.shot(page, "history");
  await hunt.getByRole("link", { name: "Replay this fight" }).click();
  await page.getByRole("button", { name: "Jump to the end" }).click();
  assert.equal(await page.getByTestId("headline").textContent(), won ? "You won" : "You lost", "the replay ends as History says the hunt did");

  const m = label(child);
  await go(`/hero/${child}`);
  await page.getByRole("region", { name: "Retire", exact: true }).getByRole("button", { name: `Retire ${m}`, exact: true }).click();
  await page.getByRole("dialog", { name: `Retire hero ${m}` }).getByRole("button", { name: `Retire hero ${m}`, exact: true }).click();
  await until(`${m} to leave the ledger`, async () => (await heroBySerial(world, child)) === undefined);

  const listed = async (serial: bigint, says: string) => {
    const entry = page.getByTestId(`grave-${serial}`);
    await until(`the graveyard to list ${label(serial)}`, async () => {
      await go("/");
      await go("/graveyard");
      await page.getByRole("heading", { name: "Graveyard", exact: true }).waitFor();
      await page.getByText("Reading the graveyard…").waitFor({ state: "detached" });
      return (await entry.count()) > 0 || (await sleep(2_000), false);
    });
    await entry.and(page.locator('[data-state="checked"]')).waitFor();
    assert.equal(await entry.locator(".what").textContent(), says);
    assert.match((await entry.locator(".when").textContent())!, /^\d\d\/\d\d\/\d{4}, /);
  };
  await listed(child, "Retired");
  await kit.shot(page, "graveyard-retired");

  await go(`/grave/${child}`);
  await stone.waitFor();
  assert.equal(await stone.locator(".cause").textContent(), "Retired");
  assert.match((await stone.locator(".hud").textContent())!, /^retired · \d\d\/\d\d\/\d{4}, /);
  for (const [role, parent] of [["Dam", dam], ["Sire", sire]] as const) {
    const link = stone.locator(".kv > div").filter({ hasText: role }).getByRole("link");
    assert.deepEqual([await link.textContent(), await link.getAttribute("href")], [label(parent), `#/hero/${parent}`], role);
  }
  await kit.shot(page, "headstone-retired");
  await stone.getByRole("link", { name: label(dam), exact: true }).click();
  await page.getByRole("heading", { name: `Hero ${label(dam)}`, exact: true }).waitFor();

  [d, s] = await Promise.all([live(dam, idle), live(sire, idle)]);
  const t2 = now();
  const order = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, d, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: t2 + 600n }, a.sign);
  const acceptance = await DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, d, s, t2 + 600n, a.sign);
  const engage = DM.engageDeathMatch(world, d, s, order, acceptance, t2 - 2n);
  const engaged = (await spend(world, engage.legs, engage.spec)).arkTxid;
  const pair: Pair = [await out(engaged, 0), await out(engaged, 1)];
  const winner = await until("the server to bury the death match's loser", async () => {
    for (const h of [dam, sire]) {
      const f = await fateOf(world, h).catch(() => undefined);
      if (f?.kind === "buried") return f.by;
    }
    return undefined;
  });
  const loser = winner === dam ? sire : dam;
  log(`graves: ${label(loser)} lost the death match to ${label(winner)}`);

  await go(`/grave/${loser}`);
  await stone.waitFor();
  // At stake 0 the loser's owner gets its whole coin back.
  const whole = pair.find((h) => h.serial === loser)!.coin.value;
  assert.equal(await stone.locator(".cause").textContent(), `Lost a death match to ${label(winner)}; ${whole.toLocaleString("en-US")} sat and its bag went to your wallet.`);
  assert.match((await stone.locator(".hud").textContent())!, /^died · \d\d\/\d\d\/\d{4}, /);
  await kit.shot(page, "headstone-buried");
  await stone.getByRole("link", { name: "Replay the fight" }).click();
  await page.getByRole("button", { name: "Jump to the end" }).click();
  const link = parseFightLink(new URL(page.url()).hash.slice(1));
  if ("error" in link) throw new Error(`the headstone's replay link: ${link.error}`);
  const genome = hex.encode(pair.find((h) => h.serial === winner)!.sheet.genome as Uint8Array);
  const side = [link.a, link.b].findIndex((x) => "genome" in x && hex.encode(x.genome) === genome);
  assert.notEqual(side, -1, "the replay names the winner's genome on one side");
  await page.locator(`.frame.side-${side === 0 ? "a" : "b"}.win`).waitFor();
  await kit.shot(page, "replay-death-match");

  await go(`/hero/${winner}`);
  await said(`Won a death match against ${label(loser)}.`);
  await kit.shot(page, "history-survivor");

  await listed(loser, `Lost a death match to ${label(winner)}`);
  await page.getByTestId(`grave-${child}`).and(page.locator('[data-state="checked"]')).waitFor();
  await kit.shot(page, "graveyard");
};
export default act;
