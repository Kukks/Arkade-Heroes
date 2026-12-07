import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { BEACON, timeOfRound } from "../beacon.ts";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { resolveDuel } from "../engine/duel.ts";
import { encodeBlock } from "../engine/fight.ts";
import { gen0Genome } from "../engine/genome.ts";
import * as DM from "../world/death-match.ts";
import { MIN_LENGTH, concessionDigest, duelTerms, orderDuel, ran, type Pair } from "../world/duel.ts";
import { kindId } from "../world/forge.ts";
import { CATALOG } from "../world/genesis.ts";
import * as K from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { orderEntry, postedOf } from "../world/orders.ts";
import { MARGIN } from "../world/sessions.ts";
import { moduleMap, type Contract, type World } from "../world/world.ts";
import {
  GRACE, ITEM_GONE, RENEW_FIRST, challenge, concession, decided, declaredOf, entryRefusal, freedNow, itemLine, itemsOf, liveOf, openUntil, postRefusal, ratingOf, rememberDuel,
  replayOf, settledOf,
} from "./duels.ts";
import { parseFightLink, type FightLink } from "./fight-link.ts";
import { replay } from "./fight-replay.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/duel.json", import.meta.url), "utf8"));
const dm = JSON.parse(readFileSync(new URL("../../test/vm/testdata/death-match.json", import.meta.url), "utf8"));
const OP = "http://operator.test";
const world = listing({
  worldId: hex.decode(f.worldId), duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(f.module)) },
  deathMatch: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(dm.module)) },
  wilds: { pkScript: new Uint8Array(34).fill(5) }, manifest: { renewWindow: f.renewWindow, operator: OP },
  assets: { hero: "hero" }, hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)),
});
const firstDuel = orderEntry(world, world.duel.pkScript.slice(2))!;
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: f.value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [], commitmentTxids: [], ...over,
});

interface Kind { readonly states: string[]; readonly rolls: string[] }
const pairOf = (k: Kind, values: readonly number[] = [f.value, f.value], heroes = f.heroes): Pair => heroes.map((h: { serial: string; sheet: string }, slot: number): Hero => ({
  serial: BigInt(h.serial), slot, coin: coin({ vout: slot + 1, value: values[slot]! }),
  sheet: decode(Sheet, hex.decode(h.sheet)), state: decode(State, hex.decode(k.states[slot]!)), roll: decode(Roll, hex.decode(k.rolls[slot]!)),
}));
const rollsOf = (p: Pair) => [p[0].roll!, p[1].roll!] as const;
const idleAs = (h: Hero, value: number): Hero => ({ ...h, coin: { ...h.coin, txid: "ab".repeat(32), value }, state: K.cleared(h.state) });

const round = f.friendly.round as number;
const drawn = timeOfRound(round, BEACON);
const sig = hex.decode(f.friendly.signature);
const deadline = f.t + f.length;

function beacon(t: TestContext, signature: string = f.friendly.signature) {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ round, signature }));
  });
  return urls;
}

const staked = pairOf(f.staked);
const seen = { heroes: staked, rolls: f.staked.rolls.map((r: string) => hex.decode(r)), stock: [], pool: [coin({ script: hex.encode(world.duel.pkScript), expiresAt: deadline + f.renewWindow })] };
const step = { fn: "beacon", round } as const;
const beaconLoser = (p: Pair, cap = f.roundCap) => {
  const w = resolveDuel({ genome: p[0].sheet.genome as Uint8Array, xp: p[0].state.xp as bigint, terms: duelTerms(0, 0xffff_ffff), sessionId: p[0].state.sessionId as Uint8Array },
    { genome: p[1].sheet.genome as Uint8Array, xp: p[1].state.xp as bigint }, sig, cap).winner;
  return w === 0 ? 1 : 0;
};
const loser = beaconLoser(staked);
const signs = () => {
  const signed: string[] = [];
  return { signed, sign: async (d: Uint8Array) => { signed.push(hex.encode(d)); return new Uint8Array(64); } };
};

test("the page concedes for its own loser when the player agreed to, signing the concession digest and nothing else", async (t) => {
  beacon(t);
  const { signed, sign } = signs();
  const turn = await concession(world, seen, step, drawn + 2, (h) => h === staked[loser], sign, () => true);
  assert.ok(Array.isArray(turn));
  assert.deepEqual(turn.map((s) => [s.legs[0]!.fn, s.legs[0]!.args?.at(-2)]), [["concede", BigInt(loser + 1)]]);
  assert.deepEqual(signed, [f.staked.concessions[loser]]);
});

