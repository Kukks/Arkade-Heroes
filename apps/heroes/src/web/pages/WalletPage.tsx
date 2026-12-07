import { Suspense, lazy, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArkNote } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { encodeDestination, type Destination } from "../../world/card.ts";
import { handleMethod, publishHandle, resolveHandle } from "../../world/handles.ts";
import type { LightningQuote } from "../../world/lightning.ts";
import type { Game } from "../game.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useSnapshot } from "../state.ts";
import { addressOf, arkadeExplorer, assetLabel, keyTail, lightningEnabled, lookupError, pinCheck, pinKey, pinnedSolver, pins, renewalLine, walletAssets, type Renewal } from "../wallet.ts";
import "../ui/SignSheet.css";
import { Copy, WalletReceive, type ReceiveState } from "./WalletReceive.tsx";
import { WalletSendForm } from "./WalletSend.tsx";
import { walletDestination } from "./wallet-destination.ts";
import "./WalletPage.css";

export { Copy } from "./WalletReceive.tsx";

const DIRECTORY: string | undefined = import.meta.env.VITE_LNURL;
const SOLVER = pinnedSolver(import.meta.env);
const EXPLORER = arkadeExplorer(import.meta.env.VITE_EXPLORER);
const loadLightning = () => import("../panels/Lightning.tsx");
const LightningRecovery = lazy(loadLightning);
const LightningInvoiceReceive = lazy(async () => ({ default: (await loadLightning()).LightningInvoiceReceive }));

const receiveInFlight = new WeakMap<Game, Promise<string>>();

function receiveAddress(game: Game, directory: string, preferred: string | undefined) {
  const pending = receiveInFlight.get(game);
  if (pending) return pending;
  const claim = publishHandle({ baseUrl: directory }, game.player.wallet, game.world, game.dest, preferred)
    .finally(() => receiveInFlight.delete(game));
  receiveInFlight.set(game, claim);
  return claim;
}

type Said = { readonly ok?: string | undefined; readonly error?: string | undefined; readonly wait?: string | undefined };

/** Runs one wallet action at a time and reports its outcome in words. */
export function useAction(failed: string) {
  const [state, setState] = useState<Said & { readonly busy: boolean }>({ busy: false });
  const run = async (fn: () => Promise<string | Said>) => {
    setState({ busy: true });
    try {
      const r = await fn();
      setState({ busy: false, ...(typeof r === "string" ? { ok: r } : r) });
    } catch (e) {
      setState({ busy: false, error: plain(failed, e) });
    }
  };
  const say = (s: Said) => setState({ busy: false, ...s });
  const refuse = (error: string) => say({ error });
  return [state, run, refuse, say] as const;
}

const parses = (fn: () => unknown) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};

export function Outcome({ ok, error, wait }: Said) {
  if (error) return <p className="status-line" role="alert"><span className="dot bad" />{error}</p>;
  if (wait) return <p className="status-line" role="status"><span className="dot wait" />{wait}</p>;
  if (ok) return <p className="status-line" role="status"><span className="dot ok" />{ok}</p>;
  return null;
}

interface PaySheetProps {
  readonly title: string;
  readonly lines: readonly ReactNode[];
  readonly action: string;
  readonly doing: string;
  readonly failed: string;
  readonly children?: ReactNode;
  readonly onConfirm: () => Promise<void>;
  readonly onCancel: () => void;
}

