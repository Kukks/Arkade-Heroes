import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { duelRound, rating } from "../engine/duel.ts";
import { block, levelOf } from "../engine/fight.ts";
import { gen0Genome } from "../engine/genome.ts";
import { duelTerms, ran, revealed, type Pair } from "./duel.ts";
import { kindId } from "./forge.ts";
import * as K from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { MARGIN, coinLists, needs, nextStep, withPartner, type Seen, type Step } from "./sessions.ts";
import type { Stock } from "./wilds.ts";
import { duelCap, moduleAt, moduleMap, type Derived, type World } from "./world.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/wilds.json", import.meta.url), "utf8"));
const dm = JSON.parse(readFileSync(new URL("../../test/vm/testdata/death-match.json", import.meta.url), "utf8"));
const RENEW = 43_200;
const huntState = decode(State, hex.decode(f.won.state));
const world = listing({
  manifest: { renewWindow: RENEW },
  wilds: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), huntState.sessionModule as Uint8Array) },
  duel: { pkScript: hex.decode("5120" + "06".repeat(32)) },
  deathMatch: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(dm.module)) },
  assets: { hero: "" }, hero: () => ({}), heroScript: () => new Uint8Array(34),
});
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: 330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [], commitmentTxids: [], ...over,
});

const deadline = Number(huntState.sessionExpiry);
const hunter: Hero = { serial: BigInt(f.serial), slot: 0, coin: coin({ value: f.value, expiresAt: deadline + 2 * RENEW }), sheet: decode(Sheet, hex.decode(f.sheet)), state: huntState };
const stock = (over: Partial<Stock> = {}): Stock => ({ ...coin({ script: hex.encode(world.wilds.pkScript), value: 2_000, expiresAt: deadline + RENEW }), trophy: 100n, ...over });
const hunt = (entry: string, over: Partial<Seen> = {}): Seen => ({ heroes: [hunter], rolls: [hex.decode(entry)], stock: [stock()], pool: [], ...over });
const due = timeOfRound(f.round, EVMNET) + 2;
const sig = hex.decode(f.signatures.hunt);

test("a hunt waits for its round, asks for the beacon, then settles on a stock coin that can pay the outcome", () => {
  assert.equal(nextStep(world, hunt(f.won.entry), due - 1), undefined);
  assert.deepEqual(nextStep(world, hunt(f.won.entry), due), { fn: "beacon", round: f.round });
  const s = stock();
  const won = nextStep(world, hunt(f.won.entry, { stock: [s], beacon: sig }), due);
  assert.ok(won?.fn === "hunt");
  assert.equal(won.coin, s);
  assert.deepEqual(won.heroes, [hunter]);
  const lost = nextStep(world, hunt(f.lost.entry, { stock: [stock({ value: 330, trophy: 0n })], beacon: sig }), due);
  assert.equal(lost?.fn, "hunt", "a loss needs no loot carrier and no TROPHY");
  for (const poor of [stock({ trophy: 4n }), stock({ value: 659 })]) {
    assert.equal(nextStep(world, hunt(f.won.entry, { stock: [poor], beacon: sig }), due), undefined, "a win the stock cannot pay");
  }
});

test("a hunt at a second Wilds script pays the trophy named by its own entry", async (t) => {
  const first = moduleAt(world, world.wilds.pkScript.slice(2));
  assert.ok(first?.contract);
  const firstTrophy = "aa".repeat(32) + "0000", trophy = "bb".repeat(32) + "0000";
  const script = "5120" + "08".repeat(32), pkScript = Uint8Array.from(hex.decode(script));
  const alternate = listing({ wilds: { pkScript } });
  const second: Derived = { ...first, id: "wilds.2", script, args: { trophy }, contract: alternate.wilds };
  const versioned = {
    ...world, manifest: { ...world.manifest, operator: "http://operator", wilds: { trophy: firstTrophy, stockWindow: RENEW * 2 } },
    modules: moduleMap([{ ...first, args: { trophy: firstTrophy } }, second]),
  };
  const c = coin({ script, value: 2_000, expiresAt: deadline + RENEW, assets: [{ assetId: trophy, amount: "20" }] });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    vtxos: [{ ...c, amount: c.value, outpoint: { txid: c.txid, vout: c.vout } }],
  }));
  const inventory = await coinLists(versioned)(second);
  assert.equal(inventory.stock[0]?.trophy, 20n);
  const heroes = [{ ...hunter, state: { ...huntState, sessionModule: pkScript.slice(2) } }];
  const step = nextStep(versioned, hunt(f.won.entry, { ...inventory, heroes, beacon: sig }), due);
  assert.ok(step?.fn === "hunt");
  assert.deepEqual(step.spends()[0]?.spec.assets?.find((a) => a.assetId === trophy)?.outputs, [
    { vout: 0, amount: 15n }, { vout: 2, amount: 5n },
  ]);
});