test("without the player's agreement the loser's page reveals at once, and the winner's page waits out the server's grace first", async (t) => {
  beacon(t);
  const { signed, sign } = signs();
  const fns = (turn: Awaited<ReturnType<typeof concession>>) => (Array.isArray(turn) ? turn.map((s) => s.legs[0]!.fn) : turn);
  assert.deepEqual(fns(await concession(world, seen, step, drawn + 2, (h) => h === staked[loser], sign, () => false)), ["reveal"]);
  const winner = (h: Hero) => h === staked[1 - loser];
  assert.equal(await concession(world, seen, step, drawn + 2 + GRACE - 1, winner, sign, () => true), "wait");
  assert.deepEqual(fns(await concession(world, seen, step, drawn + 2 + GRACE, winner, sign, () => true)), ["reveal"]);
  assert.deepEqual(signed, []);
});

test("a round whose signature does not verify concedes nothing, and any other step or module is left to the keeper without a read", async (t) => {
  const urls = beacon(t, f.friendly.signature.replace(/^../, "00"));
  const { signed, sign } = signs();
  await assert.rejects(concession(world, seen, step, drawn + 2, () => true, sign, () => true));
  assert.deepEqual(signed, []);
  urls.length = 0;
  const run = { fn: "run", heroes: staked, spends: () => [] } as const;
  assert.equal(await concession(world, seen, run, drawn + 2, () => true, sign, () => true), undefined);
  const elsewhere = staked.map((h) => ({ ...h, state: { ...h.state, sessionModule: world.deathMatch.pkScript.slice(2) } }));
  assert.equal(await concession(world, { ...seen, heroes: elsewhere }, step, drawn + 2, () => true, sign, () => true), undefined);
  assert.deepEqual(urls, []);
});

const withProgram = (pair: Pair, sessionModule: Uint8Array, sessionId = pair[0].state.sessionId as Uint8Array): Pair => {
  const bind = (h: Hero): Hero => ({ ...h, state: { ...h.state, sessionModule, sessionId } });
  return [bind(pair[0]), bind(pair[1])];
};

test("an unlisted program gives no concession and neither reads a beacon nor signs", async (t) => {
  const urls = beacon(t);
  const { signed, sign } = signs();
  const heroes = withProgram(staked, new Uint8Array(32).fill(0xa2));
  assert.equal(await concession(world, { ...seen, heroes }, step, drawn + 2, () => true, sign, () => true), undefined);
  assert.equal(decided(world, heroes, sig), undefined);
  assert.equal(replayOf(world, heroes, sig), undefined);
  assert.deepEqual(urls, []);
  assert.deepEqual(signed, []);
});

test("a cap-4 duel concedes for the cap-4 loser when cap 20 picks the other hero", async (t) => {
  beacon(t);
  const program = new Uint8Array(32).fill(0xd2);
  const pkScript = concatBytes(Uint8Array.of(0x51, 0x20), program);
  const entry = { ...firstDuel, id: "duel.2", args: { ...firstDuel.args, roundCap: 4 }, contract: { pkScript } as Contract, script: hex.encode(pkScript) };
  const two = { ...world, modules: moduleMap([...world.modules.values(), entry]) };

  let flip: { heroes: Pair; loser: 0 | 1 } | undefined;
  for (let nonce = 4n; nonce < 4_004n; nonce++) {
    const heroes = withProgram(staked, program, K.sessionId(staked[0].serial, nonce));
    const loser = beaconLoser(heroes, 4), other = beaconLoser(heroes, 20);
    if (loser === other) continue;
    t.diagnostic(`nonce ${nonce}: cap 4 loses hero ${heroes[loser].serial}, cap 20 loses hero ${heroes[other].serial}`);
    flip = { heroes, loser };
    break;
  }
  assert.ok(flip, "the fixture must give distinct losers on the same seed");
  const { heroes, loser } = flip;
  assert.deepEqual(decided(two, heroes, sig), { loser });
  assert.deepEqual(decided(two, withProgram(heroes, world.duel.pkScript.slice(2)), sig), { loser: 1 - loser });
  assert.equal((parseFightLink(replayOf(two, heroes, sig)!.slice(1)) as FightLink).rounds, 4);
  const pool = coin({ script: entry.script, expiresAt: deadline + f.renewWindow });
  const { signed, sign } = signs();
  const turn = await concession(two, { ...seen, heroes, pool: [...seen.pool, pool] }, step, drawn + 2, (h) => h === heroes[loser], sign, () => true);
  assert.ok(Array.isArray(turn), "the cap-4 loser can concede");
  const leg = turn[0]?.legs[0];
  assert.ok(leg);
  assert.equal(leg.fn, "concede");
  assert.equal(leg.contract, entry.contract);
  assert.equal(leg.coin, pool);
  assert.equal(leg.args?.at(-2), BigInt(loser + 1));
  assert.deepEqual(signed, [hex.encode(concessionDigest({ worldId: world.worldId, program, sessionId: heroes[0].state.sessionId as Uint8Array, serial: heroes[loser].serial }))]);
});

