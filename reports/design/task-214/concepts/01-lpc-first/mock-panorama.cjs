#!/usr/bin/env node
/* mock-panorama.cjs —— 01-lpc-first 概念全景 mock（960×720）
   皮肤 = 本号位概念「星策边境 · 拓荒营地」：LPC 中世纪乡村素材派。
   只用 pngjs 程序化渲染；角色帧从 reports/weak-model/task-213-composed-walk-claude-code.png 抠。
   比例口径：视口 960×720 ≈ 战场 3200×2400 的 0.8x 取景，4 个区域格、12 栋楼、6 个角色。
   建筑占地（plot）48×48 = src/world/objects/task-building.ts:60 的 BUILDING_SIZE；
   建筑精灵允许向上/向外溢出 plot（LPC 房屋素材远大于 48px，见 CONCEPT §12）。 */
const fs = require('fs'), path = require('path');
const WT = '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree';
const { PNG } = require(WT + '/node_modules/pngjs');
const OUT = path.join(WT, 'reports/design/task-214/concepts/01-lpc-first');
fs.mkdirSync(OUT, { recursive: true });
const W = 960, H = 720;

/* ---------- §3 色板（CONCEPT.md 第 3 节逐字对应） ---------- */
const C = {
  // 语义色（core/theme/visual-spec.ts:56-63 唯一事实源，不改）
  sem: { background:'#0d1126', grid:'#1a2140', unit:'#4fc3f7', progress:'#f0a020', success:'#2ecc71', danger:'#ff5470', accent:'#8a6bff' },
  // 环境 · 地面（明度最低层）
  'grass-s':'#2a4533','grass-b':'#3a5e40','grass-h':'#55804c','grass-d':'#1f3329',
  'dirt-s':'#4a382a','dirt-b':'#6b5239','dirt-h':'#8a6c4a',
  'plot-s':'#3a3028','plot-b':'#54463a','plot-h':'#6e5c49',
  // 材质
  'stone-s':'#3c4048','stone-b':'#636873','stone-h':'#8b929c',
  'wood-s':'#3e2a1e','wood-b':'#6e4a32','wood-h':'#9a6b45',
  'plaster-s':'#8a775a','plaster-b':'#c4b08a','plaster-h':'#e6d8b8',
  'thatch-s':'#6b5222','thatch-b':'#a07f36','thatch-h':'#cfae58',
  'slate-s':'#27384a','slate-b':'#3f5872','slate-h':'#5c7c99',
  'cloth-a':'#b8455a','cloth-b':'#3f7fa8','cloth-c':'#d0a03a',
  // 灯光 / 描边
  'outline':'#17131f','glow':'#ffc46b','ember':'#ff8a3c','night':'#1c2148',
  'neutral':'#94a3b8','paper':'#efe6d2','ink':'#2a2430'
};
const hex = h => [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const K = n => hex(C[n] || C.sem[n] || n);
const mix = (a,b,t) => [0,1,2].map(i => Math.round(a[i]+(b[i]-a[i])*t));
const lum = c => { const f=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);}; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
const hash = (x,y,s=0) => { let n = Math.imul(x|0,374761393) ^ Math.imul(y|0,668265263) ^ Math.imul(s|0,2246822519); n = Math.imul(n^(n>>>13),1274126177); return ((n^(n>>>16))>>>0)/4294967296; };

class Buf {
  constructor(w,h,fill){ this.w=w; this.h=h; this.d=new Uint8Array(w*h*4);
    if(fill){ const c=hex(C[fill]||fill); for(let i=0;i<w*h;i++){ this.d[i*4]=c[0];this.d[i*4+1]=c[1];this.d[i*4+2]=c[2];this.d[i*4+3]=255; } } }
  px(x,y,c,a=255){ x=Math.round(x); y=Math.round(y); if(x<0||y<0||x>=this.w||y>=this.h) return;
    const i=(y*this.w+x)*4, al=a/255, d=this.d;
    d[i]=Math.round(c[0]*al+d[i]*(1-al)); d[i+1]=Math.round(c[1]*al+d[i+1]*(1-al)); d[i+2]=Math.round(c[2]*al+d[i+2]*(1-al)); d[i+3]=255; }
  rect(x,y,w,h,c,a=255){ x=Math.round(x); y=Math.round(y); for(let j=0;j<h;j++) for(let i=0;i<w;i++) this.px(x+i,y+j,c,a); }
  line(x0,y0,x1,y1,c,th=1,a=255){ const n=Math.max(1,Math.max(Math.abs(x1-x0),Math.abs(y1-y0)));
    for(let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n); this.rect(x,y,th,th,c,a); } }
  disc(cx,cy,r,c,a=255){ const R=Math.ceil(r); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++) if(x*x+y*y<=r*r) this.px(cx+x,cy+y,c,a); }
  ring(cx,cy,r0,r1,c,a=255){ const R=Math.ceil(r1); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); if(d<=r1&&d>r0) this.px(cx+x,cy+y,c,a); } }
  save(n){ const p=new PNG({width:this.w,height:this.h}); p.data=Buffer.from(this.d); fs.writeFileSync(path.join(OUT,n),PNG.sync.write(p)); return n; }
}

/* ---------- 精灵层：先画进临时 buffer，再自动加 1px 深描边（LPC 角色的深描边口径） ---------- */
const LAYER = 200;
function sprite(b, ax, ay, fn, opt={}) {
  const t = new Buf(LAYER, LAYER); for(let i=0;i<LAYER*LAYER;i++){ t.d[i*4]=255;t.d[i*4+1]=0;t.d[i*4+2]=255;t.d[i*4+3]=255; }
  const O = LAYER/2; fn(t, O, O);
  const mask = new Uint8Array(LAYER*LAYER);
  for(let i=0;i<LAYER*LAYER;i++) if(!(t.d[i*4]===255&&t.d[i*4+1]===0&&t.d[i*4+2]===255)) mask[i]=1;
  const out = new Uint8Array(LAYER*LAYER);
  for(let y=0;y<LAYER;y++) for(let x=0;x<LAYER;x++){ if(mask[y*LAYER+x]) continue; let near=0;
    for(let dy=-1;dy<=1&&!near;dy++) for(let dx=-1;dx<=1;dx++){ const X=x+dx,Y=y+dy; if(X>=0&&X<LAYER&&Y>=0&&Y<LAYER&&mask[Y*LAYER+X]){near=1;break;} }
    if(near) out[y*LAYER+x]=1; }
  for(let y=0;y<LAYER;y++) for(let x=0;x<LAYER;x++){ const k=y*LAYER+x; if(!mask[k]) continue;
    const i=k*4, c=[t.d[i],t.d[i+1],t.d[i+2]];
    b.px(ax-O+x, ay-O+y, opt.tint ? mix(c, opt.tint, opt.tintAmt||0.3) : c, opt.alpha||255); }
  for(let y=0;y<LAYER;y++) for(let x=0;x<LAYER;x++) if(out[y*LAYER+x]) b.px(ax-O+x, ay-O+y, K('outline'), opt.alpha||255);
}