test("a hunt with no stock coin outliving it by the renewal window asks for no beacon and is aborted after its deadline", () => {
  for (const coins of [[], [stock({ expiresAt: deadline + RENEW - 1 })]]) {
    assert.equal(nextStep(world, hunt(f.won.entry, { stock: coins }), due), undefined);
    assert.equal(nextStep(world, hunt(f.won.entry, { stock: coins }), deadline + MARGIN)?.fn, "abort");
  }
});

test("past its deadline a hunt is aborted, a margin after it; within the margin before it nothing is tried", () => {
  assert.equal(nextStep(world, hunt(f.won.entry, { beacon: sig }), deadline - MARGIN), undefined);
  assert.equal(nextStep(world, hunt(f.won.entry, { beacon: sig }), deadline - MARGIN - 1)?.fn, "hunt");
  assert.equal(nextStep(world, hunt(f.won.entry), deadline + MARGIN - 1), undefined);
  const step = nextStep(world, hunt(f.won.entry), deadline + MARGIN);
  assert.ok(step?.fn === "abort");
  assert.deepEqual(step.heroes, [hunter]);
});

test("a session whose records the module cannot read is never settled, and is still aborted after its deadline", () => {
  const staged = hex.decode(f.won.entry);
  staged[8] = 1;
  for (const rolls of [[], [staged], [hex.decode(f.won.entry).fill(0xff, 10, 11)], [hex.decode(f.won.entry).fill(1, 12, 13)]]) {
    assert.equal(nextStep(world, hunt(f.won.entry, { rolls, beacon: sig }), due), undefined);
    assert.equal(nextStep(world, hunt(f.won.entry, { rolls }), deadline + MARGIN)?.fn, "abort");
  }
});

test("renewal due before the deadline aborts a session no settling step can move", () => {
  const early = { ...hunter, coin: coin({ expiresAt: due - 10 + RENEW }) };
  assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [early] }), due - 10 + MARGIN - 1), undefined);
  assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [early] }), due - 10 + MARGIN)?.fn, "abort");
  assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [early], beacon: sig }), due)?.fn, "hunt", "a settling step comes first");
});

test("a session of another module only ever gets abort; an idle hero and an egg get nothing", () => {
  const other = { ...hunter, state: { ...huntState, sessionModule: new Uint8Array(32).fill(0x77) } };
  assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [other], beacon: sig }), due), undefined);
  assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [other] }), deadline + MARGIN)?.fn, "abort");
  const idle = { ...hunter, state: K.cleared(huntState) };
  const egg = { ...hunter, state: K.eggState(hunter.serial, 5n) };
  for (const h of [idle, egg]) assert.equal(nextStep(world, hunt(f.won.entry, { heroes: [h], beacon: sig }), deadline + MARGIN), undefined);
});

