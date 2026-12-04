import { useEffect, useState, type FormEvent } from "react";
import { ArkAddress, ArkNote } from "@arkade-os/sdk";
import { encodeDestination } from "../../world/card.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useSnapshot } from "../state.ts";

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<string | null>(null);
  const copy = () => navigator.clipboard.writeText(text).then(() => "Copied", () => "Select and copy").then((s) => {
    setDone(s);
    setTimeout(() => setDone(null), 1400);
  });
  return (
    <>
      <button type="button" className="btn sm" onClick={() => void copy()} aria-label={label}>{done ?? "Copy"}</button>
      <span className="sr-only" role="status">{done}</span>
    </>
  );
}

/** Runs one wallet action at a time and reports its outcome in words. */
function useAction(failed: string) {
  const [state, setState] = useState<{ busy: boolean; ok?: string; error?: string }>({ busy: false });
  const run = async (fn: () => Promise<string>) => {
    setState({ busy: true });
    try {
      setState({ busy: false, ok: await fn() });
    } catch (e) {
      setState({ busy: false, error: plain(failed, e) });
    }
  };
  const refuse = (error: string) => setState({ busy: false, error });
  return [state, run, refuse] as const;
}

const parses = (fn: () => unknown) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};

function Outcome({ ok, error }: { ok?: string | undefined; error?: string | undefined }) {
  if (error) return <p className="status-line" role="alert"><span className="dot bad" />{error}</p>;
  if (ok) return <p className="status-line" role="status"><span className="dot ok" />{ok}</p>;
  return null;
}

export function WalletPage() {
  const game = useGame();
  const snap = useSnapshot(game);
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [phraseShown, setPhraseShown] = useState(false);
  const [redeem, runRedeem, refuseRedeem] = useAction("The note was not redeemed");
  const [send, runSend, refuseSend] = useAction("The sats were not sent");
  const [recover, runRecover] = useAction("The sats were not recovered");
  const code = encodeDestination(game.dest);
  const mainnet = game.world.manifest.network === "bitcoin";

  useEffect(() => { void game.player.wallet.getAddress().then(setAddress); }, [game]);

  const onRedeem = (e: FormEvent) => {
    e.preventDefault();
    if (!parses(() => ArkNote.fromString(note.trim()))) return refuseRedeem("This is not a note. Check that you copied all of it.");
    void runRedeem(async () => {
      await game.redeem(note);
      setNote("");
      return "Note redeemed. The sats are in your balance.";
    });
  };
  const onSend = (e: FormEvent) => {
    e.preventDefault();
    const sats = Number(amount);
    if (!parses(() => ArkAddress.decode(to.trim()))) return refuseSend("This is not an Arkade address.");
    if (!Number.isInteger(sats) || sats <= 0) return refuseSend("Enter a whole number of sats.");
    if (snap.balance !== null && sats > snap.balance) return refuseSend("Your balance does not cover it.");
    void runSend(async () => {
      const txid = await game.send(to, sats);
      setTo("");
      setAmount("");
      return `Sent. Transaction ${txid.slice(0, 12)}…`;
    });
  };

  return (
    <>
      <header className="page-head"><h1>Wallet</h1></header>
      <div className="grid two">
        <section className="card">
          <h2 className="hud">Available</h2>
          <p className="big mono" data-testid="balance">{snap.balance === null ? "…" : sats(snap.balance)}</p>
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
          <h2 className="hud">Your Arkade address</h2>
          <div className="addr-box"><span className="addr mono">{address || "…"}</span>{address && <Copy text={address} label="Copy address" />}</div>
        </section>

        <section className="card">
          <h2 className="hud">Your hero code</h2>
          <p className="muted">Give this code to someone who wants to send you a hero.</p>
          <div className="addr-box"><span className="addr mono" data-testid="hero-code">{code}</span><Copy text={code} label="Copy hero code" /></div>
        </section>

        {!mainnet && (
          <section className="card">
            <h2 className="hud">Redeem a note</h2>
            <form className="form" onSubmit={onRedeem}>
              <label className="field"><span>Note</span>
                <input className="wallet-input" autoComplete="off" spellCheck={false} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="btn-row"><button type="submit" className="btn primary" disabled={redeem.busy || !note.trim()}>{redeem.busy ? "Redeeming…" : "Redeem"}</button></div>
              <Outcome ok={redeem.ok} error={redeem.error} />
            </form>
          </section>
        )}

        <section className="card">
          <h2 className="hud">Send sats</h2>
          <form className="form" onSubmit={onSend}>
            <label className="field"><span>Arkade address</span>
              <input className="wallet-input" autoComplete="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <label className="field"><span>Amount in sats</span>
              <input className="wallet-input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <div className="btn-row"><button type="submit" className="btn" disabled={send.busy || !to.trim() || !amount}>{send.busy ? "Sending…" : "Send"}</button></div>
            <Outcome ok={send.ok} error={send.error} />
          </form>
        </section>

        <section className="card">
          <h2 className="hud">Recovery phrase</h2>
          {phraseShown
            ? <p className="mono phrase">{game.player.phrase}</p>
            : <p className="muted">Anyone who sees it can take your heroes and sats.</p>}
          <div className="btn-row">
            <button type="button" className="btn ghost" onClick={() => setPhraseShown((v) => !v)}>{phraseShown ? "Hide phrase" : "Reveal phrase"}</button>
          </div>
        </section>
      </div>
    </>
  );
}
