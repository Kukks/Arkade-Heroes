import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToNumberBE, numberToBytesBE } from "@noble/curves/utils.js";
import { SigHash } from "@scure/btc-signer";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { arkade, type Transaction } from "@arkade-os/sdk";
import type { World } from "../src/world/world.ts";

const bindFn = (world: World) => world.vault.vtxoScript.functionByName("bind")!;

/** The private key of operator key `priv` tweaked for the vault's bind, the key `arkade.computeArkadeScriptPublicKey` names. */
export function bindKey(world: World, priv: Uint8Array): Uint8Array {
  const n = secp256k1.Point.CURVE().n;
  const d = bytesToNumberBE(priv);
  const even = secp256k1.getPublicKey(priv)[0] === 2 ? d : n - d;
  return numberToBytesBE((even + bytesToNumberBE(arkade.arkadeScriptHash(bindFn(world).arkadeScript!))) % n, 32);
}

/** Has `priv` sign input `i` of `tx`, which spends `prev` through the vault's bind leaf; every other input must carry its witnessUtxo. */
export function signBind(world: World, tx: Transaction, i: number, prev: { script: Uint8Array; amount: bigint }, priv: Uint8Array): void {
  const leaf = bindFn(world).tapLeafScript;
  const script = leaf[1].subarray(0, -1);
  tx.updateInput(i, { witnessUtxo: prev, tapLeafScript: [leaf] });
  const prevs = Array.from({ length: tx.inputsLength }, (_, k) => tx.getInput(k).witnessUtxo!);
  const msg = tx.preimageWitnessV1(i, prevs.map((p) => p.script), SigHash.DEFAULT, prevs.map((p) => p.amount), undefined, script, leaf[1].at(-1));
  tx.updateInput(i, { tapScriptSig: [[{ pubKey: schnorr.getPublicKey(priv), leafHash: tapLeafHash(script) }, schnorr.sign(msg, priv)]] });
}
