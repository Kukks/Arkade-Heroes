import { test } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { Sheet, State, decode } from "@arkade/packet-state";
import fixture from "../../test/vm/testdata/death-match.json" with { type: "json" };
import { absorbBounded } from "./breed.ts";
import { DEATH_MATCH_ROUND_CAP, resolveDeathMatch } from "./death-match.ts";
import { LOCI, hidden } from "./genome.ts";

const sig = hex.decode(fixture.signature);
const genomes = fixture.heroes.map((h) => decode(Sheet, hex.decode(h.sheet)).genome as Uint8Array);

function resolve(s: { states: string[]; rolls: string[] }) {
  const [c, a] = s.states.map((x) => decode(State, hex.decode(x)));
  return resolveDeathMatch(
    { genome: genomes[0]!, xp: c!.xp as bigint, terms: hex.decode(s.rolls[0]!).subarray(10, 42), sessionId: c!.sessionId as Uint8Array },
    { genome: genomes[1]!, xp: a!.xp as bigint },
    sig,
  );
}

test("the vectors cover a knockout and a cap decision, each with an absorb that changes a locus and one that changes none", () => {
  const kinds = Object.keys(fixture.burials).sort();
  assert.deepEqual(kinds, ["cap-acceptor-absorbs", "cap-challenger-none", "knockout-acceptor-none", "knockout-challenger-absorbs"]);
});

for (const [kind, b] of Object.entries(fixture.burials)) {
  test(`death match ${kind}: the engine's winner, end and absorbed genome are the vector's, within the absorb bound`, () => {
    const r = resolve(b);
    assert.equal(r.inBand, true);
    assert.equal(r.fight.over, kind.startsWith("knockout"));
    assert.equal(r.fight.rounds, b.rounds);
    assert.ok(r.fight.over ? b.rounds <= DEATH_MATCH_ROUND_CAP : b.rounds === DEATH_MATCH_ROUND_CAP);
    assert.equal(r.winner, b.winner);
    assert.equal(r.dies, 1 - b.winner);
    const winner = genomes[b.winner]!, dead = genomes[1 - b.winner]!;
    assert.equal(hex.encode(r.absorbed!), hex.encode(decode(Sheet, hex.decode(b.absorbed)).genome as Uint8Array));
    assert.ok(absorbBounded(winner, r.absorbed!, dead));
    const changed = Array.from({ length: LOCI }, (_, i) => i).filter((i) => hidden(winner, i) !== hidden(r.absorbed!, i)).length;
    assert.equal(changed, b.changed);
    assert.equal(changed > 0, kind.endsWith("absorbs"));
  });
}

test("outside the challenger's band nobody dies and nothing is absorbed", () => {
  const r = resolve(fixture.forfeit);
  assert.equal(r.inBand, false);
  assert.equal(r.dies, undefined);
  assert.equal(r.absorbed, undefined);
});
