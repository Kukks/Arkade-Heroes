// Creates a one-lane development world on a regtest operator and writes its manifest and publisher key.
// pnpm --filter @heroes/app genesis -- --stack <stack.json> --out <dir> [--stock-coins <n>] [--stock-sats <sats>] [--stock-trophy <units>]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import { audit } from "../src/world/audit.ts";
import { STOCK, createWorld } from "../src/world/genesis.ts";
import { parseManifest, serializeManifest } from "../src/world/manifest.ts";
import { openWorld } from "../src/world/world.ts";
import { fundedWallet, keySigner, providers, readStack } from "./regtest.ts";

function arg(name: string): string {
  const i = process.argv.indexOf(name);
  const v = i < 0 ? undefined : process.argv[i + 1];
  if (!v) throw new Error(`usage: genesis --stack <stack.json> --out <dir> (missing ${name})`);
  return resolve(process.env.INIT_CWD ?? process.cwd(), v);
}

const option = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};

const stack = readStack(arg("--stack"));
const out = arg("--out");
const stock = {
  coins: Number(option("--stock-coins") ?? STOCK.coins),
  sats: BigInt(option("--stock-sats") ?? STOCK.sats),
  trophy: BigInt(option("--stock-trophy") ?? STOCK.trophy),
};
const deps = providers(stack);
const info = await deps.operator.getInfo();
if (info.network !== "regtest") throw new Error(`refusing a ${info.network} operator: genesis funds itself from regtest notes`);

const wallet = await fundedWallet(stack, 20_000 + stock.coins * Number(stock.sats));
const manifest = await createWorld(deps, {
  operator: stack.arkdUrl,
  wallet,
  stock,
  renewWindow: 43_200,
  publisher: { key: schnorr.getPublicKey(wallet.privateKey), sign: keySigner(wallet.privateKey) },
  lanes: [{ seqSupply: 1000n, gen0: 1000n, treasury: ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2), price: 10_000n, breedPrice: 5_000n }],
});

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "manifest.json"), serializeManifest(manifest));
writeFileSync(join(out, "publisher.key"), hex.encode(wallet.privateKey) + "\n");
console.log(`world ${manifest.genesis}\nwrote ${join(out, "manifest.json")}\nwrote ${join(out, "publisher.key")} (development only)`);

const world = await openWorld(parseManifest(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))), deps);
await audit(world);
console.log("audit passed on the written manifest");
process.exit(0);
