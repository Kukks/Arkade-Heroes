import { Mode } from "@arkade/packet-state";
import { hex } from "@scure/base";
import { keepTemplateId, registerKeep } from "../world/keep.ts";
import type { Hero } from "../world/ledger.ts";
import type { World } from "../world/world.ts";
import { plain } from "./plain.ts";
import type { PinnedExecutor, Player } from "./wallet.ts";

const DAY = 86_400;
const CONSENT_LIFE = 30 * DAY;
const RETRY_AFTER = 30;
const now = () => Math.floor(Date.now() / 1000);

export type HeroRenewal =
  | { readonly state: "off" | "pending" }
  | { readonly state: "unavailable"; readonly reason: string; readonly retry?: boolean }
  | { readonly state: "on"; readonly host: string; readonly expiresAt: number; readonly renewed: boolean };

interface Consent { readonly epoch: number; readonly expiresAt: number; readonly renewed: boolean }
interface Preference { readonly consent?: Consent }
interface Refusal { readonly epoch: number; readonly reason: string; readonly retryAt: number }

function saved(key: string): Preference | null {
  try {
    return JSON.parse(globalThis.localStorage.getItem(key) ?? "null") as Preference | null;
  } catch {
    return null;
  }
}

export class HeroRenewals {
  private readonly pending = new Map<bigint, Promise<void>>();
  private readonly refused = new Map<bigint, Refusal>();

  constructor(private readonly world: World, private readonly player: Player, private readonly executor: PinnedExecutor,
    private readonly changed: () => void) {}

  private key(url: string, hero: Hero) {
    return `heroes.keep.${hex.encode(this.world.worldId)}.${hex.encode(this.player.key)}.${encodeURIComponent(url)}.${hero.serial}`;
  }

  state(hero: Hero): HeroRenewal {
    if ("fault" in this.executor) return { state: "unavailable", reason: this.executor.fault };
    const url = this.executor.url;
    const preference = saved(this.key(url, hero));
    const consent = preference?.consent;
    const epoch = Number(hero.state.epoch);
    if (consent?.epoch === epoch && consent.expiresAt > now()) {
      return { state: "on", host: new URL(url).host, expiresAt: consent.expiresAt, renewed: consent.renewed };
    }
    if (this.pending.has(hero.serial)) return { state: "pending" };
    const problem = this.refused.get(hero.serial);
    if (problem?.epoch === epoch) return { state: "unavailable", reason: problem.reason, retry: true };
    return { state: preference ? "pending" : "off" };
  }

  enable(hero: Hero) {
    return this.update(hero, true);
  }

  reconcile(heroes: readonly Hero[]) {
    if (!("url" in this.executor)) return;
    for (const hero of heroes) {
      if (hero.state.mode !== Mode.IDLE) continue;
      const preference = saved(this.key(this.executor.url, hero));
      if (!preference) continue;
      const epoch = Number(hero.state.epoch);
      const consent = preference.consent;
      if (consent?.epoch === epoch && consent.expiresAt > now() + DAY) continue;
      const problem = this.refused.get(hero.serial);
      if (problem?.epoch === epoch && problem.retryAt > now()) continue;
      void this.update(hero, false);
    }
  }

  private update(hero: Hero, enable: boolean): Promise<void> {
    if (!("url" in this.executor) || hero.state.mode !== Mode.IDLE
      || hex.encode(hero.sheet.ownerKey as Uint8Array) !== hex.encode(this.player.key)) return Promise.resolve();
    const inFlight = this.pending.get(hero.serial);
    if (inFlight) return inFlight;
    const url = this.executor.url;
    const key = this.key(url, hero);
    const epoch = Number(hero.state.epoch);
    const record = async () => {
      const held = saved(key);
      if (!held && !enable) return;
      const previous = held?.consent;
      if (previous && (previous.epoch > epoch || (previous.epoch === epoch && previous.expiresAt > now() + DAY))) return;
      if (!held) globalThis.localStorage.setItem(key, "{}");
      const expiresAt = now() + CONSENT_LIFE;
      const registration = await registerKeep(this.world, hero, this.player.sign, url, keepTemplateId, BigInt(expiresAt));
      if (registration.status !== "active" || registration.templateId !== keepTemplateId) throw new Error("The executor did not activate this consent");
      const consent = { epoch, expiresAt: Math.min(registration.expiresAt ?? expiresAt, expiresAt), renewed: !!previous };
      globalThis.localStorage.setItem(key, JSON.stringify({ consent }));
      this.refused.delete(hero.serial);
    };
    const attempt = Promise.resolve().then(async () => {
      const locks = globalThis.navigator?.locks;
      if (locks) await locks.request(key, record);
      else await record();
    })
      .catch((e: unknown) => {
        this.refused.set(hero.serial, { epoch, reason: plain("The executor did not take this consent", e), retryAt: now() + RETRY_AFTER });
      }).finally(() => {
        this.pending.delete(hero.serial);
        this.changed();
      });
    this.pending.set(hero.serial, attempt);
    this.changed();
    return attempt;
  }
}
