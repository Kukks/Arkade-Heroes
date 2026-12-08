import type { DatabaseSync } from "node:sqlite";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { dueForRenewal, renewLane, type Renewal } from "../world/actions.ts";
import { renewPool } from "../world/duel.ts";
import { renewForge } from "../world/forge.ts";
import { LANE_FLOOR } from "../world/kernel.ts";
import { coinAt, held, virtualTx, type Coin } from "../world/ledger.ts";
import { MINT_LANE_V2 } from "../world/manifest.ts";
import type { Signer } from "../world/tx.ts";
import { renewStock, stockTrophy } from "../world/wilds.ts";
import { derivedModules, type Derived, type ModuleKind, type World } from "../world/world.ts";

/** When the server renews a healthy lane or Forge coin: the language's default window, which the original MintLane.renew and Forge.renew enforce and `mint_lane_v2` does not. */
export const LANE_WINDOW = 86_400;
/** How long the server skips a coin of a batch it made, in seconds. */
export const RENEWED_SKIP = 3_600;
/** When the skip lapses a skipped coin still has an hour to renew in before a lane would reach its summon floor. */
export const SKIP_MARGIN = LANE_FLOOR + 3_600;
/** A round's stock and pool coins that are not the world's own: anyone can pay a coin to those addresses. */
export const OTHERS_PER_ROUND = 4;
/** Reads after which a round starts no further coin; one coin takes at most three, and once they all answer it is not read again. */
export const READS_PER_ROUND = 60;

type ModuleRenewal = "stock" | "pool" | "deathMatch";
type Target =
  | { readonly kind: "lane" }
  | { readonly kind: "forge" }
  | { readonly kind: ModuleRenewal; readonly entry: Derived };
export type Kind = Target["kind"];
export type Due = Target & { readonly coin: Coin };

/** The renewal kind of each module's coins, and the argument holding their window. */
const RENEWS: Readonly<Record<ModuleKind, readonly [ModuleRenewal, string]>> = { wilds: ["stock", "stockWindow"], duel: ["pool", "poolWindow"], deathMatch: ["deathMatch", "poolWindow"] };

/** Due at `now`, in renewal order: lanes and Forge coins with their control unit, stock with TROPHY, the world's `own` coins, then OTHERS_PER_ROUND others, each soonest to expire first; a long-lived coin of a batch in `renewed` waits. */
export function dueRenewals(world: World, coins: readonly Coin[], now: number, renewed: ReadonlySet<string> = new Set(), own: (c: Coin) => boolean = () => false): Due[] {
  const { lanes, gear } = world.manifest;
  const windows = new Map<string, { target: Target; window: number; recoverSweptImmediately?: boolean }>();
  for (const l of lanes) windows.set(l.script, {
    target: { kind: "lane" }, window: LANE_WINDOW, recoverSweptImmediately: l.artifact === MINT_LANE_V2,
  });
  if (gear) windows.set(gear.script, { target: { kind: "forge" }, window: LANE_WINDOW });
  for (const entry of derivedModules(world)) {
    if (entry.status === "closed") continue;
    const [kind, field] = RENEWS[entry.kind];
    windows.set(entry.script, { target: { kind, entry }, window: entry.args[field] as number });
  }
  const rank = (d: Due) => {
    if (d.kind === "lane" || d.kind === "forge") return d.coin.isSwept ? 0 : 1;
    if (d.kind === "stock" && held(d.coin, stockTrophy(d.entry)) > 0n) return 2;
    return own(d.coin) ? 3 : 4;
  };
  const due = coins.flatMap((coin): Due[] => {
    const w = windows.get(coin.script);
    if (!w || coin.isSpent || coin.isUnrolled) return [];
    const { target, window } = w;
    if (target.kind === "lane" && held(coin, world.assets.heroCtrl) !== 1n) return [];
    if (target.kind === "forge" && held(coin, gear!.ctrl) !== 1n) return [];
    if (coin.isSwept) {
      if (target.kind === "stock" && held(coin, stockTrophy(target.entry)) === 0n) return [];
      if ((target.kind === "pool" || target.kind === "deathMatch") && coin.assets.length !== 0) return [];
      return w.recoverSweptImmediately || coin.expiresAt === undefined || coin.expiresAt - now <= window ? [{ ...target, coin }] : [];
    }
    if (!dueForRenewal({ manifest: { renewWindow: window } }, coin, now)) return [];
    const lasts = coin.expiresAt !== undefined && coin.expiresAt - now > RENEWED_SKIP + SKIP_MARGIN;
    return lasts && coin.commitmentTxids.some((id) => renewed.has(id)) ? [] : [{ ...w.target, coin }];
  }).toSorted((a, b) => rank(a) - rank(b) || (a.coin.expiresAt ?? 0) - (b.coin.expiresAt ?? 0));
  const others = due.findIndex((d) => rank(d) === 4);
  return others < 0 ? due : due.slice(0, others + OTHERS_PER_ROUND);
}

