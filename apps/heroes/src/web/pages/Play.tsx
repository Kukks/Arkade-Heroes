import { ABSORB_CHANCE } from "../../engine/death-match.ts";
import { CARRIER } from "../../world/kernel.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { NO_BREED, NO_LANE, isEgg } from "../game.ts";
import { sats, useGame, useSnapshot } from "../state.ts";
import { forgeWhat } from "./forge.ts";
import "./Play.css";

type Stake = "free" | "energy only" | "costs sats" | "costs TROPHY" | "permanent";
const STAKE_CLASS: Readonly<Record<Stake, string>> = { "free": "free", "energy only": "energy", "costs sats": "sats", "costs TROPHY": "trophy", "permanent": "permanent" };
export const DEATH_MATCH_WHAT = `Both heroes stake sats, and the loser's hero is burned for good. The winner takes the stake, and each expressed trait of the loser that outranks the winner's carried trait at its locus has a ${(ABSORB_CHANCE * 100) / 256}% chance to become the winner's carried trait.`;

export function Play() {
  const game = useGame();
  const snap = useSnapshot(game);
  const ready = snap.heroes.find((h) => !isEgg(h));
  const modes: readonly { name: string; href: string; stake: Stake; what: string }[] = [
    {
      name: "Practice", href: ready ? `#/hero/${ready.serial}` : "#/summon", stake: "free",
      what: `A fight in your browser against a wild creature. Nothing is signed and the ledger does not change.${ready ? "" : " Summon a hero first."}`,
    },
    { name: "Hunt", href: "#/hunt", stake: "energy only", what: `A hero spends ${HUNT_ENERGY} energy to fight a creature of the Wilds. A win pays ${sats(CARRIER)} and trophies to your wallet. A hero cannot die on a hunt.` },
    { name: "Duel", href: "#/arena", stake: "costs sats", what: "A hero stakes sats from its purse against another player's hero. The winner takes the stake. Neither hero can die." },
    { name: "Death match", href: "#/arena?mode=death", stake: "permanent", what: DEATH_MATCH_WHAT },
    { name: "Breed", href: "#/breed", stake: "costs sats", what: game.lane === undefined ? NO_BREED : "Two heroes make an egg. The dam's purse pays the lane fee, plus a stud fee when the sire is another player's." },
    { name: "Summon", href: "#/summon", stake: "costs sats", what: game.cost === undefined ? NO_LANE : `${sats(game.cost)} for an egg that hatches from a public drand round about half a minute later.` },
    { name: "Graveyard", href: "#/graveyard", stake: "free", what: "Heroes that died or retired, each checked against the ledger." },
    { name: "Forge", href: "#/forge", stake: "costs TROPHY", what: forgeWhat(game.world) },
  ];
  return (
    <>
      <header className="page-head"><h1>Play</h1></header>
      <p className="muted lead">Each mode says what it puts at stake. Nothing is signed until you confirm it.</p>
      <ul className="modes">
        {modes.map((m) => (
          <li key={m.name}>
            <a className={`mode ${STAKE_CLASS[m.stake]}`} href={m.href}>
              <span className="mode-name">{m.name}</span>
              <span className={`chip ${STAKE_CLASS[m.stake]}`}>{m.stake}</span>
              <span className="mode-what">{m.what}</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
