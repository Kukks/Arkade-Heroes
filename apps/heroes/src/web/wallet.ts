import { hex } from "@scure/base";
import {
  ArkAddress, ESPLORA_URL, EsploraProvider, IndexedDBContractRepository, IndexedDBWalletRepository, MnemonicIdentity,
  RestArkProvider, RestExecutorProvider, RestIndexerProvider, Wallet, getNetwork, type NetworkName,
} from "@arkade-os/sdk";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { signCard, type Destination } from "../world/card.ts";
import { kindId } from "../world/forge.ts";
import type { PinStore, ResolvedHandle } from "../world/handles.ts";
import { assetsOf, coinsAt, type Coin } from "../world/ledger.ts";
import type { PinnedSolver, SolverCard } from "../world/lightning.ts";
import type { Signer } from "../world/tx.ts";
import type { World } from "../world/world.ts";
import { plain } from "./plain.ts";

export interface Player {
  readonly wallet: Wallet;
  readonly key: Uint8Array;
  readonly program: Uint8Array;
  readonly sign: Signer;
  readonly phrase: string;
  /** Whether an executor renews what lands at the wallet's address while no page is open; it never rejects. */
  readonly renewal: Promise<Renewal>;
}

export type Renewal = { readonly state: "on"; readonly host: string } | { readonly state: "off" } | { readonly state: "unavailable"; readonly reason: string };
export type PinnedExecutor = { readonly url: string } | { readonly fault: string };

/** The most a renewal by the executor may take from a coin; enough only under an operator that charges no intent fees. */
export const MAX_FEE = 0;

const PHRASE = "heroes.phrase";
const MUTINYNET_EXPLORER = "https://explorer.mutinynet.arkade.sh";

export const arkadeExplorer = (url: string | undefined): string | undefined =>
  url?.trim().replace(/\/$/, "") === MUTINYNET_EXPLORER ? MUTINYNET_EXPLORER : undefined;

export const newPhrase = () => generateMnemonic(wordlist);
export const isPhrase = (p: string) => validateMnemonic(normalPhrase(p), wordlist);
export const normalPhrase = (p: string) => p.trim().toLowerCase().split(/\s+/).join(" ");
export const storedPhrase = () => localStorage.getItem(PHRASE);
// ponytail: the phrase sits in localStorage in the clear; encrypt it at rest behind a passphrase before any network with real value.
/** Stores the phrase unless this browser already holds one, and returns the phrase it holds. */
export function storePhrase(p: string): string {
  const held = storedPhrase();
  if (held) return held;
  localStorage.setItem(PHRASE, normalPhrase(p));
  return normalPhrase(p);
}

export async function openPlayer(
  phrase: string,
  o: { operator: string; explorer: string; mainnet: boolean; renewWindow: number; executor?: PinnedExecutor | undefined },
): Promise<Player> {
  const url = o.executor && "url" in o.executor ? o.executor.url : undefined;
  const wallet = await Wallet.create({
    identity: MnemonicIdentity.fromMnemonic(normalPhrase(phrase), { isMainnet: o.mainnet }),
    operatorProvider: new RestArkProvider(o.operator),
    indexerProvider: new RestIndexerProvider(o.operator),
    onchainProvider: new EsploraProvider(arkadeExplorer(o.explorer) ? ESPLORA_URL.mutinynet : o.explorer),
    storage: { walletRepository: new IndexedDBWalletRepository(), contractRepository: new IndexedDBContractRepository() },
    // The SDK's three-day default exceeds a coin's whole lifetime on some operators, which would renew every coin on arrival.
    settlement: { vtxoThreshold: o.renewWindow, boardingUtxoSweep: false },
    // Hero sheets and payouts name the wallet's own address, which must never move; a static wallet never rotates its key.
    walletMode: "static",
    // Two steps: the checkpoint signatures go in a second call, after the check on the transaction the operator answers with.
    oneShotSubmit: false,
    ...(url ? { executorProvider: new RestExecutorProvider(url) } : {}),
  });
  const unregistered: Renewal = o.executor && "fault" in o.executor ? { state: "unavailable", reason: o.executor.fault } : { state: "off" };
  return {
    wallet,
    key: await wallet.identity.xOnlyPublicKey(),
    program: ArkAddress.decode(await wallet.getOwnAddress()).pkScript.slice(2),
    sign: (m) => wallet.identity.signMessage(m, "schnorr"),
    phrase: normalPhrase(phrase),
    renewal: url ? renewWhileAway(wallet, url, o.renewWindow) : Promise.resolve(unregistered),
  };
}

// Mirrors the SDK's unexported renewalWindowFault, which refuses a window at or above a lifetime the operator reports in seconds.
export const awayWindow = (renewWindow: number, lifetime: bigint | undefined): number =>
  lifetime !== undefined && lifetime >= 512n && BigInt(renewWindow) >= lifetime ? Number(lifetime) - 1 : renewWindow;

export async function renewWhileAway(wallet: Pick<Wallet, "getExecutorManager" | "getOperatorInfo">, url: string, renewWindow: number): Promise<Renewal> {
  const host = new URL(url).host;
  try {
    const manager = await wallet.getExecutorManager();
    if (!manager) throw new Error("the wallet was opened without an executor");
    const { vtxoTreeExpiry } = await wallet.getOperatorInfo();
    await manager.registerRenewal({ renewalWindow: awayWindow(renewWindow, vtxoTreeExpiry), maxFee: MAX_FEE });
    return { state: "on", host };
  } catch (e) {
    return { state: "unavailable", reason: plain(`The executor at ${host} did not take this wallet`, e) };
  }
}

