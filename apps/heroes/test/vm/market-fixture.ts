import { readFileSync, writeFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import * as K from "../../src/world/kernel.ts";

const out = new URL("./testdata/market.json", import.meta.url);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export interface MarketBase {
  readonly worldId: Uint8Array;
  readonly sheet: RecordData;
  readonly state: RecordData;
  readonly ownerPriv: Uint8Array;
  readonly buyer: { readonly pub: Uint8Array; readonly program: Uint8Array };
  readonly t: bigint;
  readonly notAfter: bigint;
}

/** Writes testdata/market.json: the owner's signed listing, the buyer's bid, and the records after the sale. */
export function writeMarketFixture(check: boolean, b: MarketBase) {
  const serial = b.sheet.serial as bigint;
  const price = 40_000n, maxPrice = 50_000n, bidNotAfter = b.t + 3_600n;
  const digest = K.listingDigest({ worldId: b.worldId, serial, epoch: b.state.epoch as bigint, price, notAfter: b.notAfter });
  const after = K.transferred(b.sheet, b.state, b.buyer.pub, b.buyer.program);
  const fixture = {
    price: Number(price),
    notAfter: Number(b.notAfter),
    digest: hex(digest),
    sig: hex(schnorr.sign(digest, b.ownerPriv, new Uint8Array(32))),
    bid: { maxPrice: Number(maxPrice), notAfter: Number(bidNotAfter), terms: hex(K.bidTerms(serial, maxPrice, bidNotAfter)) },
    next: { sheet: hex(encode(Sheet, after.sheet)), state: hex(encode(State, after.state)) },
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/market.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/market.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/market.json");
  }
}
