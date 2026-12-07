import { test } from "node:test";
import assert from "node:assert/strict";
import { Mode } from "@arkade/packet-state";
import { abandonEgg, retire, stashFunding, unstash } from "../../world/actions.ts";
import { p2tr } from "../../world/address.ts";
import { CARRIER, ENERGY_CAP, ENERGY_RATE, PURSE_CAP, abandonEggDigest, eggSheet, eggState, retireDigest, serialOf, trained } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { assetIds, type World } from "../../world/world.ts";
import { bagOf, retireBlock, stashRefusal, trainPreview, trainRefusal, unstashRefusal } from "./hero.ts";

const KEY = new Uint8Array(32).fill(3);
const [HERO, ...kinds] = [...Object.values(assetIds("42".repeat(32))), ...Object.values(assetIds("43".repeat(32)))] as [string, ...string[]];
const world = {
  manifest: { operator: "http://operator" }, assets: { hero: HERO }, hero: () => ({}), heroScript: () => p2tr(new Uint8Array(32).fill(4)),
  fund: () => ({ address: "fund", pkScript: p2tr(new Uint8Array(32).fill(9)) }),
} as unknown as World;
const serial = serialOf(0n, 1n);
const idle = { ...eggState(serial, 0n), mode: Mode.IDLE };

function hero(value: bigint, bag: readonly (readonly [string, bigint])[] = [], state: Hero["state"] = idle): Hero {
  const assets = [[HERO, serial] as const, ...bag].map(([assetId, n]) => ({ assetId, amount: String(n) }));
  return {
    serial, slot: 0, sheet: eggSheet(serial, KEY, KEY), state,
    coin: { txid: "aa".repeat(32), vout: 0, value: Number(value), script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets, commitmentTxids: [] },
  };
}

const throws = (fn: () => unknown) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

test("the training preview is the XP the kernel writes and the level the fight engine reads", () => {
  const t = 1_800_000_000n;
  for (const [xp, energy, nextXp, level, nextLevel] of [[0n, 3n, 30n, 0, 1], [0n, 10n, 100n, 0, 2], [240_000n, 10n, 240_100n, 97, 98], [240_100n, 100n, 241_100n, 98, 98]] as const) {
    const state = { ...idle, xp };
    assert.deepEqual(trainPreview(state, energy), { xp, level, nextXp, nextLevel });
    assert.equal(trained(state, t, energy).xp, nextXp);
  }
});

test("training is refused before signing exactly when the kernel refuses it", () => {
  const t = 1_800_000_000n;
  for (const has of [0n, 1n, 7n, ENERGY_CAP]) {
    const state = { ...idle, energyAt: has === ENERGY_CAP ? 0n : t - has * ENERGY_RATE };
    for (const energy of [0n, 1n, has, has + 1n, ENERGY_CAP, ENERGY_CAP + 1n]) {
      assert.equal(trainRefusal(state, energy, t) !== null, throws(() => trained(state, t, energy)), `${energy} of ${has} energy`);
    }
  }
  assert.equal(trainRefusal({ ...idle, energyAt: t - 7n * ENERGY_RATE }, 8n, t), "It has 7 energy; 1 more comes back every 6 minutes.");
});

test("the bag refuses a seventh kind before the wallet pays, takes a top-up at six, and refuses what stashFunding refuses", () => {
  const seventh = kinds[6]!;
  for (const size of [0, 5, 6]) {
    const bag = kinds.slice(0, size).map((id) => [id, 1n] as const);
    for (const value of [CARRIER, PURSE_CAP, PURSE_CAP + 1n]) {
      const h = hero(value, bag);
      for (const id of [seventh, kinds[0]!, HERO]) {
        for (const amount of [0n, 1n]) {
          assert.equal(stashRefusal(world, h, id, amount) !== null, throws(() => stashFunding(world, h, id, amount)), `${amount} of ${id} into ${size} kinds at ${value}`);
        }
      }
    }
  }
  const six = hero(CARRIER, kinds.slice(0, 6).map((id) => [id, 1n] as const));
  assert.equal(stashRefusal(world, six, seventh, 1n), "A bag holds at most 6 kinds besides HERO, and this one is full. Unstash a kind first.");
  assert.equal(stashRefusal(world, six, kinds[5]!, 1n), null);
  assert.deepEqual(bagOf(world, six).map(([id]) => id), kinds.slice(0, 6));
});

