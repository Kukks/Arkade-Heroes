import { useState } from "react";
import { duelTerms, inBand } from "../../src/world/duel.ts";
import { CARRIER, orderDigest } from "../../src/world/kernel.ts";
import type { Hero } from "../../src/world/ledger.ts";
import { openOrderEntries, orderRules, postedOf } from "../../src/world/orders.ts";
import type { World } from "../../src/world/world.ts";
import { ANY, entryRefusal } from "../../src/web/duels.ts";
import { nowSeconds } from "../../src/web/game.ts";
import { ArenaView } from "../../src/web/pages/Arena.tsx";
import { useArena, type ArenaState } from "../../src/web/pages/ArenaBoard.tsx";
import { ACCEPT_WINDOW, choosing, type Row } from "../../src/web/pages/challenges.ts";

function challenge(world: World, orderer: Hero, stake: bigint, range: { low: number; high: number }): Row {
  const entry = openOrderEntries(world, "duel")[0]!;
  const { program, death, minLength } = orderRules(entry);
  const terms = { module: program, death, stake, energy: 0n, length: BigInt(minLength), terms: duelTerms(range.low, range.high) };
  const nonce = 1n, expiry = BigInt(nowSeconds()) + 3600n;
  const digest = orderDigest({ ...terms, nonce, expiry, epoch: 0n, worldId: world.worldId, serial: orderer.serial });
  const order = { terms, nonce, expiry, digest, orderSig: new Uint8Array(64) };
  return { entry, orderer, order, posted: postedOf(order, orderer), text: String(orderer.serial & 0xffffffffn) };
}

export function MockDuel({ route, rivals }: { route: string; rivals: readonly [Hero, Hero] }) {
  const arena = useArena("duel", route, entryRefusal);
  const { world, idle, linked } = arena;
  const [rows] = useState(() => [
    challenge(world, rivals[0], 0n, { low: 380, high: 536 }),
    challenge(world, rivals[1], CARRIER, ANY),
  ]);
  const takers = new Map(rows.map(row => [row.text, idle.map(hero => ({
    hero, refusal: inBand(row.order.terms.terms, hero, 0) ? undefined : "Outside the rating range.",
  }))]));
  // Only test data replaces the ledger read. An unsigned order can never start a duel.
  const openAccept: ArenaState["openAccept"] = async (row, acceptor, open) => {
    const acceptNotAfter = BigInt(nowSeconds()) + ACCEPT_WINDOW;
    const live = new URLSearchParams(location.search).has("emptyBagAtReview")
      ? { ...acceptor, coin: { ...acceptor.coin, assets: acceptor.coin.assets.slice(0, 1) } } : acceptor;
    open(choosing(world, { row, orderer: row.orderer, acceptor: live, listed: acceptor, acceptNotAfter }, 0));
  };
  return <ArenaView route={route} arena={{
    ...arena, openAccept, takers, link: rows.find(row => row.text === linked) ?? arena.link,
    theirs: rows.filter(row => row.text !== linked),
  }} />;
}
