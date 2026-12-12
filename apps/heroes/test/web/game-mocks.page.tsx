import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { EVMNET, roundAt } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { hex } from "@scure/base";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";
import "../../src/web/theme.css";
import "../../src/web/app.css";
import { breedsOf } from "../../src/engine/breed.ts";
import { K } from "../../src/engine/fight.ts";
import vectors from "../../src/engine/fight-vectors.json" with { type: "json" };
import { expressed, gen0Genome, Locus } from "../../src/engine/genome.ts";
import { BREEDS, CARRIER, eggSheet, eggState, serialOf } from "../../src/world/kernel.ts";
import type { Coin, Hero } from "../../src/world/ledger.ts";
import type { Manifest } from "../../src/world/manifest.ts";
import { kindId } from "../../src/world/forge.ts";
import { HUNT_ENERGY, huntTerms, resolveHunt } from "../../src/world/wilds.ts";
import { assetIds } from "../../src/world/world.ts";
import { listing } from "../listing.ts";
import { fightPath } from "../../src/web/fight-link.ts";
import { type Game, type Snapshot, isEgg, nowSeconds } from "../../src/web/game.ts";
import Guide from "../../src/web/guide/Guide.tsx";
import Showcase from "../../src/web/pages/Showcase.tsx";
import { Arena } from "../../src/web/pages/Arena.tsx";
import { ArenaDeath } from "../../src/web/pages/ArenaDeath.tsx";
import { Breed } from "../../src/web/pages/Breed.tsx";
import { CompareHeroesView, type CompareRecord } from "../../src/web/pages/CompareHeroes.tsx";
import { FamilyTreeView, type FamilyMember } from "../../src/web/pages/FamilyTree.tsx";
import { Fight } from "../../src/web/pages/Fight.tsx";
import { Forge } from "../../src/web/pages/Forge.tsx";
import { FormBook } from "../../src/web/pages/FormBook.tsx";
import { HeroPage } from "../../src/web/pages/HeroPage.tsx";
import { Hunt } from "../../src/web/pages/Hunt.tsx";
import { followed, outcomeOf } from "../../src/web/panels/hunt.ts";
import { Play } from "../../src/web/pages/Play.tsx";
import { Roster } from "../../src/web/pages/Roster.tsx";
import { Summon } from "../../src/web/pages/Summon.tsx";
import { Trials } from "../../src/web/pages/Trials.tsx";
import { Gallery } from "../../src/web/pages/Gallery.tsx";
import { Icon, SoundToggle } from "../../src/web/ui/GameHud.tsx";
import { MainNav } from "../../src/web/ui/MainNav.tsx";
import { Welcome } from "../../src/web/pages/Welcome.tsx";
import { GameContext, sats } from "../../src/web/state.ts";
import { MockDuel } from "./mock-duel.tsx";
import { MockMarket, mockMarketClient, mockMarketDestination, mockMarketFetch, mockMarketState } from "./mock-market.tsx";
import { MockWallet } from "./mock-wallet.tsx";
import "./game-mocks.css";

