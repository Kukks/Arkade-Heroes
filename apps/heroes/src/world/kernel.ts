import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { actionDigest, payoutCard } from "@arkade/signed-actions";
import type { DigestField } from "@arkade/signed-actions";
import { absorb, breedsOf, childGeneration, cooldownOf, kinOf, mix } from "../engine/breed.ts";
import { Locus, expressed, gen0Genome, hatchSeed } from "../engine/genome.ts";

// The records each kernel function pins, computed off the ledger. A transaction
// builder writes exactly these bytes; the scripts refuse anything else.

export const BASE = 1n << 32n;
export const LANE_STRIDE = 1n << 32n;
export const CARRIER = 330n;
export const PURSE_CAP = 1_000_000n;
export const BREEDS = 7n;
export const LEAD_MIN = 12;
export const LEAD_MAX = 60;
export const LANE_FLOOR = 3_600;
export const OFFER_FLOOR = 7_200;
export const FUND_FLOOR = 7_200;
export const ENTRY_SLACK = 30n;
export const MAX_SESSION = 21_600n;
export const ENERGY_RATE = 360n;
export const ENERGY_CAP = 100n;
export const XP_PER_ENERGY = 10n;
export const BAG_KINDS = 6;
export const Action = { TRANSFER: 1, WITHDRAW: 2, DEPOSIT: 3, TRAIN: 4, BUMP: 5, STASH: 6, UNSTASH: 7, ATTEST: 8, RETIRE: 9, BUY: 10, ENTER: 0x10, ORDER: 0x11, ACCEPT: 0x12, BREED: 0x13, STUD: 0x14, KEEP: 0x15, ABANDON_EGG: 0x16 } as const;

const zero = (n: number) => new Uint8Array(n);
const emptySession = () => ({
  sessionModule: zero(32), sessionId: zero(12), partner: 0n, valueFloor: 0n,
  sessionFlags: 0n, sessionStart: 0n, sessionExpiry: 0n, sessionEnergy: 0n,
});

export const serialOf = (laneId: bigint, minted: bigint): bigint => BASE + laneId * LANE_STRIDE + minted;

export function eggSheet(serial: bigint, ownerKey: Uint8Array, ownerProgram: Uint8Array): RecordData {
  return { serial, ownerKey, ownerProgram, genome: zero(32), sire: 0n, dam: 0n, generation: 0n };
}

export function eggState(serial: bigint, round: bigint): RecordData {
  return {
    serial, xp: 0n, energyAt: 0n, fertileAt: 0n, breedsLeft: BREEDS, seq: 0n, epoch: 0n, sessionNonce: 0n,
    mode: Mode.EGG, modeRound: round, ...emptySession(),
  };
}

export function hatched(sheet: RecordData, state: RecordData, beaconSig: Uint8Array): { sheet: RecordData; state: RecordData } {
  const genome = gen0Genome(hatchSeed(beaconSig, sheet.serial as bigint));
  return { sheet: { ...sheet, genome }, state: { ...state, mode: Mode.IDLE } };
}

export interface Transfer {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
  readonly seq: bigint;
  readonly newKey: Uint8Array;
  readonly newProgram: Uint8Array;
  readonly notAfter: bigint;
}

export function transferDigest(t: Transfer): Uint8Array {
  return actionDigest({
    worldId: t.worldId, action: Action.TRANSFER, serial: t.serial,
    counter: { size: 4, value: t.seq },
    params: [{ size: 32, value: t.newKey }, { size: 32, value: t.newProgram }, { size: 5, value: t.notAfter }],
  });
}

export function transferred(sheet: RecordData, state: RecordData, newKey: Uint8Array, newProgram: Uint8Array) {
  return {
    sheet: { ...sheet, ownerKey: newKey, ownerProgram: newProgram },
    state: { ...state, seq: (state.seq as bigint) + 1n, epoch: (state.epoch as bigint) + 1n },
  };
}

export interface SessionTerms {
  readonly module: Uint8Array;
  readonly stake: bigint;
  readonly death: bigint;
  readonly energy: bigint;
  readonly length: bigint;
  readonly terms: Uint8Array;
}

const sessionParams = (s: SessionTerms) => [
  { size: 32, value: s.module }, { size: 8, value: s.stake }, { size: 1, value: s.death },
  { size: 2, value: s.energy }, { size: 4, value: s.length }, { size: 32, value: s.terms },
];

interface ActionTarget {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
}

export function keepDigest(s: ActionTarget & { epoch: bigint; notAfter: bigint }): Uint8Array {
  return actionDigest({
    worldId: s.worldId, action: Action.KEEP, serial: s.serial, counter: { size: 2, value: s.epoch },
    params: [{ size: 5, value: s.notAfter }],
  });
}

