import { useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { levelOf } from "../../engine/fight.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { CARRIER, ENERGY_CAP, XP_PER_ENERGY, energyAt, enterDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { HUNT_ENERGY, HUNT_LEAD, MAX_DEPTH, enterHunt, huntTerms, stockCoins } from "../../world/wilds.ts";
import { isEgg, nowSeconds } from "../game.ts";
import { nextAction } from "../modules.ts";
import { HuntSession } from "../panels/HuntSession.tsx";
import { BUSY, LENGTH, VALID_FOR, afterSubmit, follow, followed, huntOdds, huntOf, lootOf, nonceOf, refusal, type Entry } from "../panels/hunt.ts";
import { anyClaimed } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard, Problem, serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { WildsControls, ZONE_LIGHT } from "../ui/WildsControls.tsx";
import { useWorldContent } from "../world-content.ts";
import { genomeOf } from "./Summon.tsx";
import "./Hunt.css";

const heroIn = (route: string) => {
  const v = new URLSearchParams(route.split("?")[1] ?? "").get("hero");
  return v && /^\d+$/.test(v) ? BigInt(v) : undefined;
};
const clock = (unix: bigint) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
const HUNT_XP = HUNT_ENERGY * XP_PER_ENERGY;

export function Hunt({ route }: { route: string }) {
  const serial = heroIn(route);
  return (
    <>
      <header className="page-head">
        <h1>Hunt</h1>
      </header>
      {serial === undefined ? <Pick /> : <HuntWith key={serial.toString()} serial={serial} />}
    </>
  );
}

const NotLoaded = ({ error }: { error: string | null }) => (error
  ? <p className="status-line" role="alert"><span className="dot bad" />{error}. Trying again.</p>
  : <p className="status-line"><span className="dot wait" />Reading the ledger…</p>);

function Pick() {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  if (!snap.loaded) return <NotLoaded error={snap.refreshError} />;
  const hatched = snap.heroes.filter((h) => !isEgg(h));
  return (
    <>
      <p className="muted hunt-lead">Pick a hero to hunt for loot. Every hunt spends {HUNT_ENERGY.toString()} energy and earns {HUNT_XP.toString()} XP.</p>
      {hatched.length === 0 ? (
        <section className="card narrow">
          <h2>No hero can hunt yet</h2>
          <p className="muted">{snap.heroes.length ? "Your egg has not hatched yet." : "Summon a hero first."}</p>
          {snap.heroes.length === 0 && <div className="btn-row"><button type="button" className="btn primary" onClick={() => go("/summon")}>Summon a hero</button></div>}
        </section>
      ) : (
        <div className="grid cols" data-testid="hunt-pick">
          {hatched.map((h) => (
            <div key={h.serial.toString()} className="roster-item">
              <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)}
                onOpen={() => go(`/hunt?hero=${h.serial}`)} next={nextAction(game.world, h, now)} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

interface Terms {
  readonly hero: Hero;
  readonly element: number;
  readonly depth: number;
  readonly notAfter: bigint;
  readonly energy: bigint;
  readonly expected: Uint8Array;
}

function HuntWith({ serial }: { serial: bigint }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [element, setElement] = useState(0);
  const [depth, setDepth] = useState(0);
  const [dungeon, setDungeon] = useState("");
  const { dungeons } = useWorldContent();
  const [checking, setChecking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [entry, setEntry] = useState<Entry>();
  const [from, setFrom] = useState<bigint>();
  const [planAfter, setPlanAfter] = useState<bigint>();
  const hero = snap.heroes.find((h) => h.serial === serial);
  const genome = hero && genomeOf(hero);
  const odds = useMemo(() => (hero && genome ? huntOdds(hero, element, depth) : null), [genome && hex.encode(genome), hero?.state.xp, element, depth]);
  const preset = dungeons.find((entry) => entry.name === dungeon && entry.element === element && entry.depth === depth);

  if (!hero) {
    return snap.loaded ? (
      <section className="card narrow">
        <p className="muted">Hero {serialLabel(serial)} is not in your roster.</p>
        <div className="btn-row"><button type="button" className="btn" onClick={() => go("/hunt")}>Pick a hero</button></div>
      </section>
    ) : <NotLoaded error={snap.refreshError} />;
  }

  const check = async (e: FormEvent) => {
    e.preventDefault();
    setChecking(true);
    setRefused(null);
    let failed = "Could not read this hero";
    try {
      const live = await heroBySerial(game.world, serial);
      if (!live || hex.encode(live.sheet.ownerKey as Uint8Array) !== hex.encode(game.player.key)) return setRefused("This hero is no longer in your wallet.");
      failed = "Could not read what the Wilds can pay";
      const stock = await stockCoins(game.world);
      failed = "Could not check this hunt";
      const at = BigInt(nowSeconds());
      const plan = { element, depth, t: at - 2n, notAfter: at + VALID_FOR };
      const why = await refusal(game.world, live, plan, stock);
      if (why) return setRefused(why);
      const expected = enterDigest({
        module: game.world.wilds.pkScript.slice(2), stake: 0n, death: 0n, energy: HUNT_ENERGY, length: LENGTH, terms: huntTerms(element, depth),
        worldId: game.world.worldId, serial, seq: live.state.seq as bigint, notAfter: plan.notAfter,
      });
      setTerms({ hero: live, element, depth, notAfter: plan.notAfter, energy: energyAt(live.state, plan.t), expected });
    } catch (err) {
      setRefused(`${plain(failed, err)}.`);
    } finally {
      setChecking(false);
    }
  };

  const start = async (sign: Signer) => {
    if (!terms) return;
    followed.delete(serial);
    setPlanAfter(undefined);
    setFrom(nonceOf(terms.hero));
    setEntry({ kind: "signing" });
    let built = false;
    try {
      const s = await enterHunt(game.world, terms.hero, {
        element: terms.element, depth: terms.depth, length: LENGTH, t: BigInt(nowSeconds() - 2), notAfter: terms.notAfter, sign,
      });
      built = true;
      await game.submit(s);
      setEntry({ kind: "sent" });
    } catch (e) {
      setEntry(afterSubmit(built && await anyClaimed(game.world, [terms.hero.coin]), e));
    }
    setTerms(null);
    void game.refresh();
  };

  const label = serialLabel(serial);
  const sent = entry?.kind === "sent" && nonceOf(hero) === from;
  const problem = snap.problems.get(serial);
  const canPlan = hero.state.mode === Mode.IDLE && !sent;
  const planning = canPlan && planAfter === nonceOf(hero);
  const watching = follow(game.world, followed.get(serial), hero);
  return (
    <>
      <div className="hunt-camp">
        <div className="hunt-hero">
          <a href={`#/hero/${serial}`}>Open hero {label}</a>
          <span>Level <b>{levelOf(hero.state.xp as bigint)}</b></span>
          <span>Energy <b data-testid="energy">{energyAt(hero.state, now).toString()} of {ENERGY_CAP.toString()}</b></span>
        </div>
        {problem && <Problem text={problem} />}
        <div className="hunt-body">
          {!planning && <HuntSession hero={hero} entry={entry} onNext={canPlan ? () => setPlanAfter(nonceOf(hero)) : undefined} />}
          {!genome ? <section className="card"><p className="muted">This hero has not hatched yet.</p></section>
            : !canPlan ? !sent && !huntOf(game.world, hero) && <section className="card"><p className="status-line"><span className="dot wait" />{BUSY}</p></section>
            : (!watching || planning) && (
              <section className="hunt-planner" aria-labelledby="hunt-form-title" style={{ "--wild-zone": ZONE_LIGHT[element] } as CSSProperties}>
                <div className="scouting-field">
                  <div className="scouting-portrait"><Creature genome={genome} label={`Hero ${label}`} transparent /></div>
                  <div className="scouting-zone">
                    <h2 id="hunt-form-title">{preset?.name ?? `${ELEMENTS[element]} Wilds`}</h2>
                    <p>{preset?.lore || "The draw reveals the creature."}</p>
                  </div>
                </div>
                <form onSubmit={(e) => void check(e)}>
                  {dungeons.length > 0 && <div className="hunt-dungeons" role="group" aria-label="Dungeon presets">
                    {dungeons.map((entry) => (
                      <button key={entry.name} type="button" className="btn ghost" aria-pressed={entry === preset} disabled={checking}
                        onClick={() => { setDungeon(entry.name); setElement(entry.element); setDepth(entry.depth); setRefused(null); }}>
                        {entry.name}
                      </button>
                    ))}
                  </div>}
                  <div className="hunt-choice">
                    <WildsControls genome={genome} element={element} depth={depth} maxDepth={MAX_DEPTH} disabled={checking}
                      onElement={(value) => { setElement(value); setDungeon(""); setRefused(null); }}
                      onDepth={(value) => { setDepth(value); setDungeon(""); setRefused(null); }} />
                    <div className="kv">
                      <div className="hunt-chance">
                        <span>Estimated win chance</span><b className="mono" data-testid="odds">{odds === null ? "…" : `${Math.round(odds * 100)}%`}</b>
                        <meter className="hunt-odds" min={0} max={1} value={odds ?? 0} aria-label="Estimated win chance" title="Based on 256 practice fights" />
                      </div>
                      <div><span>A win pays</span><b data-testid="loot">{sats(CARRIER)} and {lootOf(depth).toString()} TROPHY</b></div>
                      <div><span>Entry</span><b>{HUNT_ENERGY.toString()} energy for +{HUNT_XP.toString()} XP</b></div>
                    </div>
                  </div>
                  {refused && <p className="status-line" role="alert"><span className="dot bad" />{refused}</p>}
                  <div className="btn-row">
                    <button type="submit" className="btn primary wilds-start" disabled={checking}>{checking ? "Checking…" : "Start the hunt"}</button>
                    <span className="muted hunt-terms">Keep the XP whether you win or lose. Your hero returns alive.</span>
                  </div>
                </form>
              </section>
            )}
        </div>
      </div>
      {terms && (
        <SignSheet action="Hunt with" serial={serial} expected={terms.expected} failed="The hunt did not start"
          facts={{
            lose: `${HUNT_ENERGY} energy`, die: false, endsBy: terms.notAfter + LENGTH,
            energy: `${terms.energy} → ${terms.energy - HUNT_ENERGY} (+${HUNT_XP} XP)`,
          }}
          lines={[
            `Hero ${label} hunts a creature of the ${ELEMENTS[terms.element]} zone at depth ${terms.depth}.`,
            `A win pays ${sats(CARRIER)} and ${lootOf(terms.depth)} TROPHY to your wallet. You earn ${HUNT_XP} XP on entry regardless of the result.`,
            `The first drand round at least ${HUNT_LEAD} s after the start decides the fight.`,
            "If nobody settles the hunt by its end time, the hero returns without loot.",
            `The signature can be used until ${clock(terms.notAfter)}, for this hunt only.`,
          ]}
          onConfirm={start} onCancel={() => setTerms(null)} />
      )}
    </>
  );
}
