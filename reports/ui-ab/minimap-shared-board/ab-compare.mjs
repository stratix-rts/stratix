#!/usr/bin/env node
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(new URL('../../../package.json', import.meta.url));
const { PNG } = require('pngjs');
const out = path.dirname(new URL(import.meta.url).pathname);
const shots = [
  'wide-1440x900-minimap',
  'narrow-640x1200-minimap',
  'after-resize-minimap',
  'wide-1440x900-full',
  'narrow-640x1200-full',
  'after-resize-full',
];
const report = {};
for (const shot of shots) {
  const a = PNG.sync.read(fs.readFileSync(path.join(out, `a-${shot}.png`)));
  const b = PNG.sync.read(fs.readFileSync(path.join(out, `b-${shot}.png`)));
  if (a.width !== b.width || a.height !== b.height) throw new Error(`${shot}: 尺寸不同`);
  let differentPixels = 0;
  let maxChannelDelta = 0;
  for (let offset = 0; offset < a.data.length; offset += 4) {
    let changed = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(a.data[offset + channel] - b.data[offset + channel]);
      if (delta > 0) changed = true;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
    }
    if (changed) differentPixels += 1;
  }
  report[shot] = {
    size: [a.width, a.height],
    differentPixels,
    totalPixels: a.width * a.height,
    maxChannelDelta,
  };
}
fs.writeFileSync(path.join(out, 'pixel-compare.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
