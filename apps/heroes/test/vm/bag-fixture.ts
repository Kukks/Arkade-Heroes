import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { State, encode, type RecordData } from "@arkade/packet-state";
import * as K from "../../src/world/kernel.ts";
import type { PurseBase } from "./purse-fixture.ts";

const out = new URL("./testdata/bag.json", import.meta.url);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Writes testdata/bag.json: the stash and unstash digests, signatures and next states, over the VM table's bag asset. */
export function writeBagFixture(check: boolean, b: PurseBase) {
  const asset = { txid: new Uint8Array(createHash("sha256").update("vm-table/bag").digest()), gidx: 0n };
  const target = { worldId: b.worldId, serial: b.serial, seq: b.idle.seq as bigint, notAfter: b.notAfter, asset };
  const signed = (digest: Uint8Array, state: RecordData) => ({
    digest: hex(digest), sig: hex(schnorr.sign(digest, b.ownerPriv, new Uint8Array(32))), state: hex(encode(State, state)),
  });
  const stashed = 10n, unstashed = 4n;
  const fixture = {
    notAfter: Number(b.notAfter),
    asset: { txid: hex(asset.txid), gidx: Number(asset.gidx) },
    fund: { txid: hex(b.fund.txid), vout: Number(b.fund.vout) },
    stash: { amount: Number(stashed), ...signed(K.stashDigest({ ...target, amount: stashed, fund: b.fund }), K.stashed(b.idle)) },
    unstash: {
      amount: Number(unstashed), toProgram: hex(b.toProgram),
      ...signed(K.unstashDigest({ ...target, amount: unstashed, toProgram: b.toProgram }), K.unstashed(b.idle)),
    },
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/bag.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/bag.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/bag.json");
  }
}