/* ---------- 3×5 像素字（ASCII 标签；中文标签在真机由 Phaser Text 承担） ---------- */
const FONT = {
 A:['010','101','111','101','101'],B:['110','101','110','101','110'],C:['011','100','100','100','011'],D:['110','101','101','101','110'],
 E:['111','100','110','100','111'],F:['111','100','110','100','100'],G:['011','100','101','101','011'],H:['101','101','111','101','101'],
 I:['111','010','010','010','111'],K:['101','101','110','101','101'],L:['100','100','100','100','111'],M:['101','111','111','101','101'],
 N:['110','101','101','101','101'],O:['010','101','101','101','010'],P:['110','101','110','100','100'],Q:['010','101','101','110','011'],
 R:['110','101','110','101','101'],S:['011','100','010','001','110'],T:['111','010','010','010','010'],U:['101','101','101','101','111'],
 V:['101','101','101','101','010'],W:['101','101','111','111','101'],X:['101','101','010','101','101'],Y:['101','101','010','010','010'],
 '0':['111','101','101','101','111'],'1':['010','110','010','010','111'],'2':['110','001','010','100','111'],'3':['110','001','010','001','110'],
 '4':['101','101','111','001','001'],'5':['111','100','110','001','110'],'6':['011','100','110','101','010'],'7':['111','001','010','010','010'],
 '8':['010','101','010','101','010'],'9':['010','101','011','001','110'],'-':['000','000','111','000','000'],' ':['000','000','000','000','000'],
 '!':['010','010','010','000','010'],'?':['110','001','010','000','010']
};
function text(b, s, x, y, c, sc=2, shadow=K('outline')) {
  s = String(s).toUpperCase(); let cx = x;
  for (const ch of s) { const g = FONT[ch] || FONT[' '];
    for (let j=0;j<5;j++) for (let i=0;i<3;i++) if (g[j][i]==='1') {
      if (shadow) b.rect(cx+i*sc+sc, y+j*sc+sc, sc, sc, shadow, 200);
      b.rect(cx+i*sc, y+j*sc, sc, sc, c); }
    cx += 4*sc; }
  return cx;
}

/* ---------- 地面：草地 + 噪声 + 土路 + 区域地块 ---------- */
function ground(b) {
  for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
    const n = hash(x>>1, y>>1, 1), n2 = hash(x>>3, y>>3, 2);
    let c = n2 > 0.72 ? K('grass-h') : (n > 0.55 ? K('grass-b') : K('grass-s'));
    if (hash(x, y, 3) > 0.985) c = K('grass-d');
    b.px(x, y, c);
  }
  // 草丛（LPC 风格的小簇，稀疏）
  for (let i=0;i<520;i++){ const x=Math.floor(hash(i,7,4)*W), y=Math.floor(hash(i,13,5)*H);
    b.px(x,y,K('grass-h')); b.px(x+1,y-1,K('grass-h')); b.px(x-1,y-1,K('grass-b')); b.px(x,y-2,K('grass-h')); }
  // 小花（极少，纯装饰）
  for (let i=0;i<90;i++){ const x=Math.floor(hash(i,3,9)*W), y=Math.floor(hash(i,5,10)*H);
    b.px(x,y,K('cloth-c')); b.px(x+1,y,K('paper')); }
}
function road(b, x0,y0,x1,y1, wdt=26) {
  const n = Math.max(Math.abs(x1-x0), Math.abs(y1-y0));
  for (let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n);
    for (let dy=-wdt/2; dy<=wdt/2; dy++) for (let dx=-wdt/2; dx<=wdt/2; dx++) {
      const d = Math.sqrt(dx*dx+dy*dy); if (d > wdt/2) continue;
      const edge = d > wdt/2-3;
      const h = hash((x+dx)>>1, (y+dy)>>1, 21);
      let c = edge ? K('dirt-s') : (h > 0.8 ? K('dirt-h') : K('dirt-b'));
      b.px(x+dx, y+dy, c); } }
  // 车辙
  for (let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n);
    if (hash(i,2,31) > 0.35) b.px(x-5, y+ (y0===y1? -5:0), K('dirt-s'));
    if (hash(i,4,32) > 0.35) b.px(x+5, y+ (y0===y1? 5:0), K('dirt-s')); }
}

/* ---------- 区域地块（= Mission）：夯土底 + 四角木桩 + 篱笆缺口 ---------- */
function region(b, r) {
  const {x,y,w,h,cleared} = r;
  for (let j=0;j<h;j++) for (let i=0;i<w;i++) {
    const n = hash((x+i)>>2,(y+j)>>2,41);
    b.px(x+i, y+j, n>0.9 ? K('plot-h') : (n<0.1 ? K('plot-s') : K('plot-b'))); }
  // 内描边
  b.rect(x,y,w,2,K('plot-s')); b.rect(x,y,2,h,K('plot-s')); b.rect(x,y+h-2,w,2,K('plot-h')); b.rect(x+w-2,y,2,h,K('plot-h'));
  // 篱笆：上边 + 左右两边（下方留缺口 = 门）
  for (let i=6;i<w-6;i+=12){ b.rect(x+i,y-4,3,10,K('wood-b')); b.rect(x+i,y-4,3,2,K('wood-h')); b.rect(x+i+2,y-4,1,10,K('wood-s'));
    if (i+12<w-6){ b.rect(x+i+3,y-1,9,2,K('wood-b')); b.rect(x+i+3,y+3,9,2,K('wood-b')); } }
  for (let j=10;j<h-16;j+=12){ b.rect(x-4,y+j,3,10,K('wood-b')); b.rect(x-4,y+j,3,2,K('wood-h')); b.rect(x+w+1,y+j,3,10,K('wood-b')); b.rect(x+w+1,y+j,3,2,K('wood-h')); }
  // 点亮态（mission.phase='done'）：四角火盆
  if (cleared) for (const [cx,cy] of [[x+8,y+8],[x+w-9,y+8],[x+8,y+h-9],[x+w-9,y+h-9]]) torch(b,cx,cy,10);
}
function torch(b, cx, cy, hgt=16) {
  b.rect(cx-1, cy-hgt, 3, hgt, K('wood-b')); b.rect(cx+1, cy-hgt, 1, hgt, K('wood-s'));
  b.disc(cx, cy-hgt-3, 3, K('ember')); b.disc(cx, cy-hgt-4, 2, K('glow')); b.px(cx, cy-hgt-5, K('paper'));
  glow(b, cx, cy-hgt-3, 34, K('glow'), 0.30);
}
function glow(b, cx, cy, r, c, amt) {
  for (let y=-r;y<=r;y++) for (let x=-r;x<=r;x++){ const d=Math.sqrt(x*x+y*y); if(d>r) continue;
    const a = Math.pow(1-d/r, 2) * amt * 255; b.px(cx+x, cy+y, c, a); }
}

