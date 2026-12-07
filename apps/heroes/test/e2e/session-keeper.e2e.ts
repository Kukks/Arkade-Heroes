import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { fetchRound } from "../../src/beacon.ts";
import { Mode, Roll, encode } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { duelRound, resolveDuel } from "../../src/engine/duel.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as D from "../../src/world/duel.ts";
import { STOCK, bindVault, fundStock, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, laneCoin, packetsOf, readHero, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest, type Manifest } from "../../src/world/manifest.ts";
import { MARGIN } from "../../src/world/sessions.ts";
import { spend, type Signer } from "../../src/world/tx.ts";
import * as W from "../../src/world/wilds.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const STAKE = 1_000n;
const FULL = { low: 0, high: 0xffff_ffff };
const url = stack.arkdUrl;
const appDir = fileURLToPath(new URL("../../", import.meta.url));
const dir = join(evidenceDir, `session-keeper-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const manifestFile = join(dir, "manifest.json");
const now = () => BigInt(Math.floor(Date.now() / 1000));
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

let manifest: Manifest;
let world: World;
let payer: FundedWallet, stocker: FundedWallet;
const signers = new Map<string, Signer>();
const signerOf = (h: Hero) => signers.get(hex.encode(h.sheet.ownerKey as Uint8Array))!;
const heroes: Hero[] = [];

after(async () => {
  server?.child.kill();
  await server?.exited;
  record("server refusals", lines.filter((l) => l.step === "keep" && l.refused));
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("setup: a world with a Duel pool and no Wilds stock, two heroes, a server that has audited it", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  stocker = await fundedWallet(30_000);
  payer = await fundedWallet(60_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: pub, price: 1_000n };
  const genesis = await issueGenesis(deps, publisher, pub, [plan]);
  const trophy = await issueTrophy(url, stocker, STOCK.trophy * BigInt(STOCK.coins));
  manifest = await planManifest(deps, url, genesis, pub, [plan], RENEW_WINDOW, { trophy, stockWindow: RENEW_WINDOW + 2 * W.MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(manifestFile, serializeManifest(manifest));
  const bind = bindVault(world, await coin(url, genesis, 0), world.lane(0n).pkScript, keySigner(publisher.privateKey));
  await coin(url, (await spend(world, bind.legs, bind.spec)).arkTxid, 0);
  const pool = { address: world.duel.address, amount: Number(D.POOL_SATS) };
  const poolTx = await payer.send(pool, pool);
  for (const vout of [0, 1]) await coin(url, poolTx, vout);
  heroes.push(...(await hatch([await owner(), await owner()])));
  assert.deepEqual(await W.stockCoins(world), []);
  record("world", { genesis, trophy, heroes: heroes.map((h) => h.serial) });
  await startServer();
});

test("a hunt no stock coin can settle is aborted by the server after its deadline; value, sheet and assets unchanged", async () => {
  const from = lines.length;
  const t = now();
  const e = await W.enterHunt(world, heroes[0]!, { element: 3, depth: 0, length: 20n, t, notAfter: t + 300n, sign: signerOf(heroes[0]!) });
  const active = await readHero(world, await coin(url, (await spend(world, e.legs, e.spec)).arkTxid, 0));
  assert.equal(active.state.mode, Mode.SESSION);
  const [step] = await stepOf(active.serial, from);
  const deadline = Number(active.state.sessionExpiry as bigint);
  record("abort", { step, deadline });
  assert.equal(step.fn, "abort");
  assert.ok(Date.parse(step.t) / 1000 >= deadline + MARGIN, `aborted at ${step.t}, deadline ${deadline}`);
  const idle = await readHero(world, await coin(url, step.arkTxid, 0));
  assert.deepEqual(idle.state, K.cleared(active.state));
  assert.deepEqual(idle.sheet, active.sheet);
  assert.equal(idle.coin.value, active.coin.value);
  assert.deepEqual(assetsOf(idle.coin), assetsOf(active.coin));
  heroes[0] = idle;
});

test("a hunt left alone is settled by the server after its round with the engine's outcome, the loot paid on a win", async () => {
  await fundStock(world, stocker, STOCK);
  const hunts: { won: boolean; reward: bigint; arkTxid: string }[] = [];
  for (let i = 0; i < 6 && !hunts.some((h) => h.won); i++) {
    const from = lines.length;
    const t = now();
    const e = await W.enterHunt(world, heroes[0]!, { element: i % W.ELEMENTS, depth: 0, length: 600n, t, notAfter: t + 300n, sign: signerOf(heroes[0]!) });
    const hunter = await W.readHunter(world, await coin(url, (await spend(world, e.legs, e.spec)).arkTxid, 0));
    const [step] = await stepOf(hunter.serial, from);
    assert.equal(step.fn, "hunt");
    const p = W.resolveHunt(hunter, hex.decode((await fetchRound(W.huntRound(hunter.state.sessionStart as bigint))).signature));
    assert.equal(hex.encode((await packetsOf(url, step.arkTxid))[Roll.type]!), hex.encode(encode(Roll, p.outcome)));
    const hero = await readHero(world, await coin(url, step.arkTxid, 1));
    assert.deepEqual(hero.state, K.cleared(hunter.state));
    if (p.won) {
      const loot = await coin(url, step.arkTxid, 2);
      assert.equal(loot.script, hex.encode(p2tr(hunter.sheet.ownerProgram as Uint8Array)));
      assert.equal(BigInt(loot.value), K.CARRIER);
      assert.deepEqual(assetsOf(loot), { [manifest.wilds.trophy]: p.reward });
    } else assert.equal(await coinAt(url, step.arkTxid, 2), undefined);
    hunts.push({ won: p.won, reward: p.reward, arkTxid: step.arkTxid });
    record("hunts", hunts);
    heroes[0] = hero;
  }
  assert.ok(hunts.some((h) => h.won), `no win in ${hunts.length} hunts`);
});

test("a staked duel left alone is driven by the server through reveal and run, the stake paid to resolveDuel's winner", async () => {
  const [first, second] = [await deposited(heroes[0]!, 2n * STAKE), await deposited(heroes[1]!, 2n * STAKE)];
  const order = await D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, first, { stake: STAKE, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n }, signerOf(first));
  const acceptance = await D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, first, second, now() + 600n, signerOf(second));
  const from = lines.length;
  const e = D.engageDuel(world, first, second, order, acceptance, now() - 1n);
  const { arkTxid } = await spend(world, e.legs, e.spec);
  const pair = [await readHero(world, await coin(url, arkTxid, 0)), await readHero(world, await coin(url, arkTxid, 1))] as const;
  const c = D.challengerOf(pair);
  const [challenger, acceptor] = [pair[c], pair[1 - c]!];
  const want = resolveDuel(
    { genome: challenger.sheet.genome as Uint8Array, xp: challenger.state.xp as bigint, terms: D.duelTerms(FULL.low, FULL.high), sessionId: challenger.state.sessionId as Uint8Array },
    { genome: acceptor.sheet.genome as Uint8Array, xp: acceptor.state.xp as bigint }, await D.beaconAt(duelRound(challenger.state.sessionStart as bigint)), world.manifest.duel.roundCap);
  const winner = want.winner === 0 ? challenger : acceptor;
  const steps: Stepped[] = [];
  for (let next = from, over = false; !over;) {
    const [step, n] = await stepOf(first.serial, next);
    steps.push(step);
    next = n;
    over = (await readHero(world, await coin(url, step.arkTxid, 1))).state.mode === Mode.IDLE;
    assert.ok(steps.length <= 1 + world.manifest.duel.roundCap / D.RUN_ROUNDS, `${steps.length} steps`);
  }
  record("duel", { steps, rounds: want.fight.rounds, winner: winner.serial });
  assert.deepEqual(steps.map((s) => s.fn), ["reveal", ...Array<string>(Math.ceil(want.fight.rounds / D.RUN_ROUNDS)).fill("run")]);
  const last = steps.at(-1)!.arkTxid;
  for (const [i, h] of pair.entries()) {
    const out = await readHero(world, await coin(url, last, i + 1));
    assert.deepEqual(out.state, K.cleared(h.state));
    assert.equal(BigInt(out.coin.value), BigInt(h.coin.value) - (h === winner ? 0n : STAKE));
  }
  const paid = await coin(url, last, 3);
  assert.equal(paid.script, hex.encode(p2tr(winner.sheet.ownerProgram as Uint8Array)));
  assert.equal(BigInt(paid.value), STAKE);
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

async function deposited(h: Hero, amount: bigint): Promise<Hero> {
  const f = A.purseFunding(world, h, amount);
  const fund = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
  const notAfter = now() + 600n;
  const sig = await signerOf(h)(K.depositDigest({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter, amount, fund: A.fundOutpoint(world, h, fund) }));
  const d = A.deposit(world, h, { fund, notAfter, sig });
  return readHero(world, await coin(url, (await spend(world, d.legs, d.spec)).arkTxid, 0));
}
