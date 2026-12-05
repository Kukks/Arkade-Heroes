import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Mode } from "@arkade/packet-state";
import type { BidTerms } from "../../world/actions.ts";
import { kindId } from "../../world/forge.ts";
import { NO_ASSET, itemLapsed, itemTermsRefusal, mirror, type ItemCoin, type ItemTerms } from "../../world/items.ts";
import { CARRIER, listingDigest } from "../../world/kernel.ts";
import type { Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { worldServer } from "../coordination.ts";
import { when } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { bidEnd, canBid, readItemBoard, readListings, sameKey, type BidRow, type ItemRow, type ListedHero, type MarketStatus, type SaleRow } from "../market.ts";
import { count, liveHero, useAct, type Status } from "../panels/hero.ts";
import { amountOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useNow, useSnapshot } from "../state.ts";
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

const Line = ({ status }: { status: Status | null }) =>
  status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>;

const End = ({ at }: { at: bigint }) =>
  <time dateTime={new Date(Number(at) * 1_000).toISOString()}>{when(at)}</time>;
const sheetTime = (at: bigint) => new Date(Number(at) * 1_000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" });

function useRead<T>(load: () => Promise<T>, failed: string, version: number, ready = true): Read<T> {
  const [read, setRead] = useState<Read<T>>(null);
  useEffect(() => {
    if (!ready) return;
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
  return (
    <label className="field"><span>Ends in</span>
      <select className="wallet-input" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {OPEN_FOR.map(([label, seconds]) => <option key={seconds} value={seconds}>{label}</option>)}
      </select>
    </label>
  );
}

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
  const items = new URLSearchParams(route.split("?")[1]).get("tab") === "items";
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
      <header className="page-head"><h1>Market</h1></header>
      <nav className="market-tabs" aria-label="Market boards">
        <a href="#/market" aria-current={!items ? "page" : undefined}>Heroes</a>
        <a href="#/market?tab=items" aria-current={items ? "page" : undefined}>Items</a>
      </nav>
      <Line status={status} />
      {prev.problem && <Line status={{ tone: "bad", text: prev.problem }} />}
      {items
        ? <Items served={served} version={version} retry={retry} open={open} busy={busy} onCancel={onCancel} offers={prev.offers} />
        : <Heroes served={served} version={version} retry={retry} open={open} busy={busy} onCancel={onCancel} bids={prev.bids} sales={prev.sales} />}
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
  readonly served: boolean | null;
  readonly version: number;
  readonly retry: () => void;
  readonly open: OpenSheet;
  readonly busy: boolean;
  readonly onCancel: UseCancel;
}

function Heroes({ served, version, retry, open, busy, onCancel, bids, sales }: TabProps & {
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
  const board = useRead(load, "Could not read the hero board", version, served === true);
  const idle = snap.heroes.filter((h) => h.state.mode === Mode.IDLE);
  const serial = idle.some((h) => String(h.serial) === pick) ? pick : idle[0]?.serial.toString() ?? "";

  const sell = (e: FormEvent) => {
    e.preventDefault();
    void open(async () => {
      const price = amountOf(priceText);
      if (price === undefined || price < CARRIER || price > MAX_SATS) return `Enter a whole number of sats from ${count(CARRIER)} to ${count(MAX_SATS)}.`;
      const hero = await liveHero(game, BigInt(serial));
      if (typeof hero === "string") return hero;
      const notAfter = BigInt(nowSeconds() + duration);
      const epoch = hero.state.epoch as bigint;
      return {
        action: "List", failed: "Could not post this listing", serial: hero.serial,
        expected: listingDigest({ worldId: world.worldId, serial: hero.serial, epoch, price, notAfter }),
        lines: [
          `Sell hero ${serialLabel(hero.serial)} and everything it carries for ${sats(price)}.`,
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

  return (
    <div className="market-layout">
      <section className="card market-board" aria-labelledby="market-listings-title">
        <h2 id="market-listings-title">Heroes for sale</h2>
        <MarketBoard read={board} served={served} retry={retry}>{(rows) => {
          const current = rows.filter(({ listing }) => listing.notAfter > BigInt(now));
          return current.length ? <ul className="market-heroes">
            {current.map((row) => {
              const { hero, listing } = row;
              const yours = sameKey(hero.sheet.ownerKey as Uint8Array, player.key);
              return (
                <li className="market-listing" key={String(listing.serial)} data-testid="market-listing">
                  <HeroCard serial={hero.serial} generation={Number(hero.sheet.generation)} genome={genomeOf(hero)} />
                  <div className="market-listing-terms">
                    <b className="mono market-price">{sats(listing.price)}</b>
                    <span className="muted">Ends <End at={listing.notAfter} /></span>
                    {yours ? <>
                      <p className="muted">Your listing ends when a bump, transfer or sale moves this hero’s epoch.</p>
                      <a href={`#/hero/${listing.serial}?panel=close-listing`}>Bump this hero’s epoch</a>
                    </> : canBid(row, player.key) && <button className="btn primary sm" type="button" disabled={busy || !!snap.halted} onClick={() => bid(row)}>Bid</button>}
                  </div>
                </li>
              );
            })}
          </ul> : <p className="muted">No heroes are for sale right now.</p>;
        }}</MarketBoard>
      </section>

      <div className="market-wallet">
        <section className="card" aria-labelledby="market-sell-title">
          <h2 id="market-sell-title">Sell a hero</h2>
          {serial ? (
            <form className="form" onSubmit={sell}>
              <label className="field"><span>Hero</span>
                <select className="wallet-input" value={serial} onChange={(e) => setPick(e.target.value)}>
                  {idle.map((h) => <option key={String(h.serial)} value={String(h.serial)}>{serialLabel(h.serial)} · Generation {String(h.sheet.generation)}</option>)}
                </select>
              </label>
              <label className="field"><span>Price in sats</span>
                <input className="wallet-input" inputMode="numeric" value={priceText} onChange={(e) => setPrice(e.target.value)} />
              </label>
              <EndsIn value={duration} onChange={setDuration} />
              <button type="submit" className="btn primary" disabled={served !== true || busy || !!snap.halted}>List hero</button>
            </form>
          ) : <p className="muted">{snap.loaded ? "An idle hero in your roster can be listed here." : "Reading your heroes…"}</p>}
        </section>

        <section className="card" aria-labelledby="market-bids-title">
          <h2 id="market-bids-title">Your bids</h2>
          {bids.length ? <ul className="market-rows">
            {bids.map((row) => <li key={row.id} data-testid="market-bid">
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
          </ul> : <p className="muted">You have no bids yet.</p>}
        </section>
        {sales.length > 0 && <section className="card" aria-labelledby="market-sales-title">
          <h2 id="market-sales-title">Your sales</h2>
          <ul className="market-rows">
            {sales.map((sale) => <li key={String(sale.serial)} data-testid="market-sale">
              <b>Sold hero {serialLabel(sale.serial)}.</b> You received <b className="market-price">{sats(sale.price)}</b>.
            </li>)}
          </ul>
          <a href="#/wallet">Open wallet</a>
        </section>}
      </div>
    </div>
  );
}

function ItemTermsView({ world, terms, value }: { world: World; terms: ItemTerms; value: bigint }) {
  return (
    <dl className="market-exchange">
      <div><dt>Gives</dt><dd>{gives(world, terms, value)}</dd></div>
      <div><dt>Wants</dt><dd>{wants(world, terms)}</dd></div>
    </dl>
  );
}

function Items({ served, version, retry, open, busy, onCancel, offers }: TabProps & { readonly offers: readonly ItemRow[] }) {
  const game = useGame();
  const { world, player, market } = game;
  const { halted, balance } = useSnapshot(game);
  const trophy = world.manifest.wilds.trophy;
  const gear = world.manifest.gear;
  const assets = [NO_ASSET, trophy, ...(gear?.kinds.map((_, i) => kindId(gear, i + 1)) ?? [])];
  const loadBoard = useCallback(() => readItemBoard(world), [world]);
  const loadWallet = useCallback(() => walletAssets(world, player.wallet), [world, player.wallet]);
  const board = useRead(loadBoard, "Could not read the item board", version, served === true);
  const wallet = useRead(loadWallet, "Could not read the items in your wallet", version);
  const holdings = wallet && "data" in wallet ? wallet.data : undefined;
  const [pickedGive, setGive] = useState(NO_ASSET);
  const [pickedWant, setWant] = useState(trophy);
  const [given, setGiven] = useState("");
  const [wanted, setWanted] = useState("");
  const [duration, setDuration] = useState(DAY);
  const giveOptions = assets.filter((id) => id === NO_ASSET || (holdings?.get(id) ?? 0n) > 0n);
  const give = giveOptions.includes(pickedGive) ? pickedGive : NO_ASSET;
  const wantOptions = assets.filter((id) => id !== give);
  const want = wantOptions.includes(pickedWant) ? pickedWant : wantOptions[0]!;
  const name = (id: string) => id === NO_ASSET ? "Sats" : assetLabel(world, id);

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

  return (
    <div className="market-layout">
      <section className="card market-board" aria-labelledby="market-items-title">
        <h2 id="market-items-title">Item offers</h2>
        <MarketBoard read={board} served={served} retry={retry}>{(rows) => rows.length ? <ul className="market-rows">
          {rows.map(({ terms, coin }) => (
            <li className="market-item" key={`${coin.txid}:${coin.vout}`} data-testid="market-item">
              <ItemTermsView world={world} terms={terms} value={BigInt(coin.value)} />
              <div className="market-item-meta">
                <span className="muted">Ends <End at={terms.notAfter} /></span>
                {sameKey(terms.makerKey, player.key) ? <span className="muted">Your offer</span> : (
                  <button type="button" className="btn primary sm" disabled={busy || !!halted} onClick={() => take({ terms, coin })}>Take</button>
                )}
              </div>
            </li>
          ))}
        </ul> : <p className="muted">No item offers are open right now.</p>}</MarketBoard>
      </section>

      <div className="market-wallet">
        <section className="card" aria-labelledby="market-make-title">
          <h2 id="market-make-title">Make an offer</h2>
          {holdings && <p className="muted market-holdings">In your wallet {assets.filter((id) => id === trophy || (holdings.get(id) ?? 0n) > 0n)
            .map((id) => <span key={id}><b>{count(holdings.get(id) ?? 0n)}</b> {name(id)}</span>)}</p>}
          {wallet && "error" in wallet && <Line status={{ tone: "bad", text: wallet.error }} />}
          <form className="form" onSubmit={make}>
            <div className="market-form-side">
              <label className="field"><span>You give</span>
                <select className="wallet-input" value={give} onChange={(e) => setGive(e.target.value)}>
                  {giveOptions.map((id) => <option key={id} value={id}>{name(id)}</option>)}
                </select>
              </label>
              <label className="field"><span>Give amount</span>
                <input className="wallet-input" inputMode="numeric" value={given} onChange={(e) => setGiven(e.target.value)} />
              </label>
            </div>
            <div className="market-form-side">
              <label className="field"><span>You want</span>
                <select className="wallet-input" value={want} onChange={(e) => setWant(e.target.value)}>
                  {wantOptions.map((id) => <option key={id} value={id}>{name(id)}</option>)}
                </select>
              </label>
              <label className="field"><span>Want amount</span>
                <input className="wallet-input" inputMode="numeric" value={wanted} onChange={(e) => setWanted(e.target.value)} />
              </label>
            </div>
            <EndsIn value={duration} onChange={setDuration} />
            <button type="submit" className="btn primary" disabled={served !== true || busy || !!halted}>Make offer</button>
          </form>
        </section>

        <section className="card" aria-labelledby="market-offers-title">
          <h2 id="market-offers-title">Your offers</h2>
          {offers.length ? <ul className="market-rows">
            {offers.map((row) => <li key={row.id} data-testid="market-offer">
              <div className="market-entry-head"><b>{row.take ? "Your take" : "Your offer"}</b><EntryState row={row} /></div>
              {row.status === "filled" ? <p>You received <b>{wants(world, row.terms)}</b>.</p> : (
                <ItemTermsView world={world} terms={row.terms} value={row.value} />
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
          </ul> : <p className="muted">You have no offers yet.</p>}
        </section>
      </div>
    </div>
  );
}
