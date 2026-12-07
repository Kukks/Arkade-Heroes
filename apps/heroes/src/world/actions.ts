import { hex } from "@scure/base";
import { concatBytes } from "@noble/hashes/utils.js";
import { buildOffchainTx } from "@arkade-os/sdk";
import { ScriptNum } from "@scure/btc-signer";
import { BEACON, roundAt, timeOfRound } from "../beacon.ts";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { heroOutput, p2tr } from "./address.ts";
import type { Destination } from "./card.ts";
import {
  CARRIER, ENTRY_SLACK, FUND_FLOOR, LANE_FLOOR, LEAD_MAX, LEAD_MIN, MAX_SESSION, OFFER_FLOOR, beforeRenewal, bredEggSheet, bredEggState, breedRoll, cleared, damBred, eggSheet, eggState, entered, entryRoll,
  hatched, hatchedBred, serialOf, sessionId, sireBred, transferred, type SessionTerms,
} from "./kernel.ts";
import { Action, BAG_KINDS, PURSE_CAP, attested, bidTerms, bumped, deposited, stashed, trained, unstashed, withdrawn, type Outpoint } from "./kernel.ts";
import { assetsOf, held, type Coin, type Hero } from "./ledger.ts";
import { SIG, type Leg, type ProofLeg, type Signer, type Spec } from "./tx.ts";
import { assetArg, functionHash, type Contract, type World } from "./world.ts";

export { transferDigest } from "./kernel.ts";

export interface Owner {
  readonly key: Uint8Array;
  readonly program: Uint8Array;
}

export interface Spend {
  readonly legs: readonly Leg[];
  readonly spec: Spec;
}

export interface Renewal {
  readonly legs: readonly ProofLeg[];
  readonly packets?: Readonly<Record<number, Uint8Array>>;
}

const ROUND_LEAD = 35;

function laneAt(world: World, c: Pick<Coin, "script">) {
  const l = world.manifest.lanes.find((x) => hex.encode(world.lane(x.id).pkScript) === c.script);
  if (!l) throw new Error(`${c.script} is not a lane of this world`);
  return l;
}

type HeroRecords = Pick<Hero, "sheet" | "state">;

function recordPackets(heroes: readonly HeroRecords[], rolls?: readonly RecordData[]): NonNullable<Spec["packets"]> {
  return {
    [Sheet.type]: concatBytes(...heroes.map(({ sheet }) => encode(Sheet, sheet))),
    [State.type]: concatBytes(...heroes.map(({ state }) => encode(State, state))),
    ...(rolls && { [Roll.type]: concatBytes(...rolls.map((roll) => encode(Roll, roll))) }),
  };
}

const records = (rec: HeroRecords) => recordPackets([rec]);

function keptAssets(heroes: readonly Hero[], offset = 0, leadAssets: Spec["assets"] = [], burned = (_hero: Hero, _assetId: string) => false): NonNullable<Spec["assets"]> {
  const groups = new Map(leadAssets.map((a) => [typeof a.assetId === "string" ? a.assetId : hex.encode(a.assetId), {
    ...a, inputs: [...a.inputs], outputs: [...a.outputs],
  }]));
  heroes.forEach((hero, i) => {
    const position = i + offset;
    for (const { assetId, amount } of hero.coin.assets) {
      const group = groups.get(assetId) ?? { assetId, inputs: [], outputs: [] };
      group.inputs.push({ vin: position, amount: BigInt(amount) });
      if (!burned(hero, assetId)) group.outputs.push({ vout: position, amount: BigInt(amount) });
      groups.set(assetId, group);
    }
  });
  return [...groups.values()];
}

const heroLeg = (world: World, hero: Hero, fn: string, args: readonly unknown[] = []): Leg =>
  ({ coin: hero.coin, contract: world.hero(hero.serial), fn, args });

const heroContinuation = (world: World, hero: Hero, amount = BigInt(hero.coin.value)): Spec["outputs"][number] =>
  ({ script: world.heroScript(hero.serial), amount });

function heroSpend(world: World, hero: Hero, fn: string, args: readonly unknown[], next: HeroRecords, roll?: RecordData): Spend {
  return {
    legs: [heroLeg(world, hero, fn, args)],
    spec: {
      outputs: [heroContinuation(world, hero)],
      assets: keptAssets([hero]),
      packets: recordPackets([next], roll && [roll]),
    },
  };
}

export function offerFunding(world: World, owner: Owner, laneId: bigint): { address: string; amount: bigint } {
  const l = world.manifest.lanes.find((x) => x.id === laneId);
  if (!l) throw new Error(`no lane ${laneId} in the manifest`);
  return { address: world.offer(owner.key, owner.program).address, amount: l.price + CARRIER };
}

