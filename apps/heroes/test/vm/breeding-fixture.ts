import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { kinOf } from "../../src/engine/breed.ts";
import { gen0Genome } from "../../src/engine/genome.ts";
import * as K from "../../src/world/kernel.ts";

const vector = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/quicknet.json", import.meta.url), "utf8"));
const sha = (s: string) => new Uint8Array(createHash("sha256").update(s).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sign = (digest: Uint8Array, priv: Uint8Array) => schnorr.sign(digest, priv, new Uint8Array(32));
const key = (label: string) => {
  const priv = sha(`vm-fixture/key/${label}`);
  return { priv, pub: schnorr.getPublicKey(priv), program: sha(`vm-fixture/program/${label}`) };
};
const rec = (sheet: RecordData, state: RecordData) => ({ sheet: hex(encode(Sheet, sheet)), state: hex(encode(State, state)) });

const worldId = sha("vm-fixture/world");
const owner = key("owner");
const receiver = key("receiver");
const beaconSig = new Uint8Array(Buffer.from(vector.signature, "hex"));
const round = BigInt(vector.round);
const t = BigInt(vector.genesis) + (round - 1n) * BigInt(vector.period) - 50n;
const lane = { laneId: 3n, seqSupply: 1000n, seqNow: 990n, gen0Now: 40n, breedPrice: 2_000n };
const egg = K.serialOf(lane.laneId, lane.seqSupply - lane.seqNow);
const notAfter = t + 600n;
const expiry = t + 3_600n;

interface Parent {
  readonly who: ReturnType<typeof key>;
  readonly sheet: RecordData;
  readonly state: RecordData;
}

const serial = (n: bigint) => (n === 0n ? 0n : K.serialOf(1n, n));

function parent(n: bigint, who: Parent["who"], generation: bigint, [sire, dam] = [0n, 0n], state: RecordData = {}): Parent {
  const genome = sha(`vm-fixture/breeding/genome/${n}`);
  return {
    who,
    sheet: { serial: serial(n), ownerKey: who.pub, ownerProgram: who.program, genome: generation === 0n ? gen0Genome(genome) : genome,
      sire: serial(sire), dam: serial(dam), generation },
    state: { ...K.eggState(serial(n), 22_000_000n), mode: Mode.IDLE, xp: 340n, energyAt: 1_796_000_000n, fertileAt: t - 100n,
      seq: 5n, epoch: 2n, sessionNonce: 3n, ...state },
  };
}

const pedigree = (s: RecordData) => ({ serial: s.serial as bigint, sire: s.sire as bigint, dam: s.dam as bigint });

function breeding(name: string, dam: Parent, sire: Parent, studFee = 0n) {
  const stud = dam.who !== sire.who;
  if (kinOf(pedigree(dam.sheet), pedigree(sire.sheet)) !== kinOf(pedigree(sire.sheet), pedigree(dam.sheet))) throw new Error(`${name}: kinOf is not symmetric`);
  const digest = K.breedDigest({
    worldId, dam: dam.sheet.serial as bigint, seq: dam.state.seq as bigint, sire: sire.sheet.serial as bigint, sireSheet: sire.sheet,
    round, fee: lane.breedPrice, studFee, notAfter,
  });
  const offer = K.studDigest({ worldId, serial: sire.sheet.serial as bigint, epoch: sire.state.epoch as bigint, studFee, expiry });
  const sheet = K.bredEggSheet(egg, dam.sheet, sire.sheet);
  const state = K.bredEggState(egg, round);
  const roll = K.breedRoll(egg, dam.sheet, sire.sheet);
  const hatch = K.hatchedBred(sheet, state, roll, beaconSig);
  return {
    name, kin: (roll.data as Uint8Array)[0]!, generation: Number(sheet.generation),
    dam: { serial: String(dam.sheet.serial), ...rec(dam.sheet, dam.state) },
    sire: { serial: String(sire.sheet.serial), ...rec(sire.sheet, sire.state) },
    t: Number(t), round: Number(round), fee: Number(lane.breedPrice), studFee: Number(studFee), notAfter: Number(notAfter),
    expiry: stud ? Number(expiry) : 0,
    digest: hex(digest), sig: hex(sign(digest, dam.who.priv)),
    studDigest: stud ? hex(offer) : "", studSig: stud ? hex(sign(offer, sire.who.priv)) : "",
    sheets: [dam.sheet, sire.sheet, sheet].map((s) => hex(encode(Sheet, s))),
    states: [K.damBred(dam.sheet, dam.state, t), K.sireBred(sire.sheet, sire.state, t), state].map((s) => hex(encode(State, s))),
    roll: hex(encode(Roll, roll)),
    hatch: rec(hatch.sheet, hatch.state),
    // The children a script would hatch with the parents' genomes swapped, or with kin flipped.
    swapped: hex(K.hatchedBred(sheet, state, { ...roll, data: swap(roll.data as Uint8Array) }, beaconSig).sheet.genome as Uint8Array),
    unkin: hex(K.hatchedBred(sheet, state, { ...roll, data: flipKin(roll.data as Uint8Array) }, beaconSig).sheet.genome as Uint8Array),
  };
}

const swap = (d: Uint8Array) => Uint8Array.from([d[0]!, ...d.subarray(33, 65), ...d.subarray(1, 33), ...d.subarray(65)]);
const flipKin = (d: Uint8Array) => Uint8Array.from([d[0]! ^ 1, ...d.subarray(1)]);

function makeFixture() {
  const cases = [
    breeding("same-owner", parent(1n, owner, 0n), parent(2n, owner, 0n)),
    breeding("stud", parent(1n, owner, 0n), parent(3n, receiver, 0n), 1_000n),
    breeding("stud-free", parent(1n, owner, 0n), parent(3n, receiver, 0n)),
    breeding("kin", parent(4n, owner, 1n, [100n, 101n], { fertileAt: t, breedsLeft: 1n }),
      parent(5n, owner, 1n, [100n, 102n], { fertileAt: t, breedsLeft: 1n })),
    breeding("generations-4x5", parent(6n, owner, 4n, [103n, 104n]), parent(7n, receiver, 5n, [105n, 106n]), 1_000n),
    breeding("generations-10x11", parent(8n, owner, 10n, [107n, 108n]), parent(9n, owner, 11n, [109n, 110n])),
    breeding("generation-65534", parent(10n, owner, 65_534n, [111n, 112n]), parent(11n, owner, 3n, [113n, 114n])),
  ];
  if (cases.find((c) => c.name === "kin")?.kin !== 1 || cases.some((c) => c.name !== "kin" && c.kin !== 0)) throw new Error("kinship of the cases");
  const child = (c: (typeof cases)[number]) => c.hatch.sheet.slice(144, 208);
  if (!cases.some((c) => c.swapped !== child(c))) throw new Error("no case tells the sire's genome from the dam's");
  if (!cases.some((c) => c.unkin !== child(c))) throw new Error("no case tells kin parents from unrelated ones");
  return { lane: Object.fromEntries(Object.entries({ ...lane, egg }).map(([k, v]) => [k, String(v)])), cases };
}

export function writeBreedingFixture(check: boolean): void {
  const out = new URL("./testdata/breeding.json", import.meta.url);
  const text = JSON.stringify(makeFixture(), null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/breeding.json: run `pnpm --filter @heroes/app fixture`");
  } else {
    writeFileSync(out, text);
  }
  console.log(`${check ? "ok   " : "wrote"} testdata/breeding.json`);
}
