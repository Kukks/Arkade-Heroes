import { test } from "node:test";
import assert from "node:assert/strict";
import { base64, hex } from "@scure/base";
import { Transaction } from "@arkade-os/sdk";
import { Grace } from "@arkade/keeper";
import { finishPending } from "./pending.ts";
import type { World } from "./world.ts";

const heroCtrl = "11".repeat(34);
const hero = "22".repeat(34);

function accepted(seed: string) {
  const checkpoint = new Transaction();
  checkpoint.addInput({ txid: hex.decode(seed.repeat(32)), index: 0 });
  checkpoint.addOutput({ script: Uint8Array.of(0x51), amount: 330n });
  const ark = new Transaction();
  ark.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
  ark.addOutput({ script: Uint8Array.of(0x51), amount: 330n });
  return { id: ark.id, txs: [ark, checkpoint] };
}

test("an asset whose discovery fails holds back neither the other asset's completions nor its own grace", async (t) => {
  const a = accepted("33");
  const b = accepted("44");
  const served = new Map([...a.txs, ...b.txs].map((tx) => [tx.id, base64.encode(tx.toPSBT())]));
  const found: Record<string, string[]> = { [heroCtrl]: [a.id], [hero]: [b.id] };
  let down: string | undefined;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    const asset = url.searchParams.get("assetIds");
    if (asset === down) return new Response("unavailable", { status: 503 });
    if (asset) return Response.json({ vtxos: found[asset]!.map((arkTxid) => ({ outpoint: { txid: "55".repeat(32), vout: 0 }, arkTxid })) });
    const psbt = served.get(url.pathname.split("/").at(-1)!);
    assert.ok(psbt, `unexpected request ${input}`);
    return Response.json({ txs: [psbt] });
  });
  const finalized: string[] = [];
  const world = {
    manifest: { operator: "http://operator.test" },
    assets: { heroCtrl, hero },
    operator: { async finalizeTx(arkTxid: string) { finalized.push(arkTxid); } },
  } as unknown as World;
  let now = 0;
  const grace = new Grace(1_000, 30_000, () => now);

  assert.deepEqual(await finishPending(world, grace), []);
  now = 1_000;
  down = hero;
  await assert.rejects(finishPending(world, grace), /503/);
  assert.deepEqual(finalized, [a.id]);

  down = undefined;
  found[heroCtrl] = [];
  assert.deepEqual(await finishPending(world, grace), [{ arkTxid: b.id, ok: true }]);
  assert.deepEqual(finalized, [a.id, b.id]);
});

test("a transaction spending a coin at a watched script is completed once its grace passes, and no watched script asks the indexer for none", async (t) => {
  const a = accepted("66");
  const watched = "5120" + "77".repeat(32);
  const served = new Map(a.txs.map((tx) => [tx.id, base64.encode(tx.toPSBT())]));
  const byScripts: string[][] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.searchParams.has("assetIds")) return Response.json({ vtxos: [] });
    if (url.searchParams.has("scripts")) {
      byScripts.push(url.searchParams.getAll("scripts"));
      return Response.json({ vtxos: [{ outpoint: { txid: "88".repeat(32), vout: 0 }, arkTxid: a.id }] });
    }
    const psbt = served.get(url.pathname.split("/").at(-1)!);
    assert.ok(psbt, `unexpected request ${input}`);
    return Response.json({ txs: [psbt] });
  });
  const finalized: string[] = [];
  const world = {
    manifest: { operator: "http://operator.test" },
    assets: { heroCtrl, hero },
    operator: { async finalizeTx(arkTxid: string) { finalized.push(arkTxid); } },
  } as unknown as World;
  let now = 0;
  const grace = new Grace(1_000, 30_000, () => now);

  assert.deepEqual(await finishPending(world, grace), []);
  assert.deepEqual(await finishPending(world, grace, [watched]), []);
  now = 1_000;
  assert.deepEqual(await finishPending(world, grace, [watched]), [{ arkTxid: a.id, ok: true }]);
  assert.deepEqual([byScripts, finalized], [[[watched], [watched]], [a.id]]);
});
