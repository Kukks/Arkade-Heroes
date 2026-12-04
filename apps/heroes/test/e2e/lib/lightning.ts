import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  EsploraProvider, InMemoryContractRepository, InMemoryWalletRepository, RestArkProvider, RestIndexerProvider, SingleKey, Wallet,
} from "@arkade-os/sdk";
import type { FetchImpl } from "@arkade-os/lnurl-client";
import type { PinnedSolver } from "../../../src/world/lightning.ts";
import { evidenceDir, stack } from "./env.ts";

/** What the regtest Lightning bring-up writes: the solver to pin, the lnurl-server, and lncli on the paying node. */
export interface LnStack {
  readonly solver: PinnedSolver;
  readonly lnurl: { readonly baseUrl: string; readonly domain: string };
  readonly commands: Readonly<Record<"makeInvoice" | "payInvoice" | "lookupInvoice", readonly string[]>>;
}

const lnStackFile = process.env.HEROES_E2E_LN_STACK;
if (!lnStackFile) throw new Error("HEROES_E2E_LN_STACK: set it to the Lightning stack description (ln-stack.json)");
export const ln: LnStack = JSON.parse(readFileSync(lnStackFile, "utf8"));

const run = promisify(execFile);

async function lncli<T>(command: keyof LnStack["commands"], vars: Record<string, string>): Promise<T> {
  const [file, ...args] = ln.commands[command].map((a) => a.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m));
  const { stdout } = await run(file!, args, { timeout: 300_000, maxBuffer: 1 << 24 });
  return JSON.parse(stdout) as T;
}

export const makeInvoice = (sats: number, memo: string) =>
  lncli<{ r_hash: string; payment_request: string }>("makeInvoice", { sats: String(sats), memo });
export const payInvoice = (bolt11: string) =>
  lncli<{ status: string; value_sat: string; fee_sat: string; payment_hash: string; failure_reason: string }>("payInvoice", { bolt11 });
export const lookupInvoice = (hash: string) => lncli<{ state: string; amt_paid_sat: string }>("lookupInvoice", { hash });

const ownDomain = new RegExp(`^https?://${ln.lnurl.domain.replaceAll(".", "\\.")}/`);
/** A LUD-16 domain carries no port, so its https URLs and the server's own callbacks go to the regtest port. */
export const lnurlFetch: FetchImpl = (url, init) => fetch(url.replace(ownDomain, `${ln.lnurl.baseUrl}/`), init);

export async function emptyWallet() {
  return Wallet.create({
    identity: SingleKey.fromRandomBytes(),
    operatorProvider: new RestArkProvider(stack.arkdUrl),
    indexerProvider: new RestIndexerProvider(stack.arkdUrl),
    onchainProvider: new EsploraProvider(stack.esploraUrl),
    storage: { walletRepository: new InMemoryWalletRepository(), contractRepository: new InMemoryContractRepository() },
    settlement: false,
  });
}
