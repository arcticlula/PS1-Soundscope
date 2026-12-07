/*
 * The 24 effects, ported from ../../tools/reference.py (see ../../EFFECTS.md).
 * No browser features are used here, so this file also runs in Node.
 *
 * Everything is 32-bit integer maths, and "| 0" and Math.imul wrap like the original.
 * Each frame fills a list of shapes in the order they are ADDED. Draw them in the
 * opposite order: last added, first drawn (gpu.js does this).
 *
 * Angles: 4096 = full circle. Sine and cosine: 4096 = 1.0.
 * Colours: red | green << 8 | blue << 16.
 */

/** Controller buttons, with the same bits as a PS1 controller. */
export const PAD = {
  L2: 0x0001, R2: 0x0002, L1: 0x0004, R1: 0x0008,
  TRIANGLE: 0x0010, CIRCLE: 0x0020, CROSS: 0x0040, SQUARE: 0x0080,
  SELECT: 0x0100, START: 0x0800,
  UP: 0x1000, RIGHT: 0x2000, DOWN: 0x4000, LEFT: 0x8000,
};

/** Which effect is at each position in the Left/Right order. */
export const ORDER = [0, 1, 4, 9, 2, 5, 3, 6, 7, 8, 15, 11, 10, 16, 23, 13, 12, 17, 18, 19, 20, 14, 21, 22];

/** Names by position. */
export const NAMES = [
  'Filled wave', 'Colour bar', 'Stereo ribbon', 'Filled spectrum', 'Stereo bow', 'Slanted wave',
  'Flower disc', 'Thin wave', 'Mirrored spectrum', 'Stereo line', 'Chunky', 'Dancing thunder',
  'Stereo butterfly', 'Cylinders', 'Low res wave', 'Parting waves', 'Stereo squiggly', 'Triangles',
  'Rings', 'Pipes', 'Rainbow tunnel', 'Stereo squares', 'Spinning cones', 'Radar',
];

/** Frames between sound updates for each speed setting. */
export const SPEEDS = {
  pal: [1, 2, 3, 4, 5, 10, 15, 25, 50],
  ntsc: [1, 2, 4, 6, 12, 15, 20, 30, 60],
};

export const GAIN_MIN = 16;
export const GAIN_MAX = 768;
export const FADE_NORMAL = 0xff00; // takes the whole old picture away
export const FADE_TRAILS = 0x0800; // takes away 1 of the 31 brightness steps
const SAMPLES = 512;

// --- maths ------------------------------------------------------------------------------

const div = (a, b) => (a / b) | 0; // rounds toward zero
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

const QUARTER = new Int32Array(1024);
for (let i = 0; i < 1024; i++) QUARTER[i] = Math.floor(4096 * Math.sin((Math.PI / 2) * (i / 1024)) + 0.5);

export function rsin(a) {
  if (a < 0) return -rsin(-a);
  a &= 0xfff;
  if (a < 0x400) return QUARTER[a];
  if (a < 0x800) return QUARTER[0x7ff - a];
  if (a < 0xc00) return -QUARTER[a - 0x800];
  return -QUARTER[0xfff - a];
}

export function rcos(a) {
  a = Math.abs(a) & 0xfff;
  if (a < 0x400) return QUARTER[0x3ff - a];
  if (a < 0x800) return -QUARTER[a - 0x400];
  if (a < 0xc00) return -QUARTER[0xbff - a];
  return QUARTER[a - 0xc00];
}

const SQRT_STEPS = [1, 2, 3, 4, 4, 5, 6];

/** About 64 * sqrt(a), with the original's rounding errors. */
export function sqrt12(a) {
  a |= 0;
  if (a === 0) return 0;
  const v = 8 - Math.clz32(a < 0 ? ~a : a);
  let s;
  if (v >= 0) {
    s = v >> 1;
    a >>= 2 * s;
  } else {
    s = (v >> 1) + 1;
    a = s < 0 ? a << (-2 * s) : a >> (2 * s);
  }
  let x = (a + 0x5d50ad) | 0;
  let y = (a - 0x5d50ad) | 0;
  for (const i of SQRT_STEPS) {
    const dx = y >> i;
    const dy = x >> i;
    if (y >= 0) {
      x = (x - dx) | 0;
      y = (y - dy) | 0;
    } else {
      x = (x + dx) | 0;
      y = (y + dy) | 0;
    }
  }
  s -= 6;
  return s >= 0 ? x << s : x >> -s;
}

const SIN_STEPS = [511, 302, 159, 81, 41, 20];

/** The rough sine the stereo butterfly uses, for 0 <= a < 1024. It gives -56 at 0. */
function roughSin(a) {
  let x = 0x9b7;
  let y = 0;
  for (let i = 0; i < 6; i++) {
    const dx = y >> i;
    const dy = x >> i;
    if (a >= 0) {
      x -= dx;
      y += dy;
      a -= SIN_STEPS[i];
    } else {
      x += dx;
      y -= dy;
      a += SIN_STEPS[i];
    }
  }
  return y + ((a * x) >> 12);
}

/** -1 for a point in the upper half (a negative angle), otherwise 0. */
function halfTurn(x, y) {
  return y < 0 && !(x > 0 && Math.floor((-y * 4096) / x) < 4) ? -1 : 0;
}

// --- colour -----------------------------------------------------------------------------

