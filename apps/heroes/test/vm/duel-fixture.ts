// Writes testdata/duel.json: Duel sessions and the records the world layer computes for each
// step, built with a placeholder module program the VM table replaces with the compiled one.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { DUEL_LEAD, FIRST_DUEL_ROUND_CAP, rating, resolveDuel } from "../../src/engine/duel.ts";
import { block, encodeBlock, equip, levelOf } from "../../src/engine/fight.ts";
import { Locus } from "../../src/engine/genome.ts";
import * as D from "../../src/world/duel.ts";
import * as K from "../../src/world/kernel.ts";
import type { Coin } from "../../src/world/ledger.ts";

const out = new URL("./testdata/duel.json", import.meta.url);
const vector = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/quicknet.json", import.meta.url), "utf8"));
const sha = (s: string) => new Uint8Array(createHash("sha256").update(s).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const party = (label: string) => ({ pub: schnorr.getPublicKey(sha(`vm-fixture/key/${label}`)), program: sha(`vm-fixture/program/${label}`) });

const worldId = sha("vm-fixture/world");
const module = sha("vm-fixture/duel-module");
const sig = new Uint8Array(Buffer.from(vector.signature, "hex"));
const VALUE = K.CARRIER + 5_000n;
const STAKE = 500n;
const LENGTH = BigInt(D.MIN_LENGTH);
const t = BigInt(vector.genesis + (vector.round - 1) * vector.period - DUEL_LEAD);
const FULL = { low: 0, high: 0xffff_ffff };
const C = K.serialOf(0n, 7n), A = K.serialOf(1n, 9n);
const idle = {
  c: { ...K.eggState(C, 0n), mode: Mode.IDLE, xp: 120n, energyAt: 1_796_000_000n, seq: 5n, epoch: 2n, sessionNonce: 3n },
  a: { ...K.eggState(A, 0n), mode: Mode.IDLE, xp: 120n, seq: 12n, sessionNonce: 8n },
};
const coin = { txid: "", vout: 0, value: Number(VALUE), script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] } satisfies Coin;

// Equal sturdy bodies, weak blows and a shielding art, so some fights reach the round cap and a cap can tie.
function genome(role: string, k: number): Uint8Array {
  const g = sha(`vm-fixture/duel/${role}/${k}`).map((b) => b % 52);
  g[2 * Locus.VIGOR] = 4 * 52 + 40;
  g[2 * Locus.MIGHT] = 0;
  g[2 * Locus.WIT] = 0;
  g[2 * Locus.ART_1] = 5;
  return g;
}

type Kind = "continues" | "knockout" | "cap" | "tie";
const KINDS = ["continues", "knockout", "cap", "tie"] as const;
const sid = (nonce: bigint) => K.sessionId(C, nonce);

function kindsOf(genomes: { c: Uint8Array; a: Uint8Array }, nonce: bigint): Kind[] {
  const r = resolveDuel({ genome: genomes.c, xp: idle.c.xp, terms: D.duelTerms(FULL.low, FULL.high), sessionId: sid(nonce) }, { genome: genomes.a, xp: idle.a.xp }, sig, FIRST_DUEL_ROUND_CAP);
  const [sa, sb] = r.fight.state;
  const end: Kind = r.fight.over ? "knockout" : sa.hp * r.b.hp === sb.hp * r.a.hp ? "tie" : "cap";
  // A knockout before the cap's step, so only the knockout settles it; a cap the acceptor wins, so the decision picks it.
  const wanted = end === "knockout" ? r.fight.rounds <= FIRST_DUEL_ROUND_CAP - D.RUN_ROUNDS : end === "tie" || r.winner === 1;
  return [...(r.fight.rounds > D.RUN_ROUNDS ? ["continues" as const] : []), ...(wanted ? [end] : [])];
}

// ponytail: a capped deterministic search over genome pairs and session nonces; lost coverage fails the gate.
function search() {
  for (let k = 0; k < 64; k++) {
    const genomes = { c: genome("challenger", k), a: genome("acceptor", k) };
    const found = new Map<Kind, bigint>();
    for (let nonce = 4n; nonce < 2_004n && found.size < KINDS.length; nonce++) {
      for (const kind of kindsOf(genomes, nonce)) if (!found.has(kind)) found.set(kind, nonce);
    }
    if (found.size === KINDS.length) return { genomes, found };
  }
  throw new Error("duel fixture: no genome pair covers every run kind");
}

const { genomes, found } = search();
const sheets = {
  c: { ...K.eggSheet(C, party("owner").pub, party("owner").program), genome: genomes.c },
  a: { ...K.eggSheet(A, party("receiver").pub, party("receiver").program), genome: genomes.a },
};
const acceptorRating = rating(block(sheets.a.genome, levelOf(idle.a.xp)));

function session(nonce: bigint, stake: bigint, band: { low: number; high: number }) {
  const terms = { module, stake, death: 0n, energy: 0n, length: LENGTH, t, value: VALUE, sessionId: sid(nonce) };
  const states = [
    K.entered(idle.c, { ...terms, terms: D.duelTerms(band.low, band.high), seq: idle.c.seq, sessionNonce: nonce, partner: A }),
    K.entered(idle.a, { ...terms, terms: new Uint8Array(32), seq: idle.a.seq + 1n, sessionNonce: idle.a.sessionNonce, partner: C }),
  ] as const;
  const pair = [{ serial: C, slot: 0, coin, sheet: sheets.c, state: states[0] }, { serial: A, slot: 1, coin, sheet: sheets.a, state: states[1] }] as const satisfies D.Pair;
  const rolls = [K.entryRoll(C, 0, D.duelTerms(band.low, band.high)), K.entryRoll(A, 1, new Uint8Array(32))];
  return {
    pair,
    json: {
      nonce: Number(nonce), stake: Number(stake), band,
      states: states.map((s) => hex(encode(State, s))), cleared: states.map((s) => hex(encode(State, K.cleared(s)))),
      rolls: rolls.map((r) => hex(encode(Roll, r))),
      concessions: pair.map((h) => hex(D.concessionDigest({ worldId, program: module, sessionId: sid(nonce), serial: h.serial }))),
    },
  };
}

