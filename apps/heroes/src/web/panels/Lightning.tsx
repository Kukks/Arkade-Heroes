import { useEffect, useState, type FormEvent } from "react";
import { IndexedDbAssetSwapRepository, SwapPaymentFailedError, type Swap, type SwapClient } from "@arkade-os/swap";
import { lightningClient, quoteLightning, receiveLightning, type LightningQuote, type PinnedSolver } from "../../world/lightning.ts";
import type { Game } from "../game.ts";
import { Copy, Outcome, PaySheet, useAction } from "../pages/WalletPage.tsx";
import { plain } from "../plain.ts";
import { sats, useGame } from "../state.ts";

const clients = new WeakMap<Game, SwapClient>();

/** One client per open wallet, so the swaps it stored are still driven after the player leaves this page. */
function swapClient(game: Game, solver: PinnedSolver | undefined): SwapClient {
  const c = clients.get(game) ?? lightningClient(game.player.wallet, new IndexedDbAssetSwapRepository(), solver);
  clients.set(game, c);
  return c;
}

function swapFailed(sentence: string, e: unknown): string {
  const outcome = e instanceof SwapPaymentFailedError ? e.outcome : undefined;
  if (outcome === "needs_recovery") return `${sentence}. Recover the sats below.`;
  if (outcome === "refunding" || outcome === "refunded" || outcome === "cancelled") return `${sentence}. The sats come back to your wallet.`;
  return plain(sentence, e);
}

function ReceiveLightning({ client }: { client: SwapClient }) {
  const game = useGame();
  const [amount, setAmount] = useState("");
  const [invoice, setInvoice] = useState<{ bolt11: string; solver: string | undefined } | null>(null);
  const [state, run, refuse, say] = useAction("Could not create an invoice");

  const onCreate = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isInteger(n) || n <= 0) return refuse("Enter a whole number of sats.");
    void run(async () => {
      const r = await receiveLightning(client, BigInt(n));
      setInvoice({ bolt11: r.invoice, solver: r.swap.market.kind === "card" ? r.swap.market.solver : undefined });
      void r.settled.then(
        () => { say({ ok: `Received ${sats(n)}.` }); void game.refresh(); },
        (err: unknown) => say({ error: swapFailed("The invoice was not paid", err) }));
      return { wait: `Waiting for the payment. The payer pays ${sats(BigInt(n) + r.fee)}: ${sats(n)} for you and a fee of ${sats(r.fee)}.` };
    });
  };

  return (
    <section className="card">
      <h2 className="hud">Receive over Lightning</h2>
      <form className="form" onSubmit={onCreate}>
        <label className="field"><span>Sats to receive</span>
          <input className="wallet-input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <div className="btn-row"><button type="submit" className="btn" disabled={state.busy || !amount}>{state.busy ? "Creating…" : "Create invoice"}</button></div>
      </form>
      {invoice && (
        <>
          <div className="addr-box"><span className="addr mono" data-testid="invoice">{invoice.bolt11}</span><Copy text={invoice.bolt11} label="Copy invoice" /></div>
          {invoice.solver && <p className="muted">Invoice from {invoice.solver}.</p>}
          <div className="btn-row"><a className="btn sm ghost" href={`lightning:${invoice.bolt11}`}>Open in a Lightning wallet</a></div>
        </>
      )}
      <Outcome {...state} />
    </section>
  );
}

function PayLightning({ client }: { client: SwapClient }) {
  const game = useGame();
  const [bolt11, setBolt11] = useState("");
  const [quote, setQuote] = useState<LightningQuote | null>(null);
  const [state, run, refuse, say] = useAction("Could not get the fee for this invoice");

  const onCheck = (e: FormEvent) => {
    e.preventDefault();
    if (!/^ln/i.test(bolt11.trim())) return refuse("This is not a Lightning invoice.");
    void run(async () => {
      setQuote(await quoteLightning(client, bolt11));
      return {};
    });
  };
  const pay = async (q: LightningQuote) => {
    const p = await q.accept();
    setQuote(null);
    setBolt11("");
    say({ wait: `Paying ${sats(q.amount)}…` });
    void p.settled.then(
      () => { say({ ok: `Paid. ${sats(q.total)} left your wallet.` }); void game.refresh(); },
      (err: unknown) => say({ error: swapFailed("The payment did not go through", err) }));
  };

  return (
    <section className="card">
      <h2 className="hud">Pay a Lightning invoice</h2>
      <form className="form" onSubmit={onCheck}>
        <label className="field"><span>Lightning invoice</span>
          <textarea className="wallet-input" rows={3} autoComplete="off" spellCheck={false} value={bolt11} onChange={(e) => setBolt11(e.target.value)} />
        </label>
        <div className="btn-row"><button type="submit" className="btn" disabled={state.busy || !bolt11.trim()}>{state.busy ? "Getting the fee…" : "Check invoice"}</button></div>
      </form>
      <Outcome {...state} />
      {quote && (
        <PaySheet title={`Pay ${sats(quote.amount)} over Lightning`} action={`Pay ${sats(quote.total)}`} doing="Paying…" failed="The invoice was not paid"
          lines={[`${sats(quote.amount)} + fee ${sats(quote.fee)} = ${sats(quote.total)} leaves your wallet.`, "Once paid, you cannot undo it."]}
          onConfirm={() => pay(quote)} onCancel={() => setQuote(null)}>
          {quote.solver && <p className="muted">Quote from {quote.solver}.</p>}
        </PaySheet>
      )}
    </section>
  );
}

function SwapsToRecover({ client }: { client: SwapClient }) {
  const game = useGame();
  const [stuck, setStuck] = useState<readonly Swap[]>([]);
  const [state, run] = useAction("The sats were not recovered");

  useEffect(() => client.onUpdate(({ swap, outcome }) =>
    setStuck((s) => [...s.filter((x) => x.id !== swap.id), ...(outcome === "needs_recovery" ? [swap] : [])])), [client]);

  if (!stuck.length && !state.ok && !state.error) return null;
  return (
    <section className="card">
      <h2 className="hud">Lightning payments to recover</h2>
      <div className="kv">
        {stuck.map((s) => (
          <div key={s.id}>
            <span>{sats(s.take.amount)}</span>
            <button type="button" className="btn sm" disabled={state.busy}
              onClick={() => void run(async () => { await client.recover(s.id); await game.refresh(); return "Recovered. The sats are in your balance."; })}>
              Recover payment
            </button>
          </div>
        ))}
      </div>
      <Outcome {...state} />
    </section>
  );
}

export default function Lightning({ solver }: { solver: PinnedSolver | undefined }) {
  const client = swapClient(useGame(), solver);
  return (
    <>
      <ReceiveLightning client={client} />
      <PayLightning client={client} />
      <SwapsToRecover client={client} />
    </>
  );
}
