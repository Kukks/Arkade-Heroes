// Writes testdata/kernel.json: the records, digests and signatures the client side
// computes, for the VM table to feed to the compiled scripts. `--check` fails on drift.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Sheet, State, Roll, Mode, encode, type RecordData } from "@arkade/packet-state";
import { publicKeyFields } from "@arkade/beacon";
import { gen0Genome, hatchSeed } from "../../src/engine/genome.ts";
import * as K from "../../src/world/kernel.ts";
import { writeFightFixture } from "./fight-fixture.ts";
import { writeGeneticsFixture } from "./genetics-fixture.ts";
import { writePurseFixture } from "./purse-fixture.ts";
import { writeBagFixture } from "./bag-fixture.ts";
import { writeWildsFixture } from "./wilds-fixture.ts";
import { writeDeathFixture } from "./death-fixture.ts";
import { writeBreedingFixture } from "./breeding-fixture.ts";
import { writeDuelFixture } from "./duel-fixture.ts";
import { writeDeathMatchFixture } from "./death-match-fixture.ts";
import { writeAttestRetireFixture } from "./attest-retire-fixture.ts";
import { writeMarketItemsFixture } from "./market-items-fixture.ts";
import { writeMarketFixture } from "./market-fixture.ts";

const out = new URL("./testdata/kernel.json", import.meta.url);
const vector = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/evmnet.json", import.meta.url), "utf8"));

