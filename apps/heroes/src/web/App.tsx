/// <reference types="vite/client" />
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { World } from "../world/world.ts";
import type { Game } from "./game.ts";
import type { Opened } from "./online.ts";
import { Fight } from "./pages/Fight.tsx";
import { Gallery } from "./pages/Gallery.tsx";
import { Icon, SoundToggle } from "./ui/GameHud.tsx";
import { Trials } from "./pages/Trials.tsx";
import { Welcome } from "./pages/Welcome.tsx";
import { startupReason } from "./plain.ts";
import { GameContext, go, sats, useSnapshot } from "./state.ts";
import { normalPhrase, pinnedWorld, storePhrase, storedPhrase, worldRefusal } from "./wallet-local.ts";
import "./app.css";

const Guide = lazy(() => import("./guide/Guide.tsx"));
const Showcase = lazy(() => import("./pages/Showcase.tsx"));

const NAV = [["/", "Roster", "roster"], ["/play", "Play", "play"], ["/trials", "Trials", "trials"], ["/wallet", "Wallet", "wallet"]] as const;
const PLAYING = /^\/(play|summon|hunt|arena|breed|compare|family|graveyard|grave|fight|forge|market)(\/|$)/;

const MAINNET = "bitcoin";
const explorer: string | undefined = import.meta.env.VITE_EXPLORER;

const AUDIT_FAILED = "This world failed its audit.";
const DOWNLOAD_FAILED = "Could not load online play.";

type Ready = { phase: "ready"; world: World; online: typeof import("./online.ts") };
type Boot = { phase: "loading" } | { phase: "failed"; what: string; why: string; final: boolean } | Ready;

async function step<T>(what: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw { what, why: startupReason(e) };
  }
}

const refuse = (why: string) => ({ what: "This page opens only the world it was built for.", why, final: true });

async function openPinnedWorld(): Promise<Ready> {
  let pin: string | undefined;
  try {
    pin = pinnedWorld(import.meta.env);
  } catch (e) {
    throw refuse((e as Error).message);
  }
  const bytes = await step("Could not load the world file.", async () => {
    const res = await fetch("/world.json");
    if (!res.ok) throw Object.assign(new Error(`the server answered ${res.status}`), { status: res.status });
    return res.arrayBuffer();
  });
  const refused = await worldRefusal(bytes, pin);
  if (refused) throw refuse(refused);
  const json = await step("Could not load the world file.", () => JSON.parse(new TextDecoder().decode(bytes)) as unknown);
  // Paint the free game first. An absent, unreadable or mismatched world needs no SDK.
  const online = await step(DOWNLOAD_FAILED, () => import("./online.ts"));
  const manifest = await step("The world file is not valid.", () => online.parseManifest(json));
  const world = await step("The operator does not run this world.", () => online.connect(manifest));
  return { phase: "ready", world, online };
}

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash.replace(/^#/, "") || "/";
}

function RefreshError({ game }: { game: Game }) {
  const error = useSnapshot(game).refreshError;
  return error && <p className="status-line" role="status"><span className="dot bad" />{error}. Showing what we last saw.</p>;
}

function Halted({ game }: { game: Game }) {
  const halted = useSnapshot(game).halted;
  return halted && <p className="status-line" role="alert"><span className="dot bad" />No hero can be summoned or bred, and no item forged, until this world passes its audit again; your heroes play on. What went wrong: {halted}</p>;
}

const idle = () => () => {};

function Failure({ what, why, retry }: { what: string; why: string; retry: (() => void) | undefined }) {
  return (
    <section className="card err-card" role="alert">
      <h2>{what}</h2>
      <p className="muted">Nothing can be paid for until this is fixed. What went wrong:</p>
      <p className="mono why">{why}</p>
      {retry && <div className="btn-row"><button type="button" className="btn primary" onClick={retry}>Try again</button></div>}
    </section>
  );
}

