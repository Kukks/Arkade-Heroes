import { MAX_DUEL } from "./duel.ts";
import { MAX_HUNT } from "./wilds.ts";

export interface Lane {
  readonly id: bigint;
  readonly seqSupply: bigint;
  readonly treasury: string;
  readonly price: bigint;
  readonly script: string;
  readonly breedPrice: bigint;
}

export interface WildsSection {
  readonly trophy: string;
  readonly stockWindow: number;
}

export interface Manifest {
  readonly network: string;
  readonly operator: string;
  readonly signer: string;
  readonly genesis: string;
  readonly publisher: string;
  readonly renewWindow: number;
  readonly lanes: readonly Lane[];
  readonly wilds: WildsSection;
  readonly duel: { readonly poolWindow: number };
  readonly deathMatch: { readonly poolWindow: number };
}

function fields(v: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: not an object`);
  const o: Record<string, unknown> = Object.fromEntries(Object.entries(v));
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${where}: unknown field ${k}`);
  for (const k of keys) if (!(k in o)) throw new Error(`${where}: missing field ${k}`);
  return o;
}

function str(v: unknown, where: string): string {
  if (typeof v !== "string") throw new Error(`${where}: not a string`);
  return v;
}

function hexField(v: unknown, where: string, bytes?: number): string {
  const s = str(v, where);
  if (!/^([0-9a-f]{2})+$/.test(s) || (bytes !== undefined && s.length !== 2 * bytes)) {
    throw new Error(`${where}: not ${bytes ?? "some"} bytes of lowercase hex`);
  }
  return s;
}

function int(v: unknown, where: string): bigint {
  const s = str(v, where);
  if (!/^(0|[1-9][0-9]*)$/.test(s)) throw new Error(`${where}: not a decimal integer`);
  return BigInt(s);
}

/** A breeding pays the lane's price to the treasury as its own output, so it is at least a carrier. */
export function validateBreedPrice(v: bigint, where = "breedPrice"): bigint {
  if (v < 330n) throw new Error(`${where}: below the 330-sat carrier`);
  return v;
}

/** Six hours, the least time a world leaves heroes to renew before their coins expire. */
export const MIN_RENEW_WINDOW = 21_600;

export function validateRenewWindow(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < MIN_RENEW_WINDOW) throw new Error(`manifest.renewWindow: expected an integer of at least ${MIN_RENEW_WINDOW}`);
  return v;
}

export function validateStockWindow(v: unknown, renewWindow: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < renewWindow + 2 * MAX_HUNT) {
    throw new Error(`manifest.wilds.stockWindow: expected an integer of at least renewWindow + ${2 * MAX_HUNT}`);
  }
  return v;
}

/** A pool coin outside its renewal window outlives any duel the client offers by the renewal window. */
export function validatePoolWindow(v: unknown, renewWindow: number, where = "manifest.duel.poolWindow"): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < renewWindow + MAX_DUEL) {
    throw new Error(`${where}: expected an integer of at least renewWindow + ${MAX_DUEL}`);
  }
  return v;
}

function wildsSection(v: unknown, renewWindow: number): WildsSection {
  const w = fields(v, ["trophy", "stockWindow"], "manifest.wilds");
  return { trophy: hexField(w.trophy, "manifest.wilds.trophy", 34), stockWindow: validateStockWindow(w.stockWindow, renewWindow) };
}

export function parseManifest(json: unknown): Manifest {
  const m = fields(json, ["network", "operator", "signer", "genesis", "publisher", "renewWindow", "lanes", "wilds", "duel", "deathMatch"], "manifest");
  if (!Array.isArray(m.lanes)) throw new Error("manifest.lanes: not an array");
  const renewWindow = validateRenewWindow(m.renewWindow);
  const duel = fields(m.duel, ["poolWindow"], "manifest.duel");
  const deathMatch = fields(m.deathMatch, ["poolWindow"], "manifest.deathMatch");
  return {
    network: str(m.network, "manifest.network"),
    operator: str(m.operator, "manifest.operator"),
    signer: hexField(m.signer, "manifest.signer", 33),
    genesis: hexField(m.genesis, "manifest.genesis", 32),
    publisher: hexField(m.publisher, "manifest.publisher", 32),
    renewWindow,
    lanes: m.lanes.map((v: unknown, i: number) => {
      const at = `manifest.lanes[${i}]`;
      const l = fields(v, ["id", "seqSupply", "treasury", "price", "script", "breedPrice"], at);
      return {
        id: int(l.id, `${at}.id`),
        seqSupply: int(l.seqSupply, `${at}.seqSupply`),
        treasury: hexField(l.treasury, `${at}.treasury`, 32),
        price: int(l.price, `${at}.price`),
        script: hexField(l.script, `${at}.script`),
        breedPrice: validateBreedPrice(int(l.breedPrice, `${at}.breedPrice`), `${at}.breedPrice`),
      };
    }),
    wilds: wildsSection(m.wilds, renewWindow),
    duel: { poolWindow: validatePoolWindow(duel.poolWindow, renewWindow) },
    deathMatch: { poolWindow: validatePoolWindow(deathMatch.poolWindow, renewWindow, "manifest.deathMatch.poolWindow") },
  };
}

export function serializeManifest(m: Manifest): string {
  return JSON.stringify(m, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n";
}