const rgb = (r, g, b) => r | (g << 8) | (b << 16);
const BLACK = 0;
const WHITE = 0xffffff;
const RED = rgb(255, 0, 0);
const YELLOW = rgb(255, 255, 0);
const ORANGE = rgb(255, 128, 0);
const GOLD = rgb(255, 192, 0);
const AMBER = rgb(255, 224, 0);
const DARK_RED = rgb(160, 0, 0);
const DARKER_RED = rgb(128, 0, 0);
const MARK_BLUE = rgb(0, 32, 255);
const MIDDLE_BLUE = rgb(0, 128, 255);

/** Hue, saturation and value, 0..255 each. */
class Hsv {
  constructor(colour) {
    const r = colour & 255;
    const g = (colour >> 8) & 255;
    const b = (colour >> 16) & 255;
    const hi = Math.max(r, g, b);
    const span = hi - Math.min(r, g, b);
    const part = (c) => div(div((hi - c) * 256, 6), span);
    this.v = hi;
    this.s = hi ? Math.min(255, div(span * 256, hi)) : 0;
    this.h = 0;
    if (this.s) {
      if (r === hi) this.h = part(b) - part(g);
      else if (g === hi) this.h = part(r) - part(b) + 85;
      else this.h = part(g) - part(r) + 170;
      if (this.h < 0) this.h += 256;
    }
  }

  rgb() {
    const { v, s } = this;
    if (s === 0) return rgb(v, v, v);
    const h = (this.h &= 0xff);
    const top = div(v << 16, 6);
    const rise = div(0x10000 - s * 256, 6);
    const low = v * rise;
    const up = (from) => v * (rise + s * (h - from));
    const down = (from) => v * (0x2aaa - s * (h - from));
    const k = div(h, 6) * 6;
    let r;
    let g;
    let b;
    if (k < 43) [r, g, b] = [top, up(0), low];
    else if (k < 86) [r, g, b] = [down(42), top, low];
    else if (k < 129) [r, g, b] = [low, top, up(85)];
    else if (k < 171) [r, g, b] = [low, down(128), top];
    else if (k < 214) [r, g, b] = [up(170), low, top];
    else [r, g, b] = [top, low, down(213)];
    const out = (c) => clamp(div(c * 6, 65536), 0, 255);
    return rgb(out(r), out(g), out(b));
  }
}

function rotate(colour, turn) {
  const c = new Hsv(colour);
  c.h += turn;
  return c.rgb();
}

function brighter(colour) {
  const add = (shift) => Math.min(255, ((colour >> shift) & 255) + 20);
  return rgb(add(0), add(8), add(16));
}

// --- shapes -----------------------------------------------------------------------------

/** Numbers per shape: the code, then colour, x and y for up to four corners. */
export const STRIDE = 13;

/**
 * A list of shapes in one fixed-size array. The code is the PS1's GPU command, where
 * adding 2 makes a shape semi-transparent:
 *   0x40 flat line   0x50 shaded line   0x28 flat box
 *   0x30 shaded triangle   0x38 shaded quad (two triangles: corners 1-2-3 and 2-3-4)
 * Code 0 isn't a shape. It sets how semi-transparent shapes mix with the picture:
 *   0 = half + half   1 = add   2 = subtract   3 = add a quarter
 */
export class Shapes {
  constructor(max = 4096) {
    this.data = new Int32Array(max * STRIDE);
    this.count = 0;
  }

  clear() {
    this.count = 0;
  }

  mode(n) {
    const o = this.count++ * STRIDE;
    this.data[o] = 0;
    this.data[o + 1] = n;
  }

  corner(o, c, x, y) {
    this.data[o] = c;
    this.data[o + 1] = x;
    this.data[o + 2] = y;
  }

  line(x0, y0, c0, x1, y1, c1, blend = false) {
    const o = this.count++ * STRIDE;
    this.data[o] = blend ? 0x52 : 0x50;
    this.corner(o + 1, c0, x0, y0);
    this.corner(o + 4, c1, x1, y1);
  }

  flatLine(x0, y0, x1, y1, c, blend = false) {
    const o = this.count++ * STRIDE;
    this.data[o] = blend ? 0x42 : 0x40;
    this.corner(o + 1, c, x0, y0);
    this.corner(o + 4, c, x1, y1);
  }

  box(x0, y0, x1, y1, c, blend = false) {
    const o = this.count++ * STRIDE;
    this.data[o] = blend ? 0x2a : 0x28;
    this.corner(o + 1, c, x0, y0);
    this.corner(o + 4, c, x1, y0);
    this.corner(o + 7, c, x0, y1);
    this.corner(o + 10, c, x1, y1);
  }

  triangle(blend, c0, x0, y0, c1, x1, y1, c2, x2, y2) {
    const o = this.count++ * STRIDE;
    this.data[o] = blend ? 0x32 : 0x30;
    this.corner(o + 1, c0, x0, y0);
    this.corner(o + 4, c1, x1, y1);
    this.corner(o + 7, c2, x2, y2);
  }

  quad(blend, c0, x0, y0, c1, x1, y1, c2, x2, y2, c3, x3, y3) {
    const o = this.count++ * STRIDE;
    this.data[o] = blend ? 0x3a : 0x38;
    this.corner(o + 1, c0, x0, y0);
    this.corner(o + 4, c1, x1, y1);
    this.corner(o + 7, c2, x2, y2);
    this.corner(o + 10, c3, x3, y3);
  }
}

// --- tables -----------------------------------------------------------------------------

/**
 * The number tables for the frequency effects.
 * edges and curve come from formulas. weights boosts the higher bands: these are my own
 * values, with a similar shape to the original's.
 */