const vector = vectors[32]!;
const genomeA = hex.decode(vector.a.genome);
const genomeB = hex.decode(vector.b.genome);
const genomeC = gen0Genome(hex.decode(vectors[16]!.seed));
const fight = fightPath({
  seed: hex.decode(vector.seed),
  a: { genome: genomeA, level: vector.a.level },
  b: { genome: genomeB, level: vector.b.level },
  rounds: 6,
});
const featuredHero = serialOf(0n, 7n);
const heroRoute = `/hero/${featuredHero}`;
const recordRoute = `${heroRoute}?panel=record`;
const practiceRoute = `${heroRoute}?panel=practice`;
const familyRoute = `/family/${featuredHero}`;
const compareRoute = `/compare/${featuredHero}?with=${serialOf(0n, 12n)}`;
const SCREENS = [
  { label: "Play", route: "/play" },
  { label: "Welcome", route: "/welcome" },
  { label: "Sky Trials", route: "/trials" },
  { label: "Gallery", route: "/gallery" },
  { label: "Roster", route: "/" },
  { label: "Form book", route: "/collection" },
  { label: "Hero", route: heroRoute },
  { label: "Hero record", route: recordRoute },
  { label: "Family tree", route: familyRoute },
  { label: "Compare", route: compareRoute },
  { label: "Hunt", route: `/hunt?hero=${serialOf(0n, 7n)}` },
  { label: "Practice", route: practiceRoute },
  { label: "Arena", route: "/arena" },
  { label: "Hatchery", route: "/summon" },
  { label: "Breeding", route: "/breed" },
  { label: "Forge", route: "/forge" },
  { label: "Market", route: "/market?tab=items" },
  { label: "Wallet", route: "/wallet" },
  { label: "Fight replay", route: fight },
] as const;
const NOTES_KEY = "arkade-heroes:mock-review-notes";
const ACCENT_KEY = "arkade-heroes:mock-review-accent";
const DEFAULT_ACCENT = "#35f0d0";
const PAGE = location.pathname;
const program = (byte: string) => "5120" + byte.repeat(32);
const asset = (byte: string) => byte.repeat(32) + "0000";
const lane = { id: 0n, seqSupply: 1000n, treasury: "ab".repeat(32), price: 2500n, script: program("0a"), breedPrice: 880n };
const gear = {
  txid: "92".repeat(32), ctrl: asset("92"), script: program("0b"),
  kinds: [
    { name: "Iron Blade", price: 6n }, { name: "Oak Ward", price: 6n },
    { name: "Swift Boots", price: 4n }, { name: "Lucky Charm", price: 9n },
  ],
};
const manifest = {
  network: "regtest", operator: "https://fixtures.invalid", signer: "", genesis: "33".repeat(32), publisher: "", renewWindow: 43_200,
  lanes: [lane], wilds: { trophy: asset("91"), stockWindow: 50_400 }, duel: { poolWindow: 68_400, roundCap: 20 },
  deathMatch: { poolWindow: 68_400 }, gear,
} satisfies Manifest;
const key = new Uint8Array(32).fill(1);
const assets = assetIds(manifest.genesis);
const coin = (txid: string, value: number, script: string, holdings: Coin["assets"] = []): Coin => ({
  txid, vout: 0, value, script, isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: nowSeconds() + 172_800,
  assets: holdings, commitmentTxids: [],
});
const makeHero = (number: bigint, genome?: Uint8Array, generation = 0, level = 0, owner = key): Hero => {
  const serial = serialOf(0n, number);
  const round = roundAt(nowSeconds() + 50, EVMNET);
  const sheet = eggSheet(serial, owner, owner);
  const state = eggState(serial, BigInt(round));
  const breedsLeft = genome && generation > 0 ? BigInt(breedsOf(expressed(genome, Locus.VITALITY), generation)) : BREEDS;
  const items = number === 7n && new URLSearchParams(location.search).has("duelGear")
    ? gear.kinds.map((_, i) => ({ assetId: kindId(gear, i + 1), amount: "1" })) : [];
  return {
    serial, slot: 0, coin: coin(number.toString(16).padStart(64, "0"), genome ? 6100 : Number(CARRIER), program("0c"),
      [{ assetId: assets.hero, amount: String(serial) }, ...items]),
    sheet: genome ? { ...sheet, genome, generation: BigInt(generation) } : sheet,
    state: genome ? { ...state, mode: Mode.IDLE, xp: BigInt(level * level * K.LEVEL_DIV), breedsLeft } : state,
  };
};
const params = new URLSearchParams(location.search);
function huntReplay(scenario: string) {
  const level = scenario === "rookie" ? 2 : scenario === "loss" ? 4 : scenario === "cap" ? K.LEVEL_CAP : 3;
  const hero = makeHero(7n, hex.decode("0000000000000000000000002000000030001800000000000000020008000000"), 0, level);
  const xp = (hero.state.xp as bigint) + (scenario === "cap" || scenario === "freed" ? 100n : 0n);
  const returned = { ...hero, state: { ...hero.state, xp } };
  const element = 1, depth = 3;
  const hunter = { ...returned, terms: huntTerms(element, depth), state: { ...returned.state, sessionEnergy: HUNT_ENERGY, sessionStart: BigInt(nowSeconds()) } };
  const draw = scenario === "rookie" ? 13 : scenario === "loss" ? 2 : 184;
  const { round, outcome } = resolveHunt(hunter, Uint8Array.of(draw, 2, ...new Uint8Array(46)));
  const hunt = { hunter, version: "wilds.1", round, element, depth };
  followed.set(hero.serial, scenario === "freed" ? { kind: "freed", hunt } : { kind: "settled", hunt, outcome: outcomeOf(outcome)! });
  return returned;
}
const first = params.has("huntReplay") ? huntReplay(params.get("huntReplay")!)
  : params.has("rookie") ? makeHero(7n, new Uint8Array(32)) : makeHero(7n, genomeA, 4, vector.a.level);