export function enterDigest(s: SessionTerms & ActionTarget & { seq: bigint; notAfter: bigint }): Uint8Array {
  return actionDigest({
    worldId: s.worldId, action: Action.ENTER, serial: s.serial, counter: { size: 4, value: s.seq },
    params: [...sessionParams(s), { size: 5, value: s.notAfter }],
  });
}

export function orderDigest(s: SessionTerms & ActionTarget & { epoch: bigint; nonce: bigint; expiry: bigint }): Uint8Array {
  return actionDigest({
    worldId: s.worldId, action: Action.ORDER, serial: s.serial, counter: { size: 2, value: s.epoch },
    params: [{ size: 4, value: s.nonce }, ...sessionParams(s), { size: 5, value: s.expiry }],
  });
}

export function acceptDigest(s: ActionTarget & {
  seq: bigint; orderDigest: Uint8Array; acceptTerms: Uint8Array;
  ordererSheet: RecordData; ordererState: RecordData; acceptNotAfter: bigint;
}): Uint8Array {
  const orderer = sha256(concatBytes(encode(Sheet, s.ordererSheet), encode(State, s.ordererState)));
  return actionDigest({
    worldId: s.worldId, action: Action.ACCEPT, serial: s.serial, counter: { size: 4, value: s.seq },
    params: [
      { size: 32, value: s.orderDigest }, { size: 32, value: s.acceptTerms },
      { size: 32, value: orderer }, { size: 5, value: s.acceptNotAfter },
    ],
  });
}

function rechargeStart(state: RecordData, t: bigint) {
  const earliest = t - ENERGY_CAP * ENERGY_RATE;
  const stored = state.energyAt as bigint;
  return stored > earliest ? stored : earliest;
}

function spent(state: RecordData, t: bigint, energy: bigint) {
  const energyAt = rechargeStart(state, t) + energy * ENERGY_RATE;
  if (energyAt > t) throw new RangeError("enough energy");
  return { xp: (state.xp as bigint) + energy * XP_PER_ENERGY, energyAt };
}

export function energyAt(state: RecordData, nowSeconds: number | bigint): bigint {
  const t = BigInt(nowSeconds);
  const elapsed = t - rechargeStart(state, t);
  return elapsed > 0n ? elapsed / ENERGY_RATE : 0n;
}

export function sessionId(serial: bigint, nonce: bigint): Uint8Array {
  if (serial < 0n || serial >= 1n << 64n || nonce < 0n || nonce >= 1n << 32n) throw new RangeError("session id field overflows");
  const id = zero(12);
  const view = new DataView(id.buffer);
  view.setBigUint64(0, serial, true);
  view.setUint32(8, Number(nonce), true);
  return id;
}

export function entered(state: RecordData, s: SessionTerms & {
  t: bigint; value: bigint; seq: bigint; sessionNonce: bigint; sessionId: Uint8Array; partner: bigint;
}): RecordData {
  if (state.mode !== Mode.IDLE) throw new Error("hero idle");
  if (s.stake < 0n || s.death < 0n || s.death > 1n || s.energy < 0n || s.energy >= 65536n) throw new RangeError("terms in range");
  if (s.terms.length !== 32) throw new RangeError("terms must be 32 bytes");
  if (s.length < 0n || s.length > MAX_SESSION) throw new RangeError("session within the cap");
  if (s.stake > s.value - CARRIER) throw new RangeError("purse holds the stake");
  const next = {
    ...state, ...spent(state, s.t, s.energy), seq: s.seq, sessionNonce: s.sessionNonce,
    mode: Mode.SESSION, sessionModule: s.module, sessionId: s.sessionId, partner: s.partner, valueFloor: s.value - s.stake,
    sessionFlags: s.death, sessionStart: s.t, sessionExpiry: s.t + s.length, sessionEnergy: s.energy,
  };
  encode(State, next);
  return next;
}

export const beforeRenewal = (deadline: bigint, renewWindow: bigint, expiry: bigint): boolean => deadline + MAX_SESSION + renewWindow <= expiry;

export const cleared = (state: RecordData): RecordData => ({ ...state, mode: Mode.IDLE, ...emptySession() });

export const absorbed = (sheet: RecordData, dead: RecordData, seed: Uint8Array, chance: number): RecordData =>
  ({ ...sheet, genome: absorb(seed, sheet.genome as Uint8Array, dead.genome as Uint8Array, chance) });

