import assert from "node:assert/strict";
import { test } from "node:test";
import { Mode } from "@arkade/packet-state";
import type { Hero } from "../../src/world/ledger.ts";
import type { Signer } from "../../src/world/tx.ts";
import * as W from "../../src/world/wilds.ts";
import type { World } from "../../src/world/world.ts";
import { beacon, heroAfter, runKeepExecutor } from "./lib/keep-executor.ts";

async function settleHunt(world: World, hero: Hero, sign: Signer) {
  const t = BigInt(Math.floor(Date.now() / 1_000));
  const entry = await W.enterHunt(world, hero, { t, element: 0, depth: 0, length: 120n, notAfter: t + 300n, sign });
  const active = await heroAfter(world, entry);
  const hunter = await W.readHunter(world, active.coin);
  const signature = await beacon(W.huntRound(hunter.state.sessionStart as bigint));
  const result = W.resolveHunt(hunter, signature);
  const stock = [...await W.stockCoins(world)].toSorted((a, b) => a.expiresAt! - b.expiresAt!)
    .find((c) => W.usableStock(world, [c], hunter, result.won, result.reward));
  assert.ok(stock, "a stock coin holds the required carrier and loot");
  const settled = await heroAfter(world, W.hunt(world, stock, hunter, signature), 1);
  assert.equal(settled.state.mode, Mode.IDLE);
  assert.equal(settled.coin.vout, 1);
  assert.deepEqual(settled.roll, result.outcome);
  return settled;
}

test("after a hunt at output one, a hero renews to output zero and its outcome stays with the hunt",
  () => runKeepExecutor("afterHunt", 63_600, settleHunt));