const second = makeHero(12n, genomeB, 5, vector.b.level);
function nursery() {
  const sire = makeHero(6n, gen0Genome(hex.decode(vectors[4]!.seed)));
  const parents = params.has("solo") ? [first] : [
    { ...first, sheet: { ...first.sheet, sire: sire.serial } }, second, sire, makeHero(14n, genomeC),
  ];
  return params.has("lowPurses") ? parents.map(h => ({ ...h, coin: { ...h.coin, value: Number(CARRIER) } })) : parents;
}
const newcomer = params.has("newcomer");
const noLane = newcomer && params.has("noLane");
const stuck = newcomer && params.has("stuckOffer");
const cost = lane.price + CARRIER;
const defaults = newcomer ? [] : params.has("nursery") ? nursery() : [first, second];
const duelRivals = new URLSearchParams(location.search).has("joinDuel") ? [
  makeHero(24n, genomeC, 0, 78, new Uint8Array(32).fill(24)),
  makeHero(25n, genomeB, 2, 19, new Uint8Array(32).fill(25)),
] as const : undefined;
const hatchNumber = duelRivals ? 26n : 24n;
const familyMember = (number: bigint, generation: number, genome: Uint8Array, dam = 0n, sire = 0n): FamilyMember => ({
  serial: serialOf(0n, number), generation, genome,
  dam: dam ? serialOf(0n, dam) : 0n, sire: sire ? serialOf(0n, sire) : 0n,
});
const family = [
  familyMember(7n, 4, genomeA, 5n, 6n),
  familyMember(12n, 5, genomeB, 7n, 9n),
  familyMember(5n, 3, genomeC, 3n, 4n),
  familyMember(6n, 0, genomeB),
  familyMember(3n, 2, genomeB, 2n, 1n),
  { ...familyMember(4n, 0, genomeA), fate: "retired" as const },
  familyMember(2n, 1, genomeC, 1n, 8n),
  familyMember(1n, 0, genomeA),
  familyMember(8n, 0, genomeB),
  familyMember(9n, 0, genomeC),
];
const readFamily = async (serial: bigint) => family.find((member) => member.serial === serial);
let snapshot: Snapshot = {
  heroes: newcomer && params.has("firstEgg") ? [makeHero(hatchNumber)] : defaults,
  offers: newcomer && (params.has("pendingOffer") || stuck) ? [coin("69".repeat(32), Number(cost), program("11"))] : [],
  balance: !newcomer ? 18430 : params.has("checkingFunds") ? null
    : params.has("readyFunds") ? Number(cost) : params.has("partialFunds") ? 900 : 0,
  recoverable: 0, loaded: true,
  refreshError: newcomer && params.has("staleFunds") ? "Ledger is unavailable" : null,
  unlisted: newcomer && params.has("unlisted") ? ["70".repeat(32)] : [], problems: new Map(), halted: null,
};
const readComparison = async (serial: bigint): Promise<CompareRecord | undefined> => {
  const hero = snapshot.heroes.find((entry) => entry.serial === serial) ?? duelRivals?.find((entry) => entry.serial === serial);
  return hero && { hero };
};
const subscriptions = new Set<() => void>();
function update(changes: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...changes };
  subscriptions.forEach((notify) => notify());
}