export function entryRoll(serial: bigint, role: 0 | 1, terms: Uint8Array): RecordData {
  if (terms.length !== 32) throw new RangeError("terms must be 32 bytes");
  const roll = { serial, stage: 0n, data: concatBytes(Uint8Array.of(role), terms, zero(54)) };
  encode(Roll, roll);
  return roll;
}

export const cardDigest = (worldId: Uint8Array, program: Uint8Array): Uint8Array => payoutCard({ worldId, program });

type Signed = ActionTarget & { readonly seq: bigint; readonly notAfter: bigint };

const signedDigest = (action: number, s: Signed, ...params: DigestField[]): Uint8Array => actionDigest({
  worldId: s.worldId, action, serial: s.serial, counter: { size: 4, value: s.seq },
  params: [...params, { size: 5, value: s.notAfter }],
});

/** An outpoint as `tx.inputs[i].outpoint` reads it: the txid in internal byte order. */
export interface Outpoint {
  readonly txid: Uint8Array;
  readonly vout: bigint;
}

const outpointFields = (o: Outpoint): DigestField[] => [{ size: 32, value: o.txid }, { size: 4, value: o.vout }];

export const withdrawDigest = (s: Signed & { amount: bigint; toProgram: Uint8Array }): Uint8Array =>
  signedDigest(Action.WITHDRAW, s, { size: 8, value: s.amount }, { size: 32, value: s.toProgram });
export const depositDigest = (s: Signed & { amount: bigint; fund: Outpoint }): Uint8Array =>
  signedDigest(Action.DEPOSIT, s, { size: 8, value: s.amount }, ...outpointFields(s.fund));
export const trainDigest = (s: Signed & { energy: bigint }): Uint8Array => signedDigest(Action.TRAIN, s, { size: 2, value: s.energy });
export const bumpDigest = (s: Signed): Uint8Array => signedDigest(Action.BUMP, s);
export const attestDigest = (s: Signed & { readerHash: Uint8Array; reader: Outpoint }): Uint8Array =>
  signedDigest(Action.ATTEST, s, { size: 32, value: s.readerHash }, ...outpointFields(s.reader));
/** `destination` is 32 zero bytes for a plain exit. */
export const retireDigest = (s: Signed & { destination: Uint8Array; payout: Uint8Array }): Uint8Array =>
  signedDigest(Action.RETIRE, s, { size: 32, value: s.destination }, { size: 32, value: s.payout });
export const abandonEggDigest = (s: Signed & { payout: Uint8Array }): Uint8Array =>
  signedDigest(Action.ABANDON_EGG, s, { size: 32, value: s.payout });

/** An asset as the scripts read it: `assetArg`'s txid byte order. */
export interface BagAsset {
  readonly txid: Uint8Array;
  readonly gidx: bigint;
}

const bagFields = (a: BagAsset, amount: bigint): DigestField[] => [{ size: 32, value: a.txid }, { size: 2, value: a.gidx }, { size: 8, value: amount }];
export const stashDigest = (s: Signed & { asset: BagAsset; amount: bigint; fund: Outpoint }): Uint8Array =>
  signedDigest(Action.STASH, s, ...bagFields(s.asset, s.amount), ...outpointFields(s.fund));
export const unstashDigest = (s: Signed & { asset: BagAsset; amount: bigint; toProgram: Uint8Array }): Uint8Array =>
  signedDigest(Action.UNSTASH, s, ...bagFields(s.asset, s.amount), { size: 32, value: s.toProgram });

function sequenced(state: RecordData, changes: RecordData): RecordData {
  if (state.mode !== Mode.IDLE) throw new Error("hero idle");
  const next = { ...state, ...changes, seq: (state.seq as bigint) + 1n };
  encode(State, next);
  return next;
}

export interface Breeding {
  readonly worldId: Uint8Array;
  readonly dam: bigint;
  readonly seq: bigint;
  readonly sire: bigint;
  readonly sireSheet: RecordData;
  readonly round: bigint;
  readonly fee: bigint;
  readonly studFee: bigint;
  readonly notAfter: bigint;
}

export function breedDigest(b: Breeding): Uint8Array {
  return actionDigest({
    worldId: b.worldId, action: Action.BREED, serial: b.dam, counter: { size: 4, value: b.seq },
    params: [
      { size: 8, value: b.sire }, { size: 32, value: sha256(encode(Sheet, b.sireSheet)) }, { size: 8, value: b.round },
      { size: 8, value: b.fee }, { size: 8, value: b.studFee }, { size: 5, value: b.notAfter },
    ],
  });
}

export interface StudOffer {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
  readonly epoch: bigint;
  readonly studFee: bigint;
  readonly expiry: bigint;
}

