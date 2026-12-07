import { useState, type ReactNode } from "react";

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone("Copied");
    } catch {
      setDone("Select and copy");
    }
    setTimeout(() => setDone(null), 1400);
  };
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
  readonly invoice?: ReactNode;
}

export function WalletReceive({ state, arkadeAddress, onRetry, preferred, invoice }: ReceiveProps) {
  const [rail, setRail] = useState<"arkade" | "lightning">(state ? "lightning" : "arkade");
  const [showInvoice, setShowInvoice] = useState(false);
  const [invoiceOpened, setInvoiceOpened] = useState(false);
  const lightning = rail === "lightning";
  const usingInvoice = invoice && (!state || showInvoice);
  const lightningAddress = state?.kind === "ready" ? preferred?.address ?? state.address : undefined;

  return (
    <div className="wallet-addresses">
      {(state || invoice) && (
        <div className="wallet-rails" role="group" aria-label="Receive rail">
          <button type="button" className="btn" aria-pressed={!lightning} onClick={() => setRail("arkade")}>Arkade</button>
          <button type="button" className="btn" aria-pressed={lightning} onClick={() => {
            setRail("lightning");
            if (!state && invoice) setInvoiceOpened(true);
          }}>Lightning</button>
        </div>
      )}
      {!lightning && (
        <div className="wallet-address">
          <h3>Your Arkade address</h3>
          <div className="addr-box">
            <span className="addr mono" data-testid="address">{arkadeAddress || "…"}</span>
            {arkadeAddress && <Copy text={arkadeAddress} label="Copy address" />}
          </div>
        </div>
      )}
      {lightning && !usingInvoice && (
        <>
          {lightningAddress && (
            <div className="wallet-address">
              <h3>Your Lightning address</h3>
              <div className="addr-box">
                <span className="addr mono" data-testid="receive-address">
                  {preferred ? <span data-testid="handle">{lightningAddress}</span> : lightningAddress}
                </span>
                <Copy text={lightningAddress} label="Copy Lightning address" />
              </div>
              <p className="muted">Receive sats over Lightning or Arkade, and heroes.</p>
              {preferred && <p className="muted">
                Your key ends <b className="mono" data-testid="key-tail">{preferred.keyTail}</b>. Share it when a sender asks you to verify your handle.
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
        </>
      )}
      {invoiceOpened && <div hidden={!lightning || !usingInvoice}>{invoice}</div>}
      {lightning && state && invoice && (
        <button type="button" className="btn ghost wallet-invoice-switch" onClick={() => {
          setShowInvoice(!showInvoice);
          setInvoiceOpened(true);
        }}>{usingInvoice ? "Use Lightning address" : "Create an invoice"}</button>
      )}
    </div>
  );
}
