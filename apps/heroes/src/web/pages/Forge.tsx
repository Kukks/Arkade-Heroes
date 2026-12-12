import { useEffect, useMemo, useRef, useState } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import type { ExtendedVirtualCoin } from "@arkade-os/sdk";
import { FIRST_DUEL_ROUND_CAP } from "../../engine/duel.ts";
import { levelOf } from "../../engine/fight.ts";
import { p2tr } from "../../world/address.ts";
import { itemsOf, kindId, signForge, type Forging, type Signed } from "../../world/forge.ts";
import { coin, held, type Hero } from "../../world/ledger.ts";
import type { GearSection } from "../../world/manifest.ts";
import type { Signer } from "../../world/tx.ts";
import { finishForges, keepForge, startedForges } from "../forges.ts";
import { isEgg, nowSeconds } from "../game.ts";
import { count, useAct } from "../panels/hero.ts";
import { lootOf } from "../panels/hunt.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { useGame, useSnapshot } from "../state.ts";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { GearPreview } from "../ui/GearPreview.tsx";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import {
  BUSY, CLOSED, HALTED, ITEMS_IN_FIGHTS, NO_FORGE, TRIAL_COUNT, blocked, chooseCoins, digestIdentity, forgeDigests, forgeLines, forgeNotice, forgeRefusal, mirrorWins, readForge, rowsOf, unitsOf, walletCoins,
  type ForgeState, type Read, type Row,
} from "./forge.ts";
import "./Forge.css";

interface Sheet {
  readonly name: string;
  readonly forging: Forging;
  readonly lines: readonly string[];
  readonly expected: readonly Uint8Array[];
}

interface Craft {
  readonly txid: string;
  readonly received: boolean;
}

export function Forge({ route = "/forge" }: { route?: string }) {
  const gear = useGame().world.manifest.gear;
  if (!gear) return <><h1>Forge</h1><p>{NO_FORGE} <a href="#/play">Back to Play</a></p></>;
  return <Catalog gear={gear} query={new URLSearchParams(route.split("?")[1])} />;
}

function MirrorTrial({ hero, gear, selected, choose }: { hero: Hero; gear: GearSection; selected: number; choose: (kind: number) => void }) {
  const genome = hex.encode(hero.sheet.genome as Uint8Array), level = levelOf(hero.state.xp as bigint);
  const wins = useMemo(() => mirrorWins(hex.decode(genome), level), [genome, level]);
  return (
    <section className="forge-trial" aria-label="Mirror trial">
      <p>Hero {serialLabel(hero.serial)} accepts {TRIAL_COUNT} practice duels against a copy with no gear. Same draws for each item, up to {FIRST_DUEL_ROUND_CAP} rounds. No stakes or rewards.</p>
      {wins.map((n, kind) => {
        const name = kind === 0 ? "No gear" : gear.kinds[kind - 1]!.name;
        const score = <><span>{name}</span><meter min={0} max={TRIAL_COUNT} value={n} aria-label={`${name} wins`} /><b>{n} wins</b></>;
        return kind === 0 ? <div key={kind}>{score}</div>
          : <button key={kind} type="button" aria-pressed={kind === selected} onClick={() => choose(kind)}>{score}</button>;
      })}
    </section>
  );
}

