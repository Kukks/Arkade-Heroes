import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { Page, Request } from "playwright-core";
import { BEACON_RELAYS } from "../../src/beacon.ts";
import { parseManifest, type Manifest } from "../../src/world/manifest.ts";
import { readStack } from "../../tools/regtest.ts";

export const appDir = fileURLToPath(new URL("../../", import.meta.url));

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export const stackFile = env("HEROES_E2E_STACK");
export const stack = readStack(stackFile);
export const runId = new Date().toISOString().replace(/[:.]/g, "-");
export const evidence = join(env("HEROES_E2E_EVIDENCE"), runId);
mkdirSync(evidence, { recursive: true });
const logFile = join(evidence, "log.txt");
export const log = (s: string) => {
  console.log(s);
  appendFileSync(logFile, s + "\n");
};

export async function genesis(name = "world"): Promise<{ dir: string; manifest: Manifest }> {
  const dir = join(evidence, name);
  await new Promise<void>((resolve, reject) =>
    spawn(process.execPath, ["--import", "tsx", "tools/genesis.ts", "--stack", stackFile, "--out", dir], { cwd: appDir, stdio: "inherit" })
      .on("error", reject)
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`genesis exited with ${code}`)))));
  return { dir, manifest: parseManifest(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))) };
}

export const mintNote = (sats: number) =>
  execFileSync("docker", ["exec", `${stack.containerPrefix}arkd`, "arkd", "note", "--amount", String(sats)], { encoding: "utf8" }).trim();

export async function startVite(proxy?: string, pin?: string): Promise<{ server: ViteDevServer; base: string }> {
  process.env.VITE_EXPLORER = stack.esploraUrl;
  if (proxy) process.env.HEROES_SERVER = proxy;
  else delete process.env.HEROES_SERVER;
  const previous = process.env.VITE_WORLD;
  if (pin) process.env.VITE_WORLD = pin;
  const server = await createServer({ root: appDir, logLevel: "error", server: { strictPort: false } }).finally(() => {
    if (previous === undefined) delete process.env.VITE_WORLD;
    else process.env.VITE_WORLD = previous;
  });
  await server.listen();
  const base = server.resolvedUrls?.local[0];
  if (!base) throw new Error("vite did not report a local url");
  return { server, base };
}

export async function startCoordinator(dir: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const file = join(evidence, "coordination-server.log");
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: appDir,
    env: { ...process.env, HEROES_MANIFEST: join(dir, "manifest.json"), HEROES_DB: join(dir, "offers.db"), PORT: "0", HEROES_TICK_MS: "5000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.stderr.on("data", (d: Uint8Array) => appendFileSync(file, d));
  const url = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      appendFileSync(file, line + "\n");
      try {
        const entry = JSON.parse(line) as { step?: string; url?: string };
        if (entry.step === "listening" && entry.url) resolve(entry.url);
      } catch {}
    });
    void exited.then(() => reject(new Error(`server exited before listening; see ${file}`)));
  });
  return { url, stop: async () => { child.kill(); await exited; } };
}

/** Lines a dependency prints on its own, by exact prefix. The websocket line is the SDK falling back to polling when the explorer drops a socket idle for 60 s. */
export const DEPENDENCY_LINES: readonly string[] = ["[contracts] Unknown onchain coins: ", "Esplora websocket unavailable ("];
/** Requests the page ends itself (the SDK's streams after a batch and on unload, the keeper's pending scans at its own timeout); their abort is not a failure. */
export const OWN_ABORTS: readonly RegExp[] = [/\/v1\/batch\/events\?/, /\/v1\/indexer\/script\/subscription\//, /\/v1\/indexer\/vtxos\?.*pendingOnly=true/];

const sameDocument = (from: string, to: string) => {
  const url = new URL(to, from).href;
  return url.includes("#") && url.split("#")[0] === from.split("#")[0];
};

export interface Watch { readonly problems: string[]; readonly origins: Map<string, number> }

/** The Lightning stack's solver and lnurl server, by URL and by the lnurl domain a page asks for, when a run has one. */
function lightningOrigins(): string[] {
  const file = process.env.HEROES_E2E_LN_STACK;
  if (!file) return [];
  const ln = JSON.parse(readFileSync(file, "utf8")) as { solver: { url: string }; lnurl: { baseUrl: string; domain: string } };
  return [ln.solver.url, ln.lnurl.baseUrl, `https://${ln.lnurl.domain}`, `http://${ln.lnurl.domain}`];
}

/** Collects every console line, page error, failed request and origin of a page; anything unexpected is a problem. */
export function watch(page: Page, name: string, base: string): Watch {
  const executor = process.env.HEROES_E2E_EXECUTOR ? [process.env.HEROES_E2E_EXECUTOR] : [];
  const allowed = new Set([base, stack.arkdUrl, stack.esploraUrl, ...BEACON_RELAYS, ...lightningOrigins(), ...executor].map((u) => new URL(u).origin));
  const w: Watch = { problems: [], origins: new Map() };
  const problem = (s: string) => {
    w.problems.push(s);
    log(`[${name}] PROBLEM ${s}`);
  };
  page.on("console", (m) => {
    const line = `[${name}] console.${m.type()} ${m.text()}`;
    log(line);
    if ((m.type() === "error" || m.type() === "warning") && !DEPENDENCY_LINES.some((p) => m.text().startsWith(p))) problem(line);
  });
  page.on("pageerror", (e) => problem(`pageerror ${e.message}`));
  // An abort is the test's own only when its reload or cross-document goto ended the document that made the request.
  let leaving = false, documents = 0;
  const madeIn = new WeakMap<Request, number>();
  const goto = page.goto.bind(page), reload = page.reload.bind(page);
  const leave = <T>(navigate: () => Promise<T>) => {
    leaving = true;
    return navigate().finally(() => { leaving = false; });
  };
  page.goto = (url, options) => (sameDocument(page.url(), url) ? goto(url, options) : leave(() => goto(url, options)));
  page.reload = (options) => leave(() => reload(options));
  page.on("framenavigated", (f) => {
    if (!leaving || f !== page.mainFrame()) return;
    leaving = false;
    documents++;
  });
  const endedByTest = (r: Request) => leaving || (madeIn.get(r) ?? documents) < documents;
  page.on("request", (r) => {
    madeIn.set(r, documents);
    const u = new URL(r.url());
    if (u.protocol === "data:" || u.protocol === "blob:") return;
    w.origins.set(u.origin, (w.origins.get(u.origin) ?? 0) + 1);
    if (!allowed.has(u.origin)) problem(`request to ${u.origin}: ${r.url()}`);
  });
  page.on("requestfailed", (r) => {
    const line = `requestfailed ${r.method()} ${r.url()} ${r.failure()?.errorText}`;
    const aborted = r.failure()?.errorText === "net::ERR_ABORTED";
    if (aborted && OWN_ABORTS.some((x) => x.test(r.url()))) log(`[${name}] ${line} (own abort)`);
    else if (aborted && endedByTest(r)) log(`[${name}] ${line} (ended by the test's navigation)`);
    else problem(line);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) problem(`http ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return w;
}
