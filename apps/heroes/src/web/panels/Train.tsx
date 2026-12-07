import { useId, useState, type CSSProperties } from "react";
import { Mode } from "@arkade/packet-state";
import { train } from "../../world/actions.ts";
import { ENERGY_CAP, ENERGY_RATE, XP_PER_ENERGY, energyAt, trainDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { nowSeconds } from "../game.ts";
import { useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { count, liveHero, notAfter, trainPreview, trainRefusal, trainedAt, until, useAct } from "./hero.ts";
import "./hero.css";

interface Terms { readonly hero: Hero; readonly energy: bigint; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Train({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world } = game;
  const { sheet, setSheet, status, setStatus, busy, open, settle } = useAct<Terms>(game);
  const [selected, setSelected] = useState(Number(HUNT_ENERGY));
  const slider = useId();
  const label = serialLabel(hero.serial);
  const available = energyAt(hero.state, trainedAt(nowSeconds()));
  const amount = BigInt(Math.min(selected, Number(available)));
  const shown = trainPreview(hero.state, amount);
  const remaining = available - amount;
  const signing = sheet && trainPreview(sheet.hero.state, sheet.energy);

  const onTrain = () => {
    if (amount === 0n) return;
    void open(async () => {
      const live = await liveHero(game, hero.serial);
      if (typeof live === "string") return live;
      const refused = trainRefusal(live.state, amount, trainedAt(nowSeconds()));
      if (refused) return refused;
      const t = notAfter();
      return { hero: live, energy: amount, notAfter: t, expected: trainDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, energy: amount }) };
    }, "Could not read this hero");
  };

  // The digest does not bind the time a training is dated, so it is taken at confirm, inside the script's 30 s window.
  const trainNow = (s: Terms) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    const after = trainPreview(s.hero.state, s.energy);
    await settle(train(world, s.hero, { energy: s.energy, t: trainedAt(nowSeconds()), notAfter: s.notAfter, sig }),
      `Trained. Hero ${label} is level ${after.nextLevel} with ${count(after.nextXp)} XP.`);
  };

  return (
    <section className="card hero-act train-panel" aria-labelledby="train-title">
      <h2 id="train-title">Train without a hunt</h2>
      <div className="kv">
        <div><span>Level</span><b className="mono" data-testid="level">{shown.level}</b></div>
        <div><span>XP</span><b className="mono" data-testid="xp">{count(shown.xp)}</b></div>
        <div><span>Energy</span><b className="mono" data-testid="energy">{String(energyAt(hero.state, nowSeconds()))} of {String(ENERGY_CAP)}</b></div>
      </div>
      <p className="muted">Convert energy to XP immediately. Each energy gives {String(XP_PER_ENERGY)} XP, just like a hunt.</p>
      <div className="training-meter" aria-hidden="true" style={{
        "--available": `${100n * available / ENERGY_CAP}%`, "--remaining": `${100n * remaining / ENERGY_CAP}%`,
      } as CSSProperties}><span /></div>
      {hero.state.mode !== Mode.IDLE ? <p className="muted">Training opens once hero {label}'s session ends.</p>
        : available === 0n ? <p className="muted">Energy is recharging. One energy returns every {String(ENERGY_RATE / 60n)} minutes.</p>
        : <div className="form">
          <div className="training-slider">
            <div><label htmlFor={slider}>Energy to spend</label><b>{String(amount)}</b></div>
            <input id={slider} type="range" min={1} max={Number(available)} value={Number(amount)} disabled={busy}
              aria-valuetext={`${amount} energy for ${shown.nextXp - shown.xp} XP`}
              onChange={(e) => { setSelected(e.currentTarget.valueAsNumber); setStatus(null); }} />
          </div>
          <div className="training-change">
            <p>Level {shown.level} → {shown.nextLevel}, XP {count(shown.xp)} → {count(shown.nextXp)}.</p>
            <span>{remaining.toString()} energy left</span>
          </div>
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={busy} onClick={onTrain}>Train with {String(amount)} energy</button>
          </div>
        </div>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {sheet && signing && (
        <SignSheet action="Train" serial={hero.serial} expected={sheet.expected} failed="The training did not go through"
          lines={[
            `Spends ${sheet.energy} energy for ${count(signing.nextXp - signing.xp)} XP (level ${signing.level} → ${signing.nextLevel}).`,
            `The signature works until ${until(sheet.notAfter)}, for this training only.`,
          ]}
          onConfirm={trainNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
