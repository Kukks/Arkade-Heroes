import { encodeDestination, type Destination } from "../world/card.ts";

const REQUEST_TIMEOUT_MS = 3_000;
// Longer than the server's slowest answer, its coin read's deadline then its database's lock wait; shorter gives up on answers that are coming.
const REGISTRATION_TIMEOUT_MS = 20_000;
const MAX_REGISTRATION_TRIES = 4;

export async function detectServer(request = fetch): Promise<boolean> {
  try {
    const res = await request("/api/health", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const body: unknown = await res.json();
    return res.ok && typeof body === "object" && body !== null && "ok" in body && body.ok === true;
  } catch {
    return false;
  }
}

let server: Promise<boolean> | undefined;
export const worldServer = () => server ??= detectServer();

/** Where the world server last found each control unit: only where to look, since the live check reads each one itself. */
export async function controlHints(): Promise<string[]> {
  if (!(await worldServer())) return [];
  try {
    const res = await fetch("/api/control", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const body: unknown = await res.json();
    const coins = res.ok && typeof body === "object" && body !== null && "coins" in body && Array.isArray(body.coins) ? body.coins : [];
    return coins.filter((c): c is string => typeof c === "string");
  } catch {
    return [];
  }
}

export class OfferRegistration {
  // ponytail: keeps one entry per observed offer until the page closes.
  private readonly offers = new Map<string, number | "pending" | "acknowledged" | "too near" | { readonly closed: bigint }>();

  constructor(private readonly server: Promise<boolean>, private readonly dest: Destination) {}

  acknowledged(offer: string): boolean {
    return this.offers.get(offer) === "acknowledged";
  }

  /** The server answered 409: the paid coin is too near expiry to summon with, which no retry changes. */
  tooNear(offer: string): boolean {
    return this.offers.get(offer) === "too near";
  }

  /** The lane the server answered 410 for, closed, which no retry changes; undefined otherwise. */
  closedLane(offer: string): bigint | undefined {
    const s = this.offers.get(offer);
    return typeof s === "object" ? s.closed : undefined;
  }

  async register(offer: string, lane: bigint): Promise<boolean> {
    if (!(await this.server)) return false;
    const tries = this.offers.get(offer) ?? 0;
    if (typeof tries !== "number" || tries >= MAX_REGISTRATION_TRIES) return false;
    this.offers.set(offer, "pending");
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ destination: encodeDestination(this.dest), lane: lane.toString() }),
        signal: AbortSignal.timeout(REGISTRATION_TIMEOUT_MS),
      });
      // An unread body keeps the request open in the browser until the page unloads.
      await res.arrayBuffer();
      if (res.ok) {
        this.offers.set(offer, "acknowledged");
        return true;
      }
      if (res.status === 409) {
        this.offers.set(offer, "too near");
        return false;
      }
      if (res.status === 410) {
        this.offers.set(offer, { closed: lane });
        return false;
      }
    } catch {}
    this.offers.set(offer, tries + 1);
    return false;
  }
}