/* ---------- 建筑：4 原型 × 6 态 ---------- */
function plot(b, cx, cy, dim) { // 48×48 夯土地基（= BUILDING_SIZE）
  const x=cx-24, y=cy-24, f = c => dim ? mix(c, K('night'), 0.25) : c;
  b.rect(x,y,48,48,f(K('plot-b')));
  b.rect(x,y,48,1,f(K('plot-h'))); b.rect(x,y,1,48,f(K('plot-h')));
  b.rect(x,y+47,48,1,f(K('plot-s'))); b.rect(x+47,y,1,48,f(K('plot-s')));
  for (let k=0;k<10;k++){ const hx=x+3+Math.floor(hash(cx+k,cy,51)*42), hy=y+3+Math.floor(hash(cx+k,cy,52)*42); b.rect(hx,hy,2,1,f(K('stone-b'))); }
}
function stakes(b, cx, cy) { // queued：四根木桩 + 麻绳 + 地上的图纸卷
  for (const [px,py] of [[cx-22,cy-22],[cx+19,cy-22],[cx-22,cy+19],[cx+19,cy+19]]) {
    b.rect(px,py-8,3,11,K('wood-b')); b.rect(px,py-8,3,2,K('wood-h')); b.rect(px+2,py-8,1,11,K('wood-s')); }
  b.rect(cx-22,cy-5,44,1,K('thatch-b')); b.rect(cx-22,cy+10,44,1,K('thatch-b'));
  b.rect(cx-19,cy-22,1,44,K('thatch-b')); b.rect(cx+21,cy-22,1,44,K('thatch-b'));
  // 图纸（蓝晒）
  b.rect(cx-9,cy-4,18,13,K('slate-h')); b.rect(cx-9,cy-4,18,1,K('paper')); b.rect(cx-7,cy-1,12,1,K('paper')); b.rect(cx-7,cy+2,9,1,K('paper')); b.rect(cx-7,cy+5,12,1,K('paper'));
}
function scaffold(b, cx, cy, frozen) { // running / awaiting_approval：脚手架 + 吊臂
  const c = frozen ? K('neutral') : K('sem:progress');
  for (const px of [cx-26, cx+24]) { b.rect(px, cy-58, 2, 62, K('wood-b')); b.rect(px+1, cy-58, 1, 62, K('wood-s')); }
  for (let j=0;j<4;j++){ const yy = cy-52 + j*16; b.rect(cx-26, yy, 52, 2, K('wood-b')); b.rect(cx-26, yy, 52, 1, K('wood-h'));
    for (let i=0;i<52;i+=6) b.px(cx-26+i, yy-1, c); }
  // 斜撑
  b.line(cx-26,cy-40,cx-8,cy-52,K('wood-h'),1); b.line(cx+25,cy-24,cx+8,cy-36,K('wood-h'),1);
  // 吊臂（running 摆到左上；awaiting 收拢停摆）
  if (!frozen) { b.rect(cx+6,cy-74,2,18,K('wood-b')); b.rect(cx-14,cy-76,24,2,K('wood-b')); b.rect(cx-14,cy-76,24,1,K('wood-h'));
    b.rect(cx-13,cy-74,1,12,K('thatch-b')); b.rect(cx-15,cy-62,5,5,K('stone-b')); b.rect(cx-15,cy-62,5,1,K('stone-h'));
    b.rect(cx+6,cy-76,3,3,K('sem:progress')); }
  else { b.rect(cx+6,cy-66,2,10,K('wood-b')); b.rect(cx-4,cy-68,12,2,K('wood-b')); b.rect(cx-3,cy-66,1,8,K('thatch-b')); }
}
function approvalBoard(b, cx, cy) { // awaiting_approval：告示牌 + 封蜡 + 琥珀旗
  b.rect(cx-6, cy+6, 2, 18, K('wood-b')); b.rect(cx+4, cy+6, 2, 18, K('wood-b'));
  b.rect(cx-11, cy-6, 22, 14, K('wood-b')); b.rect(cx-11, cy-6, 22, 1, K('wood-h')); b.rect(cx-11, cy+7, 22, 1, K('wood-s'));
  b.rect(cx-8, cy-4, 16, 10, K('paper')); b.rect(cx-6, cy-2, 9, 1, K('ink')); b.rect(cx-6, cy+1, 11, 1, K('ink')); b.rect(cx-6, cy+4, 6, 1, K('ink'));
  b.disc(cx+5, cy+4, 2, K('sem:progress')); // 封蜡（琥珀 = 进度语义，不是失败红）
  // 旗
  b.rect(cx+16, cy-30, 2, 34, K('wood-b')); b.rect(cx+18, cy-30, 12, 8, K('sem:progress')); b.rect(cx+18, cy-30, 12, 1, K('glow')); b.rect(cx+18, cy-23, 12, 1, K('wood-b'));
}
function doneFlag(b, cx, cy) { // completed：屋顶翠绿小旗
  b.rect(cx-1, cy-16, 2, 16, K('wood-b')); b.rect(cx+1, cy-16, 9, 6, K('sem:success')); b.rect(cx+1, cy-16, 9, 1, K('paper'));
}
function ruin(b, cx, cy) { // failed：塌架 + 碎石 + 绯红标记
  b.rect(cx-20, cy-18, 4, 30, K('wood-s')); b.rect(cx-20, cy-18, 4, 2, K('wood-b'));
  b.line(cx-16, cy-6, cx+8, cy+14, K('wood-b'), 2); b.line(cx+14, cy-20, cx-2, cy+12, K('wood-s'), 2);
  b.rect(cx+10, cy-14, 3, 24, K('wood-b'));
  for (let k=0;k<16;k++){ const hx=cx-18+Math.floor(hash(k,cx,61)*36), hy=cy-6+Math.floor(hash(k,cy,62)*26);
    const s = hash(k,3,63) > 0.5 ? K('stone-b') : K('stone-s'); b.rect(hx,hy,3,2,s); b.px(hx,hy,K('stone-h')); }
  // 绯红木牌（danger）
  b.rect(cx-1, cy-34, 2, 18, K('wood-b')); b.rect(cx-9, cy-42, 18, 10, K('sem:danger')); b.rect(cx-9, cy-42, 18, 1, K('paper'));
  b.line(cx-5, cy-40, cx+4, cy-34, K('paper'), 2); b.line(cx+4, cy-40, cx-5, cy-34, K('paper'), 2);
}
function dismantled(b, cx, cy) { // cancelled：拆到一半，木料堆 + 灰封条（无烟）
  for (let k=0;k<5;k++){ const yy = cy-8+k*4; b.rect(cx-18, yy, 34, 3, k%2?K('wood-b'):K('wood-h')); b.rect(cx-18, yy+2, 34, 1, K('wood-s')); }
  b.rect(cx-14, cy+12, 26, 4, K('wood-b')); b.rect(cx-14, cy+12, 26, 1, K('wood-h'));
  b.rect(cx-22, cy-20, 3, 12, K('wood-s')); b.rect(cx+18, cy-20, 3, 12, K('wood-s'));
  // 封条（中性灰 = 既非成功也非失败）
  b.line(cx-20, cy-18, cx+20, cy+18, K('neutral'), 2); b.line(cx+20, cy-18, cx-20, cy+18, K('neutral'), 2);
  b.rect(cx-5, cy-3, 10, 6, K('paper')); b.rect(cx-4, cy-1, 8, 1, K('ink')); b.rect(cx-4, cy+1, 5, 1, K('ink'));
}
function smoke(b, cx, cy, dark) { // failed 的三团烟（与 building-layer 的 SMOKE_PUFF_COUNT=3 同口径）
  for (let k=0;k<3;k++){ const yy = cy-48-k*13, r = 6-k; b.disc(cx+ (k%2?4:-3), yy, r, dark?K('stone-h'):K('neutral'), 200-k*30); b.disc(cx+(k%2?3:-4), yy-1, r-2, K('stone-b'), 160-k*20); }
}