const walletCoin = {
  txid: "68".repeat(32), vout: 0, value: snapshot.balance,
  assets: newcomer ? [] : [{ assetId: manifest.wilds.trophy, amount: 8n }, { assetId: kindId(gear, 1), amount: 1n }],
};
const forgeCoin = coin("47".repeat(32), 330, gear.script, [{ assetId: gear.ctrl, amount: "1" }]);
const walletScript = program("0d");
const demoContract = {
  pkScript: hex.decode(program("0e")),
  vtxoScript: { functionByName: () => ({ arkadeScript: Uint8Array.of(0x51) }) },
};
const fixture = {
  lane: noLane ? undefined : lane, cost: noLane ? undefined : cost, noLane: (closed: string) => closed,
  dest: mockMarketDestination, market: mockMarketState,
  world: listing({
    manifest, assets, worldId: key, sources: [], client: mockMarketClient,
    duel: { ...demoContract, pkScript: hex.decode(program("0f")) },
    deathMatch: { ...demoContract, pkScript: hex.decode(program("10")) },
    offer: () => ({ ...demoContract, pkScript: hex.decode(program("11")) }),
    heroScript: () => hex.decode(program("0c")), hero: () => demoContract, fund: () => demoContract,
  }),
  player: {
    key, program: key,
    wallet: {
      getSpendableVtxos: async () => new URLSearchParams(location.search).has("emptyTrophies") ? [{ ...walletCoin, assets: [] }] : [walletCoin],
      getWalletScripts: async () => [walletScript],
    },
  },
  closed: new Set<bigint>(noLane ? [lane.id] : []), closedForge: new Set<string>(),
  get snapshot() { return snapshot; },
  subscribe: (notify: () => void) => {
    subscriptions.add(notify);
    return () => { subscriptions.delete(notify); };
  },
  summonable: (offer: Coin) => !stuck && snapshot.offers.includes(offer),
  offerAcknowledged: (offer: Coin) => !stuck && snapshot.offers.includes(offer),
  offerNotice: () => undefined,
  inFlight: (snap: Snapshot) => snap.heroes.some(isEgg) || (!stuck && snap.offers.length > 0) || snap.unlisted.length > 0,
  pay: async () => {
    const egg = makeHero(hatchNumber);
    update({ heroes: [...defaults, egg], balance: newcomer ? 0 : 18430 - Number(cost) });
  },
  signer: () => async () => { throw new Error("This design mock has no signing keys."); },
};

function installFixtureReads() {
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET") return Response.json({ error: "The mock does not submit transactions." }, { status: 403 });
    const market = mockMarketFetch(url, gear, manifest.wilds.trophy);
    if (market) return market;
    if (url.pathname === "/api/health") return Response.json({ ok: true });
    if (url.pathname === "/api/studs") return Response.json({ studs: [] });
    if (url.pathname === "/api/orders") return Response.json({ orders: [] });
    if (url.pathname === "/v1/indexer/vtxos") {
      const selected = url.searchParams.get("assetIds") === gear.ctrl ? forgeCoin
        : url.searchParams.getAll("scripts").includes(walletScript) ? coin(walletCoin.txid, snapshot.balance ?? 0, walletScript,
          walletCoin.assets.map(({ assetId, amount }) => ({ assetId, amount: String(amount) })))
        : undefined;
      const vtxos = selected ? [{
        ...selected, outpoint: { txid: selected.txid, vout: selected.vout }, amount: selected.value,
      }] : [];
      return Response.json({ vtxos });
    }
    return Response.json({ error: "No fixture for this request." }, { status: 404 });
  };
}

function useRoute() {
  const read = () => location.hash.slice(1) || (newcomer ? "/" : "/play");
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const change = () => setRoute(read());
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);
  return route;
}

