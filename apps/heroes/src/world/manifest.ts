import { MAX_REPLAY_ROUNDS } from "../engine/duel.ts";
import { MAX_DUEL, RUN_ROUNDS } from "./duel.ts";
import { MAX_HUNT } from "./wilds.ts";

export interface LaneSource {
  readonly hero: string;
  readonly retireHash: string;
  readonly floor: bigint;
  readonly ceil: bigint;
}

export const MINT_LANE_V2 = "mint_lane_v2";

export interface Lane {
  readonly id: bigint;
  readonly seqSupply: bigint;
  readonly treasury: string;
  readonly price: bigint;
  readonly script: string;
  readonly breedPrice: bigint;
  /** Omit for the original MintLane covenant. */
  readonly artifact?: typeof MINT_LANE_V2;
  readonly source?: LaneSource;
}

export interface WildsSection {
  readonly trophy: string;
  readonly stockWindow: number;
}

export interface GearKind {
  readonly name: string;
  readonly price: bigint;
}

/** The gear genesis `txid` issues GEAR_CTRL as group 0 and kind k as group k; `script` is the Forge's. */
export interface GearSection {
  readonly txid: string;
  readonly ctrl: string;
  readonly kinds: readonly GearKind[];
  readonly script: string;
}

/** Constructor fields every module takes from the world itself, never from an entry's `args`. */
export const WORLD_WIDE = ["heroAsset", "worldId", "beacon", "beaconGenesis", "beaconPeriod", "renewWindow", "publisher", "gear"] as const;

export type ModuleStatus = "open" | "closing" | "closed";

export interface ModulePool {
  readonly coins: number;
  readonly sats: bigint;
  readonly trophy?: bigint;
}

/** One module version, with no pool plan when synthesized from its section. */
export interface ModuleEntry {
  readonly id: string;
  readonly kind: string;
  readonly artifact: string;
  readonly codeHash: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly script: string;
  readonly pool?: ModulePool;
  readonly status: ModuleStatus;
}

export type ModuleListing = Omit<ModuleEntry, "codeHash" | "script" | "pool"> & { readonly pool: ModulePool };

export interface Manifest {
  readonly network: string;
  readonly operator: string;
  readonly signer: string;
  readonly genesis: string;
  readonly publisher: string;
  readonly renewWindow: number;
  readonly lanes: readonly Lane[];
  readonly wilds: WildsSection;
  readonly duel: { readonly poolWindow: number; readonly roundCap: number };
  readonly deathMatch: { readonly poolWindow: number };
  readonly gear?: GearSection;
  /** Append-only; a kind's `.1` takes its args from that kind's section, and is made from it when not listed. */
  readonly modules?: readonly ModuleEntry[];
  readonly sources?: readonly Manifest[];
}

