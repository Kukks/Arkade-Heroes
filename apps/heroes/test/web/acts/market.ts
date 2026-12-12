import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ArkAddress } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import type { Route } from "playwright-core";
import { sats } from "../../../src/web/state.ts";
import { kindId } from "../../../src/world/forge.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { CARRIER } from "../../../src/world/kernel.ts";
import { coinsAt, held } from "../../../src/world/ledger.ts";
import { keyWallet } from "../../../tools/regtest.ts";
import { LONG, SHORT, balance, label, waitFor, type Act, type Kit, type Player } from "../kit.ts";
import { evidence, log, stack } from "../lib.ts";

export const server = true;

const SALE = 2_300, BID = 3_400, RAISED = 4_500, ASK = 1_600;
const BOOTS = 3;
const go = (p: Player, path: string) => p.page.goto(`${p.base}#${path}`);
const dialog = (p: Player, name: string) => p.page.getByRole("dialog", { name, exact: true });
const listing = (p: Player, serial: bigint) => p.page.getByTestId("market-listing").filter({ hasText: label(serial) });
const bidRow = (p: Player, serial: bigint) => p.page.getByTestId("market-bid").filter({ hasText: label(serial) });
const marketView = (p: Player, name: string | RegExp) => p.page.getByRole("navigation", { name: /trading$/ }).getByRole("link", { name }).click(LONG);

async function post(p: Player, path: string, send: () => Promise<void>) {
  const [response] = await Promise.all([
    p.page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === "POST", LONG),
    send(),
  ]);
  assert.ok(response.ok(), `${path} returned ${response.status()}`);
}

async function confirm(p: Player, name: string) {
  const sheet = dialog(p, name);
  await sheet.getByRole("button", { name, exact: true }).click(LONG);
  await sheet.waitFor({ ...LONG, state: "detached" });
}

async function coordinatorSees(kit: Kit, serial: bigint) {
  await waitFor(`the server's current hero ${serial}`, async () => {
    const hero = await heroBySerial(kit.world, serial);
    const res = await fetch(new URL(`/api/heroes/${serial}`, kit.base));
    const read = res.ok ? (await res.json() as { txid?: string }).txid : undefined;
    return hero && hero.coin.txid === read ? true : undefined;
  });
}

async function listHero(kit: Kit, p: Player, serial: bigint, price: number) {
  await coordinatorSees(kit, serial);
  await marketView(p, "Sell a hero");
  await p.page.getByRole("button", { name: `Hero ${label(serial)}`, exact: true }).click(LONG);
  const form = p.page.locator("form").filter({ has: p.page.getByRole("button", { name: "List hero", exact: true }) });
  await form.getByRole("group", { name: "Price in sats" }).getByRole("button", { name: "Custom" }).click();
  await form.getByLabel("Price in sats").fill(String(price));
  await form.getByRole("button", { name: "1 hour" }).click();
  await form.getByRole("button", { name: "List hero", exact: true }).click();
  const name = `List hero ${label(serial)}`;
  await dialog(p, name).locator(".allows").filter({ hasText: sats(price) }).waitFor(LONG);
  await post(p, "/api/listings", () => confirm(p, name));
}

async function openBid(p: Player, serial: bigint, price: number) {
  const row = listing(p, serial).filter({ hasText: sats(price) });
  await row.getByRole("button", { name: "Bid", exact: true }).click(LONG);
  const name = `Fund bid for hero ${label(serial)}`;
  const sheet = dialog(p, name);
  await sheet.getByText(`Bid maximum: ${sats(price)}.`, { exact: true }).waitFor(LONG);
  await sheet.getByText(/^Bid ends /).waitFor(LONG);
  await sheet.locator(".allows").filter({ hasText: sats(BigInt(price) + CARRIER) }).waitFor(LONG);
  return name;
}

async function balanceIs(p: Player, expected: number) {
  await waitFor(`${p.name}'s wallet to show ${sats(expected)}`, async () => (await balance(p.page)) === expected ? true : undefined);
}

