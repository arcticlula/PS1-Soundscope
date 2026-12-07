// Compares the TV fork's C effects with the browser version (scope.js + gpu.js, BIOS tables),
// frame by frame, pixel by pixel, with the same sound from the test CD.
//
//   node compare.mjs <vis_compare> <web/src> <disc .bin> <tracks.json> <tables.json> <out dir>
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [tool, webSrc, discPath, tracksPath, tablesPath, outDir] = process.argv.slice(2);
const { Scope, PAD, NAMES } = await import(pathToFileURL(`${webSrc}/scope.js`));
const { Gpu } = await import(pathToFileURL(`${webSrc}/gpu.js`));

const W = 640, H = 512, FRAME_BYTES = W * H * 2, PER_FRAME = 882, SAMPLES = 512, FRAMES = 100;
const disc = readFileSync(discPath);
const tracks = JSON.parse(readFileSync(tracksPath));
const tables = JSON.parse(readFileSync(tablesPath));

const clamp16 = (v) => Math.max(-32768, Math.min(32767, v));
const discLevel = (s) => (clamp16((s * 31130) >> 15) * 31880) >> 15; // as player.js toRaw
const at = (track, n) => {
  const o = tracks[track - 1].start_sector * 2352 + n * 4;
  return [disc.readInt16LE(o), disc.readInt16LE(o + 2)];
};

// The pen's random path from the C port's xorshift, so both draw the same one
function below(s, n) {
  s.seed = (s.seed ^ (s.seed << 13)) >>> 0;
  s.seed = (s.seed ^ (s.seed >>> 17)) >>> 0;
  s.seed = (s.seed ^ (s.seed << 5)) >>> 0;
  return s.seed % n;
}
const penSource = Scope.prototype.newPenPath.toString().replace(
  'const pick = (n) => Math.floor(this.random() * n);',
  `this.seed = (this.seed ^ ((((this.rawL[0] & 0xffff) | (this.rawR[0] << 16)) << 1) >>> 0)) >>> 0;
   if (!this.seed) this.seed = 1;
   const pick = (n) => below(this, n);`,
);
if (penSource === Scope.prototype.newPenPath.toString()) throw new Error('pen path code changed');
const seededPenPath = new Function('below', `return ({ ${penSource} }).newPenPath;`)(below);

const SOUNDS = [
  { track: 9, from: 4, name: 'made-up music' },
  { track: 4, from: 3, name: 'sweep' },
  { track: 5, from: 6, name: 'left then right' },
  { track: 8, from: 2, name: 'white noise' },
  { track: 2, from: 9, name: 'amplitude steps, loud' },
];
const SETTINGS = [
  { gain: 256, hue: 0, trails: false, alternate: false, ntsc: false },
  { gain: 600, hue: 0x5000, trails: true, alternate: false, ntsc: false },
  { gain: 64, hue: 0xa000, trails: false, alternate: false, ntsc: false },
  { gain: 256, hue: 0, trails: false, alternate: true, ntsc: false },
  { gain: 600, hue: 0x5000, trails: true, alternate: true, ntsc: false },
  { gain: 256, hue: 0, trails: false, alternate: false, ntsc: true },
  { gain: 600, hue: 0x5000, trails: true, alternate: true, ntsc: true },
];
const cases = [];
for (let effect = 0; effect < 24; effect++) {
  for (const sound of SOUNDS) for (const s of SETTINGS) cases.push({ effect, sound, ...s });
}

// At speed 1 (every 2 frames, as the TV's 40 ms pieces) the console asks for sound before
// frame 0 and every odd frame
const loads = (f) => f === 0 || f % 2 === 1;

function script() {
  const parts = [];
  for (const c of cases) {
    parts.push(Buffer.from(Int32Array.from([c.effect, c.gain, c.hue, c.trails ? 1 : 0, c.alternate ? 1 : 0, c.ntsc ? 1 : 0, FRAMES]).buffer));
    const start = c.sound.from * 44100;
    for (let f = 0; f < FRAMES; f++) {
      if (!loads(f)) {
        parts.push(Buffer.from(Int32Array.of(0).buffer));
        continue;
      }
      const end = start + f * PER_FRAME;
      const words = new Uint32Array(SAMPLES + 2);
      words[0] = 1;
      words[1] = end & (SAMPLES - 1);
      for (let i = 0; i < SAMPLES; i++) {
        const [l, r] = at(c.sound.track, end - SAMPLES + i);
        words[2 + i] = ((l & 0xffff) | (r << 16)) >>> 0;
      }
      parts.push(Buffer.from(words.buffer));
    }
  }
  parts.push(Buffer.from(Int32Array.of(-1, 0, 0, 0, 0, 0, 0).buffer));
  return Buffer.concat(parts);
}