/* 四种原型（完工态本体） */
function archDev(t, ax, ay) { // 开发 = 铁匠铺：石基 + 木构 + 大烟囱 + 铁砧
  t.rect(ax-30, ay-6, 60, 30, K('stone-b')); t.rect(ax-30, ay-6, 60, 2, K('stone-h')); t.rect(ax-30, ay+22, 60, 2, K('stone-s'));
  for (let j=0;j<4;j++) for (let i=0;i<7;i++) if ((i+j)%2===0) t.rect(ax-28+i*8, ay-2+j*7, 7, 6, K('stone-s'));
  t.rect(ax-26, ay-38, 52, 32, K('plaster-b')); t.rect(ax-26, ay-38, 52, 2, K('plaster-h')); t.rect(ax-26, ay-8, 52, 2, K('plaster-s'));
  t.rect(ax-26, ay-38, 3, 32, K('wood-b')); t.rect(ax+23, ay-38, 3, 32, K('wood-b')); t.rect(ax-1, ay-38, 3, 32, K('wood-b'));
  t.rect(ax-32, ay-52, 64, 14, K('slate-b')); t.rect(ax-32, ay-52, 64, 2, K('slate-h')); t.rect(ax-32, ay-39, 64, 1, K('slate-s'));
  for (let i=0;i<64;i+=8) t.rect(ax-32+i, ay-48, 1, 9, K('slate-s'));
  t.rect(ax+12, ay-72, 12, 22, K('stone-b')); t.rect(ax+12, ay-72, 12, 2, K('stone-h')); t.rect(ax+22, ay-72, 2, 22, K('stone-s')); t.rect(ax+12, ay-72, 2, 22, K('stone-h'));
  t.rect(ax+14, ay-70, 8, 2, K('ember')); // 炉膛余火
  t.rect(ax-20, ay-30, 10, 10, K('glow')); t.rect(ax-20, ay-30, 10, 1, K('wood-s')); t.rect(ax-15, ay-30, 1, 10, K('wood-s')); t.rect(ax-20, ay-25, 10, 1, K('wood-s'));
  t.rect(ax-6, ay-26, 12, 20, K('wood-b')); t.rect(ax-6, ay-26, 12, 2, K('wood-h')); t.rect(ax+4, ay-26, 2, 20, K('wood-s')); t.px(ax+2, ay-16, K('glow'));
  // 铁砧
  t.rect(ax+30, ay+8, 14, 4, K('stone-s')); t.rect(ax+30, ay+8, 14, 1, K('stone-h')); t.rect(ax+33, ay+12, 8, 6, K('wood-b')); t.rect(ax+31, ay+18, 12, 3, K('stone-s'));
}
function archTest(t, ax, ay) { // 测试 = 瞭望塔 / 烽火台
  t.rect(ax-20, ay-6, 40, 30, K('stone-b')); t.rect(ax-20, ay-6, 40, 2, K('stone-h')); t.rect(ax-20, ay+22, 40, 2, K('stone-s'));
  t.rect(ax-16, ay-56, 32, 52, K('stone-b')); t.rect(ax-16, ay-56, 32, 2, K('stone-h')); t.rect(ax+13, ay-56, 3, 52, K('stone-s')); t.rect(ax-16, ay-56, 3, 52, K('stone-h'));
  for (let j=0;j<6;j++) for (let i=0;i<4;i++) if ((i+j)%2===0) t.rect(ax-13+i*7, ay-52+j*8, 6, 7, K('stone-s'));
  // 城垛
  for (let i=0;i<5;i++) t.rect(ax-20+i*9, ay-64, 6, 8, K('stone-b'));
  t.rect(ax-20, ay-58, 40, 2, K('stone-h')); t.rect(ax-20, ay-64, 40, 1, K('stone-h'));
  // 烽火盆（翠绿火 = 验收通过）
  t.rect(ax-6, ay-72, 12, 6, K('stone-s')); t.rect(ax-6, ay-72, 12, 1, K('stone-h'));
  t.disc(ax, ay-76, 5, K('sem:success')); t.disc(ax, ay-78, 3, K('paper'));
  t.rect(ax-5, ay-30, 10, 12, K('glow')); t.rect(ax-5, ay-30, 10, 1, K('stone-s')); t.rect(ax, ay-30, 1, 12, K('stone-s'));
  t.rect(ax-6, ay-6, 12, 22, K('wood-b')); t.rect(ax-6, ay-6, 12, 2, K('wood-h')); t.rect(ax+4, ay-6, 2, 22, K('wood-s'));
}
function archRes(t, ax, ay) { // 调研 = 学者小屋：茅草顶 + 圆窗 + 书架卷轴
  t.rect(ax-28, ay-4, 56, 28, K('stone-b')); t.rect(ax-28, ay-4, 56, 2, K('stone-h')); t.rect(ax-28, ay+22, 56, 2, K('stone-s'));
  t.rect(ax-24, ay-34, 48, 30, K('plaster-b')); t.rect(ax-24, ay-34, 48, 2, K('plaster-h')); t.rect(ax-24, ay-6, 48, 2, K('plaster-s'));
  t.rect(ax-24, ay-34, 3, 30, K('wood-b')); t.rect(ax+21, ay-34, 3, 30, K('wood-b'));
  // 茅草屋顶（斜面）
  for (let j=0;j<22;j++){ const inset = Math.floor(j*1.2); t.rect(ax-30+inset, ay-56+j, 60-inset*2, 1, j<3?K('thatch-h'):(j>18?K('thatch-s'):K('thatch-b'))); }
  for (let i=-28;i<28;i+=5) t.rect(ax+i, ay-54, 1, 20, K('thatch-s'), 120);
  // 圆窗
  t.disc(ax-10, ay-22, 7, K('wood-b')); t.disc(ax-10, ay-22, 5, K('glow')); t.rect(ax-10, ay-27, 1, 11, K('wood-b')); t.rect(ax-15, ay-22, 11, 1, K('wood-b'));
  t.rect(ax+6, ay-24, 12, 18, K('wood-b')); t.rect(ax+6, ay-24, 12, 2, K('wood-h')); t.rect(ax+16, ay-24, 2, 18, K('wood-s'));
  // 屋顶望远镜
  t.rect(ax+6, ay-66, 3, 10, K('wood-b')); t.rect(ax+2, ay-70, 14, 4, K('stone-h')); t.rect(ax+2, ay-70, 14, 1, K('paper')); t.rect(ax+14, ay-69, 3, 2, K('sem:unit'));
  // 卷轴堆
  for (let k=0;k<4;k++){ t.rect(ax+30, ay+10-k*4, 10, 3, K('paper')); t.rect(ax+30, ay+12-k*4, 10, 1, K('plaster-s')); t.rect(ax+29, ay+10-k*4, 2, 3, K('cloth-a')); }
}
function archDes(t, ax, ay) { // 设计 = 染坊 / 画坊：彩色布匹 + 大窗
  t.rect(ax-28, ay-4, 56, 28, K('stone-b')); t.rect(ax-28, ay-4, 56, 2, K('stone-h')); t.rect(ax-28, ay+22, 56, 2, K('stone-s'));
  t.rect(ax-24, ay-36, 48, 32, K('plaster-h')); t.rect(ax-24, ay-36, 48, 2, K('paper')); t.rect(ax-24, ay-6, 48, 2, K('plaster-s'));
  t.rect(ax-24, ay-36, 3, 32, K('wood-b')); t.rect(ax+21, ay-36, 3, 32, K('wood-b'));
  t.rect(ax-30, ay-50, 60, 14, K('cloth-a')); t.rect(ax-30, ay-50, 60, 2, K('cloth-c')); t.rect(ax-30, ay-37, 60, 1, K('wood-s'));
  for (let i=0;i<60;i+=7) t.rect(ax-30+i, ay-48, 2, 11, K('wood-b'), 110);
  t.rect(ax-18, ay-28, 20, 16, K('glow')); t.rect(ax-18, ay-28, 20, 1, K('wood-s')); t.rect(ax-8, ay-28, 1, 16, K('wood-s')); t.rect(ax-18, ay-20, 20, 1, K('wood-s'));
  t.rect(ax+6, ay-26, 12, 22, K('wood-b')); t.rect(ax+6, ay-26, 12, 2, K('wood-h')); t.rect(ax+16, ay-26, 2, 22, K('wood-s'));
  // 晾布绳 + 三匹布
  t.rect(ax-36, ay-62, 2, 30, K('wood-b')); t.rect(ax+34, ay-62, 2, 30, K('wood-b')); t.rect(ax-36, ay-62, 72, 1, K('thatch-b'));
  [['cloth-a',-30],['cloth-b',-10],['cloth-c',10]].forEach(([c,dx]) => { t.rect(ax+dx, ay-61, 16, 22, K(c)); t.rect(ax+dx, ay-61, 16, 1, K('paper')); t.rect(ax+dx+15, ay-61, 1, 22, K('outline'),90); });
  // 染缸
  t.rect(ax+30, ay+8, 12, 10, K('wood-b')); t.rect(ax+30, ay+8, 12, 2, K('wood-h')); t.rect(ax+32, ay+10, 8, 3, K('cloth-b'));
}
const ARCH = { dev: archDev, test: archTest, res: archRes, des: archDes };

