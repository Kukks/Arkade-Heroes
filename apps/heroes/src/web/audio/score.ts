// One continuous 16-bar theme. Combat adds a driving bass, a double-time harp and a drum line.
const chords = {
  D: [38, 57, 62, 66, 69], A: [33, 57, 61, 64, 69], Bm: [35, 54, 59, 62, 66],
  G: [31, 55, 59, 62, 67], Em: [40, 55, 59, 64, 67], Fsharp: [42, 57, 61, 66, 69],
} as const;
// In eighth notes, zero lets the last note ring and -1 leaves a breath.
const theme: [keyof typeof chords, number[]][] = [
  ["D",  [69, 0, 74, 0, 78, 76, 74, 0]],
  ["A",  [73, 0, 69, 0, 0, -1, 69, 73]],
  ["Bm", [74, 0, 78, 0, 81, 0, 83, 81]],
  ["G",  [79, 0, 0, 78, 76, 0, 74, 0]],
  ["D",  [69, 0, 74, 0, 78, 76, 78, 81]],
  ["Fsharp", [85, 0, 81, 0, 0, -1, 78, 76]],
  ["G",  [74, 0, 71, 74, 79, 0, 78, 0]],
  ["A",  [76, 0, 0, 0, -1, -1, 73, 76]],
  ["Bm", [78, 0, 0, 74, 71, 0, -1, 69]],
  ["G",  [67, 0, 71, 0, 74, 0, 78, 79]],
  ["Em", [76, 0, 0, 74, 71, 0, 67, 0]],
  ["A",  [69, 0, 73, 0, 76, 0, 81, 0]],
  ["G",  [83, 0, 81, 79, 78, 0, 74, 0]],
  ["A",  [76, 0, 0, 73, 69, 0, 73, 0]],
  ["D",  [74, 0, 0, 0, 0, -1, -1, -1]],
  ["A",  [-1, -1, -1, -1, -1, -1, 64, 66]],
];
const harp = [1, 2, 3, 2, 4, 3, 2, 3];
const pulse = 60 / 96 / 4;

export function startScore(ctx: AudioContext, fighting: () => boolean) {
  const bus = ctx.createGain();
  bus.gain.setValueAtTime(0, ctx.currentTime);
  bus.gain.linearRampToValueAtTime(1, ctx.currentTime + .12);
  bus.connect(ctx.destination);
  const echo = ctx.createDelay();
  echo.delayTime.value = pulse * 3;
  const send = ctx.createGain();
  send.gain.value = .18;
  send.connect(echo).connect(bus);
  const wave = (harmonics: number[]) => ctx.createPeriodicWave(new Float32Array(harmonics.length), Float32Array.from(harmonics));
  const reed = wave([0, 1, .17, .24, .04, .08, .02, .035]);
  const strings = wave([0, 1, .36, .12, .17, .04, .02]);
  const bass = wave([0, 1, .42, .16, .08]);
  function note(time: number, midi: number, duration: number, gain: number, voice?: PeriodicWave) {
    const osc = ctx.createOscillator(), amp = ctx.createGain();
    const end = time + duration;
    if (voice) {
      osc.setPeriodicWave(voice);
      osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    } else {
      osc.frequency.setValueAtTime(midi, time);
      osc.frequency.exponentialRampToValueAtTime(midi / 3, time + .092);
    }
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(gain, time + (voice === reed ? .024 : .006));
    if (voice === reed) amp.gain.linearRampToValueAtTime(gain * .62, end - .13);
    amp.gain.exponentialRampToValueAtTime(.00001, end);
    osc.connect(amp).connect(bus);
    if (voice === reed) amp.connect(send);
    osc.start(time);
    osc.stop(end + .01);
  }
  function play(step: number, time: number) {
    const [key, phrase] = theme[Math.floor(step / 16) % theme.length]!;
    const chord = chords[key], tick = step % 16, eighth = tick >> 1;
    const battle = fighting();
    if (tick % 2 === 0 && phrase[eighth]! > 0) {
      let length = 1;
      while (phrase[eighth + length] === 0) length++;
      note(time, phrase[eighth]!, length * 2 * pulse + .07, battle ? .022 : .018, reed);
    }
    if (battle || tick % 2 === 0) {
      const tone = harp[(battle ? tick : eighth) % harp.length]!;
      note(time, chord[tone]!, battle ? .33 : .95, tick % 4 === 0 ? .022 : .013, strings);
    }
    if (battle ? [0, 3, 6, 8, 11, 14].includes(tick) : tick % 8 === 0) {
      note(time, chord[0] + (battle && tick % 8 === 3 ? 12 : 0), battle ? .57 : 1.7, .036, bass);
    }
    if (battle && tick % 4 === 0) note(time, tick % 8 === 0 ? 164 : 294, .29, .046);
  }
  let step = 0, time = ctx.currentTime + .025;
  function fill() {
    const now = ctx.currentTime;
    if (time < now) time = now + .01;
    while (time < now + .19) {
      play(step++, time);
      time += pulse;
    }
  }
  fill();
  const timer = window.setInterval(fill, 80);
  return () => {
    clearInterval(timer);
    bus.gain.cancelScheduledValues(ctx.currentTime);
    bus.gain.setTargetAtTime(0, ctx.currentTime, .012);
    window.setTimeout(() => bus.disconnect(), 90);
  };
}
