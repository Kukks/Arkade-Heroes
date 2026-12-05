import { base64, hex } from "@scure/base";
import { Transaction } from "@arkade-os/sdk";
import { finish } from "@arkade/keeper";
import { bidFunding, cancelBid, dueForRenewal, type BidTerms } from "../world/actions.ts";
import { p2tr } from "../world/address.ts";
import { encodeDestination, type Destination } from "../world/card.ts";
import { heroBySerial } from "../world/heroes.ts";
import {
  cancelItemOffer, decodeItemTerms, fillItems, holds, itemFunding, itemNearFloor, itemOffer, itemTermsJson, mirror, NO_ASSET,
  type ItemCoin, type ItemTerms, type ItemTermsJson,
} from "../world/items.ts";
import { bidTerms, CARRIER } from "../world/kernel.ts";
import { coinAt, coinsAt, held, readHero, virtualTx, type Coin, type Hero } from "../world/ledger.ts";
import { checkListing, decodeListing, encodeListing, listingRefusal, signListing, type SignedListing } from "../world/listings.ts";
import { build, submit, type Request, type Signer } from "../world/tx.ts";
import type { World } from "../world/world.ts";
import { plain } from "./plain.ts";
import type { Player } from "./wallet.ts";

const DAY = 86_400n;
const now = () => Math.floor(Date.now() / 1000);
const point = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;
const txidPattern = /^[0-9a-f]{64}$/;
const idleCoin = (c: Coin) => !c.isSpent && !c.arkTxId;
export const sameKey = (a: Uint8Array, b: Uint8Array) => hex.encode(a) === hex.encode(b);
export const ownsHero = (h: Hero, key: Uint8Array) => sameKey(h.sheet.ownerKey as Uint8Array, key);
export const bidEnd = (listingEnd: bigint, seconds: number) => listingEnd < BigInt(seconds) + DAY ? listingEnd : BigInt(seconds) + DAY;

export interface ListedHero { readonly listing: SignedListing; readonly hero: Hero }
export const canBid = (row: ListedHero, key: Uint8Array) => !ownsHero(row.hero, key);

export function listingRow(world: World, listing: SignedListing, hero: Hero | undefined, at: bigint): ListedHero | undefined {
  if (!hero || listingRefusal(listing, hero, at)) return undefined;
  try {
    checkListing(world, listing, hero, at);
    return { listing, hero };
  } catch {
    return undefined;
  }
}

