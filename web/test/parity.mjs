// Compare scope.js with the Python model, frame by frame.
// Usage: node parity.mjs <cases.json from parity.py>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NAMES, Scope, STRIDE, makeTables } from '../src/scope.js';

const CORNERS = { 0x40: 2, 0x50: 2, 0x28: 4, 0x30: 3, 0x38: 4 };
const { tables, cases } = JSON.parse(readFileSync(process.argv[2]));

function flat(shapes) {
  const out = [];
  for (let i = 0; i < shapes.count; i++) {
    const o = i * STRIDE;
    const code = shapes.data[o];
    if (code === 0) out.push(0, shapes.data[o + 1]);
    else out.push(...shapes.data.subarray(o, o + 1 + 3 * CORNERS[code & ~2]));
  }
  return Int32Array.from(out);
}

let frames = 0;
const wrong = new Map();
let most = 0;
for (const c of cases) {
  const s = new Scope(tables, c.video);
  Object.assign(s, { position: c.position, gain: c.gain, hue: c.hue, fade: c.fade, speed: c.speed, pen: c.pen });
  [s.marksFor, s.marksOut] = c.marks;
  s.newPenPath = () => {}; // the Python model has no random paths
  c.frames.forEach((f, n) => {
    const raw = Buffer.from(f.raw, 'hex');
    const all = new Int16Array(raw.buffer, raw.byteOffset, 1024);
    s.loadSound(all.subarray(0, 512), all.subarray(512));
    const shapes = s.frame();
    most = Math.max(most, shapes.count);
    const words = flat(shapes);
    const hash = createHash('sha1').update(Buffer.from(words.buffer)).digest('hex');
    frames++;
    if (hash !== f.hash) {
      const key = `${c.position} ${NAMES[c.position]}`;
      if (!wrong.has(key)) wrong.set(key, { n: 0, example: `${c.video} gain ${c.gain} ${c.sound} frame ${n}: expected ${f.first}, got ${[...words.slice(0, 13)]}` });
      wrong.get(key).n++;
    }
  });
}
const bad = [...wrong.values()].reduce((a, w) => a + w.n, 0);
console.log(`${frames - bad} of ${frames} frames are identical (most shapes in one frame: ${most})`);
for (const [key, w] of wrong) console.log(`  ${key}: ${w.n} wrong, e.g. ${w.example}`);

// the page's own tables against the exact ones
const own = makeTables();
const diff = (k) => own[k].map((v, i) => Math.abs(v - tables[k][i]));
console.log(`edges: ${diff('edges').filter(Boolean).length} of 65 differ; curve: ${diff('curve').filter(Boolean).length} of 1024 differ, by at most ${Math.max(...diff('curve'))}`);
const ratio = own.weights.map((v, i) => v / tables.weights[i]);
console.log(`weights: my values are ${Math.min(...ratio).toFixed(2)} to ${Math.max(...ratio).toFixed(2)} times the original's`);
process.exit(bad ? 1 : 0);
