import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { DEATH_MATCH_ROUND_CAP, resolveDeathMatch } from "../../src/engine/death-match.ts";
import { duelRound } from "../../src/engine/duel.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as DM from "../../src/world/death-match.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, held, holders, laneCoin, readHero, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { spend, type Signer } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const STAKE = 500n;
const PURSE = 1_000n;
const FULL = { low: 0, high: 0xffff_ffff };
const url = stack.arkdUrl;
const appDir = fileURLToPath(new URL("../../", import.meta.url));
const dir = join(evidenceDir, `death-match-keeper-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const manifestFile = join(dir, "manifest.json");
const now = () => BigInt(Math.floor(Date.now() / 1000));
const bytes = (v: unknown) => v as Uint8Array;
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

interface Line { readonly t: string; readonly step?: string; readonly fn?: string; readonly serials?: readonly string[]; readonly arkTxid?: string; readonly refused?: string; readonly passed?: boolean }
type Stepped = Line & { readonly arkTxid: string };
const lines: Line[] = [];
let server: { child: ChildProcess; exited: Promise<void> } | undefined;

let world: World;
let payer: FundedWallet;
const signers = new Map<string, Signer>();
const signerOf = (h: Hero) => signers.get(hex.encode(bytes(h.sheet.ownerKey)))!;
const heroes: Hero[] = [];

after(async () => {
  server?.child.kill();
  await server?.exited;
  record("server refusals", lines.filter((l) => l.step === "keep" && l.refused));
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("setup: a world with its DeathMatch pool, two heroes with purses, a server that has audited it", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: pub, price: 1_000n }],
  });
  world = await openWorld(manifest, deps);
  writeFileSync(manifestFile, serializeManifest(manifest));
  payer = await fundedWallet(20_000);
  for (const h of await hatch([await owner(), await owner()])) heroes.push(await deposited(h));
  const pool = await DM.deathMatchCoins(world);
  record("world", { genesis: manifest.genesis, heroes: heroes.map((h) => h.serial), pool: pool.map((c) => ({ coin: `${c.txid}:${c.vout}`, expiresAt: c.expiresAt })) });
  assert.equal(pool.length, D.POOL_COINS);
  await startServer();
});

test("a staked death match left alone is driven by the server through reveal and run to burial: the loser's HERO burned, its floor at its owner, the stake at the winner's program, the survivor the engine names", async () => {
  const [first, second] = heroes as [Hero, Hero];
  const order = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, first, { stake: STAKE, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n }, signerOf(first));
  const acceptance = await DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, first, second, now() + 600n, signerOf(second));
  const from = lines.length;
  const e = DM.engageDeathMatch(world, first, second, order, acceptance, now() - 2n);
  const { arkTxid } = await spend(world, e.legs, e.spec);
  const pair: D.Pair = [await readHero(world, await coin(url, arkTxid, 0)), await readHero(world, await coin(url, arkTxid, 1))];
  assert.equal(D.challengerOf(pair), 0);
  const want = resolveDeathMatch(
    { genome: bytes(pair[0].sheet.genome), xp: pair[0].state.xp as bigint, terms: D.duelTerms(FULL.low, FULL.high), sessionId: bytes(pair[0].state.sessionId) },
    { genome: bytes(pair[1].sheet.genome), xp: pair[1].state.xp as bigint }, await D.beaconAt(duelRound(pair[0].state.sessionStart as bigint)));
  assert.ok(want.dies !== undefined && want.absorbed);

  const steps: Stepped[] = [];
  for (let next = from; steps.at(-1)?.fn !== "bury";) {
    const [step, n] = await stepOf(first.serial, next);
    steps.push(step);
    next = n;
    assert.ok(steps.length <= 2 + DEATH_MATCH_ROUND_CAP / D.RUN_ROUNDS, `${steps.length} steps`);
  }
  record("steps", { steps, rounds: want.fight.rounds, dies: want.dies });
  assert.deepEqual(steps.map((s) => s.fn), ["reveal", ...Array<string>(Math.ceil(want.fight.rounds / D.RUN_ROUNDS)).fill("run"), "bury"]);

  const ran = steps.at(-2)!.arkTxid, buried = steps.at(-1)!.arkTxid;
  const before = [await readHero(world, await coin(url, ran, 1)), await readHero(world, await coin(url, ran, 2))];
  const lost = before[want.dies]!, won = before[1 - want.dies]!;
  const found = await waitFor("the survivor among the HERO holders", async () => {
    const coins = await holders(url, world.assets.hero);
    return coins.some((c) => c.txid === buried && c.vout === 2 - want.dies) && coins;
  });
  assert.ok(!found.some((c) => held(c, world.assets.hero) === lost.serial), "no unspent coin holds the loser's HERO units");

  const floor = await coin(url, buried, 1 + want.dies);
  assert.equal(floor.script, hex.encode(p2tr(bytes(lost.sheet.ownerProgram))));
  assert.equal(BigInt(floor.value), lost.state.valueFloor);
  assert.deepEqual(floor.assets, []);
  const stake = await coin(url, buried, 3);
  assert.equal(stake.script, hex.encode(p2tr(bytes(won.sheet.ownerProgram))));
  assert.equal(BigInt(stake.value), STAKE);

  const survivor = await readHero(world, await coin(url, buried, 2 - want.dies));
  record("burial", { floor, stake, survivor, lost: lost.serial });
  assert.equal(survivor.serial, won.serial);
  assert.equal(survivor.state.mode, Mode.IDLE);
  assert.deepEqual(survivor.state, K.cleared(won.state));
  assert.deepEqual(survivor.sheet, { ...won.sheet, genome: want.absorbed });
  assert.equal(survivor.coin.value, won.coin.value);
});

async function startServer() {
  const log = join(dir, "server.log");
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: appDir,
    env: { ...process.env, HEROES_MANIFEST: manifestFile, HEROES_DB: join(dir, "offers.db"), PORT: "0", HEROES_TICK_MS: "1000", HEROES_WEB: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server = { child, exited: new Promise((r) => child.once("exit", () => r())) };
  child.stderr!.on("data", (d: Uint8Array) => appendFileSync(log, d));
  createInterface({ input: child.stdout! }).on("line", (line) => {
    appendFileSync(log, line + "\n");
    try {
      lines.push(JSON.parse(line) as Line);
    } catch {}
  });
  await waitFor("the server's audit", async () => lines.some((l) => l.step === "audit" && l.passed) || child.exitCode !== null, 120_000);
  assert.equal(child.exitCode, null, `the server exited; see ${log}`);
}

/** The first spend the server logged for `serial` from line `from` on, and the line after it. */
async function stepOf(serial: bigint, from: number): Promise<[Stepped, number]> {
  const at = () => lines.findIndex((l, i) => i >= from && l.step === "keep" && l.arkTxid !== undefined && l.serials?.includes(String(serial)));
  await waitFor(`the server's step for ${serial}`, async () => at() >= 0, 240_000);
  const i = at();
  return [lines[i] as Stepped, i + 1];
}