function fields(v: unknown, keys: readonly string[], where: string, optional: readonly string[] = []): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: not an object`);
  const o: Record<string, unknown> = Object.fromEntries(Object.entries(v));
  for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) throw new Error(`${where}: unknown field ${k}`);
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

export function validateStockWindow(v: unknown, renewWindow: number, where = "manifest.wilds.stockWindow"): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < renewWindow + 2 * MAX_HUNT) {
    throw new Error(`${where}: expected an integer of at least renewWindow + ${2 * MAX_HUNT}`);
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

/** A cap must end on a run and fit in a fight link. */
export function validateRoundCap(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < RUN_ROUNDS || v % RUN_ROUNDS !== 0 || v > MAX_REPLAY_ROUNDS) {
    throw new Error(`${where}: expected a positive multiple of ${RUN_ROUNDS} of at most ${MAX_REPLAY_ROUNDS}`);
  }
  return v;
}

/** A JSON value with every object's keys sorted, so a module's args serialize the same whatever order they were read in. */
export const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : typeof v === "object" && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v;

const KIND_ARGS: Readonly<Record<string, (a: Readonly<Record<string, unknown>>, renewWindow: number, at: string) => void>> = {
  wilds: (a, w, at) => {
    hexField(a.trophy, `${at}.trophy`, 34);
    validateStockWindow(a.stockWindow, w, `${at}.stockWindow`);
  },
  duel: (a, w, at) => {
    validatePoolWindow(a.poolWindow, w, `${at}.poolWindow`);
    validateRoundCap(a.roundCap, `${at}.roundCap`);
  },
  deathMatch: (a, w, at) => void validatePoolWindow(a.poolWindow, w, `${at}.poolWindow`),
};

const STATUSES: readonly string[] = ["open", "closing", "closed"] satisfies ModuleStatus[];
const LISTING_FIELDS = ["id", "kind", "artifact", "args", "pool", "status"] as const;

function moduleListing(e: Record<string, unknown>, at: string, renewWindow: number): ModuleListing {
  const kind = str(e.kind, `${at}.kind`);
  if (!/^[a-z][A-Za-z0-9]*$/.test(kind)) throw new Error(`${at}.kind: not a name of letters and digits`);
  const id = str(e.id, `${at}.id`);
  if (!new RegExp(`^${kind}\\.[1-9][0-9]*$`).test(id)) throw new Error(`${at}.id: not ${kind}.<n>`);
  const artifact = str(e.artifact, `${at}.artifact`);
  if (!/^[a-z][a-z0-9_]*$/.test(artifact)) throw new Error(`${at}.artifact: not an artifact name`);
  if (typeof e.args !== "object" || e.args === null || Array.isArray(e.args)) throw new Error(`${at}.args: not an object`);
  const args = canonical(e.args) as Record<string, unknown>;
  for (const k of Object.keys(args)) if ((WORLD_WIDE as readonly string[]).includes(k)) throw new Error(`${at}.args.${k}: a world-wide field, which every module takes from the world`);
  if (Object.hasOwn(KIND_ARGS, kind)) KIND_ARGS[kind]!(args, renewWindow, `${at}.args`);
  const p = fields(e.pool, ["coins", "sats"], `${at}.pool`, ["trophy"]);
  if (typeof p.coins !== "number" || !Number.isSafeInteger(p.coins) || p.coins < 0) throw new Error(`${at}.pool.coins: not a count of coins`);
  const pool = { coins: p.coins, sats: int(p.sats, `${at}.pool.sats`), ...(p.trophy !== undefined && { trophy: int(p.trophy, `${at}.pool.trophy`) }) };
  const status = str(e.status, `${at}.status`);
  if (!STATUSES.includes(status)) throw new Error(`${at}.status: not open, closing or closed`);
  return { id, kind, artifact, args, pool, status: status as ModuleStatus };
}

export function parseModuleListing(v: unknown, renewWindow: number): ModuleListing {
  return moduleListing(fields(v, LISTING_FIELDS, "module"), "module", renewWindow);
}

function moduleEntry(v: unknown, at: string, renewWindow: number): ModuleEntry {
  const e = fields(v, [...LISTING_FIELDS, "codeHash", "script"], at);
  const { id, kind, artifact, args, pool, status } = moduleListing(e, at, renewWindow);
  const codeHash = str(e.codeHash, `${at}.codeHash`);
  if (!/^sha256:[0-9a-f]{64}$/.test(codeHash)) throw new Error(`${at}.codeHash: not sha256: and 32 bytes of lowercase hex`);
  const script = hexField(e.script, `${at}.script`, 34);
  if (!script.startsWith("5120")) throw new Error(`${at}.script: not a taproot output script`);
  return { id, kind, artifact, codeHash, args, script, pool, status };
}

function moduleList(v: unknown, manifest: Manifest): ModuleEntry[] {
  if (!Array.isArray(v)) throw new Error("manifest.modules: not an array");
  const list = v.map((e: unknown, i: number) => moduleEntry(e, `manifest.modules[${i}]`, manifest.renewWindow));
  list.forEach((e, i) => {
    const at = `manifest.modules[${i}]`, shared = list.findIndex((o) => o.script === e.script);
    if (list.findIndex((o) => o.id === e.id) < i) throw new Error(`${at}.id: ${e.id} is listed twice`);
    if (shared < i) throw new Error(`${at}.script: also the script of ${list[shared]!.id}`);
    const section = e.id === `${e.kind}.1` && (e.kind === "wilds" || e.kind === "duel" || e.kind === "deathMatch") ? manifest[e.kind] : undefined;
    if (section && JSON.stringify(canonical(section)) !== JSON.stringify(e.args)) throw new Error(`${at}.args: not the manifest.${e.kind} section ${e.id} is made from`);
  });
  return list;
}

function wildsSection(v: unknown, renewWindow: number): WildsSection {
  const w = fields(v, ["trophy", "stockWindow"], "manifest.wilds");
  return { trophy: hexField(w.trophy, "manifest.wilds.trophy", 34), stockWindow: validateStockWindow(w.stockWindow, renewWindow) };
}

/** The Forge's constructor holds one price per kind, four kinds. */
export const GEAR_KINDS = 4;

function gearSection(v: unknown): GearSection {
  const g = fields(v, ["txid", "ctrl", "kinds", "script"], "manifest.gear");
  if (!Array.isArray(g.kinds) || g.kinds.length !== GEAR_KINDS) throw new Error(`manifest.gear.kinds: not a list of ${GEAR_KINDS} kinds`);
  return {
    txid: hexField(g.txid, "manifest.gear.txid", 32),
    ctrl: hexField(g.ctrl, "manifest.gear.ctrl", 34),
    kinds: g.kinds.map((v: unknown, i: number) => {
      const at = `manifest.gear.kinds[${i}]`;
      const k = fields(v, ["name", "price"], at);
      const name = str(k.name, `${at}.name`);
      if (name.trim() === "") throw new Error(`${at}.name: empty`);
      const price = int(k.price, `${at}.price`);
      if (price < 1n) throw new Error(`${at}.price: below 1 TROPHY`);
      return { name, price };
    }),
    script: hexField(g.script, "manifest.gear.script"),
  };
}

export function parseManifest(json: unknown): Manifest {
  const m = fields(json, ["network", "operator", "signer", "genesis", "publisher", "renewWindow", "lanes", "wilds", "duel", "deathMatch"], "manifest", ["gear", "modules", "sources"]);
  if (!Array.isArray(m.lanes)) throw new Error("manifest.lanes: not an array");
  if (m.sources !== undefined && !Array.isArray(m.sources)) throw new Error("manifest.sources: not an array");
  const renewWindow = validateRenewWindow(m.renewWindow);
  const duel = fields(m.duel, ["poolWindow", "roundCap"], "manifest.duel");
  const deathMatch = fields(m.deathMatch, ["poolWindow"], "manifest.deathMatch");
  const manifest: Manifest = {
    network: str(m.network, "manifest.network"),
    operator: str(m.operator, "manifest.operator"),
    signer: hexField(m.signer, "manifest.signer", 33),
    genesis: hexField(m.genesis, "manifest.genesis", 32),
    publisher: hexField(m.publisher, "manifest.publisher", 32),
    renewWindow,
    lanes: m.lanes.map((v: unknown, i: number) => {
      const at = `manifest.lanes[${i}]`;
      const l = fields(v, ["id", "seqSupply", "treasury", "price", "script", "breedPrice"], at, ["artifact", "source"]);
      const { artifact } = l;
      if (artifact !== undefined && artifact !== MINT_LANE_V2) throw new Error(`${at}.artifact: expected ${MINT_LANE_V2}`);
      return {
        id: int(l.id, `${at}.id`),
        seqSupply: int(l.seqSupply, `${at}.seqSupply`),
        treasury: hexField(l.treasury, `${at}.treasury`, 32),
        price: int(l.price, `${at}.price`),
        script: hexField(l.script, `${at}.script`),
        breedPrice: validateBreedPrice(int(l.breedPrice, `${at}.breedPrice`), `${at}.breedPrice`),
        ...(artifact !== undefined && { artifact }),
        ...(l.source !== undefined && { source: parseSource(l.source, `${at}.source`) }),
      };
    }),
    wilds: wildsSection(m.wilds, renewWindow),
    duel: { poolWindow: validatePoolWindow(duel.poolWindow, renewWindow), roundCap: validateRoundCap(duel.roundCap, "manifest.duel.roundCap") },
    deathMatch: { poolWindow: validatePoolWindow(deathMatch.poolWindow, renewWindow, "manifest.deathMatch.poolWindow") },
    ...(m.gear !== undefined && { gear: gearSection(m.gear) }),
  };
  return {
    ...manifest,
    ...(m.modules !== undefined && { modules: moduleList(m.modules, manifest) }),
    ...(Array.isArray(m.sources) && { sources: m.sources.map(parseManifest) }),
  };
}

function parseSource(v: unknown, at: string): LaneSource {
  const s = fields(v, ["hero", "retireHash", "floor", "ceil"], at);
  return {
    hero: hexField(s.hero, `${at}.hero`, 34),
    retireHash: hexField(s.retireHash, `${at}.retireHash`, 32),
    floor: int(s.floor, `${at}.floor`),
    ceil: int(s.ceil, `${at}.ceil`),
  };
}

export function serializeManifest(m: Manifest): string {
  return JSON.stringify(m, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n";
}