test("a duel waits for its round, then is drawn; one past its deadline of at least 3,600 s is freed, and the page knows it was", async (t) => {
  assert.ok(f.length >= MIN_LENGTH && MIN_LENGTH === 3_600);
  assert.deepEqual(liveOf(world, staked, rollsOf(staked), f.t), { kind: "waiting", round, at: drawn });
  assert.deepEqual(liveOf(world, staked, rollsOf(staked), drawn), { kind: "drawn", round });
  assert.equal(liveOf(world, staked, rollsOf(staked), deadline - MARGIN - 1).kind, "drawn");
  assert.deepEqual(liveOf(world, staked, rollsOf(staked), deadline - MARGIN), { kind: "deadline" });

  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } });
  t.after(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  const inDuel = { ...staked[1], coin: { ...staked[1].coin, txid: "cd".repeat(32) } };
  const freed = idleAs(inDuel, f.value);
  t.mock.method(globalThis, "fetch", async (url: string) => new Response(JSON.stringify({
    vtxos: String(url).includes(`outpoints=${inDuel.coin.txid}:${inDuel.coin.vout}`) ? [{ outpoint: { txid: inDuel.coin.txid, vout: inDuel.coin.vout }, amount: "5330", script: "", isSpent: true, arkTxid: freed.coin.txid }] : [],
  })));
  assert.equal(await freedNow(world, freed), false, "nothing remembered");
  rememberDuel(inDuel);
  assert.equal(await freedNow(world, freed), true);
  assert.equal(await freedNow(world, { ...freed, coin: { ...freed.coin, txid: "ef".repeat(32) } }), false, "a later coin");
});

test("an acceptor outside the rating range forfeits: the page says so in session, and the stake goes to the challenger", () => {
  const pair = pairOf(f.forfeit);
  assert.deepEqual(liveOf(world, pair, rollsOf(pair), f.t), { kind: "forfeit", rating: f.acceptorRating, low: f.acceptorRating + 1, high: f.acceptorRating + 100 });
  const after = idleAs(pair[1], f.value - f.forfeit.stake);
  assert.deepEqual({ ...settledOf(world, pair, after), pair: undefined }, { how: "forfeited", pair: undefined, stake: 500n, loser: 1, runs: 0 });
});

test("a settled duel reads conceded or fought from the records before its last step, and won or lost from the coin's value", () => {
  const short = (s: ReturnType<typeof settledOf>) => [s.how, s.stake, s.loser, s.runs];
  assert.deepEqual(short(settledOf(world, staked, idleAs(staked[1], f.value - 500))), ["conceded", 500n, 1, 0]);
  assert.deepEqual(short(settledOf(world, staked, idleAs(staked[0], f.value - 500))), ["conceded", 500n, 0, 0]);
  const friendly = pairOf(f.friendly);
  assert.deepEqual(short(settledOf(world, friendly, idleAs(friendly[0], f.value))), ["conceded", 0n, undefined, 0], "no stake and no beacon read");
  assert.deepEqual(short(settledOf(world, friendly, idleAs(friendly[0], f.value), sig)), ["conceded", 0n, beaconLoser(friendly), 0]);
  const knockout = pairOf(f.runs.knockout);
  assert.deepEqual(short(settledOf(world, knockout, idleAs(knockout[0], f.value))), ["fought", 500n, f.runs.knockout.winner === 0 ? 1 : 0, f.runs.knockout.stage]);
});