test("an unstash is refused before signing exactly when the builder refuses it", () => {
  const gem = kinds[0]!;
  for (const value of [CARRIER, 2n * CARRIER - 1n, 2n * CARRIER, 5_330n]) {
    for (const kept of [0n, 10n]) {
      const h = hero(value, kept ? [[gem, kept]] : []);
      for (const id of [gem, HERO]) {
        for (const amount of [0n, 1n, kept, kept + 1n]) {
          const pay = { assetId: id, amount, toProgram: KEY, notAfter: 9n, sig: new Uint8Array(64) };
          assert.equal(unstashRefusal(world, h, id, amount) !== null, throws(() => unstash(world, h, pay)), `${amount} of ${kept} at ${value}`);
        }
      }
    }
  }
  assert.equal(unstashRefusal(world, hero(2n * CARRIER - 1n, [[gem, 10n]]), gem, 10n), "An unstash pays a 330 sat carrier from the purse, which holds 329 sat. Deposit first.");
});

test("retire is disabled with its reason while the hero is in a session or its bag holds anything, exactly when the builder refuses", () => {
  const busy = { ...idle, mode: Mode.SESSION };
  const cases = [
    [hero(CARRIER), null],
    [hero(CARRIER, [], busy), "It is in a session, and can retire once the session ends."],
    [hero(CARRIER, [[kinds[0]!, 5n]], busy), "It is in a session, and can retire once the session ends."],
    [hero(CARRIER, [[kinds[0]!, 5n]]), "Its bag holds 1 kind of asset. Unstash it first."],
    [hero(CARRIER, [[kinds[0]!, 5n], [kinds[1]!, 1n]]), "Its bag holds 2 kinds of asset. Unstash them first."],
  ] as const;
  for (const [h, reason] of cases) {
    assert.equal(retireBlock(world, h), reason);
    assert.equal(throws(() => retire(world, h, { payout: KEY, notAfter: 9n, sig: new Uint8Array(64) })), reason !== null, reason ?? "idle and empty");
  }
});


test("abandoning an egg recovers its held sats, burns its serial, and signs a distinct action", () => {
  const terms = { payout: KEY, notAfter: 9n, sig: new Uint8Array(64) };
  const state = eggState(serial, 123n);
  const egg = hero(CARRIER, [], state);
  assert.equal(retireBlock(world, egg, true), null);
  assert.equal(retireBlock(world, hero(CARRIER), true), "This egg has already hatched.");
  assert.throws(() => abandonEgg(world, hero(CARRIER), terms), /an egg/);
  assert.throws(() => abandonEgg(world, hero(CARRIER, [[kinds[0]!, 1n]], state), terms), /bag empty/);
  const exit = abandonEgg(world, egg, terms);
  assert.equal(exit.legs[0]?.fn, "retire");
  assert.deepEqual(exit.legs[0]?.args?.slice(1, 3), [new Uint8Array(32), 0n]);
  assert.deepEqual(exit.spec.outputs, [{ script: p2tr(KEY), amount: CARRIER }]);
  assert.deepEqual(exit.spec.assets, [{ assetId: HERO, inputs: [{ vin: 0, amount: serial }], outputs: [] }]);
  assert.equal(exit.spec.packets, undefined);
  const signed = { ...terms, worldId: KEY, serial, seq: 0n };
  assert.notDeepEqual(abandonEggDigest(signed), retireDigest({ ...signed, destination: new Uint8Array(32) }));
});
