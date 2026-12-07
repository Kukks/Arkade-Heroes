/// <reference types="vite/client" />
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { Grace } from "@arkade/keeper";
import { UNCHECKED, auditFixed, liveCheck, type Live } from "../world/audit.ts";
import { parseManifest } from "../world/manifest.ts";
import { finishPending } from "../world/pending.ts";
import { openWorld, type World } from "../world/world.ts";
import { controlHints, worldServer } from "./coordination.ts";
import { Game } from "./game.ts";
import { Arena } from "./pages/Arena.tsx";
import { ArenaDeath } from "./pages/ArenaDeath.tsx";
import { Breed } from "./pages/Breed.tsx";
import { CompareHeroes } from "./pages/CompareHeroes.tsx";
import { FamilyTree, PublicFamilyTree } from "./pages/FamilyTree.tsx";
import { Fight } from "./pages/Fight.tsx";
import { Forge } from "./pages/Forge.tsx";
import { Gallery } from "./pages/Gallery.tsx";
import { Grave } from "./pages/Grave.tsx";
import { Graveyard } from "./pages/Graveyard.tsx";
import { HeroPage } from "./pages/HeroPage.tsx";
import { Hunt } from "./pages/Hunt.tsx";
import { Market } from "./pages/Market.tsx";
import { Play } from "./pages/Play.tsx";
import { PublicHero } from "./pages/PublicHero.tsx";
import { Roster } from "./pages/Roster.tsx";
import { Offers, Summon } from "./pages/Summon.tsx";
import { WalletPage } from "./pages/WalletPage.tsx";
import { Welcome } from "./pages/Welcome.tsx";
import { startupReason } from "./plain.ts";
import { GameContext, go, sats, useSnapshot } from "./state.ts";
import { SessionStrip } from "./ui/SessionStrip.tsx";
import { destinationOf, normalPhrase, openPlayer, pinnedExecutor, pinnedWorld, storePhrase, storedPhrase, worldRefusal } from "./wallet.ts";
import "./app.css";

const NAV = [["/", "Roster"], ["/play", "Play"], ["/wallet", "Wallet"]] as const;
const PLAYING = /^\/(play|summon|hunt|arena|breed|compare|family|graveyard|grave|fight|forge|market)(\/|$)/;

const MAINNET = "bitcoin";
const explorer: string | undefined = import.meta.env.VITE_EXPLORER;
const EXECUTOR = pinnedExecutor(import.meta.env);

const AUDIT_FAILED = "This world failed its audit.";

/** `why` is set when the audit failed: the world opens for the player's own sats alone. */
type Opened = { readonly world: World; readonly live: Live; readonly why?: string };
type Boot = { phase: "loading" } | { phase: "failed"; what: string; why: string; final: boolean } | { phase: "ready"; world: World };

async function step<T>(what: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw { what, why: startupReason(e) };
  }
}

const refuse = (why: string) => ({ what: "This page opens only the world it was built for.", why, final: true });

async function openPinnedWorld(): Promise<World> {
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
  const manifest = await step("The world file is not valid.", () => parseManifest(json));
  return step("The operator does not run this world.", () =>
    openWorld(manifest, { operator: new RestArkProvider(manifest.operator), indexer: new RestIndexerProvider(manifest.operator) }));
}

async function auditWorld(world: World): Promise<Opened> {
  try {
    const hints = controlHints();
    const finished = await finishPending(world, new Grace(0));
    // ponytail: the indexer lists a completed spend's outputs within about 100 ms; a slower one fails this audit once and "Try again" passes
    if (finished.length) await new Promise((r) => setTimeout(r, 500));
    await auditFixed(world);
    const live = await liveCheck(world, await hints, true);
    void worldServer();
    return { world, live };
  } catch (e) {
    void worldServer();
    return { world, live: UNCHECKED, why: startupReason(e) };
  }
}