function Catalog({ gear, query }: { gear: GearSection; query: URLSearchParams }) {
  const game = useGame();
  const { world, player } = game;
  const snap = useSnapshot(game);
  const { sheet, setSheet, status, setStatus, busy, open } = useAct<Sheet>(game);
  const [forge, setForge] = useState<Read<ForgeState>>(null);
  const [wallet, setWallet] = useState<Read<ExtendedVirtualCoin[]>>(null);
  const [reads, setReads] = useState(0);
  const [craft, setCraft] = useState<Craft | null>(null);
  const [picked, setPicked] = useState(Number(query.get("item")));
  const [subject, setSubject] = useState(query.get("hero"));
  const [trial, setTrial] = useState(false);
  const toBag = useRef(false);
  const trophy = world.manifest.wilds.trophy;
  const reread = () => setReads((n) => n + 1);

  // A won hunt changes the balance, so the TROPHY it paid shows up here without a reload.
  useEffect(() => {
    let live = true;
    readForge(world, nowSeconds(), game.closedForge).then(
      (value) => live && setForge({ value }),
      (e: unknown) => live && setForge({ error: plain("Could not read the Forge", e) }),
    );
    walletCoins(player).then(
      (value) => live && setWallet({ value }),
      (e: unknown) => live && setWallet({ error: plain("Could not read your wallet", e) }),
    );
    return () => { live = false; };
  }, [world, player, reads, snap.balance, game.closedForge.size]);

  // Unmounting commits after the hero page is in the document, so its bag is there to scroll to; centred, it clears the sticky top bar.
  useEffect(() => () => { if (toBag.current) document.getElementById("bag-title")?.scrollIntoView({ block: "center" }); }, []);

  const coins = wallet && "value" in wallet ? wallet.value : undefined;
  const trophyHeld = coins && unitsOf(coins, trophy);
  const rows = rowsOf(gear, trophy, coins);
  const notice = forgeNotice(forge);
  const ready = !snap.halted && forge !== null && "value" in forge && forge.value.kind === "open";
  const shown = (n: bigint | undefined) => (n !== undefined ? count(n) : wallet && "error" in wallet ? "?" : "…");
  const party = snap.heroes.filter((h) => !isEgg(h));
  const hero = party.find((h) => String(h.serial) === subject) ?? party.find((h) => h.state.mode === Mode.IDLE) ?? party[0];
  const idle = hero?.state.mode === Mode.IDLE;
  const stashed = new Set(party.flatMap((h) => itemsOf(gear, h.coin).map((i) => i.kind)));
  const collected = (r: Row<ExtendedVirtualCoin>) => stashed.has(r.kind) || (r.held ?? 0n) > 0n;
  const firstGoal = rows.filter((r) => !collected(r)).sort((a, b) => Number(a.price - b.price))[0];
  const selected = rows.find((r) => r.kind === picked) ?? firstGoal ?? rows[0]!;
  const carried = hero && held(hero.coin, kindId(gear, selected.kind)) > 0n;
  const why = selected.choice && blocked(selected.choice);
  const short = trophyHeld !== undefined && trophyHeld < selected.price ? selected.price - trophyHeld : 0n;
  const wins = (short + lootOf(1) - 1n) / lootOf(1);
  const cycle = (index: number) => setSubject(String(party[(index + party.length) % party.length]!.serial));
  const choose = (kind: number) => { setPicked(kind); setCraft(null); };

  const onForge = (row: Row<ExtendedVirtualCoin>) => void open(async () => {
    setPicked(row.kind);
    setCraft(null);
    if (game.snapshot.halted) return HALTED;
    const state = await readForge(world, nowSeconds(), game.closedForge);
    setForge({ value: state });
    if (state.kind !== "open") return state.kind === "busy" ? BUSY : CLOSED;
    const mine = await walletCoins(player);
    setWallet({ value: mine });
    const choice = chooseCoins(mine, trophy, row.price, [gear.ctrl, kindId(gear, row.kind)]);
    if (!("coins" in choice)) return `${blocked(choice)}.`;
    // Two buyers at once would both take the first Forge coin, and one of them would be refused.
    const at = state.coins[Math.floor(Math.random() * state.coins.length)]!;
    const forging: Forging = { forge: at, kind: row.kind, coins: choice.coins, to: p2tr(player.program) };
    try {
      return { name: row.name, forging, lines: forgeLines(world, forging), expected: await forgeDigests(world, forging, player.key) };
    } catch (e) {
      const said = forgeRefusal(e);
      if (!said) throw e;
      return said;
    }
  }, "Could not prepare the forge");

  const forgeNow = (s: Sheet) => async (sign: Signer) => {
    let sent: Signed;
    try {
      sent = await signForge(world, s.forging, digestIdentity(player.key, sign));
    } catch (e) {
      const said = forgeRefusal(e);
      if (!said) throw e;
      setSheet(null);
      setStatus({ tone: "bad", text: said });
      return;
    }
    keepForge(world, sent);
    setSheet(null);
    setCraft({ txid: sent.arkTxid, received: false });
    setStatus({ tone: "wait", text: "Sent. Waiting for the ledger to list it…" });
    await finishForges(world);
    if (startedForges(world).some((x) => x.arkTxid === sent.arkTxid)) {
      setStatus({ tone: "wait", text: "Sent. The operator holds it; the item reaches your wallet once it completes." });
      return reread();
    }
    try {
      await coin(world.manifest.operator, sent.arkTxid, 1);
      setCraft((current) => current?.txid === sent.arkTxid ? { ...current, received: true } : current);
      setStatus({ tone: "ok", text: `Forged one ${s.name}. It is in your wallet.` });
    } catch (e) {
      setStatus({ tone: "wait", text: plain("Sent. The ledger has not listed it yet", e) });
    }
    reread();
    void game.refresh();
  };

  return (
    <>
      <header className="page-head forge-heading">
        <h1>Forge</h1>
        <span className="forge-total">{snap.loaded && coins ? rows.filter(collected).length : "…"}/{rows.length} collected</span>
        <span className="forge-stock" data-testid="trophy"><GearGlyph kind={0} />You hold <b>{shown(trophyHeld)}</b> TROPHY</span>
      </header>
      <section className="forge" aria-label="Forge gear">
        <div className="forge-bench">
          <div className="forge-fire" aria-hidden="true">
            <div className="forge-sparks" />
            <div className="forge-glow" key={`${selected.kind}:${craft?.txid}:${craft?.received}`}>
              <GearGlyph kind={selected.kind} className={craft ? craft.received ? "forge-received" : "forge-firing" : "forge-focus"} />
            </div>
          </div>
          <div className="forge-items" role="group" aria-label="Choose a recipe">
            {rows.map((r) => (
              <button type="button" key={r.kind} className="forge-item" data-testid={`kind-${r.kind}`} aria-pressed={selected === r}
                aria-label={`Preview ${r.name}, ${r.effect}, ${count(r.price)} TROPHY${collected(r) ? ", collected" : ""}`} onClick={() => choose(r.kind)}>
                <GearGlyph kind={r.kind} />
                {collected(r) && <span className="forge-owned" aria-hidden="true">✓</span>}
                <b>{r.name}</b>
                <span className="forge-price"><GearGlyph kind={0} />{count(r.price)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="forge-recipe">
          <div className="forge-name">
            <h2>{selected.name}</h2><strong>{selected.effect}</strong>
          </div>
          <div className="forge-ownership">
            <span className="forge-held">{shown(selected.held)} in your wallet</span>
            {stashed.has(selected.kind) && <span>{hero && carried ? `In ${serialLabel(hero.serial)}’s bag` : "In another hero’s bag"}</span>}
            {collected(selected) && <span>Duplicates don’t stack</span>}
          </div>
          {hero ? (
            <div className="forge-fitting">
              <div className="forge-subject">
                {party.length > 1 && <button type="button" aria-label="Previous hero" onClick={() => cycle(party.indexOf(hero) - 1)}>‹</button>}
                <span><Creature genome={hero.sheet.genome as Uint8Array} transparent />
                  <b>{serialLabel(hero.serial)}</b> Lv. {levelOf(hero.state.xp as bigint)}
                </span>
                {party.length > 1 && <button type="button" aria-label="Next hero" onClick={() => cycle(party.indexOf(hero) + 1)}>›</button>}
                <button className="forge-try" type="button" aria-expanded={trial} onClick={() => setTrial(!trial)}>{trial ? "Close trial" : "Test all gear"}</button>
              </div>
              <GearPreview hero={hero} kind={selected.kind} />
              {trial && <MirrorTrial hero={hero} gear={gear} selected={selected.kind} choose={choose} />}
            </div>
          ) : snap.loaded && <p className="forge-intro">Hatch a hero to compare builds and try every item for free.</p>}
          <div className="forge-cost">
            <b><GearGlyph kind={0} />{count(selected.price)} TROPHY</b>
            {short > 0n && <span>{count(wins)} {wins === 1n ? "win" : "wins"} at depth 1</span>}
          </div>
          {trophyHeld !== undefined && <progress max={Number(selected.price)} value={Number(trophyHeld > selected.price ? selected.price : trophyHeld)} aria-label={`Trophies toward ${selected.name}`} />}
          {why && <p className="forge-missing">{why}</p>}
          <div className="forge-actions">
            {short > 0n && !collected(selected) && (hero
              ? <a className="btn primary" href={idle ? `#/hunt?hero=${hero.serial}&depth=1` : "#/hunt"}>Hunt trophies</a>
              : snap.loaded && (snap.heroes.length
                ? <a className="btn primary" href="#/">Watch your egg</a>
                : <a className="btn primary" href="#/summon">Summon a hero</a>))}
            <button type="button" className={short || collected(selected) ? "btn" : "btn primary"} disabled={busy || !ready || !selected.choice || why !== null} onClick={() => onForge(selected)}>
              Forge {selected.name}
            </button>
            {hero && idle && (selected.held ?? 0n) > 0n && (
              <a className={carried ? "btn" : "btn primary"} aria-label={`Hero ${serialLabel(hero.serial)}'s bag`} href={`#/hero/${hero.serial}?panel=kit&item=${selected.kind}`} onClick={() => { toBag.current = true; }}>
                Stash on {serialLabel(hero.serial)}
              </a>
            )}
            {hero && idle && carried && <a className="btn primary" href={`#/arena?hero=${hero.serial}&item=${selected.kind}`}>Use in Arena</a>}
          </div>
          {hero && !idle && <p className="forge-missing">This hero can change gear after the fight.</p>}
          {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
          {notice && (
            <p className="status-line" role={notice.tone === "bad" ? "alert" : "status"}>
              <span className={`dot ${notice.tone}`} />{notice.text}
              {forge && ("error" in forge || forge.value.kind === "busy") && <button type="button" className="btn sm" onClick={reread}>Try again</button>}
            </p>
          )}
          {wallet && "error" in wallet && (
            <p className="status-line" role="alert"><span className="dot bad" />{wallet.error}.<button type="button" className="btn sm" onClick={reread}>Try again</button></p>
          )}
        </div>
      </section>
      <p className="forge-callout muted" role="note">{ITEMS_IN_FIGHTS}</p>
      {sheet && (
        <SignSheet action={`Forge ${sheet.name}`} expected={sheet.expected} failed="The forge did not go through" lines={sheet.lines}
          onConfirm={forgeNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </>
  );
}