/** A round about 35 s ahead, inside the lane's LEAD_MIN..LEAD_MAX window. */
export function nextRound(nowSeconds: number): number {
  const r = roundAt(nowSeconds + ROUND_LEAD, BEACON);
  const ahead = timeOfRound(r, BEACON) - nowSeconds;
  if (!(ahead > LEAD_MIN && ahead <= LEAD_MAX)) throw new Error(`round ${r} is ${ahead}s ahead`);
  return r;
}

export function summon(world: World, o: { lane: Coin; offer: Coin; owner: Destination; round: number }): Spend {
  const l = laneAt(world, o.lane);
  const laneC = world.lane(l.id);
  const seqNow = held(o.lane, world.assets.seq);
  const gen0Now = held(o.lane, world.assets.gen0);
  if (seqNow < 1n || gen0Now < 1n) throw new Error(`lane ${l.id} is empty: no ${seqNow < 1n ? "SEQ" : "GEN0"} left to burn for a summon`);
  const serial = serialOf(l.id, l.seqSupply - seqNow);
  const egg = heroOutput(world.heroConstants, serial);
  return {
    legs: [
      { coin: o.lane, contract: laneC, fn: "summon", args: [BigInt(o.round), egg.parity, o.owner.key, o.owner.program, o.owner.card] },
      { coin: o.offer, contract: world.offer(o.owner.key, o.owner.program), fn: "summon", args: [] },
    ],
    spec: {
      outputs: [
        { script: egg.pkScript, amount: CARRIER },
        { script: laneC.pkScript, amount: BigInt(o.lane.value) },
        { script: p2tr(hex.decode(l.treasury)), amount: l.price },
      ],
      assets: [
        { assetId: world.assets.hero, inputs: [], outputs: [{ vout: 0, amount: serial }] },
        { assetId: world.assets.heroCtrl, inputs: [{ vin: 0, amount: 1n }], outputs: [{ vout: 1, amount: 1n }] },
        // The last unit is burned: an output entry of 0 does not encode, and the lane reads an absent one as 0.
        { assetId: world.assets.seq, inputs: [{ vin: 0, amount: seqNow }], outputs: seqNow > 1n ? [{ vout: 1, amount: seqNow - 1n }] : [] },
        { assetId: world.assets.gen0, inputs: [{ vin: 0, amount: gen0Now }], outputs: gen0Now > 1n ? [{ vout: 1, amount: gen0Now - 1n }] : [] },
      ],
      packets: records({ sheet: eggSheet(serial, o.owner.key, o.owner.program), state: eggState(serial, BigInt(o.round)) }),
    },
  };
}

export function hatch(world: World, hero: Hero, beaconSig: Uint8Array): Spend {
  if (hero.sheet.generation === 0n) return heroSpend(world, hero, "hatch", [BigInt(hero.slot), beaconSig], hatched(hero.sheet, hero.state, beaconSig));
  if (!hero.roll) throw new Error(`hero ${hero.serial}: a bred egg hatches with its roll record`);
  return heroSpend(world, hero, "hatchBred", [BigInt(hero.slot), beaconSig], hatchedBred(hero.sheet, hero.state, hero.roll, beaconSig));
}

export interface BreedTerms {
  readonly t: bigint;
  readonly round: number;
  readonly fee: bigint;
  readonly studFee: bigint;
  readonly notAfter: bigint;
  readonly sig: Uint8Array;
  readonly stud?: { readonly expiry: bigint; readonly sig: Uint8Array };
}