test("the beacon's verdict reads the same once revealed, when the rolls hold the fight where the terms were, and names the ledger's loser", () => {
  const revealed = pairOf({ states: f.friendly.states, rolls: f.friendly.revealed });
  assert.equal(decided(world, revealed, sig)!.loser, decided(world, pairOf(f.friendly), sig)!.loser);
  for (const k of ["knockout", "cap", "tie"]) assert.equal(decided(world, pairOf(f.runs[k]), sig)?.loser, f.runs[k].winner === 0 ? 1 : 0, k);
});

const gear = { txid: "ee".repeat(32), kinds: CATALOG };
const armed = { ...world, manifest: { ...world.manifest, gear } } as unknown as World;
/** Kinds `k` declared in the entry rolls and kinds `held` on the coins, [challenger, acceptor]; both fixtures open with the challenger first. */
const declaring = (p: Pair, k: readonly [number, number], held: readonly (readonly number[])[]): Pair => p.map((h, i) => ({
  ...h, coin: { ...h.coin, assets: held[i]!.map((n) => ({ assetId: kindId(gear, n), amount: "1" })) },
  roll: { ...h.roll!, data: Uint8Array.from(h.roll!.data as Uint8Array, (b, j) => (j === (i === 0 ? 9 : 1) ? k[i]! : b)) },
})) as unknown as Pair;
const moduleLoser = (p: Pair, records: readonly string[]) => {
  let o = ran(p, [hex.decode(records[0]!), hex.decode(records[1]!)], f.roundCap);
  while (!o.over) o = ran(p, o.next.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array], f.roundCap);
  return o.winner === 0 ? 1 : 0;
};
const buriedLoser = (p: Pair, records: readonly string[]) => {
  let rolls = records.map((r) => hex.decode(r)) as [Uint8Array, Uint8Array];
  for (let s = DM.nextStep(p, rolls); s.fn === "run"; s = DM.nextStep(p, rolls)) rolls = s.next.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
  return DM.loserOf(p, rolls);
};
const replayed = (p: Pair, s: Uint8Array) => replay(parseFightLink(replayOf(armed, p, s)!.slice(1)) as FightLink).corners.map((c) => hex.encode(encodeBlock(c.block)));

test("the page's loser and replay are the records the module writes: a declared item counts while its hero holds it, in a duel and a death match", () => {
  const matches = [[f.heroes, f.friendly, f.gear.revealed, f.friendly.signature, moduleLoser], [dm.heroes, dm.reveal, dm.gear.revealed, dm.signature, buriedLoser]] as const;
  for (const [heroes, start, geared, signature, loserBy] of matches) {
    const s = hex.decode(signature);
    const cases = [[[], [], start.revealed], [[3], [], geared["3,0"]], [[], [4], geared["0,4"]], [[3], [4], geared["3,4"]]] as const;
    for (const [mine, theirs, records] of cases) {
      const p = declaring(pairOf(start, undefined, heroes), [3, 4], [mine, theirs]);
      const after = pairOf({ states: start.states, rolls: records }, undefined, heroes);
      const kinds = [mine.length ? 3 : 0, theirs.length ? 4 : 0], blocks = records.map((r: string) => r.slice(20, 70));
      assert.deepEqual([itemsOf(armed, p), itemsOf(armed, after)], [kinds, kinds], `${kinds}: before the reveal, and read back after it`);
      assert.deepEqual([replayed(p, s), replayed(after, s)], [blocks, blocks], `${kinds}`);
      assert.deepEqual([decided(armed, p, s)?.loser, decided(armed, after, s)?.loser], [loserBy(p, records), loserBy(p, records)], `${kinds}`);
    }
  }
});

