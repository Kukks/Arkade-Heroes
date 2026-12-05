import type { IWallet } from "@arkade-os/sdk";
import {
  SwapPaymentFailedError, createSwapClient, isTerminalStatus, paymentStatusOf,
  type AssetSwapRepository, type DiscoveryConfig, type Swap, type SwapClient,
} from "@arkade-os/swap";
import { attesting } from "@arkade-os/swap/advanced";
import { httpTransport } from "@arkade-os/swap/protocol";

/** A solver's signed card, as its `card` command prints it. */
export interface SolverCard {
  readonly name: string;
  readonly discovery_pubkey: string;
  readonly transports: object;
  readonly markets: readonly object[];
}

/** Deployment configuration, never part of a world. */
export interface PinnedSolver {
  readonly url: string;
  readonly card: SolverCard;
}

export interface LightningSwap {
  readonly swap: Swap;
  readonly fee: bigint;
  /** Resolves once the swap settles; rejects on any outcome the swap package counts as failed. */
  readonly settled: Promise<Swap>;
}

type Market = NonNullable<DiscoveryConfig["snapshot"]>[number];

/** Without a pinned solver the network's registry chooses one. */
export function lightningClient(wallet: IWallet, repository: AssetSwapRepository, solver?: PinnedSolver): SwapClient {
  if (!solver) return createSwapClient({ wallet, repository });
  const { card, url } = solver;
  // A snapshot resolves without the network; `localCards` are only read alongside a registry fetch.
  const snapshot = card.markets.map((m) => ({
    ...m, solver: card.name, discovery_pubkey: card.discovery_pubkey, transports: card.transports,
    source: `local:${card.name}`, sourceType: "local",
  }) as unknown as Market);
  return createSwapClient({
    wallet,
    repository,
    discovery: { snapshot },
    transportFor: () => attesting(httpTransport(url), card.discovery_pubkey),
  });
}

function settledSwap(client: SwapClient, id: string): Promise<Swap> {
  let off: (() => void) | undefined;
  let finished = false;
  const p = new Promise<Swap>((resolve, reject) => {
    off = client.onUpdate(({ swap, outcome }) => {
      const status = paymentStatusOf(outcome);
      if (finished || swap.id !== id || !isTerminalStatus(status)) return;
      finished = true;
      off?.();
      if (status === "settled") resolve(swap);
      else reject(new SwapPaymentFailedError("lightning", outcome, swap));
    });
  });
  if (finished) off?.();
  // Not a swallow: a failure before the caller awaits must not crash the process, and the caller still sees it.
  p.catch(() => {});
  return p;
}

/** An invoice for `sats` to arrive in the wallet; the payer is charged `sats` plus the fee. */
export async function receiveLightning(client: SwapClient, sats: bigint): Promise<LightningSwap & { readonly invoice: string }> {
  const swap = await client.receive({ via: "lightning", amount: sats });
  return { swap, invoice: swap.artifact.bolt11, fee: swap.fee.amount, settled: settledSwap(client, swap.id) };
}

export async function payLightning(client: SwapClient, bolt11: string): Promise<LightningSwap> {
  if (!/^ln/i.test(bolt11.trim())) throw new Error("not a Lightning invoice");
  const paid = await client.pay(bolt11);
  if (paid.kind !== "swap") throw new Error(`expected a swap, got a ${paid.kind}`);
  return { swap: paid.swap, fee: paid.swap.fee.amount, settled: settledSwap(client, paid.swap.id) };
}

export interface LightningQuote {
  readonly solver: string | undefined;
  /** What the invoice receives. */
  readonly amount: bigint;
  readonly fee: bigint;
  /** What leaves the wallet. */
  readonly total: bigint;
  /** Funds the swap on exactly these terms; the client never quotes again, so a stale quote throws. */
  accept(): Promise<LightningSwap>;
}

/** The solver's verified terms for paying `bolt11`, read as the swap package's own Lightning rail reads them; nothing moves before `accept`. */
export async function quoteLightning(client: SwapClient, bolt11: string): Promise<LightningQuote> {
  const to = bolt11.trim();
  if (!/^ln/i.test(to)) throw new Error("not a Lightning invoice");
  const quote = await client.quote({ to });
  const amount = quote.take.amount, fee = quote.fee.amount, total = quote.give.amount;
  if (total !== amount + fee) throw new Error(`the quote takes ${total} sat for ${amount} sat plus a fee of ${fee} sat`);
  return {
    amount, fee, total, solver: quote.market.kind === "card" ? quote.market.solver : undefined,
    accept: async () => {
      const swap = await client.accept(quote);
      return { swap, fee: swap.fee.amount, settled: settledSwap(client, swap.id) };
    },
  };
}