export function breed(world: World, dam: Hero, sire: Hero, lane: Coin, b: BreedTerms): Spend {
  const l = laneAt(world, lane);
  if (dam.serial === sire.serial) throw new Error("distinct heroes");
  for (const h of [dam, sire]) if (dueForRenewal(world, h.coin, Number(b.t + ENTRY_SLACK))) throw new RenewFirst(h.serial);
  if (b.fee !== l.breedPrice) throw new Error(`fee ${b.fee} is not lane ${l.id}'s breed price ${l.breedPrice}`);
  const damOut = BigInt(dam.coin.value) - b.fee - b.studFee - CARRIER;
  if (damOut < CARRIER) throw new RangeError("purse pays the breeding");
  const laneC = world.lane(l.id);
  const seqNow = held(lane, world.assets.seq);
  const gen0Now = held(lane, world.assets.gen0);
  const serial = serialOf(l.id, l.seqSupply - seqNow);
  const egg = heroOutput(world.heroConstants, serial);
  const round = BigInt(b.round);
  const minted: NonNullable<Spec["assets"]> = [
    { assetId: world.assets.hero, inputs: [], outputs: [{ vout: 2, amount: serial }] },
    { assetId: world.assets.heroCtrl, inputs: [{ vin: 2, amount: 1n }], outputs: [{ vout: 3, amount: 1n }] },
    { assetId: world.assets.seq, inputs: [{ vin: 2, amount: seqNow }], outputs: seqNow > 1n ? [{ vout: 3, amount: seqNow - 1n }] : [] },
    ...(gen0Now > 0n ? [{ assetId: world.assets.gen0, inputs: [{ vin: 2, amount: gen0Now }], outputs: [{ vout: 3, amount: gen0Now }] }] : []),
  ];
  return {
    legs: [
      heroLeg(world, dam, "breed", [
        BigInt(dam.slot), BigInt(sire.slot), serial, b.t, round, b.fee, b.studFee, b.notAfter, b.sig, b.stud?.expiry ?? 0n, b.stud?.sig ?? new Uint8Array(0),
      ]),
      heroLeg(world, sire, "mate"),
      { coin: lane, contract: laneC, fn: "spawn", args: [egg.parity] },
    ],
    spec: {
      outputs: [
        heroContinuation(world, dam, damOut),
        heroContinuation(world, sire),
        { script: egg.pkScript, amount: CARRIER },
        { script: laneC.pkScript, amount: BigInt(lane.value) },
        { script: p2tr(hex.decode(l.treasury)), amount: b.fee },
        ...(b.studFee > 0n ? [{ script: p2tr(sire.sheet.ownerProgram as Uint8Array), amount: b.studFee }] : []),
      ],
      assets: keptAssets([dam, sire], 0, minted),
      packets: recordPackets([
        { sheet: dam.sheet, state: damBred(dam.sheet, dam.state, b.t) },
        { sheet: sire.sheet, state: sireBred(sire.sheet, sire.state, b.t) },
        { sheet: bredEggSheet(serial, dam.sheet, sire.sheet), state: bredEggState(serial, round) },
      ], [breedRoll(serial, dam.sheet, sire.sheet)]),
    },
  };
}

interface ActFields {
  readonly key?: Uint8Array;
  readonly program?: Uint8Array;
  readonly card?: Uint8Array;
  readonly amount?: bigint;
  readonly toProgram?: Uint8Array;
  readonly energy?: bigint;
  readonly t?: bigint;
  readonly notAfter: bigint;
  readonly sig: Uint8Array;
}

// Hero.act's witness: a field the action does not use is empty, zero, or 32 zero bytes for toProgram.
const actArgs = (hero: Hero, code: number, f: ActFields) => [
  BigInt(code), BigInt(hero.slot), f.key ?? new Uint8Array(0), f.program ?? new Uint8Array(0), f.card ?? new Uint8Array(0),
  f.amount ?? 0n, f.toProgram ?? new Uint8Array(32), f.energy ?? 0n, f.t ?? 0n, f.notAfter, f.sig,
];

export const transfer = (world: World, hero: Hero, t: { to: Destination; notAfter: bigint; ownerSig: Uint8Array }): Spend =>
  heroSpend(world, hero, "act", actArgs(hero, Action.TRANSFER, { key: t.to.key, program: t.to.program, card: t.to.card, notAfter: t.notAfter, sig: t.ownerSig }),
    transferred(hero.sheet, hero.state, t.to.key, t.to.program));

/** A bid for one hero: its BuyOffer address is built from these. */
export interface BidTerms {
  readonly serial: bigint;
  readonly maxPrice: bigint;
  readonly notAfter: bigint;
  readonly buyer: Owner;
}

const bidOffer = (world: World, b: BidTerms) => world.buyOffer(bidTerms(b.serial, b.maxPrice, b.notAfter), b.buyer.key, b.buyer.program);

/** What a wallet pays, and where, to bid up to `maxPrice`: the price and a carrier for the change. */
export const bidFunding = (world: World, b: BidTerms): { address: string; amount: bigint } =>
  ({ address: bidOffer(world, b).address, amount: b.maxPrice + CARRIER });

