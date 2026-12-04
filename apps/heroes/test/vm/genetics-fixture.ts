import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { K, absorb, absorbBounded, breedsOf, childGeneration, cooldownOf, kinOf, mix, type Pedigree } from "../../src/engine/breed.ts";
import { GENOME_BYTES, LOCI, Locus, expressed, hidden, tierOf, variantOf } from "../../src/engine/genome.ts";

const childBranches = [
  "sire hidden", "dam hidden", "both hidden", "flip",
  "tie favors sire", "tie favors dam", "sire lower", "dam lower",
  "drift below top", "drift at top", "ascension", "ascension capped",
  "awakening", "awakening capped", "primal",
  "generation 4 to 5", "generation 10 to 11", "kin-only mutation",
  "generation 1 accepts last draw", "generation 1 rejects next draw",
  "capped chance accepts last draw", "capped chance rejects next draw",
  "capped kin chance accepts last draw", "capped kin chance rejects next draw",
  "kin lowers vitality tier", "kin halves common vitality",
  "minimum breeds", "maximum breeds", "variant bonus", "no variant bonus",
  "minimum cooldown", "maximum cooldown",
] as const;
const branches = [
  ...childBranches, "generation capped",
  "same hero", "parent then child", "child then parent", "shared sire", "shared dam",
  "sire matches dam", "dam matches sire", "unrelated bred", "two first-generation heroes",
  "eligible taken", "eligible missed", "ineligible locus", "zero chance", "full chance",
  "bound refuses changed expressed", "bound refuses wrong hidden",
  "bound refuses same tier", "bound refuses lower tier",
] as const;
type Branch = typeof branches[number];

const minimumHits = 3;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const seedFor = (index: number) => createHash("sha256").update(`genetics/${index}`).digest();
const draw = (seed: Uint8Array, domain: number) =>
  createHash("sha256").update(seed).update(Uint8Array.of(domain)).digest();
const genome = (visible: number, concealed: number) =>
  Uint8Array.from({ length: GENOME_BYTES }, (_, i) => i % 2 === 0 ? visible + (i >> 1) : concealed - (i >> 1));

function childCase(name: string, seed: Uint8Array, sire: Uint8Array, dam: Uint8Array, generation: number, kin: 0 | 1) {
  const result = mix(seed, sire, dam, generation, kin);
  const vitality = expressed(result.genome, Locus.VITALITY);
  const breeds = breedsOf(vitality, generation);
  const cooldown = cooldownOf(vitality, generation);
  const hits = new Set<Branch>();
  const entropy = Buffer.concat([draw(seed, 0), draw(seed, 1)]);

  for (const [i, event] of result.events.entries()) {
    const b0 = entropy[4 * i]!;
    const b1 = entropy[4 * i + 1]!;
    const s = event.sireHidden ? hidden(sire, i) : expressed(sire, i);
    const d = event.damHidden ? hidden(dam, i) : expressed(dam, i);
    const sireFirst = event.tie ? b0 >> 7 === 0 : tierOf(s) < tierOf(d);
    const [e, h] = sireFirst !== event.flip ? [s, d] : [d, s];
    if (event.sireHidden) hits.add("sire hidden");
    if (event.damHidden) hits.add("dam hidden");
    if (event.sireHidden && event.damHidden) hits.add("both hidden");
    if (event.flip) hits.add("flip");
    hits.add(event.tie
      ? sireFirst ? "tie favors sire" : "tie favors dam"
      : sireFirst ? "sire lower" : "dam lower");

    switch (event.kind) {
      case "drift": hits.add(tierOf(e) === tierOf(K.TOP) ? "drift at top" : "drift below top"); break;
      case "ascension": hits.add(e + K.COMMON > K.TOP ? "ascension capped" : "ascension"); break;
      case "awakening": hits.add(h + K.COMMON > K.TOP ? "awakening capped" : "awakening"); break;
      case "primal": hits.add("primal"); break;
    }

    if (kin === 0 && generation === 1) {
      const chance = K.MUT_BASE + K.MUT_PER_GEN;
      if (b1 === chance - 1 && event.kind !== "none") hits.add("generation 1 accepts last draw");
      if (b1 === chance && event.kind === "none") hits.add("generation 1 rejects next draw");
    }
    if (kin === 0 && generation === K.MAX_GENERATION) {
      if (b1 === K.MUT_CAP - 1 && event.kind !== "none") hits.add("capped chance accepts last draw");
      if (b1 === K.MUT_CAP && event.kind === "none") hits.add("capped chance rejects next draw");
    }
    if (kin === 1 && generation === K.MAX_GENERATION) {
      const chance = K.MUT_CAP * K.KIN_MUL;
      if (b1 === chance - 1 && event.kind !== "none") hits.add("capped kin chance accepts last draw");
      if (b1 === chance && event.kind === "none") hits.add("capped kin chance rejects next draw");
    }
  }
  if (breeds === K.BREEDS_MIN) hits.add("minimum breeds");
  if (breeds === K.BREEDS_MAX) hits.add("maximum breeds");
  if (variantOf(vitality) < K.BREEDS_HIGH_VARIANT) hits.add("no variant bonus");
  else if (breeds > breedsOf(vitality - K.BREEDS_HIGH_VARIANT, generation)) hits.add("variant bonus");
  if (cooldown === K.COOL_UNIT * K.COOL_MIN) hits.add("minimum cooldown");
  if (cooldown === K.COOL_UNIT * K.COOL_MAX) hits.add("maximum cooldown");

  return {
    result, vitality, hits,
    row: { name, seed: hex(seed), sire: hex(sire), dam: hex(dam), generation, kin, child: hex(result.genome), breeds, cooldown },
  };
}

