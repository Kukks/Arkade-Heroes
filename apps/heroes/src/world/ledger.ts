import { base64, hex } from "@scure/base";
import { Extension, ExtensionNotFoundError, Transaction, asset, type ExtensionPacket } from "@arkade-os/sdk";
import { decode, Roll, Sheet, State, type RecordData } from "@arkade/packet-state";
import { BASE } from "./kernel.ts";
import type { World } from "./world.ts";

export interface Coin {
  readonly txid: string;
  readonly vout: number;
  readonly value: number;
  readonly script: string;
  readonly isSpent: boolean;
  /** The operator swept this coin: it can still be renewed, but not spent. */
  readonly isSwept?: boolean;
  readonly isUnrolled: boolean;
  readonly arkTxId: string;
  readonly expiresAt: number | undefined;
  readonly createdAt?: number | undefined;
  readonly assets: readonly { readonly assetId: string; readonly amount: string }[];
  readonly commitmentTxids: readonly string[];
}

export interface Hero {
  readonly serial: bigint;
  readonly slot: number;
  readonly coin: Coin;
  readonly sheet: RecordData;
  readonly state: RecordData;
  /** The packet 74 record that starts with the serial: `renew` keeps it, `hatchBred` hatches from it. */
  readonly roll?: RecordData;
}

export const MAX_SCRIPTS = 1000;
const PAGE = 500;
const MAX_PAGES = 1000;
const DEADLINE_MS = 10_000;

function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null) throw new Error(`indexer: ${what} is not an object`);
  return Object.fromEntries(Object.entries(v));
}

function list(v: unknown, what: string): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`indexer: ${what} is not a list`);
  return v;
}

// The body goes to the console only: errors reach the page, and the body is the indexer's text.
async function getJson(url: string, what: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(DEADLINE_MS) });
  const text = await res.text();
  if (!res.ok) {
    console.warn(`${what}: GET ${url} -> ${res.status}:`, text);
    throw new Error(`${what}: the indexer answered HTTP ${res.status}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    console.warn(`${what}: GET ${url} is not JSON:`, text);
    throw new Error(`${what}: the indexer's answer is not JSON`);
  }
}

// As the SDK's parseWireExpiry reads it, less the block height: anything but a time from 2025 on is unknown.
function expiry(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n * 1000 >= Date.UTC(2025, 0, 1) ? n : undefined;
}

const TXID = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})*$/;

// A row's ids and script reach request paths and messages, so one naming them otherwise is skipped, its value unrepeated.
function toCoin(v: unknown): Coin | undefined {
  const o = obj(v, "vtxo");
  const at = obj(o.outpoint, "outpoint");
  const txid = String(at.txid), arkTxId = String(o.arkTxid ?? ""), script = String(o.script);
  const bad = !TXID.test(txid) ? "txid" : arkTxId !== "" && !TXID.test(arkTxId) ? "arkTxid" : !HEX.test(script) ? "script" : undefined;
  if (bad) {
    console.warn(`coin listing: skipped a row whose ${bad} is not lowercase hex`);
    return undefined;
  }
  return {
    txid, vout: Number(at.vout), value: Number(o.amount), script, isSpent: o.isSpent === true, isSwept: o.isSwept === true, isUnrolled: o.isUnrolled === true,
    arkTxId, expiresAt: expiry(o.expiresAt), createdAt: expiry(o.createdAt),
    assets: list(o.assets, "assets").map((a) => {
      const x = obj(a, "asset");
      return { assetId: String(x.assetId), amount: String(x.amount) };
    }),
    commitmentTxids: list(o.commitmentTxids, "commitmentTxids").map(String),
  };
}

// Pages count from 1; index 0 returns page 1 again.
async function vtxos(url: string, query: string): Promise<Coin[]> {
  const out: Coin[] = [];
  for (let i = 1, pages = 1; ; pages++) {
    const r = obj(await getJson(`${url}/v1/indexer/vtxos?${query}&page.size=${PAGE}&page.index=${i}`, "coin listing"), "response");
    out.push(...list(r.vtxos, "vtxos").flatMap((v) => toCoin(v) ?? []));
    const page = obj(r.page ?? {}, "page");
    if (!(Number(page.current) < Number(page.total))) return out;
    if (pages === MAX_PAGES) throw new Error(`coin listing: did not end after ${MAX_PAGES} pages`);
    const next = page.next === undefined ? i + 1 : Number(page.next);
    if (!(next > i)) throw new Error(`coin listing: the indexer's page cursor does not advance from ${i}`);
    i = next;
  }
}