const at = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;

/** The world's own stock and pool coins: output 0 of a step, a transaction whose input 0 spent, through its checkpoint, a coin at its script, which only the module's covenant can make; or the coin of the batch that renewed an own coin, kept in `db`. */
export function openOwn(db: DatabaseSync, world: World) {
  db.exec("CREATE TABLE IF NOT EXISTS own_renewals (commitment TEXT PRIMARY KEY, script TEXT NOT NULL, value INTEGER NOT NULL, at INTEGER NOT NULL, coin TEXT)");
  const add = db.prepare("INSERT OR IGNORE INTO own_renewals (commitment, script, value, at) VALUES (?, ?, ?, ?)");
  const rows = db.prepare("SELECT commitment, script, value, at, coin FROM own_renewals");
  const bind = db.prepare("UPDATE own_renewals SET coin = ? WHERE commitment = ?");
  const drop = db.prepare("DELETE FROM own_renewals WHERE commitment = ?");
  const url = world.manifest.operator;
  const modules = new Map(derivedModules(world).map((m) => [m.script, m]));
  const steps = new Map<string, boolean>();
  let renewedInto = new Set<string>();
  const has = (c: Coin) => renewedInto.has(at(c)) || (c.vout === 0 && modules.has(c.script) && steps.get(c.txid) === true);

  return {
    has,
    renewed(c: Coin, commitment: string, now: number) {
      if (has(c)) add.run(commitment, c.script, c.value, now);
    },
    async learn(coins: readonly Coin[], now: number): Promise<{ reads: number; unread: number }> {
      const listed = new Set(coins.map(at));
      const into = new Set<string>();
      for (const r of rows.all()) {
        const commitment = String(r.commitment), coin = r.coin === null ? undefined : String(r.coin);
        if (coin !== undefined) {
          if (listed.has(coin)) into.add(coin);
          else drop.run(commitment);
          continue;
        }
        const made = coins.filter((c) => c.script === r.script && c.value === Number(r.value) && c.commitmentTxids.length === 1 && c.commitmentTxids[0] === commitment);
        // Two of that shape and neither is own, so a stranger's coin in our batch is never taken for ours.
        if (made.length > 1 || (!made.length && now - Number(r.at) >= RENEWED_SKIP)) drop.run(commitment);
        else if (made.length === 1) {
          bind.run(at(made[0]!), commitment);
          into.add(at(made[0]!));
        }
      }
      renewedInto = into;
      const txids = new Set(coins.map((c) => c.txid));
      for (const id of steps.keys()) if (!txids.has(id)) steps.delete(id);
      const unknown = coins.filter((c) => {
        const entry = modules.get(c.script);
        return c.vout === 0 && entry && (entry.kind !== "wilds" || held(c, stockTrophy(entry)) === 0n) && !steps.has(c.txid) && !has(c);
      }).toSorted((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0));
      let reads = 0;
      for (const c of unknown) {
        if (reads >= READS_PER_ROUND) break;
        try {
          reads++;
          const tx = await virtualTx(url, c.txid);
          // Every step spends a hero beside the module's coin; a batch output's transaction has one input.
          if (tx.inputsLength < 2) {
            steps.set(c.txid, false);
            continue;
          }
          reads++;
          const spent = (await virtualTx(url, hex.encode(tx.getInput(0).txid!))).getInput(0);
          reads++;
          steps.set(c.txid, (await coinAt(url, hex.encode(spent.txid!), spent.index!))?.script === c.script);
        } catch {
          // Unknown until a later round reads it.
        }
      }
      return { reads, unread: unknown.filter((c) => !steps.has(c.txid)).length };
    },
  };
}

export type Own = ReturnType<typeof openOwn>;

export function renewal(world: World, d: Due, sign: Signer): Renewal {
  if (d.kind === "lane") return renewLane(world, d.coin, sign);
  if (d.kind === "forge") {
    if (!world.forge) throw new Error("this world has no Forge");
    return renewForge(world.forge, d.coin, sign);
  }
  if (d.entry.status === "closed") throw new Error(`${d.entry.id}: closed for renewal`);
  return (d.kind === "stock" ? renewStock : renewPool)(d.entry.contract, d.coin, sign);
}

/** Signs with the publisher's secret key, given as hex; no error repeats the text it was given. */
export function publisherSigner(text: string, publisher: string): Signer {
  const s = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error("publisher key: not 32 bytes of hex");
  const key = hex.decode(s.toLowerCase());
  let pub: string;
  try {
    pub = hex.encode(schnorr.getPublicKey(key));
  } catch {
    throw new Error("publisher key: not a secret key");
  }
  if (pub !== publisher) throw new Error(`publisher key: not the key of the manifest's publisher ${publisher}`);
  return async (m) => schnorr.sign(m, key);
}
