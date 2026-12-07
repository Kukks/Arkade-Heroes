// Writes testdata/death-match.json: DeathMatch sessions, the records each step writes and each burial's
// absorbed sheet, built with a placeholder module program the VM table replaces with the compiled one.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { absorbBounded } from "../../src/engine/breed.ts";
import { ABSORB_CHANCE, DEATH_MATCH_ROUND_CAP, resolveDeathMatch } from "../../src/engine/death-match.ts";
import { DUEL_LEAD, rating } from "../../src/engine/duel.ts";
import { block, levelOf } from "../../src/engine/fight.ts";
import { LOCI, Locus, expressed, hidden, tierOf } from "../../src/engine/genome.ts";
import * as DM from "../../src/world/death-match.ts";
import * as D from "../../src/world/duel.ts";
import * as K from "../../src/world/kernel.ts";
import type { Coin } from "../../src/world/ledger.ts";
import { GEARED, geared } from "./duel-fixture.ts";

const out = new URL("./testdata/death-match.json", import.meta.url);
const vector = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/quicknet.json", import.meta.url), "utf8"));
const sha = (s: string) => new Uint8Array(createHash("sha256").update(s).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const party = (label: string) => ({ pub: schnorr.getPublicKey(sha(`vm-fixture/key/${label}`)), program: sha(`vm-fixture/program/${label}`) });

const module = sha("vm-fixture/death-match-module");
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

// Sturdy bodies and a shielding art, so some fights reach the cap, with tier-3 looks a tier-0 hidden allele can absorb.
function genome(role: string, k: number): Uint8Array {
  const g = sha(`vm-fixture/death-match/${role}/${k}`).map((b) => b % 52);
  for (const locus of [Locus.BODY, Locus.PATTERN, Locus.EYES, Locus.CREST, Locus.AURA, Locus.PALETTE, Locus.VITALITY]) g[2 * locus] = 3 * 52 + g[2 * locus]!;
  g[2 * Locus.VIGOR] = 4 * 52 + 40;
  g[2 * Locus.ART_1] = 5;
  return g;
}

const KINDS = ["knockout-challenger-absorbs", "knockout-acceptor-none", "cap-acceptor-absorbs", "cap-challenger-none"] as const;
type Kind = (typeof KINDS)[number];
const sid = (nonce: bigint) => K.sessionId(C, nonce);
const changed = (before: Uint8Array, after: Uint8Array) => Array.from({ length: LOCI }, (_, i) => i).filter((i) => hidden(before, i) !== hidden(after, i)).length;

function resolve(genomes: { c: Uint8Array; a: Uint8Array }, nonce: bigint) {
  return resolveDeathMatch({ genome: genomes.c, xp: idle.c.xp, terms: D.duelTerms(FULL.low, FULL.high), sessionId: sid(nonce) }, { genome: genomes.a, xp: idle.a.xp }, sig);
}

function kindOf(genomes: { c: Uint8Array; a: Uint8Array }, nonce: bigint): string {
  const r = resolve(genomes, nonce);
  // A knockout before the last step's rounds, so only the knockout decides it.
  const end = !r.fight.over ? "cap" : r.fight.rounds <= DEATH_MATCH_ROUND_CAP - D.RUN_ROUNDS ? "knockout" : "late";
  const winner = r.winner === 0 ? genomes.c : genomes.a;
  return `${end}-${r.winner === 0 ? "challenger" : "acceptor"}-${changed(winner, r.absorbed!) > 0 ? "absorbs" : "none"}`;
}

// ponytail: a capped deterministic search over genome pairs and session nonces; lost coverage fails the gate.
function search() {
  for (let k = 0; k < 64; k++) {
    const genomes = { c: genome("challenger", k), a: genome("acceptor", k) };
    const found = new Map<Kind, bigint>();
    for (let nonce = 4n; nonce < 2_004n && found.size < KINDS.length; nonce++) {
      const kind = kindOf(genomes, nonce) as Kind;
      if (KINDS.includes(kind) && !found.has(kind)) found.set(kind, nonce);
    }
    if (found.size === KINDS.length) return { genomes, found };
  }
  throw new Error("death match fixture: no genome pair covers every burial kind");
}

const { genomes, found } = search();
const sheets = [
  { ...K.eggSheet(C, party("owner").pub, party("owner").program), genome: genomes.c },
  { ...K.eggSheet(A, party("receiver").pub, party("receiver").program), genome: genomes.a },
] as const;
const acceptorRating = rating(block(sheets[1].genome, levelOf(idle.a.xp)));

function session(nonce: bigint, stake: bigint, band: { low: number; high: number }) {
  const terms = { module, stake, death: 1n, energy: 0n, length: LENGTH, t, value: VALUE, sessionId: sid(nonce) };
  const states = [
    K.entered(idle.c, { ...terms, terms: D.duelTerms(band.low, band.high), seq: idle.c.seq, sessionNonce: nonce, partner: A }),
    K.entered(idle.a, { ...terms, terms: new Uint8Array(32), seq: idle.a.seq + 1n, sessionNonce: idle.a.sessionNonce, partner: C }),
  ] as const;
  const pair = [{ serial: C, slot: 0, coin, sheet: sheets[0], state: states[0] }, { serial: A, slot: 1, coin, sheet: sheets[1], state: states[1] }] as const satisfies D.Pair;
  const rolls = [K.entryRoll(C, 0, D.duelTerms(band.low, band.high)), K.entryRoll(A, 1, new Uint8Array(32))];
  return {
    pair,
    json: {
      nonce: Number(nonce), stake: Number(stake), band,
      states: states.map((s) => hex(encode(State, s))), cleared: states.map((s) => hex(encode(State, K.cleared(s)))),
      rolls: rolls.map((r) => hex(encode(Roll, r))),
    },
  };
}

const enc = (records: readonly RecordData[]) => records.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];

