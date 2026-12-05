import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { hex } from "@scure/base";
import type { OrderEntry } from "../../world/orders.ts";
import type { Signer } from "../../world/tx.ts";
import { fightRule } from "../duels.ts";
import { plain } from "../plain.ts";
import { short, useGame } from "../state.ts";
import { serialLabel } from "./HeroCard.tsx";
import "./SignSheet.css";

/** The four facts every sheet that starts a session shows; `endsBy` is in unix seconds. */
export interface Facts {
  readonly lose: ReactNode;
  readonly die: boolean;
  readonly energy: ReactNode;
  readonly endsBy: number | bigint;
}

export interface SignSheetProps {
  readonly action: string;
  /** Absent when the signature acts on no hero. */
  readonly serial?: bigint;
  /** What the signature allows, in the calling screen's plain lines. */
  readonly lines: readonly ReactNode[];
  readonly facts?: Facts;
  readonly entry?: OrderEntry;
  /** The digest the screen computed with the kernel's own functions, or each of several; the signer handed out signs them and nothing else. Absent for a payment the wallet signs itself. */
  readonly expected?: Uint8Array | readonly Uint8Array[];
  readonly unsigned?: boolean;
  readonly danger?: boolean;
  /** The sentence shown when the action fails, before the HTTP status. */
  readonly failed: string;
  readonly onConfirm: (sign: Signer) => Promise<void>;
  readonly onCancel: () => void;
  /** A choice that changes what is signed, shown under the lines. */
  readonly children?: ReactNode;
}

const signsNothing: Signer = () => Promise.reject(new Error("refused: this sheet signs no digest"));

/** The one place a player confirms a signature: the screen opens it, the player confirms or cancels. */
export function SignSheet({ action, serial, lines, facts, entry, expected, unsigned = false, danger = false, failed, onConfirm, onCancel, children }: SignSheetProps) {
  const game = useGame();
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = serial === undefined ? action : `${action} hero ${serialLabel(serial)}`;
  const shown = expected instanceof Uint8Array ? [expected] : expected ?? [];

  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    if (danger) cancel.current?.focus();
    return () => d.close();
  }, [danger]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(shown.length ? game.signer(shown) : signsNothing);
    } catch (e) {
      setError(plain(failed, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className={danger ? "sheet danger" : "sheet"} aria-labelledby={title}
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <h2 id={title}>{name}</h2>
      <p className="muted">{unsigned ? "Confirm this trade." : "Your signature allows this:"}</p>
      <ul className="allows">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {children}
      {(facts || entry) && (
        <div className="kv facts" data-testid="facts">
          {entry && <>
            <div><span>Module version</span><b className="mono">{entry.id}</b></div>
            <div><span>Rules</span><b>{fightRule(entry)}</b></div>
          </>}
          {facts && <>
            <div><span>Most you can lose</span><b>{facts.lose}</b></div>
            <div><span>Can die</span>{facts.die ? <b className="dies">{serial === undefined ? "Yes" : `Yes, hero ${serialLabel(serial)} can die`}</b> : <b>No</b>}</div>
            <div><span>Energy</span><b>{facts.energy}</b></div>
            <div><span>Ends by</span><b className="mono">{new Date(Number(facts.endsBy) * 1000).toLocaleString("en-GB")}</b></div>
          </>}
        </div>
      )}
      {shown.length ? <p className="digest mono">Signs {shown.map((d) => short(hex.encode(d))).join(", ")}</p>
        : <p className="digest">{unsigned ? "The funded offers authorize this trade." : "Your wallet signs this payment."}</p>}
      {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
      <div className="btn-row">
        <button type="button" className={danger ? "btn danger" : "btn primary"} disabled={busy} onClick={() => void confirm()}>
          {busy ? (unsigned ? "Sending…" : "Signing…") : name}
        </button>
        <button type="button" ref={cancel} className="btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </dialog>
  );
}
