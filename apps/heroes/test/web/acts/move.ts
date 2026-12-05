import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { createWorld } from "../../../src/world/genesis.ts";
import { serializeManifest } from "../../../src/world/manifest.ts";
import { fundedWallet, keySigner } from "../../../tools/regtest.ts";
import { label, LONG, type Act } from "../kit.ts";
import { evidence, stack } from "../lib.ts";

const act: Act = async (kit) => {
  const player = await kit.player("A");
  const { page } = player;
  await kit.fund(player, 12_000);
  const serial = await kit.summon(player);
  await kit.hatched(serial);

  const source = kit.world.manifest;
  const wallet = await fundedWallet(stack, 100_000);
  const key = schnorr.getPublicKey(wallet.privateKey);
  const destination = await createWorld(kit.world, {
    operator: source.operator, wallet, publisher: { key, sign: keySigner(wallet.privateKey) }, renewWindow: source.renewWindow,
    lanes: [{ id: 2n, source, seqSupply: 10n, gen0: 10n, treasury: key, price: 10_000n }],
  }).finally(() => wallet.dispose());
  const body = serializeManifest(destination);
  writeFileSync(join(evidence, "move-destination.json"), body);
  await page.route("**/world.json", (route) => route.fulfill({ contentType: "application/json", body }));
  await page.goto(`${kit.base}?world=destination#/`);

  const n = label(serial);
  const roster = page.getByTestId("roster");
  const move = page.getByRole("region", { name: "Move a hero here" }).getByRole("button", { name: `Move ${n}`, exact: true });
  await move.waitFor(LONG);
  await page.getByRole("heading", { name: "No heroes yet", exact: true }).waitFor(LONG);
  assert.equal(await roster.count(), 0);
  await kit.shot(page, "ready");
  await move.click();
  const title = `Move hero ${n}`;
  const sheet = page.getByRole("dialog", { name: title });
  await sheet.getByText(/^Retire signature/).waitFor(LONG);
  await sheet.getByText(/^Payout card signature/).waitFor(LONG);
  await sheet.getByText(/^Signs [a-f0-9]{8}…[a-f0-9]{6}, [a-f0-9]{8}…[a-f0-9]{6}$/).waitFor(LONG);
  await kit.shot(page, "signatures", false);
  await sheet.getByRole("button", { name: title, exact: true }).click();
  await roster.getByText(n, { exact: true }).waitFor(LONG);
  await kit.shot(page, "arrived");

  await page.unroute("**/world.json");
  await page.goto(`${kit.base}#/grave/${serial}`);
  const grave = page.getByTestId("grave");
  await grave.getByRole("heading", { name: `Hero ${n}`, exact: true }).waitFor(LONG);
  await grave.getByText("Moved to another world.", { exact: true }).waitFor(LONG);
  await kit.shot(page, "source-grave");
};

export default act;
