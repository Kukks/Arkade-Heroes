import {
  ArkAddress, EsploraProvider, IndexedDBContractRepository, IndexedDBWalletRepository, MnemonicIdentity,
  RestArkProvider, RestIndexerProvider, Wallet,
} from "@arkade-os/sdk";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { signCard, type Destination } from "../world/card.ts";
import type { Signer } from "../world/tx.ts";

export interface Player {
  readonly wallet: Wallet;
  readonly key: Uint8Array;
  readonly program: Uint8Array;
  readonly sign: Signer;
  readonly phrase: string;
}

const PHRASE = "heroes.phrase";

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

export async function openPlayer(phrase: string, o: { operator: string; explorer: string; mainnet: boolean; renewWindow: number }): Promise<Player> {
  const wallet = await Wallet.create({
    identity: MnemonicIdentity.fromMnemonic(normalPhrase(phrase), { isMainnet: o.mainnet }),
    operatorProvider: new RestArkProvider(o.operator),
    indexerProvider: new RestIndexerProvider(o.operator),
    onchainProvider: new EsploraProvider(o.explorer),
    storage: { walletRepository: new IndexedDBWalletRepository(), contractRepository: new IndexedDBContractRepository() },
    // The SDK's three-day default exceeds a coin's whole lifetime on some operators, which would renew every coin on arrival.
    settlement: { vtxoThreshold: o.renewWindow, boardingUtxoSweep: false },
    // A hero's sheet and a hero code name this wallet's one address; a rotating address would strand payouts.
    walletMode: "static",
  });
  return {
    wallet,
    key: await wallet.identity.xOnlyPublicKey(),
    program: ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2),
    sign: (m) => wallet.identity.signMessage(m, "schnorr"),
    phrase: normalPhrase(phrase),
  };
}

export const destinationOf = async (worldId: Uint8Array, p: Player): Promise<Destination> =>
  ({ key: p.key, program: p.program, card: await signCard(worldId, p.program, p.sign) });
