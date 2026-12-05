import { hex } from "@scure/base";
import { ArkNote } from "@arkade-os/sdk";
import { EVMNET, fetchLatest, fetchRound, timeOfRound } from "@arkade/beacon";
import { Grace } from "@arkade/keeper";
import { Mode } from "@arkade/packet-state";
import {
  cancelOffer, dueForRenewal, hatch, laneNearFloor, nextRound, offerFunding, offerNearFloor, renewHero, summon, transfer, transferDigest, type Spend,
} from "../world/actions.ts";
import { UNCHECKED, isStray, runningCheck, type ClosedLanes, type Live } from "../world/audit.ts";
import type { Destination } from "../world/card.ts";
import { heroBySerial } from "../world/heroes.ts";
import { CARRIER } from "../world/kernel.ts";
import { coin, coinAt, coinsAt, held, heroesOf, holders, laneCoin, type Coin, type Hero } from "../world/ledger.ts";
import { finishPending } from "../world/pending.ts";
import { coinLists, look, nextStep, withBeacon, withPartner } from "../world/sessions.ts";
import { renewInBatch, spend, type Signer } from "../world/tx.ts";
import type { Lane } from "../world/manifest.ts";
import type { World } from "../world/world.ts";
import { OfferRegistration } from "./coordination.ts";
import { concession } from "./duels.ts";
import { finishForges } from "./forges.ts";
import { HeroRenewals } from "./hero-renewal.ts";
import { MarketLedger } from "./market.ts";
import { moveChoice, type MoveLane, type MoveSource } from "./move.ts";
import { plain, startupReason } from "./plain.ts";
import type { PinnedExecutor, Player } from "./wallet.ts";

export interface Snapshot {
  readonly heroes: readonly Hero[];
  readonly offers: readonly Coin[];
  readonly balance: number | null;
  readonly recoverable: number;
  readonly loaded: boolean;
  /** Set while the last refresh failed; heroes and offers are the last good read. */
  readonly refreshError: string | null;
  /** Payments to the offer address the indexer has not listed yet. */
  readonly unlisted: readonly string[];
  /** Why a hero's hatch or renewal last failed, by serial. */
  readonly problems: ReadonlyMap<bigint, string>;
  /** The audit's sentence once two refreshes running found a control unit out of place; nothing that pays the world goes out until a live check passes. */
  readonly halted: string | null;
  readonly moves?: { readonly sources: readonly MoveSource[]; readonly lanes: readonly MoveLane[]; readonly error?: string };
}

export const POLL_MS = 3_000;
const STALE_OFFER = "This payment is too close to expiring to summon with. Take your sats back, then pay again.";
export const NO_LANE = "Every lane of this world is closed, so no hero can be summoned. Your heroes play on.";
export const NO_BREED = "Every lane of this world is closed, so no egg can be bred. Your heroes play on.";
export const LANE_BUSY = "No lane of this world can take a payment just now. Try again shortly.";
const MAX_TRIES = 4;
const BEACON_DELAY = 2;
const RETRY_MS = 30_000, RETRY_MAX_MS = 600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const nowSeconds = () => Math.floor(Date.now() / 1000);
export const isEgg = (h: Hero) => h.state.mode === Mode.EGG;
export const roundOf = (h: Hero) => Number(h.state.modeRound);
export const dueAt = (round: number) => timeOfRound(round, EVMNET);
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;
const bySerial = (a: Hero, b: Hero) => (a.serial < b.serial ? -1 : 1);

/** Everything the player has in flight is read back from the ledger on each tick and finished from there. */
export class Game {
  readonly market: MarketLedger;
  private live: Live;
  private strays = 0;
  private snap: Snapshot = { heroes: [], offers: [], balance: null, recoverable: 0, loaded: false, refreshError: null, unlisted: [], problems: new Map(), halted: null };
  private readonly listeners = new Set<() => void>();
  private readonly tries = new Map<string, number>();
  private readonly renewing = new Set<string>();
  private readonly hatchProblems = new Map<bigint, string>();
  private readonly sessionProblems = new Map<bigint, string>();
  private readonly renewals = new Map<bigint, { problem: string; failures: number; next: number }>();
  private batch = renewInBatch;
  private readHeroes = () => heroesOf(this.world, this.player.key);
  private read: readonly Hero[] = [];
  private kept = new Set<bigint>();
  private readonly grace = new Grace();
  private readonly registration: OfferRegistration;
  private readonly heroRenewals: HeroRenewals | undefined;
  private readonly nextCheck: (hints: readonly string[]) => Promise<Live>;
  private ticking: Promise<void> | null = null;
  private readingMoves: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  /** `unaudited` opens the world for the player's own sats alone: its audit failed, so nothing that pays the world goes out until a reload passes it. */
  constructor(readonly world: World, readonly player: Player, readonly dest: Destination, private readonly server: Promise<boolean>,
    live: Live = UNCHECKED, private readonly unaudited = false, executor?: PinnedExecutor) {
    if (!world.manifest.lanes.length) throw new Error("the world has no lane");
    this.live = live;
    this.registration = new OfferRegistration(server, dest);
    this.heroRenewals = executor && new HeroRenewals(world, player, unaudited ? { fault: "This world has not passed its audit" } : executor, () => this.set({}));
    this.market = new MarketLedger(world, player, dest);
    this.nextCheck = runningCheck(world);
  }

