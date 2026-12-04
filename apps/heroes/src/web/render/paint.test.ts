import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { COMMON, gen0Genome } from "../../engine/genome.ts";
import { traits } from "../../engine/traits.ts";
import { paint } from "./paint.ts";

const gen0 = (i: number) => gen0Genome(sha256(Uint8Array.of(i)));
const raised = (tier: number) => gen0(0).map((b, i) => (i % 2 === 0 ? tier * COMMON + (b % 48) : b));
const hash = (g: Uint8Array) => bytesToHex(sha256(new Uint8Array(paint(traits(g)).buffer)));

const GOLDEN: [string, Uint8Array, string][] = [
  ["gen0 #0", gen0(0), "b9760a273a2b40e68c4bebcecaa22e8cd8b48a3ce4496c205f3908e2c6088f10"],
  ["gen0 #1", gen0(1), "de0f40542d78511f135ffe5fe3b11a39dcee9f35ee247ddfe9ea64d8b085f654"],
  ["gen0 #2", gen0(2), "cb94b45cba79e3a5e1691ea6b1cba228c12d00361f37b3ec2d99ef6c9d1a68be"],
  ["gen0 #3", gen0(3), "5c8a207104717a182cd16f00525fa0ca1e80090ed1e8307469dedbe6a473567d"],
  ["tier 1", raised(1), "fadccaaeb0d5fdbaa07f12b5fcdde877e646578efd1787f0890d5ef69ef69d22"],
  ["tier 2", raised(2), "21c91a214141758b4a0f3f07236131c2a25511dd43f4f17e2a4b6c850f2e2810"],
  ["tier 3", raised(3), "02daca6df6b7aae939189aa99bb77eafecb00c1b3ff8d48fd1bc6fdcd23b393d"],
  ["tier 4", raised(4), "c3c8e9863d1c044a98f963f28e26277994e864d7e5cc852e21d9fcdc14b635fc"],
];

for (const [name, g, want] of GOLDEN) test(`paint golden: ${name}`, () => assert.equal(hash(g), want));