const START = 1_850_000_000n;
const end = Number(START) + 3_600;
const sid = K.sessionId(K.serialOf(0n, 1n), 4n);
function duelist(minted: bigint, slot: number, module = world.duel.pkScript.slice(2), death = 0n): Hero {
  const serial = K.serialOf(0n, minted);
  const state = K.entered({ ...K.eggState(serial, 0n), mode: Mode.IDLE }, {
    module, stake: 0n, death, energy: 0n, length: 3_600n, terms: new Uint8Array(32),
    t: START, value: 330n, seq: 1n, sessionNonce: 4n, sessionId: sid, partner: K.serialOf(0n, 3n - minted),
  });
  const sheet = { ...K.eggSheet(serial, new Uint8Array(32), new Uint8Array(32)), genome: gen0Genome(sha256(Uint8Array.of(Number(minted)))) };
  return { serial, slot, coin: coin({ expiresAt: end + 2 * RENEW }), sheet, state };
}
const challenger = duelist(1n, 0), acceptor = duelist(2n, 1);
const pair: Pair = [challenger, acceptor];
const pool = coin({ script: hex.encode(world.duel.pkScript), expiresAt: end + RENEW });
const entry = (band: Uint8Array) => [encode(Roll, K.entryRoll(challenger.serial, 0, band)), encode(Roll, K.entryRoll(acceptor.serial, 1, new Uint8Array(32)))];
const duel = (rolls: Uint8Array[], over: Partial<Seen> = {}): Seen => ({ heroes: pair, rolls, stock: [], pool: [pool], ...over });
const full = entry(duelTerms(0, 0xffff_ffff));
const round = duelRound(START);
const revealAt = timeOfRound(round, EVMNET) + 2;

test("a duel before its reveal waits for the round, asks for the beacon, then reveals on a pool coin", () => {
  assert.equal(nextStep(world, duel(full), revealAt - 1), undefined);
  assert.deepEqual(nextStep(world, duel(full), revealAt), { fn: "beacon", round });
  const step = nextStep(world, duel(full, { beacon: sig }), revealAt);
  assert.ok(step?.fn === "reveal");
  assert.equal(step.coin, pool);
  assert.deepEqual(step.heroes, pair);
  assert.equal(nextStep(world, duel(full, { beacon: sig, pool: [{ ...pool, expiresAt: end + RENEW - 1 }] }), revealAt), undefined);
});

test("two listed duels at different scripts each choose only a pool coin at their own script", async (t) => {
  const first = moduleAt(world, world.duel.pkScript.slice(2));
  assert.ok(first?.contract);
  const script = "5120" + "07".repeat(32);
  const pkScript = Uint8Array.from(hex.decode(script));
  const alternate = listing({ duel: { pkScript } });
  const second: Derived = { ...first, id: "duel.2", script, contract: alternate.duel };
  const versioned = { ...world, manifest: { ...world.manifest, operator: "http://operator" }, modules: moduleMap([...world.modules.values(), second]) };
  const firstCoin = { ...pool, script: first.script };
  const secondCoin = { ...pool, script, vout: 1, expiresAt: end + RENEW + 1 };
  const secondPair: Pair = [duelist(1n, 0, pkScript.slice(2)), duelist(2n, 1, pkScript.slice(2))];
  for (const [heroes, own, other, entry] of [[pair, firstCoin, secondCoin, first], [secondPair, secondCoin, firstCoin, second]] as const) {
    const seen = duel(full, { heroes, beacon: sig, pool: [other] });
    assert.equal(nextStep(versioned, seen, revealAt), undefined, entry.id);
    const chosen = nextStep(versioned, { ...seen, pool: [other, own] }, revealAt);
    assert.ok(chosen?.fn === "reveal", entry.id);
    assert.equal(chosen.coin, own);
    const [spend] = chosen.spends();
    assert.equal(spend?.legs[0]?.contract, entry.contract);
    assert.equal(hex.encode(spend!.spec.outputs[0]!.script), entry.script);
  }

  const asked: string[] = [];
  const held = { ...firstCoin, vout: 2 };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(new URL(url).searchParams.get("scripts")!);
    return Response.json({ vtxos: [firstCoin, secondCoin, held].map((c) => ({ ...c, amount: c.value, outpoint: { txid: c.txid, vout: c.vout } })) });
  });
  const listed = coinLists(versioned, new Set([`${held.txid}:${held.vout}`]));
  const inventories = await Promise.all([listed(first), listed(second), listed(first)]);
  assert.deepEqual(inventories.map((i) => i.pool.map((c) => c.vout)), [[0], [1], [0]]);
  assert.deepEqual(asked, [first.script, second.script]);

  const life = end + RENEW + 600;
  const heroes = secondPair.map((h) => ({ ...h, coin: { ...h.coin, expiresAt: life } }));
  const rolls = revealed(secondPair, sig).map((r) => encode(Roll, r));
  assert.deepEqual(needs(versioned, duel(rolls, { heroes })), { script: second.script, from: end + RENEW, to: life });
});

