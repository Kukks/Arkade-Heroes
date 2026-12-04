import { useEffect, useState } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { cancelFund, deposit, fundOutpoint, purseFunding, withdraw, type Spend } from "../../world/actions.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { CARRIER, PURSE_CAP, depositDigest, withdrawDigest } from "../../world/kernel.ts";
import { coin, type Coin, type Hero } from "../../world/ledger.ts";
import { spend, type Signer } from "../../world/tx.ts";
import { nowSeconds } from "../game.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { amountOf, anyClaimed, depositRefusal, fundCoins, purseOf, roomRefusal, takeBackDigest, withdrawRefusal } from "./purse.ts";
import "./Purse.css";

const VALID_FOR = 600;

interface Pay { readonly kind: "pay"; readonly amount: bigint; readonly address: string }
interface Deposit { readonly kind: "deposit"; readonly hero: Hero; readonly fund: Coin; readonly notAfter: bigint; readonly expected: Uint8Array }
interface Withdraw { readonly kind: "withdraw"; readonly hero: Hero; readonly amount: bigint; readonly notAfter: bigint; readonly expected: Uint8Array }
interface TakeBack { readonly kind: "takeBack"; readonly fund: Coin; readonly expected: Uint8Array }
type Sheet = Pay | Deposit | Withdraw | TakeBack;

interface Status { readonly tone: "wait" | "ok" | "bad"; readonly text: string }

const until = (notAfter: bigint) => new Date(Number(notAfter) * 1000).toLocaleTimeString("en-GB");

