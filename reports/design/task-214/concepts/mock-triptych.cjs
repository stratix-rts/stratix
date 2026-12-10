// 三张 mock-panorama.png 横向拼接为 mock-triptych.png（评审用）。
// 口径：各 960x720，间隔 8px，分隔色 #0b1114，图内不写字；从左到右 01 / 02 / 03。
// 用法：node reports/design/task-214/concepts/mock-triptych.cjs
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const DIR = __dirname;
const SOURCES = [
  '01-lpc-first/mock-panorama.png',
  '02-aigc-first/mock-panorama.png',
  '03-remetaphor/mock-panorama.png',
];
const GAP = 8;
const DIVIDER = [0x0b, 0x11, 0x14]; // #0b1114

function load(rel) {
  const png = PNG.sync.read(fs.readFileSync(path.join(DIR, rel)));
  if (png.width !== 960 || png.height !== 720) {
    throw new Error(`${rel} 尺寸 ${png.width}x${png.height}，预期 960x720`);
  }
  return png;
}

const parts = SOURCES.map(load);
const width = parts.length * 960 + (parts.length - 1) * GAP;
const height = 720;
const out = new PNG({ width, height });

// 先整幅填分隔色（间隔列因此天然是 #0b1114）。
for (let i = 0; i < out.data.length; i += 4) {
  out.data[i] = DIVIDER[0];
  out.data[i + 1] = DIVIDER[1];
  out.data[i + 2] = DIVIDER[2];
  out.data[i + 3] = 255;
}

parts.forEach((png, index) => {
  const offsetX = index * (960 + GAP);
  PNG.bitblt(png, out, 0, 0, 960, 720, offsetX, 0);
});

const target = path.join(DIR, 'mock-triptych.png');
fs.writeFileSync(target, PNG.sync.write(out));

// 自检：回读尺寸 + 抽查三处间隔列与三张图的中心像素。
const check = PNG.sync.read(fs.readFileSync(target));
const at = (x, y) => {
  const o = (y * check.width + x) * 4;
  return [check.data[o], check.data[o + 1], check.data[o + 2], check.data[o + 3]];
};
const report = {
  file: 'mock-triptych.png',
  size: `${check.width}x${check.height}`,
  expected: `${width}x${height}`,
  // 间隔列 = 面板 1 右缘之后 8px（960..967）与面板 2 右缘之后 8px（1928..1935）。
  gapColumns: [960, 967, 1928, 1935].map((x) => ({ x, rgba: at(x, 360) })),
  panelCenters: [480, 1448, 2416].map((x, i) => ({ panel: SOURCES[i], x, rgba: at(x, 360) })),
};
console.log(JSON.stringify(report, null, 2));
if (check.width !== width || check.height !== height) {
  throw new Error('拼接尺寸与预期不符');
}
for (const g of report.gapColumns) {
  if (g.rgba[0] !== DIVIDER[0] || g.rgba[1] !== DIVIDER[1] || g.rgba[2] !== DIVIDER[2]) {
    throw new Error(`间隔列 x=${g.x} 不是 #0b1114`);
  }
}
console.log('OK: 三联图拼接完成，间隔列为 #0b1114。');
