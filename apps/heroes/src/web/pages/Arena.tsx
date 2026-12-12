import { useState } from "react";
import { acceptDuel, engageDuel, orderDuel } from "../../world/duel.ts";
import { sessionId } from "../../world/kernel.ts";
import type { Signer } from "../../world/tx.ts";
import { ANY, engageInBackground, entryRefusal, postRefusal, setAutoConcede, when } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { go, sats } from "../state.ts";
import { Icon } from "../ui/GameHud.tsx";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { ArenaBoard, ArenaTabs, ItemChoice, useArena, type ArenaState, type Posting } from "./ArenaBoard.tsx";
import { choicesOf, choosing, clock, declares, hours, opponentLines, type Accepting } from "./challenges.ts";
import { MatchReward } from "./DuelScout.tsx";

interface Post extends Posting { readonly kind: "post"; readonly auto: boolean }
interface Accept extends Accepting { readonly kind: "accept"; readonly auto: boolean }
type Sheet = Post | Accept;

export function Arena({ route }: { route: string }) {
  const arena = useArena("duel", route, entryRefusal);
  return <ArenaView arena={arena} route={route} />;
}

export function ArenaView({ arena, route }: { arena: ArenaState; route: string }) {
  const { game, world, say } = arena;
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [acceptAuto, setAcceptAuto] = useState(true);
  const [auto, setAuto] = useState(true);

  const accept = async (s: Accept, sign: Signer) => {
    if (BigInt(nowSeconds()) >= s.acceptNotAfter) {
      setSheet(null);
      return say(s.row.text, "bad", `${s.row.entry.id}: This sheet was open for more than a minute, so its signature could no longer start the duel. Accept again.`);
    }
    const acceptance = await acceptDuel(world, s.row.entry, s.row.order, s.orderer, s.acceptor, s.acceptNotAfter, sign, BigInt(nowSeconds()), s.item);
    setAutoConcede(sessionId(s.orderer.serial, s.row.order.nonce), s.auto);
    void engageInBackground(game, engageDuel(world, s.orderer, s.acceptor, s.row.order, acceptance, BigInt(nowSeconds() - 2)), s.orderer, s.acceptor);
    go(`/hero/${s.acceptor.serial}`);
  };

  const post = async (s: Post, sign: Signer) => {
    const order = await orderDuel(world, s.entry, s.hero, s, sign);
    await arena.publish(order, s.hero);
    setAutoConcede(sessionId(s.hero.serial, order.nonce), s.auto);
    setSheet(null);
  };

  return (
    <>
      <div className="arena-mode">
        <h1>Arena</h1>
        <ArenaTabs kind="duel" preferredHero={arena.preferredHero} />
        <label className="check accept-auto">
          <input type="checkbox" checked={acceptAuto} onChange={(e) => setAcceptAuto(e.target.checked)} />
          Auto-concede in duels I accept
        </label>
      </div>
      <p className="muted arena-intro">Both heroes survive. Stakes are optional. The winner takes the rival’s stake.</p>
      <ArenaBoard key={route} arena={arena} post={postRefusal}
        duel={{ auto, playFull: () => setAuto(false) }}
        tip={(
          <div className="arena-mastery">
            <Icon name="trials" />
            <span><b>Earn mastery</b> by beating a new rival at 90% of your rating or higher. Both players should turn off auto-concede. No stake needed.</span>
            {auto || acceptAuto ? <button className="btn sm" type="button" onClick={() => { setAuto(false); setAcceptAuto(false); }}>Play full duels</button>
              : <strong role="status">Auto-concede off</strong>}
          </div>
        )}
        extra={(
          <label className="check">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            Auto-concede in this challenge
          </label>
        )}
        onAccept={(a) => setSheet({ kind: "accept", ...a, auto: acceptAuto })} onPost={(p) => setSheet({ kind: "post", ...p, auto })} />

      {sheet?.kind === "post" && (() => {
        const n = serialLabel(sheet.hero.serial);
        const who = sheet.low === ANY.low && sheet.high === ANY.high ? "Anyone" : `Anyone whose hero rates ${sheet.low}–${sheet.high}`;
        const staked = sheet.stake > 0n ? `Stake ${sats(sheet.stake)} from ${n}'s purse. If ${n} loses: −${sats(sheet.stake)}.` : "Nothing is staked.";
        return (
          <SignSheet action="Post a challenge for" serial={sheet.hero.serial} expected={sheet.expected} entry={sheet.entry} failed={`${sheet.entry.id}: The challenge was not posted`}
            lines={[
              `${who} can start this duel with ${n} until ${when(sheet.expiry)}, until ${n} enters any session, or until you withdraw.`,
              `Once started, ${n} is locked up to ${hours(sheet.length)}. ${staked} ${n} cannot die. It spends no energy.`,
              ...declares(world, n, sheet.item),
              ...(sheet.auto ? [`Auto-concede: your page signs ${n}'s concession without asking again, only if its own check of the drand round says ${n} lost.`] : []),
            ]}
            onConfirm={(sign) => post(sheet, sign)} onCancel={() => setSheet(null)} />
        );
      })()}
      {sheet?.kind === "accept" && (() => {
        const k = serialLabel(sheet.acceptor.serial), stake = sheet.row.posted.stake, ends = sheet.acceptNotAfter + sheet.row.posted.length;
        return (
          <SignSheet action="Accept with" serial={sheet.acceptor.serial} expected={sheet.expected} entry={sheet.row.entry} failed={`${sheet.row.entry.id}: The duel did not start`}
            facts={{ lose: sats(stake), die: false, energy: "None", endsBy: ends }}
            lines={[
              ...opponentLines(serialLabel(sheet.orderer.serial), k, sheet),
              stake > 0n ? `${k} accepts: stake ${sats(stake)} from ${k}'s purse.` : `${k} accepts: nothing is staked.`,
              ...declares(world, k, sheet.item),
              `${k} is locked until ${when(ends)}.`,
              `Anyone holding both signatures can start it until ${clock(sheet.acceptNotAfter)}; this page starts it now.`,
              ...(sheet.auto ? [`Auto-concede: your page signs ${k}'s concession without asking again, only if its own check of the drand round says ${k} lost.`] : []),
            ]}
            onConfirm={(sign) => accept(sheet, sign)} onCancel={() => setSheet(null)}>
            <ItemChoice choices={choicesOf(world, sheet.acceptor, sheet.row.order.terms.terms)} value={sheet.item} onChange={(item) => setSheet({ ...sheet, ...choosing(world, sheet, item) })} />
            <MatchReward hero={sheet.acceptor} rival={sheet.orderer} item={sheet.item} rating={sheet.live.rating} />
          </SignSheet>
        );
      })()}
    </>
  );
}
