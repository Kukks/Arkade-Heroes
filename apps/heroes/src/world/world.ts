import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { arkade, asset, getNetwork, networks, type ArkProvider, type IndexerProvider, type NetworkName } from "@arkade-os/sdk";
import { EVMNET, publicKeyFields } from "@arkade/beacon";
import heroArtifact from "../../contracts/artifacts/hero.json" with { type: "json" };
import laneArtifact from "../../contracts/artifacts/mint_lane.json" with { type: "json" };
import laneV2Artifact from "../../contracts/artifacts/mint_lane_v2.json" with { type: "json" };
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
import { MINT_LANE_V2, canonical, parseModuleListing, validateRenewWindow, validateRoundCap, validateStockWindow, type LaneSource, type Manifest, type ModuleEntry, type ModuleListing, type WORLD_WIDE } from "./manifest.ts";

export type Contract = arkade.ArkadeContract;

export type ModuleKind = "wilds" | "duel" | "deathMatch";

/** A listed entry, with the contract this build derives for it; one without is never offered, signed into or stepped. */
export type Module = ModuleEntry & ({ readonly kind: ModuleKind; readonly contract: Contract } | { readonly contract?: undefined });
export type Derived = Extract<Module, { readonly contract: Contract }>;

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
  readonly client?: arkade.Arkade;
}

