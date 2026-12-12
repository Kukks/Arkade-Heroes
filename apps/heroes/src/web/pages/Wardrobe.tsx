import { useEffect, useRef, useState } from "react";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { lookCode } from "../costume.ts";
import { Creature } from "../render/Creature.tsx";
import { BODY_PAINTS, CRESTS, CREST_FINISHES, FRAMES, MANTLE_PAINTS, MANTLES, type HeroLook } from "../render/foundry/appearance.ts";
import { Icon, Sparks, chime } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { readWardrobe, updateWardrobe, WARDROBE_KEY, WARDROBE_LIMIT } from "../wardrobe.ts";
import "./Wardrobe.css";

const preview = new Uint8Array(GENOME_BYTES);
const name = (look: HeroLook) => FRAMES[look.frame]!.name;
const describe = (look: HeroLook) => [
  name(look), BODY_PAINTS[look.bodyPaint]!.name, MANTLES[look.mantle]!.name, MANTLE_PAINTS[look.mantlePaint]!.name,
  CRESTS[look.crest]!.name, CREST_FINISHES[look.crestFinish]!.name,
].join(", ");

function Hanger() {
  return <svg viewBox="0 0 24 20" fill="currentColor" width="22" height="20" aria-hidden="true">
    <path d="M8 1h8v2h2v4h-2v2h-3v1h3v2h4v2h3v5H1v-5h3v-2h4v-2h3V7h4V4H9v2H6V3h2zM9 13v2H5v2h14v-2h-4v-2z" fillRule="evenodd" />
  </svg>;
}

export function Wardrobe({ look, onUse }: { look: HeroLook; onUse?: (next: HeroLook) => void }) {
  const [rack, setRack] = useState(() => readWardrobe());
  const [open, setOpen] = useState(false);
  const [selected, select] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const code = lookCode(look);
  const saved = rack.looks.some(item => lookCode(item) === code);
  const full = rack.looks.length === WARDROBE_LIMIT;
  const draft = !full && !saved;
  const chosen = draft && selected === code ? undefined : rack.looks.find(item => lookCode(item) === selected) ?? rack.looks[0];
  const shown = chosen ?? look;
  const href = `#/gallery?look=${lookCode(shown)}`;
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== WARDROBE_KEY && event.key !== null) return;
      setRack(readWardrobe());
      setConfirm(false);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function show() {
    select(code);
    setOpen(true);
    setConfirm(false);
    setNotice("");
    dialog.current?.showModal();
  }
  function change(item: HeroLook, save: boolean) {
    const updated = updateWardrobe(item, save);
    setRack(updated);
    setConfirm(false);
    if (!updated.available || updated.full) {
      if (!open) show();
      return;
    }
    select(code);
    setNotice(save ? `${name(item)} saved on this browser.` : `${name(item)} removed.`);
    chime(save ? "mark" : "pick");
  }
  const button = <button type="button" className="wardrobe-save" data-saved={saved}
    aria-label={saved ? "Saved look" : "Save look"} title={saved ? "View saved look" : "Save look on this browser"}
    onClick={saved ? show : () => change(look, true)}>
    <Icon name="star" /><span>{saved ? "Saved" : "Save look"}</span>
  </button>;
  return <>
    {onUse ? <div className="wardrobe-tools">
      <button type="button" aria-label="Open wardrobe" aria-haspopup="dialog" onClick={show}>
        <Hanger />Wardrobe <b>{rack.looks.length}</b>
      </button>
      {button}
    </div> : button}
    <span role="status" className="sr-only">{!open && notice}</span>
    <dialog ref={dialog} className="wardrobe" aria-label="Wardrobe" onClose={() => { setOpen(false); setNotice(""); }}>
      <header>
        <h2><Hanger /> Wardrobe</h2><b>{rack.looks.length} / {WARDROBE_LIMIT}</b>
        <button type="button" className="btn" aria-label="Close wardrobe" onClick={() => dialog.current?.close()}>×</button>
      </header>
      {open && <>
        <div className="wardrobe-room">
          <div className="wardrobe-mirror">
            <Sparks />
            <Creature key={lookCode(shown)} genome={preview} look={shown} transparent />
            <div aria-live="polite">
              <strong>{name(shown)}</strong>
              <span>{BODY_PAINTS[shown.bodyPaint]!.name} · {MANTLES[shown.mantle]!.name} · {CRESTS[shown.crest]!.name}</span>
            </div>
          </div>
          <div className="wardrobe-rack" role="group" aria-label="Saved looks">
            {rack.looks.map((item, index) => <button key={lookCode(item)} type="button" className="wardrobe-slot"
              aria-pressed={item === chosen} aria-label={`Look ${index + 1}, ${describe(item)}`} title={describe(item)}
              onClick={() => { select(lookCode(item)); setConfirm(false); setNotice(""); chime("pick"); }}>
              <Creature genome={preview} look={item} transparent />
            </button>)}
            {draft && <button type="button" className="wardrobe-draft" aria-label="Unsaved look" aria-pressed={!chosen}
              onClick={() => { select(code); setConfirm(false); setNotice(""); chime("pick"); }}>
              <Creature genome={preview} look={look} transparent /><b>Draft</b>
            </button>}
            {Array.from({ length: WARDROBE_LIMIT - rack.looks.length - Number(draft) }, (_, i) =>
              <span key={i} aria-hidden="true"><Hanger /></span>)}
          </div>
        </div>
        <div className="wardrobe-note" role="status">
          {confirm ? `Remove ${name(shown)} from this browser?`
            : !rack.available ? "This browser couldn’t save changes. Share a link to keep this look."
            : !saved && full ? "Wardrobe full. Remove a saved look to make space."
            : notice || (chosen ? "Saved on this browser. Sharing sends only this look." : "Save this look on this browser to wear it again later.")}
        </div>
        <footer>
          {confirm && chosen ? <>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>Keep</button>
            <button type="button" className="btn wardrobe-remove" onClick={() => change(chosen, false)}>Remove look</button>
          </> : <>
            {chosen && <button type="button" className="btn" onClick={() => setConfirm(true)}>Remove</button>}
            <ShareButton href={href} title={`My ${name(shown)} design · Arkade Heroes`} label="Share" className="btn" />
            {!chosen && rack.available && <button type="button" className="btn primary" onClick={() => change(look, true)}>
              <Icon name="star" />Save this look
            </button>}
            {chosen && (onUse
              ? <button type="button" className="btn primary" onClick={() => { dialog.current?.close(); chime("pick"); onUse(chosen); }}>Use look</button>
              : <a className="btn primary" href={href}>Open in gallery</a>)}
          </>}
        </footer>
      </>}
    </dialog>
  </>;
}
