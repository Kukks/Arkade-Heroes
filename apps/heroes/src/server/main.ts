import { start } from "./server.ts";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`${name} is not set`);
  return v;
}

const int = (name: string, fallback: string) => {
  const n = Number(env(name, fallback));
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name}: not a non-negative integer`);
  return n;
};

const server = await start({
  manifest: env("HEROES_MANIFEST"), db: env("HEROES_DB"), port: int("PORT", "5310"),
  tickMs: int("HEROES_TICK_MS", "2000"), web: process.env.HEROES_WEB,
});
for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void server.stop().then(() => process.exit(0)));
