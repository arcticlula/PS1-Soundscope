/*
 * Draws shapes (see scope.js) the way the PS1's graphics chip does:
 *   - 5 bits per colour, with 4 x 4 dithering on shaded shapes and on all lines
 *   - four ways to mix a semi-transparent shape with the picture
 *   - triangles leave out their right and bottom edges; lines include both ends
 * The rounding follows Mednafen, a PS1 emulator known for its accuracy.
 * No browser features are used here, so this file also runs in Node.
 */
import { STRIDE } from './scope.js';

export const WIDTH = 640;
export const HEIGHT = 512;

const OPAQUE = -1; // otherwise one of the mix modes, 0 to 3
const ONE = 4096; // colours are worked out with 12 bits after the point
const HALF = 2048;
const TINY = 2 ** -22; // decides which way exact halves are rounded

// DITHER[(y & 3) << 10 | (x & 3) << 8 | colour] is the 5-bit colour
const DITHER = new Uint8Array(4096);
[-4, 0, -3, 1, 2, -2, 3, -1, -3, 1, -4, 0, 3, -1, 2, -2].forEach((add, cell) => {
  for (let c = 0; c < 256; c++) DITHER[(cell << 8) | c] = Math.max(0, Math.min(255, c + add)) >> 3;
});

/** Half of each colour added together, without one colour spilling into the next. */
const average = (a, b) => (a & b) + (((a ^ b) & 0x7bde) >> 1);

/** Add, with each colour limited to 31. */
function add(a, b) {
  const over = average(a, b) & 0x4210; // set for each colour that adds up to 32 or more
  return (a + b - (over << 1)) | ((over << 1) - (over >> 4));
}

/** Take b from a, with each colour limited to 0. */
function subtract(a, b) {
  const redBlue = ((a & 0x7c1f) | 0x8020) - (b & 0x7c1f);
  const green = ((a & 0x03e0) | 0x0400) - (b & 0x03e0);
  const keep = (redBlue & 0x8020) | (green & 0x0400); // set for each colour that didn't go below 0
  return ((redBlue & 0x7c1f) | (green & 0x03e0)) & (keep - (keep >> 5));
}

function mix(back, colour, how) {
  if (how === OPAQUE) return colour;
  if (how === 1) return add(back, colour);
  if (how === 0) return average(back, colour);
  if (how === 3) return add(back, (colour >> 2) & 0x1ce7);
  return subtract(back, colour);
}

export class Gpu {
  constructor() {
    this.pixels = new Uint16Array(WIDTH * HEIGHT); // red | green << 5 | blue << 10
    this.rows = HEIGHT; // the rows in use: 512 for PAL, 480 for NTSC
    this.mode = 0;
    this.field = null; // null draws every row; 0 or 1 draws only the even or odd rows
  }

  clear() {
    this.pixels.fill(0);
  }

  /** The first row to draw at or after y. */
  firstRow(y) {
    const from = Math.max(y, 0);
    return this.field === null ? from : from + ((from ^ this.field) & 1);
  }

  get rowStep() {
    return this.field === null ? 1 : 2;
  }

  /** Darken the whole picture. The amount is Scope.fade, and 0x800 is one brightness step. */
  fade(amount) {
    const { pixels, rowStep } = this;
    const take = (amount >> 11) * 0x0421;
    for (let y = this.firstRow(0); y < this.rows; y += rowStep) {
      const end = (y + 1) * WIDTH;
      for (let o = end - WIDTH; o < end; o++) {
        if (pixels[o]) pixels[o] = subtract(pixels[o], take);
      }
    }
  }

  /** Draw a list of shapes, last one first. */
  draw({ data, count }) {
    for (let i = count - 1; i >= 0; i--) {
      const o = i * STRIDE;
      const code = data[o];
      const how = code & 2 ? this.mode : OPAQUE;
      switch (code & ~2) {
        case 0x00: this.mode = data[o + 1]; break;
        case 0x28: this.box(data, o + 1, how); break;
        case 0x40: case 0x50: this.line(data, o + 1, o + 4, how); break;
        case 0x30: this.triangle(data, o + 1, o + 4, o + 7, how); break;
        case 0x38:
          this.triangle(data, o + 1, o + 4, o + 7, how);
          this.triangle(data, o + 4, o + 7, o + 10, how);
          break;
        default: throw new Error(`Unknown shape ${code}`);
      }
    }
  }

  /** A flat box. These aren't dithered. */
  box(data, o, how) {
    const { pixels, rowStep } = this;
    const c = data[o];
    const colour = ((c & 0xf8) >> 3) | ((c & 0xf800) >> 6) | ((c & 0xf80000) >> 9);
    const left = Math.max(data[o + 1], 0);
    const right = Math.min(data[o + 10], WIDTH);
    const bottom = Math.min(data[o + 11], this.rows);
    for (let y = this.firstRow(data[o + 2]); y < bottom; y += rowStep) {
      const end = y * WIDTH + right;
      for (let p = y * WIDTH + left; p < end; p++) pixels[p] = mix(pixels[p], colour, how);
    }
  }

