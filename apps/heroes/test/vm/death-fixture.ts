import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Sheet, encode, type RecordData } from "@arkade/packet-state";
import { absorbBounded } from "../../src/engine/breed.ts";
import { LOCI, expressed, hidden, tierOf } from "../../src/engine/genome.ts";
import * as K from "../../src/world/kernel.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const SEED = createHash("sha256").update("vm-fixture/absorb").digest();
const CHANCE = 128;
const SAME = 12;
const LOWER = 13;
const genome = (allele: (locus: number) => [number, number]) =>
  Uint8Array.from({ length: 2 * LOCI }, (_, byte) => allele(byte >> 1)[byte & 1]!);
// The dead hero's expressed tier is above the survivor's hidden one everywhere but SAME, LOWER and locus 14.
const survivorGenome = genome((i) => [10 + i, i === SAME ? 60 : i === LOWER ? 110 : 20 + i]);
const deadGenome = genome((i) => [i === SAME ? 70 : i === LOWER ? 80 : i === 14 ? 5 : 160 + i, 1 + i]);

export function writeDeathFixture(check: boolean, survivorSheet: RecordData, deadSheet: RecordData): void {
  const survivor = { ...survivorSheet, genome: survivorGenome };
  const dead = { ...deadSheet, genome: deadGenome };
  const after = K.absorbed(survivor, dead, SEED, CHANCE);
  const absorbed = after.genome as Uint8Array;
  const eligible = Array.from({ length: LOCI }, (_, i) => i).filter((i) => tierOf(expressed(deadGenome, i)) > tierOf(hidden(survivorGenome, i)));
  const missed = eligible.filter((i) => hidden(absorbed, i) === hidden(survivorGenome, i));
  if (missed.length === 0 || missed.length === eligible.length || !absorbBounded(survivorGenome, absorbed, deadGenome)) {
    throw new Error("the absorption must take some eligible loci, miss others and stay within the bound");
  }
  const outside = (byte: number, value: number) => {
    const g = absorbed.slice();
    g[byte] = value;
    if (absorbBounded(survivorGenome, g, deadGenome)) throw new Error(`byte ${byte} = ${value} is within the bound`);
    return hex(encode(Sheet, { ...after, genome: g }));
  };
  const fixture = {
    seed: hex(SEED), chance: CHANCE,
    survivor: hex(encode(Sheet, survivor)), dead: hex(encode(Sheet, dead)), absorbed: hex(encode(Sheet, after)),
    outside: {
      expressed: outside(0, expressed(absorbed, 0) + 1),
      wrongHidden: outside(2 * missed[0]! + 1, expressed(deadGenome, missed[0]!) + 1),
      sameTier: outside(2 * SAME + 1, expressed(deadGenome, SAME)),
      lowerTier: outside(2 * LOWER + 1, expressed(deadGenome, LOWER)),
    },
  };
  const out = new URL("./testdata/death.json", import.meta.url);
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/death.json: run `pnpm --filter @heroes/app fixture`");
  } else {
    writeFileSync(out, text);
  }
  console.log(`${check ? "ok   " : "wrote"} testdata/death.json (${eligible.length - missed.length} of ${eligible.length} eligible loci absorbed)`);
}
