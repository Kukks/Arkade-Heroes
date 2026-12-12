import { F, K, PATTERNS, block, type Art } from "../engine/fight.ts";
import { percent, scout } from "./scout.ts";
import { CHAMPIONS, choice, type gateFor } from "./trials.ts";

type Effect = "crit" | "burn" | "shield" | "drain" | "stun" | "power" | "strike";

function explain(art: Art, damage: number): { effect: Effect; detail: string } {
  if (art.flags & F.STUN) return { effect: "stun", detail: `A hit has a ${percent(art.param / 256)} chance to stun for one turn.` };
  if (art.flags & F.DRAIN) return { effect: "drain", detail: `At this damage, recover up to ${Math.floor(damage / K.DRAIN_DIV)} missing HP.` };
  if (art.flags & F.BURN) return { effect: "burn", detail: `Burns the foe for up to ${K.BURN_ROUNDS} rounds.` };
  if (art.flags & F.SHIELD) return { effect: "shield", detail: "Your shield halves hits through the next round." };
  if (art.crit) return { effect: "crit", detail: "Extra chance to deal double damage." };
  if (art.power > K.PERCENT) return { effect: "power", detail: "Hits harder than a regular Strike." };
  return { effect: "strike", detail: "A basic hit that uses attack." };
}

export function training(gate: Pick<ReturnType<typeof gateFor>, "builds" | "opponent">, hero: number, item: number) {
  const { level, block: equipped } = gate.builds[choice(hero, item)]!;
  const foe = gate.opponent.block;
  const bare = block(CHAMPIONS[hero]!.genome, level);
  const { oldYou, you, them, oldThem, first, before } = scout(bare, equipped, foe, 0);
  const order = PATTERNS[equipped.pattern]!;
  const opening = them.moves[0]!;
  return {
    level, hp: you.hp, first, before,
    incoming: { name: opening.name, damage: opening.damage, baseDamage: oldThem.moves[0]!.damage },
    moves: you.moves.map((move, i) => ({
      ...move, baseDamage: oldYou.moves[i]!.damage, ...explain(equipped.arts[order[i]!], move.damage),
    })),
  };
}
