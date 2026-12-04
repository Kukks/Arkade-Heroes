import { useState, type FormEvent } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { transfer, transferDigest } from "../../world/actions.ts";
import { decodeDestination, type Destination } from "../../world/card.ts";
import { resolveHandle } from "../../world/handles.ts";
import { heroBySerial } from "../../world/heroes.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { message, nowSeconds } from "../game.ts";
import { plain } from "../plain.ts";
import { go, short, useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { isHandle, keyTail, lookupError, pinCheck, pinKey, pins } from "../wallet.ts";

const VALID_FOR = 3_600;

function plainCodeError(e: unknown): string {
  return message(e).includes("payout card")
    ? "This code was not signed by the key it names. Ask the receiver to copy their hero code again."
    : "This is not a hero code. Check that you copied all of it.";
}

type Receiver = { readonly to: Destination; readonly handle?: { readonly name: string; readonly line: string } };
interface Terms extends Receiver { readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Give({ hero }: { hero: Hero }) {
  const game = useGame();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [terms, setTerms] = useState<Terms | null>(null);

  const receiver =async (text: string): Promise<Receiver | { readonly error: string }> => {
    if (!isHandle(text)) {
      try {
        return { to: decodeDestination(game.world, text) };
      } catch (err) {
        return { error: plainCodeError(err) };
      }
    }
    const r = await resolveHandle(game.world, text, pins).catch((err: unknown) => ({ error: lookupError(text.trim(), err) }));
    if ("error" in r) return r;
    const pin = pinCheck(r);
    return "blocked" in pin ? { error: pin.blocked } : { to: r.destination, handle: { name: r.handle, line: pin.line } };
  };

  const check = async (e: FormEvent) => {
    e.preventDefault();
    setChecking(true);
    try {
      const got = await receiver(code);
      if ("error" in got) return setError(got.error);
      const live = await heroBySerial(game.world, hero.serial);
      if (!live || hex.encode(live.sheet.ownerKey as Uint8Array) !== hex.encode(game.player.key)) return setError("This hero is no longer in your wallet.");
      if (live.state.mode !== Mode.IDLE) return setError("This hero is busy. It can be given once it is idle.");
      const notAfter = BigInt(nowSeconds() + VALID_FOR);
      const expected = transferDigest({
        worldId: game.world.worldId, serial: live.serial, seq: live.state.seq as bigint, newKey: got.to.key, newProgram: got.to.program, notAfter,
      });
      setError(null);
      setTerms({ ...got, hero: live, notAfter, expected });
    } catch (err) {
      setError(plain("Could not read this hero", err));
    } finally {
      setChecking(false);
    }
  };

  const give = async (sign: Signer) => {
    if (!terms) return;
    if (terms.handle) pinKey({ handle: terms.handle.name, destination: terms.to });
    const ownerSig = await sign(terms.expected);
    await game.submit(transfer(game.world, terms.hero, { to: terms.to, notAfter: terms.notAfter, ownerSig }));
    await game.refresh();
    go("/");
  };

  if (hero.state.mode !== Mode.IDLE) {
    return <section className="card"><h2>Give this hero away</h2><p className="muted">A hero can be given once its session ends.</p></section>;
  }
  return (
    <section className="card" aria-labelledby="give-title">
      <h2 id="give-title">Give this hero away</h2>
      <form className="form" onSubmit={(e) => void check(e)}>
        <label className="field"><span>Receiver's hero code or handle</span>
          <textarea className="wallet-input" rows={2} autoComplete="off" spellCheck={false} value={code} readOnly={checking}
            onChange={(e) => { setCode(e.target.value); setTerms(null); setError(null); }} />
        </label>
        <div className="btn-row"><button type="submit" className="btn" disabled={!code.trim() || checking}>{checking ? "Checking…" : "Check code or handle"}</button></div>
      </form>
      {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
      {terms && (
        <SignSheet action="Give" serial={hero.serial} danger expected={terms.expected} failed="The hero was not sent"
          lines={[
            terms.handle
              ? <>Hero {serialLabel(hero.serial)} goes to <b>{terms.handle.name}</b>, key <b className="mono">{keyTail(terms.to.key)}</b>, and becomes theirs.</>
              : <>This code is for key <b className="mono">{short(hex.encode(terms.to.key))}</b>. Hero {serialLabel(hero.serial)} becomes theirs.</>,
            ...(terms.handle ? [terms.handle.line] : []),
            "Once sent, you cannot undo it.",
            `The signature can be used until ${new Date(Number(terms.notAfter) * 1000).toLocaleTimeString("en-GB")}, and only for this receiver.`,
          ]}
          onConfirm={give} onCancel={() => setTerms(null)} />
      )}
    </section>
  );
}