/** One burial: the records from reveal to the decided ones, and the winner's sheet as `bury` must write it. */
function burial(kind: Kind, nonce: bigint) {
  const s = session(nonce, STAKE, FULL);
  const revealed = enc(D.revealed(s.pair, sig));
  const runs = [revealed];
  for (let step = DM.nextStep(s.pair, revealed); ; step = DM.nextStep(s.pair, runs.at(-1)!)) {
    if (step.fn === "bury") {
      const r = resolve(genomes, nonce);
      const winner = sheets[step.winner], dead = sheets[1 - step.winner]!;
      const absorbed = K.absorbed(winner, dead, runs.at(-1)![0].subarray(41, 73), ABSORB_CHANCE);
      const g = absorbed.genome as Uint8Array;
      if (step.winner !== r.winner || hex(g) !== hex(r.absorbed!) || !absorbBounded(winner.genome, g, dead.genome)) {
        throw new Error(`${kind}: the driver, the engine and the absorb bound disagree`);
      }
      const eligible = Array.from({ length: LOCI }, (_, i) => i).find((i) => tierOf(expressed(dead.genome, i)) > tierOf(hidden(winner.genome, i)))!;
      const other = changed(winner.genome, g) > 0 ? winner.genome : Uint8Array.from(g, (b, i) => (i === 2 * eligible + 1 ? expressed(dead.genome, eligible) : b));
      if (!absorbBounded(winner.genome, other, dead.genome)) throw new Error(`${kind}: the wrong genome must stay within the bound`);
      return {
        kind, ...s.json, winner: step.winner, rounds: r.fight.rounds, changed: changed(winner.genome, g),
        revealed: revealed.map(hex), first: runs[1]!.map(hex), steps: runs.length - 1, before: runs.at(-2)!.map(hex), decided: runs.at(-1)!.map(hex),
        absorbed: hex(encode(Sheet, absorbed)), bounded: hex(encode(Sheet, { ...winner, genome: other })),
      };
    }
    if (step.fn !== "run") throw new Error(`${kind}: the driver calls for ${step.fn} after reveal`);
    runs.push(enc(step.next));
  }
}

function gearedBurial(nonce: bigint, kinds: readonly [number, number]) {
  const s = session(nonce, STAKE, FULL);
  const runs = [enc(D.revealed(s.pair, sig, kinds))];
  let step = DM.nextStep(s.pair, runs[0]!);
  for (; step.fn === "run"; step = DM.nextStep(s.pair, runs.at(-1)!)) runs.push(enc(step.next));
  if (step.fn !== "bury") throw new Error(`gear: the driver calls for ${step.fn} after reveal`);
  const absorbed = K.absorbed(sheets[step.winner], sheets[1 - step.winner]!, runs.at(-1)![0].subarray(41, 73), ABSORB_CHANCE);
  return {
    ...s.json, winner: step.winner, revealed: runs[0]!.map(hex), first: runs[1]!.map(hex), before: runs.at(-2)!.map(hex), decided: runs.at(-1)!.map(hex),
    absorbed: hex(encode(Sheet, absorbed)),
  };
}

const reveal = session(5n, STAKE, FULL);
const fixture = {
  module: hex(module), t: Number(t), length: Number(LENGTH), value: Number(VALUE),
  renewWindow: 43_200, poolWindow: 43_200 + D.MAX_DUEL + 3_600, roundCap: DEATH_MATCH_ROUND_CAP, runRounds: D.RUN_ROUNDS, absorbChance: ABSORB_CHANCE,
  round: vector.round, signature: vector.signature,
  heroes: [C, A].map((serial, h) => ({ serial: serial.toString(), sheet: hex(encode(Sheet, sheets[h]!)) })),
  acceptorRating,
  reveal: { ...reveal.json, revealed: enc(D.revealed(reveal.pair, sig)).map(hex) },
  forfeit: session(6n, STAKE, { low: acceptorRating + 1, high: acceptorRating + 100 }).json,
  burials: Object.fromEntries(KINDS.map((kind) => [kind, burial(kind, found.get(kind)!)])),
  // The same fight without a stake: the records and the absorb depend only on the beacon and the session id.
  friendly: { kind: KINDS[0], ...session(found.get(KINDS[0])!, 0n, FULL).json },
  gear: {
    revealed: Object.fromEntries(GEARED.map((k) => [k.join(","), geared(reveal.pair, sig, k)])),
    burial: gearedBurial(5n, GEARED[2]),
  },
};

export function writeDeathMatchFixture(check: boolean) {
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/death-match.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/death-match.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/death-match.json");
  }
}
