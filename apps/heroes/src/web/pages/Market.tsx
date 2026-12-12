import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Mode } from "@arkade/packet-state";
import { levelOf } from "../../engine/fight.ts";
import type { BidTerms } from "../../world/actions.ts";
import { kindId } from "../../world/forge.ts";
import { NO_ASSET, itemLapsed, itemTermsRefusal, mirror, type ItemCoin, type ItemTerms } from "../../world/items.ts";
import { CARRIER, listingDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { worldServer } from "../coordination.ts";
import { when } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { bidEnd, canBid, readItemBoard, readListings, sameKey, type BidRow, type ItemRow, type ListedHero, type MarketStatus, type SaleRow } from "../market.ts";
import { bagOf, count, liveHero, useAct, type Status } from "../panels/hero.ts";
import { amountOf, purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { sats, useGame, useNow, useSnapshot } from "../state.ts";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { Sparks, chime } from "../ui/GameHud.tsx";
import { HeroCard, serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { assetLabel, walletAssets } from "../wallet.ts";
import { genomeOf } from "./Summon.tsx";
import "./Market.css";

const READ_MS = 5_000;
const DAY = 86_400;
const OPEN_FOR = [["1 hour", 3_600], ["1 day", DAY], ["1 week", 7 * DAY]] as const;
const MAX_SATS = 2_100_000_000_000_000n;
const RETURN_LINE = "While Arkade Heroes is open, it returns this payment to your wallet when its coin nears expiry.";
const STATUS: Record<MarketStatus, string> = {
  funding: "Funding", waiting: "Waiting", filled: "Filled", cancelled: "Cancelled", finishing: "Finishing",
};

interface Sheet {
  readonly action: string;
  readonly failed: string;
  readonly serial?: bigint;
  readonly lines: readonly ReactNode[];
  readonly expected?: Uint8Array;
  readonly unsigned?: boolean;
  readonly confirm: (sign: Signer) => Promise<Sheet | string>;
}

type Read<T> = { readonly data: T } | { readonly error: string } | null;
type OpenSheet = (make: () => Promise<Sheet | string>, failed: string) => Promise<void>;
type UseCancel = (row: BidRow | ItemRow) => void;
type View = "browse" | "post" | "trades";

const marketHref = (items: boolean, view: View = "browse") => {
  const query = new URLSearchParams();
  if (items) query.set("tab", "items");
  if (view !== "browse") query.set("view", view);
  return `#/market${query.size ? `?${query}` : ""}`;
};

const Line = ({ status }: { status: Status | null }) =>
  status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>;

const End = ({ at }: { at: bigint }) =>
  <time dateTime={new Date(Number(at) * 1_000).toISOString()}>{when(at)}</time>;
const sheetTime = (at: bigint) => new Date(Number(at) * 1_000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" });

function useRead<T>(load: () => Promise<T>, failed: string, version: number, ready = true): Read<T> {
  const [read, setRead] = useState<Read<T>>(null);
  useEffect(() => {
    if (!ready) {
      setRead(null);
      return;
    }
    let active = true;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        const data = await load();
        if (active) setRead({ data });
      } catch (e) {
        if (active) setRead({ error: plain(failed, e) });
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), READ_MS);
    return () => { active = false; clearInterval(timer); };
  }, [load, failed, version, ready]);
  return read;
}

function MarketBoard<T>({ read, served, retry, children }: {
  readonly read: Read<T>; readonly served: boolean | null; readonly retry: () => void; readonly children: (data: T) => ReactNode;
}) {
  if (served === false) return <p className="muted">This world has no market server.</p>;
  if (read === null) return <Line status={{ tone: "wait", text: "Reading the market…" }} />;
  if ("error" in read) return (
    <>
      <Line status={{ tone: "bad", text: read.error }} />
      <button type="button" className="btn sm" onClick={retry}>Try again</button>
    </>
  );
  return <>{children(read.data)}</>;
}

function EndsIn({ value, onChange }: { value: number; onChange: (seconds: number) => void }) {
  return <fieldset className="market-choice">
    <legend>Ends in</legend>
    <div>{OPEN_FOR.map(([label, seconds]) =>
      <button key={seconds} type="button" className="btn sm" aria-pressed={seconds === value} onClick={() => onChange(seconds)}>{label}</button>)}
    </div>
  </fieldset>;
}

function Amount({ label, money, value, onChange, base = 0n, available }: {
  label: string; money: boolean; value: string; onChange: (next: string) => void; base?: bigint; available?: bigint | undefined;
}) {
  const presets = money ? [1_000n, 2_500n, 5_000n].map(n => n + base) : [1n, 2n, 5n];
  const [custom, setCustom] = useState(() => !!value && !presets.some(n => String(n) === value));
  return (
    <fieldset className="market-choice">
      <legend>{label}</legend>
      <div>
        {presets.map(n => <button key={String(n)} type="button" className="btn sm" aria-pressed={!custom && value === String(n)} disabled={available !== undefined && n > available}
          onClick={() => { setCustom(false); onChange(String(n)); }}>{money ? sats(n) : count(n)}</button>)}
        <button type="button" className="btn sm" aria-pressed={custom} onClick={() => setCustom(true)}>Custom</button>
      </div>
      {custom && <input className="wallet-input" aria-label={label} inputMode="numeric" value={value} placeholder={money ? `At least ${sats(CARRIER)}` : "Quantity"}
        onChange={(e) => onChange(e.target.value)} />}
    </fieldset>
  );
}

function cargo(world: World, hero: Hero) {
  return [`${sats(purseOf(hero))} in the purse + ${sats(CARRIER)} carrier`, ...bagOf(world, hero).map(([id, n]) => `${count(n)} ${assetLabel(world, id)}`)].join(" · ");
}

const lowPrice = (hero: Hero, price: bigint) => price < BigInt(hero.coin.value)
  ? `This price is ${sats(BigInt(hero.coin.value) - price)} below the sats you transfer with the hero.` : null;

function EntryState({ row }: { row: BidRow | ItemRow }) {
  const done = row.status === "filled" || row.status === "cancelled";
  return (
    <div className="market-state">
      <span className="status-line"><span className={`dot ${done ? "ok" : "wait"}`} /><b>{STATUS[row.status]}</b></span>
      {row.automatic && row.status !== "filled" && <small className="muted">
        {row.status === "cancelled" ? "Returned automatically as its coin neared expiry." : "Returning to your wallet before its coin expires."}
      </small>}
    </div>
  );
}

const itemSide = (world: World, asset: string, amount: bigint, value: bigint) =>
  asset === NO_ASSET ? sats(value) : `${count(amount)} ${assetLabel(world, asset)} + ${sats(value)}`;
const gives = (world: World, terms: ItemTerms, value: bigint) => itemSide(world, terms.giveAsset, terms.giveAmount, value);
const wants = (world: World, terms: ItemTerms) => itemSide(world, terms.wantAsset, terms.wantAmount, terms.wantValue);

export function Market({ route }: { route: string }) {
  const game = useGame();
  const { world, market } = game;
  const [served, setServed] = useState<boolean | null>(null);
  const [version, setVersion] = useState(0);
  const { sheet, setSheet, status, setStatus, busy, open } = useAct<Sheet>(game);
  const prev = useSyncExternalStore(market.subscribe, () => market.snapshot);
  const query = new URLSearchParams(route.split("?")[1]);
  const items = query.get("tab") === "items";
  const requested = query.get("view");
  const view = requested === "post" || requested === "trades" ? requested : "browse";
  const active = (items ? prev.offers : prev.bids).filter(({ status }) => status !== "filled" && status !== "cancelled").length;
  const retry = () => setVersion((n) => n + 1);
  useEffect(() => {
    let active = true;
    void worldServer().then((value) => { if (active) setServed(value); });
    return () => { active = false; };
  }, []);

  const onCancel: UseCancel = (row) => {
    const terms = row.terms;
    const bid = "serial" in terms;
    const action = bid ? "Cancel bid" : "Cancel offer";
    void open(async () => {
      const { expected, confirm } = await market.cancelPreparation(row.id);
      return {
        action, expected, failed: bid ? "Could not cancel this bid" : "Could not cancel this offer",
        lines: bid
          ? [`Take back the bid for hero ${serialLabel(terms.serial)}.`, `Return ${sats(row.value)} to your wallet.`]
          : [`Take back ${gives(world, terms, row.value)} into your wallet.`, "This offer can no longer fill."],
        confirm: async (sign) => {
          await confirm(sign);
          return bid ? "Bid cancelled." : "Offer cancelled.";
        },
      };
    }, "Could not prepare to take this payment back");
  };

  return (
    <div className="market">
      <header className="market-header">
        <Sparks />
        <h1>Market</h1>
        <nav className="market-tabs" aria-label="Market boards">
          <a href={marketHref(false)} aria-current={!items ? "page" : undefined}>Heroes</a>
          <a href={marketHref(true)} aria-current={items ? "page" : undefined}>Items</a>
        </nav>
      </header>
      <nav className="market-modes" aria-label={items ? "Item trading" : "Hero trading"}>
        <a href={marketHref(items)} aria-current={view === "browse" ? "page" : undefined}>Browse</a>
        <a href={marketHref(items, "post")} aria-current={view === "post" ? "page" : undefined}>{items ? "Make an offer" : "Sell a hero"}</a>
        <a href={marketHref(items, "trades")} aria-current={view === "trades" ? "page" : undefined}>
          Your trades{active > 0 && <>
            <span className="market-open-count" aria-hidden="true">{active}</span>
            <span className="sr-only">{active} in progress</span>
          </>}
        </a>
      </nav>
      {status && <div className="market-feedback">
        <Line status={status} />
        {status.tone === "ok" && view !== "trades" && <a href={marketHref(items, view === "post" ? "browse" : "trades")}>
          {view === "post" ? "Open the board" : "View your trades"}
        </a>}
      </div>}
      {prev.problem && <Line status={{ tone: "bad", text: prev.problem }} />}
      {items
        ? <Items view={view} served={served} version={version} retry={retry} open={open} busy={busy} onCancel={onCancel} offers={prev.offers} />
        : <Heroes view={view} served={served} version={version} retry={retry} open={open} busy={busy} onCancel={onCancel} bids={prev.bids} sales={prev.sales} />}
      {sheet && <SignSheet key={sheet.action} action={sheet.action} lines={sheet.lines} failed={sheet.failed}
        {...(sheet.serial !== undefined && { serial: sheet.serial })} {...(sheet.expected && { expected: sheet.expected })}
        {...(sheet.unsigned && { unsigned: sheet.unsigned })} onCancel={() => setSheet(null)} onConfirm={async (sign) => {
          const next = await sheet.confirm(sign);
          if (typeof next === "string") {
            setSheet(null);
            setStatus({ tone: "ok", text: next });
          } else {
            setSheet(next);
          }
          retry();
        }} />}
    </div>
  );
}

interface TabProps {
  readonly view: View;
  readonly served: boolean | null;
  readonly version: number;
  readonly retry: () => void;
  readonly open: OpenSheet;
  readonly busy: boolean;
  readonly onCancel: UseCancel;
}

function Heroes({ view, served, version, retry, open, busy, onCancel, bids, sales }: TabProps & {
  readonly bids: readonly BidRow[]; readonly sales: readonly SaleRow[];
}) {
  const game = useGame();
  const { world, player, market } = game;
  const snap = useSnapshot(game);
  const now = useNow();
  const [pick, setPick] = useState("");
  const [priceText, setPrice] = useState("");
  const [duration, setDuration] = useState(DAY);
  const load = useCallback(() => readListings(world), [world]);
  const board = useRead(load, "Could not read the hero board", version, served === true && view === "browse");
  const idle = snap.heroes.filter((h) => h.state.mode === Mode.IDLE);
  const selected = idle.find((h) => String(h.serial) === pick);
  const serial = selected?.serial.toString() ?? "";
  const price = amountOf(priceText);
  const warning = selected && price ? lowPrice(selected, price) : null;

  const sell = (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    void open(async () => {
      if (price === undefined || price < CARRIER || price > MAX_SATS) return `Enter a whole number of sats from ${count(CARRIER)} to ${count(MAX_SATS)}.`;
      const hero = await liveHero(game, BigInt(serial));
      if (typeof hero === "string") return hero;
      const notAfter = BigInt(nowSeconds() + duration);
      const epoch = hero.state.epoch as bigint;
      const liveWarning = lowPrice(hero, price);
      return {
        action: "List", failed: "Could not post this listing", serial: hero.serial,
        expected: listingDigest({ worldId: world.worldId, serial: hero.serial, epoch, price, notAfter }),
        lines: [
          `Sell hero ${serialLabel(hero.serial)} and everything it carries for ${sats(price)}.`,
          `Currently carrying ${cargo(world, hero)}.`,
          ...(liveWarning ? [<strong className="market-warning">{liveWarning}</strong>] : []),
          `The listing is for epoch ${epoch}. It ends ${sheetTime(notAfter)} or when the hero’s epoch moves.`,
          "A bid that covers your price can buy the hero. The market sends the sats to your wallet.",
        ],
        confirm: async (sign) => {
          await market.sell(hero, { price, notAfter }, sign);
          return `Hero ${serialLabel(hero.serial)} is listed for ${sats(price)}.`;
        },
      };
    }, "Could not prepare this listing");
  };

  const bid = (row: ListedHero) => {
    const { listing } = row;
    void open(async () => {
      const now = nowSeconds();
      if (listing.notAfter <= BigInt(now)) return "This listing has ended.";
      const terms: BidTerms = {
        serial: listing.serial, maxPrice: listing.price, notAfter: bidEnd(listing.notAfter, now), buyer: game.dest,
      };
      if (snap.balance !== null && BigInt(snap.balance) < terms.maxPrice + CARRIER) {
        return `This bid needs ${sats(terms.maxPrice + CARRIER)}. Your wallet has ${sats(snap.balance)} available.`;
      }
      return {
        action: "Fund bid for", failed: "Could not fund or register this bid", serial: terms.serial,
        lines: [
          `Hero ${serialLabel(terms.serial)}.`,
          `Bid maximum: ${sats(terms.maxPrice)}.`,
          `Bid ends ${sheetTime(terms.notAfter)}.`,
          `Move ${sats(terms.maxPrice + CARRIER)} from your wallet into this bid, including ${sats(CARRIER)} reserved for change.`,
          RETURN_LINE,
        ],
        confirm: async () => {
          await market.bid(row, terms);
          return `Bid funded for hero ${serialLabel(terms.serial)}.`;
        },
      };
    }, "Could not prepare this bid");
  };

  if (view === "browse") return (
    <section className="market-board" aria-labelledby="market-listings-title">
      <h2 id="market-listings-title">Heroes for sale</h2>
      <MarketBoard read={board} served={served} retry={retry}>{(rows) => {
        const current = rows.filter(({ listing }) => listing.notAfter > BigInt(now));
        return current.length ? <ul className="market-heroes">
          {current.map((row) => {
            const { hero, listing } = row;
            const yours = sameKey(hero.sheet.ownerKey as Uint8Array, player.key);
            return (
              <li className="market-listing" key={String(listing.serial)} data-testid="market-listing">
                <HeroCard serial={hero.serial} generation={Number(hero.sheet.generation)} genome={genomeOf(hero)} compact />
                <div className="market-listing-terms">
                  <div className="market-price-row">
                    <a href={`#/hero/${hero.serial}?panel=record`}>Level {levelOf(hero.state.xp as bigint)} · Record</a>
                    <a href={`#/compare/${hero.serial}`}>Compare</a>
                  </div>
                  <div className="market-price-row">
                    <b className="mono market-price">{sats(listing.price)}</b>
                    {canBid(row, player.key) && <button className="btn primary sm" type="button" disabled={busy || !!snap.halted} onClick={() => bid(row)}>Bid</button>}
                  </div>
                  <span className="muted">Ends <End at={listing.notAfter} /></span>
                  {yours && <>
                    <p className="muted">Your listing. A transfer, sale or epoch bump closes it.</p>
                    <a href={`#/hero/${listing.serial}?panel=close-listing`}>Bump this hero’s epoch</a>
                  </>}
                </div>
              </li>
            );
          })}
        </ul> : <div className="market-empty">
          <p>No heroes are for sale right now.</p>
          <a className="btn primary" href={marketHref(false, "post")}>Sell a hero</a>
          <a className="btn ghost" href={marketHref(true)}>Shop for items</a>
        </div>;
      }}</MarketBoard>
    </section>
  );

  if (view === "post") return (
    <section className="market-compose" aria-labelledby="market-sell-title">
      <h2 id="market-sell-title">Sell a hero</h2>
      {served === false && <p className="muted">This world has no market server.</p>}
      {idle.length ? <form className="form" onSubmit={sell}>
        <fieldset className="market-choice market-pick">
          <legend>Choose an idle hero</legend>
          <div>{idle.map(h => {
            const genome = h.sheet.genome as Uint8Array;
            return <button type="button" key={String(h.serial)} aria-label={`Hero ${serialLabel(h.serial)}`} aria-pressed={h === selected}
              onClick={() => { if (h !== selected) { setPick(String(h.serial)); setPrice(""); chime("pick"); } }}>
              <Creature genome={genome} transparent />
              <span>{FRAMES[lookForGenome(genome).frame]!.name}<small>{serialLabel(h.serial)} · Lv {levelOf(h.state.xp as bigint)}</small></span>
            </button>;
          })}</div>
        </fieldset>
        {selected && <div key={serial} className="market-compose-layout">
          <HeroCard serial={selected.serial} generation={Number(selected.sheet.generation)} genome={genomeOf(selected)} compact />
          <div className="form">
            <Amount label="Price in sats" money base={BigInt(Math.ceil(selected.coin.value / 1_000)) * 1_000n} value={priceText} onChange={setPrice} />
            <EndsIn value={duration} onChange={setDuration} />
            <div className="market-cargo">
              <strong>A sale transfers the hero and everything it carries.</strong>
              <span>{cargo(world, selected)}</span>
              {warning && <strong role="status" className="market-warning">{warning}</strong>}
              <a href={`#/hero/${serial}?panel=kit`}>Manage gear and purse</a>
            </div>
            <button type="submit" className="btn primary" disabled={!priceText || served !== true || busy || !!snap.halted}>List hero</button>
          </div>
        </div>}
      </form> : <div className="market-empty">
        <p>{snap.loaded ? "An idle hero in your roster can be listed here." : "Reading your heroes…"}</p>
        {snap.loaded && <a href="#/">Open your roster</a>}
      </div>}
    </section>
  );

  return (
    <div className="market-ledger">
      <section aria-labelledby="market-bids-title">
        <h2 id="market-bids-title">Your bids</h2>
        {bids.length ? <ul className="market-rows">
          {bids.map((row) => <li key={row.id} data-testid="market-bid" data-status={row.status}>
            <div className="market-entry-head"><b>Hero {serialLabel(row.terms.serial)}</b><EntryState row={row} /></div>
            <div className="market-detail">
              <span>Maximum <b className="mono">{sats(row.terms.maxPrice)}</b></span>
              <span className="muted">Ends <End at={row.terms.notAfter} /></span>
            </div>
            {row.status === "waiting" && <>
              {!row.registered && !row.automatic && <p className="muted">Waiting for the market to accept your bid.</p>}
              <button className="btn ghost sm" type="button" disabled={busy || !!row.automatic} onClick={() => onCancel(row)}>Cancel</button>
            </>}
            {row.status === "filled" && snap.heroes.some((h) => h.serial === row.terms.serial)
              && <a href={`#/hero/${row.terms.serial}`}>Open hero</a>}
          </li>)}
        </ul> : <div className="market-empty"><p>You have no bids yet.</p><a href={marketHref(false)}>Browse heroes</a></div>}
      </section>
      {sales.length > 0 && <section aria-labelledby="market-sales-title">
        <h2 id="market-sales-title">Your sales</h2>
        <ul className="market-rows">
          {sales.map((sale) => <li key={String(sale.serial)} data-testid="market-sale">
            <b>Sold hero {serialLabel(sale.serial)}.</b> You received <b className="market-price">{sats(sale.price)}</b>.
          </li>)}
        </ul>
        <a href="#/wallet">Open wallet</a>
      </section>}
    </div>
  );
}

function AssetArt({ world, asset }: { world: World; asset: string }) {
  const gear = world.manifest.gear;
  const kind = gear ? gear.kinds.findIndex((_, i) => kindId(gear, i + 1) === asset) + 1 : 0;
  if (asset === NO_ASSET) return <span className="market-asset-mark" aria-hidden="true">₿</span>;
  if (kind || asset === world.manifest.wilds.trophy) return <GearGlyph kind={kind} />;
  return <span className="market-asset-mark unknown" aria-hidden="true">◆</span>;
}

function ItemTermsView({ world, terms, value, yours }: { world: World; terms: ItemTerms; value: bigint; yours: boolean }) {
  const give = { asset: terms.giveAsset, amount: terms.giveAmount, value };
  const want = { asset: terms.wantAsset, amount: terms.wantAmount, value: terms.wantValue };
  const send = yours ? give : want;
  const receive = yours ? want : give;
  const side = (label: string, lot: typeof give) => <div>
    <AssetArt world={world} asset={lot.asset} />
    <dt>{label}</dt>
    <dd>{lot.asset === NO_ASSET ? sats(lot.value) : <>
      {count(lot.amount)} {assetLabel(world, lot.asset)} <small>+ {sats(lot.value)}</small>
    </>}</dd>
  </div>;
  return <dl className="market-exchange">{side("You give", send)}{side("You get", receive)}</dl>;
}

function Items({ view, served, version, retry, open, busy, onCancel, offers }: TabProps & { readonly offers: readonly ItemRow[] }) {
  const game = useGame();
  const { world, player, market } = game;
  const { halted, balance } = useSnapshot(game);
  const trophy = world.manifest.wilds.trophy;
  const gear = world.manifest.gear;
  const assets = [NO_ASSET, trophy, ...(gear?.kinds.map((_, i) => kindId(gear, i + 1)) ?? [])];
  const loadBoard = useCallback(() => readItemBoard(world), [world]);
  const loadWallet = useCallback(() => walletAssets(world, player.wallet), [world, player.wallet]);
  const board = useRead(loadBoard, "Could not read the item board", version, served === true && view === "browse");
  const wallet = useRead(loadWallet, "Could not read the items in your wallet", version, view !== "trades");
  const holdings = wallet && "data" in wallet ? wallet.data : undefined;
  const [give, setGive] = useState(NO_ASSET);
  const [want, setWant] = useState(trophy);
  const [given, setGiven] = useState("");
  const [wanted, setWanted] = useState("");
  const [duration, setDuration] = useState(DAY);
  const giveOptions = assets.filter((id) => id === NO_ASSET || (holdings?.get(id) ?? 0n) > 0n);
  const wantOptions = assets.filter((id) => id !== give);
  const name = (id: string) => id === NO_ASSET ? "Sats" : assetLabel(world, id);
  const chooseGive = (id: string) => {
    if (give === id) return;
    if (id === want) setWant(give);
    setGive(id);
    setGiven("");
    setWanted("");
  };
  const assetPicker = (label: string, options: string[], selected: string, choose: (asset: string) => void) =>
    <fieldset className="market-choice market-assets">
      <legend>{label}</legend>
      <div>{options.map(id => <button key={id} type="button" aria-pressed={selected === id} onClick={() => { choose(id); chime("pick"); }}>
        <AssetArt world={world} asset={id} />
        <span>{name(id)}</span>
      </button>)}</div>
    </fieldset>;
  const walletProblem = wallet && "error" in wallet && <div className="market-feedback">
    <Line status={{ tone: "bad", text: wallet.error }} />
    <button type="button" className="btn sm" onClick={retry}>Try reading your wallet again</button>
  </div>;

  const make = (e: FormEvent) => {
    e.preventDefault();
    void open(async () => {
      const giveInput = amountOf(given), wantInput = amountOf(wanted);
      if (!giveInput || !wantInput) return "Enter a positive whole number for each amount.";
      const value = give === NO_ASSET ? giveInput : CARRIER;
      const wantValue = want === NO_ASSET ? wantInput : CARRIER;
      if (value < CARRIER || value > MAX_SATS || wantValue < CARRIER || wantValue > MAX_SATS) {
        return `Use between ${count(CARRIER)} and ${count(MAX_SATS)} sats.`;
      }
      if (give === NO_ASSET && balance !== null && BigInt(balance) < value) return `This offer needs ${sats(value)}. Your wallet has ${sats(balance)} available.`;
      if (give !== NO_ASSET && giveInput > (holdings?.get(give) ?? 0n)) return `Your wallet holds fewer than ${count(giveInput)} ${name(give)}.`;
      const terms: ItemTerms = {
        giveAsset: give, giveAmount: give === NO_ASSET ? 0n : giveInput,
        wantAsset: want, wantAmount: want === NO_ASSET ? 0n : wantInput, wantValue,
        makerKey: player.key, makerProgram: player.program, notAfter: BigInt(nowSeconds() + duration),
      };
      if (itemTermsRefusal(terms)) return "Choose two different assets and enter valid amounts.";
      return {
        action: "Fund offer", failed: "Could not fund or post this offer",
        lines: [
          `Move ${gives(world, terms, value)} from your wallet into this offer.`,
          `When the offer fills, your wallet receives ${wants(world, terms)}.`,
          `The offer ends ${sheetTime(terms.notAfter)}.`,
          RETURN_LINE,
        ],
        confirm: async () => {
          await market.offer(terms, value);
          return "Offer funded.";
        },
      };
    }, "Could not prepare this offer");
  };

  const fillSheet = (id: string, terms: ItemTerms, value: bigint): Sheet => ({
    action: "Fill offer", failed: "Could not fill this offer", unsigned: true,
    lines: [
      `Send the other player ${gives(world, terms, value)} from the payment you funded.`,
      `Receive ${wants(world, terms)} in your wallet.`,
    ],
    confirm: async () => {
      await market.fillTake(id);
      return "Trade submitted. Your offer row shows when it fills.";
    },
  });

  const take = (row: ItemCoin) => {
    void open(async () => {
      const now = nowSeconds();
      if (itemLapsed(row.terms, now)) return "This offer is ending. Choose another offer.";
      const { terms, value } = mirror(row.terms, BigInt(row.coin.value), {
        key: player.key, program: player.program, notAfter: bidEnd(row.terms.notAfter, now),
      });
      if (terms.giveAsset === NO_ASSET && balance !== null && BigInt(balance) < value) return `This trade needs ${sats(value)}. Your wallet has ${sats(balance)} available.`;
      if (terms.giveAsset !== NO_ASSET && terms.giveAmount > (holdings?.get(terms.giveAsset) ?? 0n)) {
        return `Your wallet holds fewer than ${count(terms.giveAmount)} ${name(terms.giveAsset)}.`;
      }
      return {
        action: "Fund take", failed: "Could not fund this take",
        lines: [
          `Move ${gives(world, terms, value)} from your wallet into a payment for this offer.`,
          `Next, confirm the trade to receive ${wants(world, terms)} in your wallet.`,
          `This payment can fill until ${sheetTime(terms.notAfter)}.`,
          RETURN_LINE,
        ],
        confirm: async () => fillSheet(await market.fundTake(row, terms, value), terms, value),
      };
    }, "Could not prepare this trade");
  };

  if (view === "browse") return (
    <section className="market-board" aria-labelledby="market-items-title">
      <h2 id="market-items-title">Item offers</h2>
      <MarketBoard read={board} served={served} retry={retry}>{(rows) => rows.length ? <ul className="market-items">
        {rows.map(({ terms, coin }) => {
          const yours = sameKey(terms.makerKey, player.key);
          return <li className="market-item" key={`${coin.txid}:${coin.vout}`} data-testid="market-item">
            <ItemTermsView world={world} terms={terms} value={BigInt(coin.value)} yours={yours} />
            <div className="market-item-meta">
              <span className="muted">Ends <End at={terms.notAfter} /></span>
              {yours ? <a href={marketHref(true, "trades")}>Your offer</a> : (
                <button type="button" className="btn primary sm" disabled={busy || !!halted} onClick={() => take({ terms, coin })}>Take</button>
              )}
            </div>
          </li>;
        })}
      </ul> : <div className="market-empty">
        <p>No item offers are open right now.</p>
        <a className="btn primary" href={marketHref(true, "post")}>Make an offer</a>
        {gear && <a className="btn ghost" href="#/forge">Visit the forge</a>}
      </div>}</MarketBoard>
      {walletProblem}
    </section>
  );

  if (view === "post") return (
    <section className="market-compose" aria-labelledby="market-make-title">
      <h2 id="market-make-title">Make an offer</h2>
      {served === false && <p className="muted">This world has no market server.</p>}
      {holdings && <div className="market-holdings"><span className="muted">In your wallet</span>{balance !== null && <b>{sats(balance)}</b>}{assets.filter((id) => id === trophy || (holdings.get(id) ?? 0n) > 0n)
        .map((id) => <span key={id}><b>{count(holdings.get(id) ?? 0n)}</b> {name(id)}</span>)}</div>}
      {walletProblem}
      <form className="form" onSubmit={make}>
        <div className="market-compose-layout market-compose-swap">
          <div className="market-form-side">
            {assetPicker("You give", giveOptions, give, chooseGive)}
            {!giveOptions.includes(give) && <p role="status">{name(give)} is unavailable. Choose another asset.</p>}
            <Amount key={give} label="Give amount" money={give === NO_ASSET} value={given} onChange={setGiven}
              available={give === NO_ASSET ? (balance === null ? undefined : BigInt(balance)) : holdings?.get(give)} />
            {give !== NO_ASSET && <small className="muted">You also send {sats(CARRIER)} with the items.</small>}
          </div>
          <div className="market-form-side">
            {assetPicker("You want", wantOptions, want, id => { if (id !== want) { setWant(id); setWanted(""); } })}
            <Amount key={want} label="Want amount" money={want === NO_ASSET} value={wanted} onChange={setWanted} />
            {want !== NO_ASSET && <small className="muted">You also receive {sats(CARRIER)} with the items.</small>}
          </div>
        </div>
        <EndsIn value={duration} onChange={setDuration} />
        <button type="submit" className="btn primary" disabled={!giveOptions.includes(give) || !given || !wanted || served !== true || busy || !!halted}>Make offer</button>
      </form>
    </section>
  );

  return (
    <section className="market-ledger" aria-labelledby="market-offers-title">
      <h2 id="market-offers-title">Your offers</h2>
      {offers.length ? <ul className="market-rows">
        {offers.map((row) => <li key={row.id} data-testid="market-offer" data-status={row.status}>
          <div className="market-entry-head"><b>{row.take ? "Your take" : "Your offer"}</b><EntryState row={row} /></div>
          {row.status === "filled" ? <p>You received <b>{wants(world, row.terms)}</b>.</p> : (
            <ItemTermsView world={world} terms={row.terms} value={row.value} yours />
          )}
          {row.status === "waiting" && <>
            <p className="muted">Ends <End at={row.terms.notAfter} /></p>
            {!row.registered && !row.take && !row.automatic && <p className="muted">Waiting for the market to accept your offer.</p>}
            <div className="market-actions">
              {row.take && <button className="btn primary sm" type="button" disabled={busy || !!row.automatic}
                onClick={() => void open(async () => fillSheet(row.id, row.terms, row.value), "Could not prepare this trade")}>Fill offer</button>}
              <button className="btn ghost sm" type="button" disabled={busy || !!row.automatic} onClick={() => onCancel(row)}>Cancel</button>
            </div>
          </>}
        </li>)}
      </ul> : <div className="market-empty"><p>You have no offers yet.</p><a href={marketHref(true)}>Browse items</a></div>}
    </section>
  );
}