/** Sells `hero` on its owner's listing to the bid at `coin`: the hero continues to the buyer, the price to the seller's program, the rest back to the buyer. */
export function buy(world: World, hero: Hero, listing: { price: bigint; notAfter: bigint; sig: Uint8Array },
  bid: { coin: Coin; terms: BidTerms & { buyer: Destination } }, nowSeconds = Math.floor(Date.now() / 1000)): Spend {
  const { coin, terms } = bid;
  if (terms.serial !== hero.serial) throw new Error("a bid for another hero");
  if (listing.price > terms.maxPrice) throw new RangeError("the bid covers the price");
  const change = BigInt(coin.value) - listing.price;
  if (change < CARRIER) throw new RangeError("the bid holds the price and a carrier");
  if (dueForRenewal(world, hero.coin, nowSeconds)) throw new RenewFirst(hero.serial);
  if (dueForRenewal(world, coin, nowSeconds)) throw new RangeError("the bid coin expires within the hero's renewal window");
  const { key, program, card } = terms.buyer;
  return {
    legs: [
      heroLeg(world, hero, "act", actArgs(hero, Action.BUY, {
        key, program, card, amount: listing.price, energy: terms.maxPrice, t: terms.notAfter, notAfter: listing.notAfter, sig: listing.sig,
      })),
      { coin, contract: bidOffer(world, terms), fn: "buy", args: [BigInt(hero.slot)] },
    ],
    spec: {
      outputs: [
        heroContinuation(world, hero),
        { script: p2tr(hero.sheet.ownerProgram as Uint8Array), amount: listing.price },
        { script: p2tr(program), amount: change },
      ],
      assets: keptAssets([hero], 0, carried(coin, 1, 2)),
      packets: records(transferred(hero.sheet, hero.state, key, program)),
    },
  };
}

/** Takes a bid back whole: its sats and any units it carries go to the buyer's program. */
export const cancelBid = (world: World, coin: Coin, terms: BidTerms, sign: Signer): Spend => ({
  legs: [{ coin, contract: bidOffer(world, terms), fn: "cancel", args: [SIG], signer: sign }],
  spec: { outputs: [{ script: p2tr(terms.buyer.program), amount: BigInt(coin.value) }], assets: carried(coin, 0, 0) },
});

const entryArgs = (s: SessionTerms & { t: bigint }) => [s.t, s.module, s.stake, s.death, s.energy, s.length, s.terms];

export function enter(world: World, hero: Hero, s: SessionTerms & { t: bigint; notAfter: bigint; sig: Uint8Array }): Spend {
  const sessionNonce = (hero.state.sessionNonce as bigint) + 1n;
  const state = entered(hero.state, {
    ...s, value: BigInt(hero.coin.value), seq: (hero.state.seq as bigint) + 1n, sessionNonce,
    sessionId: sessionId(hero.serial, sessionNonce), partner: 0n,
  });
  return heroSpend(world, hero, "enter", [BigInt(hero.slot), ...entryArgs(s), s.notAfter, s.sig],
    { sheet: hero.sheet, state }, entryRoll(hero.serial, 0, s.terms));
}

export function engage(world: World, orderer: Hero, acceptor: Hero, s: SessionTerms & {
  t: bigint; nonce: bigint; expiry: bigint; orderSig: Uint8Array; acceptTerms: Uint8Array; acceptNotAfter: bigint; acceptSig: Uint8Array;
}): Spend {
  if (orderer.serial === acceptor.serial) throw new Error("distinct heroes");
  if (s.nonce <= (orderer.state.sessionNonce as bigint)) throw new Error("order nonce fresh");
  const heroes = [orderer, acceptor];
  const sid = sessionId(orderer.serial, s.nonce);
  const a = entered(orderer.state, {
    ...s, value: BigInt(orderer.coin.value), seq: (orderer.state.seq as bigint) + 1n, sessionNonce: s.nonce,
    sessionId: sid, partner: acceptor.serial,
  });
  const b = entered(acceptor.state, {
    ...s, value: BigInt(acceptor.coin.value), seq: (acceptor.state.seq as bigint) + 1n, sessionNonce: acceptor.state.sessionNonce as bigint,
    sessionId: sid, partner: orderer.serial,
  });
  return {
    legs: [heroLeg(world, orderer, "engage", [
      BigInt(orderer.slot), BigInt(acceptor.slot), ...entryArgs(s), s.nonce, s.expiry, s.orderSig, s.acceptTerms, s.acceptNotAfter, s.acceptSig,
    ]), heroLeg(world, acceptor, "follow")],
    spec: {
      outputs: heroes.map((h) => heroContinuation(world, h)),
      assets: keptAssets(heroes),
      packets: recordPackets([{ sheet: orderer.sheet, state: a }, { sheet: acceptor.sheet, state: b }], [
        entryRoll(orderer.serial, 0, s.terms), entryRoll(acceptor.serial, 1, s.acceptTerms),
      ]),
    },
  };
}

export function abort(world: World, hero: Hero): Spend {
  return heroSpend(world, hero, "abort", [BigInt(hero.slot)], { sheet: hero.sheet, state: cleared(hero.state) });
}

interface SessionStep {
  readonly hero: Hero;
  readonly fn?: "obey" | "obeyDeath" | "obeyAbsorb";
  readonly amount?: bigint;
  readonly clear?: boolean;
  readonly sheet?: RecordData;
}

