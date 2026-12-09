import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import { audit } from "../src/world/audit.ts";
import { MAX_SUMMON_CONCURRENCY } from "../src/operator.ts";
import { STOCK, VAULT_SATS, createWorld, stockSats } from "../src/world/genesis.ts";
import { coinsAt } from "../src/world/ledger.ts";
import { parseManifest, serializeManifest } from "../src/world/manifest.ts";
import { openWorld } from "../src/world/world.ts";
import { waitForGenesisFunds } from "./genesis-funding.ts";
import { fundedWallet, keySigner, keyWallet, providers, readStack, type FundedWallet } from "./regtest.ts";

const option = (name: string) => {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${name}.`);
  return value;
};

const required = (name: string) => {
  const value = option(name);
  if (!value) throw new Error(`Missing ${name}. Usage: genesis --stack <stack.json> --out <dir>, or genesis --operator <url> --esplora <url> --wallet-key <file> --out <dir>. Both accept --lanes <count>.`);
  return value;
};
const pathArg = (name: string) => resolve(process.env.INIT_CWD ?? process.cwd(), required(name));
const secretKey = (name: string) => {
  const key = readFileSync(pathArg(name), "utf8").trim();
  if (!/^[\da-f]{64}$/i.test(key)) throw new Error(`${name} needs a file containing a 32-byte hex key.`);
  return hex.decode(key.toLowerCase());
};

const laneCountText = option("--lanes") ?? "1";
const laneCount = Number(laneCountText);
if (!/^[1-9]\d*$/.test(laneCountText) || laneCount > MAX_SUMMON_CONCURRENCY) {
  throw new Error(`--lanes needs a whole number from 1 to ${MAX_SUMMON_CONCURRENCY}.`);
}
const baseFunding = 20_000n + BigInt(laneCount - 1) * VAULT_SATS;
const operator = option("--operator");
if (operator && option("--stack")) throw new Error("Choose either --stack or --operator.");
const stack = operator ? { arkdUrl: operator, esploraUrl: required("--esplora") } : readStack(pathArg("--stack"));
const out = pathArg("--out");
const manifestPath = join(out, "manifest.json");
const publisherPath = join(out, "publisher.key");
const trophy = BigInt(option("--stock-trophy") ?? STOCK.trophy);
const stock = {
  coins: Number(option("--stock-coins") ?? STOCK.coins),
  sats: BigInt(option("--stock-sats") ?? stockSats(trophy)),
  trophy,
};
const deps = providers(stack);
const info = await deps.operator.getInfo();
const regtest = info.network === "regtest";
let wallet: FundedWallet;
if (regtest) {
  if (!("containerPrefix" in stack)) throw new Error("Regtest genesis needs --stack to fund through an operator note.");
  wallet = await fundedWallet(stack, Number(baseFunding) + stock.coins * Number(stock.sats));
} else {
  if (existsSync(manifestPath) || existsSync(publisherPath)) throw new Error("Choose an output directory without a manifest or publisher key.");
  if (!Number.isSafeInteger(stock.coins) || stock.coins < 1 || stock.trophy < 0n || stock.sats < stockSats(stock.trophy)) {
    throw new Error("Genesis needs a positive stock coin count, a nonnegative trophy amount and enough sats per stock coin.");
  }
  const requiredSats = baseFunding + BigInt(stock.coins) * stock.sats;
  if (requiredSats > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The requested world needs too many sats.");
  const timeoutMs = Number(option("--funding-timeout") ?? 3_600) * 1_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("--funding-timeout needs a positive number of seconds.");
  wallet = await keyWallet(stack, secretKey("--wallet-key"));
  await waitForGenesisFunds(wallet, requiredSats, timeoutMs);
}

const walletScript = ArkAddress.decode(await wallet.getOwnAddress()).pkScript;
const publisher = option("--publisher-key") ? secretKey("--publisher-key") : schnorr.utils.randomSecretKey();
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
  lanes: Array.from({ length: laneCount }, () => ({
    seqSupply: 1000n, gen0: 1000n, treasury: walletScript.slice(2), price: 10_000n, breedPrice: 5_000n,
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
console.log(`the funding wallet, also the treasury for every lane, keeps ${kept.reduce((s, c) => s + c.value, 0)} sats and ${JSON.stringify(kept.flatMap((c) => c.assets))}${regtest ? "; its key is in funding.key" : ""}`);

const world = await openWorld(parseManifest(JSON.parse(readFileSync(manifestPath, "utf8"))), deps);
await audit(world);
console.log("audit passed on the written manifest");
process.exit(0);
