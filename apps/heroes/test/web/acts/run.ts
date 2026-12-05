// Runs the acts named on the command line, or every act in this directory, each against a world of its own.
import { readdirSync } from "node:fs";
import { Kit, type Act, type PrepareWorld } from "../kit.ts";
import { evidence, log } from "../lib.ts";

const here = new URL(".", import.meta.url);
const asked = process.argv.slice(2);
const names = asked.length ? asked : readdirSync(here).filter((f) => f.endsWith(".ts") && f !== "run.ts").map((f) => f.slice(0, -3)).sort();
const failed: string[] = [];

for (const name of names) {
  let kit: Kit | undefined;
  const previousExecutor = process.env.VITE_EXECUTOR;
  try {
    const act = (await import(new URL(`${name}.ts`, here).href)) as { default: Act; server?: boolean; prepare?: PrepareWorld; executor?: string };
    if (act.executor) process.env.VITE_EXECUTOR = act.executor;
    kit = await Kit.open(name, { server: act.server === true, ...(act.prepare && { prepare: act.prepare }) });
    await act.default(kit);
    if (kit.problems.length) throw new Error(`console errors, failed requests or unexpected origins:\n${kit.problems.join("\n")}`);
    log(`PASS: act ${name}, ${kit.shots.length} screenshots in ${evidence}`);
  } catch (e) {
    failed.push(name);
    log(`FAIL: act ${name}: ${e instanceof Error ? e.stack : String(e)}`);
    await kit?.failureShots();
  } finally {
    if (previousExecutor === undefined) delete process.env.VITE_EXECUTOR;
    else process.env.VITE_EXECUTOR = previousExecutor;
    await kit?.close();
  }
}
log(failed.length ? `FAIL: ${failed.join(", ")}` : `PASS: ${names.length} act(s)`);
process.exit(failed.length ? 1 : 0);
