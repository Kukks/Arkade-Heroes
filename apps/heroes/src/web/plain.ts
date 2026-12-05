// Only the status is read out of these; the rest of each message may be the operator's text.
const STATUS = [/^GET \S+ -> (\d{3}):/, /^[^:]+: the indexer answered HTTP (\d{3})$/, /^\w+ unavailable: (\d{3}) /];

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null | undefined)?.status;
  if (typeof s === "number") return s;
  const text = e instanceof Error ? e.message : "";
  for (const re of STATUS) {
    const m = re.exec(text);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** The page's own sentence, plus the HTTP status where the error carries one; the error itself goes to the console. */
export function plain(sentence: string, e: unknown): string {
  console.info(sentence, e);
  const status = statusOf(e);
  return status === undefined ? sentence : `${sentence} (HTTP ${status})`;
}

const LANE = /^lane \d+: recomputed script [0-9a-f]+ is not the manifest's [0-9a-f]+$/;
// The world's audit check names; a renamed check falls back to the console sentence.
const CHECKS = [
  "1 genesis issues HERO_CTRL, SEQ, GEN0 and HERO under HERO_CTRL below BASE",
  "2 every genesis HERO_CTRL output sits at GenesisVault(publisher)",
  "3 every vault is spent to a lane of the manifest",
  "4 every unspent HERO_CTRL coin sits at a lane, one per lane",
  "7 every unspent GEAR_CTRL coin is a Forge coin holding one unit",
].map((c) => `audit failed: ${c}`);

/** What the start-up card says went wrong: a check the page computed itself, or the console sentence. */
export function startupReason(e: unknown): string {
  const text = e instanceof Error && e.constructor === Error ? e.message : "";
  const own = LANE.test(text) ? text : CHECKS.find((c) => text.startsWith(`${c}: `));
  return plain(own ?? "The details are in the browser console", e);
}