test("an acceptor outside the challenger's band forfeits from the start", () => {
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(acceptor.state.xp as bigint)));
  assert.equal(nextStep(world, duel(entry(duelTerms(r + 1, r + 1))), Number(START))?.fn, "forfeit");
  assert.equal(nextStep(world, duel(entry(duelTerms(r, r))), Number(START)), undefined);
});

test("after the reveal and mid-fight a duel runs until it settles; a settled pair gets nothing", () => {
  const roundCap = duelCap(moduleAt(world, world.duel.pkScript.slice(2))!);
  let midFight = 0;
  for (let i = 0; i < 20 && !midFight; i++) {
    let rolls = revealed(pair, sha256(Uint8Array.of(i))).map((x) => encode(Roll, x)) as [Uint8Array, Uint8Array];
    for (;;) {
      assert.equal(nextStep(world, duel(rolls), revealAt + 60)?.fn, "run", `stage ${rolls[0][8]}`);
      const o = ran(pair, rolls, roundCap);
      if (o.over) break;
      rolls = o.next.map((x) => encode(Roll, x)) as [Uint8Array, Uint8Array];
      midFight = rolls[0][8]!;
    }
  }
  assert.ok(midFight > 1, "a stage after the first run was decided");
  const settled = pair.map((h) => ({ ...h, state: K.cleared(h.state) }));
  assert.equal(nextStep(world, duel(full, { heroes: settled }), revealAt + 60), undefined);
});

test("a duel past its deadline aborts both heroes; renewal due on one hero alone aborts that one", () => {
  const both = nextStep(world, duel(full), end + MARGIN);
  assert.ok(both?.fn === "abort");
  assert.deepEqual(both.heroes, pair);
  const at = Number(START) + 10;
  const early = { ...acceptor, coin: coin({ expiresAt: at - MARGIN + RENEW }) };
  const one = nextStep(world, duel(full, { heroes: [challenger, early] }), at);
  assert.ok(one?.fn === "abort");
  assert.deepEqual(one.heroes, [early]);
  const stageOne = revealed(pair, sig).map((x) => encode(Roll, x));
  assert.equal(nextStep(world, duel(stageOne, { heroes: [challenger, early] }), at)?.fn, "abort", "past the reveal the pool coin outlives that hero's life and cannot lead");
  const revealing = { ...acceptor, coin: coin({ expiresAt: revealAt - MARGIN + RENEW }) };
  assert.equal(nextStep(world, duel(full, { heroes: [challenger, revealing], beacon: sig }), revealAt)?.fn, "reveal", "a settling step comes first");
});

test("a malformed band settles nothing and does not throw", () => {
  const bad = entry(new Uint8Array(32).fill(1));
  assert.equal(nextStep(world, duel(bad, { beacon: sig }), revealAt), undefined);
  assert.equal(nextStep(world, duel(bad), end + MARGIN)?.fn, "abort");
});

test("a partner joins its hero in slot order only while they share the session", async () => {
  const known = (h: Hero) => (serial: bigint) => (serial === h.serial ? h : undefined);
  assert.deepEqual(await withPartner(world, acceptor, known(challenger)), pair);
  assert.deepEqual(await withPartner(world, challenger, known({ ...acceptor, state: K.cleared(acceptor.state) })), [challenger]);
  assert.deepEqual(await withPartner(world, challenger, known({ ...acceptor, state: { ...acceptor.state, sessionId: new Uint8Array(12) } })), [challenger]);
  assert.deepEqual(await withPartner(world, hunter, () => assert.fail("a hunter has no partner")), [hunter]);
});

test("the session keeper steps a death match as it steps a duel, instead of leaving it to the abort at its deadline", () => {
  const step = (module: Uint8Array<ArrayBuffer>, death: bigint, at: number) =>
    nextStep(world, duel(full, {
      heroes: [duelist(1n, 0, module, death), duelist(2n, 1, module, death)],
      pool: [{ ...pool, script: "5120" + hex.encode(module) }],
    }), at)?.fn;
  const match = world.deathMatch.pkScript.slice(2);
  assert.deepEqual([step(world.duel.pkScript.slice(2), 0n, revealAt), step(match, 1n, revealAt), step(match, 1n, end + MARGIN)], ["beacon", "beacon", "abort"]);
});