/** SignSheet's twin for spends the SDK signs with the wallet's key: there is no kernel digest, only what leaves the wallet. */
export function PaySheet({ title, lines, action, doing, failed, children, onConfirm, onCancel }: PaySheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(plain(failed, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <h2 id={id}>{title}</h2>
      <ul className="allows">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {children}
      {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
      <div className="btn-row">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void confirm()}>{busy ? doing : action}</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </dialog>
  );
}

function Assets() {
  const game = useGame();
  const { balance } = useSnapshot(game);
  const [assets, setAssets] = useState<Map<string, bigint> | string | null>(null);

  useEffect(() => {
    let live = true;
    void walletAssets(game.world, game.player.wallet).then(
      (totals) => { if (live) setAssets(totals); },
      (e: unknown) => { if (live) setAssets(plain("Could not read your assets", e)); });
    return () => { live = false; };
  }, [game, balance]);

  return (
    <section className="wallet-assets">
      <h2>Assets</h2>
      {assets === null ? <p className="muted" role="status">Reading assets…</p>
        : typeof assets === "string" ? <Outcome error={assets} />
        : assets.size === 0 ? <p className="muted">No assets yet.</p>
        : (
          <div className="kv" data-testid="assets">
            {[...assets].map(([id, n]) => <div key={id}><span>{assetLabel(game.world, id)}</span><b className="mono">{n.toLocaleString("en-US")}</b></div>)}
          </div>
        )}
    </section>
  );
}

function Handle({ directory, ready, handle, onClaimed }: {
  directory: string;
  ready: boolean;
  handle: string | null;
  onClaimed: (address: string) => void;
}) {
  const game = useGame();
  const [name, setName] = useState("");
  const [claim, runClaim] = useAction("The name was not claimed");

  const onClaim = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || claim.busy || !name.trim()) return;
    void runClaim(async () => {
      const h = await publishHandle({ baseUrl: directory }, game.player.wallet, game.world, name.trim().toLowerCase(), game.dest);
      onClaimed(h);
      return "Claimed. Anyone can send you sats and heroes at this address.";
    });
  };

  if (handle && !claim.ok) return null;
  return (
    <section>
      <h2>Hero handle</h2>
      {!handle && (
        <form className="form wallet-handle" onSubmit={onClaim}>
          <label className="field"><span>Name</span>
            <input className="wallet-input" autoComplete="off" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="btn-row"><button type="submit" className="btn" disabled={!ready || claim.busy || !name.trim()}>{claim.busy ? "Claiming…" : "Claim this name"}</button></div>
        </form>
      )}
      <Outcome {...claim} />
    </section>
  );
}

interface HandleSend { readonly handle: string; readonly destination: Destination; readonly line: string; readonly address: string; readonly sats: number }

