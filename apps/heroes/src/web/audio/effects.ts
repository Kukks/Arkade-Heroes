export type Cue = "pick" | "fight" | "miss" | "win" | "mark" | "mantle" | "hit" | "crit" | "dodge"
  | "shield" | "drain" | "stun" | "burn" | "magic" | "power" | "stunned";

const motifs: Partial<Record<Cue, [secondsPerNote: number, ...midiNotes: number[]]>> = {
  pick:   [0.048, 74, 81],
  fight:  [0.065, 50, 57, 62, 69],
  miss:   [0.096, 59, 54, 47],
  win:    [0.078, 62, 66, 69, 74],
  mark:   [0.068, 66, 69, 74, 78, 81, 86],
  mantle: [0.077, 50, 57, 62, 66, 69, 74, 73, 76, 78, 81, 86],
};

const noise = new WeakMap<AudioContext, AudioBuffer>();

export function soundEffect(ctx: AudioContext, output: AudioNode, cue: Cue): void {
  const now = ctx.currentTime;
  function voice(node: AudioScheduledSourceNode, wave: AudioNode, start: number, duration: number, level: number) {
    const gain = ctx.createGain(), at = now + start;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + .003);
    gain.gain.exponentialRampToValueAtTime(level * .6, at + duration * .2);
    gain.gain.exponentialRampToValueAtTime(.0001, at + duration);
    wave.connect(gain).connect(output);
    node.start(at);
    node.stop(at + duration);
  }

  function tone(start: number, duration: number, level: number, hz: number, end = hz, type: OscillatorType = "triangle") {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(hz, now + start);
    osc.frequency.exponentialRampToValueAtTime(end, now + start + duration * .65);
    voice(osc, osc, start, duration, level);
  }

  function rush(start: number, duration: number, level: number, hz: number, end: number) {
    let buffer = noise.get(ctx);
    if (!buffer) {
      buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .4), ctx.sampleRate);
      const samples = buffer.getChannelData(0);
      let seed = 17;
      for (let i = 0; i < samples.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        samples[i] = seed / 0x80000000;
      }
      noise.set(ctx, buffer);
    }
    const air = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
    air.buffer = buffer;
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(hz, now + start);
    filter.frequency.exponentialRampToValueAtTime(end, now + start + duration);
    voice(air, air.connect(filter), start, duration, level);
  }

  const motif = motifs[cue];
  if (motif) {
    const [step, ...notes] = motif;
    notes.forEach((note, i) => {
      const hz = 440 * 2 ** ((note - 69) / 12);
      const last = i === notes.length - 1;
      tone(i * step, last ? step * 4 : step * 2.5, .068, hz);
      tone(i * step, step * 1.8, .021, hz * 2.01, hz * 2, "sine");
      if (last && cue !== "pick") tone(i * step, step * 4, .041, hz / 2);
    });
    return;
  }

  switch (cue) {
    case "hit":
    case "power":
    case "crit":
      rush(0, .09, .074, 3400, 480);
      tone(0, cue === "hit" ? .16 : .25, .115, 245, 58);
      if (cue === "power") tone(.068, .29, .085, 134, 45);
      if (cue === "crit") {
        tone(.045, .18, .056, 587, 880);
        tone(.097, .24, .047, 1175);
      }
      break;
    case "shield":
      rush(0, .12, .09, 4200, 820);
      tone(0, .27, .067, 440);
      tone(.01, .35, .038, 1196, 1175, "sine");
      tone(.02, .19, .018, 2034, 2017, "sine");
      break;
    case "dodge":
      rush(0, .29, .104, 1320, 6200);
      tone(.012, .15, .043, 390, 1050, "sine");
      break;
    case "drain":
      tone(0, .22, .074, 494, 147);
      tone(.10, .33, .072, 220, 880);
      tone(.26, .21, .044, 1175);
      break;
    case "burn":
      rush(0, .36, .12, 1180, 174);
      tone(0, .26, .064, 131, 72);
      for (const t of [.038, .09, .212]) rush(t, .041, .073, 4300, 1600);
      break;
    case "stun":
      rush(0, .16, .08, 5200, 2020);
      for (const [i, hz] of [880, 1175, 1480].entries()) tone(i * .037, .28, .043, hz, hz * 1.012, "sine");
      break;
    case "stunned":
      tone(0, .18, .069, 370, 277);
      tone(.12, .27, .064, 277, 185);
      break;
    case "magic":
      tone(0, .19, .073, 294, 1175);
      tone(.085, .27, .059, 880);
      tone(.15, .29, .035, 1320);
      break;
  }
}