function MockCanvas() {
  const route = useRoute();
  const snap = useSyncExternalStore(fixture.subscribe, () => fixture.snapshot);
  const [path, search] = route.split("?");
  const params = new URLSearchParams(search);
  const hero = /^\/hero\/(\d+)$/.exec(path ?? "");
  const member = /^\/family\/(\d+)$/.exec(path ?? "");
  const comparison = /^\/compare\/(\d+)$/.exec(path ?? "");
  const other = params.get("with");
  const opponent = other && /^\d+$/.test(other) ? BigInt(other) : undefined;
  const familySerial = member ? BigInt(member[1]!) : featuredHero;
  const from = params.get("from");
  const origin = from && /^\d+$/.test(from) ? BigInt(from) : familySerial;
  const eggInView = path === "/summon" || (hero && snap.heroes.some((item) => item.serial === BigInt(hero[1]!) && isEgg(item)));
  const welcome = path === "/welcome";
  const page = path === "/play" ? <Play />
    : path === "/trials" ? <Trials query={params} key={route} />
    : path === "/guide" ? <Guide query={params} />
    : path === "/gallery" ? <Gallery query={params} key={route} />
    : path === "/showcase" ? <Showcase query={params} key={route} />
    : welcome ? <Welcome onEnter={() => { location.hash = "/play"; }} />
    : path === "/" ? <Roster showMoves={false} />
    : path === "/collection" ? <FormBook key={route} query={params} />
    : path === "/hunt" ? <Hunt route={route} />
    : path === "/arena" || path === "/arena/accept" ? (params.get("mode") === "death" ? <ArenaDeath route={route} />
      : duelRivals ? <MockDuel route={route} rivals={duelRivals} /> : <Arena route={route} />)
    : path === "/summon" ? <Summon />
    : path === "/breed" ? <Breed route={route} />
    : path === "/forge" ? <Forge key={route} route={route} />
    : path === "/market" ? <MockMarket route={route} />
    : path === "/wallet" ? <MockWallet />
    : path === "/fight" ? <Fight route={route} />
    : comparison ? <CompareHeroesView world={fixture.world} serial={BigInt(comparison[1]!)} opponent={opponent}
      even={params.get("level") === "10"} gear={params.getAll("gear").join(",")} heroes={snap.heroes} readHero={readComparison} />
    : member ? <FamilyTreeView serial={familySerial} readMember={readFamily} origin={origin}
      knownOffspring={family.filter((child) => child.dam === familySerial || child.sire === familySerial)}
      returnHref={`#/hero/${origin}?panel=record`}
      treeHref={(serial) => `#/family/${serial}${serial === origin ? "" : `?from=${origin}`}`} />
    : hero ? <HeroPage key={hero[1]} serial={BigInt(hero[1]!)} panel={params.get("panel")} item={params.get("item")} />
    : <section><h1>Choose a mock to explore</h1><p>This destination is outside the review set.</p><a href="#/play">Back to Play</a></section>;
  return (
    <GameContext.Provider value={fixture as unknown as Game}>
      <header className={welcome ? "topbar title-bar" : "topbar mock-game-topbar"}>
        {!welcome && <a className="brand" href="#/"><Icon name="crown" />Arkade Heroes</a>}
        {!welcome && <MainNav path={path ?? "/"} query={params} />}
        <span className="spacer" />
        <span className="mock-indicator">Mock</span>{!welcome && <a className="pill" href="#/wallet">{snap.balance === null ? "…" : sats(snap.balance)}</a>}
        <SoundToggle />
      </header>
      <main className={welcome ? "content title-content" : "content"}>
        {page}
        {eggInView && snap.heroes.some(isEgg) && (
          <button type="button" className="btn ghost mock-advance" onClick={() => update({ heroes: [...defaults, makeHero(hatchNumber, genomeC)] })}>Advance to hatch</button>
        )}
      </main>
    </GameContext.Provider>
  );
}

function savedNotes(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(NOTES_KEY) ?? "{}");
    if (typeof saved === "object" && saved !== null) {
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "string"));
    }
  } catch {}
  return {};
}

