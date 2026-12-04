import { test, after } from "node:test";
import assert from "node:assert/strict";
import { base64, hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress, type Transaction } from "@arkade-os/sdk";
import * as A from "../../src/world/actions.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { CARRIER, serialOf } from "../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, coinsAt, laneCoin, type Coin } from "../../src/world/ledger.ts";
import { SIG, spend } from "../../src/world/tx.ts";
import { openWorld, type Contract, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidence, fundedWallet, saveEvidence, stack, waitFor, type FundedWallet } from "./lib/env.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";

const url = stack.arkdUrl;
const PIN = "the funder's offer runs summon";
const now = () => Math.floor(Date.now() / 1000);
const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());
const record = (arm: string) => (r: object) => {
  evidence[arm] = r;
  saveEvidence();
};

after(() => {
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  setTimeout(() => process.exit(), 5_000);
});

let world: World, laneArt: Compiled, buyer: FundedWallet, owner: Destination;
const at = () => ({ art: laneArt, c: world.lane(0n), fn: "summon" });
const summonWith = async (offer: Coin) => {
  const lane = await laneCoin(world, 0n);
  return { lane, s: A.summon(world, { lane, offer, owner, round: A.nextRound(now()) }) };
};

async function newOffer(): Promise<Coin> {
  const f = A.offerFunding(world, owner, 0n);
  const txid = await buyer.send({ address: f.address, amount: Number(f.amount) });
  const script = hex.encode(world.offer(owner.key, owner.program).pkScript);
  return waitFor(`offer ${txid}`, async () => (await coinsAt(url, [script])).find((c) => c.txid === txid && !c.isSpent), 20_000);
}

test("a. a summon from a fresh offer settles under the operator's weight limit", async () => {
  const arts = { vault: compile("genesis_vault"), lane: compile("mint_lane"), hero: compile("hero"), offer: compile("offer") };
  laneArt = arts.lane;
  const deps = { ...providers(stack), programs: { vault: arts.vault.program, lane: arts.lane.program, hero: arts.hero.program, offer: arts.offer.program } };
  const publisher = await fundedWallet(30_000);
  buyer = await fundedWallet(10_000);
  const publisherKey = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: 86_400, publisher: { key: publisherKey, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: publisherKey, price: 1_000n }],
  });
  world = await openWorld(manifest, deps);
  await audit(world);
  evidence.world = manifest.genesis;
  const program = ArkAddress.decode(await buyer.getAddress()).pkScript.slice(2);
  owner = { key: schnorr.getPublicKey(buyer.privateKey), program, card: await signCard(world.worldId, program, keySigner(buyer.privateKey)) };

  const offer = await newOffer();
  const { lane, s } = await summonWith(offer);
  assert.ok(!A.offerNearFloor(offer, now()) && !A.laneNearFloor(lane, now()), `offer expires at ${offer.expiresAt}, lane at ${lane.expiresAt}`);
  const sent = await spend(world, s.legs, s.spec);
  const egg = await coin(url, sent.arkTxid, 0);
  const { maxTxWeight } = await world.operator.getInfo();
  const bytes = (c: Contract, fn: string) => c.vtxoScript.functionByName(fn)!.arkadeScript!.length;
  const final = weighed(sent.finalArkTx);
  record("freshSummon")({
    arkTxid: sent.arkTxid, request: weighed(sent.request.arkTx), final, maxTxWeight,
    expiresAt: { offer: offer.expiresAt, lane: lane.expiresAt, egg: egg.expiresAt },
    scriptBytes: { laneSummon: bytes(world.lane(0n), "summon"), laneSpawn: bytes(world.lane(0n), "spawn"), offerSummon: bytes(world.offer(owner.key, program), "summon") },
  });
  assert.deepEqual(assetsOf(egg), { [world.assets.hero]: serialOf(0n, 0n) });
  assert.ok(final.weight < Number(maxTxWeight ?? 40_000), `weight ${final.weight}`);
});

test("b. a summon whose input 1 is a plain wallet coin of the offer's value is refused at the lane's pin", async () => {
  const payer = await fundedWallet(Number(world.manifest.lanes[0]!.price + CARRIER));
  const [plain] = await payer.getSpendableVtxos();
  const asCoin = plain && (await coinAt(url, plain.txid, plain.vout));
  assert.ok(plain && asCoin && BigInt(plain.value) === world.manifest.lanes[0]!.price + CARRIER, `wallet coin ${plain?.value}`);
  const { lane, s } = await summonWith(asCoin);
  const leg = s.legs[0]!;
  const unlock = (leg.contract.unlock as Record<string, (a: unknown) => never>).summon!;
  let b = world.client.transaction()
    .from({ txid: lane.txid, vout: lane.vout, value: lane.value, script: lane.script }, unlock({ arkadeScript: leg.args }))
    .fund([{ ...plain, tapLeafScript: plain.forfeitTapLeafScript }])
    .to(s.spec.outputs.map((o) => ({ script: o.script, amount: o.amount })));
  for (const a of s.spec.assets ?? []) b = b.withAsset(a);
  for (const [type, data] of Object.entries(s.spec.packets ?? {})) b = b.withPacket({ type: () => Number(type), serialize: () => data });
  const built = await b.build();
  const signed = await payer.identity.sign(built.arkTx, [1]);
  await refused("plainWalletCoin", world.operator.submitTx(b64(signed), built.checkpoints.map(b64)), at(), PIN, [lane, plain], record("plainWalletCoin"));
});

test("c. a summon whose input 1 is the funder's offer spent through cancel is refused at the lane's pin", async () => {
  const offer = await newOffer();
  const { lane, s } = await summonWith(offer);
  const cancel = { coin: offer, contract: world.offer(owner.key, owner.program), fn: "cancel", args: [SIG], signer: keySigner(buyer.privateKey) };
  await refused("offerThroughCancel", spend(world, [s.legs[0]!, cancel], s.spec), at(), PIN, [lane, offer], record("offerThroughCancel"));
});
