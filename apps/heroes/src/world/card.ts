import { bech32m } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { cardDigest } from "./kernel.ts";
import type { Signer } from "./tx.ts";
import type { World } from "./world.ts";

/** Where a hero goes: the owner key, the taproot program its payouts go to, and the key's card for that program. */
export interface Destination {
  readonly key: Uint8Array;
  readonly program: Uint8Array;
  readonly card: Uint8Array;
}

const PREFIX = "hero";

export const signCard = (worldId: Uint8Array, program: Uint8Array, sign: Signer): Promise<Uint8Array> => sign(cardDigest(worldId, program));

export function verifyCard(worldId: Uint8Array, d: Destination): boolean {
  try {
    return schnorr.verify(d.card, cardDigest(worldId, d.program), d.key);
  } catch {
    return false;
  }
}

export function encodeDestination(d: Destination): string {
  if (d.key.length !== 32 || d.program.length !== 32 || d.card.length !== 64) throw new Error("a destination is a 32-byte key, a 32-byte program and a 64-byte card");
  return bech32m.encode(PREFIX, bech32m.toWords(concatBytes(d.key, d.program, d.card)), false);
}

export function decodeDestination(world: Pick<World, "worldId">, text: string): Destination {
  const { prefix, bytes } = bech32m.decodeToBytes(text.trim(), false);
  if (prefix !== PREFIX) throw new Error(`not a hero destination: prefix ${prefix}`);
  if (bytes.length !== 128) throw new Error(`a destination is 128 bytes, got ${bytes.length}`);
  const d = { key: bytes.slice(0, 32), program: bytes.slice(32, 64), card: bytes.slice(64) };
  if (!verifyCard(world.worldId, d)) throw new Error("the payout card is not the destination key's signature over its program");
  return d;
}
