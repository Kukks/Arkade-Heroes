import { useState } from "react";

let ctx: AudioContext | undefined;
let sound = false;
try { sound = localStorage.getItem("heroes.chimes") === "on"; } catch {}

const notes = {
  hit: [118], crit: [148, 296], dodge: [784], pick: [523, 784], fight: [294, 440, 587],
  win: [523, 659, 784, 1047], miss: [330, 247], mantle: [392, 523, 659, 784, 1047, 988, 1175, 1568],
};
export function chime(cue: keyof typeof notes) {
  if (!sound || !window.AudioContext) return;
  const audio = ctx ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume().catch(() => {});
  notes[cue].forEach((hz, i) => {
    const tone = audio.createOscillator(), gain = audio.createGain(), start = audio.currentTime + i * .085;
    tone.type = "triangle";
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(.055, start);
    gain.gain.exponentialRampToValueAtTime(.0001, start + .22);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + .24);
  });
}

export function SoundToggle() {
  const [on, setOn] = useState(sound);
  function toggle() {
    sound = !sound;
    setOn(sound);
    try { localStorage.setItem("heroes.chimes", sound ? "on" : "off"); } catch {}
    chime("pick");
  }
  return <button className="sound-toggle" aria-pressed={on} aria-label="Game sounds" title={on ? "Mute sounds" : "Enable sounds"} onClick={toggle}>
    <svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
      <path d="M2 9h4V7h2V5h2V3h3v18h-3v-2H8v-2H6v-2H2z"/>
      <path fill="none" stroke="currentColor" strokeWidth="2" d={on ? "M16 8q4 4 0 8m3-11q7 7 0 14" : "m16 9 6 6m0-6-6 6"}/>
    </svg>
  </button>;
}

const paths = {
  crown: "M1 4h3v2h2v2h2V4h2V1h2v3h2v4h2V6h2V4h3v6h-2v5H3v-5H1zM3 17h16v3H3z",
  roster: "M7 1h8v2h3v3h2v8h-3v3h-4v-6h3V8H6v3h3v6H5v-3H2V6h2V3h3zM2 17h3v2h12v-2h3v4H2z",
  play: "M1 3h2V1h5v2h6V1h5v2h2v16h-5v2h-3v-2H9v2H6v-2H1zm3 2v11h3V5zm6 1v10h2V6zm5-1v11h3V5z",
  trials: "M5 1h12v2h5v7h-3v3h-5v3h-2v2h5v3H5v-3h5v-2H8v-3H3v-3H0V3h5zm0 5H2v3h3zm12 0v3h3V6z",
  wallet: "M2 4h3V2h12v3H7v1h13v3H12v9h8v2H2zM14 11h8v5h-8zm2 1v2h2v-2z",
  arrow: "M5 2h4v2h3v2h3v2h3v2h2v2h-2v2h-3v2h-3v2H9v2H5z",
  star: "M9 1h4v4h2v2h6v4h-3v3h-2v3h2v4h-4v-2H8v2H4v-4h2v-3H4v-3H1V7h6V5h2z",
  book: "M1 3h8v2h4V3h8v15h-7v2H8v-2H1zm3 3v9h5V6zm9 0v9h5V6z",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 22 22" width="20" height="20" fill="currentColor" fillRule="evenodd" className="hud-icon" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function Sparks() {
  return <span aria-hidden="true" className="scene-sparks">{Array.from({ length: 28 }, (_, i) =>
    <i key={i} style={{ left: (i * 43 % 99) + "%", bottom: (i * 29 % 53) + "%", animationDelay: -i * .71 + "s", animationDuration: (4 + i % 5) + "s" }} />)}</span>;
}
