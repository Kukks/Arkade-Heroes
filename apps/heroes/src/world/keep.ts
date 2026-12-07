import { RestExecutorProvider } from "@arkade-os/sdk";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { ScriptNum } from "@scure/btc-signer";
import template from "../../contracts/templates/keep.json" with { type: "json" };
import { keepDigest } from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import type { Signer } from "./tx.ts";
import type { World } from "./world.ts";

export { keepDigest };
export const keepTemplateId = "bc48707e919a95bcb45b94c84950187eb83058aa1096e5888a75ddc18713266f";

const utf8 = new TextEncoder();
const scriptNum = ScriptNum();

export function keepVariables(world: Pick<World, "hero">, serial: bigint, notAfter: bigint): Record<string, string> {
  const { args } = world.hero(serial);
  const variables: Record<string, string> = { not_after: hex.encode(scriptNum.encode(notAfter)) };
  for (const [field, variable] of Object.entries(template.inputs[0]!.contract.arguments)) {
    const value = args[field];
    if (value === undefined) throw new Error(`Hero constructor field ${field} is missing`);
    variables[variable.slice(1, -1)] = hex.encode(value instanceof Uint8Array ? value : scriptNum.encode(BigInt(value)));
  }
  return variables;
}

export async function sealKeepConsent(recipient: string, templateId: string, sig: Uint8Array): Promise<Uint8Array> {
  const secret = secp256k1.utils.randomSecretKey();
  const ephemeral = secp256k1.getPublicKey(secret, true);
  const sharedX = secp256k1.getSharedSecret(secret, hex.decode(recipient), true).subarray(1);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const keyBytes = hkdf(sha256, sharedX, ephemeral, utf8.encode("covclaimd/preimage/v1"), 32);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(keyBytes), "AES-GCM", false, ["encrypt"]);
  const aad = concatBytes(ephemeral, utf8.encode(templateId));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: Uint8Array.from(aad) }, key, Uint8Array.from(sig));
  return concatBytes(ephemeral, nonce, new Uint8Array(ciphertext));
}

export async function registerKeep(
  world: Pick<World, "hero" | "worldId">, hero: Pick<Hero, "serial" | "state">,
  sign: Signer, url: string, templateId: string, notAfter: bigint,
) {
  const executor = new RestExecutorProvider(url);
  const { sealingPubkey } = await executor.getInfo();
  if (!sealingPubkey) throw new Error("This executor has no sealing key");
  const epoch = hero.state.epoch;
  if (typeof epoch !== "bigint") throw new Error("Hero state has no epoch");
  const variables = keepVariables(world, hero.serial, notAfter);
  const sig = await sign(keepDigest({ worldId: world.worldId, serial: hero.serial, epoch, notAfter }));
  variables.sig = hex.encode(await sealKeepConsent(sealingPubkey, templateId, sig));
  return executor.registerDelegation(templateId, variables, { expiresAt: Number(notAfter), signal: AbortSignal.timeout(30_000) });
}
