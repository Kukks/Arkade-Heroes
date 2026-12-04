import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { base64 } from "@scure/base";
import { Transaction, arkade } from "@arkade-os/sdk";
import { coinAt, type Coin } from "../../../src/world/ledger.ts";
import type { Contract } from "../../../src/world/world.ts";
import { contractsDir, evidenceFile, stack } from "./env.ts";

export interface Compiled {
  readonly name: string;
  readonly debug: arkade.ContractDebugInfo;
  readonly program: arkade.Program;
  readonly src: string;
}

interface SourceRange {
  readonly asm: readonly [number, number];
  readonly start: readonly [number, number];
  readonly message?: string;
}

const buildDir = evidenceFile("-build");

/** Compiles a kernel contract with `--debug`, so a refusal's byte position maps back to its `require`. */
export function compile(name: string, dir = contractsDir): Compiled {
  mkdirSync(buildDir, { recursive: true });
  const src = join(dir, `${name}.ark`);
  const out = join(buildDir, `${name}.json`);
  execFileSync(process.env.ARKADEC ?? "arkadec", [src, "-o", out, "--debug"], { stdio: "pipe" });
  const json: unknown = JSON.parse(readFileSync(out, "utf8"));
  const debug: arkade.ContractDebugInfo = JSON.parse(readFileSync(join(buildDir, `${name}.debug.json`), "utf8"));
  if (!arkade.isCompilerArtifact(json)) throw new Error(`${out} is not an arkadec artifact`);
  return { name, debug, program: arkade.programFromArtifact(json, { debug }), src: readFileSync(src, "utf8") };
}

export async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String(e instanceof Error ? e.message : e);
  }
  throw new Error("expected a refusal, got acceptance");
}

/** Byte offset of each opcode; the operator reports `position=` as a byte offset, the debug map counts opcodes. */
function opcodeOffsets(s: Uint8Array): number[] {
  const at: number[] = [];
  for (let i = 0; i < s.length;) {
    at.push(i);
    const op = s[i]!;
    if (op >= 1 && op <= 75) i += 1 + op;
    else if (op === 76) i += 2 + s[i + 1]!;
    else if (op === 77) i += 3 + (s[i + 1]! | (s[i + 2]! << 8));
    else if (op === 78) i += 5 + new DataView(s.buffer, s.byteOffset + i + 1, 4).getUint32(0, true);
    else i += 1;
  }
  return at;
}

/** The `require` an operator refusal points at: its message and source line. */
export function requireAt(c: Compiled, contract: Contract, fn: string, refusalText: string) {
  const m = /position=(\d+)/.exec(refusalText);
  const script = contract.vtxoScript.functionByName(fn)?.arkadeScript;
  if (!m || !script) return { message: undefined, line: undefined };
  const opcode = opcodeOffsets(script).indexOf(Number(m[1]));
  const functions: Record<string, { sourceMap?: SourceRange[] }> = c.debug.functions;
  const maps = functions[fn]?.sourceMap ?? [];
  const hits = maps.filter((r) => r.asm[0] <= opcode && opcode < r.asm[1]);
  const r = hits.sort((a, b) => a.asm[1] - a.asm[0] - (b.asm[1] - b.asm[0]))[0];
  const line = r ? `${r.start[0]}: ${c.src.split("\n")[r.start[0] - 1]?.trim()}` : undefined;
  return { position: Number(m[1]), opcode, message: hits.find((h) => h.message)?.message, line };
}

export async function refused(
  arm: string, p: Promise<unknown>, at: { art: Compiled; fn: string; c: Contract }, expect: string | RegExp,
  inputs: readonly Pick<Coin, "txid" | "vout">[], record: (result: { msg: string } & ReturnType<typeof requireAt>) => void,
) {
  const msg = await refusal(p);
  const where = requireAt(at.art, at.c, at.fn, msg);
  record({ msg, ...where });
  const said = `${where.message ?? ""} | ${where.line ?? ""}`;
  if (typeof expect === "string") assert.equal(where.message, expect, `${arm}: ${msg} -> ${said}`);
  else assert.match(said + " | " + msg, expect, `${arm}: ${msg}`);
  for (const c of inputs) assert.equal((await coinAt(stack.arkdUrl, c.txid, c.vout))?.isSpent, false, `${arm}: ${c.txid}:${c.vout} was spent`);
  return msg;
}

/** Stripped and total size and weight (stripped × 3 + total) of a signed ark tx. */
export function weighed(finalArkTx: string) {
  const tx = Transaction.fromPSBT(base64.decode(finalArkTx));
  const stripped = tx.toBytes(false, false).length;
  const vlen = (n: number) => (n < 253 ? 1 : 3);
  let wit = 2;
  for (let i = 0; i < tx.inputsLength; i++) {
    const inp = tx.getInput(i);
    const [cb, script] = inp.tapLeafScript![0]!;
    const items = [...(inp.tapScriptSig ?? []).map(([, s]) => s.length), script.length - 1, 33 + cb.merklePath.length * 32];
    wit += vlen(items.length) + items.reduce((a, n) => a + vlen(n) + n, 0);
  }
  return { stripped, total: stripped + wit, weight: stripped * 3 + stripped + wit };
}