export function Purse({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world, player } = game;
  const { balance } = useSnapshot(game);
  const [typed, setTyped] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [funds, setFunds] = useState<{ coins: readonly Coin[] } | { error: string } | null>(null);
  const [reads, setReads] = useState(0);
  const label = serialLabel(hero.serial);
  const idle = hero.state.mode === Mode.IDLE;
  const amount = amountOf(typed);
  const reread = () => setReads((n) => n + 1);

  // Each refresh hands in a new `hero`, so a payment the ledger lists late still shows up here.
  useEffect(() => {
    let live = true;
    fundCoins(world, player.key).then(
      // A coin that carries units is a stash payment: the Bag lists it, and takes it back with its units.
      (coins) => live && setFunds({ coins: coins.filter((c) => c.assets.length === 0) }),
      (e: unknown) => live && setFunds({ error: plain("Could not read your fund address", e) }),
    );
    return () => { live = false; };
  }, [world, player, hero, reads]);

  /** What comes before a sheet: a sentence back is a refusal, and nothing is signed. */
  const open = async (make: () => Promise<Sheet | string>, failed: string) => {
    setBusy(true);
    setStatus({ tone: "wait", text: "Reading the ledger…" });
    try {
      const next = await make();
      if (typeof next === "string") return setStatus({ tone: "bad", text: next });
      setStatus(null);
      setSheet(next);
    } catch (e) {
      setStatus({ tone: "bad", text: plain(failed, e) });
    } finally {
      setBusy(false);
    }
  };

  const withHero = (make: (live: Hero) => Sheet | string) => async () => {
    const live = await heroBySerial(world, hero.serial);
    if (!live || hex.encode(live.sheet.ownerKey as Uint8Array) !== hex.encode(player.key)) return "This hero is no longer in your wallet.";
    if (live.state.mode !== Mode.IDLE) return `Hero ${label} is busy. Its purse opens again once its session ends.`;
    return make(live);
  };

  const depositSheet = (fund: Coin) => open(withHero((live) => {
    const refused = roomRefusal(live, BigInt(fund.value));
    if (refused) return refused;
    const notAfter = BigInt(nowSeconds() + VALID_FOR);
    const expected = depositDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter, amount: BigInt(fund.value), fund: fundOutpoint(world, live, fund) });
    return { kind: "deposit", hero: live, fund, notAfter, expected };
  }), "Could not read this hero");

  const onDeposit = () => {
    if (amount === undefined) return setStatus({ tone: "bad", text: "Enter a whole number of sats." });
    void open(withHero((live) => depositRefusal(live, amount, balance) ?? { kind: "pay", amount, address: purseFunding(world, live, amount).address }),
      "Could not read this hero");
  };

  const onWithdraw = () => {
    if (amount === undefined) return setStatus({ tone: "bad", text: "Enter a whole number of sats." });
    void open(withHero((live) => {
      const refused = withdrawRefusal(live, amount);
      if (refused) return refused;
      const notAfter = BigInt(nowSeconds() + VALID_FOR);
      const expected = withdrawDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter, amount, toProgram: player.program });
      return { kind: "withdraw", hero: live, amount, notAfter, expected };
    }), "Could not read this hero");
  };

  const onTakeBack = (fund: Coin) =>
    void open(async () => ({ kind: "takeBack", fund, expected: await takeBackDigest(world, fund, player) }), "Could not prepare taking it back");

  const pay = async (s: Pay) => {
    const txid = await player.wallet.send({ address: s.address, amount: Number(s.amount) });
    // The sats have left the wallet: nothing past here may throw back into the sheet, whose button would pay again.
    setSheet(null);
    setStatus({ tone: "wait", text: `Paid ${sats(s.amount)}. Waiting for the ledger to list it…` });
    try {
      const fund = await coin(world.manifest.operator, txid, 0);
      if (fund.script !== hex.encode(world.fund(player.key).pkScript)) throw new Error(`${txid}:0 is not at the fund address`);
      reread();
      await depositSheet(fund);
    } catch (e) {
      setStatus({ tone: "wait", text: plain(`Paid ${sats(s.amount)}. The ledger has not listed it yet; it will show below`, e) });
    }
  };

  /** A refusal goes back to the sheet; once the operator has it, the panel says what happened. */
  const settle = async (s: Spend, done: (out: Coin) => string) => {
    let arkTxid: string;
    try {
      ({ arkTxid } = await spend(world, s.legs, s.spec));
    } catch (e) {
      if (!(await anyClaimed(world, s.legs.map((l) => l.coin)))) throw e;
      setSheet(null);
      return setStatus({ tone: "wait", text: "Sent. The operator holds it, and it shows here once it completes." });
    }
    setSheet(null);
    setStatus({ tone: "wait", text: "Sent. Waiting for the ledger to list it…" });
    try {
      const out = await coin(world.manifest.operator, arkTxid, 0);
      await game.refresh();
      reread();
      setStatus({ tone: "ok", text: done(out) });
    } catch (e) {
      setStatus({ tone: "wait", text: plain("Sent. The ledger has not listed it yet", e) });
    }
  };

  const depositNow = (s: Deposit) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    await settle(deposit(world, s.hero, { fund: s.fund, notAfter: s.notAfter, sig }),
      (out) => `Deposited ${sats(s.fund.value)}. ${label}'s purse holds ${sats(purseOf({ coin: out }))}.`);
  };

  const withdrawNow = (s: Withdraw) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    await settle(withdraw(world, s.hero, { amount: s.amount, toProgram: player.program, notAfter: s.notAfter, sig }),
      (out) => `Moved ${sats(s.amount)} to your wallet. ${label}'s purse holds ${sats(purseOf({ coin: out }))}.`);
  };

  const takeBackNow = (s: TakeBack) => (sign: Signer) =>
    settle(cancelFund(world, s.fund, player.key, player.program, sign), () => `Took back ${sats(s.fund.value)} to your wallet.`);

  const priced = (verb: string) => (amount === undefined ? verb : `${verb} ${sats(amount)}`);
  const waiting = funds && "coins" in funds ? funds.coins : [];

  return (
    <section className="card purse" aria-labelledby="purse-title">
      <h2 id="purse-title">Purse</h2>
      <div className="kv">
        <div><span>Holds</span><b className="mono held" data-testid="purse">{sats(purseOf(hero))}</b></div>
        <div><span>Holds at most</span><b className="mono">{sats(PURSE_CAP)}</b></div>
      </div>
      <p className="muted">Staked duels and breeding pay from the purse. The hero's coin also holds a {sats(CARRIER)} carrier, which is not part of the purse.</p>
      {idle ? (
        <form className="form" onSubmit={(e) => e.preventDefault()}>
          <label className="field"><span>Amount in sats</span>
            <input className="wallet-input" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => { setTyped(e.target.value); setStatus(null); }} />
          </label>
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={busy} onClick={onDeposit}>{priced("Deposit")}</button>
            <button type="button" className="btn" disabled={busy} onClick={onWithdraw}>{priced("Withdraw")}</button>
          </div>
        </form>
      ) : <p className="muted">Deposits and withdrawals open once hero {label}'s session ends.</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {funds && "error" in funds && (
        <p className="status-line" role="alert">
          <span className="dot bad" />{funds.error}.
          <button type="button" className="btn sm" onClick={reread}>Try again</button>
        </p>
      )}
      {waiting.length > 0 && (
        <div className="funds">
          <h3>Waiting at your fund address</h3>
          <p className="muted">Paid toward a purse and not deposited yet. All your heroes share this address.</p>
          <ul>
            {waiting.map((c) => (
              <li key={`${c.txid}:${c.vout}`}>
                <b className="mono">{sats(c.value)}</b>
                {idle && <button type="button" className="btn sm" disabled={busy} onClick={() => void depositSheet(c)}>Deposit into {label}</button>}
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => onTakeBack(c)}>Take back</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {sheet?.kind === "pay" && (
        <SignSheet action="Fund" serial={hero.serial} failed="The payment did not go through"
          lines={[
            `Pays ${sats(sheet.amount)} into ${label}'s purse.`,
            "Your wallet pays your fund address first. Then you sign once more to move the sats into the purse; until then you can take them back.",
          ]}
          onConfirm={() => pay(sheet)} onCancel={() => setSheet(null)} />
      )}
      {sheet?.kind === "deposit" && (
        <SignSheet action="Deposit into" serial={hero.serial} expected={sheet.expected} failed="The deposit did not go through"
          lines={[
            `Moves the ${sats(sheet.fund.value)} at your fund address into ${label}'s purse, which then holds ${sats(purseOf(sheet.hero) + BigInt(sheet.fund.value))}.`,
            `The signature works until ${until(sheet.notAfter)}, for this deposit only.`,
          ]}
          onConfirm={depositNow(sheet)} onCancel={() => { setSheet(null); reread(); }} />
      )}
      {sheet?.kind === "withdraw" && (
        <SignSheet action="Withdraw from" serial={hero.serial} expected={sheet.expected} failed="The withdrawal did not go through"
          lines={[
            `Moves ${sats(sheet.amount)} to your wallet.`,
            `${label}'s purse keeps ${sats(purseOf(sheet.hero) - sheet.amount)}.`,
            `The signature works until ${until(sheet.notAfter)}, for this withdrawal only.`,
          ]}
          onConfirm={withdrawNow(sheet)} onCancel={() => setSheet(null)} />
      )}
      {sheet?.kind === "takeBack" && (
        <SignSheet action="Take back a payment for" serial={hero.serial} expected={sheet.expected} failed="The payment was not taken back"
          lines={[
            `Moves the ${sats(sheet.fund.value)} waiting at your fund address back to your wallet.`,
            "The signature is for this one transaction, which pays your wallet and nothing else.",
          ]}
          onConfirm={takeBackNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
