import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { ArkAddress, arkade } from "@arkade-os/sdk";
import { Mode, Sheet, State, decode, encode } from "@arkade/packet-state";
import riggedArtifact from "../artifacts/rigged.json" with { type: "json" };
import death from "../vm/testdata/death.json" with { type: "json" };
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinAt, held, holders, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { openWorld, type Contract, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, stack, waitFor } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const HERO_SATS = 800n;
const STAKE = 200n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `death-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;
let heroArt: Compiled;
let rigged: Contract;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("a hero dies in a pair session step and its partner absorbs its genome", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const ownerA = key(), ownerB = key();
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: ownerA.pub, price: 10_000n };
  const genesis = await issueGenesis(deps, publisher, pub, [plan, plan]);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, pub, [plan, plan], RENEW_WINDOW, { trophy, stockWindow: RENEW_WINDOW + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(join(evidenceDir, `death-world-${runId}.json`), serializeManifest(manifest));
  heroArt = compile("hero");
  assert.ok(arkade.isCompilerArtifact(riggedArtifact));
  rigged = world.client.contract(arkade.programFromArtifact(riggedArtifact), {});
  const bound = bindVault(world, await coin(url, genesis, 1), rigged.pkScript, keySigner(publisher.privateKey));
  const reserve = await coin(url, (await spend(world, bound.legs, bound.spec)).arkTxid, 0);

  const payer = await fundedWallet(10_000);
  const moduleCoin = await coin(url, await payer.send({ address: rigged.address, amount: 2_000 }), 0);
  const payerProgram = ArkAddress.decode(await payer.getAddress()).pkScript.slice(2);
  const [survivorGenome, deadGenome] = [death.survivor, death.dead].map((h) => decode(Sheet, hex.decode(h)).genome as Uint8Array);
  const [a, b] = await mint(reserve, [
    { key: ownerA.pub, program: ownerA.pub, genome: survivorGenome! },
    { key: ownerB.pub, program: payerProgram, genome: deadGenome! },
  ]);
  assert.ok(a && b);
  record("scripts", Object.fromEntries(["obey", "obeyDeath", "obeyAbsorb"].map((fn) => {
    const script = world.hero(a.serial).vtxoScript.functionByName(fn)?.arkadeScript;
    assert.ok(script, fn);
    return [fn, script.length];
  })));

  const terms: K.SessionTerms = { module: rigged.pkScript.slice(2), stake: STAKE, death: 1n, energy: 2n, length: 600n, terms: ownerA.pub };
  const nonce = (a.state.sessionNonce as bigint) + 1n;
  const expiry = now() + 3600n;
  const orderDigest = K.orderDigest({ ...terms, worldId: world.worldId, serial: a.serial, epoch: a.state.epoch as bigint, nonce, expiry });
  const acceptSig = schnorr.sign(K.acceptDigest({
    worldId: world.worldId, serial: b.serial, seq: b.state.seq as bigint, orderDigest, acceptTerms: ownerB.pub,
    ordererSheet: a.sheet, ordererState: a.state, acceptNotAfter: expiry,
  }), ownerB.priv);
  // The operator's clock can trail this one by under a second; t of this very second is then in its future.
  const engage = A.engage(world, a, b, {
    ...terms, t: now() - 2n, nonce, expiry, orderSig: schnorr.sign(orderDigest, ownerA.priv), acceptTerms: ownerB.pub, acceptNotAfter: expiry, acceptSig,
  });
  const engaged = (await spend(world, engage.legs, engage.spec)).arkTxid;
  const [sa, sb] = await Promise.all([0, 1].map(async (vout) => readHero(world, await coin(url, engaged, vout))));
  assert.ok(sa && sb);
  assert.equal(sa.state.sessionFlags, 1n);
  assert.equal(sb.state.sessionFlags, 1n);
  record("engage", { arkTxid: engaged, a: sa.serial, b: sb.serial });
  await waitFor("the dying hero among the HERO holders", async () =>
    (await holders(url, world.assets.hero)).some((c) => held(c, world.assets.hero) === sb.serial));

  const floor = sb.state.valueFloor as bigint;
  const absorbed = K.absorbed(sa.sheet, sb.sheet, hex.decode(death.seed), death.chance);
  const step = A.moduleStep(world, { coin: moduleCoin, contract: rigged, fn: "step" },
    { outputs: [{ script: rigged.pkScript, amount: BigInt(moduleCoin.value) + BigInt(sb.coin.value) - floor }] },
    [{ hero: sb, fn: "obeyDeath", amount: floor }, { hero: sa, fn: "obeyAbsorb", sheet: absorbed, clear: true }]);
  const kept = { ...step, spec: { ...step.spec, assets: step.spec.assets!.map((g) =>
    g.assetId === world.assets.hero ? { ...g, outputs: [...g.outputs, { vout: 0, amount: sb.serial }] } : g) } };
  await expectRefused("dying hero's units kept", kept, 1, "dying hero burned");

  const sent = await spend(world, step.legs, step.spec);
  record("death step", { arkTxid: sent.arkTxid, size: weighed(sent.finalArkTx) });
  const [paid, next] = await Promise.all([1, 2].map((vout) => coin(url, sent.arkTxid, vout)));
  assert.ok(paid && next);
  assert.equal((await coinAt(url, sb.coin.txid, sb.coin.vout))?.isSpent, true);
  const heroCoins = await waitFor("the survivor among the HERO holders", async () => {
    const found = await holders(url, world.assets.hero);
    return found.some((c) => c.txid === next.txid && c.vout === next.vout) && found;
  });
  record("hero holders", heroCoins.map((c) => ({ outpoint: `${c.txid}:${c.vout}`, held: held(c, world.assets.hero) })));
  assert.ok(!heroCoins.some((c) => held(c, world.assets.hero) === sb.serial), "no unspent coin holds the dead hero's units");

  record("payout", paid);
  assert.equal(paid.script, hex.encode(p2tr(payerProgram)));
  assert.equal(BigInt(paid.value), floor);
  assert.deepEqual(paid.assets, []);
  await waitFor("the payout in its owner's wallet", async () => (await payer.getVtxos()).some((v) => v.txid === sent.arkTxid && v.vout === 1));

  const survivor = await readHero(world, next);
  record("survivor", survivor);
  assert.deepEqual(survivor.sheet, absorbed);
  assert.notDeepEqual(survivor.sheet.genome, sa.sheet.genome);
  assert.deepEqual(survivor.state, K.cleared(sa.state));
});

const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};

async function mint(reserve: Coin, heroes: readonly { key: Uint8Array; program: Uint8Array; genome: Uint8Array }[]): Promise<Hero[]> {
  const ids = world.assets;
  const serials = heroes.map((_h, i) => K.serialOf(1n, BigInt(i)));
  const { arkTxid } = await spend(world, [{ coin: reserve, contract: rigged, fn: "step" }], {
    outputs: [
      ...serials.map((serial) => ({ script: world.heroScript(serial), amount: HERO_SATS })),
      { script: rigged.pkScript, amount: BigInt(reserve.value) - HERO_SATS * BigInt(serials.length) },
    ],
    assets: [
      { assetId: ids.hero, inputs: [], outputs: serials.map((amount, vout) => ({ vout, amount })) },
      ...[ids.heroCtrl, ids.seq, ids.gen0].map((assetId) => ({
        assetId, inputs: [{ vin: 0, amount: held(reserve, assetId) }], outputs: [{ vout: serials.length, amount: held(reserve, assetId) }],
      })),
    ],
    packets: {
      [Sheet.type]: concatBytes(...heroes.map((h, i) => encode(Sheet, { ...K.eggSheet(serials[i]!, h.key, h.program), genome: h.genome }))),
      [State.type]: concatBytes(...serials.map((serial) => encode(State, { ...K.eggState(serial, 0n), mode: Mode.IDLE }))),
    },
  });
  record("mint", { arkTxid, serials });
  return Promise.all(serials.map(async (_s, vout) => readHero(world, await coin(url, arkTxid, vout))));
}

const expectRefused = (name: string, s: A.Spend, vin: number, expect: string) => {
  const leg = s.legs[vin]!;
  return refused(name, spend(world, s.legs, s.spec), { art: heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};