function savedAccent() {
  try {
    const value = localStorage.getItem(ACCENT_KEY);
    if (value && /^#[a-f0-9]{6}$/i.test(value)) return value;
  } catch {}
  return DEFAULT_ACCENT;
}

function accentInk(color: string) {
  const channels = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return .2126 * channels[0]! + .7152 * channels[1]! + .0722 * channels[2]! > .179 ? "#000000" : "#ffffff";
}

function Review() {
  const [selected, setSelected] = useState(() => {
    const requested = new URLSearchParams(location.search).get("screen");
    return Math.max(0, SCREENS.findIndex(({ label }) => label.toLowerCase().replaceAll(" ", "-") === requested));
  });
  const [mobile, setMobile] = useState(false);
  const [revision, setRevision] = useState(0);
  const [canvasRoute, setCanvasRoute] = useState<string>(SCREENS[selected]!.route);
  const [notes, setNotes] = useState(savedNotes);
  const [accent, setAccent] = useState(savedAccent);
  const [storage, setStorage] = useState("Saved in this browser.");
  const frame = useRef<HTMLIFrameElement>(null);
  const screen = SCREENS[selected]!;
  const note = notes[screen.label] ?? "";
  const paintAccent = (color: string) => {
    const style = frame.current?.contentDocument?.documentElement.style;
    style?.setProperty("--accent", color);
    style?.setProperty("--accent-ink", color === DEFAULT_ACCENT ? "#04120f" : accentInk(color));
  };
  const reviseAccent = (color: string) => {
    setAccent(color);
    paintAccent(color);
    try { localStorage.setItem(ACCENT_KEY, color); }
    catch { setStorage("Export your notes before leaving."); }
  };
  const revise = (text: string) => {
    const updated = { ...notes, [screen.label]: text };
    setNotes(updated);
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(updated)); }
    catch { setStorage("Export your notes before leaving."); }
  };
  const exportNotes = () => {
    const text = SCREENS.filter(({ label }) => notes[label]?.trim())
      .map(({ label }) => `## ${label}\n\n${notes[label]!.trim()}`).join("\n\n");
    const color = accent === DEFAULT_ACCENT ? "" : `Preview accent \`${accent}\`\n\n`;
    const url = URL.createObjectURL(new Blob([`# Arkade Heroes design review\n\n${color}${text}\n`], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "heroes-design-notes.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const syncSelected = () => {
    const route = frame.current?.contentWindow?.location.hash.slice(1);
    const [path, search] = route?.split("?") ?? [];
    const panel = new URLSearchParams(search).get("panel");
    const heroScreen = panel === "record" ? recordRoute : panel === "practice" ? practiceRoute : heroRoute;
    const screenRoute = path?.startsWith("/hero/") ? heroScreen
      : path?.startsWith("/family/") ? familyRoute
      : path?.startsWith("/compare/") ? compareRoute : route;
    const exact = SCREENS.findIndex((entry) => entry.route === screenRoute);
    const picked = exact === -1 ? SCREENS.findIndex((entry) => entry.route.split("?")[0] === path) : exact;
    if (picked !== -1) setSelected(picked);
  };
  const followFrame = () => {
    frame.current?.contentWindow?.addEventListener("hashchange", syncSelected);
    syncSelected();
    paintAccent(accent);
  };
  const selectScreen = (index: number) => {
    setSelected(index);
    const route = SCREENS[index]!.route;
    const preview = frame.current?.contentWindow;
    if (preview) preview.location.hash = route;
  };
  const reset = () => {
    setCanvasRoute(screen.route);
    setRevision((n) => n + 1);
  };
  return (
    <main className="mock-review">
      <header className="mock-review-head">
        <div><h1>Arkade Heroes design mocks</h1><p>Explore sample game states and keep revision notes per screen.</p></div>
        <span className="mock-indicator">Sample world</span>
      </header>
      <div className="mock-tools">
        <nav aria-label="Mock screens">
          {SCREENS.map(({ label }, i) => <button key={label} type="button" className="btn ghost" aria-pressed={i === selected} onClick={() => selectScreen(i)}>{label}</button>)}
        </nav>
        <div role="group" aria-label="Preview width">
          <button type="button" className="btn ghost" aria-pressed={!mobile} onClick={() => setMobile(false)}>Desktop</button>
          <button type="button" className="btn ghost" aria-pressed={mobile} onClick={() => setMobile(true)}>Phone</button>
          <button type="button" className="btn ghost" onClick={reset}>Reset preview</button>
        </div>
      </div>
      <div className="mock-review-workspace">
        <div className="mock-canvas-frame">
          <iframe ref={frame} onLoad={followFrame} key={revision} title={`${screen.label} design preview`}
            className={mobile ? "phone" : undefined} src={`${PAGE}?canvas#${canvasRoute}`} />
        </div>
        <aside className="mock-review-notes">
          <div className="mock-accent">
            <label htmlFor="mock-accent">Preview accent</label>
            <input id="mock-accent" type="color" value={accent} onChange={(e) => reviseAccent(e.target.value)} />
            <button type="button" className="btn ghost sm" onClick={() => reviseAccent(DEFAULT_ACCENT)} disabled={accent === DEFAULT_ACCENT}>Restore</button>
          </div>
          <h2>{screen.label} notes</h2>
          <label htmlFor="mock-notes">What should change?</label>
          <textarea id="mock-notes" className="wallet-input" value={note} onChange={(e) => revise(e.target.value)} rows={9} />
          <p role="status">{storage}</p>
          <button type="button" className="btn" onClick={exportNotes} disabled={accent === DEFAULT_ACCENT && !Object.values(notes).some((text) => text.trim())}>Export notes</button>
        </aside>
      </div>
    </main>
  );
}

const canvas = new URLSearchParams(location.search).has("canvas") || location.hash.startsWith("#/");
if (canvas) installFixtureReads();
createRoot(document.getElementById("root")!).render(canvas ? <MockCanvas /> : <Review />);
