import assert from "node:assert/strict";
import { RestExecutorProvider } from "@arkade-os/sdk";
import type { Page } from "playwright-core";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { keepTemplateId } from "../../../src/world/keep.ts";
import { keepTemplateId as registeredTemplateId } from "../../../tools/register-keep.ts";
import { LONG, label, type Act } from "../kit.ts";
import { log } from "../lib.ts";

export const executor = process.env.HEROES_E2E_EXECUTOR;
assert.ok(executor, "HEROES_E2E_EXECUTOR names the executor on the test operator");
const delegationUrl = `${executor.replace(/\/+$/, "")}/v1/delegation`;
const on = `Renewal while you are away: on, by ${new URL(executor).host}.`;

async function confirmsConsent(page: Page, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const request = response.request();
      return response.url() === delegationUrl && request.method() === "POST" && request.postDataJSON().templateId === keepTemplateId;
    }, LONG),
    action(),
  ]);
  assert.ok(response.ok(), `The keep delegation returned HTTP ${response.status()}`);
  const { delegation } = await response.json() as { delegation: { id: number; status: string } };
  assert.equal(delegation.status, "active");
  return delegation.id;
}

const act: Act = async (kit) => {
  assert.equal(await registeredTemplateId(), keepTemplateId);
  const a = await kit.player("A");
  const { page } = a;
  await kit.fund(a, 20_000);
  const serial = await kit.summon(a);
  await kit.hatched(serial);
  const before = await heroBySerial(kit.world, serial);
  assert.ok(before);

  await page.goto(`${kit.base}#/hero/${serial}?panel=manage`);
  const renewal = page.getByTestId("hero-renewal");
  await renewal.filter({ hasText: "Renewal while you are away: off." }).waitFor(LONG);
  const turnOn = page.getByRole("button", { name: "Turn on renewal while away", exact: true });
  const initialId = await confirmsConsent(page, () => turnOn.click());
  await renewal.filter({ hasText: on }).waitFor(LONG);
  await kit.shot(page, "renewal-on");

  const n = label(serial);
  await page.getByRole("button", { name: `Withdraw all for ${n}`, exact: true }).click();
  const title = `Withdraw all for hero ${n}`;
  const withdraw = page.getByRole("dialog", { name: title }).getByRole("button", { name: title, exact: true });
  const refreshedId = await confirmsConsent(page, () => withdraw.click());
  await renewal.filter({ hasText: on }).filter({ hasText: "Consent renewed." }).waitFor(LONG);
  const after = await heroBySerial(kit.world, serial);
  assert.ok(after);
  assert.equal(after.state.epoch, (before.state.epoch as bigint) + 1n);
  await kit.shot(page, "consent-renewed");

  const provider = new RestExecutorProvider(executor);
  const { delegation, coins } = await provider.getDelegation(kit.world.hero(serial).address);
  const outpoint = `${after.coin.txid}:${after.coin.vout}`;
  const listed = coins.map(({ outpoint, status }) => ({ outpoint, status }));
  log(`hero renewal: accepted ${initialId} then ${refreshedId}; public delegation ${delegation.id}; bumped ${outpoint}; listed ${JSON.stringify(listed)}`);
};
export default act;
