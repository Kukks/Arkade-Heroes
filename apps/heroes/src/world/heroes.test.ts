import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { base64, hex } from "@scure/base";
import { Extension, Transaction, asset } from "@arkade-os/sdk";
import { Sheet, State, encode } from "@arkade/packet-state";
import { p2tr } from "./address.ts";
import { heroBySerial, publicHeroBySerial } from "./heroes.ts";
import { BASE, eggSheet, eggState } from "./kernel.ts";
import type { World } from "./world.ts";

const heroId = asset.AssetId.create("02".repeat(32), 3).toString();
const heroScript = (serial: bigint) => p2tr(new Uint8Array(32).fill(Number(serial % 200n) + 20));
const world = { manifest: { operator: "http://operator" }, assets: { hero: heroId }, heroScript } as unknown as World;
const owner = new Uint8Array(32).fill(7);
const packet = (type: number, bytes: Uint8Array) => ({ type: () => type, serialize: () => bytes });

interface Listed {
  readonly tx: Transaction;
  readonly script: Uint8Array;
  readonly units: bigint | null;
  readonly isSpent?: boolean;
  readonly isSwept?: boolean;
}

/** Output 0 pays `units` HERO units (none for null) to `script`, and the records are hero `serial`'s. */
function coin(serial: bigint, script: Uint8Array, units: bigint | null, nonce = 0, isSpent = false): Listed {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(nonce), index: 0 });
  tx.addOutput({ script, amount: 330n });
  const assets = units === null ? [] : [asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(heroId), null, [], [asset.AssetOutput.create(0, units)], [])])];
  tx.addOutput(Extension.create([...assets, packet(Sheet.type, encode(Sheet, eggSheet(serial, owner, owner))), packet(State.type, encode(State, eggState(serial, 1n)))]).txOut());
  return { tx, script, units, isSpent };
}

// The indexer ignores the requested script and filters swept coins out of spendable views.
function serve(t: TestContext, coins: readonly Listed[]) {
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    const id = url.pathname.split("/virtualTx/")[1];
    const c = coins.find((x) => x.tx.id === id);
    if (id !== undefined) return c ? Response.json({ txs: [base64.encode(c.tx.toPSBT())] }) : new Response("not found", { status: 404 });
    const listed = url.searchParams.get("spendableOnly") === "true" ? coins.filter((x) => !x.isSwept) : coins;
    return Response.json({ vtxos: listed.map((x) => ({
      outpoint: { txid: x.tx.id, vout: 0 }, amount: "330", script: hex.encode(x.script), isSpent: x.isSpent,
      isSwept: x.isSwept,
      assets: x.units === null ? [] : [{ assetId: heroId, amount: String(x.units) }],
    })) });
  });
}

const S = BASE + 9n;

test("heroBySerial reads the live coin at the hero's script that holds its units, past a stray payment to that script", async (t) => {
  const real = coin(S, heroScript(S), S, 1);
  serve(t, [coin(S, heroScript(S), null, 2), real]);
  const hero = await heroBySerial(world, S);
  assert.equal(hero?.serial, S);
  assert.equal(hero?.coin.txid, real.tx.id);
});

test("heroBySerial refuses a coin at another script, a coin without the serial's units and a spent coin", async (t) => {
  const refused = {
    "another script": coin(S, heroScript(S + 1n), S, 3),
    "no units": coin(S, heroScript(S), null, 4),
    "another serial's units": coin(S, heroScript(S), S + 1n, 5),
    "spent": coin(S, heroScript(S), S, 6, true),
  };
  for (const [what, c] of Object.entries(refused)) {
    serve(t, [c]);
    assert.equal(await heroBySerial(world, S), undefined, what);
  }
});

test("two live coins for one hero are an error, never a pick", async (t) => {
  serve(t, [coin(S, heroScript(S), S, 7), coin(S, heroScript(S), S, 8)]);
  await assert.rejects(heroBySerial(world, S), /2 live coins/);
});

test("the public reader verifies a swept hero while the gameplay reader finds no spendable coin", async (t) => {
  const swept = { ...coin(S, heroScript(S), S, 9), isSwept: true };
  serve(t, [swept]);

  assert.equal(await heroBySerial(world, S), undefined);
  const hero = await publicHeroBySerial(world, S);
  assert.equal(hero?.serial, S);
  assert.equal(hero?.coin.txid, swept.tx.id);
  assert.equal(hero?.coin.isSwept, true);
  assert.equal(hero?.sheet.serial, S);
});
