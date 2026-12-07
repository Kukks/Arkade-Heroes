import { hex } from "@scure/base";
import { ArkAddress, ArkNote, RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { BEACON, fetchLatest, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { gen0Genome, hatchSeed } from "../../src/engine/genome.ts";
import * as A from "../../src/world/actions.ts";
import { audit } from "../../src/world/audit.ts";
import { verifyCard, type Destination } from "../../src/world/card.ts";
import { coin, coinsAt, heroesOf, laneCoin, readHero, type Hero } from "../../src/world/ledger.ts";
import { parseManifest } from "../../src/world/manifest.ts";
import { spend } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { destinationOf, newPhrase, openPlayer, storePhrase, storedPhrase, type Player } from "../../src/web/wallet.ts";

const q = new URLSearchParams(location.search);
const net = { operator: q.get("operator")!, explorer: q.get("explorer")!, mainnet: false, renewWindow: Number(q.get("renewWindow")) };
let p: Player, world: World, dest: Destination, egg: Hero;

const show = (h: Hero) => ({
  serial: h.serial.toString(), txid: h.coin.txid, ownerKey: hex.encode(h.sheet.ownerKey as Uint8Array),
  ownerProgram: hex.encode(h.sheet.ownerProgram as Uint8Array), genome: hex.encode(h.sheet.genome as Uint8Array),
  mode: Number(h.state.mode), modeRound: Number(h.state.modeRound),
});

const t = {
  async open() {
    const phrase = storedPhrase() ?? newPhrase();
    storePhrase(phrase);
    p = await openPlayer(phrase, net);
    return { phrase, ...(await t.tuple()) };
  },
  async tuple() {
    const program = ArkAddress.decode(await p.wallet.getAddress()).pkScript.slice(2);
    return { key: hex.encode(await p.wallet.identity.xOnlyPublicKey()), program: hex.encode(program) };
  },
  async redeem(note: string) {
    const n = ArkNote.fromString(note);
    await p.wallet.settle({ inputs: [n as never], outputs: [{ address: await p.wallet.getAddress(), amount: BigInt(n.value) }] });
    return { balance: (await p.wallet.getBalance()).available, ...(await t.tuple()) };
  },
  async world() {
    const m = parseManifest(await (await fetch("/world.json")).json());
    world = await openWorld(m, { operator: new RestArkProvider(m.operator), indexer: new RestIndexerProvider(m.operator) });
    await audit(world);
    return { worldId: hex.encode(world.worldId) };
  },
  async fund() {
    dest = await destinationOf(world.worldId, p);
    if (!verifyCard(world.worldId, dest)) throw new Error("the card does not verify under xOnlyPublicKey()");
    const f = A.offerFunding(world, p, 0n);
    const txid = await p.wallet.send({ address: f.address, amount: Number(f.amount) });
    return { txid, amount: Number(f.amount), ...(await t.tuple()) };
  },
  async summon(txid: string) {
    const listed = async () => (await coinsAt(world.manifest.operator, [hex.encode(world.offer(p.key, p.program).pkScript)])).find((c) => c.txid === txid && !c.isSpent);
    let offer = await listed();
    for (const end = Date.now() + 20_000; !offer && Date.now() < end; offer = await listed()) await new Promise((r) => setTimeout(r, 500));
    if (!offer) throw new Error(`offer ${txid} not listed`);
    const latest = await fetchLatest();
    const round = A.nextRound(timeOfRound(latest.round, BEACON));
    const s = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: dest, round });
    const sent = await spend(world, s.legs, s.spec);
    egg = await readHero(world, await coin(world.manifest.operator, sent.arkTxid, 0));
    return { latest: latest.round, round, summon: sent.arkTxid, egg: show(egg) };
  },
  async hatch() {
    const round = Number(egg.state.modeRound);
    await new Promise((r) => setTimeout(r, Math.max(0, (timeOfRound(round, BEACON) + 2) * 1000 - Date.now())));
    const sig = hex.decode((await fetchRound(round)).signature);
    const s = A.hatch(world, egg, sig);
    const sent = await spend(world, s.legs, s.spec);
    const hero = await readHero(world, await coin(world.manifest.operator, sent.arkTxid, 0));
    return { hatch: sent.arkTxid, hero: show(hero), derived: hex.encode(gen0Genome(hatchSeed(sig, hero.serial))) };
  },
  async mine() {
    return (await heroesOf(world, p.key)).map(show);
  },
};
Object.assign(window, { t });
document.getElementById("out")!.textContent = "ready";
