// Breeding: A's own pair bred into an egg that hatches with the reveal, then B's stud offered at 330 sat and bred from A's board.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { Mode } from "@arkade/packet-state";
import { cooldownOf } from "../../../src/engine/breed.ts";
import { Locus, expressed } from "../../../src/engine/genome.ts";
import { heroBySerial } from "../../../src/world/heroes.ts";
import { heroesOf, type Hero } from "../../../src/world/ledger.ts";
import { LONG, SHORT, balance, label, text, waitFor, type Act, type Kit, type Player } from "../kit.ts";

export const server = true;

const hoursOf = (h: Hero) => cooldownOf(expressed(h.sheet.genome as Uint8Array, Locus.VITALITY), Number(h.sheet.generation)) / 3_600;
const sat = (n: number) => `${n.toLocaleString("en-US")} sat`;

async function read(kit: Kit, serial: bigint): Promise<Hero> {
  const h = await heroBySerial(kit.world, serial);
  assert.ok(h, `hero ${label(serial)} on the ledger`);
  return h;
}

/** The design's first sheet line, with the round left out. */
function payLine(dam: Hero, sire: Hero, studFee = 0) {
  const d = label(dam.serial), s = label(sire.serial), [dh, sh] = [hoursOf(dam), hoursOf(sire)];
  const fees = studFee ? `lane fee 5,000 sat + stud fee ${sat(studFee)} to ${s}'s owner` : "lane fee 5,000 sat";
  const rest = dh === sh ? `both rest for ${dh} h and use one breed` : `${d} rests for ${dh} h and ${s} for ${sh} h, and each uses one breed`;
  return `${d} pays ${fees} from its purse; ${rest}; the egg is yours, hatching at round R.`;
}

async function deposit(kit: Kit, p: Player, serial: bigint, amount: number) {
  const { page } = p, n = label(serial);
  const confirm = (name: string) => page.getByRole("dialog", { name }).getByRole("button", { name }).click();
  await page.goto(`${kit.base}#/hero/${serial}?panel=kit`);
  await page.getByLabel("Amount in sats").fill(String(amount));
  await page.getByRole("button", { name: `Deposit ${sat(amount)}` }).click();
  await confirm(`Fund hero ${n}`);
  await page.getByRole("dialog", { name: `Deposit into hero ${n}` }).waitFor(LONG);
  await confirm(`Deposit into hero ${n}`);
  // The panel's "Deposited" line can be gone while the purse already holds the sats, so the purse is the signal.
  await page.getByTestId("purse").filter({ hasText: new RegExp(`^${sat(amount)}$`) }).waitFor(LONG);
}

const preview = async (page: Page) => Object.fromEntries(await Promise.all(["generation", "kin", "fee", "stud", "purse", "after"]
  .map(async (k) => [k, await page.getByTestId(`preview-${k}`).textContent()] as const)));

const choice = (page: Page, group: string, serial: bigint) => page.getByRole("group", { name: group, exact: true })
  .getByRole("button", { name: `Select hero ${label(serial)}`, exact: true });

