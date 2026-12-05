import { Mode } from "@arkade/packet-state";
import { immigrate } from "../world/actions.ts";
import { signCard } from "../world/card.ts";
import { CARRIER, LANE_FLOOR, PURSE_CAP, cardDigest, retireDigest } from "../world/kernel.ts";
import { held, type Coin, type Hero } from "../world/ledger.ts";
import type { Lane } from "../world/manifest.ts";
import type { Signer } from "../world/tx.ts";
import { functionHash, type World } from "../world/world.ts";

export interface MoveSource {
  readonly source: World;
  readonly heroes: readonly Hero[];
  readonly error?: string;
}

export interface MoveLane {
  readonly lane: Lane;
  readonly coin?: Coin;
}

export interface MoveTerms {
  readonly lane: Coin;
  readonly program: Uint8Array;
  readonly notAfter: bigint;
}

export function moveChoice(source: World, hero: Hero, lanes: readonly MoveLane[], now: number): (MoveLane & { coin: Coin }) | string {
  if (hero.state.mode === Mode.EGG) return "It must hatch before it can move.";
  if (hero.state.mode === Mode.SESSION) return "Its session must end before it can move.";
  if (hero.state.mode !== Mode.IDLE) return "It must be idle before it can move.";
  if (hero.coin.assets.length !== 1) return "Its bag must be empty before it can move.";
  if (BigInt(hero.coin.value) > CARRIER + PURSE_CAP) return "Its purse exceeds this world’s limit.";
  const serial = held(hero.coin, source.assets.hero);
  const matching = lanes.filter(({ lane }) => lane.source?.hero === source.assets.hero && serial === hero.serial
    && serial >= lane.source.floor && serial <= lane.source.ceil);
  if (!matching.length) return "No receiving lane accepts this hero’s serial.";
  const spendable = matching.flatMap(({ lane, coin }) => coin ? [{ lane, coin }] : []);
  const ready = spendable.find(({ coin }) => coin.expiresAt === undefined || coin.expiresAt - now > LANE_FLOOR);
  return ready ?? (spendable.length ? "The receiving lane is too close to expiry." : "No receiving lane can take a hero right now.");
}

export function moveDigests(source: World, destination: World, hero: Hero, terms: MoveTerms) {
  const lane = destination.manifest.lanes.find((lane) => lane.script === terms.lane.script);
  if (!lane) throw new Error("This coin is not a receiving lane");
  const retire = retireDigest({
    worldId: source.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter: terms.notAfter,
    destination: functionHash(destination.lane(lane.id), "immigrate"), payout: destination.heroScript(hero.serial).slice(2),
  });
  return [retire, cardDigest(destination.worldId, terms.program)] as const;
}

export async function buildMove(source: World, destination: World, hero: Hero, terms: MoveTerms & { sign: Signer }) {
  const [retire] = moveDigests(source, destination, hero, terms);
  const sig = await terms.sign(retire);
  const card = await signCard(destination.worldId, terms.program, terms.sign);
  return immigrate(source, destination, hero, { ...terms, sig, card });
}
