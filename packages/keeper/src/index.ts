import { base64, hex } from "@scure/base";
import { Transaction } from "@arkade-os/sdk";

export interface Pending {
  readonly txid: string;
  readonly vout: number;
  readonly arkTxid: string;
  readonly script?: string;
}

export type Query = { readonly assetId: string } | { readonly scripts: readonly string[] };

export interface Finalizer {
  finalizeTx(arkTxid: string, checkpoints: string[]): Promise<void>;
}

export type Finished = { readonly arkTxid: string; readonly ok: true } | { readonly arkTxid: string; readonly ok: false; readonly reason: string };

const PAGE = 500;
const MAX_PAGES = 1000; // ponytail: at most 500 000 pending coins per query; a longer listing rejects on every call.

async function getJson(url: string, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/** Coins spent by transactions the operator accepted and has not completed, each with that transaction's id. Each request fails after `timeoutMs`, 10 000 by default. */
export async function pending(indexerUrl: string, query: Query, opts: { readonly timeoutMs?: number; readonly includeScript?: boolean } = {}): Promise<Pending[]> {
  if ("scripts" in query && query.scripts.length === 0) return [];
  const q = "assetId" in query ? `assetIds=${encodeURIComponent(query.assetId)}` : query.scripts.map((s) => `scripts=${encodeURIComponent(s)}`).join("&");
  const out: Pending[] = [];
  for (let i = 1, pages = 1; ; pages++) {
    const r = await getJson(`${indexerUrl}/v1/indexer/vtxos?${q}&pendingOnly=true&page.size=${PAGE}&page.index=${i}`, opts.timeoutMs);
    for (const v of (r.vtxos ?? []) as { outpoint?: { txid?: unknown; vout?: unknown }; arkTxid?: unknown; script?: unknown }[]) {
      const txid = v.outpoint?.txid, vout = v.outpoint?.vout;
      if (typeof v.arkTxid !== "string" || v.arkTxid === "") continue;
      if (typeof txid !== "string" || !/^[0-9a-f]{64}$/i.test(txid) || typeof vout !== "number" || !Number.isInteger(vout) || vout < 0) continue;
      const script = opts.includeScript && typeof v.script === "string" && /^(?:[0-9a-f]{2})+$/i.test(v.script) ? v.script.toLowerCase() : undefined;
      out.push({ txid, vout, arkTxid: v.arkTxid, ...(script && { script }) });
    }
    const page = (r.page ?? {}) as { current?: unknown; next?: unknown; total?: unknown };
    if (!(Number(page.current) < Number(page.total))) return out;
    if (pages === MAX_PAGES) throw new Error(`pending: did not end after ${MAX_PAGES} pages`);
    const next = page.next === undefined ? i + 1 : Number(page.next);
    if (!(next > i)) throw new Error(`pending: the indexer's page cursor does not advance from ${i}`);
    i = next;
  }
}

async function served(indexerUrl: string, txid: string, timeoutMs?: number): Promise<{ psbt: string; tx: Transaction }> {
  const [psbt] = ((await getJson(`${indexerUrl}/v1/indexer/virtualTx/${txid}`, timeoutMs)).txs ?? []) as unknown[];
  if (typeof psbt !== "string") throw new Error(`virtualTx ${txid}: not served`);
  return { psbt, tx: Transaction.fromPSBT(base64.decode(psbt)) };
}

/** Completes an accepted transaction with the checkpoints the indexer serves; its inputs are the checkpoints. Each request, finalizeTx included, fails after `timeoutMs`, 10 000 by default. */
export async function finish(operator: Finalizer, indexerUrl: string, arkTxid: string, opts: { readonly timeoutMs?: number } = {}): Promise<Finished> {
  try {
    const ark = await served(indexerUrl, arkTxid, opts.timeoutMs);
    if (ark.tx.id !== arkTxid) return { arkTxid, ok: false, reason: `the indexer served ${ark.tx.id} for ${arkTxid}` };
    const checkpoints: string[] = [];
    for (let i = 0; i < ark.tx.inputsLength; i++) {
      const id = hex.encode(ark.tx.getInput(i).txid ?? new Uint8Array(0));
      const cp = await served(indexerUrl, id, opts.timeoutMs);
      if (cp.tx.id !== id) return { arkTxid, ok: false, reason: `the indexer served ${cp.tx.id} for checkpoint ${id}` };
      checkpoints.push(cp.psbt);
    }
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
    // ponytail: past the deadline finalizeTx is abandoned, not cancelled; pass the signal once Finalizer takes one.
    await Promise.race([operator.finalizeTx(arkTxid, checkpoints), new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))]);
    return { arkTxid, ok: true };
  } catch (e) {
    return { arkTxid, ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Yields a pending transaction once it has been pending for `graceMs`, and a refused one again after `retryMs`. */
export class Grace {
  private readonly seen = new Map<string, number>();
  private readonly refusedAt = new Map<string, number>();

  constructor(private readonly graceMs = 3_000, private readonly retryMs = 30_000, private readonly now = () => Date.now()) {}

  due(arkTxids: Iterable<string>): string[] {
    const t = this.now();
    const live = new Set(arkTxids);
    for (const m of [this.seen, this.refusedAt]) for (const id of m.keys()) if (!live.has(id)) m.delete(id);
    const out: string[] = [];
    for (const id of live) {
      if (!this.seen.has(id)) this.seen.set(id, t);
      const refused = this.refusedAt.get(id);
      if (t - this.seen.get(id)! >= this.graceMs && (refused === undefined || t - refused >= this.retryMs)) out.push(id);
    }
    return out;
  }

  refused(arkTxid: string): void {
    this.refusedAt.set(arkTxid, this.now());
  }
}

/** Runs `fn` now and again `ms` after each run settles; the returned stop waits for the run in flight. */
export function every(ms: number, fn: () => Promise<void>, log: (e: unknown) => void = (e) => console.error(e)): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  const run = () => {
    // The second catch swallows a log that throws, so the loop goes on.
    running = Promise.resolve().then(fn).catch(log).catch(() => {}).then(() => {
      running = undefined;
      if (!stopped) timer = setTimeout(run, ms);
    });
  };
  run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
