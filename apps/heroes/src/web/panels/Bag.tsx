import { useEffect, useState } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { cancelFund, fundOutpoint, stash, stashFunding, unstash } from "../../world/actions.ts";
import { p2tr } from "../../world/address.ts";
import { BAG_KINDS, CARRIER, stashDigest, unstashDigest } from "../../world/kernel.ts";
import { coin, coinsAt, held, type Coin, type Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { assetArg, type World } from "../../world/world.ts";
import { plain } from "../plain.ts";
import { sats, useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { assetLabel, assetTotals } from "../wallet.ts";
import { bagOf, count, liveHero, notAfter, stashRefusal, unstashRefusal, units, until, useAct } from "./hero.ts";
import { amountOf, fundCoins, takeBackDigest } from "./purse.ts";
import "./hero.css";

interface Pay { readonly kind: "pay"; readonly assetId: string; readonly amount: bigint; readonly address: string }
interface Stash { readonly kind: "stash"; readonly hero: Hero; readonly fund: Coin; readonly assetId: string; readonly amount: bigint; readonly notAfter: bigint; readonly expected: Uint8Array }
interface Unstash { readonly kind: "unstash"; readonly hero: Hero; readonly assetId: string; readonly amount: bigint; readonly notAfter: bigint; readonly expected: Uint8Array }
interface TakeBack { readonly kind: "takeBack"; readonly fund: Coin; readonly expected: Uint8Array }
type Sheet = Pay | Stash | Unstash | TakeBack;

type Read<T> = { readonly value: T } | { readonly error: string } | null;

const carried = (world: Pick<World, "manifest">, c: Coin) => c.assets.map((a) => units(world, a.assetId, BigInt(a.amount))).join(" and ");

export function Bag({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world, player } = game;
  const { sheet, setSheet, status, setStatus, busy, open, settle } = useAct<Sheet>(game);
  const [wallet, setWallet] = useState<Read<Map<string, bigint>>>(null);
  const [funds, setFunds] = useState<Read<Coin[]>>(null);
  const [reads, setReads] = useState(0);
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const label = serialLabel(hero.serial);
  const idle = hero.state.mode === Mode.IDLE;
  const bag = bagOf(world, hero);
  const amount = amountOf(typed);
  const reread = () => setReads((n) => n + 1);

  // Each refresh hands in a new `hero`, so a payment the ledger lists late still shows up here.
  useEffect(() => {
    let live = true;
    coinsAt(world.manifest.operator, [hex.encode(p2tr(player.program))], true).then(
      (coins) => live && setWallet({ value: assetTotals(coins) }),
      (e: unknown) => live && setWallet({ error: plain("Could not read your wallet's assets", e) }),
    );
    fundCoins(world, player.key).then(
      (coins) => live && setFunds({ value: coins.filter((c) => c.assets.length > 0) }),
      (e: unknown) => live && setFunds({ error: plain("Could not read your fund address", e) }),
    );
    return () => { live = false; };
  }, [world, player, hero, reads]);

  const inWallet = wallet && "value" in wallet ? wallet.value : undefined;
  const kinds = [...new Set([...(inWallet?.keys() ?? []), ...bag.map(([id]) => id)])].filter((id) => id !== world.assets.hero);
  const chosen = kinds.includes(picked) ? picked : kinds[0];
  const waiting = funds && "value" in funds ? funds.value : [];
  const fits = (c: Coin) => idle && c.assets.length === 1 && stashRefusal(world, hero, c.assets[0]!.assetId, BigInt(c.assets[0]!.amount)) === null;
  const priced = (verb: string) => (amount === undefined ? verb : `${verb} ${count(amount)} unit${amount === 1n ? "" : "s"}`);

  const onStash = () => {
    if (!chosen || amount === undefined) return setStatus({ tone: "bad", text: "Enter a whole number of units." });
    void open(async () => {
      const live = await liveHero(game, hero.serial);
      if (typeof live === "string") return live;
      const has = inWallet?.get(chosen) ?? 0n;
      const refused = stashRefusal(world, live, chosen, amount) ?? (inWallet && amount > has ? `Your wallet holds ${count(has)} of it.` : null);
      if (refused) return refused;
      return { kind: "pay", assetId: chosen, amount, address: stashFunding(world, live, chosen, amount).address };
    }, "Could not read this hero");
  };

  const stashSheet = (fund: Coin) => open(async () => {
    const live = await liveHero(game, hero.serial);
    if (typeof live === "string") return live;
    const [unit, ...more] = fund.assets;
    if (!unit || more.length > 0) return "A stash takes a payment of one kind of asset. Take this one back.";
    const n = BigInt(unit.amount);
    const refused = stashRefusal(world, live, unit.assetId, n);
    if (refused) return refused;
    const t = notAfter();
    const expected = stashDigest({
      worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, asset: assetArg(unit.assetId), amount: n, fund: fundOutpoint(world, live, fund),
    });
    return { kind: "stash", hero: live, fund, assetId: unit.assetId, amount: n, notAfter: t, expected };
  }, "Could not read this hero");

  const pay = async (s: Pay) => {
    const txid = await player.wallet.send({ address: s.address, amount: Number(CARRIER), assets: [{ assetId: s.assetId, amount: s.amount }] });
    // The units have left the wallet: nothing past here may throw back into the sheet, whose button would pay again.
    setSheet(null);
    setStatus({ tone: "wait", text: `Paid ${units(world, s.assetId, s.amount)}. Waiting for the ledger to list it…` });
    try {
      const fund = await coin(world.manifest.operator, txid, 0);
      if (fund.script !== hex.encode(world.fund(player.key).pkScript) || held(fund, s.assetId) !== s.amount) throw new Error(`${txid}:0 is not the payment to the fund address`);
      reread();
      await stashSheet(fund);
    } catch (e) {
      setStatus({ tone: "wait", text: plain(`Paid ${units(world, s.assetId, s.amount)}. The ledger has not listed it yet; it will show below`, e) });
    }
  };

  const onUnstash = () => {
    if (!chosen || amount === undefined) return setStatus({ tone: "bad", text: "Enter a whole number of units." });
    void open(async () => {
      const live = await liveHero(game, hero.serial);
      if (typeof live === "string") return live;
      const refused = unstashRefusal(world, live, chosen, amount);
      if (refused) return refused;
      const t = notAfter();
      const expected = unstashDigest({
        worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, asset: assetArg(chosen), amount, toProgram: player.program,
      });
      return { kind: "unstash", hero: live, assetId: chosen, amount, notAfter: t, expected };
    }, "Could not read this hero");
  };

  const onTakeBack = (fund: Coin) =>
    void open(async () => ({ kind: "takeBack", fund, expected: await takeBackDigest(world, fund, player) }), "Could not prepare taking it back");

  const stashNow = (s: Stash) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    await settle(stash(world, s.hero, { fund: s.fund, notAfter: s.notAfter, sig }), `Stashed ${units(world, s.assetId, s.amount)} in ${label}'s bag.`);
    reread();
  };

  const unstashNow = (s: Unstash) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    await settle(unstash(world, s.hero, { assetId: s.assetId, amount: s.amount, toProgram: player.program, notAfter: s.notAfter, sig }),
      `Unstashed ${units(world, s.assetId, s.amount)} to your wallet.`);
    reread();
  };

  const takeBackNow = (s: TakeBack) => async (sign: Signer) => {
    await settle(cancelFund(world, s.fund, player.key, player.program, sign), `Took back ${carried(world, s.fund)} and ${sats(s.fund.value)} to your wallet.`);
    reread();
  };

  const left = sheet?.kind === "unstash" ? held(sheet.hero.coin, sheet.assetId) - sheet.amount : 0n;
  const stuck = sheet?.kind === "unstash" && left > 0n && BigInt(sheet.hero.coin.value) - 2n * CARRIER < CARRIER;

  return (
    <section className="card hero-act" aria-labelledby="bag-title">
      <h2 id="bag-title">Bag</h2>
      {bag.length > 0 ? (
        <div className="kv" data-testid="bag">
          {bag.map(([id, n]) => <div key={id}><span>{assetLabel(world, id)}</span><b className="mono">{count(n)}</b></div>)}
        </div>
      ) : <p data-testid="bag">Empty.</p>}
      <p className="muted">Assets in the bag ride on hero {label}'s coin, up to {BAG_KINDS} kinds besides HERO. A stash adds a {sats(CARRIER)} carrier to its purse; an unstash pays one out with the units.</p>
      {wallet && "error" in wallet && (
        <p className="status-line" role="alert"><span className="dot bad" />{wallet.error}.<button type="button" className="btn sm" onClick={reread}>Try again</button></p>
      )}
      {!idle ? <p className="muted">Stashing and unstashing open once hero {label}'s session ends.</p>
        : chosen ? (
          <form className="form" onSubmit={(e) => e.preventDefault()}>
            <label className="field"><span>Asset</span>
              <select className="wallet-input" value={chosen} onChange={(e) => { setPicked(e.target.value); setStatus(null); }}>
                {kinds.map((id) => (
                  <option key={id} value={id}>{`${assetLabel(world, id)}: ${inWallet ? count(inWallet.get(id) ?? 0n) : "?"} in your wallet`}</option>
                ))}
              </select>
            </label>
            <label className="field"><span>Units</span>
              <input className="wallet-input" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => { setTyped(e.target.value); setStatus(null); }} />
            </label>
            <div className="btn-row">
              <button type="button" className="btn primary" disabled={busy} onClick={onStash}>{priced("Stash")}</button>
              {bag.length > 0 && <button type="button" className="btn" disabled={busy} onClick={onUnstash}>{priced("Unstash")}</button>}
            </div>
          </form>
        ) : inWallet && <p className="muted">Your wallet holds no assets to stash.</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {funds && "error" in funds && (
        <p className="status-line" role="alert"><span className="dot bad" />{funds.error}.<button type="button" className="btn sm" onClick={reread}>Try again</button></p>
      )}
      {waiting.length > 0 && (
        <div className="bag-funds">
          <h3>Waiting at your fund address</h3>
          <p className="muted">Paid toward a stash and not stashed yet. All your heroes share this address.</p>
          <ul>
            {waiting.map((c) => (
              <li key={`${c.txid}:${c.vout}`}>
                <b className="mono">{carried(world, c)}</b>
                {fits(c) && <button type="button" className="btn sm" disabled={busy} onClick={() => void stashSheet(c)}>Stash into {label}</button>}
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => onTakeBack(c)}>Take back</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {sheet?.kind === "pay" && (
        <SignSheet action="Fund a stash for" serial={hero.serial} failed="The payment did not go through"
          lines={[
            `Pays ${units(world, sheet.assetId, sheet.amount)} and a ${sats(CARRIER)} carrier from your wallet to your fund address, toward ${label}'s bag.`,
            "Then you sign once more to move them into the bag; until then you can take them back.",
          ]}
          onConfirm={() => pay(sheet)} onCancel={() => setSheet(null)} />
      )}
      {sheet?.kind === "stash" && (
        <SignSheet action="Stash into" serial={hero.serial} expected={sheet.expected} failed="The stash did not go through"
          lines={[
            `Moves the ${units(world, sheet.assetId, sheet.amount)} at your fund address into ${label}'s bag, and its ${sats(sheet.fund.value)} carrier into ${label}'s purse.`,
            `The signature works until ${until(sheet.notAfter)}, for this stash only.`,
          ]}
          onConfirm={stashNow(sheet)} onCancel={() => { setSheet(null); reread(); }} />
      )}
      {sheet?.kind === "unstash" && (
        <SignSheet action="Unstash from" serial={hero.serial} expected={sheet.expected} failed="The unstash did not go through"
          lines={[
            `Moves ${units(world, sheet.assetId, sheet.amount)} from ${label}'s bag to your wallet, with a ${sats(CARRIER)} carrier from ${label}'s purse.`,
            ...(stuck ? [`After this, ${label}'s purse cannot pay the carrier for the other ${count(left)}; a deposit lets them out.`] : []),
            `The signature works until ${until(sheet.notAfter)}, for this unstash only.`,
          ]}
          onConfirm={unstashNow(sheet)} onCancel={() => setSheet(null)} />
      )}
      {sheet?.kind === "takeBack" && (
        <SignSheet action="Take back a stash payment for" serial={hero.serial} expected={sheet.expected} failed="The payment was not taken back"
          lines={[
            `Moves the ${carried(world, sheet.fund)} and the ${sats(sheet.fund.value)} waiting at your fund address back to your wallet.`,
            "The signature is for this one transaction, which pays your wallet and nothing else.",
          ]}
          onConfirm={takeBackNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
