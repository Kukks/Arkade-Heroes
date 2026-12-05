import { test } from "node:test";
import assert from "node:assert/strict";
import type { Wallet } from "@arkade-os/sdk";
import { CATALOG, STOCK, createWorld, fundStock, issueGear, stockSats, type StockPlan } from "./genesis.ts";
import type { Deps, World } from "./world.ts";

test("a stock coin's default sats pay a carrier for every win its TROPHY can pay, each paying at least 3, and keep one", () => {
  assert.deepEqual([0n, 2n, 3n, 24n, 100n].map(stockSats), [330n, 330n, 660n, 2_970n, 11_220n]);
  assert.equal(STOCK.sats, stockSats(STOCK.trophy));
});

test("a stock plan below that is refused before the operator or the wallet is reached; one without sats takes it", async () => {
  const reached = new Proxy({}, { get: () => { throw new Error("reached the operator or the wallet"); } });
  const create = (stock: Partial<StockPlan>) => createWorld(reached as Deps, {
    operator: "http://operator", wallet: reached as Wallet, publisher: { key: new Uint8Array(32), sign: async () => new Uint8Array(64) },
    lanes: [], renewWindow: 43_200, stock,
  });
  await assert.rejects(fundStock(reached as World, reached as Wallet, { coins: 1, sats: 11_219n, trophy: 100n }),
    { name: "RangeError", message: /a coin with 100 TROPHY needs at least 11220 sats/ });
  await assert.rejects(create({ trophy: 200n, sats: 3_000n }), { name: "RangeError", message: /a coin with 200 TROPHY needs at least 22110 sats/ });
  await assert.rejects(create({ trophy: 200n }), /reached the operator or the wallet/);
});

test("a gear catalog of other than four kinds is refused before the operator or the wallet is reached", async () => {
  const reached = new Proxy({}, { get: () => { throw new Error("reached the operator or the wallet"); } });
  for (const kinds of [CATALOG.slice(1), [...CATALOG, CATALOG[0]!]]) {
    await assert.rejects(issueGear(reached as Deps, reached as Wallet, new Uint8Array(32), "ab".repeat(32) + "0000", kinds),
      { name: "RangeError", message: `gear: the Forge sells 4 kinds, not ${kinds.length}` });
  }
});
