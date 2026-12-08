import type { DatabaseSync } from "node:sqlite";
import { pending, type Finished } from "@arkade/keeper";
import { matchServerCheckpoints } from "@arkade-os/sdk";
import { base64, hex } from "@scure/base";
import { isForgeCoin, MAX_BUYER_COINS, signedOnLeaf } from "../world/forge.ts";
import { coinAt, virtualTx } from "../world/ledger.ts";
import type { World } from "../world/world.ts";

export const MAX_FORGE_BODY = 256 * 1024;
const RETRY_MS = 30_000;
const GRACE_MS = 3_000;
const FINALIZE_MS = 10_000;
const MAX_QUEUED = 16;
const MISSES = 2;
const TXID = /^[0-9a-f]{64}$/;

interface Handoff {
  readonly arkTxid: string;
  readonly checkpoints: readonly string[];
}

export function forgeHandoff(value: Record<string, unknown>): Handoff | undefined {
  const { arkTxid, checkpoints } = value;
  if (typeof arkTxid !== "string" || !TXID.test(arkTxid) || !Array.isArray(checkpoints)
    || checkpoints.length < 2 || checkpoints.length > MAX_BUYER_COINS + 1
    || checkpoints.some((cp) => typeof cp !== "string" || !cp.length)) return undefined;
  return { arkTxid, checkpoints };
}

type Enqueued = "queued" | "unlisted" | "invalid" | "unavailable";

export function openForgeFinishes(db: DatabaseSync, world: World, now = Date.now) {
  const { genesis, operator: url, gear } = world.manifest;
  db.exec(`CREATE TABLE IF NOT EXISTS forge_finishes (
    world TEXT NOT NULL, txid TEXT NOT NULL, checkpoints TEXT NOT NULL, control_txid TEXT NOT NULL,
    control_vout INTEGER NOT NULL, next INTEGER NOT NULL,
    PRIMARY KEY (world, txid)
  )`);
  const seen = db.prepare("SELECT 1 FROM forge_finishes WHERE world = ? AND txid = ?");
  const add = db.prepare(`INSERT INTO forge_finishes (world, txid, checkpoints, control_txid, control_vout, next)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT count(*) FROM forge_finishes WHERE world = ?1) < ${MAX_QUEUED}
    ON CONFLICT DO NOTHING`);
  const ready = db.prepare("SELECT txid, checkpoints, control_txid, control_vout FROM forge_finishes WHERE world = ? AND next <= ? ORDER BY next LIMIT 2");
  const done = db.prepare("DELETE FROM forge_finishes WHERE world = ? AND txid = ?");
  const retry = db.prepare("UPDATE forge_finishes SET next = ? WHERE world = ? AND txid = ? AND next <= ?");
  // Reads in a row that did not list a purchase as pending; as with offers, a failed read keeps the count and a restart clears it.
  const misses = new Map<string, number>();
  const drop = (arkTxid: string) => {
    done.run(genesis, arkTxid);
    misses.delete(arkTxid);
  };

  async function enqueue({ arkTxid, checkpoints }: Handoff): Promise<Enqueued> {
    if (!gear) return "invalid";
    if (seen.get(genesis, arkTxid)) return "queued";

    // Follow the operator's pending Forge control to its actual transaction.
    // A caller can supply signatures, but never changes the server's transaction or checkpoint metadata.
    const controls = await pending(url, { assetId: gear.ctrl }, { includeScript: true });
    const control = controls.find((c) => c.script === gear.script && c.arkTxid === arkTxid);
    if (!control) return "unlisted";
    const ark = await virtualTx(url, arkTxid);
    if (ark.inputsLength !== checkpoints.length || hex.encode(ark.getOutput(0).script ?? new Uint8Array()) !== gear.script) return "invalid";
    const inputs = Array.from({ length: ark.inputsLength }, (_, i) => hex.encode(ark.getInput(i).txid ?? new Uint8Array()));
    const originals = await Promise.all(inputs.map((id) => virtualTx(url, id)));
    const input = originals[0]!.getInput(0);
    if (hex.encode(input.txid ?? new Uint8Array()) !== control.txid || input.index !== control.vout
      || originals.some((cp) => cp.inputsLength !== 1)) return "invalid";

    let signed: string[];
    try {
      signed = matchServerCheckpoints([...checkpoints], originals, "signed handoff")
        .map(({ server, local }) => base64.encode(signedOnLeaf(server, local, 0, "checkpoint").toPSBT()));
    } catch {
      return "invalid";
    }

    const stored = add.run(genesis, arkTxid, JSON.stringify(signed), control.txid, control.vout, now() + GRACE_MS);
    return stored.changes || seen.get(genesis, arkTxid) ? "queued" : "unavailable";
  }

  async function finish(): Promise<Finished[]> {
    if (!gear) return [];
    const at = now();
    const results: Finished[] = [];
    for (const row of ready.all(genesis, at)) {
      const arkTxid = String(row.txid);
      if (!retry.run(at + RETRY_MS, genesis, arkTxid, at).changes) continue;
      const deadline = AbortSignal.timeout(FINALIZE_MS);
      try {
        await Promise.race([
          world.operator.finalizeTx(arkTxid, JSON.parse(String(row.checkpoints)) as string[]),
          new Promise<never>((_, reject) => deadline.addEventListener("abort", () => reject(deadline.reason), { once: true })),
        ]);
        drop(arkTxid);
        results.push({ arkTxid, ok: true });
      } catch {
        const [output, control, listed] = await Promise.all([
          coinAt(url, arkTxid, 0).catch(() => undefined),
          coinAt(url, String(row.control_txid), Number(row.control_vout)).catch(() => undefined),
          pending(url, { assetId: gear.ctrl }).then((p) => p.some((c) => c.arkTxid === arkTxid), () => undefined),
        ]);
        if (output && isForgeCoin(gear, output)) {
          drop(arkTxid);
          results.push({ arkTxid, ok: true });
          continue;
        }
        const missed = listed === undefined ? misses.get(arkTxid) ?? 0 : listed ? 0 : (misses.get(arkTxid) ?? 0) + 1;
        misses.set(arkTxid, missed);
        if (missed >= MISSES || (control?.isSpent && control.arkTxId && control.arkTxId !== arkTxid)) drop(arkTxid);
        results.push({ arkTxid, ok: false, reason: "the operator did not finalize the signed Forge purchase" });
      }
    }
    return results;
  }

  return { enqueue, finish };
}

export type ForgeFinishes = ReturnType<typeof openForgeFinishes>;
