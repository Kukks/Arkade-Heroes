import { hex } from "@scure/base";
import { kindId } from "../../src/world/forge.ts";
import { itemTermsJson, NO_ASSET, type ItemTerms } from "../../src/world/items.ts";
import { CARRIER, serialOf } from "../../src/world/kernel.ts";
import type { GearSection } from "../../src/world/manifest.ts";
import { Market } from "../../src/web/pages/Market.tsx";
import type { BidRow, ItemRow, SaleRow } from "../../src/web/market.ts";

const notAfter = BigInt(Math.floor(Date.now() / 1000) + 3600);
const owner = new Uint8Array(32).fill(1);
const vendor = new Uint8Array(32).fill(2);
const pkScript = hex.decode(`5120${"10".repeat(32)}`);
const unavailable = async () => { throw new Error("Trading is disabled in this preview."); };

export const mockMarketDestination = { key: owner, program: owner, card: new Uint8Array(64) };
export const mockMarketClient = { contract: () => ({ pkScript }) };
export const mockMarketState = {
  subscribe: () => () => {},
  snapshot: {
    bids: [{
      id: "sample-bid", value: 2300n + CARRIER, status: "waiting", registered: true,
      terms: { serial: serialOf(0n, 19n), maxPrice: 2300n, notAfter, buyer: mockMarketDestination },
    }] satisfies BidRow[],
    offers: [] as ItemRow[],
    sales: [{ serial: serialOf(0n, 4n), price: 1800n }] satisfies SaleRow[],
    problem: null,
  },
  cancelPreparation: unavailable,
  sell: unavailable,
  bid: unavailable,
  offer: unavailable,
  fundTake: unavailable,
  fillTake: unavailable,
};

export function mockMarketFetch(url: URL, gear: GearSection, trophy: string): Response | undefined {
  switch (url.pathname) {
    case "/api/health": return Response.json({ ok: true });
    case "/api/listings": return Response.json({ listings: [] });
    case "/api/items": {
      const base = { makerKey: vendor, makerProgram: vendor, notAfter };
      const listings: ItemTerms[] = [
        { ...base, giveAsset: kindId(gear, 3), giveAmount: 1n, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: 1600n },
        { ...base, giveAsset: kindId(gear, 2), giveAmount: 1n, wantAsset: trophy, wantAmount: 4n, wantValue: CARRIER },
      ];
      return Response.json({ items: listings.map((listing, index) => ({
        terms: itemTermsJson(listing), txid: (index + 1).toString(16).padStart(64, "0"), vout: "0",
        value: String(CARRIER), script: hex.encode(pkScript), expiresAt: String(notAfter + 86_400n),
      })) });
    }
    default: return undefined;
  }
}

export function MockMarket({ route }: { route: string }) {
  return <Market route={route} />;
}