export const assetsOf = (c: Pick<Coin, "assets">): Record<string, bigint> =>
  Object.fromEntries(c.assets.map((a) => [a.assetId, BigInt(a.amount)]));
export const held = (c: Pick<Coin, "assets">, assetId: string): bigint => assetsOf(c)[assetId] ?? 0n;

/** Coins at these scripts: every row the indexer lists, only the spendable ones, or the `"renewable"` ones, which are the spendable and the swept. */
export async function coinsAt(url: string, scripts: readonly string[], spendableOnly: boolean | "renewable" = false): Promise<Coin[]> {
  const only = spendableOnly === "renewable" ? "&renewableOnly=true" : spendableOnly ? "&spendableOnly=true" : "";
  const out: Coin[] = [];
  for (let i = 0; i < scripts.length; i += MAX_SCRIPTS) {
    out.push(...(await vtxos(url, scripts.slice(i, i + MAX_SCRIPTS).map((s) => `scripts=${s}`).join("&") + only)));
  }
  return out;
}

export const coinAt = async (url: string, txid: string, vout: number): Promise<Coin | undefined> =>
  (await vtxos(url, `outpoints=${txid}:${vout}`)).find((c) => c.txid === txid && c.vout === vout);

/** Coins holding an asset, wherever they sit: the spendable ones, the `renewable` ones (spendable or swept), or `any` the indexer lists, spent ones included. */
export const holders = (url: string, assetId: string, only: "spendable" | "renewable" | "any" = "spendable"): Promise<Coin[]> =>
  vtxos(url, only === "any" ? `assetIds=${assetId}` : `assetIds=${assetId}&${only}Only=true`);

/** The coins at these outpoints (`txid:vout`), in whatever state the indexer lists them now. */
export const coinsOf = async (url: string, outpoints: readonly string[]): Promise<Coin[]> =>
  outpoints.length ? vtxos(url, outpoints.map((o) => `outpoints=${o}`).join("&")) : [];