export function makeTables() {
  const edges = Array.from({ length: 65 }, (_, k) => Math.round(128 * (101 ** (k / 64) - 1)));
  const top = Math.log(1 + 1023 / 8);
  const curve = Array.from({ length: 1024 }, (_, i) => Math.round((255 * Math.log(1 + i / 8)) / top));
  const weights = Array.from({ length: 64 }, (_, b) => {
    const w = 2.25 * (b + 1) + 10.2 * Math.max(0, b - 39);
    return Math.round(b === 62 ? w / 2 : b === 63 ? w / 4 : w);
  });
  return { edges, curve, weights };
}

// --- the effects ------------------------------------------------------------------------

const FFT_SIZE = 256;
const FFT_COS = Int32Array.from({ length: FFT_SIZE }, (_, i) => rcos(-16 * i));
const FFT_SIN = Int32Array.from({ length: FFT_SIZE }, (_, i) => rsin(-16 * i));
const BIT_REVERSED = Int32Array.from({ length: FFT_SIZE }, (_, i) => {
  let r = 0;
  for (let b = 0; b < 8; b++) r |= ((i >> b) & 1) << (7 - b);
  return r;
});

const GROUP_LAST = [1, 3, 7, 15, 31, 63];
const GROUP_WEIGHT = [32, 16, 8, 4, 2, 1];
const ROW_WIDTH = [120, 100, 80, 60, 40, 20];
const ROW_GAP = [400, 300, 200, 100, 50, 32];
const RING_SIZE = [70, 45, 20];
const RING_TURN = [0, -256, -512];
const RING_DOT = [10, 5, 2];
const PEN_MAX = 0x6f0;
const FAN_LIMIT = 0x11170000;

export class Scope {
  /**
   * @param tables from makeTables()
   * @param video 'pal' (640 x 512, 50 frames a second) or 'ntsc' (640 x 480, 60)
   * @param random a function like Math.random
   */
  constructor(tables = makeTables(), video = 'pal', random = Math.random) {
    this.tables = tables;
    this.random = random;
    this.shapes = new Shapes();

    // settings
    this.position = 0;
    this.gain = 256; // sensitivity
    this.hue = 0; // 0..0xffff is one turn
    this.speed = 0; // index into SPEEDS
    this.fade = FADE_NORMAL;
    this.shuffle = 0; // frames of shuffling left
    this.lastPad = 0;
    this.opening = false;
    this.marksFor = 0; // frames left to show the sensitivity marks
    this.marksOut = 1; // 1 after turning it up, -1 after turning it down

    // sound
    this.wantSound = true; // ask for new samples before the next frame
    this.rawL = new Int16Array(SAMPLES);
    this.rawR = new Int16Array(SAMPLES);
    this.L = new Int32Array(SAMPLES);
    this.R = new Int32Array(SAMPLES);
    this.S = new Int32Array(SAMPLES); // left + right
    this.re = new Int32Array(FFT_SIZE);
    this.im = new Int32Array(FFT_SIZE);
    this.swap = new Int32Array(FFT_SIZE);
    this.peaks = new Int32Array(64);
    this.group = new Int32Array(6);

    // what the effects remember
    this.frameNo = 0;
    this.col = new Int32Array(7);
    this.ringTurn = 0;
    this.ringNow = 0;
    this.ringWave = [0, 1, 2].map(() => new Int32Array(SAMPLES));
    this.tunnelHold = 0;
    this.coneAngle = new Int32Array(6);
    this.coneTurn = 0;
    this.sweep = 0;
    this.sweepHold = 0;
    this.penFrames = 0;
    this.penCrossings = 0; // sign changes in the last frame
    this.penBefore = 0; // and in the one before it

    this.setVideo(video);
  }

  setVideo(video) {
    this.video = video;
    this.height = video === 'pal' ? 512 : 480;
    this.mid = this.height >> 1;
    this.fps = video === 'pal' ? 50 : 60;
    this.newPenPath();
  }

  /** Call when the effects first appear: long trails make the old picture melt away. */
  open() {
    this.opening = true;
  }

  // --- controls

  /** Apply the buttons held down during this frame (a mix of PAD values). Call once a frame. */
  control(pad) {
    const pressed = pad & ~this.lastPad;
    this.lastPad = pad;
    const cross = pad & PAD.CROSS;
    if (pressed & PAD.LEFT) this.move(-1);
    else if (pressed & PAD.RIGHT) this.move(1);
    else if (pressed & PAD.UP && !cross) this.speed = Math.max(0, this.speed - 1);
    else if (pressed & PAD.DOWN && !cross) this.speed = Math.min(SPEEDS.pal.length - 1, this.speed + 1);
    else if (pressed & PAD.CIRCLE) this.shuffle = 35;

    if (pad & PAD.SQUARE) this.hue = (this.hue + 0x400) & 0xffff;

    if (pad & PAD.TRIANGLE || this.opening) this.fade = FADE_TRAILS;
    else this.fade = this.fade > 0x7fff ? FADE_NORMAL : this.fade + 100;
    this.opening = false;

    if (cross && pad & PAD.DOWN) this.setGain(this.gain - 1 - (this.gain >> 5));
    else if (cross && pad & PAD.UP) this.setGain(this.gain + 1 + (this.gain >> 5));
  }

  move(by) {
    this.position = (this.position + by + ORDER.length) % ORDER.length;
  }

