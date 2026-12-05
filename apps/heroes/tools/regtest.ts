import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  ArkNote, EsploraProvider, InMemoryContractRepository, InMemoryWalletRepository,
  RestArkProvider, RestIndexerProvider, SingleKey, Wallet, type WalletConfig,
} from "@arkade-os/sdk";
import type { Signer } from "../src/world/tx.ts";
import type { Deps } from "../src/world/world.ts";

export interface Stack {
  readonly arkdUrl: string;
  readonly esploraUrl: string;
  readonly containerPrefix: string;
  readonly signerPubkey: string;
}

export function readStack(path: string): Stack {
  const s: Stack = JSON.parse(readFileSync(path, "utf8"));
  return s;
}

export const keySigner = (priv: Uint8Array): Signer => async (m) => schnorr.sign(m, priv);

export const providers = (stack: Pick<Stack, "arkdUrl">): Deps => ({ operator: new RestArkProvider(stack.arkdUrl), indexer: new RestIndexerProvider(stack.arkdUrl) });

export type FundedWallet = Wallet & { readonly identity: SingleKey; readonly privateKey: Uint8Array };

/** A single-key wallet with storage of its own, under `privateKey` or a fresh key; `more` adds to its configuration. */
export async function keyWallet(stack: Pick<Stack, "arkdUrl" | "esploraUrl">, privateKey: Uint8Array = crypto.getRandomValues(new Uint8Array(32)), more: Partial<WalletConfig> = {}): Promise<FundedWallet> {
  const identity = SingleKey.fromHex(hex.encode(privateKey));
  const wallet = await Wallet.create({
    identity,
    operatorProvider: new RestArkProvider(stack.arkdUrl),
    indexerProvider: new RestIndexerProvider(stack.arkdUrl),
    onchainProvider: new EsploraProvider(stack.esploraUrl),
    storage: { walletRepository: new InMemoryWalletRepository(), contractRepository: new InMemoryContractRepository() },
    settlement: false,
    ...more,
  });
  return Object.assign(wallet, { identity, privateKey });
}

/** A fresh single-key wallet funded by redeeming a regtest operator note in a batch. */
export async function fundedWallet(stack: Stack, sats: number): Promise<FundedWallet> {
  const wallet = await keyWallet(stack);
  const note = execFileSync("docker", ["exec", `${stack.containerPrefix}arkd`, "arkd", "note", "--amount", String(sats)], { encoding: "utf8" }).trim();
  await wallet.settle({ inputs: [ArkNote.fromString(note) as never], outputs: [{ address: await wallet.getAddress(), amount: BigInt(sats) }] });
  return wallet;
}
