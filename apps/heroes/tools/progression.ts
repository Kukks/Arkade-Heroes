import { K, levelOf } from "../src/engine/fight.ts";
import { CATALOG } from "../src/world/genesis.ts";
import { ENERGY_CAP, ENERGY_RATE, XP_PER_ENERGY, cleared, eggState, serialOf, trained } from "../src/world/kernel.ts";
import { HUNT_ENERGY } from "../src/world/wilds.ts";
import { rate, wilson } from "./measurement.ts";

const DAY = 86_400n;
const ceilDiv = (x: bigint, y: bigint) => (x + y - 1n) / y;
const days = (seconds: bigint) => (Number(seconds) / Number(DAY)).toFixed(3);

function trainTo(totalEnergy: bigint) {
  const start = 2n * ENERGY_RATE * ENERGY_CAP;
  let t = start, state = cleared(eggState(serialOf(0n, 0n), 0n));
  for (let remaining = totalEnergy; remaining > 0n;) {
    const energy = remaining < ENERGY_CAP ? remaining : ENERGY_CAP;
    const ready = (state.energyAt as bigint) + energy * ENERGY_RATE;
    if (t < ready) t = ready;
    state = trained(state, t, energy);
    remaining -= energy;
  }
  return { xp: state.xp as bigint, elapsed: t - start };
}

export function showProgression() {
  console.log("\nprogression: energy, XP and days of full play (exact rules, no sampling)");
  console.log(`  1 energy every ${ENERGY_RATE} seconds, ${ENERGY_CAP} stored, ${XP_PER_ENERGY} XP/energy. After the initial reserve, ${DAY / ENERGY_RATE} energy and ${DAY / ENERGY_RATE * XP_PER_ENERGY} XP per day.`);
  console.log("  Refill preserves partial progress below the cap and discards time accumulated beyond the cap.");
  console.log("  Refill and XP: contracts/kernel/hero.ark:37-39,153-165; src/world/kernel.ts:24-26,125-140.");
  console.log("  A newly hatched hero starts at 0 XP with a full reserve from the zero refill timestamp: contracts/kernel/mint_lane.ark:93; src/world/kernel.ts:42-52.");
  console.log("  Level rule: contracts/lib/fight.ark:43-52; src/engine/fight.ts:6,108-109.");
  console.log(`  Hunt: ${HUNT_ENERGY} energy at entry, whether it wins or loses (contracts/modules/wilds.ark:12,40; src/world/wilds.ts:14,67-74).`);
  console.log("  Duel: 0 in world orders (src/world/duel.ts:84; src/world/orders.ts:61-65,90-95).");
  console.log("  Death match: 0 in world orders (src/world/death-match.ts:29-32,45-47; src/world/orders.ts:61-65,90-95).");
  console.log("  Pair entry charges the signed terms to both heroes. Duel and death match settlement keep their XP and refill timestamp (contracts/kernel/hero.ark:199-220; contracts/modules/duel.ark:44-57,77-79; contracts/modules/death_match.ark:44-57,77-79).");
  console.log("  Breed costs 0 energy, consumes one breed per parent and starts cooldown (contracts/kernel/hero.ark:564-567,626; src/world/kernel.ts:289-296,311-312).");
  console.log("  Train: 1 to available energy, chosen by the player (contracts/kernel/hero.ark:487-494; src/world/actions.ts:445-447; src/world/kernel.ts:306-309).");
  console.log("  Days start at hatch with full energy and assume spends as soon as energy permits. Hunt days exclude settlement time.");
  console.log("  level   min XP   energy   train days   hunts   hunt days (energy only)");
  for (const level of [5, 10, 20, 40, K.LEVEL_CAP]) {
    const threshold = BigInt(K.LEVEL_DIV) * BigInt(level) ** 2n;
    const energy = ceilDiv(threshold, XP_PER_ENERGY);
    const training = trainTo(energy);
    if (levelOf(threshold - 1n) !== level - 1 || levelOf(training.xp) !== level) {
      throw new Error(`expected level ${level} at ${energy} energy`);
    }
    const hunts = ceilDiv(energy, HUNT_ENERGY);
    const huntEnergy = hunts * HUNT_ENERGY;
    const recharge = huntEnergy > ENERGY_CAP ? huntEnergy - ENERGY_CAP : 0n;
    const cells = [level, threshold, energy, days(training.elapsed), hunts, days(recharge * ENERGY_RATE)];
    console.log("  " + cells.map((cell, i) => String(cell).padStart([5, 8, 8, 12, 8, 11][i]!)).join(" "));
  }
}

export interface HuntSample {
  readonly level: number;
  readonly depth: number;
  readonly wins: number;
  readonly samples: number;
}

const attempts = (wins: number, p: number) => p > 0 ? (wins / p).toFixed(2) : "infinity";

export function showTrophy(rows: readonly HuntSample[]) {
  const prices = [...CATALOG, { ...CATALOG[0]!, name: "Iron Blade (Forge e2e)", price: 3n }];
  console.log("\nTROPHY: hunts per Forge item from an empty balance");
  console.log("  A win pays 3 + depth TROPHY from stock. A loss pays 0 (contracts/modules/wilds.ark:62-81; src/world/wilds.ts:56-63,85-103).");
  console.log("  Forge burns the item price (contracts/modules/forge.ark:14-15,41; src/world/forge.ts:74-80).");
  console.log("  Browser e2e reads a manifest with the default catalog (src/world/genesis.ts:52-56,65; tools/genesis.ts:43-47; test/web/lib.ts:31-37).");
  console.log("  Forge e2e changes only the Iron Blade price for its generated manifest (test/e2e/forge.e2e.ts:26-27,72-78).");
  console.log("  Each item cell gives wins needed, then mean attempts and 95% limits derived from the win rate.");
  console.log("  Assumes fixed level/depth and population win odds on each attempt, no starting TROPHY and stock that can pay. A single hero's odds vary.");
  const firstHuntLevel = levelOf(HUNT_ENERGY * XP_PER_ENERGY);
  console.log(`  Level 0 is a simulated reference. The first hunt from 0 XP fights at level ${firstHuntLevel}, after entry grants XP.`);
  console.log("  level depth   n | win rate (95%) | TROPHY per win | " + prices.map(({ name, price }) => `${name} (${price})`).join(" | "));
  for (const { level, depth, wins, samples } of rows) {
    const loot = BigInt(3 + depth);
    const p = wins / samples;
    const [low, high] = wilson(wins, samples);
    const items = prices.map(({ price }) => {
      const needed = Number(ceilDiv(price, loot));
      return `${needed} / ${attempts(needed, p)} [${attempts(needed, high)}, ${attempts(needed, low)}]`;
    });
    console.log(`  ${String(level).padStart(5)} ${String(depth).padStart(5)} ${String(samples).padStart(5)} | ${rate(wins, samples)} | ${loot} | ${items.join(" | ")}`);
  }
}