  /** Change the sensitivity and show the marks at the edges of the picture. */
  setGain(gain) {
    this.marksOut = gain < this.gain ? -1 : 1;
    this.marksFor = 60;
    this.gain = clamp(gain, GAIN_MIN, GAIN_MAX);
  }

  // --- sound

  /** Use these samples: 512 a side, signed 16-bit. Call before frame() when wantSound is true. */
  loadSound(rawL, rawR) {
    this.rawL.set(rawL);
    this.rawR.set(rawR);
    this.wantSound = false;
  }

  scaleSound() {
    for (let i = 0; i < SAMPLES; i++) {
      this.L[i] = Math.imul(this.rawL[i], this.gain) >> 8;
      this.R[i] = Math.imul(this.rawR[i], this.gain) >> 8;
      this.S[i] = this.L[i] + this.R[i];
    }
  }

  /** 256-point FFT of the first 256 samples. It can overflow, as it does in the original. */
  fft() {
    const { re, im, swap } = this;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = this.S[i] >> 1;
      im[i] = 0;
    }
    for (let half = FFT_SIZE >> 1, step = 1; half > 0; half >>= 1, step <<= 1) {
      for (let base = 0; base < FFT_SIZE; base += 2 * half) {
        for (let k = 0; k < half; k++) {
          const a = base + k;
          const b = a + half;
          const dr = (re[a] - re[b]) | 0;
          const di = (im[a] - im[b]) | 0;
          re[a] += re[b];
          im[a] += im[b];
          const c = FFT_COS[k * step];
          const s = FFT_SIN[k * step];
          re[b] = (Math.imul(dr, c) - Math.imul(di, s)) >> 12;
          im[b] = (Math.imul(dr, s) + Math.imul(di, c)) >> 12;
        }
      }
    }
    for (const part of [re, im]) {
      swap.set(part);
      for (let i = 0; i < FFT_SIZE; i++) part[i] = swap[BIT_REVERSED[i]] >> 7;
    }
  }

  magnitude(n) {
    return sqrt12(Math.imul(this.re[n], this.re[n]) + Math.imul(this.im[n], this.im[n]));
  }

  storeBand(b, magnitude) {
    const v = Math.min(1023, Math.imul(magnitude >> 11, this.tables.weights[b]) >>> 7);
    this.peaks[b] = Math.max(div(this.peaks[b] * 85, 100), this.tables.curve[v]);
  }

  /** 64 bands: the first 64 FFT bins. */
  spectrumLinear() {
    this.fft();
    for (let b = 0; b < 64; b++) this.storeBand(b, this.magnitude(b));
  }

  /** 64 bands, narrow at the bottom: each is the average magnitude between two edges. */
  spectrumLog() {
    this.fft();
    const { edges } = this.tables;
    let prevEdge = edges[0];
    let bin = 0; // the last whole bin we passed, and its position (100 per bin)
    let binAt = 0;
    let here = this.magnitude(0);
    const at = (edge) => {
      const m = this.magnitude(bin);
      return m + div(Math.imul(this.magnitude(bin + 1) - m, edge - binAt), 100);
    };
    for (let b = 0; b < 64; b++) {
      const edge = edges[b + 1];
      let area;
      if (edge < binAt + 100) {
        const now = at(edge);
        area = div(Math.imul(here + now, edge - prevEdge), 2);
        here = now;
      } else {
        area = div(Math.imul(here + this.magnitude(bin + 1), binAt + 100 - prevEdge), 2);
        bin++;
        binAt += 100;
        while (edge >= binAt + 100) {
          here = this.magnitude(bin + 1);
          area = (area + Math.imul(here + this.magnitude(bin), 50)) | 0;
          bin++;
          binAt += 100;
        }
        if (binAt < edge) {
          const now = at(edge);
          area = (area + div(Math.imul(now + this.magnitude(bin), edge - binAt), 2)) | 0;
          here = now;
        }
      }
      this.storeBand(b, div(area, edge - prevEdge));
      prevEdge = edge;
    }
  }

  /** Fill group[] with the six frequency groups and return their total. */
  groups() {
    let total = 0;
    for (let g = 0, b = 0; g < 6; g++) {
      let sum = 0;
      for (; b <= GROUP_LAST[g]; b++) sum += this.peaks[b];
      this.group[g] = sum * GROUP_WEIGHT[g];
      total += this.group[g];
    }
    return total;
  }

  /** Like groups(), but six equal groups when it is silent. */
  groupsOrEqual() {
    const total = this.groups();
    if (total) return total;
    this.group.fill(1);
    return 6;
  }

  // --- colours

  updateColours(effect) {
    const turn = this.hue >> 8;
    const { col } = this;
    switch (effect) {
      case 0: case 10: case 11: case 13:
        col[0] = rotate(RED, turn);
        col[1] = rotate(YELLOW, turn);
        break;
      case 1:
        col[0] = rotate(RED, turn);
        col[2] = rotate(ORANGE, turn);
        break;
      case 2: case 3: case 4: case 5: case 9:
        col[0] = rotate(RED, turn);
        col[3] = rotate(GOLD, turn);
        break;
      case 6: case 8:
        col[3] = rotate(GOLD, turn);
        break;
      case 7:
        col[6] = rotate(AMBER, turn);
        col[4] = rotate(DARK_RED, turn + 4);
        col[5] = rotate(DARKER_RED, turn + 4);
        break;
      case 12: case 14:
        col[0] = brighter(rotate(RED, turn));
        col[1] = brighter(rotate(YELLOW, turn));
        break;
      case 15:
        col[0] = rotate(RED, turn);
        col[1] = brighter(rotate(YELLOW, turn));
        break;
      case 16: case 17: case 18: {
        const tint = new Hsv(RED);
        const rings = effect === 18;
        tint.h += turn;
        if (rings) tint.s -= 20;
        for (let k = 0; k < (rings ? 3 : 6); k++) {
          col[k] = tint.rgb();
          tint.h += rings ? 10 : 20;
        }
        break;
      }
      case 19: case 22: case 23: {
        const tint = new Hsv(RED);
        tint.h += turn;
        tint.s -= effect === 23 ? 20 : 30;
        col[0] = tint.rgb();
        break;
      }
      default: // 20 and 21 make their own
    }
  }

  // --- one frame

  /** Build the next frame. Returns the shapes, in the order they were added. */
  frame() {
    const out = this.shapes;
    out.clear();
    if (this.shuffle) {
      this.fade = FADE_NORMAL;
      this.shuffle--;
      if (!(this.frameNo & 1)) this.pickRandom();
    }
    this.scaleSound();
    const effect = ORDER[this.position];
    this.updateColours(effect);
    this.drawMarks(out);
    this[`effect${effect}`](out);
    const speed = this.speed === 0 && this.fade !== FADE_NORMAL ? 1 : this.speed;
    if (this.frameNo % SPEEDS[this.video][speed] === 0) this.wantSound = true;
    this.frameNo++;
    return out;
  }

  pickRandom() {
    const n = Math.floor(this.random() * (ORDER.length - 1));
    this.position = n < this.position ? n : n + 1;
  }

  /**
   * A blue line across the middle, and marks at both edges that are further apart when the
   * sensitivity is higher. They are added first, so they end up on top.
   */
  drawMarks(out) {
    if (!this.marksFor) return;
    this.marksFor--;
    const { gain, mid } = this;
    out.flatLine(0, mid, 640, mid, MIDDLE_BLUE);
    const gap = gain >> clamp(27 - Math.clz32(gain), 0, 5); // about 16 to 31, for any gain
    for (let j = 1; j <= 8; j++) {
      const at = 2 * j * gap;
      if (at >= mid) break;
      const lit = at + 4 * this.marksOut;
      const dark = at - 4 * this.marksOut;
      for (const way of [1, -1]) {
        for (const x of [0, 576]) {
          const y0 = mid + way * lit;
          const y1 = mid + way * dark;
          out.quad(false, MARK_BLUE, x, y0, MARK_BLUE, x + 64, y0, BLACK, x, y1, BLACK, x + 64, y1);
        }
      }
    }
  }

  // ">> 11" doubles the radius on purpose
  spotX(r, angle) {
    return (Math.imul(r, rcos(angle)) >> 11) + 320;
  }

  spotY(r, angle) {
    return (Math.imul(r, rsin(angle)) >> 11) + this.mid;
  }

  /** Filled wave */
  effect0(out) {
    const { S, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) {
      out.line(64 + i, mid, col[0], 64 + i, mid + clamp(S[i] >> 7, -255, 255), col[1]);
    }
  }

  /** Colour bar: the wave changes the green part at the top and the red part at the bottom */
  effect1(out) {
    const { S, mid, col } = this;
    const h = this.video === 'pal' ? 47 : 40;
    for (let i = 0; i < SAMPLES; i++) {
      const v = clamp((S[i] >> 7) + 128, 0, 255);
      out.line(64 + i, mid - h, (col[0] & 0xff00ff) | (v << 8), 64 + i, mid + h, (col[2] & 0xffff00) | v);
    }
  }

  /** Stereo bow */
  effect2(out) {
    const { L, R, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) out.line(320, mid, col[0], (L[i] >> 6) + 320, mid + (R[i] >> 6), col[3]);
  }

  /** Flower disc */
  effect3(out) {
    const { S, mid, col } = this;
    const x = (i) => this.spotX((S[i] >> 9) + 50, -1024 + 8 * i);
    const y = (i) => this.spotY((S[i] >> 9) + 50, -1024 + 8 * i);
    for (let n = 1; n <= SAMPLES; n++) {
      const i = n % SAMPLES;
      out.triangle(false, col[0], 320, mid, col[3], x(n - 1), y(n - 1), col[3], x(i), y(i));
    }
  }

  /** Stereo ribbon */
  effect4(out) {
    const { L, R, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) {
      out.line(64 + i, mid + (L[i] >> 7), col[0], 64 + i, mid + (R[i] >> 7), col[3]);
    }
  }

  /** Slanted wave */
  effect5(out) {
    const { S, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) {
      const y = mid + (S[i] >> 7);
      out.line(60 + i, y, col[3], 68 + i, y + 8, col[0]);
    }
  }

  /** Thin wave */
  effect6(out) {
    const { S, mid, col } = this;
    for (let i = 0; i < SAMPLES - 1; i++) {
      out.line(64 + i, (S[i] >> 7) + mid, col[3], 64 + i, (S[i + 1] >> 7) + mid, col[3]);
    }
  }

  /** Mirrored spectrum */
  effect7(out) {
    const { mid, col, peaks } = this;
    this.spectrumLog();
    for (let b = 0; b < 64; b++) {
      const h = Math.min(255, peaks[b] * 2);
      const x = 72 + 8 * b;
      out.quad(false, col[5], x, mid + h, col[6], x - 18, mid, col[6], x + 18, mid, col[4], x, mid - h);
    }
  }

  /** Stereo line */
  effect8(out) {
    const { L, R, mid, col } = this;
    let x0 = 0;
    let y0 = 0;
    let c0 = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const x = L[i] >> 6;
      const y = -R[i] >> 6;
      const d = sqrt12(Math.imul(Math.imul(x, x) + Math.imul(y, y), 4096)) >> 12;
      const g = clamp(i ? ((256 - d) * 3) >> 2 : div((150 - d) * 192, 150), 0, 192);
      const c = (col[3] & 0xff00ff) | (g << 8);
      if (i) out.line(x0, y0, c0, x + 320, y + mid, c);
      x0 = x + 320;
      y0 = y + mid;
      c0 = c;
    }
  }

  /** Filled spectrum */
  effect9(out) {
    const { col, peaks } = this;
    this.spectrumLog();
    const base = this.mid + (this.video === 'pal' ? 71 : 60);
    for (let b = 0; b < 63; b++) {
      const x = 68 + 8 * b;
      const h0 = Math.min(base, peaks[b] * 2);
      const h1 = Math.min(base, peaks[b + 1] * 2);
      out.quad(false, col[0], x, base, col[3], x, base - h0, col[0], x + 8, base, col[3], x + 8, base - h1);
    }
    out.quad(false, col[0], 64, base, col[0], 576, base, col[0], 64, base + 1, col[0], 576, base + 1);
  }

  /** Stereo butterfly. The area limit has the original's two mistakes: see EFFECTS.md. */
  effect10(out) {
    const { L, R, mid, col } = this;
    const limit = mid - 30;
    let area = 0;
    let far = 0;
    let turn = 0;
    let x0 = 0;
    let y0 = 0;
    for (let i = 0; i < 170; i++) {
      const x = clamp(L[i] >> 6, -290, 290);
      const y = clamp(R[i] >> 6, -limit, limit);
      const before = far;
      const half = halfTurn(x, y);
      far = sqrt12(x * x + y * y) >> 6;
      if (i === 0) {
        turn = half;
      } else {
        turn = Math.abs(turn - half);
        area = (area + Math.abs(Math.imul(Math.imul(before, far), roughSin(turn)))) | 0;
        if (area > FAN_LIMIT) break;
        out.triangle(true, col[0], 320, mid, col[1], x0 + 320, y0 + mid, col[1], x + 320, y + mid);
      }
      x0 = x;
      y0 = y;
    }
    out.mode(0);
  }

  /** Dancing thunder */
  effect11(out) {
    const { S, col } = this;
    for (let y = 0; y < this.height; y++) {
      const x = (S[y] >> 7) + 320;
      const dot = (S[y] >> 9) + 320;
      out.flatLine(dot, y, dot, y, WHITE);
      out.line(x - 100, y, BLACK, x, y, col[1], true);
      out.line(x, y, col[1], x + 100, y, BLACK, true);
    }
    out.mode(1);
  }

  /** Stereo squiggly */
  effect12(out) {
    const { L, R, mid, col } = this;
    const x = (i) => L[i] >> 6;
    const y = (i) => -R[i] >> 6;
    const inner = (v) => div(v * 210, 256);
    for (let i = 1; i < 256; i++) {
      const [ax, ay, bx, by] = [x(i - 1), y(i - 1), x(i), y(i)];
      out.quad(true,
        BLACK, inner(ax) + 320, mid + inner(ay), col[0], ax + 320, mid + ay,
        BLACK, inner(bx) + 320, mid + inner(by), col[0], bx + 320, mid + by);
    }
    out.mode(1);
  }

  /** Parting waves */
  effect13(out) {
    const { L, R, col, height } = this;
    let away = 0;
    for (let y = 0; y < height; y++) away += Math.abs(L[y]) + Math.abs(R[y]);
    away >>= 14;
    const glow = (x, y) => {
      out.line(x - 100, y, BLACK, x, y, col[1]);
      out.line(x, y, col[1], x + 100, y, BLACK);
    };
    for (let y = 0; y < height; y++) {
      const left = (L[y] >> 6) - away + 320;
      const right = (R[y] >> 6) + away + 320;
      glow(y & 1 ? left : right, y);
      glow(y & 1 ? right : left, y);
    }
    out.mode(0);
  }

  /** Stereo squares */
  effect14(out) {
    const { L, R, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) {
      const dx = L[i] >> 6;
      const dy = R[i] >> 6;
      const r = sqrt12(Math.imul(dx, dx) + Math.imul(dy, dy)) >> 10 || 1;
      const x = dx + 320;
      const y = dy + mid;
      out.quad(true, col[0], x - r, y - r, col[1], x + r, y - r, col[0], x - r, y + r, col[1], x + r, y + r);
    }
    out.mode(1);
  }

  /** A grid for effects 15 and 23: the more samples a cell holds, the brighter it is. */
  cells(out, across, rows, shift, full, soft) {
    const { S, mid, col } = this;
    const tall = div(this.height + rows - 1, rows);
    const half = tall >> 1;
    const middle = rows >> 1;
    const usable = 2 * middle; // 14 of the 15 rows, or all 30
    const count = new Int32Array(rows);
    for (let c = 0; c * across < SAMPLES; c++) {
      count.fill(0);
      for (let i = c * across; i < (c + 1) * across; i++) {
        const k = div(-S[i], 1 << shift) + middle;
        if (k >= 0 && k < usable) count[k]++;
      }
      for (let k = 0; k < rows; k++) {
        if (!count[k]) continue;
        const lit = Math.min(count[k] * 4, full);
        const dim = (from) => div(((col[0] >> from) & 255) * lit, full) << from;
        const colour = dim(0) | dim(8) | dim(16);
        const x = 64 + c * across;
        const y = mid - (k - middle) * tall;
        if (soft) out.box(x - 10, y - 10 - half, x + across + 10, y + half + 10, colour, true);
        else out.box(x, y - half, x + across, y - half + tall, colour);
      }
    }
  }

  /** Chunky */
  effect15(out) {
    const { S, mid, col } = this;
    for (let i = 0; i < SAMPLES; i++) {
      const y = (S[i] >> 7) + mid;
      out.box(i + 56, y - 8, i + 72, y + 8, col[1], true);
    }
    this.cells(out, 32, 15, 12, 32, false);
    out.mode(1);
  }

  /** Cylinders */
  effect16(out) {
    const { mid, col, group } = this;
    this.spectrumLinear();
    const silent = this.groups() === 0;
    const total = this.groupsOrEqual();
    const h = silent ? 0 : Math.min(240, total >> 5);
    let x = 64;
    for (let k = 0; k < 6; k++) {
      const w = div(group[k] * 512, total);
      const m = x + (w >> 1);
      const c = col[k];
      out.quad(false, BLACK, x, mid - h, c, m, mid - h, BLACK, x, mid + h, c, m, mid + h);
      out.quad(false, c, m, mid - h, BLACK, x + w, mid - h, c, m, mid + h, BLACK, x + w, mid + h);
      x += w;
    }
  }

  /** Triangles */
  effect17(out) {
    const { mid, col, group } = this;
    this.spectrumLinear();
    this.groups();
    for (let k = 5; k >= 0; k--) {
      const w = ROW_WIDTH[k];
      const gap = ROW_GAP[k];
      const h = clamp(group[k] >> 3, 1, 240);
      let x = (group[k] >> 4) % gap;
      for (let n = div(gap + 511, gap); n > 0; n--, x += gap) {
        const tip = x + (w >> 1);
        out.triangle(true, BLACK, x, mid, BLACK, x + w, mid, col[k], tip, mid - h);
        out.triangle(true, BLACK, 640 - x, mid, BLACK, 640 - (x + w), mid, col[k], 640 - tip, mid + h);
      }
    }
    out.mode(1);
  }

  /** Rings */
  effect18(out) {
    const now = this.ringWave[this.ringNow];
    for (let i = 0; i < SAMPLES; i++) now[i] = this.S[i] >> 9;
    for (let k = 0; k < 3; k++) {
      const wave = this.ringWave[(this.ringNow + k) % 3];
      const dot = RING_DOT[k];
      for (let i = 0; i < SAMPLES; i++) {
        const angle = 8 * i + this.ringTurn + RING_TURN[k];
        const x = this.spotX(wave[i] + RING_SIZE[k], angle);
        const y = this.spotY(wave[i] + RING_SIZE[k], angle);
        out.box(x - dot, y - dot, x + dot, y + dot, this.col[k], true);
      }
    }
    out.mode(1);
    this.ringTurn += 8;
    if (this.frameNo % SPEEDS[this.video][this.speed] === 0) this.ringNow = (this.ringNow + 2) % 3;
  }

  /** Pipes. Directions: 0 = down, 1 = up, 2 = right, 3 = left; -1 ends the path. */
  effect19(out) {
    const { rawL, rawR, S, height, pen } = this;
    let { x, y } = pen;
    let n = 0;
    let seg = 0;
    let gone = 0;
    let made = 0;
    let crossings = 0;
    let sign = -1;
    let [dir] = pen.path[0];
    for (;;) {
      const s = rawL[n] + rawR[n] >= 0 ? 1 : -1;
      if (s !== sign) crossings++;
      sign = s;
      let shake = S[n] >> 10;
      if (x >= -11 && x <= 650 && y >= -11 && y < height + 11) {
        const px = dir < 2 ? x + shake : x;
        const py = dir < 2 ? y : y + shake;
        out.box(px - 11, py - 11, px + 11, py + 11, this.col[0], true);
        made++;
      }
      let tipX;
      let tipY;
      if (dir < 2) {
        y += dir === 0 ? 4 : -4;
        gone += 3;
        tipX = x + shake;
        tipY = y;
      } else {
        x += dir === 2 ? 4 : -4;
        gone += 4;
        tipX = x;
        tipY = y + shake;
      }
      if (made >= PEN_MAX) break;
      n = (n + 1) % SAMPLES;
      if (gone >= pen.path[seg][1]) {
        gone = 0;
        [dir] = pen.path[++seg];
        if (dir === -1) break;
        // start the next stretch where the shaken pen is, so the corner joins up
        shake = S[n] >> 10;
        x = dir < 2 ? tipX - shake : tipX;
        y = dir < 2 ? tipY : tipY - shake;
      }
    }
    out.mode(1);

    // a new path every 240 frames, or when the pitch suddenly drops
    const { penCrossings: last, penBefore: before } = this;
    const dropped = crossings < 30 && last < before && before >= 61 && crossings < before >> 1;
    if (++this.penFrames % 240 === 0 || dropped) {
      this.penFrames = 0;
      this.newPenPath();
    }
    this.penBefore = last;
    this.penCrossings = crossings;
  }

  newPenPath() {
    const pick = (n) => Math.floor(this.random() * n);
    const path = [];
    let dir = pick(4);
    for (let i = 0; i < 15; i++) {
      path.push([dir, 125 + pick(150)]);
      dir = dir < 2 ? 2 + pick(2) : pick(2); // turn a corner
    }
    path.push([-1, 0]);
    const [first] = path[0];
    this.pen = {
      path,
      x: first < 2 ? 295 + pick(50) : first === 2 ? 0 : 639,
      y: first >= 2 ? this.mid - 20 + pick(40) : first === 0 ? 0 : this.height,
    };
  }

  /** Rainbow tunnel */
  effect20(out) {
    const { S, rawL, rawR, mid, height } = this;
    const tint = new Hsv(RED);
    tint.h += this.hue >> 8;
    let energy = 0;
    for (let i = 0; i < mid; i++) energy += Math.abs(rawL[i] + rawR[i]);
    let glow;
    if (energy < this.tunnelHold) {
      glow = this.tunnelHold >> 14;
      this.tunnelHold = Math.imul(this.tunnelHold, 250) >> 8;
    } else {
      glow = energy >> 14;
      this.tunnelHold = energy;
    }
    glow = Math.min(glow, 200);
    let wide = Math.abs(S[0] >> 8);
    let next = Math.abs(S[1] >> 8);
    let k = 1;
    let c = BLACK;
    for (let y = 0; y < height + 8; y++) {
      if ((y & 15) === 0) {
        wide = next;
        next = Math.abs(S[k++] >> 8);
      }
      const edge = wide + div((next - wide) * (y & 15), 16);
      const row = y - 8;
      out.flatLine(320 - edge, y, 320 - edge, y, WHITE);
      out.flatLine(320 + edge, y, 320 + edge, y, WHITE);
      if ((y & 7) === 0) {
        tint.h--;
        c = tint.rgb();
      }
      out.line(320 - glow - wide, row, BLACK, 320 - wide, row, c, true);
      out.line(320 + wide, row, c, 320 + wide + glow, row, BLACK, true);
      out.flatLine(321 - wide, row, 319 + wide, row, c, true);
    }
    out.mode(1);
  }

  /** Spinning cones */
  effect21(out) {
    const { mid, group, coneAngle, coneTurn } = this;
    this.spectrumLinear();
    const total = this.groupsOrEqual();
    const blend = this.fade !== FADE_NORMAL;
    const span = Math.min(total >> 3, 1280);
    let x = div(640 - span, 2);
    let way = 1;
    for (let k = 0; k < 6; k++) {
      const r = div(Math.imul(span, group[k]), total) >> 1;
      if (!r) continue;
      const tint = new Hsv(RED);
      tint.h += (this.hue >> 8) + 20 * k;
      const full = tint.v;
      let before = tint.rgb();
      coneAngle[k] += div(way * 2000, r);
      const a = coneAngle[k] + coneTurn;
      way = -way;
      x += r;
      const cx = (((x - 320) * rcos(coneTurn)) >> 12) + 320;
      const cy = (((x - 320) * rsin(coneTurn)) >> 12) + mid;
      let px = cx + ((r * rcos(a)) >> 12);
      let py = cy + ((r * rsin(a)) >> 12);
      for (let j = 1; j <= 32; j++) {
        tint.v = div(full * Math.abs(16 - j), 16);
        const now = tint.rgb();
        const qx = cx + ((r * rcos(a + 128 * j)) >> 12);
        const qy = cy + ((r * rsin(a + 128 * j)) >> 12);
        out.triangle(blend, now, cx, cy, before, px, py, now, qx, qy);
        before = now;
        px = qx;
        py = qy;
      }
      x += r;
    }
    this.coneTurn += 8;
    out.mode(this.fade >= 0x2000 ? 1 : 3);
  }

  /** Radar */
  effect22(out) {
    const { S, col, sweep } = this;
    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 0; i < SAMPLES; i++) {
      const v = S[i] >> 9;
      if (v < lowest) lowest = v;
      if (v > highest) highest = v;
    }
    let size = highest - lowest + 20;
    if (size < this.sweepHold) size = div(this.sweepHold * 252, 256);
    this.sweepHold = size;
    const reach = Math.min(size + 4, 200);
    const tint = new Hsv(col[0]);
    const lit = div((sweep % 4096) * 200, 4096);
    for (let i = 0; i < SAMPLES; i++) {
      const r = (S[i] >> 9) - lowest + 20;
      const x = this.spotX(r, 8 * i);
      const y = this.spotY(r, 8 * i);
      tint.v = (((200 * i) >> 9) + 200 - lit) % 200;
      out.box(x - 4, y - 4, x + 4, y + 4, tint.rgb(), true);
    }
    const step = this.fade >= 0x2000 ? 64 : 128;
    const fan = new Hsv(col[0]);
    fan.v = 0;
    let before = fan.rgb();
    for (let j = 1; j <= 32; j++) {
      const a0 = sweep + 128 * (j - 1);
      const a1 = sweep + 128 * j;
      fan.v = div(step * j, 32);
      const now = fan.rgb();
      out.quad(true,
        before, this.spotX(16, a0), this.spotY(16, a0), before, this.spotX(reach, a0), this.spotY(reach, a0),
        now, this.spotX(16, a1), this.spotY(16, a1), now, this.spotX(reach, a1), this.spotY(reach, a1));
      before = now;
    }
    out.mode(this.fade >= 0x2000 ? 1 : 3);
    this.sweep += 50;
  }

  /** Low res wave */
  effect23(out) {
    this.cells(out, 16, 30, 11, 16, true);
    out.mode(3);
  }
}