const sessions = new Map<string, Promise<Game>>();
function session({ world, live, why }: Opened, phrase: string, explorer: string): Promise<Game> {
  let s = sessions.get(phrase);
  if (!s) {
    s = (async () => {
      const { operator, network, renewWindow } = world.manifest;
      const player = await openPlayer(phrase, { operator, explorer, mainnet: network === MAINNET, renewWindow, executor: EXECUTOR });
      const game = new Game(world, player, await destinationOf(world.worldId, player), worldServer(), live, why !== undefined, EXECUTOR);
      game.start();
      return game;
    })();
    s.catch(() => sessions.delete(phrase));
    sessions.set(phrase, s);
  }
  return s;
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
  // Breed reads the lane without subscribing, so it re-renders from here when a lane closes or the page halts.
  useSyncExternalStore(game instanceof Game ? game.subscribe : idle, () => (game instanceof Game ? game.lane?.id : undefined));

  useEffect(() => {
    let live = true;
    setBoot({ phase: "loading" });
    openPinnedWorld().then(
      (world) => live && setBoot({ phase: "ready", world }),
      (e: { what?: string; why?: string; final?: boolean }) => live && setBoot({ phase: "failed", what: e.what ?? "Could not start.", why: e.why ?? startupReason(e), final: e.final === true }),
    );
    return () => { live = false; };
  }, [attempt]);

  const world = boot_.phase === "ready" ? boot_.world : null;
  const opened = audited?.world === world ? audited : null;
  const reading = hero || family || compare;
  const auditNeeded = Boolean(phrase || !reading);
  useEffect(() => {
    if (!world || !auditNeeded || opened) return;
    let active = true;
    void auditWorld(world).then((result) => { if (active) setAudited(result); });
    return () => { active = false; };
  }, [world, auditNeeded, opened]);

  useEffect(() => {
    if (!opened || !phrase) return;
    if (!explorer) return setGame({ error: "no explorer is configured for this build (VITE_EXPLORER)" });
    let live = true;
    setGame(null);
    session(opened, phrase, explorer).then((g) => live && setGame(g), (e: unknown) => live && setGame({ error: startupReason(e) }));
    return () => { live = false; };
  }, [opened, phrase, attempt]);

  const enter = useCallback((p: string) => {
    const held = storePhrase(p);
    if (held !== normalPhrase(p)) setNotice("This browser already holds a wallet, opened in another tab. That wallet is open here; the phrase you entered was not saved.");
    setPhrase(held);
    go("/");
  }, []);

  const tab = path === "/wallet" ? "/wallet" : PLAYING.test(path) ? "/play" : "/";
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [path]);

  const retry = () => setAttempt((n) => n + 1);
  // Reloaded, not re-audited: the session this page holds was opened for a world that failed its audit, and keeps that world's refusals.
  const unaudited = opened?.why === undefined ? undefined : <Failure what={AUDIT_FAILED} why={opened.why} retry={() => location.reload()} />;
  const browsing = !(game instanceof Game) || unaudited !== undefined;
  const comparisonGame = compare && game instanceof Game && game.world === world && !unaudited ? game : undefined;
  const comparisonHeroes = useSyncExternalStore(comparisonGame?.subscribe ?? idle, () => comparisonGame?.snapshot.heroes);

  let page;
  if (route === "/gallery") page = <Gallery />;
  else if (/^\/fight(\?|$)/.test(route)) page = <Fight key={route} route={route} />;
  else if (boot_.phase === "loading") page = <p className="status-line"><span className="dot wait" />Opening the world…</p>;
  else if (boot_.phase === "failed") page = <Failure what={boot_.what} why={boot_.why} retry={boot_.final ? undefined : retry} />;
  else if (compare) page = <CompareHeroes key={compare[1]} world={boot_.world} serial={BigInt(compare[1]!)} opponent={opponent} heroes={comparisonHeroes} />;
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
    page = hero ? <HeroPage key={hero[1]} serial={BigInt(hero[1]!)} panel={query.get("panel")} />
      : grave ? <Grave serial={BigInt(grave[1]!)} />
      : family ? <FamilyTree serial={familySerial} origin={origin} />
      : path === "/play" ? <Play />
      : path === "/summon" ? <Summon />
      : path === "/wallet" ? <WalletPage />
      : path === "/hunt" ? <Hunt route={route} />
      : /^\/arena(\/|$)/.test(path) ? (query.get("mode") === "death" ? <ArenaDeath route={route} /> : <Arena route={route} />)
      : path === "/breed" ? <Breed route={route} />
      : path === "/graveyard" ? <Graveyard route={route} />
      : path === "/forge" ? <Forge />
      : path === "/market" ? <Market route={route} />
      : <Roster showMoves={game.world.sources.length > 0} />;
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/"><span aria-hidden="true" />Arkade Heroes</a>
        {game instanceof Game && !unaudited && (
          <nav className="nav" aria-label="Main">
            {NAV.map(([to, label]) => (
              <a key={to} href={`#${to}`} className={tab === to ? "active" : undefined} aria-current={path === to ? "page" : undefined}>{label}</a>
            ))}
          </nav>
        )}
        {!(game instanceof Game) && reading && (
          <nav className="nav" aria-label="Main"><a href="#/">Play</a></nav>
        )}
        <span className="spacer" />
        {world && world.manifest.network !== MAINNET && <span className="chip net">{world.manifest.network}</span>}
        {game instanceof Game && <WalletPill game={game} />}
      </header>
      {game instanceof Game && <SessionStrip game={game} />}
      <main className="content">
        {notice && <p className="status-line" role="status"><span className="dot info" />{notice}</p>}
        {game instanceof Game && <RefreshError game={game} />}
        {game instanceof Game && <Halted game={game} />}
        {/* Always rendered, so a page shown before the wallet opens keeps its state when the game arrives. */}
        <GameContext.Provider value={game instanceof Game ? game : null}>{page}</GameContext.Provider>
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