test("where the acceptor's held Swift Boots turn a fight its challenger loses bare, the page names the module's loser and only the acceptor's page concedes", async (t) => {
  beacon(t);
  const b = f.gear.boots, seenBy = (p: Pair) => ({ ...seen, heroes: p, rolls: p.map((h) => encode(Roll, h.roll!)) });
  const bare = declaring(pairOf(b), [0, 3], [[], []]), shod = declaring(pairOf(b), [0, 3], [[], [3]]);
  assert.deepEqual([decided(armed, bare, sig)?.loser, decided(armed, shod, sig)?.loser, moduleLoser(shod, b.revealed)], [0, 1, 1]);
  const { signed, sign } = signs();
  assert.equal(await concession(armed, seenBy(shod), step, drawn + 2, (h) => h === shod[0], sign, () => true), "wait", "the challenger wins");
  const turns = [await concession(armed, seenBy(shod), step, drawn + 2, (h) => h === shod[1], sign, () => true), await concession(armed, seenBy(bare), step, drawn + 2, (h) => h === bare[0], sign, () => true)];
  assert.deepEqual(turns.map((turn) => Array.isArray(turn) && turn.map((s) => [s.legs[0]!.fn, s.legs[0]!.args?.at(-2)])), [[["concede", 2n]], [["concede", 1n]]]);
  assert.deepEqual(signed, [b.concessions[1], b.concessions[0]]);
});

test("a held item moves the acceptor into the challenger's band as the module rates it, and terms that declare items never make the page throw", () => {
  const out = declaring(pairOf(f.forfeit), [3, 4], [[3], []]), lifted = declaring(pairOf(f.forfeit), [3, 4], [[3], [4]]);
  assert.deepEqual(liveOf(armed, out, rollsOf(out), f.t), { kind: "forfeit", rating: f.acceptorRating, ...f.forfeit.band });
  assert.deepEqual(liveOf(armed, lifted, rollsOf(lifted), f.t), { kind: "waiting", round, at: drawn });
  assert.deepEqual([out, lifted].map((p) => settledOf(armed, p, idleAs(p[1], f.value - 500)).how), ["forfeited", "conceded"]);
  assert.equal(decided(armed, out, sig)?.loser, 1);
});

test("the session panel names each side's declared item, held or no longer held once its hero unstashed it, and after the reveal the item the module applied", () => {
  const lines = (p: Pair) => declaredOf(armed, p).filter((d) => d.kind).map((d) => itemLine(armed, d));
  assert.deepEqual(lines(declaring(pairOf(f.friendly), [3, 4], [[3], [4]])), ["Swift Boots, held", "Lucky Charm, held"]);
  assert.deepEqual(lines(declaring(pairOf(f.friendly), [3, 4], [[], [4]])), ["Swift Boots declared, no longer held: fights with none", "Lucky Charm, held"]);
  assert.deepEqual(lines(declaring(pairOf(f.friendly), [0, 0], [[3], [4]])), [], "holding an item declares none");
  assert.deepEqual(lines(pairOf({ states: f.friendly.states, rolls: f.gear.revealed["0,4"] })), ["Lucky Charm, held"]);
});

const ownerPriv = (n: number) => sha256(Uint8Array.of(0x6b, n));
function idleHero(minted: bigint, value: bigint, now: bigint): Hero {
  const serial = K.serialOf(0n, minted);
  const sheet = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(Number(minted))), new Uint8Array(32).fill(Number(minted))), genome: gen0Genome(sha256(Uint8Array.of(Number(minted)))) };
  return { serial, slot: 0, coin: coin({ value: Number(value), expiresAt: Number(now) + 2 * f.renewWindow }), sheet, state: { ...K.eggState(serial, 0n), mode: Mode.IDLE } };
}