const matchEnd = dm.t + dm.length;
const matchPool = coin({ script: hex.encode(world.deathMatch.pkScript), expiresAt: matchEnd + RENEW });
const matchAt = timeOfRound(dm.round, EVMNET) + 2;
const fighters = (s: { states: string[] }): Pair => [0, 1].map((i) => ({
  serial: BigInt(dm.heroes[i].serial), slot: i, coin: coin({ value: dm.value, expiresAt: matchEnd + 2 * RENEW }),
  sheet: decode(Sheet, hex.decode(dm.heroes[i].sheet)), state: decode(State, hex.decode(s.states[i]!)),
})) as unknown as Pair;
const match = (s: { states: string[] }, rolls: string[], over: Partial<Seen> = {}): Seen =>
  ({ heroes: fighters(s), rolls: rolls.map((r) => hex.decode(r)), stock: [], pool: [matchPool], ...over });
const sent = (s: Step | undefined) =>
  s && "spends" in s ? s.spends().map(({ legs }) => [legs[0]!.fn, legs[0]!.contract === world.deathMatch && legs[0]!.coin === matchPool, legs.length]) : s;
const burials = Object.values(dm.burials) as { states: string[]; revealed: string[]; before: string[]; decided: string[] }[];

test("a death match waits for its round, asks for the beacon, then reveals, runs until decided and buries, each step one spend of the pair", () => {
  const { reveal } = dm;
  assert.equal(nextStep(world, match(reveal, reveal.rolls), matchAt - 1), undefined);
  assert.deepEqual(nextStep(world, match(reveal, reveal.rolls), matchAt), { fn: "beacon", round: dm.round });
  assert.deepEqual(sent(nextStep(world, match(reveal, reveal.rolls, { beacon: hex.decode(dm.signature) }), matchAt)), [["reveal", true, 3]]);
  for (const b of burials) {
    for (const [rolls, fn] of [[b.revealed, "run"], [b.before, "run"], [b.decided, "bury"]] as const) {
      const step = nextStep(world, match(b, rolls), matchAt + 60);
      assert.ok(step && step.fn !== "beacon");
      assert.deepEqual(step.heroes, fighters(b));
      assert.deepEqual(sent(step), [[fn, true, 3]]);
    }
  }
  assert.equal(nextStep(world, match(reveal, reveal.rolls, { pool: [{ ...matchPool, expiresAt: matchEnd + RENEW - 1 }] }), matchAt), undefined);
});

test("a death match forfeits an acceptor outside the challenger's range from the start; past its deadline both heroes are aborted; renewal due aborts only what cannot settle", () => {
  assert.deepEqual(sent(nextStep(world, match(dm.forfeit, dm.forfeit.rolls), dm.t)), [["forfeit", true, 3]]);
  const lapsed = nextStep(world, match(dm.reveal, dm.reveal.rolls), matchEnd + MARGIN);
  assert.ok(lapsed?.fn === "abort");
  assert.deepEqual(lapsed.heroes, fighters(dm.reveal));
  const renewing = (s: { states: string[] }) => {
    const [a, b] = fighters(s);
    return [a, { ...b, coin: coin({ expiresAt: matchAt - 10 + RENEW }) }];
  };
  assert.equal(nextStep(world, match(dm.reveal, dm.reveal.rolls, { heroes: renewing(dm.reveal) }), matchAt - 1)?.fn, "abort");
  assert.equal(nextStep(world, match(burials[0]!, burials[0]!.decided, { heroes: renewing(burials[0]!) }), matchAt)?.fn, "abort", "past the reveal the pool coin outlives that hero's life and cannot lead");
  assert.equal(nextStep(world, match(dm.reveal, dm.reveal.rolls, { heroes: renewing(dm.reveal), beacon: hex.decode(dm.signature) }), matchAt)?.fn, "reveal", "a settling step comes first");
});

