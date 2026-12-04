#!/usr/bin/env node
// Compile every kernel and module .ark to a committed artifact.
// `--check` recompiles and fails on any drift from what is committed,
// so an SDK/compiler bump that moves an address cannot land silently.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, basename } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ARKADEC = process.env.ARKADEC ?? "arkadec";
const check = process.argv.includes("--check");
const OUT = join(here, "artifacts");
const TEST_OUT = join(here, "../test/artifacts");

/** Every .ark under kernel/ and modules/, excluding library files named lib_*.ark. */
function sources(dir) {
  const root = join(here, dir);
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ark") && !e.name.startsWith("lib_")) out.push(p);
    }
  };
  walk(root);
  return out;
}

function compile(src) {
  // arkadec writes the artifact to the -o path; read it back and canonicalise.
  const tmp = join(tmpdir(), `arkadec-${process.pid}-${basename(src, ".ark")}.json`);
  try {
    execFileSync(ARKADEC, [src, "-o", tmp], { stdio: "pipe" });
    return canon(readFileSync(tmp, "utf8"));
  } finally {
    rmSync(tmp, { force: true });
  }
}

// `updatedAt` is a timestamp, not part of the address; strip it so a recompile is byte-stable.
function canon(text) {
  const o = JSON.parse(text);
  delete o.updatedAt;
  return JSON.stringify(o, null, 2) + "\n";
}

const srcs = [...sources("kernel"), ...sources("modules")];
if (srcs.length === 0) {
  console.error("no .ark sources under kernel/ or modules/");
  process.exit(1);
}

const builds = [
  ...srcs.map((src) => [src, OUT]),
  ...sources("../test/contracts").map((src) => [src, TEST_OUT]),
];

let drift = 0;
for (const [src, out] of builds) {
  const name = basename(src, ".ark") + ".json";
  const dest = join(out, name);
  const fresh = compile(src);
  const rel = relative(here, src).replaceAll("\\", "/");
  if (check) {
    const have = existsSync(dest) ? readFileSync(dest, "utf8") : "";
    if (have !== fresh) {
      console.error(`DRIFT ${rel} -> ${name}`);
      drift++;
    } else {
      console.log(`ok    ${rel}`);
    }
  } else {
    mkdirSync(out, { recursive: true });
    writeFileSync(dest, fresh);
    console.log(`wrote ${name}  <- ${rel}`);
  }
}
if (check && drift) {
  console.error(`\n${drift} artifact(s) drifted. Run \`pnpm artifacts\` and review the address change.`);
  process.exit(1);
}
