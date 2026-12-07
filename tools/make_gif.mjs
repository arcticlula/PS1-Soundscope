// Makes the README's moving picture: a few of the effects, drawn by the browser version's own
// code (web/src) with the BIOS tables, from its demo tune. Needs Node 22 or newer and ffmpeg.
//
//   node tools/make_gif.mjs [out.gif]      (default captures/soundscope.gif)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Scope, NAMES } from '../web/src/scope.js';
import { Gpu, WIDTH, HEIGHT } from '../web/src/gpu.js';
import { makeTune } from '../web/src/demo.js';
import { toRaw } from '../web/src/player.js';

const out = process.argv[2] ?? fileURLToPath(new URL('../captures/soundscope.gif', import.meta.url));
const tables = JSON.parse(readFileSync(new URL('../tables.json', import.meta.url), 'utf8'));

const PER_FRAME = 882; // samples in one of the PS1's 50 frames a second
const SAMPLES = 512;
const WARM_UP = 25; // frames drawn before each effect is shown, so none starts from black
const SHOWN = [18, 8, 6, 17, 13, 20]; // EFFECTS.md positions, 2 s each
const FRAMES_EACH = 100;

const [left, right] = makeTune();
const rawL = new Int16Array(SAMPLES), rawR = new Int16Array(SAMPLES);

const ffmpeg = spawn('ffmpeg', [
  '-loglevel', 'error', '-y',
  '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${WIDTH}x${HEIGHT}`, '-r', '50', '-i', '-',
  // every other frame, at 3/4 size, with one palette for the whole loop
  '-vf', 'fps=25,scale=480:384:flags=area,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none',
  '-loop', '0', out,
], { stdio: ['pipe', 'inherit', 'inherit'] });

const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);
const level = (c) => (c << 3) | (c >> 2); // 5 bits to 8

let t = 4 * 44100; // a few bars in, where the tune is fuller
for (const effect of SHOWN) {
  const scope = new Scope(tables, 'pal');
  Object.assign(scope, { position: effect, seed: 7502 });
  const gpu = new Gpu();
  for (let f = 0; f < WARM_UP + FRAMES_EACH; f++, t += PER_FRAME) {
    scope.control(0);
    if (scope.wantSound) {
      for (let i = 0; i < SAMPLES; i++) {
        const at = (t - SAMPLES + i + left.length) % left.length;
        rawL[(t + i) & (SAMPLES - 1)] = toRaw(left[at]);
        rawR[(t + i) & (SAMPLES - 1)] = toRaw(right[at]);
      }
      scope.loadSound(rawL, rawR);
    }
    const shapes = scope.frame();
    gpu.fade(scope.fade);
    gpu.draw(shapes);
    if (f < WARM_UP) continue;
    // the PS1's 15-bit pixels: red in the low bits
    for (let i = 0, o = 0; i < WIDTH * HEIGHT; i++, o += 3) {
      const p = gpu.pixels[i];
      rgb[o] = level(p & 31);
      rgb[o + 1] = level((p >> 5) & 31);
      rgb[o + 2] = level((p >> 10) & 31);
    }
    if (!ffmpeg.stdin.write(rgb)) await new Promise((go) => ffmpeg.stdin.once('drain', go));
  }
  console.log(`${effect + 1} ${NAMES[effect]}`);
}
ffmpeg.stdin.end();
await new Promise((done) => ffmpeg.on('close', done));
console.log(out);