export interface World {
  readonly manifest: Manifest;
  readonly worldId: Uint8Array;
  readonly assets: { readonly heroCtrl: string; readonly seq: string; readonly gen0: string; readonly hero: string };
  readonly sources: readonly World[];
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
  /** Each kind's `.1`, then every other listed entry in listed order, keyed by program; `wilds`, `duel` and `deathMatch` are each kind's `.1`. */
  readonly modules: ReadonlyMap<string, Module>;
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
const LANE_V2 = program(laneV2Artifact);
const WILDS = program(wildsArtifact);
export const programsOf = (deps: Deps): Programs => deps.programs ?? COMMITTED;
const FUND = program(fundArtifact);
const DUEL = program(duelArtifact);
const DEATH_MATCH = program(deathMatchArtifact);
const FORGE = program(forgeArtifact);
const BUY_OFFER = program(buyOfferArtifact);

interface Built {
  readonly artifact: {
    readonly contractName: string; readonly codeHash: string; readonly constructorInputs: readonly { readonly name: string; readonly type: string }[];
    readonly functions: readonly { readonly name: string; readonly arkade?: unknown; readonly leaves: readonly { readonly asm: readonly string[] }[] }[];
  };
  readonly program: arkade.Program;
}

/** Every leaf of a module must be a covenant function on the operator's key, or a module coin could be spent outside its covenant. */
export function covenantOnly(artifact: Pick<Built["artifact"], "contractName" | "functions">): void {
  for (const f of artifact.functions) {
    if (f.arkade === undefined || f.leaves.some((l) => l.asm.join(" ") !== `<OPERATOR_KEY:${f.name}> OP_CHECKSIG`)) {
      throw new Error(`${artifact.contractName}.${f.name}: not a covenant function on the operator's key`);
    }
  }
}

/** This build's module artifacts by file name; an entry naming another is listed but not derivable. */
const BUILT: Readonly<Record<string, Built>> = {
  wilds: { artifact: wildsArtifact, program: WILDS },
  duel: { artifact: duelArtifact, program: DUEL },
  death_match: { artifact: deathMatchArtifact, program: DEATH_MATCH },
};
const SECTIONS: Readonly<Record<ModuleKind, string>> = { wilds: "wilds", duel: "duel", deathMatch: "death_match" };

/** The map `moduleAt` reads; two entries at one script would leave a session's version ambiguous. */
export function moduleMap(modules: readonly Module[]): ReadonlyMap<string, Module> {
  const map = new Map<string, Module>();
  for (const m of modules) {
    const other = map.get(m.script.slice(4));
    if (other) throw new Error(`${m.id}: the script of ${other.id}`);
    map.set(m.script.slice(4), m);
  }
  return map;
}

/** The listed entry whose program, the 32 bytes a hero's `sessionModule` holds, is `program`. */
export const moduleAt = (world: Pick<World, "modules">, program: Uint8Array): Module | undefined => world.modules.get(hex.encode(program));

export const derivedModules = (world: World): Derived[] => [...world.modules.values()].filter((m): m is Derived => m.contract !== undefined);

/** The derived entry for each kind's first contract. */
export const served = (world: World): Derived[] => [...world.modules.values()].filter((m): m is Derived => m.contract !== undefined && m.contract === world[m.kind]);

export function servedKind(world: World, program: Uint8Array): ModuleKind | undefined {
  const m = moduleAt(world, program);
  return m?.contract && m.contract === world[m.kind] ? m.kind : undefined;
}

export const duelCap = (entry: ModuleEntry): number => validateRoundCap(entry.args.roundCap, `${entry.id}: args.roundCap`);

/** A kind's `.1`, listed or made from its section, with the section's args either way; an unlisted one's script is recomputed and nothing checks it. */
const sectionEntry = (manifest: Manifest, kind: ModuleKind, listed?: ModuleEntry): ModuleEntry => ({
  id: `${kind}.1`, kind, artifact: SECTIONS[kind], codeHash: BUILT[SECTIONS[kind]]!.artifact.codeHash, script: "", status: "open", ...listed, args: canonical(manifest[kind]) as Record<string, unknown>,
});

function derive(client: arkade.Arkade, e: ModuleEntry, worldWide: Readonly<Record<string, arkade.ArkadeNestedValue>>): Module {
  if (!Object.hasOwn(BUILT, e.artifact)) return { ...e, contract: undefined };
  const { artifact, program } = BUILT[e.artifact]!;
  if (e.codeHash !== artifact.codeHash) throw new Error(`${e.id}: this build's ${e.artifact} artifact is ${artifact.codeHash}, not ${e.codeHash}`);
  if (artifact.contractName !== e.kind.charAt(0).toUpperCase() + e.kind.slice(1)) throw new Error(`${e.id}: the ${e.artifact} artifact is a ${artifact.contractName}, not a ${e.kind}`);
  covenantOnly(artifact);
  const inputs = artifact.constructorInputs;
  for (const k of Object.keys(e.args)) if (!inputs.some((i) => i.name === k)) throw new Error(`${e.id}: this build's ${e.artifact} artifact takes no ${k}`);
  const arg = ({ name, type }: { name: string; type: string }): arkade.ArkadeNestedValue => {
    if (Object.hasOwn(worldWide, name)) return worldWide[name]!;
    if (name === "roundCap") return BigInt(duelCap(e));
    const v = e.args[name];
    if (type === "int" && typeof v === "number") return BigInt(v);
    if (type === "AssetId" && typeof v === "string") return assetArg(v);
    throw new Error(`${e.id}: args.${name} is not a ${type}`);
  };
  const contract = client.contract(program, Object.fromEntries(inputs.map((i) => [i.name, arg(i)])));
  return { ...e, kind: e.kind as ModuleKind, script: hex.encode(contract.pkScript), contract };
}

function moduleArgs(manifest: Manifest, hero: string) {
  return {
    heroAsset: assetArg(hero), worldId: hex.decode(manifest.genesis), beacon: publicKeyFields(EVMNET.publicKey),
    beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period), renewWindow: BigInt(validateRenewWindow(manifest.renewWindow)),
    publisher: hex.decode(manifest.publisher), gear: manifest.gear ? assetArg(manifest.gear.ctrl).txid : new Uint8Array(32),
  } satisfies Record<(typeof WORLD_WIDE)[number], arkade.ArkadeNestedValue>;
}

