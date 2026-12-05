import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { hex } from "@scure/base";
import type { WalletConfig } from "@arkade-os/sdk";
import { fundedWallet as fund, keyWallet as open, readStack, type FundedWallet } from "../../../tools/regtest.ts";

export type { FundedWallet };

const stackFile = process.env.HEROES_E2E_STACK;
if (!stackFile) throw new Error("HEROES_E2E_STACK is not set: point it at the stack.json of a running regtest operator");

export const stack = readStack(stackFile);
/** An executor's base URL on the same operator; the tests that need one are skipped without it. */
export const executorUrl = process.env.HEROES_E2E_EXECUTOR || undefined;
export const contractsDir = process.env.HEROES_CONTRACTS_DIR ?? fileURLToPath(new URL("../../../contracts/kernel/", import.meta.url));
export const evidenceDir = process.env.HEROES_E2E_EVIDENCE ?? join(tmpdir(), "heroes-e2e");
export const runId = new Date().toISOString().replace(/[:.]/g, "-");
export const evidenceFile = (suffix: string) => join(evidenceDir, `kernel-e2e-${runId}${suffix}`);
mkdirSync(evidenceDir, { recursive: true });

const httpLog = evidenceFile("-http.jsonl");
writeFileSync(httpLog, "");
let seq = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const rec: Record<string, unknown> = { n: ++seq, t: new Date().toISOString(), method: init?.method ?? "GET", url };
  if (typeof init?.body === "string") rec.requestBody = init.body;
  try {
    const res = await realFetch(input, init);
    rec.status = res.status;
    const stream = (res.headers.get("content-type") ?? "").includes("event-stream") || /\/(events|subscription)\b|\/v1\/txs\b/.test(url);
    rec.responseText = stream ? "<stream>" : await res.clone().text();
    appendFileSync(httpLog, JSON.stringify(rec) + "\n");
    return res;
  } catch (e) {
    rec.fetchError = String(e);
    appendFileSync(httpLog, JSON.stringify(rec) + "\n");
    throw e;
  }
};

const enc = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v);
export const evidence: Record<string, unknown> = { runId, stack: stackFile, contractsDir, httpLog, startedAt: new Date().toISOString() };
export const saveEvidence = () => writeFileSync(evidenceFile(".json"), JSON.stringify(evidence, enc, 2));

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(500);
  }
}

export const fundedWallet = (sats: number): Promise<FundedWallet> => fund(stack, sats);
export const keyWallet = (privateKey?: Uint8Array, more?: Partial<WalletConfig>): Promise<FundedWallet> => open(stack, privateKey, more);
