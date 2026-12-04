import { hex } from "@scure/base";
import { arkade, asset, getNetwork, networks, type ArkProvider, type IndexerProvider, type NetworkName } from "@arkade-os/sdk";
import { EVMNET, publicKeyFields } from "@arkade/beacon";
import heroArtifact from "../../contracts/artifacts/hero.json" with { type: "json" };
import laneArtifact from "../../contracts/artifacts/mint_lane.json" with { type: "json" };
import offerArtifact from "../../contracts/artifacts/offer.json" with { type: "json" };
import vaultArtifact from "../../contracts/artifacts/genesis_vault.json" with { type: "json" };
import fundArtifact from "../../contracts/artifacts/fund.json" with { type: "json" };
import wildsArtifact from "../../contracts/artifacts/wilds.json" with { type: "json" };
import duelArtifact from "../../contracts/artifacts/duel.json" with { type: "json" };
import { heroConstants, heroOutput, serialBytes, type LaneConstants } from "./address.ts";
import { serialOf } from "./kernel.ts";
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
  readonly vault: Contract;
  readonly wilds: Contract;
  readonly duel: Contract;
  readonly heroConstants: LaneConstants;
  readonly client: arkade.Arkade;
  readonly operator: ArkProvider;
  readonly indexer: IndexerProvider;
}

function program(json: unknown): arkade.Program {
  if (!arkade.isCompilerArtifact(json)) throw new Error("not an arkadec artifact");
  return arkade.programFromArtifact(json);
}

/** What `tx.inputs[i].arkadeScriptHash` reads for an input spent through `fn`. */
export function functionHash(c: Contract, fn: string): Uint8Array {
  const script = c.vtxoScript.functionByName(fn)?.arkadeScript;
  if (!script) throw new Error(`no Arkade Script function ${fn}`);
  return arkade.arkadeScriptHash(script);
}

const COMMITTED: Programs = { hero: program(heroArtifact), lane: program(laneArtifact), offer: program(offerArtifact), vault: program(vaultArtifact) };
const WILDS = program(wildsArtifact);
export const programsOf = (deps: Deps): Programs => deps.programs ?? COMMITTED;
const FUND = program(fundArtifact);
const DUEL = program(duelArtifact);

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
  const heroAt = (serial: Uint8Array, engageHash: Uint8Array, breedHash: Uint8Array) =>
    client.contract(p.hero, { heroAsset, worldId, beacon, serial, engageHash, renewWindow, seqAsset, breedHash });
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

  const publisher = hex.decode(manifest.publisher);
  const lanes = new Map(manifest.lanes.map((l) => [l.id, client.contract(p.lane, {
    heroAsset, heroCtrl: assetArg(assets.heroCtrl), seqAsset, gen0Asset: assetArg(assets.gen0),
    worldId, laneId: l.id, seqSupply: l.seqSupply, treasury: hex.decode(l.treasury), price: l.price, publisher,
    beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period), ...constants,
    breedHash, breedPrice: l.breedPrice,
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

  return {
    manifest, worldId, assets, hero, heroScript, lane, wilds,
    offer: (ownerKey, ownerProgram) => client.contract(p.offer, { heroAsset, ownerKey, ownerProgram }),
    fund: (ownerKey) => client.contract(FUND, { heroAsset, ownerKey }),
    vault: client.contract(p.vault, { publisherKey: publisher }),
    duel: client.contract(DUEL, {
      heroAsset, worldId, beacon, beaconGenesis: BigInt(EVMNET.genesis), beaconPeriod: BigInt(EVMNET.period),
      renewWindow, poolWindow: BigInt(manifest.duel.poolWindow), publisher,
    }),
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
  return world;
}