export const studDigest = (s: StudOffer): Uint8Array => actionDigest({
  worldId: s.worldId, action: Action.STUD, serial: s.serial, counter: { size: 2, value: s.epoch },
  params: [{ size: 8, value: s.studFee }, { size: 5, value: s.expiry }],
});

export interface Listing {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
  readonly epoch: bigint;
  readonly price: bigint;
  readonly notAfter: bigint;
}

export const listingDigest = (l: Listing): Uint8Array => actionDigest({
  worldId: l.worldId, action: Action.BUY, serial: l.serial, counter: { size: 2, value: l.epoch },
  params: [{ size: 8, value: l.price }, { size: 5, value: l.notAfter }],
});

const leBytes = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));

/** A bid as `BuyOffer` holds it: serial(8) | maxPrice(8) | notAfter(5) | zeros(11), little-endian. */
export function bidTerms(serial: bigint, maxPrice: bigint, notAfter: bigint): Uint8Array {
  if (serial < BASE || serial >= 1n << 63n || maxPrice < CARRIER || maxPrice >= 1n << 63n || notAfter < 0n || notAfter >= 1n << 40n) {
    throw new RangeError("bid terms out of range");
  }
  return concatBytes(leBytes(serial, 8), leBytes(maxPrice, 8), leBytes(notAfter, 5), zero(11));
}

function bred(sheet: RecordData, state: RecordData, t: bigint, seq: bigint): RecordData {
  if (state.mode !== Mode.IDLE) throw new Error("hero idle");
  if ((state.fertileAt as bigint) > t) throw new RangeError("fertile");
  if ((state.breedsLeft as bigint) < 1n) throw new RangeError("breeds left");
  const cooldown = cooldownOf(expressed(sheet.genome as Uint8Array, Locus.VITALITY), Number(sheet.generation));
  const next = { ...state, fertileAt: t + BigInt(cooldown), breedsLeft: (state.breedsLeft as bigint) - 1n, seq };
  encode(State, next);
  return next;
}

export const withdrawn = (state: RecordData): RecordData => sequenced(state, {});
export const deposited = (state: RecordData): RecordData => sequenced(state, {});
export const bumped = (state: RecordData): RecordData => sequenced(state, { epoch: (state.epoch as bigint) + 1n });
export const attested = (state: RecordData): RecordData => sequenced(state, {});
export const stashed = (state: RecordData): RecordData => sequenced(state, {});
export const unstashed = (state: RecordData): RecordData => sequenced(state, {});

export function trained(state: RecordData, t: bigint, energy: bigint): RecordData {
  if (energy < 1n) throw new RangeError("energy at least 1");
  return sequenced(state, spent(state, t, energy));
}

export const damBred = (sheet: RecordData, state: RecordData, t: bigint): RecordData => bred(sheet, state, t, (state.seq as bigint) + 1n);
export const sireBred = (sheet: RecordData, state: RecordData, t: bigint): RecordData => bred(sheet, state, t, state.seq as bigint);

export function bredEggSheet(serial: bigint, dam: RecordData, sire: RecordData): RecordData {
  const generation = childGeneration(Number(dam.generation), Number(sire.generation));
  return { ...eggSheet(serial, dam.ownerKey as Uint8Array, dam.ownerProgram as Uint8Array), sire: sire.serial as bigint, dam: dam.serial as bigint, generation: BigInt(generation) };
}

export const bredEggState = (serial: bigint, round: bigint): RecordData => ({ ...eggState(serial, round), breedsLeft: 0n });

const pedigree = (sheet: RecordData) => ({ serial: sheet.serial as bigint, sire: sheet.sire as bigint, dam: sheet.dam as bigint });

/** Stage 0, then kin, the sire's genome and the dam's, as `breed` pins them for `hatchBred`. */
export function breedRoll(serial: bigint, dam: RecordData, sire: RecordData): RecordData {
  const kin = kinOf(pedigree(dam), pedigree(sire));
  return { serial, stage: 0n, data: concatBytes(Uint8Array.of(kin), sire.genome as Uint8Array, dam.genome as Uint8Array, zero(22)) };
}

export function hatchedBred(sheet: RecordData, state: RecordData, roll: RecordData, beaconSig: Uint8Array): { sheet: RecordData; state: RecordData } {
  const data = roll.data as Uint8Array;
  const generation = Number(sheet.generation);
  const { genome } = mix(hatchSeed(beaconSig, sheet.serial as bigint), data.subarray(1, 33), data.subarray(33, 65), generation, data[0] === 1);
  const breedsLeft = BigInt(breedsOf(expressed(genome, Locus.VITALITY), generation));
  return { sheet: { ...sheet, genome }, state: { ...state, mode: Mode.IDLE, breedsLeft } };
}
