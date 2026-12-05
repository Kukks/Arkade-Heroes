import { base64, hex } from "@scure/base";
import { RawWitness } from "@scure/btc-signer";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { sha256, tagSchnorr } from "@scure/btc-signer/utils.js";
import { concatBytes as cat } from "@noble/hashes/utils.js";
import { Batch, EmulatorPacket, Extension, Proof, Transaction, TreeSignerSession, arkade, assertSubmittedArkTxid, asset, withPrevTxs } from "@arkade-os/sdk";
import type { ExtensionPacket, SettlementEvent } from "@arkade-os/sdk";
import type { Coin } from "./ledger.ts";
import type { Contract, World } from "./world.ts";

/** Signs a 32-byte sighash or digest with BIP340; a wallet identity's `signMessage(bytes, "schnorr")` is one. */
export type Signer = (sighash: Uint8Array) => Promise<Uint8Array>;

/** A covenant-body signature: replaced by the leg signer's signature over the Arkade sighash. */
export const SIG = Symbol("sig");

export interface Leg {
  readonly coin: Pick<Coin, "txid" | "vout" | "value" | "script">;
  readonly contract: Contract;
  readonly fn: string;
  readonly args?: readonly unknown[];
  readonly signer?: Signer;
}

export interface Spec {
  readonly outputs: readonly { script: Uint8Array; amount: bigint }[];
  readonly assets?: readonly arkade.AssetSpec[];
  readonly packets?: Readonly<Record<number, Uint8Array>>;
}

export interface Request {
  readonly arkTx: string;
  readonly checkpoints: string[];
}

export interface Sent {
  readonly arkTxid: string;
  readonly finalArkTx: string;
  readonly request: Request;
}

const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());
const fromB64 = (s: string) => Transaction.fromPSBT(base64.decode(s));
const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const u64 = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
const varint = (n: number) => (n < 253 ? Uint8Array.of(n) : Uint8Array.of(253, n & 255, n >> 8));

/** BIP342 sigMsg, SIGHASH_DEFAULT, tag "ArkadeTapSighash"; `tx` must have its emulator witnesses blanked. */
export function arkadeSighash(tx: Transaction, idx: number, leafScript: Uint8Array) {
  const ins = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i));
  const outs = Array.from({ length: tx.outputsLength }, (_, i) => tx.getOutput(i));
  return tagSchnorr("ArkadeTapSighash", cat(
    Uint8Array.of(0, 0), new Uint8Array(new Int32Array([tx.version]).buffer), u32(tx.lockTime),
    sha256(cat(...ins.map((i) => cat(i.txid!.slice().reverse(), u32(i.index!))))),
    sha256(cat(...ins.map((i) => u64(i.witnessUtxo!.amount)))),
    sha256(cat(...ins.map((i) => cat(varint(i.witnessUtxo!.script.length), i.witnessUtxo!.script)))),
    sha256(cat(...ins.map((i) => u32(i.sequence ?? 0xffffffff)))),
    sha256(cat(...outs.map((o) => cat(u64(o.amount!), varint(o.script!.length), o.script!)))),
    Uint8Array.of(2), u32(idx), tapLeafHash(leafScript, 0xc0), Uint8Array.of(0), u32(0xffffffff),
  ));
}

function blanked(tx: Transaction): Transaction {
  const t = tx.clone();
  for (let i = 0; i < t.outputsLength; i++) {
    const script = t.getOutput(i).script;
    if (!script || !Extension.isExtension(script)) continue;
    const packets = Extension.fromBytes(script).getPackets().map((p) =>
      p.type() === EmulatorPacket.PACKET_TYPE
        ? EmulatorPacket.create(EmulatorPacket.fromBytes(p.serialize()).entries.map((e) => ({ ...e, witness: new Uint8Array(0) })))
        : p);
    t.updateOutput(i, { script: Extension.create(packets as ExtensionPacket[]).serialize() });
  }
  return t;
}

