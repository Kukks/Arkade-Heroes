import { useState } from "react";

export function Copy({ text, label }: { text: string; label: string }) {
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

export type ReceiveState =
  | { kind: "loading" }
  | { kind: "ready"; address: string }
  | { kind: "failed"; error: string };

interface ReceiveProps {
  readonly state?: ReceiveState | undefined;
  readonly arkadeAddress: string;
  readonly onRetry: () => void;
  readonly preferred?: { address: string; keyTail: string } | undefined;
}

export function WalletReceive({ state, arkadeAddress, onRetry, preferred }: ReceiveProps) {
  const lightningAddress = state?.kind === "ready" ? preferred?.address ?? state.address : undefined;
  return (
    <div className="wallet-addresses">
      {lightningAddress && (
        <div className="wallet-address">
          <h3>Your address</h3>
          <div className="addr-box">
            <span className="addr mono" data-testid="receive-address">
              {preferred ? <span data-testid="handle">{lightningAddress}</span> : lightningAddress}
            </span>
            <Copy text={lightningAddress} label="Copy Lightning address" />
          </div>
          <p className="muted">Receive sats over Lightning or Arkade, and heroes.</p>
          {preferred && <p className="muted">
            Your key ends <b className="mono" data-testid="key-tail">{preferred.keyTail}</b>. Someone sending to your handle for the first time is asked to check this with you.
          </p>}
        </div>
      )}
      {state?.kind === "loading" && <p className="status-line" role="status"><span className="dot wait" />Getting your Lightning address…</p>}
      {state?.kind === "failed" && (
        <div className="addr-box wallet-address-error">
          <p className="status-line" role="alert"><span className="dot bad" />{state.error}</p>
          <button type="button" className="btn sm" onClick={onRetry}>Retry</button>
        </div>
      )}
      <div className="wallet-address">
        <h3>Your Arkade address</h3>
        <div className="addr-box">
          <span className="addr mono" data-testid="address">{arkadeAddress || "…"}</span>
          {arkadeAddress && <Copy text={arkadeAddress} label="Copy address" />}
        </div>
      </div>
    </div>
  );
}
