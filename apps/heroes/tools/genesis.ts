import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import { audit, auditSourceWorld } from "../src/world/audit.ts";
import { BREED_PRICE, STOCK, VAULT_SATS, createWorld, stockSats } from "../src/world/genesis.ts";
import { serialOf } from "../src/world/kernel.ts";
import { coinsAt } from "../src/world/ledger.ts";
import { parseManifest, serializeManifest } from "../src/world/manifest.ts";
import { migrationLanes } from "../src/world/migration-plan.ts";
import { openWorld, sourceOf } from "../src/world/world.ts";
import { waitForGenesisFunds } from "./genesis-funding.ts";
import { fundedWallet, keySigner, keyWallet, providers, readStack, type FundedWallet } from "./regtest.ts";

const { values } = parseArgs({ options: {
  stack: { type: "string" },
  operator: { type: "string" },
  esplora: { type: "string" },
  out: { type: "string" },
  "wallet-key": { type: "string" },
  "stock-coins": { type: "string" },
  "stock-sats": { type: "string" },
  "stock-trophy": { type: "string" },
  "funding-timeout": { type: "string" },
  source: { type: "string", multiple: true },
  "dry-run": { type: "boolean" },
} });
const required = (name: "stack" | "esplora" | "out" | "wallet-key") => {
  const value = values[name];
  if (!value) throw new Error(`Missing --${name}. Use --stack <stack.json> or --operator <url>, optionally repeat --source <manifest.json>, and pass --dry-run or --out <dir>. Public genesis also needs --esplora <url> and --wallet-key <file>.`);
  return value;
};
const path = (file: string) => resolve(process.env.INIT_CWD ?? process.cwd(), file);

const operator = values.operator;
if (operator && values.stack) throw new Error("Choose either --stack or --operator.");
if (operator && !values["dry-run"]) required("esplora");
const stack = operator ? { arkdUrl: operator, esploraUrl: values.esplora ?? "" } : readStack(path(required("stack")));
const trophy = BigInt(values["stock-trophy"] ?? STOCK.trophy);
const stock = {
  coins: Number(values["stock-coins"] ?? STOCK.coins),
  sats: BigInt(values["stock-sats"] ?? stockSats(trophy)),
  trophy,
};
if (!Number.isSafeInteger(stock.coins) || stock.coins < 1 || stock.trophy < 0n || stock.sats < stockSats(stock.trophy)) {
  throw new Error("Genesis needs a positive stock coin count, a nonnegative trophy amount and enough sats per stock coin.");
}
const deps = providers(stack);
const manifests = (values.source ?? []).map((file) => parseManifest(JSON.parse(readFileSync(path(file), "utf8"))));
for (const manifest of manifests) {
  if (manifest.operator !== stack.arkdUrl) throw new Error(`Source ${manifest.genesis} names a different operator.`);
}
const sources = await Promise.all(manifests.map((manifest) => openWorld(manifest, deps)));
const accepted = sources.map((world) => ({ manifest: world.manifest, ...sourceOf(world) }));
const assignments = migrationLanes(accepted);
for (const source of sources) await auditSourceWorld(source);
const seqSupply = 1_000n;
const requiredSats = 20_000n + VAULT_SATS * BigInt(assignments.length - 1) + BigInt(stock.coins) * stock.sats;
if (requiredSats > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The requested genesis needs too many sats.");
if (values["dry-run"]) {
  const info = await deps.operator.getInfo();
  console.log(`Genesis on ${stack.arkdUrl} (${info.network}) needs ${requiredSats} spendable sats.`);
  for (const [i, { id }] of assignments.entries()) {
    const source = accepted[i];
    console.log(`Lane ${id} mints serials ${serialOf(id, 0n)}–${serialOf(id, seqSupply - 1n)}${source ? ` and accepts source ${source.manifest.genesis} (${source.floor}–${source.ceil})` : ""}.`);
  }
  process.exit(0);
}

const out = path(required("out"));
const manifestPath = join(out, "manifest.json");
const publisherPath = join(out, "publisher.key");
const regtest = (await deps.operator.getInfo()).network === "regtest";
let wallet: FundedWallet;
if (regtest) {
  if (!("containerPrefix" in stack)) throw new Error("Regtest genesis needs --stack to fund through an operator note.");
  wallet = await fundedWallet(stack, Number(requiredSats));
} else {
  if (existsSync(manifestPath) || existsSync(publisherPath)) throw new Error("Choose an output directory without a manifest or publisher key.");
  const timeoutMs = Number(values["funding-timeout"] ?? 3_600) * 1_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("--funding-timeout needs a positive number of seconds.");
  const key = readFileSync(path(required("wallet-key")), "utf8").trim();
  if (!/^[\da-f]{64}$/i.test(key)) throw new Error("--wallet-key needs a file containing a 32-byte hex key.");
  wallet = await keyWallet(stack, hex.decode(key));
  await waitForGenesisFunds(wallet, requiredSats, timeoutMs);
}

const walletScript = ArkAddress.decode(await wallet.getOwnAddress()).pkScript;
const publisher = schnorr.utils.randomSecretKey();
const publisherHex = hex.encode(publisher) + "\n";
if (!regtest) {
  mkdirSync(out, { recursive: true });
  writeFileSync(publisherPath, publisherHex, { mode: 0o600, flag: "wx" });
  console.log(`wrote ${publisherPath} (the server renews with it)`);
}
const manifest = await createWorld(deps, {
  operator: stack.arkdUrl,
  wallet,
  stock,
  gear: {},
  renewWindow: 43_200,
  publisher: { key: schnorr.getPublicKey(publisher), sign: keySigner(publisher) },
  lanes: assignments.map((assignment) => ({
    ...assignment, seqSupply, gen0: seqSupply, treasury: walletScript.slice(2), price: 10_000n, breedPrice: BREED_PRICE,
  })),
});

mkdirSync(out, { recursive: true });
writeFileSync(manifestPath, serializeManifest(manifest), regtest ? undefined : { flag: "wx" });
if (regtest) {
  writeFileSync(publisherPath, publisherHex, { mode: 0o600 });
  writeFileSync(join(out, "funding.key"), hex.encode(wallet.privateKey) + "\n", { mode: 0o600 });
  console.log(`world ${manifest.genesis}\nwrote ${manifestPath}\nwrote ${publisherPath} (development only; the server renews with it)\nwrote ${join(out, "funding.key")} (development only; the server never reads it)`);
} else {
  console.log(`world ${manifest.genesis}\nwrote ${manifestPath}`);
}
const kept = await coinsAt(stack.arkdUrl, [hex.encode(walletScript)], true);
console.log(`the funding wallet, also the lane's treasury, keeps ${kept.reduce((s, c) => s + c.value, 0)} sats and ${JSON.stringify(kept.flatMap((c) => c.assets))}${regtest ? "; its key is in funding.key" : ""}`);

const world = await openWorld(parseManifest(JSON.parse(readFileSync(manifestPath, "utf8"))), deps);
await audit(world);
console.log("audit passed on the written manifest");
process.exit(0);