  /** A line with a colour at each end. a and b are where its ends start in data. */
  line(data, a, b, how) {
    if (data[a + 1] > data[b + 1]) [a, b] = [b, a]; // always from left to right
    const x0 = data[a + 1];
    const y0 = data[a + 2];
    const dx = data[b + 1] - x0;
    const dy = data[b + 2] - y0;
    if (dx >= 1024 || Math.abs(dy) >= 512) return; // too long: the chip skips it

    const { pixels, rows, field } = this;
    const steps = Math.max(dx, Math.abs(dy));
    const step = (shift) => (steps ? (((((data[b] >> shift) & 255) - ((data[a] >> shift) & 255)) * ONE) / steps) | 0 : 0);
    const dr = step(0);
    const dg = step(8);
    const db = step(16);
    let r = (data[a] & 255) * ONE + HALF;
    let g = ((data[a] >> 8) & 255) * ONE + HALF;
    let bl = ((data[a] >> 16) & 255) * ONE + HALF;
    const startX = x0 + 0.5 - TINY;
    const startY = y0 + 0.5 - (dy < 0 ? TINY : 0);
    for (let i = 0; i <= steps; i++) {
      const x = steps ? Math.floor(startX + (i * dx) / steps) : x0;
      const y = steps ? Math.floor(startY + (i * dy) / steps) : y0;
      if (x >= 0 && x < WIDTH && y >= 0 && y < rows && (field === null || (y & 1) === field)) {
        const cell = ((y & 3) << 10) | ((x & 3) << 8);
        const colour = DITHER[cell | (r >> 12)] | (DITHER[cell | (g >> 12)] << 5) | (DITHER[cell | (bl >> 12)] << 10);
        const p = y * WIDTH + x;
        pixels[p] = mix(pixels[p], colour, how);
      }
      r += dr;
      g += dg;
      bl += db;
    }
  }

  /** A triangle with a colour at each corner. a, b and c are where its corners start in data. */
  triangle(data, a, b, c, how) {
    // the colours are worked out from the leftmost corner
    let start = a;
    if (data[b + 1] <= data[a + 1]) start = data[c + 1] <= data[b + 1] ? c : b;
    else if (data[c + 1] < data[a + 1]) start = c;

    // sort the corners from top to bottom
    if (data[c + 2] < data[b + 2]) [b, c] = [c, b];
    if (data[b + 2] < data[a + 2]) [a, b] = [b, a];
    if (data[c + 2] < data[b + 2]) [b, c] = [c, b];
    const ax = data[a + 1];
    const ay = data[a + 2];
    const bx = data[b + 1];
    const by = data[b + 2];
    const cx = data[c + 1];
    const cy = data[c + 2];
    const area = (bx - ax) * (cy - by) - (cx - bx) * (by - ay);
    const width = Math.max(ax, bx, cx) - Math.min(ax, bx, cx);
    if (area === 0 || width >= 1024 || cy - ay >= 512) return; // empty, or too big: the chip skips it

    // how much each colour changes per pixel across and down, and its value at (0, 0)
    const plane = (shift) => {
      const ca = (data[a] >> shift) & 255;
      const cb = (data[b] >> shift) & 255;
      const cc = (data[c] >> shift) & 255;
      const across = ((((cb - ca) * (cy - by) - (cc - cb) * (by - ay)) * ONE) / area) | 0;
      const down = ((((bx - ax) * (cc - cb) - (cx - bx) * (cb - ca)) * ONE) / area) | 0;
      const first = ((data[start] >> shift) & 255) * ONE + HALF;
      return [across, down, first - across * data[start + 1] - down * data[start + 2]];
    };
    const [rx, ry, r0] = plane(0);
    const [gx, gy, g0] = plane(8);
    const [bxStep, byStep, b0] = plane(16);

    const { pixels, rowStep } = this;
    const bottom = Math.min(cy, this.rows);
    for (let y = this.firstRow(ay); y < bottom; y += rowStep) {
      // the long side goes from a to c, and the other from a to b, then from b to c
      const long = ax + Math.ceil(((cx - ax) * (y - ay)) / (cy - ay));
      const other = y < by
        ? ax + Math.ceil(((bx - ax) * (y - ay)) / (by - ay))
        : bx + Math.ceil(((cx - bx) * (y - by)) / (cy - by));
      const left = Math.max(Math.min(long, other), 0);
      const right = Math.min(Math.max(long, other), WIDTH);
      let r = (r0 + rx * left + ry * y) | 0;
      let g = (g0 + gx * left + gy * y) | 0;
      let bl = (b0 + bxStep * left + byStep * y) | 0;
      const row = (y & 3) << 10;
      let p = y * WIDTH + left;
      for (let x = left; x < right; x++, p++) {
        const cell = row | ((x & 3) << 8);
        const colour = DITHER[cell | (r >> 12)] | (DITHER[cell | (g >> 12)] << 5) | (DITHER[cell | (bl >> 12)] << 10);
        pixels[p] = mix(pixels[p], colour, how);
        r += rx;
        g += gx;
        bl += bxStep;
      }
    }
  }
}
