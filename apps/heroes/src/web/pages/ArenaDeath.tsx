import { useState } from "react";
import { BAG_KINDS, acceptDeathMatch, engageDeathMatch, orderDeathMatch } from "../../world/death-match.ts";
import type { Signer } from "../../world/tx.ts";
import { ANY, when } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { DEATH_ABSORB, dangerLines, deathEntryRefusal, deathPostRefusal, engageInBackground } from "../panels/death.ts";
import { go } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { ArenaBoard, ArenaTabs, ItemChoice, useArena, type Posting } from "./ArenaBoard.tsx";
import { choicesOf, choosing, clock, declares, opponentLines, type Accepting } from "./challenges.ts";
import "./ArenaDeath.css";

interface Post extends Posting { readonly kind: "post" }
interface Accept extends Accepting { readonly kind: "accept" }

const PERMANENT = <span className="chip permanent">permanent</span>;
const danger = (lines: string[]) => lines.map((l, i) => (i === 1 ? <b className="dies">{l}</b> : l));

export function ArenaDeath({ route }: { route: string }) {
  const arena = useArena("deathMatch", route, deathEntryRefusal);
  const { game, world, say, served } = arena;
  const [sheet, setSheet] = useState<Post | Accept | null>(null);

  const accept = async (s: Accept, sign: Signer) => {
    if (BigInt(nowSeconds()) >= s.acceptNotAfter) {
      setSheet(null);
      return say(s.row.text, "bad", `${s.row.entry.id}: This sheet was open for more than a minute, so its signature could no longer start the death match. Accept again.`);
    }
    const acceptance = await acceptDeathMatch(world, s.row.entry, s.row.order, s.orderer, s.acceptor, s.acceptNotAfter, sign, BigInt(nowSeconds()), s.item);
    void engageInBackground(game, engageDeathMatch(world, s.orderer, s.acceptor, s.row.order, acceptance, BigInt(nowSeconds() - 2)), s.orderer, s.acceptor);
    go(`/hero/${s.acceptor.serial}`);
  };

  const post = async (s: Post, sign: Signer) => {
    await arena.publish(await orderDeathMatch(world, s.entry, s.hero, s, sign), s.hero);
    setSheet(null);
  };

  return (
    <div className="death-board">
      <div className="arena-mode"><h1>Death match</h1><ArenaTabs kind="deathMatch" preferredHero={arena.preferredHero} /></div>
      <p className="arena-intro death-warning">
        <strong>The losing hero is destroyed, even with no stake.</strong> If you stake sats, both heroes risk the same amount. The winner takes the stake, and {DEATH_ABSORB}.
        Entry requires at most {BAG_KINDS} kinds of assets in the hero’s bag besides HERO.
      </p>

      <ArenaBoard key={route} arena={arena} post={deathPostRefusal} chip={PERMANENT}
        onAccept={(a) => setSheet({ kind: "accept", ...a })} onPost={(p) => setSheet({ kind: "post", ...p })} />

      {sheet?.kind === "post" && (() => {
        const n = serialLabel(sheet.hero.serial);
        const who = sheet.low === ANY.low && sheet.high === ANY.high ? "Anyone" : `Anyone whose hero rates ${sheet.low}–${sheet.high}`;
        return (
          <SignSheet action="Post a death match for" serial={sheet.hero.serial} expected={sheet.expected} entry={sheet.entry} failed={`${sheet.entry.id}: The death match was not posted`} danger
            lines={[
              `${who} can start this death match with ${n} until ${when(sheet.expiry)}, until ${n} enters any session, or until you withdraw.`,
              ...declares(world, n, sheet.item),
              ...danger(dangerLines({ n, value: BigInt(sheet.hero.coin.value), stake: sheet.stake, endsBy: sheet.expiry + BigInt(sheet.length), served: served === true })),
            ]}
            onConfirm={(sign) => post(sheet, sign)} onCancel={() => setSheet(null)} />
        );
      })()}
      {sheet?.kind === "accept" && (() => {
        const k = serialLabel(sheet.acceptor.serial), n = serialLabel(sheet.orderer.serial), p = sheet.row.posted;
        const latest = p.expiry < sheet.acceptNotAfter ? p.expiry : sheet.acceptNotAfter;
        return (
          <SignSheet action="Accept the death match with" serial={sheet.acceptor.serial} expected={sheet.expected} entry={sheet.row.entry} failed={`${sheet.row.entry.id}: The death match did not start`} danger
            lines={[
              ...opponentLines(n, k, sheet),
              ...declares(world, k, sheet.item),
              ...danger(dangerLines({ n: k, value: BigInt(sheet.acceptor.coin.value), stake: p.stake, endsBy: latest + p.length, served: served === true })),
              `Anyone holding both signatures can start ${k}'s death match against ${n} until ${clock(sheet.acceptNotAfter)}; this page starts it now.`,
            ]}
            onConfirm={(sign) => accept(sheet, sign)} onCancel={() => setSheet(null)}>
            <ItemChoice choices={choicesOf(world, sheet.acceptor, sheet.row.order.terms.terms)} value={sheet.item} onChange={(item) => setSheet({ ...sheet, ...choosing(world, sheet, item) })} />
          </SignSheet>
        );
      })()}
    </div>
  );
}
