// The wallet: an asset read from the ledger, a handle claimed by A, paid by name by B twice, and a hero given to it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hex } from "@scure/base";
import type { Route } from "playwright-core";
import { encodeDestination } from "../../../src/world/card.ts";
import { issueTrophy } from "../../../src/world/genesis.ts";
import { resolveHandle } from "../../../src/world/handles.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { fundedWallet } from "../../../tools/regtest.ts";
import type { LnStack } from "../../e2e/lib/lightning.ts";
import { LONG, SHORT, balance, label, text, waitFor, type Act } from "../kit.ts";
import { stack } from "../lib.ts";

export const server = true;

const file = process.env.HEROES_E2E_LN_STACK;
if (!file) throw new Error("HEROES_E2E_LN_STACK: the wallet act needs the Lightning stack's lnurl-server");
const ln = JSON.parse(readFileSync(file, "utf8")) as LnStack;
// Read by Vite when the kit starts it, after this module loads.
process.env.VITE_LNURL = ln.lnurl.baseUrl;

const act: Act = async (kit) => {
  delete process.env.VITE_LNURL;
  const a = await kit.player("A");
  const b = await kit.player("B");
  // A LUD-16 domain has no port, so lookups of the regtest domain go to the lnurl-server's port.
  const directoryFetch = (url: string, init?: RequestInit) => {
    const request = new URL(url);
    const local = new URL(ln.lnurl.baseUrl);
    assert.ok(request.origin === local.origin || (request.hostname === ln.lnurl.domain && !request.port), "the lookup uses the local LNURL domain");
    local.pathname = request.pathname;
    local.search = request.search;
    return fetch(local, { ...init, redirect: "error" });
  };
  await b.ctx.route((u) => u.hostname === ln.lnurl.domain && u.port === "", async (route: Route) => {
    const res = await directoryFetch(route.request().url(), { headers: { origin: new URL(kit.base).origin } });
    const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== "content-encoding" && k !== "content-length"));
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });

  const { page } = a;
  const registration = `${ln.lnurl.baseUrl.replace(/\/+$/, "")}/lnurl/address`;
  let claims = 0;
  page.on("request", (r) => { if (r.url() === registration && r.method() === "POST") claims++; });
  await page.evaluate((registration) => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (input === registration && !init?.method) {
        window.fetch = fetch;
        return Promise.reject(new TypeError("Directory unavailable"));
      }
      return fetch(input, init);
    };
  }, registration);
  await page.goto(`${kit.base}#/wallet`);
  await text(page, "No assets yet.");
  assert.equal(await page.getByRole("heading", { name: "Receive over Lightning" }).count(), 0, "no solver is pinned, so Lightning is hidden");
  await page.getByRole("alert").filter({ hasText: "Could not get your Lightning address" }).waitFor(LONG);
  await page.getByRole("heading", { name: "Send sats" }).waitFor(LONG);
  await kit.shot(page, "a-wallet-retry");
  await page.getByRole("button", { name: "Arkade", exact: true }).click();
  const address = (await page.getByTestId("address").filter({ hasText: /^tark1/ }).textContent(LONG))!;
  await page.getByRole("button", { name: "Lightning", exact: true }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  const receive = page.getByTestId("receive-address");
  const assigned = (await receive.filter({ hasText: /@/ }).textContent(LONG))!;
  assert.equal(await page.getByTestId("address").count(), 0, "only the selected receive address is shown");
  assert.ok(assigned.endsWith(`@${ln.lnurl.domain}`));
  assert.equal(claims, 1, "A claims one assigned address");
  const heroCode = await page.getByTestId("hero-code").textContent();
  const assignedHeroCode = async () => encodeDestination((await resolveHandle(kit.world, assigned, new Map(), directoryFetch)).destination);
  assert.equal(await assignedHeroCode(), heroCode, "the assigned address names A's hero code");
  await kit.shot(page, "a-wallet-default");

  const issuer = await fundedWallet(stack, 3_000);
  const assetId = await issueTrophy(stack.arkdUrl, issuer, 21n);
  await issuer.send({ recipients: [{ address, amount: 1_000, assets: [{ assetId, amount: 21n }] }] });
  await page.getByTestId("assets").getByText(`Asset ${assetId.slice(0, 8)}…`).waitFor(LONG);
  assert.equal(await page.getByTestId("assets").textContent(), `Asset ${assetId.slice(0, 8)}…21`);

  const username = `a${Date.now().toString(36)}`;
  const handle = `${username}@${ln.lnurl.domain}`;
  await page.getByLabel("Name", { exact: true }).fill(username);
  await page.getByRole("button", { name: "Claim this name" }).click();
  await text(page, "Claimed.");
  assert.equal(await page.getByTestId("handle").textContent(), handle);
  assert.equal(await receive.textContent(), handle, "the chosen address is now shown first");
  assert.equal(await assignedHeroCode(), heroCode, "the assigned address still names A's hero code");
  const tail = (await page.getByTestId("key-tail").textContent())!;
  assert.equal(tail, `…${hex.encode(a.key).slice(-8)}`);
  await kit.shot(page, "a-wallet");

  await page.goto(`${kit.base}#/`);
  await receive.waitFor({ state: "detached", ...LONG });
  await page.goto(`${kit.base}#/wallet`);
  await receive.filter({ hasText: handle }).waitFor(LONG);
  assert.equal(claims, 2, "A claims one chosen address and reopening uses it");

  await kit.fund(b, 30_000);
  const start = await balance(page);
  const send = async (pin: string) => {
    await b.page.getByLabel("Destination", { exact: true }).fill(handle);
    await b.page.getByLabel("Amount in sats").fill("1000");
    await b.page.getByRole("button", { name: "Send", exact: true }).click();
    const sheet = b.page.getByRole("dialog", { name: `Send 1,000 sat to ${handle}` });
    await sheet.getByText(pin).waitFor(LONG);
    assert.equal(await sheet.getByTestId("sheet-address").textContent(), `To ${address}`, "the send goes to the address of the card's program");
    return sheet;
  };
  const first = `First time to ${handle}: its key ends ${tail}. Check it with them.`;
  let sheet = await send(first);
  await kit.shot(b.page, "b-send-first", false);
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await sheet.waitFor({ state: "detached", ...SHORT });
  sheet = await send(first);
  await sheet.getByRole("button", { name: "Send 1,000 sat" }).click();
  await text(b.page, `Sent 1,000 sat to ${handle}.`);
  await waitFor("A's balance to rise by 1,000", async () => ((await balance(page)) === start + 1_000 ? true : undefined));

  sheet = await send(`${handle} names the same key as before, ending ${tail}.`);
  await sheet.getByRole("button", { name: "Send 1,000 sat" }).click();
  await sheet.waitFor({ state: "detached", ...SHORT });
  await waitFor("A's balance to rise by 2,000", async () => ((await balance(page)) === start + 2_000 ? true : undefined));

  const serial = await kit.summon(b);
  await kit.hatched(serial);
  await b.page.goto(`${kit.base}#/hero/${serial}?panel=manage`);
  await b.page.getByLabel("Receiver's hero code or handle").fill(handle);
  await b.page.getByRole("button", { name: "Check code or handle" }).click();
  const give = b.page.getByRole("dialog", { name: `Give hero ${label(serial)}` });
  await give.getByText(`${handle} names the same key as before, ending ${tail}.`).waitFor(LONG);
  await kit.shot(b.page, "b-give-by-handle", false);
  await give.getByRole("button", { name: `Give hero ${label(serial)}` }).click();
  await waitFor(`hero ${label(serial)} to be A's`, async () => {
    const h = await heroBySerial(kit.world, serial);
    return h && hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(a.key) ? true : undefined;
  });
  await page.goto(`${kit.base}#/hero/${serial}?panel=manage`);
  await text(page, "Give this hero away");
};
export default act;
