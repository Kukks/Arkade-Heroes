import { open, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { hex } from "@scure/base";
import { listModule } from "../src/world/genesis.ts";
import { parseManifest, parseModuleListing, serializeManifest } from "../src/world/manifest.ts";
import { openWorld } from "../src/world/world.ts";
import { keyWallet, providers } from "./regtest.ts";

const { values } = parseArgs({ options: {
  manifest: { type: "string" },
  entry: { type: "string" },
  esplora: { type: "string" },
  "wallet-key": { type: "string" },
} });
if (!values.manifest || !values.entry || !values.esplora || !values["wallet-key"]) {
  throw new Error("Usage: list-module --manifest <manifest.json> --entry <entry.json> --esplora <url> --wallet-key <file>");
}

const path = (file: string) => resolve(process.env.INIT_CWD ?? process.cwd(), file);
const manifestPath = await realpath(path(values.manifest));
const stagedPath = manifestPath + ".listing";
const staged = await open(stagedPath, "wx", (await stat(manifestPath)).mode);
let closed = false;
try {
  const before = await readFile(manifestPath, "utf8");
  const manifest = parseManifest(JSON.parse(before));
  const entry = parseModuleListing(JSON.parse(await readFile(path(values.entry), "utf8")), manifest.renewWindow);
  const key = (await readFile(path(values["wallet-key"]), "utf8")).trim();
  if (!/^[\da-f]{64}$/i.test(key)) throw new Error("--wallet-key needs a file containing a 32-byte hex key.");
  const stack = { arkdUrl: manifest.operator, esploraUrl: values.esplora };
  const world = await openWorld(manifest, providers(stack));
  const wallet = await keyWallet(stack, hex.decode(key));
  const extended = await listModule(world, wallet, entry, async (next) => {
    await staged.writeFile(serializeManifest(next), "utf8");
    await staged.sync();
  }).finally(() => wallet.dispose());
  if (await readFile(manifestPath, "utf8") !== before) throw new Error(`${entry.id}: the manifest changed while listing`);
  await staged.close();
  closed = true;
  await rename(stagedPath, manifestPath);
  console.log(`listed ${entry.id} at ${extended.modules?.at(-1)?.script}`);
} catch (error) {
  if (!closed) await staged.close();
  await unlink(stagedPath);
  throw error;
}