const sha = (s: string | Uint8Array) => new Uint8Array(createHash("sha256").update(s).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const AUX = new Uint8Array(32);
const sign = (digest: Uint8Array, priv: Uint8Array) => schnorr.sign(digest, priv, AUX);
const key = (label: string) => {
  const priv = sha(`vm-fixture/key/${label}`);
  return { priv, pub: schnorr.getPublicKey(priv), program: sha(`vm-fixture/program/${label}`) };
};
const rec = (sheet: RecordData, state: RecordData) => ({ sheet: hex(encode(Sheet, sheet)), state: hex(encode(State, state)) });

const worldId = sha("vm-fixture/world");
const who = { owner: key("owner"), receiver: key("receiver"), stranger: key("stranger"), publisher: key("publisher"), buyer: key("buyer") };
const beaconSig = unhex(vector.signature);
const card = (k: { priv: Uint8Array; program: Uint8Array }) => sign(K.cardDigest(worldId, k.program), k.priv);

const serial = K.serialOf(0n, 7n);
const idleSheet: RecordData = { ...K.eggSheet(serial, who.owner.pub, who.owner.program), genome: gen0Genome(sha("vm-fixture/genome")) };
const idleState: RecordData = { ...K.eggState(serial, 0n), mode: Mode.IDLE, xp: 120n, energyAt: 1_796_000_000n, seq: 5n, epoch: 2n, sessionNonce: 3n };

const notAfter = 1_900_000_000n;
const transfer = { worldId, serial, seq: idleState.seq as bigint, newKey: who.receiver.pub, newProgram: who.receiver.program, notAfter };
const transferDigest = K.transferDigest(transfer);
const afterTransfer = K.transferred(idleSheet, idleState, who.receiver.pub, who.receiver.program);

const eggSheet = K.eggSheet(serial, who.owner.pub, who.owner.program);
const eggState = K.eggState(serial, BigInt(vector.round));
const afterHatch = K.hatched(eggSheet, eggState, beaconSig);

const lane = { laneId: 3n, seqSupply: 1000n, seqNow: 990n, gen0Now: 40n, price: 10_000n, round: 30_000_000n };
const summoned = K.serialOf(lane.laneId, lane.seqSupply - lane.seqNow);

const t = 1_850_000_000n;
const sessionNotAfter = t + 10n;
const entryTerms = { module: sha("vm-fixture/module"), stake: 500n, death: 1n, energy: 9n, length: 600n, terms: sha("vm-fixture/terms") };
const activeIdle = { ...idleState, modeRound: BigInt(vector.round) };
const seq = idleState.seq as bigint;
const nonce = (idleState.sessionNonce as bigint) + 1n;
const acceptingSerial = K.serialOf(1n, 9n);
const acceptingSheet = {
  ...idleSheet, serial: acceptingSerial, ownerKey: who.receiver.pub, ownerProgram: who.receiver.program,
};
const acceptingState = { ...activeIdle, serial: acceptingSerial, seq: 12n, sessionNonce: 8n };
const sessionParams = { ...entryTerms, t, value: K.CARRIER + 5_000n, sessionId: K.sessionId(serial, nonce) };
const entryDigest = K.enterDigest({ ...entryTerms, worldId, serial, seq, notAfter: sessionNotAfter });
const solo = K.entered(activeIdle, { ...sessionParams, seq: seq + 1n, sessionNonce: nonce, partner: 0n });
const orderExpiry = t + 12n;
const acceptNotAfter = t + 13n;
const acceptTerms = sha("vm-fixture/accept-terms");
const orderDigest = K.orderDigest({ ...entryTerms, worldId, serial, epoch: idleState.epoch as bigint, nonce, expiry: orderExpiry });
const acceptDigest = K.acceptDigest({
  worldId, serial: acceptingSerial, seq: acceptingState.seq,
  orderDigest, acceptTerms, ordererSheet: idleSheet, ordererState: activeIdle, acceptNotAfter,
});
const orderState = K.entered(activeIdle, { ...sessionParams, seq: seq + 1n, sessionNonce: nonce, partner: acceptingSerial });
const acceptState = K.entered(acceptingState, {
  ...sessionParams, seq: acceptingState.seq + 1n, sessionNonce: acceptingState.sessionNonce, partner: serial,
});
const entryRoll = (serial: bigint, role: 0 | 1, terms: Uint8Array) => hex(encode(Roll, K.entryRoll(serial, role, terms)));
const stateHex = (state: RecordData) => hex(encode(State, state));

const pk = publicKeyFields(vector.publicKey);
const fixture = {
  worldId: hex(worldId),
  assets: { heroCtrl: 0, seq: 1, gen0: 2, hero: 3 },
  keys: Object.fromEntries(Object.entries(who).map(([n, k]) => [n, { priv: hex(k.priv), pub: hex(k.pub), program: hex(k.program) }])),
  beacon: {
    genesis: vector.genesis, period: vector.period, round: vector.round, signature: vector.signature,
    pk: { xC1: pk.xC1.toString(), xC0: pk.xC0.toString(), yC1: pk.yC1.toString(), yC0: pk.yC0.toString() },
  },
  hero: {
    serial: serial.toString(),
    idle: rec(idleSheet, idleState),
    session: rec(idleSheet, { ...idleState, mode: Mode.SESSION }),
  },
  sessions: {
    t: Number(t),
    renewWindow: 43_200,
    terms: {
      module: hex(entryTerms.module), stake: Number(entryTerms.stake), death: Number(entryTerms.death),
      energy: Number(entryTerms.energy), length: Number(entryTerms.length), terms: hex(entryTerms.terms),
    },
    notAfter: Number(sessionNotAfter),
    idle: rec(idleSheet, activeIdle),
    entry: { digest: hex(entryDigest), sig: hex(sign(entryDigest, who.owner.priv)), state: stateHex(solo),
      cleared: stateHex(K.cleared(solo)), roll: entryRoll(serial, 0, entryTerms.terms) },
    pair: {
      serial: acceptingSerial.toString(), idle: rec(acceptingSheet, acceptingState), nonce: Number(nonce),
      expiry: Number(orderExpiry), acceptTerms: hex(acceptTerms), acceptNotAfter: Number(acceptNotAfter),
      orderDigest: hex(orderDigest), acceptDigest: hex(acceptDigest),
      orderSig: hex(sign(orderDigest, who.owner.priv)), acceptSig: hex(sign(acceptDigest, who.receiver.priv)),
      orderState: stateHex(orderState), acceptState: stateHex(acceptState),
      orderCleared: stateHex(K.cleared(orderState)), acceptCleared: stateHex(K.cleared(acceptState)),
      orderRoll: entryRoll(serial, 0, entryTerms.terms), acceptRoll: entryRoll(acceptingSerial, 1, acceptTerms),
    },
  },
  transfer: {
    notAfter: notAfter.toString(),
    digest: hex(transferDigest),
    ownerSig: hex(sign(transferDigest, who.owner.priv)),
    card: hex(card(who.receiver)),
    next: rec(afterTransfer.sheet, afterTransfer.state),
  },
  hatch: {
    egg: rec(eggSheet, eggState),
    seed: hex(hatchSeed(beaconSig, serial)),
    next: rec(afterHatch.sheet, afterHatch.state),
  },
  summon: {
    laneId: lane.laneId.toString(), seqSupply: lane.seqSupply.toString(), seqNow: lane.seqNow.toString(),
    gen0Now: lane.gen0Now.toString(), price: lane.price.toString(), carrier: K.CARRIER.toString(),
    leadMin: K.LEAD_MIN, leadMax: K.LEAD_MAX, laneFloor: K.LANE_FLOOR, offerFloor: K.OFFER_FLOOR, fundFloor: K.FUND_FLOOR, round: lane.round.toString(), serial: summoned.toString(),
    card: hex(card(who.buyer)),
    egg: rec(K.eggSheet(summoned, who.buyer.pub, who.buyer.program), K.eggState(summoned, lane.round)),
  },
};

const text = JSON.stringify(fixture, null, 2) + "\n";
if (process.argv.includes("--check")) {
  if (readFileSync(out, "utf8") !== text) {
    console.error("DRIFT testdata/kernel.json: run `pnpm --filter @heroes/app fixture`");
    process.exit(1);
  }
  console.log("ok    testdata/kernel.json");
} else {
  mkdirSync(new URL("./testdata/", import.meta.url), { recursive: true });
  writeFileSync(out, text);
  console.log("wrote testdata/kernel.json");
}

writeFightFixture(process.argv.includes("--check"));
writeGeneticsFixture(process.argv.includes("--check"));
const purseBase = { worldId, serial, ownerPriv: who.owner.priv, toProgram: who.receiver.program, idle: idleState, t, notAfter, fund: { txid: sha("vm-fixture/fund"), vout: 1n } };
writePurseFixture(process.argv.includes("--check"), purseBase);
writeBagFixture(process.argv.includes("--check"), purseBase);
writeWildsFixture(process.argv.includes("--check"));
writeDeathFixture(process.argv.includes("--check"), idleSheet, acceptingSheet);
writeBreedingFixture(process.argv.includes("--check"));
writeDuelFixture(process.argv.includes("--check"));
writeDeathMatchFixture(process.argv.includes("--check"));
writeAttestRetireFixture(process.argv.includes("--check"), {
  worldId, serial, ownerPriv: who.owner.priv, payout: who.owner.program, idle: idleState, notAfter,
});
writeMarketItemsFixture(process.argv.includes("--check"), who.owner, who.buyer);
writeMarketFixture(process.argv.includes("--check"), {
  worldId, sheet: idleSheet, state: idleState, ownerPriv: who.owner.priv, buyer: who.buyer, t, notAfter,
});
