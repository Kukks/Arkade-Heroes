import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { abandonEgg, bump, hatch, immigrate, nextRound, offerFunding, retire, summon, type Spend } from "../../src/world/actions.ts";
import { heroOutput } from "../../src/world/address.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard } from "../../src/world/card.ts";
import { createWorld, type LanePlan } from "../../src/world/genesis.ts";
import { fateOf } from "../../src/world/graves.ts";
import { abandonEggDigest, bumpDigest, retireDigest } from "../../src/world/kernel.ts";
import { coin, held, heroCoins, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { parseManifest, serializeManifest } from "../../src/world/manifest.ts";
import { spend } from "../../src/world/tx.ts";
import { connect, functionHash, openWorld, type Contract, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, keyWallet, runId, sleep, stack, waitFor } from "./lib/env.ts";

const now = () => Math.floor(Date.now() / 1000);
const url = stack.arkdUrl;
const send = (w: World, s: Spend) => spend(w, s.legs, s.spec);
const read = async (w: World, txid: string, vout: number) => readHero(w, await coin(url, txid, vout));
const evidence: Record<string, unknown> = {};
const record = (key: string, value: unknown) => {
  evidence[key] = value;
  writeFileSync(join(evidenceDir, `migration-e2e-${runId}.json`), JSON.stringify(evidence,
    (_k, v: unknown) => typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};
const carriedFrom = (c: Coin) => c.assets.map(({ assetId, amount }) =>
  ({ assetId, inputs: [{ vin: 0, amount: BigInt(amount) }], outputs: [{ vout: 0, amount: BigInt(amount) }] }));
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function requireLine(src: string, fn: string, message: string): number {
  const lines = src.split("\n");
  const declaration = new RegExp(`^  (?:private )?function ${literal(fn)}\\(`);
  const start = lines.findIndex((line) => declaration.test(line));
  assert.notEqual(start, -1, `missing declaration for ${fn}`);
  const end = lines.findIndex((line, i) => i > start && /^  }\s*$/.test(line));
  assert.notEqual(end, -1, `missing end of ${fn}`);
  const marker = `, "${message}")`;
  const found = lines.slice(start + 1, end).flatMap((line, i) => line.includes(marker) ? [start + i + 2] : []);
  assert.equal(found.length, 1, `expected one ${fn} requirement named ${message}`);
  return found[0]!;
}

test("a hatched hero moves to a sourced lane and acts in the receiving world; each altered move is refused at its pinned input and line", async (t) => {
  const base = providers(stack);
  const client = await connect(base);
  t.after(() => client.dispose());
  const deps = { ...base, client };
  const makeWorld = async (lanes: readonly Pick<LanePlan, "id" | "source">[]) => {
    const wallet = await fundedWallet(100_000);
    t.after(() => wallet.dispose());
    const key = schnorr.getPublicKey(wallet.privateKey);
    return createWorld(deps, {
      operator: url, wallet, publisher: { key, sign: keySigner(wallet.privateKey) }, renewWindow: 43_200,
      lanes: lanes.map((l) => ({ ...l, seqSupply: 10n, gen0: 10n, treasury: key, price: 10_000n })),
    });
  };
  const manifestA = await makeWorld([{ id: 0n }]);
  const manifestB = await makeWorld([{ id: 2n, source: manifestA }, { id: 3n }]);
  const a = await openWorld(manifestA, deps);
  const b = await openWorld(parseManifest(JSON.parse(serializeManifest(manifestB))), deps);
  assert.equal(a.client, b.client);

  const wallet = await fundedWallet(40_000);
  t.after(() => wallet.dispose());
  const receiver = await keyWallet();
  t.after(() => receiver.dispose());
  const key = schnorr.getPublicKey(wallet.privateKey);
  const sign = keySigner(wallet.privateKey);
  const programA = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  const programB = ArkAddress.decode(await receiver.getAddress()).pkScript.slice(2);
  assert.notDeepEqual(programA, programB);
  const owner = { key, program: programA, card: await signCard(a.worldId, programA, sign) };
  const summoned = async () => {
    const funding = offerFunding(a, owner, 0n);
    const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
    const round = nextRound(now());
    return { round, egg: await read(a, (await send(a, summon(a, { lane: await laneCoin(a, 0n), offer, owner, round }))).arkTxid, 0) };
  };
  const hatched = async ({ round, egg }: Awaited<ReturnType<typeof summoned>>) => {
    await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - now()) * 1_000);
    const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
    const sent = await send(a, hatch(a, egg, hex.decode(beacon.signature)));
    record(`quicknet hatch ${egg.serial}`, { round, txid: sent.arkTxid, size: weighed(sent.finalArkTx) });
    return read(a, sent.arkTxid, 0);
  };
  const eggs = [await summoned(), await summoned(), await summoned()] as const;
  const notAfter = BigInt(now() + 3600);
  const abandonedEgg = eggs[2].egg;
  const abandonSig = await sign(abandonEggDigest({
    worldId: a.worldId, serial: abandonedEgg.serial, seq: abandonedEgg.state.seq as bigint, notAfter, payout: programA,
  }));
  const abandoned = await send(a, abandonEgg(a, abandonedEgg, { payout: programA, notAfter, sig: abandonSig }));
  const recovered = await coin(url, abandoned.arkTxid, 0);
  assert.equal(recovered.value, abandonedEgg.coin.value);
  assert.equal(recovered.script, hex.encode(ArkAddress.decode(await wallet.getAddress()).pkScript));
  assert.deepEqual(recovered.assets, []);
  assert.equal((await fateOf(a, abandonedEgg.serial))?.kind, "abandoned");
  record("abandoned egg", { serial: abandonedEgg.serial, txid: abandoned.arkTxid, recovered: recovered.value });

  const born = await hatched(eggs[0]), second = await hatched(eggs[1]);
  const bumpIn = async (w: World, h: Hero) => {
    const sig = await sign(bumpDigest({ worldId: w.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter }));
    return read(w, (await send(w, bump(w, h, { notAfter, sig }))).arkTxid, 0);
  };
  const hero = await bumpIn(a, born);
  assert.ok((hero.state.seq as bigint) > 0n && (hero.state.epoch as bigint) > 0n);

  const lane = await laneCoin(b, 2n), sourceless = await laneCoin(b, 3n);
  const sourced = b.lane(2n), unsourced = b.lane(3n);
  const beforeSeq = held(lane, b.assets.seq);
  const consent = (h: Hero, via: Contract, payout = b.heroScript(h.serial).slice(2)) => sign(retireDigest({
    worldId: a.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter, destination: functionHash(via, "immigrate"), payout,
  }));
  const card = await signCard(b.worldId, programB, sign);
  const move = immigrate(a, b, hero, { lane, program: programB, card, notAfter, sig: await consent(hero, sourced) });

  const s = hero.serial, slot = BigInt(hero.slot);
  const [laneLeg, heroLeg] = move.legs as [Spend["legs"][number], Spend["legs"][number]];
  const outs = move.spec.outputs, packets = move.spec.packets!;
  const mintedAs = (outputs: { vout: number; amount: bigint }[]) =>
    move.spec.assets!.map((g) => (g.assetId === b.assets.hero ? { ...g, outputs } : g));
  const renumbered = (type: typeof Sheet, bytes: Uint8Array) => encode(type, { ...decode(type, bytes), serial: s + 1n });
  const next = heroOutput(b.heroConstants, s + 1n);
  const exitSig = await sign(retireDigest({
    worldId: a.worldId, serial: second.serial, seq: second.state.seq as bigint, notAfter, destination: new Uint8Array(32), payout: programA,
  }));
  const exit = retire(a, second, { payout: programA, notAfter, sig: exitSig });

  type Pin = readonly [input: number, file: "hero" | "mint_lane", functionName: "retire" | "immigrate" | "egg", message: string];
  const rows: readonly (readonly [string, World, Spend, Pin])[] = [
    ["the migrating signature spent with no lane beside it is refused", a, {
      legs: [heroLeg],
      spec: { outputs: [outs[1]!], assets: [{ assetId: a.assets.hero, inputs: [{ vin: 0, amount: s }], outputs: [] }] },
    }, [0, "hero", "retire", "destination input"]],
    ["a plain exit that writes the hero's sheet is refused", a,
      { ...exit, spec: { ...exit.spec, packets: { [Sheet.type]: encode(Sheet, second.sheet) } } }, [0, "hero", "retire", "no sheet with my serial"]],
    ["a move into the lane that names no source is refused", b, {
      legs: [{ ...laneLeg, coin: sourceless, contract: unsourced },
        { ...heroLeg, args: [slot, functionHash(unsourced, "immigrate"), 0n, outs[1]!.script.slice(2), notAfter, await consent(hero, unsourced)] }],
      spec: { ...move.spec, outputs: [{ script: unsourced.pkScript, amount: BigInt(sourceless.value) }, outs[1]!],
        assets: [...carriedFrom(sourceless), ...move.spec.assets!.filter((g) => g.assetId === a.assets.hero || g.assetId === b.assets.hero)] },
    }, [0, "mint_lane", "immigrate", "the source's retire"]],
    ["a move whose written records name another serial is refused", b, { ...move, spec: { ...move.spec, packets: {
      [Sheet.type]: renumbered(Sheet, packets[Sheet.type]!), [State.type]: renumbered(State, packets[State.type]!),
    } } }, [0, "mint_lane", "immigrate", "sheet"]],
    ["a move that writes no sheet is refused", b, { ...move, spec: { ...move.spec, packets: { [State.type]: packets[State.type]! } } },
      [0, "mint_lane", "immigrate", "sheet"]],
    ["a move whose egg sits at the next serial's address is refused", b, {
      legs: [{ ...laneLeg, args: [slot, next.parity, programB, card] },
        { ...heroLeg, args: [slot, functionHash(sourced, "immigrate"), 0n, next.pkScript.slice(2), notAfter, await consent(hero, sourced, next.pkScript.slice(2))] }],
      spec: { ...move.spec, outputs: [outs[0]!, { script: next.pkScript, amount: outs[1]!.amount }], assets: mintedAs([{ vout: 1, amount: s + 1n }]) },
    }, [0, "mint_lane", "egg", "the address of this serial"]],
    ["a move with a second retiring hero beside it is refused", b, {
      legs: [laneLeg, heroLeg, { coin: second.coin, contract: a.hero(second.serial), fn: "retire",
        args: [BigInt(second.slot), functionHash(sourced, "immigrate"), 0n, b.heroScript(second.serial).slice(2), notAfter, await consent(second, sourced)] }],
      spec: { ...move.spec, outputs: [...outs, { script: b.heroScript(second.serial), amount: BigInt(second.coin.value) }],
        assets: move.spec.assets!.map((g) => (g.assetId === a.assets.hero ? { ...g, inputs: [...g.inputs, { vin: 2, amount: second.serial }] } : g)) },
    }, [0, "mint_lane", "immigrate", "lane leads one retiring hero"]],
    ["a move that writes a roll is refused", b, { ...move, spec: { ...move.spec, packets: { ...packets, [Roll.type]: new Uint8Array(Roll.size) } } },
      [0, "mint_lane", "immigrate", "no roll"]],
    ["a move whose card names another program is refused", b,
      { ...move, legs: [{ ...laneLeg, args: [slot, heroOutput(b.heroConstants, s).parity, programB, await signCard(b.worldId, programA, sign)] }, heroLeg] },
      [0, "mint_lane", "immigrate", "owner's payout card"]],
    ["a move that mints an extra unit on the lane output is refused", b,
      { ...move, spec: { ...move.spec, assets: mintedAs([{ vout: 1, amount: s }, { vout: 0, amount: 1n }]) } }, [0, "mint_lane", "immigrate", "minted whole"]],
    ["a move that mints an extra unit on the hero output, its one row raised, is refused", b,
      { ...move, spec: { ...move.spec, assets: mintedAs([{ vout: 1, amount: s + 1n }]) } }, [0, "mint_lane", "egg", "its serial and nothing else"]],
    ["a move whose retire is signed for the other lane is refused by the hero", b,
      { ...move, legs: [laneLeg, { ...heroLeg, args: [slot, functionHash(unsourced, "immigrate"), 0n, outs[1]!.script.slice(2), notAfter, await consent(hero, unsourced)] }] },
      [1, "hero", "retire", "destination input"]],
  ];
  const arts = { hero: compile("hero"), mint_lane: compile("mint_lane") };
  for (const [name, w, sp, [input, file, fn, message]] of rows) {
    await t.test(name, async () => {
      const leg = sp.legs[input]!;
      const line = requireLine(arts[file].src, fn, message);
      await refused(name, send(w, sp), { art: arts[file], fn: leg.fn, c: leg.contract },
        new RegExp(`^${literal(message)} \\| ${line}: .* \\| .*input ${input}: `), sp.legs.map((l) => l.coin),
        (r) => record(`refused: ${name}`, { input, file: `${file}.ark`, ...r }));
    });
  }

  record("plain exit", (await send(a, exit)).arkTxid);
  const moved = await send(b, move);
  const immigrant = await read(b, moved.arkTxid, 1);
  assert.equal(immigrant.serial, hero.serial);
  const expectedSheet: Hero["sheet"] = { ...hero.sheet, ownerProgram: programB };
  const expectedState: Hero["state"] = {
    ...hero.state, sessionNonce: 0n, mode: Mode.IDLE, modeRound: 0n, sessionModule: new Uint8Array(32),
    sessionId: new Uint8Array(12), partner: 0n, valueFloor: 0n, sessionFlags: 0n, sessionStart: 0n, sessionExpiry: 0n, sessionEnergy: 0n,
  };
  assert.deepEqual(immigrant.sheet, expectedSheet);
  assert.deepEqual(immigrant.state, expectedState);
  assert.equal(immigrant.roll, undefined);
  assert.equal(immigrant.coin.value, hero.coin.value);
  assert.deepEqual(await heroCoins(a), []);
  const fate = await fateOf(a, hero.serial);
  assert.equal(fate?.kind, "moved");
  assert.equal(fate.kind === "moved" && fate.txid, moved.arkTxid);
  assert.equal((await fateOf(a, second.serial))?.kind, "retired");
  const laneAfter = await laneCoin(b, 2n);
  assert.equal(laneAfter.txid, moved.arkTxid);
  assert.equal(held(laneAfter, b.assets.seq), beforeSeq);
  assert.deepEqual(await audit(b), new Set());

  const size = weighed(moved.finalArkTx);
  const maxTxWeight = Number((await b.operator.getInfo()).maxTxWeight);
  assert.ok(size.weight < maxTxWeight, `move weighs ${size.weight} of ${maxTxWeight}`);
  const acted = await bumpIn(b, immigrant);
  assert.equal(acted.state.seq, (immigrant.state.seq as bigint) + 1n);
  assert.equal(acted.state.epoch, (immigrant.state.epoch as bigint) + 1n);
  assert.deepEqual(acted.sheet, immigrant.sheet);
  t.diagnostic(`move ${moved.arkTxid} weighs ${size.weight} of ${maxTxWeight}`);
  record("move", {
    worlds: [manifestA.genesis, manifestB.genesis], txid: moved.arkTxid, serial: immigrant.serial,
    genome: immigrant.sheet.genome, seq: immigrant.state.seq, epoch: immigrant.state.epoch, state: immigrant.state,
    laneSeq: beforeSeq, sourceFate: fate.kind, size, maxTxWeight, acted: acted.coin.txid,
  });
});
