import { hex } from "@scure/base";
import { FIRST_DUEL_ROUND_CAP } from "../src/engine/duel.ts";
import { moduleMap, type Module, type ModuleKind, type World } from "../src/world/world.ts";

/** A stub world with the module map `instantiate` gives a manifest without `modules`: each contract it stubs, as its kind's `.1`. */
export function listing(w: object): World {
  const stubbed = w as Partial<Record<ModuleKind, World["duel"]>> & { manifest?: Partial<World["manifest"]> };
  const entries = (["wilds", "duel", "deathMatch"] as const).flatMap((kind): Module[] => {
    const contract = stubbed[kind];
    if (!contract) return [];
    const args = { ...(kind === "duel" && { roundCap: FIRST_DUEL_ROUND_CAP }), ...stubbed.manifest?.[kind] };
    return [{ id: `${kind}.1`, kind, artifact: kind, codeHash: "", args, script: hex.encode(contract.pkScript), status: "open", contract }];
  });
  return { ...w, modules: moduleMap(entries) } as unknown as World;
}