const leafOf = (c: Contract, fn: string) => {
  const f = c.vtxoScript.functionByName(fn);
  if (!f?.arkadeScript) throw new Error(`no Arkade Script function ${fn}`);
  return f;
};
const leafScript = (c: Contract, fn: string) => leafOf(c, fn).tapLeafScript[1].subarray(0, -1);

async function assemble(world: World, legs: readonly Leg[], spec: Spec, sigs: readonly (Uint8Array | undefined)[]) {
  let b = world.client.transaction();
  legs.forEach((l, i) => {
    const unlock = (l.contract.unlock as Record<string, (a: unknown) => unknown>)[l.fn];
    if (!unlock) throw new Error(`no function ${l.fn}`);
    const args = (l.args ?? []).map((a) => (a === SIG ? (sigs[i] ?? new Uint8Array(64)) : a));
    b = b.from({ txid: l.coin.txid, vout: l.coin.vout, value: l.coin.value, script: l.coin.script }, unlock({ arkadeScript: args }) as never);
  });
  b.to(spec.outputs.map((o) => ({ script: o.script, amount: o.amount })));
  for (const a of spec.assets ?? []) b.withAsset(a);
  for (const [type, bytes] of Object.entries(spec.packets ?? {})) b.withPacket({ type: () => Number(type), serialize: () => bytes });
  return b.build();
}

/** Builds the ark tx; legs with a signer get their covenant-body signature over the blanked transaction. */
export async function build(world: World, legs: readonly Leg[], spec: Spec): Promise<Request> {
  let built = await assemble(world, legs, spec, []);
  if (legs.some((l) => l.signer)) {
    const blank = blanked(built.arkTx);
    const sigs = await Promise.all(legs.map((l, i) => l.signer?.(arkadeSighash(blank, i, leafScript(l.contract, l.fn)))));
    built = await assemble(world, legs, spec, sigs);
    if (b64(blanked(built.arkTx)) !== b64(blank)) throw new Error("signed transaction differs from the one signed over");
  }
  return { arkTx: b64(built.arkTx), checkpoints: built.checkpoints.map(b64) };
}

export async function submit(world: World, request: Request): Promise<Sent> {
  const res = await world.operator.submitTx(request.arkTx, request.checkpoints);
  assertSubmittedArkTxid(res, fromB64(request.arkTx), "operator");
  await world.operator.finalizeTx(res.arkTxid, [...res.signedCheckpointTxs]);
  return { arkTxid: res.arkTxid, finalArkTx: res.finalArkTx, request };
}

export const spend = async (world: World, legs: readonly Leg[], spec: Spec) => submit(world, await build(world, legs, spec));

export interface ProofLeg {
  readonly coin: Pick<Coin, "txid" | "vout" | "value" | "assets">;
  readonly contract: Contract;
  readonly fn: string;
  readonly signer?: Signer;
  readonly witness?: readonly Uint8Array[];
}

