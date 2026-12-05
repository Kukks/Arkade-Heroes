import { hex } from "@scure/base";
import { EmulatorPacket, Extension, ExtensionNotFoundError, arkade, type ExtensionPacket, type Transaction } from "@arkade-os/sdk";
import { Mode, Sheet, State, decode } from "@arkade/packet-state";
import { ROUND_CAP } from "../engine/duel.ts";
import { block, fight, levelOf } from "../engine/fight.ts";
import { coin, coinsAt, held, packetsOf, readHero, unitsAt, virtualTx, type Coin, type Hero } from "./ledger.ts";
import { HUNT_ROUNDS } from "./wilds.ts";
import { functionHash, type Contract, type World } from "./world.ts";

export interface Fighter { readonly genome: Uint8Array; readonly level: number }

/** What a replay link names: side `a` is the challenger, or the hunter facing the wild side. */
export interface Fought {
  readonly seed: Uint8Array;
  readonly a: Fighter;
  readonly b: Fighter | { readonly element: number; readonly depth: number };
  readonly rounds: number;
}

/** What became of a hero with no live coin; `last` is read from the last coin it had. */
export type Fate =
  | { readonly kind: "buried"; readonly txid: string; readonly at: number | undefined; readonly last: Hero; readonly by: bigint; readonly fight: Fought }
  | { readonly kind: "retired"; readonly txid: string; readonly at: number | undefined; readonly last: Hero }
  | { readonly kind: "lapsed" | "frozen"; readonly last: Hero };

export type Session = "hunt" | "duel" | "deathMatch";

/** What one step ended; `won` is undefined where the ledger does not say who won. */
export type Ended =
  | { readonly kind: "hunt"; readonly won: boolean; readonly trophy: bigint; readonly fight: Fought }
  | {
    readonly kind: "duel" | "deathMatch"; readonly against: bigint; readonly stake: bigint;
    readonly how: "fight" | "forfeit" | "concession"; readonly won: boolean | undefined; readonly fight: Fought | undefined;
  }
  | { readonly kind: "breed"; readonly role: "dam" | "sire"; readonly mate: bigint; readonly egg: bigint }
  | { readonly kind: "freed"; readonly session: Session | undefined };

export type Outing = Ended & { readonly txid: string; readonly at: number | undefined };

export interface History {
  readonly outings: readonly Outing[];
  /** The walk stopped before the hero's first coin. */
  readonly older: boolean;
}

/** The most transactions one history walk reads, beside the listing of the hero's coins. */
export const HISTORY_READS = 30;

type Lead = "hunt" | "duel.run" | "duel.concede" | "duel.forfeit" | "deathMatch.bury" | "deathMatch.forfeit" | "retire" | "breed" | "abort";

function leads(world: World, serial: bigint): Map<string, Lead> {
  const m = new Map<string, Lead>();
  const add = (c: Contract, fn: string, lead: Lead) => m.set(hex.encode(functionHash(c, fn)), lead);
  add(world.wilds, "hunt", "hunt");
  for (const fn of ["run", "concede", "forfeit"] as const) add(world.duel, fn, `duel.${fn}`);
  for (const fn of ["bury", "forfeit"] as const) add(world.deathMatch, fn, `deathMatch.${fn}`);
  for (const fn of ["retire", "breed", "abort"] as const) add(world.hero(serial), fn, fn);
  return m;
}

/** The function input 0 spent through, which leads every step of this world. */
function leadOf(table: ReadonlyMap<string, Lead>, tx: Transaction): Lead | undefined {
  let packets: readonly ExtensionPacket[] = [];
  try {
    packets = Extension.fromTx(tx).getPackets();
  } catch (e) {
    if (!(e instanceof ExtensionNotFoundError)) throw e;
  }
  const p = packets.find((x) => x.type() === EmulatorPacket.PACKET_TYPE);
  const first = p && EmulatorPacket.fromBytes(p.serialize()).entries.find((e) => e.vin === 0);
  return first && table.get(hex.encode(arkade.arkadeScriptHash(first.script)));
}

async function coinsOf(world: World, serial: bigint): Promise<Coin[]> {
  const script = hex.encode(world.heroScript(serial));
  return (await coinsAt(world.manifest.operator, [script])).filter((c) => c.script === script && held(c, world.assets.hero) === serial);
}