async function walletAddress(p: Player) {
  await go(p, "/wallet");
  const shown = p.page.getByTestId("address").filter({ hasText: /^tark1/ });
  await shown.waitFor(LONG);
  return (await shown.textContent())!;
}

async function transferCatalogItem(kit: Kit, address: string, assetId: string) {
  const key = hex.decode(readFileSync(join(evidence, kit.name, "funding.key"), "utf8").trim());
  const funding = await keyWallet(stack, key);
  await funding.send({ address, amount: Number(CARRIER), assets: [{ assetId, amount: 1n }] });
}

async function itemWallet(kit: Kit, address: string, assetId: string, quantity: bigint, value: number) {
  const script = hex.encode(ArkAddress.decode(address).pkScript);
  await waitFor(`${quantity} units and ${sats(value)} at the wallet`, async () => {
    const coins = await coinsAt(kit.world.manifest.operator, [script], true);
    return coins.reduce((sum, c) => sum + held(c, assetId), 0n) === quantity
      && coins.reduce((sum, c) => sum + c.value, 0) === value ? true : undefined;
  });
}

async function askForSats(p: Player, item: string, price: number) {
  await marketView(p, "Make an offer");
  const form = p.page.locator("form").filter({ has: p.page.getByRole("button", { name: "Make offer", exact: true }) });
  await form.getByRole("group", { name: "You give" }).getByRole("button", { name: item, exact: true }).click(LONG);
  await form.getByRole("group", { name: "Give amount" }).getByRole("button", { name: "1", exact: true }).click();
  await form.getByRole("group", { name: "You want" }).getByRole("button", { name: "Sats", exact: true }).click();
  await form.getByRole("group", { name: "Want amount" }).getByRole("button", { name: "Custom" }).click();
  await form.getByLabel("Want amount").fill(String(price));
  await form.getByRole("button", { name: "1 hour" }).click();
  await form.getByRole("button", { name: "Make offer", exact: true }).click();
  const name = "Fund offer";
  await dialog(p, name).locator(".allows").filter({ hasText: item }).filter({ hasText: sats(price) }).waitFor(LONG);
  await post(p, "/api/items", () => confirm(p, name));
}