export function renewalLine(r: Renewal | undefined): string {
  const off = "Your sats are renewed only while this page is open.";
  if (!r) return "Renewal while you are away: …";
  if (r.state === "on") return `Renewal while you are away: on, by ${r.host}. It can delay a renewal, not spend, and your exit stays yours.`;
  return r.state === "off" ? `Renewal while you are away: off. ${off}` : `Renewal while you are away: unavailable. ${r.reason}. ${off}`;
}

export const destinationOf = async (worldId: Uint8Array, p: Player): Promise<Destination> =>
  ({ key: p.key, program: p.program, card: await signCard(worldId, p.program, p.sign) });

/** The world operator's Arkade address for a taproot program; a send to a handle goes here, never to an address a directory returned. */
export const addressOf = (world: Pick<World, "manifest">, program: Uint8Array): string =>
  new ArkAddress(hex.decode(world.manifest.signer).slice(1), program, getNetwork(world.manifest.network as NetworkName).hrp).encode();

export const pinnedSolver = (env: Readonly<Record<string, string | undefined>>): PinnedSolver | undefined =>
  env.VITE_SOLVER && env.VITE_SOLVER_CARD ? { url: env.VITE_SOLVER, card: JSON.parse(env.VITE_SOLVER_CARD) as SolverCard } : undefined;

export const lightningEnabled = (network: string, solver: PinnedSolver | undefined): boolean => solver !== undefined || network !== "regtest";

/** Renewal while the page is closed needs the build to pin an executor's base URL; a value that is not one makes it unavailable. */
export function pinnedExecutor(env: Readonly<Record<string, string | undefined>>): PinnedExecutor | undefined {
  const raw = env.VITE_EXECUTOR;
  if (!raw) return undefined;
  const url = URL.canParse(raw.trim()) ? new URL(raw.trim()) : undefined;
  return url && /^https?:$/.test(url.protocol) ? { url: raw.trim() }
    : { fault: `This page was built with VITE_EXECUTOR set to ${JSON.stringify(raw)}, which is not an http or https URL` };
}

export function pinnedWorld(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const raw = env.VITE_WORLD;
  if (!raw) return undefined;
  const pin = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error(`This page was built with VITE_WORLD set to ${JSON.stringify(raw)}, which is not a SHA-256 in hex.`);
  return pin;
}

export async function worldRefusal(bytes: BufferSource, pin: string | undefined): Promise<string | undefined> {
  if (pin === undefined) return undefined;
  const served = hex.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  return served === pin ? undefined : `This page was built for the /world.json with SHA-256 ${pin}, but was served one with SHA-256 ${served}.`;
}

const pinAt = (handle: string) => `heroes.pin.${handle}`;
/** Lookups read pins and never write them: a handle's first key is pinned only once the player confirms a send or a give to it. */
export const pins: PinStore = { get: (handle) => localStorage.getItem(pinAt(handle)), set: () => {} };
export const pinKey = (r: Pick<ResolvedHandle, "handle" | "destination">) => localStorage.setItem(pinAt(r.handle), hex.encode(r.destination.key));

export const isHandle = (text: string) => /^[^\s@]+@[^\s@]+$/.test(text.trim());
export const keyTail = (key: Uint8Array) => `…${hex.encode(key).slice(-8)}`;

/** A changed key stops the page; a first one asks the player to check its tail with the handle's owner. */
export function pinCheck(r: Pick<ResolvedHandle, "handle" | "pin" | "destination">): { readonly blocked: string } | { readonly line: string } {
  const tail = keyTail(r.destination.key);
  if (r.pin === "changed") return { blocked: `The key behind ${r.handle} changed. Nothing was sent; ask them whether they changed it.` };
  return { line: r.pin === "new" ? `First time to ${r.handle}: its key ends ${tail}. Check it with them.` : `${r.handle} names the same key as before, ending ${tail}.` };
}

/** A failed lookup in the page's words; the directory's own text goes to the console only. */
export function lookupError(handle: string, e: unknown): string {
  const m = e instanceof Error ? e.message : "";
  if (m.includes("has no hero code for this world")) return `${handle} has no hero code for this world.`;
  if (m.includes("payout card")) return `The hero code behind ${handle} is not signed by the key it names.`;
  return plain(`Could not find ${handle}. Check the spelling`, e);
}

export function assetTotals(coins: readonly Pick<Coin, "assets">[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const c of coins) for (const [id, n] of Object.entries(assetsOf(c))) out.set(id, (out.get(id) ?? 0n) + n);
  return out;
}

/** Receives can land at any of the wallet's scripts, not only at its program, so the totals read them all. */
export const walletAssets = async (world: Pick<World, "manifest">, wallet: Pick<Wallet, "getWalletScripts">): Promise<Map<string, bigint>> =>
  assetTotals(await coinsAt(world.manifest.operator, await wallet.getWalletScripts(), true));

export const assetLabel = (world: Pick<World, "manifest">, assetId: string) => {
  const { gear } = world.manifest;
  const item = gear?.kinds.find((_, i) => kindId(gear, i + 1) === assetId);
  return assetId === world.manifest.wilds.trophy ? "TROPHY" : item ? item.name : `Asset ${assetId.slice(0, 8)}…`;
};
