import { test } from "node:test";
import assert from "node:assert/strict";
import { base64 } from "@scure/base";
import { Transaction } from "@arkade-os/sdk";
import { submit } from "./tx.ts";
import type { World } from "./world.ts";

const psbt = (fill: number) => {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(fill), index: 0 });
  tx.addOutput({ script: Uint8Array.of(0x51), amount: 1n });
  return { id: tx.id, b64: base64.encode(tx.toPSBT()) };
};

test("submit finalizes only when the operator accepted the transaction it sent", async () => {
  const sent = psbt(1), other = psbt(2);
  const finalized: string[] = [];
  const answering = (tx: { id: string; b64: string }) => ({ operator: {
    submitTx: async () => ({ arkTxid: tx.id, finalArkTx: tx.b64, signedCheckpointTxs: [] }),
    finalizeTx: async (id: string) => { finalized.push(id); },
  } }) as unknown as World;
  await assert.rejects(submit(answering(other), { arkTx: sent.b64, checkpoints: [] }), new RegExp(`${other.id}.*${sent.id}`));
  assert.deepEqual(finalized, []);
  assert.equal((await submit(answering(sent), { arkTx: sent.b64, checkpoints: [] })).arkTxid, sent.id);
  assert.deepEqual(finalized, [sent.id]);
});
