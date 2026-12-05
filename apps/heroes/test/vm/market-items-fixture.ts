import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { asset } from "@arkade-os/sdk";
import { MAX_UNITS, NO_ASSET, fillSpec, itemTermsJson, mirror, type ItemTerms } from "../../src/world/items.ts";
import { CARRIER } from "../../src/world/kernel.ts";
import { assetArg } from "../../src/world/world.ts";

const out = new URL("./testdata/market-items.json", import.meta.url);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export interface Maker {
  readonly pub: Uint8Array;
  readonly program: Uint8Array;
}

/** Writes testdata/market-items.json: an ask, the page's mirror bid of it, the fill the page builds, and the constructor bytes of each asset. */
export function writeMarketItemsFixture(check: boolean, seller: Maker, buyer: Maker) {
  const item = asset.AssetId.create(createHash("sha256").update("vm-fixture/item").digest("hex"), 2).toString();
  const notAfter = 1_900_000_000n;
  const ask: ItemTerms = { giveAsset: item, giveAmount: 3n, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: 2_000n, makerKey: seller.pub, makerProgram: seller.program, notAfter };
  const bid = mirror(ask, CARRIER, { key: buyer.pub, program: buyer.program, notAfter: notAfter + 100n });
  const spec = fillSpec(ask, bid.terms);
  const arg = assetArg(item);
  const fixture = {
    assets: { [item]: { txid: hex(arg.txid), gidx: Number(arg.gidx) }, [NO_ASSET]: { txid: "00".repeat(32), gidx: 0 } },
    maxUnits: MAX_UNITS.toString(),
    ask: { terms: itemTermsJson(ask), value: Number(CARRIER) },
    bid: { terms: itemTermsJson(bid.terms), value: Number(bid.value) },
    outputs: spec.outputs.map((o, vout) => ({
      script: hex(o.script), value: Number(o.amount),
      assets: (spec.assets ?? []).flatMap((g) => g.outputs.filter((x) => x.vout === vout).map((x) => ({ assetId: g.assetId, amount: Number(x.amount) }))),
    })),
  };
  const text = JSON.stringify(fixture, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/market-items.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/market-items.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/market-items.json");
  }
}