/** Spent coins whose spender left the hero no coin: a death or a retirement. */
const ends = (coins: readonly Coin[]) => coins.filter((c) => c.isSpent && c.arkTxId !== "" && !coins.some((x) => x.txid === c.arkTxId));

const outputs = (tx: Transaction) => Array.from({ length: tx.outputsLength }, (_, v) => v);
const fighter = (h: Pick<Hero, "sheet" | "state">): Fighter => ({ genome: h.sheet.genome as Uint8Array, level: levelOf(h.state.xp as bigint) });

function recordsIn(pk: Record<number, Uint8Array>, serial: bigint): Pick<Hero, "sheet" | "state"> {
  const sheets = pk[Sheet.type] ?? new Uint8Array(0), states = pk[State.type] ?? new Uint8Array(0);
  for (let slot = 0; (slot + 1) * Sheet.size <= sheets.length; slot++) {
    const sheet = decode(Sheet, sheets.subarray(slot * Sheet.size, (slot + 1) * Sheet.size));
    if (sheet.serial === serial) return { sheet, state: decode(State, states.subarray(slot * State.size, (slot + 1) * State.size)) };
  }
  throw new Error(`no records for hero ${serial}`);
}

/** The duel or death match `h`'s coin is in, from the records beside it once revealed. */
async function sessionFight(world: World, h: Hero): Promise<Fought | undefined> {
  const data = h.roll?.data as Uint8Array | undefined;
  if (!data || h.roll?.stage === 0n) return undefined;
  const other = recordsIn(await packetsOf(world.manifest.operator, h.coin.txid), h.state.partner as bigint);
  if (hex.encode(other.state.sessionId as Uint8Array) !== hex.encode(h.state.sessionId as Uint8Array)) throw new Error(`hero ${h.serial}'s partner is in another session`);
  const [a, b] = data[0] === 0 ? [h, other] : [other, h];
  return { seed: data.slice(32, 64), a: fighter(a), b: fighter(b), rounds: ROUND_CAP };
}

export async function fateOf(world: World, serial: bigint): Promise<Fate | undefined> {
  const coins = await coinsOf(world, serial);
  const open = coins.filter((c) => !c.isSpent);
  if (open.length > 1) throw new Error(`hero ${serial}: the indexer lists ${open.length} unspent coins for it`);
  if (open[0]) {
    const c = open[0];
    if (c.isUnrolled) return { kind: "frozen", last: await readHero(world, c) };
    if (c.expiresAt !== undefined && c.expiresAt * 1000 <= Date.now()) return { kind: "lapsed", last: await readHero(world, c) };
    return undefined;
  }
  if (!coins.length) return undefined;
  const found = ends(coins);
  if (found.length !== 1) throw new Error(`hero ${serial}: ${found.length} of its coins were spent with no coin after them`);
  const end = found[0]!, txid = end.arkTxId, url = world.manifest.operator;
  const [last, tx] = await Promise.all([readHero(world, end), virtualTx(url, txid)]);
  // The spender keeps the hero: its new coin is not listed yet.
  if (outputs(tx).some((v) => unitsAt(tx, world.assets.hero, v) === serial)) return undefined;
  const lead = leadOf(leads(world, serial), tx);
  if (lead !== "retire" && lead !== "deathMatch.bury") throw new Error(`${txid} spent hero ${serial}'s last coin and is neither a burial nor a retirement`);
  const at = (await coin(url, txid, 0).catch(() => undefined))?.createdAt;
  if (lead === "retire") return { kind: "retired", txid, at, last };
  const by = last.state.partner as bigint;
  if (!outputs(tx).some((v) => unitsAt(tx, world.assets.hero, v) === by && hex.encode(tx.getOutput(v).script!) === hex.encode(world.heroScript(by)))) {
    throw new Error(`${txid} does not keep hero ${by}, the partner in hero ${serial}'s records`);
  }
  const fought = await sessionFight(world, last);
  if (!fought) throw new Error(`hero ${serial} was buried before its fight was revealed`);
  return { kind: "buried", txid, at, last, by, fight: fought };
}