export function App() {
  const route = useHash();
  const at = route.indexOf("?");
  const path = at < 0 ? route : route.slice(0, at);
  const query = new URLSearchParams(at < 0 ? "" : route.slice(at + 1));
  const hero = /^\/hero\/(\d+)$/.exec(path), family = /^\/family\/([1-9]\d*)$/.exec(path);
  const compare = /^\/compare\/([1-9]\d*)$/.exec(path);
  const withHero = compare ? query.get("with") : null;
  const opponent = withHero && /^[1-9]\d*$/.test(withHero) ? BigInt(withHero) : undefined;
  const familySerial = family ? BigInt(family[1]!) : 0n;
  const from = query.get("from");
  const origin = from && /^[1-9]\d*$/.test(from) ? BigInt(from) : familySerial;
  const [boot_, setBoot] = useState<Boot>({ phase: "loading" });
  const [audited, setAudited] = useState<Opened | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [phrase, setPhrase] = useState(storedPhrase);
  const [notice, setNotice] = useState<string | null>(null);
  const [game, setGame] = useState<Game | { error: string } | null>(null);
  const standalone = path === "/trials" || path === "/gallery" || path === "/fight" || path === "/guide" || path === "/showcase";
  // A direct guest link needs no world. Once requested, keep the same session through every route.
  const [requested, setRequested] = useState(!standalone || Boolean(phrase));
  useEffect(() => { if (!standalone) setRequested(true); }, [standalone]);

  const online = boot_.phase === "ready" ? boot_.online : null;
  const active = online && game instanceof online.Game ? game : null;
  // Breed reads the lane without subscribing, so it re-renders from here when a lane closes or the page halts.
  useSyncExternalStore(active?.subscribe ?? idle, () => active?.lane?.id);

  useEffect(() => {
    if (!requested) return;
    let live = true;
    setBoot({ phase: "loading" });
    openPinnedWorld().then(
      (ready) => live && setBoot(ready),
      (e: { what?: string; why?: string; final?: boolean }) => live && setBoot({ phase: "failed", what: e.what ?? "Could not start.", why: e.why ?? startupReason(e), final: e.final === true }),
    );
    return () => { live = false; };
  }, [attempt, requested]);

  const world = boot_.phase === "ready" ? boot_.world : null;
  const opened = audited?.world === world ? audited : null;
  const reading = hero || family || compare;
  const auditNeeded = Boolean(phrase || (!reading && !standalone));
  useEffect(() => {
    if (!online || !world || !auditNeeded || opened) return;
    let live = true;
    void online.auditWorld(world).then((result) => { if (live) setAudited(result); });
    return () => { live = false; };
  }, [online, world, auditNeeded, opened]);

  useEffect(() => {
    if (!online || !opened || !phrase) return;
    if (!explorer) return setGame({ error: "no explorer is configured for this build (VITE_EXPLORER)" });
    let live = true;
    setGame(null);
    online.session(opened, phrase, explorer).then((g) => live && setGame(g), (e: unknown) => live && setGame({ error: startupReason(e) }));
    return () => { live = false; };
  }, [online, opened, phrase, attempt]);

  const enter = useCallback((p: string) => {
    const held = storePhrase(p);
    if (held !== normalPhrase(p)) setNotice("This browser already holds a wallet, opened in another tab. That wallet is open here; the phrase you entered was not saved.");
    setPhrase(held);
    if (path !== "/arena/accept") go("/");
  }, [path]);

  const tab = path === "/trials" ? "/trials" : path === "/wallet" ? "/wallet" : PLAYING.test(path) ? "/play" : "/";
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [path]);

  const retry = () => {
    // A failed module import may stay cached until the document is reloaded.
    if (boot_.phase === "failed" && boot_.what === DOWNLOAD_FAILED) location.reload();
    else setAttempt((n) => n + 1);
  };
  // Reloaded, not re-audited: the session this page holds was opened for a world that failed its audit, and keeps that world's refusals.
  const unaudited = opened?.why === undefined ? undefined : <Failure what={AUDIT_FAILED} why={opened.why} retry={() => location.reload()} />;
  const browsing = !active || unaudited !== undefined;
  const comparisonGame = compare && active && active.world === world && !unaudited ? active : undefined;
  const comparisonHeroes = useSyncExternalStore(comparisonGame?.subscribe ?? idle, () => comparisonGame?.snapshot.heroes);

  let page;
  const guest = !phrase && !unaudited && (path === "/" || path === "/arena/accept");
  const failed = boot_.phase === "failed" && <Failure what={boot_.what} why={boot_.why} retry={boot_.final ? undefined : retry} />;
  if (path === "/trials") page = <Trials query={query} key={route} />;
  else if (path === "/guide") page = <Suspense fallback={<p role="status">Opening the field guide…</p>}><Guide query={query} /></Suspense>;
  else if (guest) page = opened ? <Welcome onEnter={enter} invite={path === "/arena/accept"} />
    : <Welcome offline={failed ? <details className="page-disclosure" open={Boolean(import.meta.env.VITE_WORLD) || (boot_.phase === "failed" && boot_.what === "The operator does not run this world.")}><summary>Online world unavailable</summary>{failed}</details>
      : <p className="status-line"><span className="dot wait" />Opening the world…</p>} />;
  else if (path === "/gallery") page = <Gallery key={route} query={query} />;
  else if (path === "/showcase") page = <Suspense fallback={<p role="status">Opening the book…</p>}>
    <Showcase key={route} query={query} />
  </Suspense>;
  else if (/^\/fight(\?|$)/.test(route)) page = <Fight key={route} route={route} />;
  else if (boot_.phase === "loading") page = <p className="status-line"><span className="dot wait" />Opening the world…</p>;
  else if (boot_.phase === "failed") page = failed;
  else {
    const { Arena, ArenaDeath, Breed, CompareHeroes, FamilyTree, PublicFamilyTree, Forge, FormBook, Grave,
      Graveyard, HeroPage, Hunt, Market, Play, PublicHero, Roster, Offers, Summon, WalletPage } = boot_.online;
    if (compare) page = <CompareHeroes key={compare[1]} world={boot_.world} serial={BigInt(compare[1]!)} opponent={opponent}
      even={query.get("level") === "10"} gear={query.getAll("gear").join(",")} heroes={comparisonHeroes} />;
    else if (browsing && hero) page = <PublicHero key={hero[1]} world={boot_.world} serial={BigInt(hero[1]!)} />;
    else if (browsing && family) page = <PublicFamilyTree world={boot_.world} serial={familySerial} origin={origin} />;
    else if (!opened) page = <p className="status-line"><span className="dot wait" />Checking the world…</p>;
    else if (!phrase) page = unaudited ?? <Welcome onEnter={enter} />;
    else if (game === null) page = <p className="status-line"><span className="dot wait" />Opening your wallet…</p>;
    else if ("error" in game) page = <Failure what="Could not open your wallet." why={game.error} retry={retry} />;
    // Nothing of this world is played until it passes its audit again; what the player has in it is still theirs to take back.
    else if (unaudited) page = <>{unaudited}<Offers /><WalletPage /></>;
    else {
      const grave = /^\/grave\/(\d+)$/.exec(path);
      page = hero ? <HeroPage key={hero[1]} serial={BigInt(hero[1]!)} panel={query.get("panel")} item={query.get("item")} />
        : grave ? <Grave serial={BigInt(grave[1]!)} />
        : family ? <FamilyTree serial={familySerial} origin={origin} />
        : path === "/play" ? <Play />
        : path === "/collection" ? <FormBook key={route} query={query} />
        : path === "/summon" ? <Summon />
        : path === "/wallet" ? <WalletPage />
        : path === "/hunt" ? <Hunt route={route} />
        : /^\/arena(\/|$)/.test(path) ? (query.get("mode") === "death" ? <ArenaDeath route={route} /> : <Arena route={route} />)
        : path === "/breed" ? <Breed route={route} />
        : path === "/graveyard" ? <Graveyard route={route} />
        : path === "/forge" ? <Forge route={route} key={route} />
        : path === "/market" ? <Market route={route} />
        : <Roster showMoves={game.world.sources.length > 0} />;
    }
  }

  return (
    <>
      <header className={guest ? "topbar title-bar" : "topbar"}>
        {!guest && <a className="brand" href="#/"><Icon name="crown" />Arkade Heroes</a>}
        {active && !unaudited && (
          <nav className="nav" aria-label="Main">
            {NAV.map(([to, label, icon]) => (
              <a key={to} href={`#${to}`} className={tab === to ? "active" : undefined} aria-current={path === to ? "page" : undefined}><Icon name={icon} />{label}</a>
            ))}
          </nav>
        )}
        {!active && reading && (
          <nav className="nav" aria-label="Main"><a href="#/">Play</a></nav>
        )}
        <span className="spacer" />
        {world && world.manifest.network !== MAINNET && <span className="chip net">{world.manifest.network}</span>}
        {active && <WalletPill game={active} />}
        <SoundToggle />
      </header>
      {active && online && <online.SessionStrip game={active} />}
      <main className={guest ? "content title-content" : "content"}>
        {notice && <p className="status-line" role="status"><span className="dot info" />{notice}</p>}
        {active && <RefreshError game={active} />}
        {active && <Halted game={active} />}
        {/* Always rendered, so a page shown before the wallet opens keeps its state when the game arrives. */}
        <GameContext.Provider value={active}>
          <div className="page-arrival" key={path}>{page}</div>
        </GameContext.Provider>
      </main>
    </>
  );
}

function WalletPill({ game }: { game: Game }) {
  const s = useSnapshot(game);
  return (
    <a className="pill on" href="#/wallet" aria-label={`Wallet balance: ${s.balance === null ? "loading" : sats(s.balance)}`}>
      <span className="dot" />
      <span className="bal">{s.balance === null ? "…" : sats(s.balance)}</span>
    </a>
  );
}