  /** The lanes the latest live check found closed. */
  get closed(): ClosedLanes { return this.live.closed; }
  /** The lanes the latest live check found busy: no summon goes to them, and they take payments again shortly. */
  get busy(): ClosedLanes { return this.live.busy; }
  /** The Forge coins (`txid:vout`) the latest live check found closed for forging. */
  get closedForge(): ReadonlySet<string> { return this.live.closedForge; }
  /** The first lane neither closed nor busy, which the page summons on; none when no lane is free, the page is halted or the world is unaudited. */
  get lane(): Lane | undefined { return this.free(); }
  /** The first busy lane, none on a halted page or an unaudited world: a page keeps its form for it while the lane's own spend is in flight. */
  get busyLane(): Lane | undefined {
    return this.snap.halted || this.unaudited ? undefined : this.world.manifest.lanes.find((l) => this.live.busy.has(l.id));
  }
  /** What to say while no lane is free: `closed` once every lane of this world is closed, else that none takes a payment just now. */
  noLane(closed: string): string {
    return this.world.manifest.lanes.every((l) => this.live.closed.has(l.id)) ? closed : LANE_BUSY;
  }
  get cost(): bigint | undefined { return this.lane && this.lane.price + CARRIER; }

  /** The first lane of `value`, or of any price when none is given, that a summon can go to now. */
  private free(value?: bigint): Lane | undefined {
    if (this.snap.halted || this.unaudited) return undefined;
    return this.world.manifest.lanes.find((l) =>
      (value === undefined || l.price + CARRIER === value) && !this.live.closed.has(l.id) && !this.live.busy.has(l.id));
  }

  /** A lane of this price is not closed, so a summon takes a payment of it once that lane is free. */
  private takes = (value: bigint) =>
    !this.snap.halted && !this.unaudited && this.world.manifest.lanes.some((l) => l.price + CARRIER === value && !this.live.closed.has(l.id));

  /** The lane a 410 named, while the page's own check has it closed too; undefined otherwise, when the page keeps the offer. */
  private refusedLane = (offer: string): bigint | undefined => {
    const lane = this.registration.closedLane(offer);
    return lane !== undefined && this.live.closed.has(lane) ? lane : undefined;
  };

  get snapshot() { return this.snap; }
  heroRenewal(hero: Hero) { return this.heroRenewals?.state(hero); }
  async enableHeroRenewal(serial: bigint) {
    const hero = !this.snap.refreshError && this.read.find((h) => h.serial === serial);
    if (hero) await this.heroRenewals?.enable(hero);
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  private set(s: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...s };
    for (const fn of this.listeners) fn();
  }