async function confirmBreed(page: Page, dam: Hero, sire: Hero, studFee?: number) {
  const name = `Breed hero ${label(dam.serial)}`;
  await page.getByRole("button", { name: /^Breed for / }).click();
  const sheet = page.getByRole("dialog", { name });
  const line = (await sheet.locator(".allows li").first().textContent({ timeout: LONG.timeout }))!;
  assert.equal(line.replace(/round \d+\.$/, "round R."), payLine(dam, sire, studFee));
  return sheet;
}

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  await kit.fund(a, 40_000);
  const damSerial = await kit.summon(a);
  await kit.hatched(damSerial);
  const sireSerial = await kit.summon(a);
  await kit.hatched(sireSerial);
  await deposit(kit, a, damSerial, 6_000);
  const [dam, sire] = [await read(kit, damSerial), await read(kit, sireSerial)];

  await page.goto(`${kit.base}#/breed?hero=${damSerial}`);
  await choice(page, "Sire choices", sireSerial).locator(".creature").waitFor(LONG);
  await page.getByRole("button", { name: "Choose dam", exact: true }).click();
  assert.equal(await choice(page, "Dam choices", damSerial).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Choose sire", exact: true }).click();
  assert.ok(await choice(page, "Sire choices", damSerial).isDisabled(), "the dam cannot also be the sire");
  await choice(page, "Sire choices", sireSerial).click();
  await page.getByRole("region", { name: "Possible offspring" }).getByRole("img").first().waitFor(SHORT);
  await page.getByText("1.2% mutation chance per gene", { exact: true }).waitFor(SHORT);
  await page.getByRole("button", { name: "Choose dam", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /^Breed for / }).count(), 0, "editing parents hides the old price action");
  await page.getByRole("button", { name: "Keep this pair" }).click();
  await page.getByRole("button", { name: "Breed for 5,330 sat" }).waitFor(SHORT);
  assert.deepEqual(await preview(page), { generation: "1", kin: "No", fee: "5,000 sat", stud: "None", purse: "6,000 sat", after: "670 sat" });
  await kit.shot(page, "own-pair");
  let sheet = await confirmBreed(page, dam, sire);
  await sheet.getByText(`The egg's own 330 sat coin also comes from ${label(damSerial)}'s purse, which goes from 6,000 sat to 670 sat.`).waitFor(SHORT);
  await kit.shot(page, "breed-sheet", false);
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await sheet.waitFor({ state: "detached", ...SHORT });
  sheet = await confirmBreed(page, dam, sire);
  await sheet.getByRole("button", { name: `Breed hero ${label(damSerial)}` }).click();
  await text(page, /^Bred\. The egg hatches at round \d+\.$/);
  await page.getByTestId("refusal").filter({ hasText: new RegExp(`^${label(damSerial)} is resting until .+\\.$`) }).waitFor(LONG);
  const egg = (await heroesOf(kit.world, a.key)).find((h) => h.state.mode === Mode.EGG);
  assert.ok(egg && egg.sheet.generation === 1n && egg.sheet.dam === damSerial && egg.sheet.sire === sireSerial, "the bred egg on the ledger");
  await page.getByTestId("bred-egg").getByText(/^(Hatches in \d+s|Hatching…)$/).waitFor(LONG);
  const bred = await read(kit, damSerial);
  assert.equal(bred.coin.value, 1_000, "the dam's coin pays the lane fee and the egg's coin from its purse");
  assert.equal(bred.state.breedsLeft, (dam.state.breedsLeft as bigint) - 1n);
  for (const s of [damSerial, sireSerial]) {
    await page.getByTestId("breeder").filter({ has: page.locator(".who", { hasText: new RegExp(`^${label(s)} `) }) })
      .getByText(/^Resting until /).waitFor(LONG);
  }
  await kit.shot(page, "bred");

  await page.goto(`${kit.base}#/`);
  const card = page.getByTestId("roster").locator(".roster-item", { has: page.locator(".hero-num", { hasText: new RegExp(`^Egg ${label(egg.serial)}$`) }) });
  await card.getByTestId("next").filter({ hasText: /^Hatching( in \d+ s)?$/ }).waitFor(SHORT);
  await kit.shot(page, "roster-egg");
  await page.goto(`${kit.base}#/breed`);
  const hatched = page.getByTestId("bred-hatched");
  await hatched.getByText("Hatched.").waitFor(LONG);
  const reveal = hatched.locator('.hatch-portrait[data-reveal="true"]');
  await reveal.locator(".opening-shell").waitFor({ state: "attached", ...SHORT });
  await reveal.evaluate(async (el) => { await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)); });
  await reveal.getByRole("img", { name: `Hero ${label(egg.serial)}`, exact: true }).waitFor(SHORT);
  await hatched.getByRole("button", { name: "Share hatch" }).waitFor(SHORT);
  assert.equal(await hatched.getByRole("link", { name: "Family tree" }).getAttribute("href"), `#/family/${egg.serial}`);
  assert.equal(await hatched.getByRole("link", { name: "Go hunting" }).getAttribute("href"), `#/hunt?hero=${egg.serial}`);
  await kit.shot(page, "hatched");
  const child = await read(kit, egg.serial);
  assert.ok(child.state.mode === Mode.IDLE && (child.state.breedsLeft as bigint) >= 1n, "the child hatched with breeds of its own");

  const b = await kit.player("B");
  await kit.fund(b, 20_000);
  const studSerial = await kit.summon(b);
  await kit.hatched(studSerial);
  await waitFor(`the server to list ${label(studSerial)}`, async () => ((await fetch(new URL(`api/heroes/${studSerial}`, kit.base))).ok ? true : undefined));
  const stud = await read(kit, studSerial);
  const s = label(studSerial);
  await b.page.goto(`${kit.base}#/breed?hero=${studSerial}&tab=stud`);
  const studChoice = choice(b.page, "Choose a stud", studSerial);
  await studChoice.locator(".creature").waitFor(LONG);
  assert.equal(await studChoice.getAttribute("aria-pressed"), "true");
  await b.page.getByRole("button", { name: "1,000 sat", exact: true }).click();
  assert.equal(await b.page.getByLabel("Stud fee in sats").inputValue(), "1000");
  await b.page.getByRole("button", { name: "1 hour", exact: true }).click();
  assert.equal(await b.page.getByRole("button", { name: "1 hour", exact: true }).getAttribute("aria-pressed"), "true");
  await b.page.getByRole("button", { name: "1 day", exact: true }).click();
  await b.page.getByLabel("Stud fee in sats").fill("330");
  await b.page.getByRole("button", { name: `Offer ${s} as a stud` }).click();
  const offer = b.page.getByRole("dialog", { name: `Offer breeding with hero ${s}` });
  await offer.getByText("Withdraw all stops it.").waitFor(LONG);
  const lines = await offer.locator(".allows li").allTextContents();
  assert.match(lines[0] ?? "", new RegExp(`^Anyone may breed with ${s} as often as it is rested and has breeds left, until .+\\.$`));
  assert.deepEqual(lines.slice(1), [`Each time: you get 330 sat; ${s} uses one of its ${stud.state.breedsLeft} breeds and rests for ${hoursOf(stud)} h; the egg is theirs.`, "Withdraw all stops it."]);
  await kit.shot(b.page, "stud-sheet", false);
  await offer.getByRole("button", { name: `Offer breeding with hero ${s}` }).click();
  await text(b.page, `Offered. ${s} is on the stud board until `);
  await b.page.getByTestId("own-stud").filter({ hasText: "Stud fee 330 sat" }).waitFor(LONG);
  await kit.shot(b.page, "stud-offered");

  await deposit(kit, a, child.serial, 6_000);
  const row = page.getByTestId("stud").filter({ has: page.locator(".who", { hasText: new RegExp(`^${s} `) }) });
  await kit.fault(a.seen, [/^http 503 GET \S+\/api\/studs$/, /console\.error Failed to load resource: the server responded with a status of 503 /], async () => {
    await page.route("**/api/studs", (r) => r.fulfill({ status: 503, body: "" }));
    await page.goto(`${kit.base}#/breed`);
    await page.getByRole("alert").filter({ hasText: /^Could not read the stud offers \(HTTP 503\)\./ }).first().waitFor(LONG);
    for (const empty of ["No one else offers a stud right now.", "You offer no stud yet."]) assert.equal(await page.getByText(empty).count(), 0, "a failed read is not an empty board");
    await page.getByRole("button", { name: "Choose sire", exact: true }).click();
    await page.getByRole("group", { name: "Sire choices", exact: true })
      .getByText("The stud board could not be read", { exact: true }).waitFor(SHORT);
    await kit.shot(page, "board-unread");
    await page.unroute("**/api/studs");
    await row.waitFor(LONG);
  });
  await row.getByRole("button", { name: "Use as sire" }).click();
  await choice(page, "Dam choices", child.serial).click();
  assert.deepEqual(await preview(page), { generation: "2", kin: "No", fee: "5,000 sat", stud: `330 sat to ${s}'s owner`, purse: "6,000 sat", after: "340 sat" });
  await kit.shot(page, "stud-pair");
  const before = await balance(b.page);
  sheet = await confirmBreed(page, await read(kit, child.serial), stud, 330);
  await sheet.getByRole("button", { name: `Breed hero ${label(child.serial)}` }).click();
  await text(page, /^Bred\. The egg hatches at round \d+\.$/);
  await waitFor("B's balance to rise by the stud fee", async () => ((await balance(b.page)) === before + 330 ? true : undefined));
  await row.getByTestId("stud-status").filter({ hasText: /^Resting until / }).waitFor(LONG);
  await kit.shot(page, "stud-bred");
  await b.page.getByTestId("own-stud").getByTestId("stud-status").filter({ hasText: /^Resting until / }).waitFor(LONG);
  await kit.shot(b.page, "stud-resting");
};
export default act;