// Module asset routes use final transaction positions, including the hero outputs.
// A hero running obeyDeath is paid to its owner's program without its HERO units and writes no records.
export function moduleStep(world: World, module: Leg, spec: Pick<Spec, "outputs" | "assets" | "packets">,
  steps: readonly SessionStep[], rolls?: readonly RecordData[]): Spend {
  const [lead, ...extra] = spec.outputs;
  if (!lead || steps.length < 1 || steps.length > 2) throw new Error("module output and one or two hero steps required");
  const living = steps.filter(({ fn }) => fn !== "obeyDeath");
  if (rolls && rolls.length !== living.length) throw new Error("one roll per living hero required");
  const dying = new Set(steps.filter(({ fn }) => fn === "obeyDeath").map(({ hero }) => hero));
  return {
    legs: [module, ...steps.map(({ hero, fn = "obey" }, i) => {
      const partner = steps[1 - i]?.hero;
      return heroLeg(world, hero, fn, [partner ? BigInt(2 - i) : 0n, BigInt(hero.slot), BigInt(partner?.slot ?? 0)]);
    })],
    spec: {
      outputs: [lead, ...steps.map(({ hero, amount }) => dying.has(hero)
        ? { script: p2tr(hero.sheet.ownerProgram as Uint8Array), amount: amount ?? BigInt(hero.coin.value) }
        : heroContinuation(world, hero, amount)), ...extra],
      assets: keptAssets(steps.map(({ hero }) => hero), 1, spec.assets, (hero, assetId) => dying.has(hero) && assetId === world.assets.hero),
      packets: {
        ...(living.length ? recordPackets(living.map(({ hero, fn, clear, sheet }) => ({
          sheet: sheet ?? hero.sheet, state: clear || fn === "obeyAbsorb" ? cleared(hero.state) : hero.state,
        })), rolls) : {}),
        ...spec.packets,
      },
    },
  };
}

export const dueForRenewal = (world: { manifest: { renewWindow: number } }, c: Pick<Coin, "expiresAt">, nowSeconds: number): boolean =>
  c.expiresAt === undefined || c.expiresAt - nowSeconds < world.manifest.renewWindow;

export class RenewFirst extends Error {
  constructor(readonly serial: bigint) {
    super("Renew this hero first");
  }
}

/** Hero.beforeRenewal's bound for a session ending by `deadline`, checked before anything is signed. */
export function checkEntryLife(world: { manifest: { renewWindow: number } }, hero: Pick<Hero, "serial" | "coin">, deadline: bigint): void {
  const e = hero.coin.expiresAt;
  if (e === undefined || !beforeRenewal(deadline, BigInt(world.manifest.renewWindow), BigInt(e))) throw new RenewFirst(hero.serial);
}

/** The latest session deadline `checkEntryLife` admits for this hero's coin; undefined while its expiry is unknown. */
export const latestDeadline = (world: { manifest: { renewWindow: number } }, hero: Pick<Hero, "coin">): bigint | undefined =>
  hero.coin.expiresAt === undefined ? undefined : BigInt(hero.coin.expiresAt) - MAX_SESSION - BigInt(world.manifest.renewWindow);

const FLOOR_SLACK = 60;

const fundNearFloor = (c: Pick<Coin, "expiresAt">, nowSeconds: number): boolean =>
  c.expiresAt === undefined || c.expiresAt - nowSeconds <= FUND_FLOOR + FLOOR_SLACK;

/** An offer Offer.summon would refuse, or soon will: within OFFER_FLOOR plus a minute of expiry, or of unknown expiry. */
export const offerNearFloor = (c: Pick<Coin, "expiresAt">, nowSeconds: number): boolean =>
  c.expiresAt === undefined || c.expiresAt - nowSeconds <= OFFER_FLOOR + FLOOR_SLACK;

/** A lane coin within LANE_FLOOR plus a minute of expiry; an unknown expiry is left to the script. */
export const laneNearFloor = (c: Pick<Coin, "expiresAt">, nowSeconds: number): boolean =>
  c.expiresAt !== undefined && c.expiresAt - nowSeconds <= LANE_FLOOR + FLOOR_SLACK;

export const renewHero = (world: World, hero: Hero, sign: Signer): Renewal => ({
  legs: [{ coin: hero.coin, contract: world.hero(hero.serial), fn: "renew", signer: sign }],
  packets: recordPackets([hero], hero.roll && [hero.roll]),
});

export const keepHero = (world: World, hero: Hero, consent: { sig: Uint8Array; notAfter: bigint }): Renewal => ({
  // The stack puts the first parameter on top.
  legs: [{ coin: hero.coin, contract: world.hero(hero.serial), fn: "keep", witness: [ScriptNum().encode(consent.notAfter), consent.sig] }],
  packets: recordPackets([hero]),
});