function sessionOf(world: World, h: Hero): Session | undefined {
  if (((h.state.sessionFlags as bigint) & 1n) === 1n) return "deathMatch";
  const m = hex.encode(h.state.sessionModule as Uint8Array);
  return m === hex.encode(world.wilds.pkScript.subarray(2)) ? "hunt" : m === hex.encode(world.duel.pkScript.subarray(2)) ? "duel" : undefined;
}

/** What the step from `before` to `after` ended, if anything. */
async function outingOf(world: World, lead: Lead | undefined, tx: Transaction, before: Hero, after: Hero): Promise<Ended | undefined> {
  const settled = before.state.mode === Mode.SESSION && after.state.mode === Mode.IDLE;
  if (lead === "hunt") {
    const data = after.roll?.data as Uint8Array | undefined;
    if (!data || after.roll?.stage !== 1n) throw new Error(`${after.coin.txid}: a hunt without its outcome record`);
    return { kind: "hunt", won: data[0] === 1, trophy: BigInt(data[53]!), fight: { seed: data.slice(9, 41), a: fighter(before), b: { element: data[51]!, depth: data[52]! }, rounds: HUNT_ROUNDS } };
  }
  if (lead === "breed" && after.coin.vout < 2) {
    return { kind: "breed", role: after.coin.vout === 0 ? "dam" : "sire", mate: unitsAt(tx, world.assets.hero, 1 - after.coin.vout), egg: unitsAt(tx, world.assets.hero, 2) };
  }
  if (lead === "abort" && settled) return { kind: "freed", session: sessionOf(world, before) };
  if (!settled || !lead || !/^(duel|deathMatch)\./.test(lead)) return undefined;
  const stake = BigInt(before.coin.value) - (before.state.valueFloor as bigint);
  const paid = BigInt(before.coin.value) - BigInt(after.coin.value);
  const challenger = (before.roll?.data as Uint8Array | undefined)?.[0] === 0;
  const fought = await sessionFight(world, before);
  const how = lead.endsWith(".forfeit") ? "forfeit" : lead === "duel.concede" ? "concession" : "fight";
  // With no stake nothing moves, so the fight, or a forfeit's rule that the challenger wins, says who won.
  const b = fought?.b;
  const byFight = fought && b && "genome" in b ? fight(fought.seed, block(fought.a.genome, fought.a.level), block(b.genome, b.level), ROUND_CAP).winner === (challenger ? 0 : 1) : undefined;
  const won = lead === "deathMatch.bury" ? true : paid > 0n ? false : stake > 0n ? true : how === "forfeit" ? challenger : how === "fight" ? byFight : undefined;
  return { kind: lead.startsWith("deathMatch") ? "deathMatch" : "duel", against: before.state.partner as bigint, stake, how, won, fight: fought };
}

/** The hero's latest outings, newest first, from at most `HISTORY_READS` transactions. */
export async function historyOf(world: World, serial: bigint, limit = 10): Promise<History> {
  const coins = await coinsOf(world, serial);
  const url = world.manifest.operator, table = leads(world, serial);
  const bySpender = new Map(coins.filter((c) => c.arkTxId !== "").map((c) => [c.arkTxId, c]));
  const left = new Set(coins);
  // A coin a batch renewed has no spender link to its successor; the walk goes on from the newest coin left.
  const newest = () => [...left].reduce<Coin | undefined>((n, c) => (!n || (c.createdAt ?? 0) > (n.createdAt ?? 0) ? c : n), undefined);
  const read = new Set<string>();
  const outings: Outing[] = [];
  let cur = coins.find((c) => !c.isSpent) ?? ends(coins)[0] ?? newest();
  while (cur) {
    const prev = bySpender.get(cur.txid);
    const linked = prev !== undefined && left.has(prev);
    if (linked) {
      if (outings.length >= limit || new Set([...read, cur.txid, prev.txid]).size > HISTORY_READS) break;
      read.add(cur.txid).add(prev.txid);
      const [before, after, tx] = await Promise.all([readHero(world, prev), readHero(world, cur), virtualTx(url, cur.txid)]);
      const ended = await outingOf(world, leadOf(table, tx), tx, before, after);
      if (ended) outings.push({ txid: cur.txid, at: cur.createdAt, ...ended });
    }
    left.delete(cur);
    cur = linked ? prev : newest();
  }
  return { outings, older: cur !== undefined };
}
