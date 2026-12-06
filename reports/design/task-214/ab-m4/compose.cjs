#!/usr/bin/env node
/* ab-m4/compose.cjs · 用 pngjs 拼左右对照图（无重采样、无文字） */
const fs = require('fs'), path = require('path');
const WT = "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree";
const { PNG } = require(WT + '/node_modules/pngjs');
const DIR = path.join(WT, 'reports/design/task-214');
const AB = path.join(DIR, 'ab-m4');
const Q = path.join(DIR, 'qimo-review-m4');
const BG = [0x0b,0x11,0x14];
const SHOTS = [
  { id:'shot-01', kimi:'kimi-states-x4.png', qimo:'a-states-x4.png' },
  { id:'shot-02', kimi:'kimi-panorama-zoom0.3.png', qimo:'b-panorama-zoom0.3.png' },
  { id:'shot-03', kimi:'kimi-detail-zoom1.0.png', qimo:'c-detail-zoom1.0.png' },
  { id:'shot-04', kimi:'kimi-panorama-gray.png', qimo:'d-panorama-gray.png' },
  { id:'shot-05', kimi:'kimi-panorama-deutan.png', qimo:'d-panorama-deutan.png' },
  { id:'shot-06', kimi:'kimi-narrow-640x900.png', qimo:'e-narrow-640x900.png' }
];
function load(p){ return PNG.sync.read(fs.readFileSync(p)); }
function compose(L,R){
  const w = L.width + 8 + R.width, h = Math.max(L.height, R.height);
  const o = new PNG({ width:w, height:h });
  for(let i=0;i<w*h;i++){ o.data[i*4]=BG[0]; o.data[i*4+1]=BG[1]; o.data[i*4+2]=BG[2]; o.data[i*4+3]=255; }
  const put = (img,ox,oy) => { for(let y=0;y<img.height;y++) for(let x=0;x<img.width;x++){ const i=(y*img.width+x)*4, j=((y+oy)*w+(x+ox))*4;
    o.data[j]=img.data[i]; o.data[j+1]=img.data[i+1]; o.data[j+2]=img.data[i+2]; o.data[j+3]=255; } };
  put(L,0,0); put(R,L.width+8,0);
  return o;
}
const report=[];
for(const set of ['set1','set2']){
  const outDir = path.join(AB, set); fs.mkdirSync(outDir, { recursive:true });
  for(const s of SHOTS){
    const k = load(path.join(AB, s.kimi)), q = load(path.join(Q, s.qimo));
    const L = set==='set1' ? k : q, R = set==='set1' ? q : k;
    const png = compose(L,R);
    fs.writeFileSync(path.join(outDir, s.id + '.png'), PNG.sync.write(png));
    report.push({ set:set, shot:s.id, width:png.width, height:png.height, left: set==='set1'? s.kimi : s.qimo, right: set==='set1'? s.qimo : s.kimi });
  }
}
fs.writeFileSync(path.join(AB,'compose-report.json'), JSON.stringify(report,null,1));
console.log(JSON.stringify(report,null,1));
