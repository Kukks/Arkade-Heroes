import { F, K, PATTERNS, critOf, dodgeOf, hitPower, ringPct, type FighterBlock, type Side } from "../engine/fight.ts";

// Count initiative roll pairs. A wins ties. A fixed replay seed never rerolls.
export function firstChance(me: number, foe: number, side: Side): number {
  let wins = 0;
  for (let roll = 0; roll < K.INIT_SPREAD; roll++) {
    const upper = me + roll - foe + (side === 0 ? 1 : 0);
    wins += Math.min(K.INIT_SPREAD, Math.max(0, upper));
  }
  return wins / (K.INIT_SPREAD ** 2);
}

export function scoutFighter(me: FighterBlock, foe: FighterBlock) {
  const moves = PATTERNS[me.pattern]!.map(index => {
    const art = me.arts[index];
    return {
      name: art.name,
      magic: Boolean(art.flags & F.MAG),
      damage: Math.max(K.MIN_DAMAGE, hitPower(me, foe, art)),
      crit: Math.min(K.CRIT_ROLL_CAP, critOf(me, foe) + art.crit) / 256,
    };
  });
  return { hp: me.hp, moves, element: ringPct(me, foe) - K.PERCENT, dodge: dodgeOf(me, foe) / 256 };
}

export const percent = (chance: number) => `${Math.round(1000 * chance) / 10}%`;

// Show one example per side. Prefer the hit that ended the previous fight.
export function relicChanges(worn: FighterBlock, next: FighterBlock, foe: FighterBlock, finalArt?: string) {
  const { you, oldYou, them, oldThem, first, before } = scout(worn, next, foe, 0);
  const changes: { label: string; from: string; to: string; better: boolean }[] = [];
  function example(previous: typeof you, after: typeof you, incoming: boolean) {
    const changed = (i: number) => after.moves[i]!.damage !== previous.moves[i]!.damage;
    const hit = incoming ? after.moves.findIndex((m, i) => m.name === finalArt && changed(i)) : -1;
    const index = hit >= 0 ? hit : after.moves.findIndex((_, i) => changed(i));
    if (index < 0) return;
    const old = previous.moves[index]!, move = after.moves[index]!;
    changes.push({
      label: `${incoming ? "Their" : "Your"} ${move.name}`, from: String(old.damage), to: `${move.damage} dmg`,
      better: incoming ? move.damage < old.damage : move.damage > old.damage,
    });
  }
  example(oldYou, you, false);
  example(oldThem, them, true);
  if (next.hp !== worn.hp) changes.push({
    label: "Starting HP", from: String(worn.hp), to: String(next.hp), better: next.hp > worn.hp,
  });
  if (first !== before) changes.push({
    label: "First move odds", from: percent(before), to: percent(first), better: first > before,
  });
  return changes;
}

/** Compare to the same hero without an item. Never inspect a seed or predict the result. */
export function scout(base: FighterBlock, equipped: FighterBlock, foe: FighterBlock, side: Side) {
  const you = scoutFighter(equipped, foe), them = scoutFighter(foe, equipped);
  const oldYou = scoutFighter(base, foe), oldThem = scoutFighter(foe, base);
  const before = firstChance(base.init, foe.init, side), first = firstChance(equipped.init, foe.init, side);
  const hint = () => {
    if (equipped.fortune !== base.fortune) {
      const crit = (a: FighterBlock, b: FighterBlock) => percent(critOf(a, b) / 256);
      if (critOf(equipped, foe) > critOf(base, foe))
        return `Base crit ${crit(base, foe)} → ${crit(equipped, foe)}`;
      if (critOf(foe, equipped) < critOf(foe, base))
        return `Rival base crit ${crit(foe, base)} → ${crit(foe, equipped)}`;
      return "Both crit rates are capped. Try other gear.";
    }
    if (equipped.init > base.init) {
      if (first !== before) return `Move first ${percent(before)} → ${percent(first)}`;
      return first === 1 ? "Already first every round. Try other gear." : "Still second every round. Try other gear.";
    }
    if (equipped.mag > base.mag && !you.moves.some(m => m.magic)) return "No magic moves. Try another relic.";
    const defending = equipped.def > base.def;
    const moves = defending ? them.moves : you.moves;
    const old = defending ? oldThem.moves : oldYou.moves;
    const i = moves.findIndex((move, j) => move.damage !== old[j]!.damage);
    if (i < 0 && first !== before) return `Move first ${percent(before)} → ${percent(first)}`;
    if (i < 0) return "No change to direct hits. Try other gear.";
    return `${defending ? "Incoming " : ""}${moves[i]!.name} ${old[i]!.damage} → ${moves[i]!.damage} dmg`;
  };
  return { first, before, you, them, oldYou, oldThem, hint: hint() };
}