export const renewLane = (world: World, lane: Coin, sign: Signer): Renewal => ({
  legs: [{ coin: lane, contract: world.lane(laneAt(world, lane).id), fn: "renew", signer: sign }],
});

export const cancelOffer = (world: World, offer: Coin, owner: Owner, sign: Signer): Spend => ({
  legs: [{ coin: offer, contract: world.offer(owner.key, owner.program), fn: "cancel", args: [SIG], signer: sign }],
  spec: { outputs: [{ script: p2tr(owner.program), amount: BigInt(offer.value) }] },
});

/** What a wallet pays, and where, to fund `hero`'s purse; refuses an amount the deposit would take over the cap. */
export function purseFunding(world: World, hero: Hero, amount: bigint): { address: string; amount: bigint } {
  if (BigInt(hero.coin.value) + amount > CARRIER + PURSE_CAP) throw new RangeError("within the purse cap");
  return { address: world.fund(hero.sheet.ownerKey as Uint8Array).address, amount };
}

/** The outpoint of the checkpoint through which `fn` spends `coin`: what `tx.inputs[i].outpoint` reads. */
function checkpointOutpoint(world: World, contract: Contract, fn: string, coin: Pick<Coin, "txid" | "vout" | "value">): Outpoint {
  const { tapLeafScript } = contract.vtxoScript.functionByName(fn)!;
  const { checkpoints: [checkpoint] } = buildOffchainTx([{ txid: coin.txid, vout: coin.vout, value: coin.value, tapLeafScript, tapTree: contract.tapTree }],
    [{ script: contract.pkScript, amount: BigInt(coin.value) }], world.client.checkpoint);
  return { txid: hex.decode(checkpoint!.id).reverse(), vout: 0n };
}

/** What a deposit or stash signature names for `fund`: the outpoint of the checkpoint that input 1 spends. */
export const fundOutpoint = (world: World, hero: Hero, fund: Pick<Coin, "txid" | "vout" | "value">): Outpoint =>
  checkpointOutpoint(world, world.fund(hero.sheet.ownerKey as Uint8Array), "deposit", fund);

/** What an attest signature names for the reader. */
export const readerOutpoint = (world: World, reader: Leg): Outpoint => checkpointOutpoint(world, reader.contract, reader.fn, reader.coin);

export function deposit(world: World, hero: Hero, d: { fund: Coin; notAfter: bigint; sig: Uint8Array }, nowSeconds = Math.floor(Date.now() / 1000)): Spend {
  if (d.fund.assets.length > 0) throw new Error("the Fund coin carries assets, which a deposit would not move: stash them");
  if (fundNearFloor(d.fund, nowSeconds)) throw new RangeError("the Fund coin is too near its expiry");
  return {
    legs: [
      heroLeg(world, hero, "act", actArgs(hero, Action.DEPOSIT, { notAfter: d.notAfter, sig: d.sig })),
      { coin: d.fund, contract: world.fund(hero.sheet.ownerKey as Uint8Array), fn: "deposit", args: [BigInt(hero.slot)] },
    ],
    spec: {
      outputs: [heroContinuation(world, hero, BigInt(hero.coin.value) + BigInt(d.fund.value))],
      assets: keptAssets([hero]),
      packets: records({ sheet: hero.sheet, state: deposited(hero.state) }),
    },
  };
}

export function withdraw(world: World, hero: Hero, w: { amount: bigint; toProgram: Uint8Array; notAfter: bigint; sig: Uint8Array }): Spend {
  const rest = BigInt(hero.coin.value) - w.amount;
  if (w.amount < CARRIER) throw new RangeError("at least the carrier");
  if (rest < CARRIER) throw new RangeError("purse holds the amount");
  return {
    legs: [heroLeg(world, hero, "act", actArgs(hero, Action.WITHDRAW, { amount: w.amount, toProgram: w.toProgram, notAfter: w.notAfter, sig: w.sig }))],
    spec: {
      outputs: [heroContinuation(world, hero, rest), { script: p2tr(w.toProgram), amount: w.amount }],
      assets: keptAssets([hero]),
      packets: records({ sheet: hero.sheet, state: withdrawn(hero.state) }),
    },
  };
}

export const train = (world: World, hero: Hero, s: { energy: bigint; t: bigint; notAfter: bigint; sig: Uint8Array }): Spend =>
  heroSpend(world, hero, "act", actArgs(hero, Action.TRAIN, { energy: s.energy, t: s.t, notAfter: s.notAfter, sig: s.sig }),
    { sheet: hero.sheet, state: trained(hero.state, s.t, s.energy) });

