import { useEffect, useRef, useState } from "react";
import { Mode } from "@arkade/packet-state";
import type { ExtendedVirtualCoin } from "@arkade-os/sdk";
import { p2tr } from "../../world/address.ts";
import { kindId, signForge, type Forging, type Signed } from "../../world/forge.ts";
import { coin } from "../../world/ledger.ts";
import type { GearSection } from "../../world/manifest.ts";
import type { Signer } from "../../world/tx.ts";
import { finishForges, keepForge, startedForges } from "../forges.ts";
import { nowSeconds } from "../game.ts";
import { count, useAct } from "../panels/hero.ts";
import { plain } from "../plain.ts";
import { useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import {
  BUSY, CLOSED, HALTED, ITEMS_IN_FIGHTS, NO_FORGE, blocked, chooseCoins, digestIdentity, forgeDigests, forgeLines, forgeNotice, forgeRefusal, forgeWhat, readForge, rowsOf, unitsOf, walletCoins,
  type ForgeState, type Read, type Row,
} from "./forge.ts";
import "./Forge.css";

interface Sheet {
  readonly name: string;
  readonly forging: Forging;
  readonly lines: readonly string[];
  readonly expected: readonly Uint8Array[];
}

export function Forge() {
  const gear = useGame().world.manifest.gear;
  return (
    <>
      <header className="page-head"><h1>Forge</h1></header>
      {gear ? <Catalog gear={gear} /> : <section className="card narrow"><p>{NO_FORGE}</p></section>}
    </>
  );
}

function Catalog({ gear }: { gear: GearSection }) {
  const game = useGame();
  const { world, player } = game;
  const snap = useSnapshot(game);
  const { sheet, setSheet, status, setStatus, busy, open } = useAct<Sheet>(game);
  const [forge, setForge] = useState<Read<ForgeState>>(null);
  const [wallet, setWallet] = useState<Read<ExtendedVirtualCoin[]>>(null);
  const [reads, setReads] = useState(0);
  const toBag = useRef(false);
  const trophy = world.manifest.wilds.trophy;
  const reread = () => setReads((n) => n + 1);

  // A won hunt changes the balance, so the TROPHY it paid shows up here without a reload.
  useEffect(() => {
    let live = true;
    readForge(world, nowSeconds(), game.closedForge).then(
      (value) => live && setForge({ value }),
      (e: unknown) => live && setForge({ error: plain("Could not read the Forge", e) }),
    );
    walletCoins(player).then(
      (value) => live && setWallet({ value }),
      (e: unknown) => live && setWallet({ error: plain("Could not read your wallet", e) }),
    );
    return () => { live = false; };
  }, [world, player, reads, snap.balance, game.closedForge.size]);

  // Unmounting commits after the hero page is in the document, so its bag is there to scroll to; centred, it clears the sticky top bar.
  useEffect(() => () => { if (toBag.current) document.getElementById("bag-title")?.scrollIntoView({ block: "center" }); }, []);

  const coins = wallet && "value" in wallet ? wallet.value : undefined;
  const rows = rowsOf(gear, trophy, coins);
  const notice = forgeNotice(forge);
  const ready = !snap.halted && forge !== null && "value" in forge && forge.value.kind === "open";
  const shown = (n: bigint | undefined) => (n !== undefined ? count(n) : wallet && "error" in wallet ? "?" : "…");
  const idle = snap.heroes.filter((h) => h.state.mode === Mode.IDLE);

  const onForge = (row: Row<ExtendedVirtualCoin>) => void open(async () => {
    if (game.snapshot.halted) return HALTED;
    const state = await readForge(world, nowSeconds(), game.closedForge);
    setForge({ value: state });
    if (state.kind !== "open") return state.kind === "busy" ? BUSY : CLOSED;
    const mine = await walletCoins(player);
    setWallet({ value: mine });
    const choice = chooseCoins(mine, trophy, row.price, [gear.ctrl, kindId(gear, row.kind)]);
    if (!("coins" in choice)) return `${blocked(choice)}.`;
    // Two buyers at once would both take the first Forge coin, and one of them would be refused.
    const at = state.coins[Math.floor(Math.random() * state.coins.length)]!;
    const forging: Forging = { forge: at, kind: row.kind, coins: choice.coins, to: p2tr(player.program) };
    try {
      return { name: row.name, forging, lines: forgeLines(world, forging), expected: await forgeDigests(world, forging, player.key) };
    } catch (e) {
      const said = forgeRefusal(e);
      if (!said) throw e;
      return said;
    }
  }, "Could not prepare the forge");

  const forgeNow = (s: Sheet) => async (sign: Signer) => {
    let sent: Signed;
    try {
      sent = await signForge(world, s.forging, digestIdentity(player.key, sign));
    } catch (e) {
      const said = forgeRefusal(e);
      if (!said) throw e;
      setSheet(null);
      setStatus({ tone: "bad", text: said });
      return;
    }
    keepForge(world, sent);
    setSheet(null);
    setStatus({ tone: "wait", text: "Sent. Waiting for the ledger to list it…" });
    await finishForges(world);
    if (startedForges(world).some((x) => x.arkTxid === sent.arkTxid)) {
      setStatus({ tone: "wait", text: "Sent. The operator holds it; the item reaches your wallet once it completes." });
      return reread();
    }
    try {
      await coin(world.manifest.operator, sent.arkTxid, 1);
      setStatus({ tone: "ok", text: `Forged one ${s.name}. It is in your wallet.` });
    } catch (e) {
      setStatus({ tone: "wait", text: plain("Sent. The ledger has not listed it yet", e) });
    }
    reread();
    void game.refresh();
  };

  return (
    <>
      <p className="muted forge-lead">{forgeWhat(world)}</p>
      <p className="forge-callout" role="note">{ITEMS_IN_FIGHTS}</p>
      <section className="card forge" aria-labelledby="catalog-title">
        <div className="forge-head">
          <h2 id="catalog-title">Catalog</h2>
          <p data-testid="trophy">You hold <b className="mono">{shown(coins && unitsOf(coins, trophy))}</b> TROPHY</p>
        </div>
        {notice && (
          <p className="status-line" role={notice.tone === "bad" ? "alert" : "status"}>
            <span className={`dot ${notice.tone}`} />{notice.text}
            {forge && ("error" in forge || forge.value.kind === "busy") && <button type="button" className="btn sm" onClick={reread}>Try again</button>}
          </p>
        )}
        {wallet && "error" in wallet && (
          <p className="status-line" role="alert"><span className="dot bad" />{wallet.error}.<button type="button" className="btn sm" onClick={reread}>Try again</button></p>
        )}
        <ul className="forge-items">
          {rows.map((r) => {
            const why = r.choice && blocked(r.choice);
            return (
              <li key={r.kind} className="forge-item" data-testid={`kind-${r.kind}`}>
                <div className="forge-name"><h3>{r.name}</h3><p className="muted">{r.effect}</p></div>
                <b className="mono forge-price">{count(r.price)} TROPHY</b>
                <span className="forge-held">{shown(r.held)} in your wallet</span>
                <div className="forge-act">
                  <button type="button" className="btn sm" disabled={busy || !ready || !r.choice || why !== null} onClick={() => onForge(r)}>
                    Forge<span className="sr-only"> {r.name}</span>
                  </button>
                  {why && <p className="forge-missing">{why}</p>}
                </div>
              </li>
            );
          })}
        </ul>
        {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      </section>
      {rows.some((r) => (r.held ?? 0n) > 0n) && (
        <section className="card forge" aria-labelledby="stash-title">
          <h2 id="stash-title">Stash an item</h2>
          <p className="muted">An item rides in a hero's bag. Each idle hero's bag opens from here.</p>
          {idle.length ? (
            <ul className="forge-heroes">
              {idle.map((h) => (
                <li key={h.serial.toString()}><a href={`#/hero/${h.serial}`} onClick={() => { toBag.current = true; }}>Hero {serialLabel(h.serial)}'s bag</a></li>
              ))}
            </ul>
          ) : <p>{snap.heroes.length ? "None of your heroes is idle. A hero's bag opens once its session ends." : "Summon a hero to carry it."}</p>}
        </section>
      )}
      {sheet && (
        <SignSheet action={`Forge ${sheet.name}`} expected={sheet.expected} failed="The forge did not go through" lines={sheet.lines}
          onConfirm={forgeNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </>
  );
}