export function deriveListing(world: World, plan: ModuleListing): Derived & { readonly pool: ModuleListing["pool"] } {
  const { sats, trophy, coins } = plan.pool;
  const listing = parseModuleListing({
    ...plan, pool: { coins, sats: sats.toString(), ...(trophy !== undefined && { trophy: trophy.toString() }) },
  }, world.manifest.renewWindow);
  if ([...world.modules.values()].some((m) => m.id === listing.id)) throw new Error(`${listing.id}: already listed`);
  const built = Object.hasOwn(BUILT, listing.artifact) ? BUILT[listing.artifact] : undefined;
  if (!built) throw new Error(`${listing.id}: this build has no ${listing.artifact} artifact`);
  const entry = derive(world.client, { ...listing, codeHash: built.artifact.codeHash, script: "" }, moduleArgs(world.manifest, world.assets.hero));
  if (!entry.contract) throw new Error(`${listing.id}: this build cannot derive it`);
  const existing = moduleAt(world, entry.contract.pkScript.slice(2));
  if (existing) throw new Error(`${entry.id}: the script of ${existing.id}`);
  return { ...entry, pool: listing.pool };
}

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

/** A lane that takes no immigrant: its serial range is empty, so no serial is one its source mints. */
const NO_SOURCE = { srcHero: { txid: new Uint8Array(32), gidx: 0n }, srcRetire: new Uint8Array(32), srcFloor: 1n, srcCeil: 0n };

export function sourceOf(world: World): LaneSource {
  const [first] = world.manifest.lanes;
  if (!first) throw new Error("a source world has no lanes");
  let floor = serialOf(first.id, 0n), ceil = serialOf(first.id, first.seqSupply - 1n);
  for (const l of world.manifest.lanes) {
    const low = serialOf(l.id, 0n);
    const high = serialOf(l.id, l.seqSupply - 1n);
    if (low < floor) floor = low;
    if (high > ceil) ceil = high;
    if (l.source && l.source.floor < floor) floor = l.source.floor;
    if (l.source && l.source.ceil > ceil) ceil = l.source.ceil;
  }
  const retireHash = hex.encode(functionHash(world.hero(serialOf(first.id, 0n)), "retire"));
  return { hero: world.assets.hero, retireHash, floor, ceil };
}