function makeFixture() {
  const counts = Object.fromEntries(branches.map((branch) => [branch, 0])) as Record<Branch, number>;
  const record = (hits: Iterable<Branch>) => { for (const branch of hits) counts[branch]++; };
  const needed = (hits: Iterable<Branch>) => Array.from(hits).some((branch) => counts[branch] < minimumHits);
  const children: ReturnType<typeof childCase>["row"][] = [];
  const selected = new Set<string>();
  const addChild = (child: ReturnType<typeof childCase>) => {
    if (selected.has(child.row.name)) return;
    selected.add(child.row.name);
    children.push(child.row);
    record(child.hits);
  };
  const crosses = [
    { name: "common", sire: genome(8, 15), dam: genome(31, 35) },
    { name: "sire-lower", sire: genome(65, 75), dam: genome(122, 126) },
    { name: "dam-lower", sire: genome(130, 139), dam: genome(66, 94) },
    { name: "top", sire: genome(236, 246), dam: genome(237, 251) },
  ];
  const generations = [1, 4, 5, 10, 11, K.MAX_GENERATION] as const;

  // ponytail: Search at most 4,096 child seeds and 256 seeds per absorb case. Coverage checks enforce the minimum.
  for (let index = 0; index < 4096 && needed(childBranches); index++) {
    const seed = seedFor(index);
    for (const { name, sire, dam } of crosses) {
      const get = (g: number, kin: 0 | 1) => childCase(`${name}-${index}-g${g}-k${kin}`, seed, sire, dam, g, kin);
      const cases = new Map<number, ReturnType<typeof childCase>>();
      for (const g of generations) {
        const child = get(g, 0);
        cases.set(g, child);
        if (needed(child.hits)) addChild(child);
      }
      const cappedKin = get(K.MAX_GENERATION, 1);
      if (needed(cappedKin.hits)) addChild(cappedKin);

      const transitions = [
        { g: 5, mutation: "awakening", branch: "generation 4 to 5" },
        { g: 11, mutation: "primal", branch: "generation 10 to 11" },
      ] as const;
      for (const { g, mutation, branch } of transitions) {
        if (!needed([branch])) continue;
        const lower = cases.get(g - 1)!;
        const upper = cases.get(g)!;
        if (upper.result.events.some((event, i) =>
          event.kind === mutation && lower.result.events[i]!.kind !== "none"
          && (expressed(upper.result.genome, i) !== expressed(lower.result.genome, i)
            || hidden(upper.result.genome, i) !== hidden(lower.result.genome, i)))) {
          addChild(lower);
          addChild(upper);
          record([branch]);
        }
      }

      const unrelated = cases.get(1)!;
      const related = get(1, 1);
      const hits = new Set<Branch>();
      if (related.result.events.some((event, i) => i !== Locus.VITALITY
        && event.kind !== "none" && unrelated.result.events[i]!.kind === "none"
        && (expressed(related.result.genome, i) !== expressed(unrelated.result.genome, i)
          || hidden(related.result.genome, i) !== hidden(unrelated.result.genome, i)))) hits.add("kin-only mutation");
      if (related.result.events[Locus.VITALITY]!.kind === unrelated.result.events[Locus.VITALITY]!.kind
        && related.vitality !== unrelated.vitality) {
        hits.add(tierOf(unrelated.vitality) > 0 ? "kin lowers vitality tier" : "kin halves common vitality");
      }
      if (needed(hits)) {
        addChild(unrelated);
        addChild(related);
        record(hits);
      }
    }
  }

  const kinships = [1n, (1n << 53n) + 1n, (1n << 63n) + 1n].flatMap((base, index) => {
    const hero = (serial: bigint, sire = 0n, dam = 0n) => ({ serial: base + serial, sire, dam });
    const a = hero(0n);
    const b = hero(1n);
    const c = hero(2n, a.serial, b.serial);
    const d = hero(3n, a.serial, c.serial);
    const scenarios = [
      { branch: "same hero", a, b: a },
      { branch: "parent then child", a: index % 2 === 0 ? a : b, b: c },
      { branch: "child then parent", a: c, b: index % 2 === 0 ? b : a },
      { branch: "shared sire", a: c, b: hero(4n, a.serial, d.serial) },
      { branch: "shared dam", a: c, b: hero(4n, d.serial, b.serial) },
      { branch: "sire matches dam", a: c, b: hero(4n, d.serial, a.serial) },
      { branch: "dam matches sire", a: c, b: hero(4n, b.serial, d.serial) },
      { branch: "unrelated bred", a: c, b: hero(4n, d.serial, hero(5n).serial) },
      { branch: "two first-generation heroes", a, b },
    ] as const;
    const encode = ({ serial, sire, dam }: typeof a) =>
      ({ serial: String(serial), sire: String(sire), dam: String(dam) });
    return scenarios.map(({ branch, a, b }, scenario) => {
      const aGeneration = a.sire === 0n ? 0 : scenario % 2 === 0 ? K.MAX_GENERATION - index % 2 : 1;
      const bGeneration = b.sire === 0n ? 0 : scenario % 2 === 1 ? K.MAX_GENERATION - index % 2 : 1;
      const generation = childGeneration(aGeneration, bGeneration);
      record([branch]);
      if (generation === K.MAX_GENERATION) record(["generation capped"]);
      return {
        name: `${branch.replaceAll(" ", "-")}-${index}`, a: encode(a), b: encode(b),
        aGeneration, bGeneration, kin: kinOf(a, b), generation,
      };
    });
  });

  const absorptions = [];
  const bounds = [];
  const fullChance = K.TOP + 1;
  for (let index = 0; index < minimumHits; index++) {
    const survivor = genome(7 + index, 123 + index);
    const dead = genome(168 + index, 22 + index);
    const offset = index * 12;
    dead[offset + 2] = 118 + index;
    dead[offset + 4] = 63 + index;
    for (const chance of [0, 128, fullChance]) {
      let found = false;
      for (let attempt = 0; attempt < fullChance; attempt++) {
        const seed = seedFor(index * fullChance + attempt);
        const boundary = Math.min(chance, K.TOP);
        if (!draw(seed, 2).subarray(0, LOCI).some((byte, i) =>
          byte === boundary && tierOf(expressed(dead, i)) > tierOf(hidden(survivor, i)))) continue;
        const absorbed = absorb(seed, survivor, dead, chance);
        const hits = new Set<Branch>();
        for (let i = 0; i < LOCI; i++) {
          if (tierOf(expressed(dead, i)) <= tierOf(hidden(survivor, i))) hits.add("ineligible locus");
          else hits.add(hidden(absorbed, i) !== hidden(survivor, i) ? "eligible taken" : "eligible missed");
        }
        if (chance === 128 && !(hits.has("eligible taken") && hits.has("eligible missed"))) continue;
        if (chance === 0) hits.add("zero chance");
        if (chance === fullChance) hits.add("full chance");
        const bounded = absorbBounded(survivor, absorbed, dead);
        if (!bounded) throw new Error(`Absorption exceeded its bound at chance ${chance}`);
        absorptions.push({ name: `chance-${chance}-${index}`, seed: hex(seed), survivor: hex(survivor),
          dead: hex(dead), chance, absorbed: hex(absorbed), bounded });
        record(hits);
        found = true;
        break;
      }
      if (!found) throw new Error(`Missing absorption case at chance ${chance} for parent set ${index}`);
    }
    const changes = [
      { branch: "bound refuses changed expressed", byte: offset, value: survivor[offset]! + 1 },
      { branch: "bound refuses wrong hidden", byte: offset + 1, value: dead[offset]! + 1 },
      { branch: "bound refuses same tier", byte: offset + 3, value: dead[offset + 2]! },
      { branch: "bound refuses lower tier", byte: offset + 5, value: dead[offset + 4]! },
    ] as const;
    for (const { branch, byte, value } of changes) {
      const after = survivor.slice();
      after[byte] = value;
      const bounded = absorbBounded(survivor, after, dead);
      if (bounded) throw new Error(branch);
      bounds.push({ name: `${branch.replaceAll(" ", "-")}-${index}`, before: hex(survivor), after: hex(after), dead: hex(dead), bounded });
      record([branch]);
    }
  }

  const fill = (value: number) => new Uint8Array(GENOME_BYTES).fill(value);
  const edgeSeed = (label: string) => createHash("sha256").update(`genetics/edge/${label}`).digest();
  for (const [name, sire, dam, generation, kin] of [
    ["generation-0-common-extremes", fill(0), fill(51), 0, 0],
    ["generation-0-kin-top", fill(255), fill(208), 0, 1],
    ["generation-65534-kin-top", fill(255), fill(255), K.MAX_GENERATION - 1, 1],
    ["generation-65535-tier-boundaries", fill(52), fill(207), K.MAX_GENERATION, 0],
  ] as const) children.push(childCase(`edge-${name}`, edgeSeed(name), sire, dam, generation, kin).row);

  const top = (1n << 64n) - 1n, half = 1n << 63n;
  for (const [name, a, b, aGeneration, bGeneration] of [
    ["zero-serials", [0n, 0n, 0n], [0n, 0n, 0n], 0, 0],
    ["top-serial-parent", [top, 0n, 0n], [5n, top, 7n], K.MAX_GENERATION, K.MAX_GENERATION - 1],
    ["shared-parent-twice", [10n, half, half], [11n, 3n, half], K.MAX_GENERATION - 1, 0],
    ["zero-serial-zero-parent", [0n, 1n, 2n], [3n, 0n, 4n], 11, 10],
  ] as const) {
    const pedigree = ([serial, sire, dam]: readonly [bigint, bigint, bigint]): Pedigree => ({ serial, sire, dam });
    const encode = (p: Pedigree) => ({ serial: String(p.serial), sire: String(p.sire), dam: String(p.dam) });
    kinships.push({
      name: `edge-${name}`, a: encode(pedigree(a)), b: encode(pedigree(b)), aGeneration, bGeneration,
      kin: kinOf(pedigree(a), pedigree(b)), generation: childGeneration(aGeneration, bGeneration),
    });
  }

  // Each chance gets a seed that draws both sides of its boundary at some locus.
  const bottom = fill(0), peak = fill(K.TOP);
  for (const chance of [1, K.TOP]) {
    let attempt = 0;
    while (![chance - 1, chance].every((byte) => draw(edgeSeed(`chance-${chance}/${attempt}`), 2).subarray(0, LOCI).includes(byte))) attempt++;
    const seed = edgeSeed(`chance-${chance}/${attempt}`);
    const absorbed = absorb(seed, bottom, peak, chance);
    absorptions.push({ name: `edge-chance-${chance}`, seed: hex(seed), survivor: hex(bottom), dead: hex(peak),
      chance, absorbed: hex(absorbed), bounded: absorbBounded(bottom, absorbed, peak) });
  }
  for (const [name, before, dead, hidden] of [
    ["tier-boundary-taken", fill(51), fill(52), 52],
    ["same-tier-refused", fill(52), fill(103), 103],
  ] as const) {
    const after = before.slice();
    after[1] = hidden;
    bounds.push({ name: `edge-${name}`, before: hex(before), after: hex(after), dead: hex(dead), bounded: absorbBounded(before, after, dead) });
  }

  const missing = branches.filter((branch) => counts[branch] < minimumHits);
  if (missing.length) throw new Error(`Insufficient genetics coverage: ${missing.join(", ")}`);
  return { fixture: { children, kinships, absorptions, bounds }, counts };
}

export function writeGeneticsFixture(check: boolean): void {
  const { fixture, counts } = makeFixture();
  const out = new URL("./testdata/genetics.json", import.meta.url);
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) {
      throw new Error("DRIFT testdata/genetics.json: run `pnpm --filter @heroes/app fixture`");
    }
  } else {
    writeFileSync(out, text);
  }
  console.log(`${check ? "ok   " : "wrote"} testdata/genetics.json`);
  for (const branch of branches) console.log(`genetics ${branch}: ${counts[branch]}`);
}