  start() {
    if (this.timer === undefined) this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** An offer a lane can take: exactly a lane's price + carrier, not too near expiry, not given up on. A 410 closes no lane here; the page's own check does. */
  summonable = (c: Coin) => this.takes(BigInt(c.value)) && !offerNearFloor(c, nowSeconds()) && !this.registration.tooNear(outpoint(c))
    && (this.tries.get(outpoint(c)) ?? 0) < MAX_TRIES;

  offerAcknowledged = (offer: Coin) =>
    this.takes(BigInt(offer.value)) && !offerNearFloor(offer, nowSeconds()) && this.registration.acknowledged(outpoint(offer));

  /** What to tell the player about an offer no summon will take, for its lane or its age; null otherwise. */
  offerNotice = (offer: Coin): string | null => {
    const refused = this.refusedLane(outpoint(offer));
    const shut = (l: Lane) => this.live.closed.has(l.id) || l.id === refused;
    // A server summons an offer on any open lane of its price, so it is given up on only when every such lane is closed.
    const its = this.world.manifest.lanes.filter((l) => l.price + CARRIER === BigInt(offer.value) || l.id === refused);
    if (its.length && its.every(shut)) {
      return this.world.manifest.lanes.every(shut) ? NO_LANE : `The ${its[0]!.price.toLocaleString("en-US")} sat lane is closed and no open lane takes this payment, so take your sats back.`;
    }
    return this.takes(BigInt(offer.value)) && (offerNearFloor(offer, nowSeconds()) || this.registration.tooNear(outpoint(offer))) ? STALE_OFFER : null;
  };

  /** A payment or a summon is under way, so the page offers no second payment. */
  inFlight = (s: Snapshot) => s.unlisted.length > 0 || s.heroes.some(isEgg) || s.offers.some((c) => this.summonable(c) || this.offerAcknowledged(c));

  private problems = (): Snapshot["problems"] =>
    new Map([...this.hatchProblems, ...this.sessionProblems, ...[...this.renewals].map(([serial, r]) => [serial, r.problem] as const)]);

  private async registerOffer(offer: Coin) {
    const lane = this.lane;
    if (lane && !offer.isSpent && await this.registration.register(outpoint(offer), lane.id)) this.set({});
  }

  private async inputsClaimed(inputs: readonly Pick<Coin, "txid" | "vout">[]) {
    const url = this.world.manifest.operator;
    const coins = await Promise.all(inputs.map((c) => coinAt(url, c.txid, c.vout).catch(() => undefined)));
    return coins.some((c) => c?.isSpent || c?.arkTxId);
  }

  tick(): Promise<void> {
    this.ticking ??= this.advance().finally(() => { this.ticking = null; });
    return this.ticking;
  }

  async refresh() {
    this.refreshMoves();
    const url = this.world.manifest.operator;
    const offerScript = hex.encode(this.world.offer(this.player.key, this.player.program).pkScript);
    try {
      const [heroes, listed, balance] = await Promise.all([
        this.readHeroes(),
        coinsAt(url, [offerScript]),
        this.player.wallet.getBalance(),
        this.check(),
      ]);
      // The indexer can list neither a spent hero coin nor the coin it moved to for a moment: a hero one read lacks is shown for that read, and nothing acts on it.
      this.read = heroes.sort(bySerial);
      const kept = this.snap.heroes.filter((h) => !this.kept.has(h.serial) && !heroes.some((x) => x.serial === h.serial));
      this.kept = new Set(kept.map((h) => h.serial));
      for (const s of this.hatchProblems.keys()) if (!heroes.some((h) => h.serial === s && isEgg(h))) this.hatchProblems.delete(s);
      for (const s of this.renewals.keys()) {
        if (!heroes.some((h) => h.serial === s && dueForRenewal(this.world, h.coin, nowSeconds()))) this.renewals.delete(s);
      }
      this.set({
        heroes: [...heroes, ...kept].sort(bySerial), offers: listed.filter((c) => !c.isSpent), balance: balance.available, recoverable: balance.recoverable,
        // A spent listing counts: a summon may take the offer before a refresh ever sees it unspent.
        unlisted: this.snap.unlisted.filter((txid) => !listed.some((c) => c.txid === txid)),
        problems: this.problems(), loaded: true, refreshError: null,
      });
      this.heroRenewals?.reconcile(this.read);
      return true;
    } catch (e) {
      this.set({ refreshError: plain("Could not refresh", e) });
      return false;
    }
  }

  private async moveLanes(): Promise<MoveLane[]> {
    const { manifest, assets } = this.world;
    const coins = await holders(manifest.operator, assets.heroCtrl);
    return manifest.lanes.filter((lane) => lane.source).map((lane) => {
      const coin = !this.live.closed.has(lane.id) && coins.find((c) => c.script === lane.script && !c.isSpent && !c.isSwept && held(c, assets.heroCtrl) === 1n);
      return coin ? { lane, coin } : { lane };
    });
  }

  private refreshMoves() {
    if (this.unaudited || !this.world.sources?.length || this.readingMoves) return;
    const sources = this.world.sources.map(async (source): Promise<MoveSource> => {
      try {
        const heroes = await heroesOf(source, this.player.key);
        return { source, heroes: heroes.sort(bySerial), ...(heroes.skipped.length && { error: "Some records in this source could not be read." }) };
      } catch (e) {
        return { source, heroes: [], error: plain("Could not read the source world", e) };
      }
    });
    const lanes = this.moveLanes().then(
      (lanes) => ({ lanes }),
      (e: unknown) => ({ lanes: this.world.manifest.lanes.filter((lane) => lane.source).map((lane) => ({ lane })), error: plain("Could not read the receiving lanes", e) }),
    );
    this.readingMoves = Promise.all([Promise.all(sources), lanes]).then(([sources, receiving]) => {
      this.set({ moves: { sources, ...receiving } });
    }).finally(() => { this.readingMoves = null; });
  }

  get movesPaused() { return this.unaudited || this.snap.halted !== null; }

  async prepareMove(source: World, serial: bigint) {
    if (this.movesPaused || !this.world.sources.includes(source)) return "This world cannot receive heroes right now.";
    const [hero, lanes] = await Promise.all([heroBySerial(source, serial), this.moveLanes()]);
    if (!hero || hex.encode(hero.sheet.ownerKey as Uint8Array) !== hex.encode(this.player.key)) return "This hero is no longer in your wallet.";
    const choice = moveChoice(source, hero, lanes, nowSeconds());
    return typeof choice === "string" ? choice : { hero, ...choice };
  }

  /** The live check: a unit it cannot locate, mid-spend or unread, changes nothing until three checks running cannot; one out of place on two checks running halts the page until a check passes. */
  private async check() {
    if (this.unaudited) return;
    try {
      this.live = await this.nextCheck(this.live.seen);
      this.strays = 0;
      if (this.snap.halted) this.set({ halted: null });
    } catch (e) {
      if (isStray(e) && ++this.strays >= 2 && !this.snap.halted) this.set({ halted: startupReason(e) });
    }
  }

  private async advance() {
    // An unaudited world reads the ledger for the player's balance and payments in flight, and sends nothing of its own.
    if (this.unaudited) return void (await this.refresh());
    await finishPending(this.world, this.grace).catch(() => undefined);
    await finishForges(this.world).catch(() => undefined);
    const refreshed = await this.refresh();
    void this.market.advance(this.read);
    if (!refreshed) return;
    for (const offer of this.snap.offers) void this.registerOffer(offer);
    const coordinated = await this.server;
    let moved = false;
    for (const offer of this.snap.offers.filter(this.summonable)) {
      let inputs: readonly Pick<Coin, "txid" | "vout">[] = [offer];
      try {
        const s = await this.summonSpend(offer);
        if (!s) continue;
        inputs = s.legs.map(({ coin }) => coin);
        if (!coordinated || !(await this.inputsClaimed(inputs))) await this.submit(s);
        moved = true;
      } catch {
        if (coordinated && await this.inputsClaimed(inputs)) {
          moved = true;
          continue;
        }
        this.tries.set(outpoint(offer), (this.tries.get(outpoint(offer)) ?? 0) + 1);
      }
    }
    for (const egg of this.read.filter(isEgg)) {
      if (nowSeconds() < dueAt(roundOf(egg)) + BEACON_DELAY) continue;
      try {
        const sig = hex.decode((await fetchRound(roundOf(egg))).signature);
        if (!coordinated || !(await this.inputsClaimed([egg.coin]))) await this.submit(hatch(this.world, egg, sig));
        moved = true;
        this.hatchProblems.delete(egg.serial);
      } catch (e) {
        if (coordinated && await this.inputsClaimed([egg.coin])) {
          moved = true;
          this.hatchProblems.delete(egg.serial);
        } else this.hatchProblems.set(egg.serial, plain("Could not hatch yet", e));
      }
    }
    if (await this.keepSessions(coordinated)) moved = true;
    this.set({ problems: this.problems() });
    for (const h of this.read) {
      const at = outpoint(h.coin);
      if (h.state.mode === Mode.SESSION || this.renewing.has(at) || Date.now() < (this.renewals.get(h.serial)?.next ?? 0)
        || !dueForRenewal(this.world, h.coin, nowSeconds())) continue;
      this.renewing.add(at);
      void this.renew(h).finally(() => this.renewing.delete(at));
    }
    if (moved) await this.refresh();
  }

  private async renew(h: Hero) {
    try {
      const r = renewHero(this.world, h, this.player.sign);
      const done = await this.batch(this.world, r.legs, r.packets);
      if (done.error !== undefined) throw new Error(done.error);
      this.renewals.delete(h.serial);
    } catch (e) {
      const failures = (this.renewals.get(h.serial)?.failures ?? 0) + 1;
      const next = Date.now() + Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS);
      this.renewals.set(h.serial, { problem: plain("Could not renew", e), failures, next });
    }
    this.set({ problems: this.problems() });
  }