/** A register proof built by hand: input 0 is the message, coin k is input k+1 and renews to output k. */
export async function buildProof(world: World, legs: readonly ProofLeg[], packets: Readonly<Record<number, Uint8Array>> = {}) {
  const fns = legs.map((l) => leafOf(l.contract, l.fn));
  const inputs = await Promise.all(legs.map(async (l, k) => {
    const [vc] = (await world.indexer.getVtxos({ outpoints: [{ txid: l.coin.txid, vout: l.coin.vout }] })).vtxos;
    const fn = fns[k]!;
    const tweaks = l.contract.vtxoScript.operatorKeyTweaks(fn);
    return { ...vc, tapTree: l.contract.tapTree, forfeitTapLeafScript: fn.tapLeafScript, proofTapLeafScript: fn.tapLeafScript, ...(tweaks.length ? { operatorKeyTweaks: tweaks } : {}) };
  }));
  const coins = await withPrevTxs(inputs as never[], world.indexer);
  const session = TreeSignerSession.random();
  const sessionKey = hex.encode(await session.getPublicKey());
  const message: Proof.RegisterMessage = { type: "register", onchain_output_indexes: [], valid_at: 0, expire_at: 0, cosigners_public_keys: [sessionKey] };
  const groups = new Map<string, { ins: [number, bigint][]; outs: [number, bigint][] }>();
  legs.forEach((l, k) => l.coin.assets.forEach(({ assetId, amount }) => {
    const g = groups.get(assetId) ?? { ins: [], outs: [] };
    g.ins.push([k + 1, BigInt(amount)]);
    g.outs.push([k, BigInt(amount)]);
    groups.set(assetId, g);
  }));
  const ap = groups.size ? [asset.Packet.create([...groups].map(([id, g]) => asset.AssetGroup.create(
    asset.AssetId.fromString(id), null, g.ins.map(([v, a]) => asset.AssetInput.create(v, a)), g.outs.map(([v, a]) => asset.AssetOutput.create(v, a)), [])))] : [];
  const outputs = legs.map((l) => ({ script: l.contract.pkScript, amount: BigInt(l.coin.value) }));
  const extra = Object.entries(packets).map(([t, b]) => ({ type: () => Number(t), serialize: () => b }));
  const make = (wit: (k: number) => Uint8Array) => {
    const emu = EmulatorPacket.create(legs.map((_, k) => ({ vin: k + 1, script: fns[k]!.arkadeScript!, witness: wit(k) })));
    return Proof.create(message, coins as never, [...outputs, Extension.create([...ap, emu, ...extra] as ExtensionPacket[]).txOut()]);
  };
  const blank = make(() => new Uint8Array(0));
  const sigs = await Promise.all(legs.map((l, k) => l.signer?.(arkadeSighash(blank, k + 1, leafScript(l.contract, l.fn)))));
  const tx = make((k) => {
    const sig = sigs[k];
    return RawWitness.encode(sig ? [sig] : [...(legs[k]!.witness ?? [])]);
  });
  return {
    proof: base64.encode(tx.toPSBT()), message, coins, fns, session, sessionKey,
    recipients: legs.map((l) => ({ address: l.contract.address, amount: l.coin.value })),
    outpoints: legs.map((l) => `${l.coin.txid}:${l.coin.vout}`),
  };
}

export const register = async (world: World, legs: readonly ProofLeg[], packets?: Readonly<Record<number, Uint8Array>>) => {
  const p = await buildProof(world, legs, packets);
  return world.operator.registerIntent({ proof: p.proof, message: p.message });
};

export interface BatchResult {
  readonly intentId: string;
  readonly commitmentTxid?: string;
  readonly error?: string;
  readonly events: { type: string; t: string }[];
}

const BATCH_TIMEOUT_MS = 120_000;

/** Registers the proof and drives the batch to a commitment, or reports why it did not finish. */
export async function renewInBatch(world: World, legs: readonly ProofLeg[], packets?: Readonly<Record<number, Uint8Array>>): Promise<BatchResult> {
  const p = await buildProof(world, legs, packets);
  const op = world.operator;
  const abort = new AbortController();
  const events = Batch.prime(op.getEventStream(abort.signal, [p.sessionKey, ...p.outpoints]));
  let intentId: string;
  try {
    intentId = await op.registerIntent({ proof: p.proof, message: p.message });
  } catch (e) {
    abort.abort();
    throw e;
  }
  const seen: { type: string; t: string }[] = [];
  const inputs = p.coins.map((c, k) => ({ ...(c as object), arkadeScriptBytes: p.fns[k]!.arkadeScript! }));
  const handler = arkade.createArkadeBatchHandler(intentId, inputs as never, undefined, p.proof, p.message, p.session, op, undefined, world.client.network, p.recipients);
  const outcome = Batch.join(events, handler, {
    abortController: abort,
    eventCallback: async (e: SettlementEvent) => {
      if (e.type !== "tree_tx" && e.type !== "tree_signature") seen.push({ type: e.type, t: new Date().toISOString() });
    },
  }).then((commitmentTxid) => ({ commitmentTxid }), (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ error: string }>((r) => { timer = setTimeout(() => r({ error: `timeout ${BATCH_TIMEOUT_MS} ms` }), BATCH_TIMEOUT_MS); });
  const r = await Promise.race([outcome, timeout]);
  clearTimeout(timer);
  abort.abort();
  return { intentId, events: seen, ...r };
}
