import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { State, encode, type RecordData } from "@arkade/packet-state";
import * as K from "../../src/world/kernel.ts";

const out = new URL("./testdata/attest-retire.json", import.meta.url);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sha = (s: string) => new Uint8Array(createHash("sha256").update(s).digest());

export interface AttestRetireBase {
  readonly worldId: Uint8Array;
  readonly serial: bigint;
  readonly ownerPriv: Uint8Array;
  readonly payout: Uint8Array;
  readonly idle: RecordData;
  readonly notAfter: bigint;
}

/** Writes testdata/attest-retire.json: attest's and retire's digests and signatures, and attest's next state. */
export function writeAttestRetireFixture(check: boolean, b: AttestRetireBase) {
  const target = { worldId: b.worldId, serial: b.serial, seq: b.idle.seq as bigint, notAfter: b.notAfter };
  const signed = (digest: Uint8Array) => ({ digest: hex(digest), sig: hex(schnorr.sign(digest, b.ownerPriv, new Uint8Array(32))) });
  const readerHash = sha("vm-fixture/reader"), destination = sha("vm-fixture/immigrate");
  const reader = { txid: sha("vm-fixture/reader-coin"), vout: 2n };
  const fixture = {
    notAfter: Number(b.notAfter),
    payout: hex(b.payout),
    attest: {
      readerHash: hex(readerHash), reader: { txid: hex(reader.txid), vout: Number(reader.vout) },
      ...signed(K.attestDigest({ ...target, readerHash, reader })), state: hex(encode(State, K.attested(b.idle))),
    },
    retire: signed(K.retireDigest({ ...target, destination: new Uint8Array(32), payout: b.payout })),
    migrate: { destination: hex(destination), ...signed(K.retireDigest({ ...target, destination, payout: b.payout })) },
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/attest-retire.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/attest-retire.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/attest-retire.json");
  }
}