  /** Takes the next keyless step of each session this player's heroes are in; true when one went out or someone else's had. */
  private async keepSessions(coordinated: boolean): Promise<boolean> {
    const mine = this.read.filter((h) => h.state.mode === Mode.SESSION);
    for (const s of this.sessionProblems.keys()) if (!mine.some((h) => h.serial === s)) this.sessionProblems.delete(s);
    const coins = coinLists(this.world), done = new Set<bigint>();
    let moved = false;
    for (const h of mine) {
      if (done.has(h.serial)) continue;
      let heroes = [h];
      try {
        heroes = await withPartner(this.world, h, (s) => mine.find((x) => x.serial === s));
        for (const x of heroes) done.add(x.serial);
        const now = nowSeconds();
        const seen = await look(this.world, heroes, now, coins);
        const step = nextStep(this.world, seen, now);
        if (!step) continue;
        const turn = await concession(this.world, seen, step, now, (x) => mine.includes(x), this.player.sign);
        if (turn === "wait") continue;
        if (!coordinated || !(await this.inputsClaimed(heroes.map((x) => x.coin)))) {
          for (const s of turn ?? (await withBeacon(this.world, seen, step, now)).spends()) await this.submit(s);
        }
        moved = true;
        for (const x of heroes) this.sessionProblems.delete(x.serial);
      } catch (e) {
        // A duel's partner page races this one for each step, so a step refused because it was taken is no problem.
        if ((coordinated || heroes.length === 2) && await this.inputsClaimed(heroes.map((x) => x.coin))) {
          moved = true;
          for (const x of heroes) this.sessionProblems.delete(x.serial);
        } else for (const x of heroes) if (mine.includes(x)) this.sessionProblems.set(x.serial, plain("Could not finish the session", e));
      }
    }
    return moved;
  }

