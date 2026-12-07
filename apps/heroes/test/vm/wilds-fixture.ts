import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { BEACON, timeOfRound, verifyBeacon } from "../../src/beacon.ts";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { block, encodeState, fight, levelOf, monster } from "../../src/engine/fight.ts";
import { gen0Genome } from "../../src/engine/genome.ts";
import * as K from "../../src/world/kernel.ts";
import { HUNT_ENERGY, HUNT_LEAD, HUNT_ROUNDS, MAX_HUNT } from "../../src/world/wilds.ts";

const out = new URL("./testdata/wilds.json", import.meta.url);
const vector = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/quicknet.json", import.meta.url), "utf8"));
// Signatures of the rounds beside the vector's, as the public relays serve them; each is verified below.
const NEIGHBOURS = {
  before: { round: 34_609_142, signature: "b1a8f82d1ce8388a87d7ec9918b38429a2956776cec1f63034c1787b9f6c8bc3044873cdd361b6968b4c20f5703fe181" },
  after: { round: 34_609_144, signature: "8364268c17a5b8b06181221f4ac4cba23cd6ee55878683beaf9d727b3f799def32ebc9722cf176c5075b78c384e92469" },
  other: { round: 34_608_143, signature: "974d33b36a937ef4b6d19cac05f673da3ff826c5e162c6a54d7cc9725c959f5b21360d142863432c7095a0d7160135b2" },
};

const sha = (s: string | Uint8Array) => new Uint8Array(createHash("sha256").update(s).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
const cat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

const VALUE = K.CARRIER + 5_000n;
const serial = K.serialOf(0n, 7n);
const ownerPriv = sha("vm-fixture/key/owner");
const sheet: RecordData = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv), sha("vm-fixture/program/owner")), genome: gen0Genome(sha("vm-fixture/wilds/genome")) };
const signature = Uint8Array.from(Buffer.from(vector.signature, "hex"));
const start = BigInt(timeOfRound(vector.round, BEACON) - HUNT_LEAD);

function candidate(nonce: bigint, element: number, depth: number) {
  const idle: RecordData = { ...K.eggState(serial, 0n), mode: Mode.IDLE, xp: 120n, energyAt: start - 40_000n, seq: 5n, sessionNonce: nonce - 1n };
  const terms = new Uint8Array(32);
  terms.set([element, depth]);
  const state = K.entered(idle, {
    module: new Uint8Array(32), stake: 0n, death: 0n, energy: HUNT_ENERGY, length: BigInt(MAX_HUNT), terms, t: start, value: VALUE,
    seq: (idle.seq as bigint) + 1n, sessionNonce: nonce, sessionId: K.sessionId(serial, nonce), partner: 0n,
  });
  const seed = sha(cat(signature, K.sessionId(serial, nonce)));
  const hero = block(sheet.genome as Uint8Array, levelOf(state.xp as bigint));
  const result = fight(seed, hero, monster(seed, element, depth), HUNT_ROUNDS);
  const won = result.winner === 0;
  const reward = won ? 3 + depth : 0;
  const outcome = cat(le(serial, 8), Uint8Array.of(1, won ? 1 : 0), le(BigInt(vector.round), 8), seed, encodeState(result.state),
    Uint8Array.of(element, depth, reward), new Uint8Array(33));
  return {
    element, depth, nonce: Number(nonce), won, reward, seed: hex(seed), fight: hex(encodeState(result.state)), over: result.over,
    idle: hex(encode(State, idle)), state: hex(encode(State, state)), cleared: hex(encode(State, K.cleared(state))),
    entry: hex(encode(Roll, K.entryRoll(serial, 0, terms))), outcome: hex(outcome),
  };
}

function search(what: string, wanted: (c: ReturnType<typeof candidate>) => boolean, element: number, depth: number) {
  for (let nonce = 1n; nonce < 1_000n; nonce++) {
    const c = candidate(nonce, element, depth);
    if (wanted(c)) return c;
  }
  throw new Error(`no ${what} hunt at element ${element}, depth ${depth}`);
}

export function writeWildsFixture(check: boolean) {
  for (const n of [vector, ...Object.values(NEIGHBOURS)]) {
    if (!verifyBeacon(vector.publicKey, BigInt(n.round), n.signature)) throw new Error(`round ${n.round}: signature does not verify`);
  }
  const fixture = {
    serial: serial.toString(), value: Number(VALUE), start: Number(start), length: MAX_HUNT, round: vector.round,
    signatures: { hunt: vector.signature, ...Object.fromEntries(Object.entries(NEIGHBOURS).map(([k, v]) => [k, v.signature])) },
    sheet: hex(encode(Sheet, sheet)),
    won: search("won", (c) => c.won, 1, 2),
    lost: search("lost", (c) => !c.won, 6, 9),
    bell: search("bell", (c) => !c.over, 3, 4),
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/wilds.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/wilds.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/wilds.json");
  }
}