const act: Act = async (kit) => {
  const loopback = new URL(kit.base);
  loopback.hostname = "127.0.0.1";
  const local = new URL(kit.base);
  local.hostname = "localhost";
  const seller = await kit.player("seller", loopback.href);
  const buyer = await kit.player("buyer", local.href);
  assert.notEqual(new URL(seller.page.url()).origin, new URL(buyer.page.url()).origin);
  assert.notDeepEqual(seller.key, buyer.key);
  await kit.fund(seller, 50_000);
  await kit.fund(buyer, 30_000);
  const serial = await kit.summon(seller);
  await kit.hatched(serial);

  await go(seller, "/play");
  await seller.page.getByRole("link", { name: /^Market/ }).click(LONG);
  await seller.page.getByRole("heading", { name: "Market", exact: true }).waitFor(LONG);
  assert.equal(await seller.page.locator('nav[aria-label="Main"] a.active').textContent(), "Play");
  await go(buyer, "/market");
  const sellerBeforeSale = await balance(seller.page), buyerBeforeSale = await balance(buyer.page);
  const oldEpoch = (await heroBySerial(kit.world, serial))!.state.epoch as bigint;
  await listHero(kit, seller, serial, SALE);
  await marketView(seller, "Browse");
  await listing(seller, serial).filter({ hasText: sats(SALE) }).waitFor(LONG);
  assert.equal(await listing(seller, serial).getByRole("button", { name: "Bid", exact: true }).count(), 0);
  await kit.shot(seller.page, "listing");
  const bid = await openBid(buyer, serial, SALE);
  await kit.shot(buyer.page, "bid-sheet", false);
  await post(buyer, "/api/bids", () => confirm(buyer, bid));
  const sold = await waitFor(`hero ${serial} to belong to the buyer`, async () => {
    const hero = await heroBySerial(kit.world, serial);
    return hero && hex.encode(hero.sheet.ownerKey as Uint8Array) === hex.encode(buyer.key) ? hero : undefined;
  });
  assert.equal(sold.state.epoch, oldEpoch + 1n);
  await marketView(buyer, /^Your trades/);
  await marketView(seller, /^Your trades/);
  await bidRow(buyer, serial).getByText("Filled", { exact: true }).waitFor(LONG);
  await seller.page.getByTestId("market-sale").filter({ hasText: `Sold hero ${label(serial)}. You received ${sats(SALE)}.` }).waitFor(LONG);
  await balanceIs(seller, sellerBeforeSale + SALE);
  await balanceIs(buyer, buyerBeforeSale - SALE);
  await marketView(seller, "Browse");
  await seller.page.getByText("No heroes are for sale right now.").waitFor(LONG);
  await listing(seller, serial).waitFor({ ...LONG, state: "detached" });
  await kit.shot(seller.page, "sold");
  await go(buyer, "/");
  await buyer.page.getByTestId("roster").getByText(label(serial), { exact: true }).waitFor(LONG);
  await kit.shot(buyer.page, "buyer-roster");
  await go(seller, "/");
  await seller.page.getByRole("heading", { name: "No heroes yet" }).waitFor(LONG);
  log(`market: sold ${label(serial)} for ${sats(SALE)}; both wallets and rosters show the sale`);

  const second = await kit.summon(seller);
  await kit.hatched(second);
  await go(seller, "/market");
  await go(buyer, "/market");
  await listHero(kit, seller, second, BID);
  const open = await openBid(buyer, second, BID);
  const beforeCancel = await balance(buyer.page);
  let heldPost: Route | undefined;
  await buyer.page.route("**/api/bids", (route) => { heldPost = route; }, { times: 1 });
  await post(buyer, "/api/bids", async () => {
    const sheet = dialog(buyer, open);
    await sheet.getByRole("button", { name: open, exact: true }).click(LONG);
    const registration = await waitFor("the funded bid's registration", async () => heldPost, SHORT.timeout);
    try {
      await listHero(kit, seller, second, RAISED);
    } finally {
      await registration.continue();
    }
    await sheet.waitFor({ ...LONG, state: "detached" });
  });
  await balanceIs(buyer, beforeCancel - BID - Number(CARRIER));
  await buyer.page.reload();
  await marketView(buyer, /^Your trades/);
  const waiting = bidRow(buyer, second);
  await waiting.getByText("Waiting", { exact: true }).waitFor(LONG);
  await waiting.getByRole("button", { name: "Cancel", exact: true }).click(LONG);
  await dialog(buyer, "Cancel bid").locator(".allows").filter({ hasText: sats(BigInt(BID) + CARRIER) }).waitFor(LONG);
  await confirm(buyer, "Cancel bid");
  await waiting.getByText("Cancelled", { exact: true }).waitFor(LONG);
  await balanceIs(buyer, beforeCancel);
  assert.deepEqual((await heroBySerial(kit.world, second))!.sheet.ownerKey, seller.key);
  await kit.shot(buyer.page, "bid-cancelled");
  log(`market: cancelled the saved bid for ${label(second)} and got every sat back`);

  const gear = kit.world.manifest.gear!;
  const item = gear.kinds[BOOTS - 1]!.name, id = kindId(gear, BOOTS);
  const sellerAddress = await walletAddress(seller), buyerAddress = await walletAddress(buyer);
  const sellerBeforeAsk = await balance(seller.page) + Number(CARRIER), buyerBeforeAsk = await balance(buyer.page);
  await transferCatalogItem(kit, sellerAddress, id);
  await itemWallet(kit, sellerAddress, id, 1n, sellerBeforeAsk);
  await balanceIs(seller, sellerBeforeAsk - Number(CARRIER));
  await go(seller, "/market?tab=items");
  await go(buyer, "/market");
  await buyer.page.getByRole("link", { name: "Items", exact: true }).click(LONG);
  await askForSats(seller, item, ASK);
  const ask = buyer.page.getByTestId("market-item").filter({ hasText: item }).filter({ hasText: sats(ASK) });
  await ask.getByRole("button", { name: "Take", exact: true }).click(LONG);
  const funding = dialog(buyer, "Fund take");
  await funding.locator(".allows").filter({ hasText: sats(ASK) }).waitFor(LONG);
  await kit.shot(buyer.page, "take-funding", false);
  await confirm(buyer, "Fund take");
  const filling = dialog(buyer, "Fill offer");
  await filling.waitFor(LONG);
  await buyer.page.reload();
  await marketView(buyer, /^Your trades/);
  const savedTake = buyer.page.getByTestId("market-offer").filter({ hasText: "Your take" });
  await savedTake.getByText("Waiting", { exact: true }).waitFor(LONG);
  await itemWallet(kit, buyerAddress, id, 0n, buyerBeforeAsk - ASK);
  await savedTake.getByRole("button", { name: "Fill offer", exact: true }).click(LONG);
  await filling.locator(".allows").filter({ hasText: item }).waitFor(LONG);
  await kit.shot(buyer.page, "take-fill", false);
  await confirm(buyer, "Fill offer");
  await marketView(buyer, "Browse");
  await buyer.page.getByText("No item offers are open right now.").waitFor(LONG);
  await ask.waitFor({ ...LONG, state: "detached" });
  await itemWallet(kit, buyerAddress, id, 1n, buyerBeforeAsk - ASK + Number(CARRIER));
  await itemWallet(kit, sellerAddress, id, 0n, sellerBeforeAsk + ASK - Number(CARRIER));
  await balanceIs(seller, sellerBeforeAsk + ASK - Number(CARRIER));
  await balanceIs(buyer, buyerBeforeAsk - ASK);
  await marketView(seller, /^Your trades/);
  await seller.page.getByTestId("market-offer").filter({ hasText: sats(ASK) }).getByText("Filled", { exact: true }).waitFor(LONG);
  await kit.shot(seller.page, "item-filled");
  log(`market: resumed the saved take; the buyer received one ${item} and the seller received ${sats(ASK)}`);

  await go(buyer, "/wallet");
  await buyer.page.getByLabel("Destination", { exact: true }).fill(sellerAddress, LONG);
  await buyer.page.getByLabel("Amount in sats").fill(String(buyerBeforeAsk - ASK));
  await buyer.page.getByRole("button", { name: "Send", exact: true }).click(LONG);
  await buyer.page.getByText(/^Sent\. Transaction /).waitFor(LONG);
  await itemWallet(kit, buyerAddress, id, 1n, Number(CARRIER));
  await balanceIs(buyer, 0);
  await go(buyer, "/market?tab=items");
  await askForSats(buyer, item, ASK + 200);
  await marketView(buyer, /^Your trades/);
  const offer = buyer.page.getByTestId("market-offer").filter({ hasText: sats(ASK + 200) });
  await itemWallet(kit, buyerAddress, id, 0n, 0);
  await offer.getByRole("button", { name: "Cancel", exact: true }).click(LONG);
  await dialog(buyer, "Cancel offer").locator(".allows").filter({ hasText: item }).waitFor(LONG);
  await confirm(buyer, "Cancel offer");
  await offer.getByText("Cancelled", { exact: true }).waitFor(LONG);
  await itemWallet(kit, buyerAddress, id, 1n, Number(CARRIER));
  await balanceIs(buyer, 0);
  await kit.shot(buyer.page, "offer-cancelled");
  log(`market: cancelled the item offer and got the ${item} and its sats back`);
};

export default act;