function building(b, cx, cy, arch, state) {
  const dim = state === 'queued' || state === 'cancelled';
  plot(b, cx, cy, dim);
  if (state === 'queued') { stakes(b, cx, cy); return; }
  if (state === 'cancelled') { dismantled(b, cx, cy); return; }
  if (state === 'failed') { ruin(b, cx, cy); smoke(b, cx, cy, true); return; }
  if (state === 'running' || state === 'awaiting_approval') {
    // 施工中：只起一半（地基 + 立柱 + 半截墙），脚手架在外
    sprite(b, cx, cy, (t, ax, ay) => {
      t.rect(ax-30, ay-6, 60, 30, K('stone-b')); t.rect(ax-30, ay-6, 60, 2, K('stone-h')); t.rect(ax-30, ay+22, 60, 2, K('stone-s'));
      for (let j=0;j<4;j++) for (let i=0;i<7;i++) if ((i+j)%2===0) t.rect(ax-28+i*8, ay-2+j*7, 7, 6, K('stone-s'));
      for (const px of [-26, -2, 22]) { t.rect(ax+px, ay-40, 4, 34, K('wood-b')); t.rect(ax+px, ay-40, 4, 2, K('wood-h')); t.rect(ax+px+3, ay-40, 1, 34, K('wood-s')); }
      t.rect(ax-26, ay-42, 52, 3, K('wood-b')); t.rect(ax-26, ay-42, 52, 1, K('wood-h'));
      t.rect(ax-24, ay-22, 20, 16, K('plaster-b')); t.rect(ax-24, ay-22, 20, 1, K('plaster-h')); // 半截墙
      if (arch === 'test') { t.rect(ax-16, ay-52, 32, 46, K('stone-b')); t.rect(ax-16, ay-52, 32, 2, K('stone-h')); t.rect(ax+13, ay-52, 3, 46, K('stone-s')); }
      if (arch === 'des') { t.rect(ax+6, ay-26, 12, 20, K('wood-b')); t.rect(ax-18, ay-28, 18, 14, K('glow')); }
      if (arch === 'res') { t.rect(ax-10, ay-22, 16, 16, K('plaster-b')); t.disc(ax-2, ay-14, 5, K('glow')); }
      if (arch === 'dev') { t.rect(ax+12, ay-56, 10, 18, K('stone-b')); t.rect(ax+12, ay-56, 10, 2, K('stone-h')); }
    });
    scaffold(b, cx, cy, state === 'awaiting_approval');
    if (state === 'awaiting_approval') approvalBoard(b, cx, cy);
    return;
  }
  // completed
  sprite(b, cx, cy, ARCH[arch]);
  doneFlag(b, cx + (arch === 'test' ? 18 : 22), cy - (arch === 'test' ? 58 : 44));
  // 窗灯暖光
  if (arch === 'dev') glow(b, cx-15, cy-25, 26, K('glow'), 0.22);
  if (arch === 'test') glow(b, cx, cy-24, 26, K('glow'), 0.22);
  if (arch === 'res') glow(b, cx-10, cy-22, 26, K('glow'), 0.22);
  if (arch === 'des') glow(b, cx-8, cy-20, 30, K('glow'), 0.22);
}