test("past the reveal, once the clock is within MAX_SESSION and the renewal window of the heroes' life, the keeper leads only with a pool coin living no longer than it, and the server keeps such coins", () => {
  const stageOne = revealed(pair, sig).map((x) => encode(Roll, x));
  const life = Number(START) + 1_800 + Number(K.MAX_SESSION) + RENEW;
  const heroes = pair.map((h) => ({ ...h, coin: coin({ expiresAt: life }) }));
  const within = { ...pool, vout: 1, expiresAt: life }, longer = { ...pool, vout: 2, expiresAt: life + 1 };
  const led = (now: number) => {
    const s = nextStep(world, duel(stageOne, { heroes, pool: [within, longer] }), now);
    return s && "coin" in s ? s.coin : undefined;
  };
  assert.equal(led(Number(START) + 1_800 - MARGIN - 1), longer);
  assert.equal(led(Number(START) + 1_800 - MARGIN), within);
  assert.deepEqual(needs(world, duel(stageOne, { heroes })), { script: hex.encode(world.duel.pkScript), from: end + RENEW, to: life });
  assert.equal(needs(world, duel(full, { heroes })), undefined, "before the reveal no step holds the pool coin to the heroes' life");
  assert.equal(needs(world, duel(stageOne)), undefined, "heroes living their deadline plus MAX_SESSION and the renewal window need no coin kept");
  const short = fighters(burials[0]!).map((h) => ({ ...h, coin: coin({ expiresAt: matchEnd + RENEW }) }));
  assert.equal(needs(world, match(burials[0]!, burials[0]!.decided, { heroes: short }))?.script, hex.encode(world.deathMatch.pkScript));
});

test("the keeper reveals with the items the heroes hold, writing the records the VM rows accept, and forfeits an acceptor its held item lifts out of the band", () => {
  const gear = { txid: "ab".repeat(32) };
  const geared = { ...world, manifest: { renewWindow: RENEW, gear } } as unknown as World;
  const holding = (h: Hero, kind: number): Hero => ({ ...h, coin: { ...h.coin, assets: [{ assetId: kindId(gear, kind), amount: "1" }] } });
  const declaring = (rolls: readonly string[]) => rolls.map((r, i) => hex.encode(Uint8Array.from(hex.decode(r), (b, at) => (at === (i === 0 ? 18 : 10) ? [3, 4][i]! : b))));
  const armed = fighters(dm.reveal).map((h, i) => holding(h, [3, 4][i]!)) as unknown as Pair;
  const revealing = nextStep(geared, match(dm.reveal, declaring(dm.reveal.rolls), { heroes: armed, beacon: hex.decode(dm.signature) }), matchAt);
  assert.ok(revealing?.fn === "reveal");
  assert.equal(hex.encode(revealing.spends()[0]!.spec.packets![Roll.type]!), dm.gear.revealed["3,4"].join(""));
  const bare = nextStep(geared, match(dm.reveal, declaring(dm.reveal.rolls), { beacon: hex.decode(dm.signature) }), matchAt);
  assert.ok(bare?.fn === "reveal");
  assert.equal(hex.encode(bare.spends()[0]!.spec.packets![Roll.type]!), dm.reveal.revealed.join(""), "declared and not held");

  const duelists: Pair = [holding(challenger, 3), holding(acceptor, 4)];
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(acceptor.state.xp as bigint)));
  const banded = (low: number, high: number) => [encode(Roll, K.entryRoll(challenger.serial, 0, duelTerms(low, high, 3))), encode(Roll, K.entryRoll(acceptor.serial, 1, Uint8Array.of(4, ...new Uint8Array(31))))];
  assert.equal(nextStep(geared, duel(banded(r, r), { heroes: duelists }), Number(START))?.fn, "forfeit");
  assert.equal(nextStep(geared, duel(banded(r, r)), Number(START)), undefined, "declared and not held");
  const step = nextStep(geared, duel(banded(r + 2, r + 2), { heroes: duelists, beacon: sig }), revealAt);
  assert.ok(step?.fn === "reveal");
  assert.deepEqual(step.spends()[0]!.spec.packets![Roll.type], concatBytes(...revealed(duelists, sig, [3, 4]).map((x) => encode(Roll, x))));
});
