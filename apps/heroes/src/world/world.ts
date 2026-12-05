import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { arkade, asset, getNetwork, networks, type ArkProvider, type IndexerProvider, type NetworkName } from "@arkade-os/sdk";
import { EVMNET, publicKeyFields } from "@arkade/beacon";
import heroArtifact from "../../contracts/artifacts/hero.json" with { type: "json" };
import laneArtifact from "../../contracts/artifacts/mint_lane.json" with { type: "json" };
import offerArtifact from "../../contracts/artifacts/offer.json" with { type: "json" };
import vaultArtifact from "../../contracts/artifacts/genesis_vault.json" with { type: "json" };
import fundArtifact from "../../contracts/artifacts/fund.json" with { type: "json" };
import wildsArtifact from "../../contracts/artifacts/wilds.json" with { type: "json" };
import duelArtifact from "../../contracts/artifacts/duel.json" with { type: "json" };
import deathMatchArtifact from "../../contracts/artifacts/death_match.json" with { type: "json" };
import forgeArtifact from "../../contracts/artifacts/forge.json" with { type: "json" };
import buyOfferArtifact from "../../contracts/artifacts/buy_offer.json" with { type: "json" };
import { heroConstants, heroOutput, serialBytes, type LaneConstants } from "./address.ts";
import { bidTerms, serialOf } from "./kernel.ts";
import { validateRenewWindow, validateStockWindow, type Manifest } from "./manifest.ts";

export type Contract = arkade.ArkadeContract;

export interface Programs {
  readonly hero: arkade.Program;
  readonly lane: arkade.Program;
  readonly offer: arkade.Program;
  readonly vault: arkade.Program;
}

export interface Deps {
  readonly operator: ArkProvider;
  readonly indexer: IndexerProvider;
  readonly programs?: Programs;
}

export interface World {
  readonly manifest: Manifest;
  readonly worldId: Uint8Array;
  readonly assets: { readonly heroCtrl: string; readonly seq: string; readonly gen0: string; readonly hero: string };
  hero(serial: bigint): Contract;
  heroScript(serial: bigint): Uint8Array;
  lane(id: bigint): Contract;
  offer(ownerKey: Uint8Array, ownerProgram: Uint8Array): Contract;
  fund(ownerKey: Uint8Array): Contract;
  /** The BuyOffer holding `bid`, as `bidTerms` packs it, for this buyer. */
  buyOffer(bid: Uint8Array, buyerKey: Uint8Array, buyerProgram: Uint8Array): Contract;
  readonly vault: Contract;
  readonly wilds: Contract;
  readonly duel: Contract;
  readonly deathMatch: Contract;
  readonly forge?: Contract;
  readonly heroConstants: LaneConstants;
  readonly client: arkade.Arkade;
  readonly operator: ArkProvider;
  readonly indexer: IndexerProvider;
}

export function program(json: unknown): arkade.Program {
  if (!arkade.isCompilerArtifact(json)) throw new Error("not an arkadec artifact");
  return arkade.programFromArtifact(json);
}

/** What `tx.inputs[i].arkadeScriptHash` reads for an input spent through `fn`. */
export function functionHash(c: Contract, fn: string): Uint8Array {
  const script = c.vtxoScript.functionByName(fn)?.arkadeScript;
  if (!script) throw new Error(`no Arkade Script function ${fn}`);
  return arkade.arkadeScriptHash(script);
}

type OfferPieces = Record<"offerPre" | "offerMid" | "offerSuf", Uint8Array>;

const offerHash = (p: OfferPieces, key: Uint8Array, program: Uint8Array) =>
  arkade.arkadeScriptHash(concatBytes(p.offerPre, key, p.offerMid, program, p.offerSuf));

/** Where `b` starts in the hex `script`, if it appears there exactly once and byte-aligned; otherwise -1. */
function onceIn(script: string, b: Uint8Array): number {
  const i = script.indexOf(hex.encode(b));
  return i % 2 === 0 && script.lastIndexOf(hex.encode(b)) === i ? i : -1;
}