/* ---------- 角色：从 LPC 合成表抠帧 ---------- */
const SHEET = PNG.sync.read(fs.readFileSync(path.join(WT, 'reports/weak-model/task-213-composed-walk-claude-code.png')));
function frame(row, col) { // 64×64 单元
  const cw = 64, out = new Buf(cw, cw);
  for (let y=0;y<cw;y++) for (let x=0;x<cw;x++){ const i=((row*cw+y)*SHEET.width+(col*cw+x))*4, j=(y*cw+x)*4;
    out.d[j]=SHEET.data[i]; out.d[j+1]=SHEET.data[i+1]; out.d[j+2]=SHEET.data[i+2]; out.d[j+3]=SHEET.data[i+3]; }
  return out;
}
function drawChar(b, row, col, cx, cy, opt={}) {
  const f = frame(row, col), s = opt.scale || 1;
  for (let y=0;y<64;y++) for (let x=0;x<64;x++){ const i=(y*64+x)*4, a=f.d[i+3]; if (a < 20) continue;
    let c = [f.d[i],f.d[i+1],f.d[i+2]];
    if (opt.gray) { const y0=Math.round(0.2126*c[0]+0.7152*c[1]+0.0722*c[2]); c=[y0,y0,y0]; }
    for (let dy=0;dy<s;dy++) for (let dx=0;dx<s;dx++) b.px(cx-32*s+x*s+dx, cy-48*s+y*s+dy, c, a); }
  if (opt.ring) { b.ring(cx, cy+2, 13, 15, K('sem:unit'), 220); }
}
function prop(b, kind, x, y) { // 随身道具（§8）
  if (kind === 'hammer') { b.rect(x, y-8, 2, 10, K('wood-h')); b.rect(x-3, y-11, 8, 4, K('stone-h')); b.rect(x-3, y-8, 8, 1, K('stone-s')); }
  if (kind === 'bucket') { b.rect(x, y-6, 8, 7, K('wood-b')); b.rect(x, y-6, 8, 1, K('wood-h')); b.rect(x+1, y-5, 6, 2, K('sem:unit')); b.rect(x+3, y-9, 2, 3, K('stone-h')); }
  if (kind === 'scroll') { b.rect(x, y-4, 9, 6, K('paper')); b.rect(x, y-4, 9, 1, K('plaster-h')); b.rect(x+1, y-2, 6, 1, K('ink')); b.rect(x-1, y-4, 2, 6, K('cloth-a')); }
  if (kind === 'brush') { b.rect(x, y-10, 2, 11, K('wood-h')); b.rect(x-1, y-13, 4, 4, K('cloth-a')); b.rect(x-1, y-13, 4, 1, K('cloth-c')); }
  if (kind === 'lantern') { b.rect(x, y-9, 6, 8, K('stone-s')); b.rect(x+1, y-8, 4, 6, K('glow')); b.rect(x+2, y-11, 2, 2, K('stone-h')); glow(b, x+3, y-5, 20, K('glow'), 0.25); }
  if (kind === 'plank') { b.rect(x-2, y-6, 16, 3, K('wood-h')); b.rect(x-2, y-3, 16, 1, K('wood-s')); }
}

/* ---------- 装饰（§7） ---------- */
function well(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-12,ay-4,24,10,K('stone-b')); t.rect(ax-12,ay-4,24,2,K('stone-h')); t.rect(ax-12,ay+4,24,2,K('stone-s'));
  t.rect(ax-9,ay-2,18,5,K('sem:unit'),160); t.rect(ax-12,ay-18,2,16,K('wood-b')); t.rect(ax+10,ay-18,2,16,K('wood-b')); t.rect(ax-14,ay-20,28,3,K('wood-h')); t.rect(ax-1,ay-17,2,10,K('thatch-b')); }); }