/** A coin just created: the indexer lists it a moment after the operator accepts its transaction. */
export async function coin(url: string, txid: string, vout: number): Promise<Coin> {
  for (const end = Date.now() + 20_000; ; ) {
    const c = await coinAt(url, txid, vout);
    if (c) return c;
    if (Date.now() > end) throw new Error(`the indexer does not list ${txid}:${vout}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function fetchTx(url: string, txid: string): Promise<Uint8Array> {
  const [psbt] = list(obj(await getJson(`${url}/v1/indexer/virtualTx/${txid}`, `transaction ${txid}`), "response").txs, "txs");
  if (typeof psbt !== "string") throw new Error(`virtualTx ${txid}: not served`);
  const raw = base64.decode(psbt);
  const id = Transaction.fromPSBT(raw).id;
  if (id !== txid) throw new Error(`virtualTx ${txid}: the indexer served ${id}`);
  return raw;
}

// ponytail: one entry per transaction read, never evicted; what is read from a transaction is fixed by its id.
const served = new Map<string, Promise<Uint8Array>>();

export async function virtualTx(url: string, txid: string): Promise<Transaction> {
  const key = `${url} ${txid}`;
  let raw = served.get(key);
  if (!raw) {
    raw = fetchTx(url, txid);
    served.set(key, raw);
    raw.catch(() => served.delete(key));
  }
  return Transaction.fromPSBT(await raw);
}

export async function packetsOf(url: string, txid: string): Promise<Record<number, Uint8Array>> {
  const out: Record<number, Uint8Array> = {};
  for (const p of Extension.fromTx(await virtualTx(url, txid)).getPackets()) out[p.type()] = p.serialize();
  return out;
}

/** The asset packet's groups, each under the id it names or the one it issues; none when the transaction carries no asset packet. */
function assetGroups(tx: Transaction): { readonly id: string; readonly outputs: readonly { vout: number; amount: bigint }[] }[] {
  let packets: readonly ExtensionPacket[] = [];
  try {
    packets = Extension.fromTx(tx).getPackets();
  } catch (e) {
    if (!(e instanceof ExtensionNotFoundError)) throw e;
  }
  const p = packets.find((x) => x.type() === asset.Packet.PACKET_TYPE);
  return (p ? asset.Packet.fromBytes(p.serialize()).groups : [])
    .map((g, i) => ({ id: (g.assetId ?? asset.AssetId.create(tx.id, i)).toString(), outputs: g.outputs }));
}

/** Units of `assetId` that the transaction's asset packet gives output `vout`; a group issued here has the id it issues. */
export function unitsAt(tx: Transaction, assetId: string, vout: number): bigint {
  let units = 0n;
  for (const g of assetGroups(tx)) {
    if (g.id !== assetId) continue;
    for (const o of g.outputs) if (o.vout === vout) units += o.amount;
  }
  return units;
}

/** Units of every asset the transaction's asset packet gives output `vout`. */
export function assetsAt(tx: Transaction, vout: number): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const g of assetGroups(tx)) {
    for (const o of g.outputs) if (o.vout === vout) out.set(g.id, (out.get(g.id) ?? 0n) + o.amount);
  }
  return out;
}

export async function laneCoin(world: World, id: bigint): Promise<Coin> {
  const script = hex.encode(world.lane(id).pkScript);
  const found = (await holders(world.manifest.operator, world.assets.heroCtrl))
    .find((c) => c.script === script && held(c, world.assets.heroCtrl) === 1n);
  if (!found) throw new Error(`lane ${id}: no unspent coin holds its control unit`);
  return found;
}

export async function heroCoins(world: World, only: "spendable" | "renewable" = "spendable"): Promise<Coin[]> {
  return (await holders(world.manifest.operator, world.assets.hero, only)).filter((c) => {
    if (c.isSpent || c.isUnrolled || (only === "spendable" && c.isSwept)) return false;
    const n = held(c, world.assets.hero);
    return n >= BASE && c.script === hex.encode(world.heroScript(n));
  });
}

const le8 = (v: bigint) => hex.encode(Uint8Array.from({ length: 8 }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn)));

export async function readHero(world: World, c: Coin): Promise<Hero> {
  const serial = held(c, world.assets.hero);
  const tx = await virtualTx(world.manifest.operator, c.txid);
  const out = c.vout < tx.outputsLength ? tx.getOutput(c.vout) : undefined;
  if (!out?.script || hex.encode(out.script) !== c.script || out.amount !== BigInt(c.value) || unitsAt(tx, world.assets.hero, c.vout) !== serial) {
    throw new Error(`${c.txid}:${c.vout}: the transaction does not hold ${c.value} sats and serial ${serial} at this output's script`);
  }
  const pk = await packetsOf(world.manifest.operator, c.txid);
  const sheets = pk[Sheet.type] ?? new Uint8Array(0);
  const states = pk[State.type] ?? new Uint8Array(0);
  const mine = le8(serial);
  for (let slot = 0; (slot + 1) * Sheet.size <= sheets.length; slot++) {
    const sheet = sheets.subarray(slot * Sheet.size, (slot + 1) * Sheet.size);
    if (hex.encode(sheet.subarray(0, 8)) !== mine) continue;
    const state = states.subarray(slot * State.size, (slot + 1) * State.size);
    if (state.length !== State.size || hex.encode(state.subarray(0, 8)) !== mine) break;
    const rolls = pk[Roll.type] ?? new Uint8Array(0);
    const own = Array.from({ length: Math.floor(rolls.length / Roll.size) }, (_, k) => rolls.subarray(k * Roll.size, (k + 1) * Roll.size))
      .filter((r) => hex.encode(r.subarray(0, 8)) === mine);
    if (own.length > 1) throw new Error(`${c.txid}:${c.vout}: two roll records for serial ${serial}, which renew refuses`);
    return { serial, slot, coin: c, sheet: decode(Sheet, sheet), state: decode(State, state), ...(own[0] && { roll: decode(Roll, own[0]) }) };
  }
  throw new Error(`${c.txid}:${c.vout}: no sheet and state for serial ${serial} at one slot`);
}

export interface Skipped {
  readonly coin: Coin;
  readonly reason: string;
}

/** `skipped` is not enumerable, so the list still compares and serializes as a plain array. */
export type Heroes = Hero[] & { readonly skipped: readonly Skipped[] };

// ponytail: reads every hero of the world to find one owner's; an index by owner on the game server replaces it.
export async function heroesOf(world: World, ownerKey: Uint8Array, only?: "spendable" | "renewable"): Promise<Heroes> {
  const coins = await heroCoins(world, only);
  const read = await Promise.allSettled(coins.map((c) => readHero(world, c)));
  const key = hex.encode(ownerKey);
  const mine = read.flatMap((r) => (r.status === "fulfilled" && r.value.sheet.ownerKey instanceof Uint8Array && hex.encode(r.value.sheet.ownerKey) === key ? [r.value] : []));
  const skipped = read.flatMap((r, i) => (r.status === "rejected" ? [{ coin: coins[i]!, reason: r.reason instanceof Error ? r.reason.message : String(r.reason) }] : []));
  return Object.defineProperty(mine, "skipped", { value: skipped }) as Heroes;
}