const enc = (records: readonly RecordData[]) => records.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];

export function geared(pair: D.Pair, sig: Uint8Array, kinds: readonly [number, number]): string[] {
  const records = D.revealed(pair, sig, kinds).map((r) => encode(Roll, r));
  pair.forEach((h, i) => {
    const bare = block(h.sheet.genome as Uint8Array, levelOf(h.state.xp as bigint));
    const want = hex(encodeBlock(equip(bare, kinds[i]!)));
    if (hex(records[i]!.subarray(10, 35)) !== want || (kinds[i] !== 0) === (want === hex(encodeBlock(bare)))) throw new Error(`gear ${kinds}: hero ${i}'s block`);
  });
  return records.map(hex);
}

// Swift Boots and Lucky Charm: flat rises, so every block they touch changes.
export const GEARED = [[3, 0], [0, 4], [3, 4]] as const;

/** The step a run row starts from: the first for `continues`, the settling one otherwise. */
function runRow(kind: Kind, nonce: bigint, roundCap: number, kinds: readonly [number, number] = [0, 0]) {
  const s = session(nonce, STAKE, FULL);
  let rolls = enc(D.revealed(s.pair, sig, kinds));
  for (let stage = 1; ; stage++) {
    const o = D.ran(s.pair, rolls, roundCap);
    if (kind === "continues" || o.over) {
      return { kind, ...s.json, stage, rolls: rolls.map(hex), ...(o.over ? { winner: o.winner } : { next: enc(o.next).map(hex) }) };
    }
    rolls = enc(o.next);
  }
}

const loserOf = (pair: D.Pair, kinds: readonly [number, number], roundCap: number) => {
  let o = D.ran(pair, enc(D.revealed(pair, sig, kinds)), roundCap);
  while (!o.over) o = D.ran(pair, enc(o.next), roundCap);
  return o.winner === 0 ? "acceptor" : "challenger";
};

/** The first staked session the challenger loses bare and wins once the acceptor's Swift Boots apply. */
function bootsSession() {
  for (let nonce = 4n; nonce < 4_004n; nonce++) {
    const s = session(nonce, STAKE, FULL);
    if (loserOf(s.pair, [0, 0], FIRST_DUEL_ROUND_CAP) === "challenger" && loserOf(s.pair, [0, 3], FIRST_DUEL_ROUND_CAP) === "acceptor") return { ...s.json, revealed: geared(s.pair, sig, [0, 3]) };
  }
  throw new Error("duel fixture: no session where the acceptor's Swift Boots change the loser");
}

function capWinners() {
  for (let nonce = 4n; nonce < 4_004n; nonce++) {
    const s = session(nonce, STAKE, FULL);
    const first = enc(D.revealed(s.pair, sig));
    const four = D.ran(s.pair, first, 4);
    if (!four.over || four.winner !== 1) continue;
    const runs = [first];
    let twenty = D.ran(s.pair, first, FIRST_DUEL_ROUND_CAP);
    while (!twenty.over) {
      const next = enc(twenty.next);
      runs.push(next);
      twenty = D.ran(s.pair, next, FIRST_DUEL_ROUND_CAP);
    }
    if (twenty.winner === 0 && runs.length * D.RUN_ROUNDS === FIRST_DUEL_ROUND_CAP) {
      return { ...s.json, runs: runs.map((r) => r.map(hex)) };
    }
  }
  throw new Error("duel fixture: no session where cap 4 pays the acceptor and cap 20 pays the challenger at round 20");
}

const friendly = session(4n, 0n, FULL);
const fixture = {
  worldId: hex(worldId), module: hex(module), t: Number(t), length: Number(LENGTH), value: Number(VALUE),
  renewWindow: 43_200, poolWindow: 43_200 + D.MAX_DUEL + 3_600, roundCap: FIRST_DUEL_ROUND_CAP, runRounds: D.RUN_ROUNDS,
  heroes: [
    { serial: C.toString(), sheet: hex(encode(Sheet, sheets.c)) },
    { serial: A.toString(), sheet: hex(encode(Sheet, sheets.a)) },
  ],
  acceptorRating,
  friendly: { ...friendly.json, round: vector.round, signature: vector.signature, revealed: enc(D.revealed(friendly.pair, sig)).map(hex) },
  staked: session(5n, STAKE, FULL).json,
  forfeit: session(6n, STAKE, { low: acceptorRating + 1, high: acceptorRating + 100 }).json,
  runs: Object.fromEntries(KINDS.map((kind) => [kind, runRow(kind, found.get(kind)!, FIRST_DUEL_ROUND_CAP)])),
  capFour: runRow("cap", found.get("continues")!, 4),
  capWinners: capWinners(),
  gear: {
    revealed: Object.fromEntries(GEARED.map((k) => [k.join(","), geared(friendly.pair, sig, k)])),
    run: runRow("continues", 4n, FIRST_DUEL_ROUND_CAP, GEARED[2]),
    boots: bootsSession(),
  },
};

export function writeDuelFixture(check: boolean) {
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/duel.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/duel.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/duel.json");
  }
}