function barrel(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-6,ay-10,12,13,K('wood-b')); t.rect(ax-6,ay-10,12,2,K('wood-h')); t.rect(ax+4,ay-10,2,13,K('wood-s')); t.rect(ax-6,ay-5,12,1,K('stone-h')); t.rect(ax-6,ay,12,1,K('stone-h')); }); }
function crate(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-7,ay-9,14,12,K('wood-b')); t.rect(ax-7,ay-9,14,2,K('wood-h')); t.rect(ax-7,ay-9,2,12,K('wood-h')); t.rect(ax-7,ay-7,14,1,K('wood-s')); t.rect(ax-1,ay-9,1,12,K('wood-s')); }); }
function hay(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-9,ay-8,18,11,K('thatch-b')); t.rect(ax-9,ay-8,18,2,K('thatch-h')); t.rect(ax-9,ay+1,18,2,K('thatch-s')); t.rect(ax-4,ay-8,1,11,K('thatch-s')); t.rect(ax+3,ay-8,1,11,K('thatch-s')); }); }
function signpost(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-1,ay-16,3,20,K('wood-b')); t.rect(ax-10,ay-18,20,8,K('wood-h')); t.rect(ax-10,ay-18,20,1,K('paper')); t.rect(ax-10,ay-11,20,1,K('wood-s')); t.rect(ax-7,ay-15,10,1,K('ink')); t.rect(ax-7,ay-13,7,1,K('ink')); }); }
function cart(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-16,ay-10,30,10,K('wood-b')); t.rect(ax-16,ay-10,30,2,K('wood-h')); t.rect(ax-16,ay-1,30,1,K('wood-s')); t.disc(ax-8,ay+2,5,K('wood-s')); t.disc(ax-8,ay+2,2,K('wood-h')); t.disc(ax+8,ay+2,5,K('wood-s')); t.disc(ax+8,ay+2,2,K('wood-h')); t.rect(ax-12,ay-14,20,5,K('thatch-b')); t.rect(ax-12,ay-14,20,1,K('thatch-h')); }); }
function tree(b, x, y, s=1) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-3,ay-10,6,14,K('wood-b')); t.rect(ax-3,ay-10,2,14,K('wood-h'));
  t.disc(ax,ay-22,13*s,K('grass-s')); t.disc(ax-5,ay-26,9*s,K('grass-b')); t.disc(ax+4,ay-27,8*s,K('grass-h')); t.disc(ax-2,ay-30,5*s,K('grass-h')); }); }
function bush(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.disc(ax,ay-5,8,K('grass-s')); t.disc(ax-3,ay-7,5,K('grass-b')); t.disc(ax+3,ay-7,4,K('grass-h')); }); }
function stone(b, x, y) { sprite(b, x, y, (t,ax,ay)=>{ t.rect(ax-7,ay-5,14,8,K('stone-b')); t.rect(ax-7,ay-5,14,2,K('stone-h')); t.rect(ax-7,ay+1,14,2,K('stone-s')); t.rect(ax-4,ay-7,8,3,K('stone-b')); }); }
function lanternPost(b, x, y) { b.rect(x-1, y-22, 3, 22, K('wood-b')); b.rect(x+1, y-22, 1, 22, K('wood-s')); b.rect(x-4, y-24, 9, 2, K('wood-b'));
  b.rect(x-2, y-30, 6, 6, K('stone-s')); b.rect(x-1, y-29, 4, 4, K('glow')); glow(b, x+1, y-27, 44, K('glow'), 0.28); }

/* ---------- 场景装配 ---------- */
const b = new Buf(W, H, 'grass-b');
ground(b);

// 区域（= Mission）：4 个地块格
const regions = [
  { id:'M1', name:'DEV',  tag:'P0', x: 40,  y: 44,  w: 400, h: 290, cleared:false },
  { id:'M2', name:'TEST', tag:'P1', x: 520, y: 44,  w: 400, h: 290, cleared:false },
  { id:'M3', name:'RES',  tag:'P2', x: 40,  y: 386, w: 400, h: 290, cleared:false },
  { id:'M4', name:'DES',  tag:'P1', x: 520, y: 386, w: 400, h: 290, cleared:true  },
];
// 道路：区域之间的土路（= Mission.dependsOn 的「踩实」表现）
road(b, 430, 190, 530, 190, 30); road(b, 240, 326, 240, 394, 30); road(b, 720, 326, 720, 394, 30); road(b, 430, 530, 530, 530, 30);

// 装饰（先画，压在地面之上、建筑之下）
tree(b, 20, 40); tree(b, 940, 60, 1.1); tree(b, 26, 700); tree(b, 936, 690, 1.1); tree(b, 480, 20, 0.9);
bush(b, 470, 330); bush(b, 490, 350); bush(b, 18, 360); bush(b, 945, 360); stone(b, 470, 690); stone(b, 20, 200); stone(b, 940, 250);
cart(b, 480, 360); hay(b, 458, 330); hay(b, 500, 340);

for (const r of regions) region(b, r);

// 12 栋楼：4 原型 × 6 态
const B = [
  // M1 开发街区
  { cx: 110, cy: 150, arch:'dev',  state:'completed' },
  { cx: 240, cy: 150, arch:'dev',  state:'running' },
  { cx: 370, cy: 150, arch:'dev',  state:'queued' },
  { cx: 175, cy: 270, arch:'dev',  state:'running' },
  // M2 测试街区
  { cx: 590, cy: 150, arch:'test', state:'awaiting_approval' },
  { cx: 720, cy: 150, arch:'test', state:'completed' },
  { cx: 850, cy: 150, arch:'test', state:'running' },
  // M3 调研街区
  { cx: 110, cy: 490, arch:'res',  state:'completed' },
  { cx: 240, cy: 490, arch:'res',  state:'failed' },
  { cx: 370, cy: 490, arch:'res',  state:'running' },
  // M4 设计街区（已点亮）
  { cx: 590, cy: 490, arch:'des',  state:'cancelled' },
  { cx: 720, cy: 490, arch:'des',  state:'completed' },
  { cx: 850, cy: 490, arch:'des',  state:'queued' },
];
// 先画后排（y 小）再画前排，保证遮挡正确
[...B].sort((p,q)=>p.cy-q.cy).forEach(o => building(b, o.cx, o.cy, o.arch, o.state));

