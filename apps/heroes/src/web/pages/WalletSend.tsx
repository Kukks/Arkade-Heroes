import { useId, type ReactNode } from "react";
import { walletDestination } from "./wallet-destination.ts";

export interface WalletSendProps {
  readonly destination: string;
  readonly amount: string;
  readonly lightning: boolean;
  readonly busy?: boolean;
  readonly onDestination: (destination: string) => void;
  readonly onAmount: (amount: string) => void;
  readonly onSubmit: () => void;
  readonly children?: ReactNode;
}

export function WalletSendForm({ destination, amount, lightning, busy, onDestination, onAmount, onSubmit, children }: WalletSendProps) {
  const hint = useId();
  const { kind } = walletDestination(destination, lightning);
  const needsAmount = kind === "arkade" || kind === "handle";
  const action = kind === "invoice" ? "Review payment" : "Send";
  const pending = kind === "invoice" ? "Getting the fee…" : kind === "handle" ? "Looking up…" : "Sending…";

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <label className="field">
        <span>Destination</span>
        <input className="wallet-input" autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-describedby={hint} value={destination} disabled={busy} onChange={(e) => onDestination(e.target.value)} />
      </label>
      <p className="wallet-input-hint muted" id={hint}>
        {lightning ? "Arkade address, hero handle, or Lightning invoice" : "Arkade address or hero handle"}
      </p>
      {needsAmount && (
        <label className="field">
          <span>Amount in sats</span>
          <input className="wallet-input" inputMode="numeric" value={amount} disabled={busy} onChange={(e) => onAmount(e.target.value)} />
        </label>
      )}
      <button type="submit" className="btn primary wallet-send-action" disabled={busy || kind === "empty" || (needsAmount && !amount)}>
        {busy ? pending : action}
      </button>
      {children}
    </form>
  );
}
