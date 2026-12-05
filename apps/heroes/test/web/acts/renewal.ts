// Renewal while away: a page built with VITE_EXECUTOR says so beside its address, receives a note at the executor's twin, and its hero code still names its own program.
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { decodeDestination } from "../../../src/world/card.ts";
import { coinsAt } from "../../../src/world/ledger.ts";
import { addressOf } from "../../../src/web/wallet.ts";
import { LONG, waitFor, type Act } from "../kit.ts";
import { stack } from "../lib.ts";

const executor = process.env.HEROES_E2E_EXECUTOR;
if (!executor) throw new Error("HEROES_E2E_EXECUTOR: the renewal act needs an executor on the stack's operator");
// Read by Vite when the kit starts it, after this module loads.
process.env.VITE_EXECUTOR = executor;

const act: Act = async (kit) => {
  delete process.env.VITE_EXECUTOR;
  const a = await kit.player("A");
  const { page } = a;
  await page.goto(`${kit.base}#/wallet`);
  const line = `Renewal while you are away: on, by ${new URL(executor).host}. It can delay a renewal, not spend, and your exit stays yours.`;
  await page.getByTestId("renewal").filter({ hasText: line }).waitFor(LONG);
  const twin = (await page.getByTestId("address").textContent())!;
  const own = addressOf(kit.world, decodeDestination(kit.world, (await page.getByTestId("hero-code").textContent())!).program);
  assert.notEqual(twin, own, "the page receives at the twin, and its hero code names its own program");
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