/** Offer.summon either side of its owner's key and program, as MintLane splices them; they must rebuild three owners' hashes. */
function offerPieces(offerAt: (key: Uint8Array, program: Uint8Array) => Contract): OfferPieces {
  const owners = [1, 3, 5].map((n) => [schnorr.getPublicKey(new Uint8Array(32).fill(n)), schnorr.getPublicKey(new Uint8Array(32).fill(n + 1))] as const);
  const [key, program] = owners[0]!;
  const script = hex.encode(offerAt(key, program).vtxoScript.functionByName("summon")?.arkadeScript ?? new Uint8Array());
  const once = (b: Uint8Array) => onceIn(script, b);
  const i = once(key), j = once(program);
  if (i < 0 || j < i + 64) throw new Error("Offer.summon must hold its owner's key, then program, once each");
  const pieces = { offerPre: hex.decode(script.slice(0, i)), offerMid: hex.decode(script.slice(i + 64, j)), offerSuf: hex.decode(script.slice(j + 64)) };
  for (const [k, q] of owners) {
    if (hex.encode(functionHash(offerAt(k, q), "summon")) !== hex.encode(offerHash(pieces, k, q))) throw new Error("Offer.summon's pieces depend on the owner");
  }
  return pieces;
}

type BidPieces = Record<"bidPre" | "bidMid" | "bidTail" | "bidSuf", Uint8Array>;
type BidAt = (bid: Uint8Array, key: Uint8Array, program: Uint8Array) => Contract;

const bidHash = (p: BidPieces, bid: Uint8Array, key: Uint8Array, program: Uint8Array) =>
  arkade.arkadeScriptHash(concatBytes(p.bidPre, program, p.bidMid, key, p.bidTail, bid, p.bidSuf));

/** BuyOffer.buy either side of its buyer's program, key and bid, as Hero splices them; they must rebuild three bids by three buyers. */
export function bidPieces(bidAt: BidAt): BidPieces {
  const bids = [1, 3, 5].map((n) => [
    bidTerms(serialOf(BigInt(n), 7n), 10_000n * BigInt(n), 1_800_000_000n + BigInt(n)),
    schnorr.getPublicKey(new Uint8Array(32).fill(n)), schnorr.getPublicKey(new Uint8Array(32).fill(n + 1)),
  ] as const);
  const [bid, key, program] = bids[0]!;
  const script = hex.encode(bidAt(bid, key, program).vtxoScript.functionByName("buy")?.arkadeScript ?? new Uint8Array());
  const [i, j, k] = [program, key, bid].map((b) => onceIn(script, b)) as [number, number, number];
  if (i < 0 || j < i + 64 || k < j + 64) throw new Error("BuyOffer.buy must hold its buyer's program, then key, then bid, once each");
  const pieces = {
    bidPre: hex.decode(script.slice(0, i)), bidMid: hex.decode(script.slice(i + 64, j)),
    bidTail: hex.decode(script.slice(j + 64, k)), bidSuf: hex.decode(script.slice(k + 64)),
  };
  for (const [b, x, q] of bids) {
    if (hex.encode(functionHash(bidAt(b, x, q), "buy")) !== hex.encode(bidHash(pieces, b, x, q))) throw new Error("BuyOffer.buy's pieces depend on the bid");
  }
  return pieces;
}

const COMMITTED: Programs = { hero: program(heroArtifact), lane: program(laneArtifact), offer: program(offerArtifact), vault: program(vaultArtifact) };
const WILDS = program(wildsArtifact);
export const programsOf = (deps: Deps): Programs => deps.programs ?? COMMITTED;
const FUND = program(fundArtifact);
const DUEL = program(duelArtifact);
const DEATH_MATCH = program(deathMatchArtifact);
const FORGE = program(forgeArtifact);
const BUY_OFFER = program(buyOfferArtifact);

/** The Forge of a world whose TROPHY is `trophy`, selling kind k for `prices[k - 1]`. */
export const forgeContract = (client: arkade.Arkade, trophy: string, prices: readonly bigint[], publisher: Uint8Array): Contract =>
  client.contract(FORGE, { trophy: assetArg(trophy), prices: [...prices], publisher });

