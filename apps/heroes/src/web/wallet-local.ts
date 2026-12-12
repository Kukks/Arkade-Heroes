import { hex } from "@scure/base";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

// Title screen helpers have no dependency on the online SDK.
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