// 装饰：与建筑同层，按 y 排序补画
lanternPost(b, 60, 320); lanternPost(b, 420, 320); lanternPost(b, 540, 320); lanternPost(b, 900, 320);
lanternPost(b, 60, 660); lanternPost(b, 420, 660); lanternPost(b, 540, 660); lanternPost(b, 900, 660);
well(b, 240, 320); barrel(b, 130, 200); barrel(b, 142, 204); crate(b, 300, 205); crate(b, 800, 205); hay(b, 690, 205);
signpost(b, 470, 190); signpost(b, 240, 356); barrel(b, 760, 560); crate(b, 660, 560); hay(b, 890, 560); well(b, 720, 620);

// 角色（6 个 LPC 角色）
// 1 铁匠（开发·完工楼旁，拎锤） 2 木匠（开发·施工中，扛木板） 3 试炼官（测试·待批，站立等待）
// 4 学者（调研·完工，抱卷轴） 5 画师（设计·完工，执笔） 6 巡夜人（提灯，走在土路上）
drawChar(b, 2, 0, 138, 222, {});           prop(b, 'hammer', 150, 226);
drawChar(b, 1, 3, 268, 228, {});           prop(b, 'plank', 278, 222);
drawChar(b, 2, 4, 628, 226, {});           prop(b, 'scroll', 640, 230);
drawChar(b, 2, 2, 138, 562, {});           prop(b, 'scroll', 150, 566);
drawChar(b, 2, 6, 752, 562, { ring:true }); prop(b, 'brush', 764, 566);
drawChar(b, 3, 4, 480, 420, {});           prop(b, 'lantern', 492, 426);

// 昼夜：入夜（AMBIENCE_METRICS.warmHours 19-24）——整体压一层夜色，再让灯光透出来
function nightPass(b) {
  const n = K('night');
  for (let y=0;y<H;y++) for (let x=0;x<W;x++){ const i=(y*W+x)*4;
    b.d[i]=Math.round(b.d[i]*0.84 + n[0]*0.16); b.d[i+1]=Math.round(b.d[i+1]*0.82 + n[1]*0.18); b.d[i+2]=Math.round(b.d[i+2]*0.80 + n[2]*0.20); }
}
nightPass(b);
// 依赖光路（Mission.dependsOn → 道路上的一条流动光带）
function flow(b, x0,y0,x1,y1, state) {
  const c = state==='flowing' ? K('sem:success') : (state==='broken' ? K('sem:danger') : K('neutral'));
  const n = Math.max(Math.abs(x1-x0), Math.abs(y1-y0));
  for (let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n);
    if (((i>>3)&1)===0) { b.rect(x-2,y-2,4,4,c,240); } }
}
flow(b, 440,190, 520,190, 'blocked');   // M1 → M2：上游未完，灰
flow(b, 240,334, 240,386, 'flowing');   // M1 → M3：上游 done，绿
flow(b, 720,334, 720,386, 'broken');    // M2 → M4：上游有 failed，断红
flow(b, 440,530, 520,530, 'flowing');

// 状态标签（ASCII；真机用中文 Phaser Text）
const STATE_TAG = { queued:['QUEUE', K('neutral')], running:['RUN', K('sem:progress')], awaiting_approval:['WAIT', K('sem:progress')], completed:['DONE', K('sem:success')], failed:['FAIL', K('sem:danger')], cancelled:['CANCEL', K('neutral')] };
for (const o of B) { const [t,c] = STATE_TAG[o.state];
  b.rect(o.cx-24, o.cy+28, 48, 13, K('outline'), 210); b.rect(o.cx-24, o.cy+28, 48, 1, c, 200);
  text(b, t, o.cx-24+Math.round((48 - t.length*8)/2)+1, o.cy+31, c, 2); }

// 区域名 + 优先级旗
for (const r of regions) {
  b.rect(r.x+6, r.y+6, 92, 18, K('outline'), 215); b.rect(r.x+6, r.y+6, 3, 18, K('sem:accent'));
  text(b, r.name, r.x+14, r.y+10, K('paper'), 2);
  text(b, r.tag, r.x+70, r.y+10, K('sem:accent'), 2);
}

// 依赖光路（Mission.dependsOn → 道路上的一条流动光带）
function flow(b, x0,y0,x1,y1, state) {
  const c = state==='flowing' ? K('sem:success') : (state==='broken' ? K('sem:danger') : K('neutral'));
  const n = Math.max(Math.abs(x1-x0), Math.abs(y1-y0));
  for (let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n);
    if (((i>>3)&1)===0) { b.rect(x-2,y-2,4,4,c,240); } }
}
flow(b, 440,190, 520,190, 'blocked');   // M1 → M2：上游未完，灰
flow(b, 240,334, 240,386, 'flowing');   // M1 → M3：上游 done，绿
flow(b, 720,334, 720,386, 'broken');    // M2 → M4：上游有 failed，断红
flow(b, 440,530, 520,530, 'flowing');


// 灯光回补（暖光在夜色之上重新点亮）
for (const o of B) if (o.state==='completed') glow(b, o.cx-8, o.cy-22, 34, K('glow'), 0.20);
[[60,320],[420,320],[540,320],[900,320],[60,660],[420,660],[540,660],[900,660]].forEach(([x,y]) => glow(b, x+1, y-27, 46, K('glow'), 0.26));
regions.filter(r=>r.cleared).forEach(r => [[r.x+8,r.y+8],[r.x+r.w-9,r.y+8],[r.x+8,r.y+r.h-9],[r.x+r.w-9,r.y+r.h-9]].forEach(([x,y]) => glow(b, x, y-13, 36, K('glow'), 0.28)));
glow(b, 480, 420, 40, K('glow'), 0.22); // 巡夜人的灯

// 渐晕（VIGNETTE_DEPTH 口径：四周压暗）
for (let y=0;y<H;y++) for (let x=0;x<W;x++){ const dx=Math.min(x, W-1-x)/160, dy=Math.min(y, H-1-y)/160;
  const e = Math.min(1, Math.min(dx,dy)); if (e>=1) continue; const a = Math.pow(1-e, 2)*0.55*255;
  b.px(x,y,K('outline'), a); }

// 图例
b.rect(8, 694, 470, 20, K('outline'), 220);
text(b, 'STRATIX FRONTIER - LPC FIRST MOCK 960X720 - 4 REGIONS / 12 TASKS / 6 UNITS', 14, 699, K('paper'), 1);

console.log('wrote', b.save('mock-panorama.png'));