test("entry refusals are sentences: busy, a purse short of the stake, outside the rating range, renewal due; a ready hero gets none", async () => {
  const now = 1_850_000_000n;
  const orderer = idleHero(1n, 5_330n, now), acceptor = idleHero(2n, 5_330n, now);
  const r = ratingOf(acceptor);
  const order = (low = 0, high = 0xffff_ffff) => orderDuel(world, firstDuel, orderer, { stake: 500n, length: MIN_LENGTH, low, high, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const refused = async (a: Hero, o = order()) => entryRefusal(world, firstDuel, await o, orderer, a, now);
  assert.equal(await refused(acceptor), undefined);
  const busy = { ...acceptor, state: { ...acceptor.state, mode: Mode.SESSION } };
  assert.equal(await refused(busy), "This hero is in another session. It can duel once that ends.");
  assert.equal(await refused({ ...acceptor, coin: { ...acceptor.coin, value: 430 } }), "This hero's purse holds 100 sat, less than the 500 sat stake. Deposit into its purse first.");
  assert.equal(await refused(acceptor, order(r + 1, r + 9)), `This hero rates ${r}, outside the rating range ${r + 1}–${r + 9}.`);
  assert.equal(await refused({ ...acceptor, coin: { ...acceptor.coin, expiresAt: Number(now) + f.renewWindow - 1 } }), RENEW_FIRST);
  assert.equal(await refused(orderer), "A hero cannot duel itself.");
});

test("a challenge the page will not post says why: the stake, the length, the rating range, the purse, renewal due", async () => {
  const now = 1_850_000_000n;
  const hero = idleHero(1n, 5_330n, now);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n };
  const refused = (o: Partial<typeof terms>, h = hero) => postRefusal(world, firstDuel, h, { ...terms, ...o }, now);
  assert.equal(await refused({}), undefined);
  assert.equal(await refused({ stake: 329n }), "A stake is 0, or at least 330 sat.");
  assert.equal(await refused({ length: MIN_LENGTH - 1 }), "A duel lasts 1 to 6 hours.");
  assert.equal(await refused({ low: 9, high: 8 }), "The lowest rating is above the highest.");
  assert.equal(await refused({}, { ...hero, coin: { ...hero.coin, value: 430 } }), "This hero's purse holds 100 sat, less than the 500 sat stake. Deposit into its purse first.");
  assert.equal(await refused({}, { ...hero, coin: { ...hero.coin, expiresAt: Number(now) + f.renewWindow - 1 } }), RENEW_FIRST);
});

test("a challenge declaring an item its hero no longer holds is refused in a sentence, and one its hero holds posts", async () => {
  const now = 1_850_000_000n, hero = idleHero(1n, 5_330n, now);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n, item: 3 };
  assert.equal(await postRefusal(armed, firstDuel, hero, terms, now), ITEM_GONE);
  assert.equal(await postRefusal(armed, firstDuel, { ...hero, coin: { ...hero.coin, assets: [{ assetId: kindId(gear, 3), amount: "1" }] } }, terms, now), undefined);
});

test("a challenge stays open a day, or only until the latest start its hero's coin allows, so a fresh hero can post one", async () => {
  const now = 1_850_000_000n;
  const hero = idleHero(1n, 5_330n, now);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff };
  assert.equal(await postRefusal(world, firstDuel, hero, { ...terms, expiry: now + 86_400n }, now), RENEW_FIRST);
  const until = openUntil(world, hero, MIN_LENGTH, now);
  assert.equal(until, BigInt(hero.coin.expiresAt!) - K.MAX_SESSION - BigInt(f.renewWindow) - BigInt(MIN_LENGTH));
  assert.equal(await postRefusal(world, firstDuel, hero, { ...terms, expiry: until }, now), undefined);
  assert.equal(openUntil(world, { ...hero, coin: { ...hero.coin, expiresAt: Number(now) + 200_000 } }, MIN_LENGTH, now), now + 86_400n);
  const late = { ...hero, coin: { ...hero.coin, expiresAt: Number(now + K.MAX_SESSION) + f.renewWindow + MIN_LENGTH } };
  assert.equal(await postRefusal(world, firstDuel, late, { ...terms, expiry: openUntil(world, late, MIN_LENGTH, now) }, now), RENEW_FIRST);
});

test("the page's own check of a posted challenge: a withdrawn, expired or forged one says why, and a good one gives its order", async () => {
  const now = 1_850_000_000n;
  const orderer = idleHero(1n, 5_330n, now);
  const o = postedOf(await orderDuel(world, firstDuel, orderer, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1))), orderer);
  assert.ok("order" in challenge(world, o, orderer, now));
  const bumped = { ...orderer, state: { ...orderer.state, epoch: (orderer.state.epoch as bigint) + 1n } };
  assert.deepEqual(challenge(world, o, bumped, now), { refused: "duel.1: This challenge was withdrawn, or its hero has entered a session since." });
  assert.deepEqual(challenge(world, o, orderer, now + 600n), { refused: "duel.1: This challenge has expired." });
  assert.deepEqual(challenge(world, { ...o, orderSig: new Uint8Array(64) }, orderer, now), { refused: "duel.1: This challenge was not signed by its hero's owner." });
  assert.deepEqual(challenge(world, o, undefined, now), { refused: "duel.1: The challenger's hero is no longer on the ledger." });
});
