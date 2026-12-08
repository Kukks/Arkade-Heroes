// Wallet renewal runs in the background. The receiving address uses the twin and the hero code keeps the wallet's own program.
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { decodeDestination } from "../../../src/world/card.ts";
import { coinsAt } from "../../../src/world/ledger.ts";
import { addressOf } from "../../../src/web/wallet.ts";
import { LONG, waitFor, type Act } from "../kit.ts";
import { stack } from "../lib.ts";

export const executor = process.env.HEROES_E2E_EXECUTOR;
if (!executor) throw new Error("HEROES_E2E_EXECUTOR: the renewal act needs an executor on the stack's operator");

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  await page.goto(`${kit.base}#/wallet`);
  const arkade = page.getByRole("button", { name: "Arkade", exact: true });
  if (await arkade.isVisible()) await arkade.click();
  const code = (await page.getByTestId("hero-code").textContent(LONG))!;
  const own = addressOf(kit.world, decodeDestination(kit.world, code).program);
  const twin = await waitFor("the wallet's receiving address to switch", async () => {
    const address = await page.getByTestId("address").textContent(LONG);
    return address && address !== "…" && address !== own ? address : undefined;
  });
  assert.equal(await page.getByText(/\bexecutor\b|renewal while you are away/i).count(), 0);
  const watched = (await (await fetch(`${executor}/v1/delegation?address=${twin}`)).json()) as { delegation: { status: string } };
  assert.equal(watched.delegation.status, "active");

  await kit.fund(a, 2_000);
  const script = hex.encode(ArkAddress.decode(twin).pkScript);
  const [coin] = await coinsAt(stack.arkdUrl, [script], true);
  assert.ok(coin && coin.value === 2_000, "the redeemed note sits at the twin");
  await waitFor("the executor to list the note's coin", async () => {
    const d = (await (await fetch(`${executor}/v1/delegation?address=${twin}`)).json()) as { coins?: { outpoint: string; status: string }[] };
    return d.coins?.some((c) => c.outpoint === `${coin.txid}:${coin.vout}` && c.status === "present") ? true : undefined;
  });
  await kit.shot(page, "wallet-renewal-on");
};
export default act;
