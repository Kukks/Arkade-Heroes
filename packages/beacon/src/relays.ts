import { bytesToHex as hex } from "@noble/hashes/utils.js";
import { verifyBeacon, randomness } from "./verify.ts";
import { timeOfRound, type ChainInfo } from "./rounds.ts";

export interface EvmnetChain extends ChainInfo {
  readonly chainHash: string;
  readonly publicKey: string;
}

export const EVMNET: EvmnetChain = {
  genesis: 1727521075,
  period: 3,
  chainHash: "04f1e9062b8a81f848fded9c12306733282b2727ecced50032187751166ec8c3",
  publicKey:
    "07e1d1d335df83fa98462005690372c643340060d205306a9aa8106b6bd0b3820557ec32c2ad488e4d4f6008f89a346f18492092ccc0d594610de2732c8b808f0095685ae3a85ba243747b1b2f426049010f6b73a0cf1d389351d5aaaa1047f6297d3a4f9749b33eb2d904c9d9ebf17224150ddd7abd7567a9bec6c74480ee0b",
};

export const EVMNET_RELAYS = [
  "https://api.drand.sh",
  "https://api2.drand.sh",
  "https://api3.drand.sh",
  "https://drand.cloudflare.com",
] as const;

export interface Beacon {
  readonly round: number;
  readonly signature: string;
  readonly randomness: string;
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export interface FetchOptions {
  readonly relays?: readonly string[];
  readonly chainHash?: string;
  readonly publicKey?: string;
  readonly fetch?: FetchLike;
  /** How long one relay has before it counts as failed and the next is tried; 5 000 by default. */
  readonly timeoutMs?: number;
}

function normalize(body: unknown): Beacon {
  const b = body as { round?: unknown; signature?: unknown };
  if (typeof b.signature !== "string") throw new Error("missing signature");
  const round = Number(b.round);
  if (!Number.isInteger(round)) throw new Error("missing round");
  return { round, signature: b.signature, randomness: hex(randomness(b.signature)) };
}

async function fromRelays(which: number | "latest", opts: FetchOptions, maxAge?: { seconds: number; chain: ChainInfo }): Promise<Beacon> {
  const relays = opts.relays ?? EVMNET_RELAYS;
  const chainHash = opts.chainHash ?? EVMNET.chainHash;
  const publicKey = opts.publicKey ?? EVMNET.publicKey;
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
      if (!verifyBeacon(publicKey, BigInt(beacon.round), beacon.signature)) throw new Error("verify failed");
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
 * The newest round a relay serves, checked like {@link fetchRound}. A round whose time on `chainInfo`'s schedule
 * (EVMNET by default) is more than `maxAgeSeconds` (30 by default) behind the local clock fails that relay.
 */
export const fetchLatest = (opts: FetchOptions & { readonly maxAgeSeconds?: number; readonly chainInfo?: ChainInfo } = {}): Promise<Beacon> =>
  fromRelays("latest", opts, { seconds: opts.maxAgeSeconds ?? 30, chain: opts.chainInfo ?? EVMNET });