async function api(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(path, {
    signal: AbortSignal.timeout(body === undefined ? 10_000 : 20_000),
    ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw Object.assign(new Error(`Market request returned HTTP ${res.status}`), { status: res.status });
  return res.json();
}

export async function readListings(world: World): Promise<ListedHero[]> {
  const { listings } = await api("/api/listings") as { listings: unknown[] };
  const rows = await Promise.all(listings.map(async (text) => {
    if (typeof text !== "string") return undefined;
    let listing: SignedListing;
    try { listing = decodeListing(text); } catch { return undefined; }
    return listingRow(world, listing, await heroBySerial(world, listing.serial), BigInt(now()));
  }));
  return rows.filter((row) => row !== undefined);
}

interface SavedItem {
  readonly terms: ItemTermsJson;
  readonly txid: string;
  readonly vout: string;
  readonly value: string;
  readonly script: string;
  readonly expiresAt: string;
}

function itemRow(world: World, row: SavedItem): ItemCoin | undefined {
  if (!row?.terms || !txidPattern.test(row.txid)) return undefined;
  const terms = decodeItemTerms(row.terms);
  if (typeof terms === "string") return undefined;
  const vout = Number(row.vout), value = Number(row.value), expiresAt = Number(row.expiresAt);
  if (!Number.isSafeInteger(vout) || vout < 0 || !Number.isSafeInteger(value) || BigInt(value) < CARRIER
    || !Number.isSafeInteger(expiresAt) || row.script !== hex.encode(itemOffer(world, terms).pkScript)) return undefined;
  const assets = terms.giveAsset === NO_ASSET ? [] : [{ assetId: terms.giveAsset, amount: terms.giveAmount.toString() }];
  return { terms, coin: { txid: row.txid, vout, value, expiresAt, script: row.script, assets } };
}

export async function readItemBoard(world: World): Promise<ItemCoin[]> {
  const { items } = await api("/api/items") as { items: SavedItem[] };
  return items.flatMap((r) => {
    const row = itemRow(world, r);
    return row && !itemNearFloor(row.coin, row.terms, now()) ? [row] : [];
  });
}

export type MarketStatus = "funding" | "waiting" | "finishing" | "filled" | "cancelled";
interface Attempt { readonly id: string; readonly action: "fill" | "cancel"; readonly automatic: boolean; readonly request: Request }
interface SavedPayment {
  readonly id: string;
  readonly value: string;
  readonly script: string;
  readonly known: readonly string[];
  readonly txid?: string;
  readonly vout?: number;
  readonly registered?: boolean;
  readonly status?: "filled" | "cancelled";
  readonly automatic?: boolean;
  readonly approved?: boolean;
  readonly attempt?: Attempt;
}
type SavedBid = SavedPayment & { readonly kind: "bid"; readonly serial: string; readonly maxPrice: string; readonly notAfter: string };
type SavedOffer = SavedPayment & { readonly kind: "item"; readonly terms: ItemTermsJson; readonly take?: SavedItem };
type Payment = SavedBid | SavedOffer;
type Posted = { readonly text: string; readonly coin: string; readonly result?: "sold" | "ended"; readonly paid?: string };
type SavedMarket = { readonly payments: Payment[]; readonly posted: Posted[] };

interface PaymentRow { readonly id: string; readonly value: bigint; readonly status: MarketStatus; readonly automatic?: boolean; readonly registered: boolean }
export interface BidRow extends PaymentRow { readonly terms: BidTerms }
export interface ItemRow extends PaymentRow { readonly terms: ItemTerms; readonly take?: ItemCoin }
export interface SaleRow { readonly serial: bigint; readonly price: bigint }
interface MarketSnapshot { readonly bids: BidRow[]; readonly offers: ItemRow[]; readonly sales: SaleRow[]; readonly problem: string | null }

export function cancelOnRenewal(world: Parameters<typeof dueForRenewal>[0], coin: Coin, at: number): boolean {
  return idleCoin(coin) && dueForRenewal(world, coin, at);
}

export function takeRecovery(ours: Coin | undefined, theirs: Coin | undefined, approved: boolean, attemptId?: string) {
  if (!ours) return "wait";
  if (ours.arkTxId && ours.arkTxId === attemptId) return "finish";
  if (ours.isSpent) return "closed";
  if (ours.arkTxId) return "wait";
  if (!theirs || !idleCoin(theirs)) return "wait";
  return approved ? "fill" : "confirm";
}

const saveItem = ({ coin, terms }: ItemCoin): SavedItem => ({
  terms: itemTermsJson(terms), script: coin.script, txid: coin.txid, vout: String(coin.vout), value: String(coin.value), expiresAt: String(coin.expiresAt),
});

export class MarketLedger {
  private snap: MarketSnapshot = { bids: [], offers: [], sales: [], problem: null };
  private readonly listeners = new Set<() => void>();
  private queued = Promise.resolve();
  private advancing: Promise<void> | undefined;
  private nextRegistration = new Map<string, number>();

  constructor(private readonly world: World, private readonly player: Player, private readonly dest: Destination) {}

  get snapshot() { return this.snap; }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private get key() { return `heroes.market.${this.world.manifest.genesis}.${hex.encode(this.player.key)}`; }
  private get url() { return this.world.manifest.operator; }

  private load(): SavedMarket {
    const v = JSON.parse(globalThis.localStorage?.getItem(this.key) ?? "null") as SavedMarket | null;
    return v && Array.isArray(v.payments) && Array.isArray(v.posted) ? v : { payments: [], posted: [] };
  }

  private save(state: SavedMarket) {
    if (!globalThis.localStorage) throw new Error("This browser cannot keep your market coins.");
    globalThis.localStorage.setItem(this.key, JSON.stringify(state));
    this.show(state);
  }

  private store(row: Payment) {
    const state = this.load();
    const stored = state.payments.some((r) => r.id === row.id);
    const payments = stored ? state.payments.map((r) => r.id === row.id ? row : r) : [...state.payments, row];
    this.save({ ...state, payments });
  }

  private bidOf(row: SavedBid): BidTerms {
    return { serial: BigInt(row.serial), maxPrice: BigInt(row.maxPrice), notAfter: BigInt(row.notAfter), buyer: this.dest };
  }

  private termsOf(row: SavedOffer): ItemTerms {
    const decoded = decodeItemTerms(row.terms);
    if (typeof decoded === "string" || !sameKey(decoded.makerKey, this.dest.key) || !sameKey(decoded.makerProgram, this.dest.program)) {
      throw new Error("This item offer does not belong to your wallet.");
    }
    return decoded;
  }

  private show(state: SavedMarket, problem = this.snap.problem) {
    const bids: BidRow[] = [], offers: ItemRow[] = [];
    const sales = state.posted.filter((s) => s.result === "sold").map(({ text, paid }) => {
      const { serial, price } = decodeListing(text);
      return { serial, price: paid === undefined ? price : BigInt(paid) };
    });
    for (const r of state.payments) {
      const status: MarketStatus = r.status ?? (r.attempt || r.approved ? "finishing" : r.vout === undefined ? "funding" : "waiting");
      const automatic = r.automatic ?? (!r.status && r.attempt?.automatic);
      const row = { id: r.id, value: BigInt(r.value), status, ...(automatic && { automatic: true }), registered: r.registered === true };
      if (r.kind === "bid") bids.push({ ...row, terms: this.bidOf(r) });
      else {
        const take = r.take && itemRow(this.world, r.take);
        offers.push({ ...row, terms: this.termsOf(r), ...(take && { take }) });
      }
    }
    this.snap = { bids, offers, sales, problem };
    for (const fn of this.listeners) fn();
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queued.then(async () => globalThis.navigator?.locks ? await navigator.locks.request(this.key, fn) : await fn());
    this.queued = next.then(() => undefined, () => undefined);
    return next;
  }

  async sell(shown: Hero, terms: { price: bigint; notAfter: bigint }, sign: Signer): Promise<void> {
    await this.run(async () => {
      const live = await heroBySerial(this.world, shown.serial);
      const listing = { ...terms, serial: shown.serial, epoch: shown.state.epoch as bigint, sig: new Uint8Array(64) };
      if (!live || !ownsHero(live, this.dest.key) || listingRefusal(listing, live, BigInt(now()))) throw new Error("This hero can no longer be listed from this sheet.");
      bidTerms(listing.serial, listing.price, listing.notAfter);
      if (!Number.isSafeInteger(Number(listing.price + CARRIER))) throw new Error("The price is too large for this wallet.");
      const text = encodeListing(await signListing(this.world, live, terms, sign));
      const state = this.load();
      const tracked = state.posted.some((s) => {
        if (s.result) return false;
        const old = decodeListing(s.text);
        return old.serial === listing.serial && old.epoch === listing.epoch;
      });
      if (!tracked) this.save({ ...state, posted: [...state.posted, { text, coin: point(live.coin) }] });
      try {
        await api("/api/listings", { listing: text });
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (!tracked && status !== undefined && status < 500) this.save(state);
        throw e;
      }
    });
  }

  async bid({ listing }: ListedHero, terms: BidTerms): Promise<void> {
    await this.run(async () => {
      const live = await heroBySerial(this.world, listing.serial);
      if (!live || ownsHero(live, this.dest.key)) throw new Error("This hero is not available to bid on.");
      checkListing(this.world, listing, live, BigInt(now()));
      if (terms.serial !== listing.serial || terms.maxPrice !== listing.price || terms.notAfter > bidEnd(listing.notAfter, now())
        || terms.notAfter <= BigInt(now()) || !sameKey(terms.buyer.key, this.dest.key) || !sameKey(terms.buyer.program, this.dest.program)) {
        throw new Error("These bid terms no longer match the listing.");
      }
      const f = bidFunding(this.world, terms);
      const script = hex.encode(this.world.buyOffer(bidTerms(terms.serial, terms.maxPrice, terms.notAfter), this.dest.key, this.dest.program).pkScript);
      const r = await this.payment("bid", script, f.amount);
      await this.fund({ ...r, kind: "bid", serial: String(terms.serial), maxPrice: String(terms.maxPrice), notAfter: String(terms.notAfter) }, f);
    });
  }

  async offer(terms: ItemTerms, value: bigint): Promise<void> {
    await this.run(async () => { await this.fundItem(terms, value); });
  }

  async fundTake(shown: ItemCoin, terms: ItemTerms, value: bigint): Promise<string> {
    return this.run(async () => {
      const target = await this.liveItem(shown);
      const expected = mirror(target.terms, BigInt(target.coin.value), { ...this.dest, notAfter: terms.notAfter });
      if (JSON.stringify(itemTermsJson(terms)) !== JSON.stringify(itemTermsJson(expected.terms)) || value !== expected.value) {
        throw new Error("These payment terms do not match the item offer.");
      }
      return this.fundItem(terms, value, saveItem(target));
    });
  }

  private async liveItem(shown: ItemCoin): Promise<ItemCoin> {
    const c = await coinAt(this.url, shown.coin.txid, shown.coin.vout);
    const t = shown.terms;
    if (!c || !idleCoin(c) || c.value !== shown.coin.value || c.script !== hex.encode(itemOffer(this.world, t).pkScript)
      || !holds(c, t) || itemNearFloor(c, t, now()) || sameKey(t.makerProgram, this.dest.program)) {
      throw new Error("This item offer is no longer available.");
    }
    return { coin: c, terms: t };
  }

  private async fundItem(terms: ItemTerms, value: bigint, take?: SavedItem): Promise<string> {
    if (terms.notAfter <= BigInt(now() + 60) || !sameKey(terms.makerKey, this.dest.key) || !sameKey(terms.makerProgram, this.dest.program)) {
      throw new Error("These item terms are no longer available for your wallet.");
    }
    const f = itemFunding(this.world, terms, value);
    const r = await this.payment("item", hex.encode(itemOffer(this.world, terms).pkScript), f.amount);
    await this.fund({ ...r, kind: "item", terms: itemTermsJson(terms), ...(take && { take }) }, f);
    return r.id;
  }

  private async payment(kind: Payment["kind"], script: string, value: bigint): Promise<SavedPayment> {
    if (!Number.isSafeInteger(Number(value))) throw new Error("The amount is too large for this wallet.");
    if (this.load().payments.some((p) => p.kind === kind && p.script === script && !p.status)) {
      throw new Error("Your wallet already has this market payment.");
    }
    return { id: crypto.randomUUID(), value: String(value), script, known: (await coinsAt(this.url, [script])).map(point) };
  }

  private async fund(row: Payment, f: { address: string; amount: bigint; assets?: ReturnType<typeof itemFunding>["assets"] }) {
    if (f.assets?.length) {
      const coins = await this.player.wallet.getSpendableVtxos();
      if (coins.reduce((sum, c) => sum + BigInt(c.value), 0n) < f.amount) throw new Error("Your wallet has too few sats for this payment.");
      const assets = coins.flatMap((c) => c.assets ?? []);
      if (f.assets.some(({ assetId, amount }) => assets.reduce((sum, a) => sum + (a.assetId === assetId ? a.amount : 0n), 0n) < amount)) {
        throw new Error("Your wallet has too few units for this payment.");
      }
    } else if (BigInt((await this.player.wallet.getBalance()).available) < f.amount) {
      throw new Error("Your wallet has too few sats for this payment.");
    }
    this.store(row);
    const txid = await this.player.wallet.send({ address: f.address, amount: Number(f.amount), ...(f.assets?.length && { assets: f.assets }) });
    row = { ...row, txid };
    this.store(row);
    for (const until = Date.now() + 20_000; Date.now() < until; ) {
      const c = await this.locate(row);
      if (c) {
        row = { ...row, txid: c.txid, vout: c.vout };
        this.store(row);
        await this.register(row);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Your market payment is waiting to appear in the ledger.");
  }

  private async locate(row: Payment): Promise<Coin | undefined> {
    const fits = (c: Coin) => c.script === row.script && BigInt(c.value) === BigInt(row.value)
      && (row.kind === "bid" ? c.assets.length === 0 : holds(c, this.termsOf(row)));
    if (row.txid && row.vout !== undefined) {
      const c = await coinAt(this.url, row.txid, row.vout);
      return c && fits(c) ? c : undefined;
    }
    const coins = (await coinsAt(this.url, [row.script])).filter((c) => fits(c) && !row.known.includes(point(c)) && (!row.txid || c.txid === row.txid));
    return coins.length === 1 ? coins[0] : undefined;
  }

  private async register(row: Payment) {
    if (row.registered || (row.kind === "item" && row.take)) return;
    this.nextRegistration.set(row.id, Date.now() + 10_000);
    if (row.kind === "bid") {
      await api("/api/bids", { destination: encodeDestination(this.dest), serial: row.serial, maxPrice: row.maxPrice, notAfter: row.notAfter });
    } else await api("/api/items", { ...row.terms, address: itemOffer(this.world, this.termsOf(row)).address });
    this.store({ ...row, registered: true });
    this.nextRegistration.delete(row.id);
  }

  private cancelling(row: Payment, coin: Coin, sign: Signer) {
    return row.kind === "bid" ? cancelBid(this.world, coin, this.bidOf(row), sign)
      : cancelItemOffer(this.world, { coin, terms: this.termsOf(row) }, sign);
  }

  async cancelPreparation(id: string): Promise<{ expected: Uint8Array; confirm: (sign: Signer) => Promise<void> }> {
    const [row, coin] = await this.openPayment(id);
    let expected!: Uint8Array;
    const dry = this.cancelling(row, coin, async (digest) => { expected = digest; return new Uint8Array(64); });
    await build(this.world, dry.legs, dry.spec);
    return { expected, confirm: (sign) => this.run(async () => {
      const [live, at] = await this.openPayment(id);
      if (point(at) !== point(coin)) throw new Error("This market coin changed.");
      await this.cancelCoin(live, at, sign, false);
    }) };
  }

  private async openPayment(id: string): Promise<[Payment, Coin]> {
    const r = this.load().payments.find((p) => p.id === id && !p.status);
    const c = r && await this.locate(r);
    if (!r || !c || !idleCoin(c)) throw new Error("This market coin is no longer available.");
    return [r, c];
  }

  private async cancelCoin(row: Payment, coin: Coin, sign: Signer, automatic: boolean) {
    const s = this.cancelling(row, coin, sign);
    const request = await build(this.world, s.legs, s.spec);
    await this.start(row, request, "cancel", automatic);
  }

  async fillTake(id: string): Promise<void> {
    await this.run(async () => {
      const [row, coin] = await this.openPayment(id);
      const target = row.kind === "item" && row.take && itemRow(this.world, row.take);
      if (row.kind !== "item" || !target) throw new Error("This payment has no item offer to take.");
      const live = await this.liveItem(target);
      if (itemNearFloor(coin, this.termsOf(row), now())) throw new Error("Your payment is too close to its end. Take it back.");
      const approved = { ...row, approved: true };
      this.store(approved);
      await this.fill(approved, coin, live);
    });
  }

  private async fill(row: SavedOffer, coin: Coin, target: ItemCoin) {
    const s = fillItems(this.world, target, { coin, terms: this.termsOf(row) });
    await this.start(row, await build(this.world, s.legs, s.spec), "fill", false);
  }

  private async start(row: Payment, request: Request, action: Attempt["action"], automatic: boolean) {
    const attempt = { id: Transaction.fromPSBT(base64.decode(request.arkTx)).id, action, automatic, request };
    this.store({ ...row, attempt });
    await submit(this.world, request);
    this.store({ ...row, attempt, status: action === "fill" ? "filled" : "cancelled", automatic });
  }

  private async follow(row: Payment) {
    const c = await this.locate(row);
    if (!c) return;
    if (row.vout === undefined) {
      row = { ...row, txid: c.txid, vout: c.vout };
      this.store(row);
    }
    const attempt = row.attempt;
    const recovery = takeRecovery(c, undefined, false, attempt?.id);
    if (recovery === "finish" && attempt) {
      if (!await coinAt(this.url, attempt.id, 0)) {
        const done = await finish(this.world.operator, this.url, attempt.id);
        if (!done.ok) throw new Error("Your market transaction is still finishing.");
      }
      this.store({ ...row, status: attempt.action === "cancel" ? "cancelled" : "filled", automatic: attempt.automatic });
    } else if (recovery === "closed") {
      if (c.arkTxId && await coinAt(this.url, c.arkTxId, 0)) this.store({ ...row, status: "filled" });
    } else if (attempt?.action === "cancel" && idleCoin(c)) {
      await this.start(row, attempt.request, "cancel", attempt.automatic);
    } else if (cancelOnRenewal(this.world, c, now())) {
      await this.cancelCoin(row, c, this.player.sign, true);
    } else if (row.kind === "item" && row.take && row.approved) {
      const shown = itemRow(this.world, row.take);
      const other = shown && await coinAt(this.url, shown.coin.txid, shown.coin.vout);
      if (shown && other && !itemNearFloor(c, this.termsOf(row), now()) && !itemNearFloor(other, shown.terms, now())
        && takeRecovery(c, other, true, attempt?.id) === "fill") {
        await this.fill(row, c, await this.liveItem(shown));
      } else if (idleCoin(c) && (other?.isSpent || itemNearFloor(c, this.termsOf(row), now())
        || (other && shown && itemNearFloor(other, shown.terms, now())))) {
        const { attempt: _attempt, approved: _approved, ...waiting } = row;
        this.store(waiting);
      }
    } else if (idleCoin(c) && BigInt(row.kind === "bid" ? row.notAfter : row.terms.notAfter) > BigInt(now() + (row.kind === "bid" ? 0 : 60))
      && Date.now() >= (this.nextRegistration.get(row.id) ?? 0)) {
      await this.register(row);
    }
  }

  private async sale(row: Posted, roster: readonly Hero[]): Promise<Posted> {
    const l = decodeListing(row.text);
    const mine = roster.find((h) => h.serial === l.serial && h.state.epoch === l.epoch);
    if (mine) return point(mine.coin) === row.coin ? row : { ...row, coin: point(mine.coin) };
    const all = await coinsAt(this.url, [hex.encode(this.world.heroScript(l.serial))]);
    const byPoint = new Map(all.filter((c) => held(c, this.world.assets.hero) === l.serial).map((c) => [point(c), c]));
    let before = byPoint.get(row.coin);
    const seen = new Set<string>();
    while (before?.isSpent && before.arkTxId && !seen.has(before.arkTxId)) {
      const id = before.arkTxId;
      seen.add(id);
      const next = all.find((c) => c.txid === id && held(c, this.world.assets.hero) === l.serial);
      if (!next) return row;
      const hero = await readHero(this.world, next);
      if (hero.state.epoch === l.epoch) { before = next; continue; }
      if (ownsHero(hero, this.dest.key)) return { ...row, result: "ended" };
      const tx = await virtualTx(this.url, next.txid);
      const paid = tx.outputsLength > 1 ? tx.getOutput(1) : undefined;
      if (next.vout === 0 && hero.state.epoch === l.epoch + 1n && tx.inputsLength === 2 && paid?.amount !== undefined
        && paid.script && sameKey(paid.script, p2tr(this.dest.program))) return { ...row, result: "sold", paid: String(paid.amount) };
      return { ...row, result: "ended" };
    }
    return row;
  }

  advance(roster: readonly Hero[]): Promise<void> {
    this.advancing ??= this.run(async () => {
      const state = this.load();
      const results = await Promise.allSettled(state.posted.map((s) => s.result ? s : this.sale(s, roster)));
      const posted = results.map((r, i) => r.status === "fulfilled" ? r.value : state.posted[i]!);
      if (posted.some((r, i) => r !== state.posted[i])) this.save({ ...state, posted });
      let problem = results.find((r) => r.status === "rejected")?.reason;
      for (const row of state.payments.filter((p) => !p.status)) {
        try { await this.follow(row); } catch (e) { problem ??= e; }
      }
      this.show(this.load(), problem ? plain("Some market changes are still waiting. Your coins are kept here", problem) : null);
    }).catch((e: unknown) => {
      this.snap = { ...this.snap, problem: plain("Could not read your market activity", e) };
      for (const fn of this.listeners) fn();
    }).finally(() => { this.advancing = undefined; });
    return this.advancing;
  }
}