async function owner(): Promise<Destination> {
  const priv = schnorr.utils.randomSecretKey();
  const key = schnorr.getPublicKey(priv);
  const program = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
  signers.set(hex.encode(key), keySigner(priv));
  return { key, program, card: await signCard(world.worldId, program, keySigner(priv)) };
}

async function hatch(owners: readonly Destination[]): Promise<Hero[]> {
  let lane = await laneCoin(world, 0n);
  const round = A.nextRound(Number(now()));
  const eggs: Hero[] = [];
  for (const o of owners) {
    const f = A.offerFunding(world, o, 0n);
    const offer = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    const s = A.summon(world, { lane, offer, owner: o, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push(await readHero(world, await coin(url, arkTxid, 0)));
    lane = await coin(url, arkTxid, 1);
  }
  const sig = await D.beaconAt(round);
  const hatched: Hero[] = [];
  for (const egg of eggs) {
    const h = A.hatch(world, egg, sig);
    hatched.push(await readHero(world, await coin(url, (await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return hatched;
}

async function deposited(h: Hero): Promise<Hero> {
  const f = A.purseFunding(world, h, PURSE);
  const fund = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
  const notAfter = now() + 600n;
  const sig = await signerOf(h)(K.depositDigest({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter, amount: PURSE, fund: A.fundOutpoint(world, h, fund) }));
  const d = A.deposit(world, h, { fund, notAfter, sig });
  return readHero(world, await coin(url, (await spend(world, d.legs, d.spec)).arkTxid, 0));
}
