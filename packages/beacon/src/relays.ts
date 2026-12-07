import { bytesToHex as hex } from "@noble/hashes/utils.js";
import { verifyBeacon, randomness } from "./verify.ts";
import { QUICKNET_SCHEME, verifyQuicknet } from "./quicknet.ts";
import { timeOfRound, type ChainInfo } from "./rounds.ts";

interface DrandChain extends ChainInfo {
  readonly chainHash: string;
  readonly publicKey: string;
}

export interface EvmnetChain extends DrandChain {
  readonly scheme?: "bls-bn254-unchained-on-g1";
}

export interface QuicknetChain extends DrandChain {
  readonly scheme: typeof QUICKNET_SCHEME;
}

export type BeaconChain = EvmnetChain | QuicknetChain;

export const EVMNET: EvmnetChain = {
  genesis: 1727521075,
  period: 3,
  chainHash: "04f1e9062b8a81f848fded9c12306733282b2727ecced50032187751166ec8c3",
  publicKey:
    "07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b",
};

export const QUICKNET: QuicknetChain = {
  genesis: 1692803367,
  period: 3,
  chainHash: "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971",
  publicKey:
    "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a",
  scheme: QUICKNET_SCHEME,
};

export const DRAND_RELAYS = [
  "https://api.drand.sh",
  "https://api2.drand.sh",
  "https://api3.drand.sh",
  "https://drand.cloudflare.com",
] as const;

export const EVMNET_RELAYS = DRAND_RELAYS;

export interface Beacon {
  readonly round: number;
  readonly signature: string;
  readonly randomness: string;
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export type FetchOptions = ({
  readonly chain: BeaconChain;
  readonly chainHash?: never;
  readonly publicKey?: never;
} | {
  readonly chain?: never;
  readonly chainHash?: string;
  readonly publicKey?: string;
}) & {
  readonly relays?: readonly string[];
  readonly fetch?: FetchLike;
  /** How long one relay has before it counts as failed and the next is tried; 5 000 by default. */
  readonly timeoutMs?: number;
};

function normalize(body: unknown): Beacon {
  const b = body as { round?: unknown; signature?: unknown };
  if (typeof b.signature !== "string") throw new Error("missing signature");
  const round = Number(b.round);
  if (!Number.isSafeInteger(round)) throw new Error("missing round");
  return { round, signature: b.signature, randomness: hex(randomness(b.signature)) };
}

async function fromRelays(which: number | "latest", opts: FetchOptions, maxAge?: { seconds: number; chain: ChainInfo }): Promise<Beacon> {
  const relays = opts.relays ?? DRAND_RELAYS;
  const chainHash = opts.chain?.chainHash ?? opts.chainHash ?? EVMNET.chainHash;
  const publicKey = opts.chain?.publicKey ?? opts.publicKey ?? EVMNET.publicKey;
  const verify = opts.chain?.scheme === QUICKNET_SCHEME ? verifyQuicknet : verifyBeacon;
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (!f) throw new Error("no fetch available; pass opts.fetch");
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const errors: string[] = [];
  for (const base of relays) {
    const signal = AbortSignal.timeout(timeoutMs);
    const attempt = (async () => {
      const res = await f(`${base}/${chainHash}/public/${which}`, { signal });
      if (!res.ok) throw new Error("http error");
      const beacon = normalize(await res.json());
      if (which !== "latest" && beacon.round !== which) throw new Error("round mismatch");
      if (!verify(publicKey, BigInt(beacon.round), beacon.signature)) throw new Error("verify failed");
      if (maxAge && Date.now() / 1000 - timeOfRound(beacon.round, maxAge.chain) > maxAge.seconds) {
        throw new Error(`round ${beacon.round} is more than ${maxAge.seconds} s old`);
      }
      return beacon;
    })();
    try {
      // The race also bounds a fetch that ignores the signal.
      return await Promise.race([attempt, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))]);
    } catch (e) {
      errors.push(`${base}: ${(e as Error).message}`);
    }
  }
  throw new Error(`no relay returned a valid round ${which}: ${errors.join("; ")}`);
}

/** Fetch a round, trying each relay and returning the first that verifies against the key. */
export const fetchRound = (round: number, opts: FetchOptions = {}): Promise<Beacon> => fromRelays(round, opts);

/**
 * The newest round a relay serves, checked like {@link fetchRound}. A round more than `maxAgeSeconds`
 * (30 by default) behind the local clock on the selected chain's schedule fails that relay.
 */
export const fetchLatest = (opts: FetchOptions & { readonly maxAgeSeconds?: number; readonly chainInfo?: ChainInfo } = {}): Promise<Beacon> =>
  fromRelays("latest", opts, { seconds: opts.maxAgeSeconds ?? 30, chain: opts.chain ?? opts.chainInfo ?? EVMNET });