// C pixels are RGB565 with 5-bit green in its top bits; the browser's are the PS1's 15-bit BGR
const fromC = (p) => (p >> 11) | (((p >> 6) & 31) << 5) | ((p & 31) << 10);

const child = spawn(tool, [], { stdio: ['pipe', 'pipe', 'inherit'] });
child.stdin.end(script());

let pending = Buffer.alloc(0);
let caseIndex = 0, frame = 0, scope, gpu, field;
let total = 0, same = 0;
const failed = new Map(); // effect name -> { frames, worst, example }
const rawL = new Int16Array(SAMPLES), rawR = new Int16Array(SAMPLES);

function startCase(c) {
  scope = new Scope(tables, c.ntsc ? 'ntsc' : 'pal');
  Object.assign(scope, { position: c.effect, gain: c.gain, hue: c.hue, speed: 1, seed: 7502 });
  // the C pen picks its next path at the start of the next frame, after that frame's sound
  if (c.effect === 19) scope.newPenPath = function () { this.penPending = true; };
  gpu = new Gpu();
  gpu.rows = c.ntsc ? 480 : 512;
  field = 0;
}

function check(cFrame) {
  const c = cases[caseIndex];
  if (frame === 0) startCase(c);
  scope.control(c.trails ? PAD.TRIANGLE : 0);
  if (scope.wantSound !== loads(frame)) throw new Error(`sound schedule differs at frame ${frame}`);
  if (scope.wantSound) {
    const end = c.sound.from * 44100 + frame * PER_FRAME;
    for (let i = 0; i < SAMPLES; i++) {
      const [l, r] = at(c.sound.track, end - SAMPLES + i);
      const to = (end + i) & (SAMPLES - 1);
      rawL[to] = discLevel(l);
      rawR[to] = discLevel(r);
    }
    scope.loadSound(rawL, rawR);
  }
  if (c.effect === 19 && (frame === 0 || scope.penPending)) {
    seededPenPath.call(scope);
    scope.penPending = false;
  }
  // as main.js does with "Alternate lines" on: the other half of the lines each frame
  if (c.alternate) {
    field ^= 1;
    gpu.field = field;
  }
  const shapes = scope.frame();
  gpu.fade(scope.fade);
  gpu.draw(shapes);

  const px = new Uint16Array(cFrame.buffer, cFrame.byteOffset, W * H);
  let differ = 0, worst = 0;
  for (let i = 0; i < W * H; i++) {
    const a = fromC(px[i]), b = gpu.pixels[i];
    if (a !== b) {
      differ++;
      for (const sh of [0, 5, 10]) worst = Math.max(worst, Math.abs(((a >> sh) & 31) - ((b >> sh) & 31)));
    }
  }
  total++;
  if (differ === 0) same++;
  else {
    const name = `${c.effect + 1} ${NAMES[c.effect]}`;
    const f = failed.get(name) ?? { frames: 0, worst: 0, example: null };
    f.frames++;
    f.worst = Math.max(f.worst, worst);
    if (!f.example) {
      f.example = `${c.sound.name}, gain ${c.gain}, hue ${c.hue}, trails ${c.trails}, alternate lines ${c.alternate}, NTSC ${c.ntsc}: frame ${frame}, ${differ} pixels`;
      const tag = `e${String(c.effect + 1).padStart(2, '0')}`;
      writeFileSync(`${outDir}/${tag}-c.raw`, Buffer.from(Uint16Array.from(px, fromC).buffer));
      writeFileSync(`${outDir}/${tag}-web.raw`, Buffer.from(gpu.pixels.buffer, 0, W * H * 2));
    }
    failed.set(name, f);
  }
  if (++frame === FRAMES) {
    frame = 0;
    caseIndex++;
  }
}

for await (const chunk of child.stdout) {
  pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
  let used = 0;
  while (pending.length - used >= FRAME_BYTES) {
    check(pending.subarray(used, used + FRAME_BYTES));
    used += FRAME_BYTES;
  }
  pending = Buffer.from(pending.subarray(used));
}

console.log(`${same} of ${total} frames identical (${cases.length} cases: 24 effects x ${SOUNDS.length} sounds x ${SETTINGS.length} settings, ${FRAMES} frames each)`);
for (const [name, f] of failed) console.log(`  ${name}: ${f.frames} frames differ, up to ${f.worst} steps; first: ${f.example}`);