/** The world's contracts, with no check against the operator or the manifest's lane scripts. */
export async function instantiate(manifest: Manifest, deps: Deps): Promise<World> {
  const assets = assetIds(manifest.genesis);
  const worldWide = moduleArgs(manifest, assets.hero);
  const { heroAsset, worldId, renewWindow, publisher } = worldWide;
  const beaconKey = hex.decode(EVMNET.publicKey);
  validateRoundCap(manifest.duel?.roundCap, "manifest.duel.roundCap");
  const client = deps.client ?? await connect(deps, manifest.network);
  const p = programsOf(deps);
  const seqAsset = assetArg(assets.seq);
  const bidAt: BidAt = (bid, buyerKey, buyerProgram) => client.contract(BUY_OFFER, { heroAsset, bid, buyerKey, buyerProgram });
  const bids = bidPieces(bidAt);
  const heroAt = (serial: Uint8Array, engageHash: Uint8Array, breedHash: Uint8Array) =>
    client.contract(p.hero, { heroAsset, worldId, beaconKey, serial, engageHash, renewWindow, seqAsset, breedHash, ...bids });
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

  const lanes = new Map(manifest.lanes.map((l) => [l.id, client.contract(l.artifact === MINT_LANE_V2 ? LANE_V2 : p.lane, {
    heroAsset, heroCtrl: assetArg(assets.heroCtrl), seqAsset, gen0Asset: assetArg(assets.gen0),
    worldId, laneId: l.id, seqSupply: l.seqSupply, treasury: hex.decode(l.treasury), price: l.price, publisher,
    beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period), ...constants,
    breedHash, breedPrice: l.breedPrice, ...pieces,
    ...(l.source ? { srcHero: assetArg(l.source.hero), srcRetire: hex.decode(l.source.retireHash), srcFloor: l.source.floor, srcCeil: l.source.ceil } : NO_SOURCE),
  })]));
  if (lanes.size !== manifest.lanes.length) throw new Error("manifest: duplicate lane id");
  const lane = (id: bigint) => {
    const c = lanes.get(id);
    if (!c) throw new Error(`no lane ${id} in the manifest`);
    return c;
  };
  validateStockWindow(manifest.wilds.stockWindow, manifest.renewWindow);
  const listed = manifest.modules ?? [];
  const firsts = (["wilds", "duel", "deathMatch"] as const).map((kind) => sectionEntry(manifest, kind, listed.find((e) => e.id === `${kind}.1`)));
  const modules = moduleMap([...firsts, ...listed.filter((e) => !firsts.some((f) => f.id === e.id))].map((e) => derive(client, e, worldWide)));
  const first = (kind: ModuleKind) => {
    const m = [...modules.values()].find((x) => x.id === `${kind}.1`);
    if (!m?.contract) throw new Error(`${kind}.1: this build cannot derive the world's first ${kind}`);
    return m.contract;
  };

  const buyOffer = (bid: Uint8Array, buyerKey: Uint8Array, buyerProgram: Uint8Array) => {
    const c = bidAt(bid, buyerKey, buyerProgram);
    if (hex.encode(functionHash(c, "buy")) !== hex.encode(bidHash(bids, bid, buyerKey, buyerProgram))) throw new Error("BuyOffer buy hash differs from the hero's pieces");
    return c;
  };

  return {
    manifest, worldId, assets, sources: [], hero, heroScript, lane, offer, buyOffer, modules, wilds: first("wilds"), duel: first("duel"), deathMatch: first("deathMatch"),
    fund: (ownerKey) => client.contract(FUND, { heroAsset, ownerKey }),
    vault: client.contract(p.vault, { publisherKey: publisher }),
    ...(manifest.gear && { forge: forgeContract(client, manifest.wilds.trophy, manifest.gear.kinds.map((k) => k.price), publisher) }),
    heroConstants: constants, client, operator: deps.operator, indexer: deps.indexer,
  };
}

export async function openWorld(manifest: Manifest, deps: Deps): Promise<World> {
  const info = await deps.operator.getInfo();
  const client = deps.client ?? await connect(deps, manifest.network);
  if (client.network.name !== info.network || hex.encode(client.operatorKey) !== info.signerPubkey.slice(-64)) {
    throw new Error("the Arkade client uses another network or signer");
  }
  return open(manifest, { ...deps, client }, info);
}

async function open(manifest: Manifest, deps: Deps, info: Awaited<ReturnType<ArkProvider["getInfo"]>>): Promise<World> {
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
  for (const e of manifest.modules ?? []) {
    const m = [...world.modules.values()].find((x) => x.id === e.id);
    if (m?.contract && m.script !== e.script) throw new Error(`${e.id}: recomputed script ${m.script} is not the manifest's ${e.script}`);
  }
  const sources = new Map<string, World>();
  for (const m of manifest.sources ?? []) {
    if (m.operator !== manifest.operator) throw new Error("source manifest names another operator");
    const source = await open(m, deps, info);
    if (sources.has(source.assets.hero)) throw new Error(`source ${source.assets.hero}: listed twice`);
    sources.set(source.assets.hero, source);
  }
  const used = new Set<string>();
  for (const l of manifest.lanes) {
    if (!l.source) continue;
    const source = sources.get(l.source.hero);
    if (!source) throw new Error(`lane ${l.id}: no manifest for source ${l.source.hero}`);
    const actual = sourceOf(source);
    if (actual.retireHash !== l.source.retireHash || actual.floor !== l.source.floor || actual.ceil !== l.source.ceil) {
      throw new Error(`lane ${l.id}: source manifest does not reproduce the committed values`);
    }
    used.add(l.source.hero);
  }
  if (used.size !== sources.size) throw new Error("manifest: embedded source is named by no lane");
  return { ...world, sources: [...sources.values()] };
}
