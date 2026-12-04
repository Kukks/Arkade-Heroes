import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { State, encode, type RecordData } from "@arkade/packet-state";
import * as K from "../../src/world/kernel.ts";

const out = new URL("./testdata/purse.json", import.meta.url);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export interface PurseBase {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
  readonly ownerPriv: Uint8Array;
  readonly toProgram: Uint8Array;
  readonly idle: RecordData;
  readonly t: bigint;
  readonly notAfter: bigint;
  readonly fund: K.Outpoint;
}

/** Writes testdata/purse.json: each owner-signed purse function's digest, signature and next state. */
export function writePurseFixture(check: boolean, b: PurseBase) {
  const target = { worldId: b.worldId, serial: b.serial, seq: b.idle.seq as bigint, notAfter: b.notAfter };
  const signed = (digest: Uint8Array, state: RecordData) => ({
    digest: hex(digest), sig: hex(schnorr.sign(digest, b.ownerPriv, new Uint8Array(32))), state: hex(encode(State, state)),
  });
  const amount = 2_000n, deposit = 7_000n, energy = 7n;
  const fixture = {
    notAfter: Number(b.notAfter),
    fund: { txid: hex(b.fund.txid), vout: Number(b.fund.vout) },
    withdraw: {
      amount: Number(amount), toProgram: hex(b.toProgram),
      ...signed(K.withdrawDigest({ ...target, amount, toProgram: b.toProgram }), K.withdrawn(b.idle)),
    },
    deposit: { amount: Number(deposit), ...signed(K.depositDigest({ ...target, amount: deposit, fund: b.fund }), K.deposited(b.idle)) },
    train: { t: Number(b.t), energy: Number(energy), ...signed(K.trainDigest({ ...target, energy }), K.trained(b.idle, b.t, energy)) },
    bump: signed(K.bumpDigest(target), K.bumped(b.idle)),
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/purse.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/purse.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/purse.json");
  }
}