export const bump = (world: World, hero: Hero, b: { notAfter: bigint; sig: Uint8Array }): Spend =>
  heroSpend(world, hero, "act", actArgs(hero, Action.BUMP, { notAfter: b.notAfter, sig: b.sig }), { sheet: hero.sheet, state: bumped(hero.state) });

type Group = NonNullable<Spec["assets"]>[number];

/** Every unit `coin` carries, from input `vin` to output `vout`. */
const carried = (coin: Coin, vin: number, vout: number): Group[] =>
  coin.assets.map(({ assetId, amount }) => ({ assetId, inputs: [{ vin, amount: BigInt(amount) }], outputs: [{ vout, amount: BigInt(amount) }] }));

const rerouted = (hero: Hero, assetId: string, inputs: Group["inputs"], outputs: Group["outputs"]): Group[] =>
  [...keptAssets([hero]).filter((g) => g.assetId !== assetId), { assetId, inputs, outputs }];

/** What a wallet sends the owner's Fund address to stash `amount` units of `assetId` in `hero`'s bag. */
export function stashFunding(world: World, hero: Hero, assetId: string, amount: bigint) {
  if (assetId === world.assets.hero) throw new Error("not the hero asset");
  if (amount < 1n) throw new RangeError("at least one unit");
  if (BigInt(hero.coin.value) > PURSE_CAP) throw new RangeError("within the purse cap");
  const kinds = Object.keys(assetsOf(hero.coin)).filter((id) => id !== world.assets.hero);
  if (!kinds.includes(assetId) && kinds.length >= BAG_KINDS) throw new RangeError("at most six kinds in the bag");
  return { address: world.fund(hero.sheet.ownerKey as Uint8Array).address, amount: CARRIER, assets: [{ assetId, amount }] };
}

/** Moves the one asset `fund` carries into the bag; the purse takes its sats. */
export function stash(world: World, hero: Hero, s: { fund: Coin; notAfter: bigint; sig: Uint8Array }, nowSeconds = Math.floor(Date.now() / 1000)): Spend {
  const [unit, ...more] = s.fund.assets;
  if (!unit || more.length > 0) throw new Error("the Fund coin holds one asset");
  if (fundNearFloor(s.fund, nowSeconds)) throw new RangeError("the Fund coin is too near its expiry");
  const kept = held(hero.coin, unit.assetId), amount = BigInt(unit.amount);
  return {
    legs: [
      heroLeg(world, hero, "act", actArgs(hero, Action.STASH, { notAfter: s.notAfter, sig: s.sig })),
      { coin: s.fund, contract: world.fund(hero.sheet.ownerKey as Uint8Array), fn: "deposit", args: [BigInt(hero.slot)] },
    ],
    spec: {
      outputs: [heroContinuation(world, hero, BigInt(hero.coin.value) + BigInt(s.fund.value))],
      assets: rerouted(hero, unit.assetId, [...(kept > 0n ? [{ vin: 0, amount: kept }] : []), { vin: 1, amount }], [{ vout: 0, amount: kept + amount }]),
      packets: records({ sheet: hero.sheet, state: stashed(hero.state) }),
    },
  };
}

/** Pays `amount` units of the bag with one carrier from the purse to `toProgram`; act takes the asset in key and energy. */
export function unstash(world: World, hero: Hero, u: { assetId: string; amount: bigint; toProgram: Uint8Array; notAfter: bigint; sig: Uint8Array }): Spend {
  const kept = held(hero.coin, u.assetId), rest = BigInt(hero.coin.value) - CARRIER;
  if (u.assetId === world.assets.hero) throw new Error("not the hero asset");
  if (u.amount < 1n || u.amount > kept) throw new RangeError("bag gives the units");
  if (rest < CARRIER) throw new RangeError("purse pays the carrier");
  const { txid, gidx } = assetArg(u.assetId);
  const left = kept - u.amount;
  return {
    legs: [heroLeg(world, hero, "act", actArgs(hero, Action.UNSTASH, {
      key: txid, energy: gidx, amount: u.amount, toProgram: u.toProgram, notAfter: u.notAfter, sig: u.sig,
    }))],
    spec: {
      outputs: [heroContinuation(world, hero, rest), { script: p2tr(u.toProgram), amount: CARRIER }],
      assets: rerouted(hero, u.assetId, [{ vin: 0, amount: kept }], [...(left > 0n ? [{ vout: 0, amount: left }] : []), { vout: 1, amount: u.amount }]),
      packets: records({ sheet: hero.sheet, state: unstashed(hero.state) }),
    },
  };
}

const ATTEST_FN = "attest";
const RETIRE_FN = "retire";

/** What a reader binds to: the script hash a hero's input carries while it attests. */
export const attestHash = (world: World, serial: bigint): Uint8Array => functionHash(world.hero(serial), ATTEST_FN);