export function WalletPage() {
  const game = useGame();
  const snap = useSnapshot(game);
  const [address, setAddress] = useState("");
  const [receive, setReceive] = useState<ReceiveState | undefined>(DIRECTORY ? { kind: "loading" } : undefined);
  const [receiveAttempt, retryReceive] = useState(0);
  const [handle, setHandle] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<Renewal | undefined>(undefined);
  const [note, setNote] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [toHandle, setToHandle] = useState<HandleSend | null>(null);
  const [quote, setQuote] = useState<LightningQuote | null>(null);
  const [phraseShown, setPhraseShown] = useState(false);
  const [redeem, runRedeem, refuseRedeem] = useAction("The note was not redeemed");
  const [send, runSend, refuseSend, saySend] = useAction("The sats were not sent");
  const [recover, runRecover] = useAction("The sats were not recovered");
  const code = encodeDestination(game.dest);
  const mainnet = game.world.manifest.network === "bitcoin";
  const lightning = lightningEnabled(game.world.manifest.network, SOLVER);
  const sending = send.busy || send.wait !== undefined;
  const previousHandleKey = `heroes.handle.${handleMethod(game.world.worldId)}.${DIRECTORY}`;
  const handleKey = `${previousHandleKey}.${hex.encode(game.player.key)}`;

  useEffect(() => {
    if (!DIRECTORY) return;
    let live = true;
    const preferred = localStorage.getItem(handleKey) ?? localStorage.getItem(previousHandleKey) ?? undefined;
    setReceive({ kind: "loading" });
    void receiveAddress(game, DIRECTORY, preferred).then((address) => {
      if (!live) return;
      setHandle(preferred === address ? address : null);
      setReceive({ kind: "ready", address });
    }, (e: unknown) => {
      if (live) setReceive({ kind: "failed", error: plain("Could not get your Lightning address", e) });
    });
    return () => { live = false; };
  }, [game, handleKey, previousHandleKey, receiveAttempt]);

  useEffect(() => {
    void game.player.wallet.getAddress().then(setAddress);
    // A registration moves the address to the executor's twin, so it is read again once the registration settles.
    void game.player.renewal.then(async (r) => {
      setAddress(await game.player.wallet.getAddress());
      setRenewal(r);
    });
  }, [game]);

  const onRedeem = (e: FormEvent) => {
    e.preventDefault();
    if (!parses(() => ArkNote.fromString(note.trim()))) return refuseRedeem("This is not a note. Check that you copied all of it.");
    void runRedeem(async () => {
      await game.redeem(note);
      setNote("");
      return "Note redeemed. The sats are in your balance.";
    });
  };
  const onSend = () => {
    if (sending || toHandle || quote) return;
    const destination = walletDestination(to, lightning);
    if (destination.kind === "empty") return;
    if (destination.kind === "invalid") return refuseSend(destination.error);
    if (destination.kind === "invoice") {
      void runSend(async () => {
        try {
          const { quoteWalletLightning } = await loadLightning();
          setQuote(await quoteWalletLightning(game, SOLVER, destination.value));
          return {};
        } catch (e) {
          return { error: plain("Could not get the fee for this invoice", e) };
        }
      });
      return;
    }

    const sats = Number(amount);
    if (!Number.isSafeInteger(sats) || sats <= 0) return refuseSend("Enter a whole number of sats.");
    if (snap.balance !== null && sats > snap.balance) return refuseSend("Your balance does not cover it.");
    void runSend(async () => {
      if (destination.kind === "arkade") {
        const txid = await game.send(destination.value, sats);
        setTo("");
        setAmount("");
        return `Sent. Transaction ${txid.slice(0, 12)}…`;
      }
      const r = await resolveHandle(game.world, destination.value, pins).catch((err: unknown) => lookupError(destination.value, err));
      if (typeof r === "string") return { error: r };
      const pin = pinCheck(r);
      if ("blocked" in pin) return { error: pin.blocked };
      setToHandle({ handle: r.handle, destination: r.destination, line: pin.line, address: addressOf(game.world, r.destination.program), sats });
      return {};
    });
  };
  const payInvoice = async (q: LightningQuote) => {
    const { swapFailed } = await loadLightning();
    const p = await q.accept();
    setQuote(null);
    setTo("");
    setAmount("");
    saySend({ wait: `Paying ${sats(q.amount)}…` });
    void p.settled.then(
      () => { saySend({ ok: `Paid. ${sats(q.total)} left your wallet.` }); void game.refresh(); },
      (err: unknown) => saySend({ error: swapFailed("The payment did not go through", err) }));
  };
  const sendToHandle = async (s: HandleSend) => {
    pinKey(s);
    const txid = await game.send(s.address, s.sats);
    setToHandle(null);
    setTo("");
    setAmount("");
    saySend({ ok: `Sent ${sats(s.sats)} to ${s.handle}. Transaction ${txid.slice(0, 12)}…` });
  };

  return (
    <div className="wallet-page">
      <header className="wallet-head">
        <h1>Wallet</h1>
      </header>
      <div className="wallet-balance">
        <div>
          <p className="muted">Available</p>
          <p className="wallet-amount mono" data-testid="balance">{snap.balance === null ? "…" : sats(snap.balance)}</p>
        </div>
        <div className="wallet-renewal">
          {snap.recoverable > 0 && (
            <div className="addr-box">
              <span className="mono" data-testid="recoverable">{sats(snap.recoverable)} recoverable</span>
              <button type="button" className="btn sm" disabled={recover.busy}
                onClick={() => void runRecover(async () => { await game.recover(); return "Recovered. The sats are in your balance."; })}>
                {recover.busy ? "Recovering…" : "Recover"}
              </button>
            </div>
          )}
          <Outcome ok={recover.ok} error={recover.error} />
          <p className="muted" data-testid="renewal">{renewalLine(renewal)}</p>
          {EXPLORER && <a href={EXPLORER} target="_blank" rel="noopener">Open Arkade Explorer</a>}
        </div>
      </div>

      <div className="wallet-transfers">
        <section className="wallet-receive" aria-labelledby="wallet-receive-title">
          <h2 id="wallet-receive-title">Receive</h2>
          <WalletReceive state={receive} arkadeAddress={address} onRetry={() => retryReceive((n) => n + 1)}
            preferred={handle ? { address: handle, keyTail: keyTail(game.player.key) } : undefined}
            invoice={lightning ? <Suspense fallback={<p className="muted" role="status">Loading invoices…</p>}>
              <LightningInvoiceReceive solver={SOLVER} />
            </Suspense> : undefined} />
        </section>

        <section className="wallet-send" aria-labelledby="wallet-send-title">
          <h2 id="wallet-send-title">Send sats</h2>
          <WalletSendForm destination={to} amount={amount} lightning={lightning} busy={sending}
            onDestination={setTo} onAmount={setAmount} onSubmit={onSend}>
            <Outcome {...send} />
          </WalletSendForm>
        </section>
      </div>

      {lightning && <Suspense fallback={null}><LightningRecovery solver={SOLVER} /></Suspense>}

      <div className="wallet-tools">
        <Assets />
        {DIRECTORY && <Handle directory={DIRECTORY} ready={receive?.kind === "ready"} handle={handle} onClaimed={(address) => {
          setHandle(address);
          localStorage.setItem(handleKey, address);
        }} />}
        <section>
          <h2>Your hero code</h2>
          <p className="muted">Share this code to receive a hero.</p>
          <div className="addr-box"><span className="addr mono" data-testid="hero-code">{code}</span><Copy text={code} label="Copy hero code" /></div>
        </section>
        {!mainnet && (
          <section>
            <h2>Redeem a note</h2>
            <form className="form wallet-note" onSubmit={onRedeem}>
              <label className="field"><span>Note</span>
                <input className="wallet-input" autoComplete="off" spellCheck={false} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <button type="submit" className="btn" disabled={redeem.busy || !note.trim()}>{redeem.busy ? "Redeeming…" : "Redeem"}</button>
              <Outcome ok={redeem.ok} error={redeem.error} />
            </form>
          </section>
        )}
        <section className="wallet-backup">
          <h2>Recovery phrase</h2>
          <p className="muted">Anyone who sees it can take your heroes and sats.</p>
          {phraseShown && <p className="mono phrase">{game.player.phrase}</p>}
          <div className="btn-row">
            <button type="button" className="btn ghost" onClick={() => setPhraseShown((v) => !v)}>{phraseShown ? "Hide phrase" : "Reveal phrase"}</button>
          </div>
        </section>
      </div>
      {toHandle && (
        <PaySheet title={`Send ${sats(toHandle.sats)} to ${toHandle.handle}`} action={`Send ${sats(toHandle.sats)}`} doing="Sending…" failed="The sats were not sent"
          lines={[toHandle.line, "Once sent, you cannot undo it."]} onConfirm={() => sendToHandle(toHandle)} onCancel={() => setToHandle(null)}>
          <p className="digest mono" data-testid="sheet-address">To {toHandle.address}</p>
        </PaySheet>
      )}
      {quote && (
        <PaySheet title={`Pay ${sats(quote.amount)} over Lightning`} action={`Pay ${sats(quote.total)}`} doing="Paying…" failed="The invoice was not paid"
          lines={[`${sats(quote.amount)} + fee ${sats(quote.fee)} = ${sats(quote.total)} leaves your wallet.`, "Once paid, you cannot undo it."]}
          onConfirm={() => payInvoice(quote)} onCancel={() => setQuote(null)}>
          {quote.solver && <p className="muted">Quote from {quote.solver}.</p>}
        </PaySheet>
      )}
    </div>
  );
}
