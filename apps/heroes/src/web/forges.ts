import { coinAt } from "../world/ledger.ts";
import type { World } from "../world/world.ts";
import { worldServer } from "./coordination.ts";

/** A forge whose checkpoints the buyer has signed: finalizing it with them is all that is left. */
export interface Started {
  readonly arkTxid: string;
  readonly checkpoints: readonly string[];
}

const store = () => globalThis.localStorage as Storage | undefined;
const at = (world: Pick<World, "manifest">) => `heroes.forges.${world.manifest.genesis}`;
const isStarted = (v: unknown): v is Started =>
  typeof v === "object" && v !== null && typeof (v as Started).arkTxid === "string"
  && Array.isArray((v as Started).checkpoints) && (v as Started).checkpoints.every((c) => typeof c === "string");

export function startedForges(world: Pick<World, "manifest">): Started[] {
  try {
    const v: unknown = JSON.parse(store()?.getItem(at(world)) ?? "[]");
    return Array.isArray(v) ? v.filter(isStarted) : [];
  } catch {
    return [];
  }
}

const write = (world: Pick<World, "manifest">, list: readonly Started[]) => store()?.setItem(at(world), JSON.stringify(list));

/** Keeps a signed forge, so the page finishes it from a later refresh if finalizing does not go through now. */
export function keepForge(world: Pick<World, "manifest">, s: Started): void {
  write(world, [...startedForges(world).filter((x) => x.arkTxid !== s.arkTxid), { arkTxid: s.arkTxid, checkpoints: [...s.checkpoints] }]);
}

export const forgetForge = (world: Pick<World, "manifest">, arkTxid: string): void =>
  write(world, startedForges(world).filter((x) => x.arkTxid !== arkTxid));

async function handoff(forge: Started): Promise<void> {
  try {
    const body = JSON.stringify(forge);
    await fetch("/api/forge-finishes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: body.length <= 64 * 1024,
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // The local copy stays available to retry if the coordinator is down.
  }
}

async function run(world: World, server: Promise<boolean>): Promise<void> {
  const coordinated = await server;
  for (const f of startedForges(world)) {
    if (coordinated) await handoff(f);
    try {
      await world.operator.finalizeTx(f.arkTxid, [...f.checkpoints]);
    } catch {
      if (!(await coinAt(world.manifest.operator, f.arkTxid, 0).catch(() => undefined))) continue;
    }
    forgetForge(world, f.arkTxid);
  }
}

// One run at a time, so the screen that signed a forge and the refresh that retries it never finalize at once.
let queue: Promise<void> = Promise.resolve();

/** Finalizes each kept forge, dropping it once that goes through or the ledger already lists its outputs. */
export function finishForges(world: World, server = worldServer()): Promise<void> {
  queue = queue.then(() => run(world, server), () => run(world, server));
  return queue;
}