  /** Undefined while no free lane of this offer's price takes it, or its lane coin is too near expiry to mint: no summon, and no try counted against the offer. */
  private async summonSpend(offer: Coin): Promise<Spend | undefined> {
    const free = this.free(BigInt(offer.value));
    if (!free) return undefined;
    const lane = await laneCoin(this.world, free.id);
    if (laneNearFloor(lane, nowSeconds())) return undefined;
    const latest = await fetchLatest();
    const round = nextRound(timeOfRound(latest.round, EVMNET));
    return summon(this.world, { lane, offer, owner: this.dest, round });
  }

  async submit(s: Spend) {
    const sent = await spend(this.world, s.legs, s.spec);
    await coin(this.world.manifest.operator, sent.arkTxid, 0);
  }

  /** Pays the offer and returns after a tick that began after the payment; until the indexer lists it, the payment stays in `unlisted`. */
  async pay() {
    if (!this.lane) throw new Error(this.live.busy.size ? "no lane of this world can take a payment just now" : "every lane of this world is closed");
    const f = offerFunding(this.world, this.player, this.lane.id);
    const txid = await this.player.wallet.send({ address: f.address, amount: Number(f.amount) });
    this.set({ unlisted: [...this.snap.unlisted, txid] });
    const script = hex.encode(this.world.offer(this.player.key, this.player.program).pkScript);
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) {
      const paid = (await coinsAt(this.world.manifest.operator, [script]).catch(() => [])).find((c) => c.txid === txid);
      if (paid) {
        void this.registerOffer(paid);
        break;
      }
    }
    await this.ticking?.catch(() => undefined);
    await this.tick();
  }

  async recover() {
    await this.player.wallet.settle();
    await this.refresh();
  }

  async cancel(offer: Coin) {
    await this.submit(cancelOffer(this.world, offer, this.player, this.player.sign));
    await this.refresh();
  }

  async give(hero: Hero, to: Destination) {
    const notAfter = BigInt(nowSeconds() + 3600);
    const ownerSig = await this.player.sign(transferDigest({
      worldId: this.world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, newKey: to.key, newProgram: to.program, notAfter,
    }));
    await this.submit(transfer(this.world, hero, { to, notAfter, ownerSig }));
    await this.refresh();
  }

  async redeem(note: string) {
    const n = ArkNote.fromString(note.trim());
    await this.player.wallet.settle({ inputs: [n as never], outputs: [{ address: await this.player.wallet.getAddress(), amount: BigInt(n.value) }] });
    await this.refresh();
  }

  async send(address: string, amount: number) {
    const txid = await this.player.wallet.send({ address: address.trim(), amount });
    await this.refresh();
    return txid;
  }

  /** Signs `expected`, or each of a list, as it was when this was called, and refuses any other digest before the key is used. */
  signer(expected: Uint8Array | readonly Uint8Array[]): Signer {
    const shown = new Set((expected instanceof Uint8Array ? [expected] : expected).map((d) => hex.encode(d)));
    return async (digest) => {
      if (!shown.has(hex.encode(digest))) throw new Error("refused: this is not the digest the page showed");
      return this.player.sign(digest);
    };
  }
}