/** With a network, addresses are built for it, and an operator that names another is refused. */
export async function connect(deps: Deps, network?: string) {
  if (network === undefined) return arkade.Arkade.connect({ arkade: deps.operator, indexer: deps.indexer });
  const info = await deps.operator.getInfo();
  if (info.network !== network) throw new Error(`operator network ${info.network} is not the manifest's ${network}`);
  if (!Object.hasOwn(networks, network)) throw new Error(`the SDK has no network ${network}`);
  return arkade.Arkade.connect({ arkade: deps.operator, indexer: deps.indexer, network: getNetwork(network as NetworkName) });
}

export const assetIds = (genesis: string) => {
  const id = (group: number) => asset.AssetId.create(genesis, group).toString();
  return { heroCtrl: id(0), seq: id(1), gen0: id(2), hero: id(3) };
};

/** The SDK's AssetId constructor argument: txid in the reverse of `AssetId.txid`'s byte order. */
export function assetArg(id: string) {
  const a = asset.AssetId.fromString(id);
  return { txid: a.txid.slice().reverse(), gidx: BigInt(a.groupIndex) };
}

/** The world's contracts, with no check against the operator or the manifest's lane scripts. */
export async function instantiate(manifest: Manifest, deps: Deps): Promise<World> {
  const renewWindow = BigInt(validateRenewWindow(manifest.renewWindow));
  const client = await connect(deps, manifest.network);
  const p = programsOf(deps);
  const worldId = hex.decode(manifest.genesis);
  const assets = assetIds(manifest.genesis);
  const heroAsset = assetArg(assets.hero);
  const beacon = publicKeyFields(EVMNET.publicKey);
  const seqAsset = assetArg(assets.seq);
  const bidAt: BidAt = (bid, buyerKey, buyerProgram) => client.contract(BUY_OFFER, { heroAsset, bid, buyerKey, buyerProgram });
  const bids = bidPieces(bidAt);
  const heroAt = (serial: Uint8Array, engageHash: Uint8Array, breedHash: Uint8Array) =>
    client.contract(p.hero, { heroAsset, worldId, beacon, serial, engageHash, renewWindow, seqAsset, breedHash, ...bids });
  const hashOf = (c: Contract, fn: string) => {
    const script = c.vtxoScript.functionByName(fn)?.arkadeScript;
    if (!script) throw new Error(`Hero has no ${fn} script`);
    return arkade.arkadeScriptHash(script);
  };
  const serials = [serialOf(0n, 0n), serialOf(0n, 1n), serialOf(1n, 7n)];
  const sample = heroAt(serialBytes(serials[0]!), new Uint8Array(32), new Uint8Array(32));
  const engageHash = hashOf(sample, "engage");
  const breedHash = hashOf(sample, "breed");

  const constants = heroConstants((s) => {
    const c = heroAt(s, engageHash, breedHash);
    if (hex.encode(hashOf(c, "engage")) !== hex.encode(engageHash)) throw new Error("Hero engage hash changed on instantiation");
    if (hex.encode(hashOf(c, "breed")) !== hex.encode(breedHash)) throw new Error("Hero breed hash changed on instantiation");
    const tag = c.vtxoScript.functionByName("tag");
    if (!tag) throw new Error("Hero has no tag function");
    return { pkScript: c.pkScript, tagLeaf: tag.tapLeafScript };
  }, serials);
  const heroScript = (serial: bigint) => heroOutput(constants, serial).pkScript;

  const heroes = new Map<bigint, Contract>();
  const hero = (serial: bigint) => {
    let c = heroes.get(serial);
    if (!c) {
      c = heroAt(serialBytes(serial), engageHash, breedHash);
      if (hex.encode(c.pkScript) !== hex.encode(heroScript(serial))) throw new Error(`serial ${serial}: the lane constants give another address`);
      heroes.set(serial, c);
    }
    return c;
  };

  const offerAt = (ownerKey: Uint8Array, ownerProgram: Uint8Array) => client.contract(p.offer, { heroAsset, ownerKey, ownerProgram });
  const pieces = offerPieces(offerAt);
  const offer = (ownerKey: Uint8Array, ownerProgram: Uint8Array) => {
    const c = offerAt(ownerKey, ownerProgram);
    if (hex.encode(functionHash(c, "summon")) !== hex.encode(offerHash(pieces, ownerKey, ownerProgram))) throw new Error("Offer summon hash differs from the lane's pieces");
    return c;
  };

  const publisher = hex.decode(manifest.publisher);
  const gear = manifest.gear ? assetArg(manifest.gear.ctrl).txid : new Uint8Array(32);
  const lanes = new Map(manifest.lanes.map((l) => [l.id, client.contract(p.lane, {
    heroAsset, heroCtrl: assetArg(assets.heroCtrl), seqAsset, gen0Asset: assetArg(assets.gen0),
    worldId, laneId: l.id, seqSupply: l.seqSupply, treasury: hex.decode(l.treasury), price: l.price, publisher,
    beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period), ...constants,
    breedHash, breedPrice: l.breedPrice, ...pieces,
  })]));
  const lane = (id: bigint) => {
    const c = lanes.get(id);
    if (!c) throw new Error(`no lane ${id} in the manifest`);
    return c;
  };
  const wilds = client.contract(WILDS, {
    heroAsset, trophy: assetArg(manifest.wilds.trophy), beacon, beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period),
    renewWindow, stockWindow: BigInt(validateStockWindow(manifest.wilds.stockWindow, manifest.renewWindow)), publisher,
  });

  const buyOffer = (bid: Uint8Array, buyerKey: Uint8Array, buyerProgram: Uint8Array) => {
    const c = bidAt(bid, buyerKey, buyerProgram);
    if (hex.encode(functionHash(c, "buy")) !== hex.encode(bidHash(bids, bid, buyerKey, buyerProgram))) throw new Error("BuyOffer buy hash differs from the hero's pieces");
    return c;
  };

  return {
    manifest, worldId, assets, hero, heroScript, lane, wilds, offer, buyOffer,
    fund: (ownerKey) => client.contract(FUND, { heroAsset, ownerKey }),
    vault: client.contract(p.vault, { publisherKey: publisher }),
    duel: client.contract(DUEL, {
      heroAsset, worldId, beacon, beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period),
      renewWindow, poolWindow: BigInt(manifest.duel.poolWindow), publisher, gear,
    }),
    deathMatch: client.contract(DEATH_MATCH, {
      heroAsset, beacon, beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period),
      renewWindow, poolWindow: BigInt(manifest.deathMatch.poolWindow), publisher, gear,
    }),
    ...(manifest.gear && { forge: forgeContract(client, manifest.wilds.trophy, manifest.gear.kinds.map((k) => k.price), publisher) }),
    heroConstants: constants, client, operator: deps.operator, indexer: deps.indexer,
  };
}

export async function openWorld(manifest: Manifest, deps: Deps): Promise<World> {
  const info = await deps.operator.getInfo();
  if (info.signerPubkey !== manifest.signer) throw new Error(`operator signer ${info.signerPubkey} is not the manifest's ${manifest.signer}`);
  if (info.network !== manifest.network) throw new Error(`operator network ${info.network} is not the manifest's ${manifest.network}`);
  const world = await instantiate(manifest, deps);
  for (const l of manifest.lanes) {
    const script = hex.encode(world.lane(l.id).pkScript);
    if (script !== l.script) throw new Error(`lane ${l.id}: recomputed script ${script} is not the manifest's ${l.script}`);
  }
  const { gear } = manifest;
  if (gear && world.forge) {
    const ctrl = asset.AssetId.create(gear.txid, 0).toString();
    if (gear.ctrl !== ctrl) throw new Error(`gear: control asset ${gear.ctrl} is not group 0 of ${gear.txid}`);
    const script = hex.encode(world.forge.pkScript);
    if (script !== gear.script) throw new Error(`forge: recomputed script ${script} is not the manifest's ${gear.script}`);
  }
  return world;
}