/** The hero is input 0 and continues at output 0; the reader is input 1 and its outputs follow; `a.sig` names `readerOutpoint`. */
export function attest(world: World, hero: Hero, reader: Leg & { coin: Pick<Coin, "expiresAt"> }, readerSpec: Pick<Spec, "outputs" | "assets">,
  a: { notAfter: bigint; sig: Uint8Array }, nowSeconds = Math.floor(Date.now() / 1000)): Spend {
  if (dueForRenewal(world, reader.coin, nowSeconds)) throw new RangeError("the reader coin expires within the hero's renewal window");
  return {
    legs: [heroLeg(world, hero, ATTEST_FN, [BigInt(hero.slot), functionHash(reader.contract, reader.fn), 1n, a.notAfter, a.sig]), reader],
    spec: {
      outputs: [heroContinuation(world, hero), ...readerSpec.outputs],
      assets: keptAssets([hero], 0, readerSpec.assets),
      packets: records({ sheet: hero.sheet, state: attested(hero.state) }),
    },
  };
}

type ExitTerms = { payout: Uint8Array; notAfter: bigint; sig: Uint8Array };

function plainExit(world: World, hero: Hero, r: ExitTerms): Spend {
  if (hero.coin.assets.length !== 1) throw new Error("bag empty");
  return {
    legs: [heroLeg(world, hero, RETIRE_FN, [BigInt(hero.slot), new Uint8Array(32), 0n, r.payout, r.notAfter, r.sig])],
    spec: {
      outputs: [{ script: p2tr(r.payout), amount: BigInt(hero.coin.value) }],
      assets: [{ assetId: world.assets.hero, inputs: [{ vin: 0, amount: hero.serial }], outputs: [] }],
    },
  };
}

/** A plain exit: the hero's HERO units burn and its whole value goes to `payout`. */
export function retire(world: World, hero: Hero, r: ExitTerms): Spend {
  if (hero.state.mode !== Mode.IDLE) throw new Error("hero idle");
  return plainExit(world, hero, r);
}

export function abandonEgg(world: World, egg: Hero, r: ExitTerms): Spend {
  if (egg.state.mode !== Mode.EGG) throw new Error("an egg");
  return plainExit(world, egg, r);
}

export function immigrate(source: World, destination: World, hero: Hero, move: {
  lane: Coin; program: Uint8Array; card: Uint8Array; notAfter: bigint; sig: Uint8Array;
}): Spend {
  if (source.client !== destination.client) throw new Error("the worlds must share an Arkade client");
  if (hero.state.mode !== Mode.IDLE) throw new Error("hero idle");
  if (hero.coin.assets.length !== 1 || held(hero.coin, source.assets.hero) !== hero.serial) throw new Error("bag empty");
  const l = laneAt(destination, move.lane);
  if (l.source?.hero !== source.assets.hero || hero.serial < l.source.floor || hero.serial > l.source.ceil) {
    throw new Error(`lane ${l.id} does not take this hero from its source`);
  }
  const lane = destination.lane(l.id);
  const arrived = heroOutput(destination.heroConstants, hero.serial);
  return {
    legs: [
      { coin: move.lane, contract: lane, fn: "immigrate", args: [BigInt(hero.slot), arrived.parity, move.program, move.card] },
      heroLeg(source, hero, RETIRE_FN, [BigInt(hero.slot), functionHash(lane, "immigrate"), 0n, arrived.pkScript.slice(2), move.notAfter, move.sig]),
    ],
    spec: {
      outputs: [
        { script: lane.pkScript, amount: BigInt(move.lane.value) },
        { script: arrived.pkScript, amount: BigInt(hero.coin.value) },
      ],
      assets: [
        ...carried(move.lane, 0, 0),
        { assetId: source.assets.hero, inputs: [{ vin: 1, amount: hero.serial }], outputs: [] },
        { assetId: destination.assets.hero, inputs: [], outputs: [{ vout: 1, amount: hero.serial }] },
      ],
      packets: records({
        sheet: { ...hero.sheet, ownerProgram: move.program },
        state: { ...cleared(hero.state), sessionNonce: 0n, modeRound: 0n },
      }),
    },
  };
}

/** Takes a Fund coin back whole: its sats and every unit it carries go to `toProgram`, as no deposit can take a coin with units. */
export const cancelFund = (world: World, fund: Coin, ownerKey: Uint8Array, toProgram: Uint8Array, sign: Signer): Spend => ({
  legs: [{ coin: fund, contract: world.fund(ownerKey), fn: "cancel", args: [SIG], signer: sign }],
  spec: { outputs: [{ script: p2tr(toProgram), amount: BigInt(fund.value) }], assets: carried(fund, 0, 0) },
});
