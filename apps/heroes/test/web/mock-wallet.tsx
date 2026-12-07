import { useState } from "react";
import { ArkAddress } from "@arkade-os/sdk";
import { bech32 } from "@scure/base";
import { PaySheet } from "../../src/web/pages/WalletPage.tsx";
import { Copy, WalletReceive } from "../../src/web/pages/WalletReceive.tsx";
import { WalletSendForm } from "../../src/web/pages/WalletSend.tsx";
import { walletDestination } from "../../src/web/pages/wallet-destination.ts";

const address = (program: number) => new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(program), "tark").encode();
const receiver = address(3);
const recipient = address(4);
const invoice = bech32.encode("lnbc25u", Array(111).fill(0), false);
const receive = { kind: "ready", address: "trailkeeper@example.invalid" } as const;

function SampleInvoice() {
  const [ready, setReady] = useState(false);
  return ready ? (
    <div className="wallet-address">
      <h3>Sample invoice for 2,500 sats</h3>
      <div className="addr-box">
        <span className="addr mono">{invoice}</span>
        <Copy text={invoice} label="Copy sample invoice" />
      </div>
    </div>
  ) : (
    <button type="button" className="btn" onClick={() => setReady(true)}>Show a sample invoice</button>
  );
}

export function MockWallet() {
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState("");
  const [review, setReview] = useState(false);
  const changeDestination = (value: string) => {
    setDestination(value);
    setStatus("");
  };
  const send = () => {
    const target = walletDestination(destination, true);
    if (target.kind === "invoice") setReview(true);
    else if (target.kind === "invalid") setStatus(target.error);
    else if (target.kind !== "empty") setStatus(`Preview send · ${amount} sats`);
  };
  return (
    <div className="wallet-page">
      <header className="wallet-head"><h1>Wallet</h1></header>
      <div className="wallet-balance">
        <div><p className="muted">Available</p><p className="wallet-amount mono">18,430 sats</p></div>
      </div>
      <div className="wallet-transfers">
        <section className="wallet-receive" aria-labelledby="sample-receive">
          <h2 id="sample-receive">Receive</h2>
          <WalletReceive state={receive} arkadeAddress={receiver} onRetry={() => {}} invoice={<SampleInvoice />} />
        </section>
        <section className="wallet-send" aria-labelledby="sample-send">
          <h2 id="sample-send">Send sats</h2>
          <WalletSendForm destination={destination} amount={amount} lightning onDestination={changeDestination} onAmount={setAmount} onSubmit={send}>
            {status && <p className="muted" role="status">{status}</p>}
          </WalletSendForm>
          <details className="mock-wallet-samples">
            <summary>Try a sample destination</summary>
            <div className="btn-row">
              <button type="button" className="btn ghost sm" onClick={() => changeDestination(recipient)}>Arkade address</button>
              <button type="button" className="btn ghost sm" onClick={() => changeDestination(invoice)}>Lightning invoice</button>
            </div>
          </details>
        </section>
      </div>
      {review && <PaySheet title="Review Lightning payment" lines={["2,500 sats to recipient", "5 sats fee", "2,505 sats total"]}
        action="Preview payment" doing="Confirming…" failed="Could not preview payment"
        onCancel={() => setReview(false)}
        onConfirm={async () => { setReview(false); setStatus("Preview payment · 2,505 sats"); }} />}
    </div>
  );
}
