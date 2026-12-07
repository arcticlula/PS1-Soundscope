/*
 * A made-up tune, so you can try the effects without any music. It's 8 bars long and loops.
 */

const RATE = 44100;
const BEAT = Math.round((RATE * 60) / 108); // samples in a beat, at 108 beats a minute
const LENGTH = BEAT * 32;
const CHORDS = [ // a bass note and four notes above it, in Hz, for two bars each
  [55.0, 220.0, 261.63, 329.63, 392.0], // A minor 7
  [43.65, 174.61, 220.0, 261.63, 329.63], // F major 7
  [65.41, 196.0, 261.63, 329.63, 392.0], // C
  [49.0, 196.0, 246.94, 293.66, 392.0], // G
];

const sine = (hz, t) => Math.sin(2 * Math.PI * hz * t);

/** The tune as two lists of samples, from -1 to 1. */
export function makeTune() {
  const left = new Float32Array(LENGTH);
  const right = new Float32Array(LENGTH);

  // Add a sound. It starts on a beat, and pan goes from 0 (left) to 1 (right).
  // Anything past the end wraps round to the start, so the loop has no gap.
  function add(beat, seconds, pan, wave) {
    const start = Math.round(beat * BEAT);
    const count = Math.round(seconds * RATE);
    for (let i = 0; i < count; i++) {
      const fadeOut = Math.min(1, (count - i) / 200); // avoids a click at the end
      const v = wave(i / RATE) * fadeOut;
      const at = (start + i) % LENGTH;
      left[at] += v * (1 - pan);
      right[at] += v * pan;
    }
  }

  let seed = 1;
  let last = 0;
  function hiss() {
    seed = (seed * 16807) % 2147483647;
    const now = seed / 1073741824 - 1;
    const v = now - last; // takes out the low part of the noise
    last = now;
    return v;
  }

  for (let beat = 0; beat < 32; beat++) {
    add(beat, 0.4, 0.5, (t) => 1.5 * Math.sin(2 * Math.PI * (48 * t + 2.6 * (1 - Math.exp(-30 * t)))) * Math.exp(-9 * t));
    add(beat + 0.5, 0.08, beat % 2 ? 0.3 : 0.7, (t) => 0.22 * hiss() * Math.exp(-55 * t));
    if (beat % 2) add(beat, 0.25, 0.5, (t) => 0.4 * hiss() * Math.exp(-20 * t));
  }

  CHORDS.forEach(([bass, ...notes], n) => {
    const start = n * 8;
    for (let i = 0; i < 16; i++) {
      const hz = i % 4 === 3 ? bass * 2 : bass;
      add(start + i / 2, 0.27, 0.5, (t) => (
        0.6 * (sine(hz, t) + 0.5 * sine(2 * hz, t) + 0.2 * sine(3 * hz, t)) * Math.min(1, t * 200) * Math.exp(-4 * t)
      ));
    }
    for (const hz of notes) {
      // the two sides are slightly out of tune with each other, which turns the stereo effects
      const soft = (t) => 0.07 * Math.min(1, t * 3) * Math.min(1, (4.9 - t) * 2);
      add(start, 4.9, 0, (t) => soft(t) * sine(hz * 0.998, t));
      add(start, 4.9, 1, (t) => soft(t) * sine(hz * 1.002, t));
    }
    for (let i = 0; i < 32; i++) {
      const beat = start + i / 4;
      const hz = notes[[0, 2, 1, 3][i % 4]] * (i % 8 > 3 ? 4 : 2);
      const pan = 0.5 + 0.45 * Math.sin((Math.PI * beat) / 8);
      add(beat, 0.3, pan, (t) => (
        0.22 * (sine(hz, t) + 0.3 * sine(2 * hz, t)) * Math.min(1, t * 400) * Math.exp(-12 * t)
      ));
    }
  });

  let peak = 0;
  for (const side of [left, right]) for (const v of side) peak = Math.max(peak, Math.abs(v));
  for (const side of [left, right]) for (let i = 0; i < LENGTH; i++) side[i] *= 0.9 / peak;
  return [left, right];
}

/** The tune as a WAV file. */
export function makeDemo() {
  const [left, right] = makeTune();
  const bytes = LENGTH * 4;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // size of this part
  view.setUint16(20, 1, true); // plain samples
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 4, true); // bytes a second
  view.setUint16(32, 4, true); // bytes for both sides
  view.setUint16(34, 16, true); // bits
  text(36, 'data');
  view.setUint32(40, bytes, true);
  for (let i = 0; i < LENGTH; i++) {
    view.setInt16(44 + 4 * i, Math.round(left[i] * 32767), true);
    view.setInt16(46 + 4 * i, Math.round(right[i] * 32767), true);
  }
  return new Blob([view], { type: 'audio/wav' });
}
