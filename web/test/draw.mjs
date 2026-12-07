// Used by pictures.py: reads frames as JSON (the old picture, the fade and the shapes), and
// writes each new picture as 16-bit numbers.
import { readFileSync, writeSync } from 'node:fs';
import { Gpu } from '../src/gpu.js';
import { STRIDE, Shapes } from '../src/scope.js';

for (const frame of JSON.parse(readFileSync(0))) {
  const gpu = new Gpu();
  if (frame.before) Buffer.from(gpu.pixels.buffer).write(frame.before, 'base64');
  const shapes = new Shapes(frame.shapes.length);
  frame.shapes.forEach((shape, i) => shapes.data.set(shape, i * STRIDE));
  shapes.count = frame.shapes.length;
  gpu.fade(frame.fade);
  gpu.draw(shapes);
  const bytes = Buffer.from(gpu.pixels.buffer);
  for (let sent = 0; sent < bytes.length;) sent += writeSync(1, bytes, sent);
}
