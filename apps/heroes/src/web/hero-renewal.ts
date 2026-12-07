import { Mode } from "@arkade/packet-state";
import { hex } from "@scure/base";
import { keepTemplateId, registerKeep } from "../world/keep.ts";
import type { Hero } from "../world/ledger.ts";
import type { World } from "../world/world.ts";
import { plain } from "./plain.ts";
import type { Player } from "./wallet.ts";

const DAY = 86_400;
const CONSENT_LIFE = 30 * DAY;
const RETRY_AFTER = 30;
const now = () => Math.floor(Date.now() / 1000);

interface Consent { readonly epoch: number; readonly expiresAt: number }
interface Refusal { readonly epoch: number; readonly retryAt: number }

function saved(key: string): Consent | undefined {
  try {
    const registration = JSON.parse(globalThis.localStorage.getItem(key) ?? "null") as { consent?: Consent } | null;
    return registration?.consent;
  } catch {
    return undefined;
  }
}

function needsConsent(consent: Consent | undefined, epoch: number) {
  if (!consent) return true;
  if (consent.epoch !== epoch) return consent.epoch < epoch;
  return consent.expiresAt <= now() + DAY;
}

export class HeroRenewals {
  private readonly pending = new Set<bigint>();
  private readonly refused = new Map<bigint, Refusal>();
  private readonly unstored = new Map<string, Consent>();

  constructor(private readonly world: World, private readonly player: Player, private readonly url: string) {}

  private key(hero: Hero) {
    return `heroes.keep.${hex.encode(this.world.worldId)}.${hex.encode(this.player.key)}.${encodeURIComponent(this.url)}.${hero.serial}`;
  }

  private needsConsent(key: string, epoch: number) {
    return needsConsent(this.unstored.get(key), epoch) && needsConsent(saved(key), epoch);
  }

  reconcile(heroes: readonly Hero[]) {
    for (const hero of heroes) {
      if (hero.state.mode !== Mode.IDLE || this.pending.has(hero.serial)
        || hex.encode(hero.sheet.ownerKey as Uint8Array) !== hex.encode(this.player.key)) continue;
      const key = this.key(hero);
      const epoch = Number(hero.state.epoch);
      const problem = this.refused.get(hero.serial);
      if (problem?.epoch === epoch && problem.retryAt > now()) continue;
      if (this.needsConsent(key, epoch)) void this.update(hero, key, epoch);
    }
  }

  private async update(hero: Hero, key: string, epoch: number): Promise<void> {
    this.pending.add(hero.serial);
    const record = async () => {
      if (!this.needsConsent(key, epoch)) return;
      const expiresAt = now() + CONSENT_LIFE;
      const registration = await registerKeep(this.world, hero, this.player.sign, this.url, keepTemplateId, BigInt(expiresAt));
      if (registration.status !== "active" || registration.templateId !== keepTemplateId) throw new Error("The executor did not activate this consent");
      const consent = { epoch, expiresAt: Math.min(registration.expiresAt ?? expiresAt, expiresAt) };
      try {
        globalThis.localStorage.setItem(key, JSON.stringify({ consent }));
        this.unstored.delete(key);
      } catch {
        this.unstored.set(key, consent);
      }
      this.refused.delete(hero.serial);
    };

    try {
      const locks = globalThis.navigator?.locks;
      if (locks) await locks.request(key, record);
      else await record();
    } catch (e) {
      plain("The executor did not take this consent", e);
      this.refused.set(hero.serial, { epoch, retryAt: now() + RETRY_AFTER });
    } finally {
      this.pending.delete(hero.serial);
    }
  }
}
