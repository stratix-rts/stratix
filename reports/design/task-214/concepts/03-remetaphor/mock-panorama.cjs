#!/usr/bin/env node
/* 03-remetaphor/mock-panorama.cjs —— 《灯楼夜班》概念全景 mock（960×720，4 区域 / 12 任务窗 / 6 角色）
   皮肤 = 本号位概念。通用工具（Buf / scale / LPC 抠帧）参考 ab-m4/render-kimi.cjs，场景与皮肤全部自写。
   ★ 概念差异：楼 = Mission（4 栋），窗 = 任务（12 扇）。形状编码任务类型，颜色编码任务状态。
   ★ 坐标口径沿用 MapBoard：REGION 7×5 格、区域内 BUILDING_COLUMNS=4 × BUILDING_ROWS=3、BUILDING_SIZE=48
     （src/world/objects/task-building.ts:51-61）—— 本 mock 把 BUILDING_SIZE 当「窗位边长」用。 */
const fs = require('fs'), path = require('path');
const WT = "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree";
const { PNG } = require(WT + '/node_modules/pngjs');
const OUT = path.join(WT, 'reports/design/task-214/concepts/03-remetaphor');
fs.mkdirSync(OUT, { recursive: true });

/* ---------- §3 色板（语义色逐字取 src/core/theme/visual-spec.ts:47-55） ---------- */
const C = {
  background:'#0d1126', grid:'#1a2140',
  unit:'#4fc3f7', progress:'#f0a020', success:'#2ecc71', danger:'#ff5470', accent:'#8a6bff',
  deck_s:'#0f1530', deck_b:'#141b38', deck_h:'#1c2548', deck_line:'#222b52',
  plinth_s:'#19213e', plinth_b:'#232d52', plinth_h:'#35416c',
  tower_s:'#1d2546', tower_b:'#29335e', tower_h:'#3b487e', tower_top:'#55659f',
  frame:'#8a99c4', frame_s:'#4d5a8c', recess:'#171e3c',
  glass_off:'#0c1128', glass_off_h:'#161d40',
  amber:'#f0a020', amber_h:'#ffd27a', amber_s:'#a8650e',
  green:'#2ecc71', green_h:'#9ff5c4', green_s:'#17803f',
  red:'#ff5470', red_h:'#ff9fb0', red_s:'#9c2240',
  grey:'#39436a', grey_h:'#55628e', grey_s:'#252c4c',
  beam:'#ffe9a8', outline:'#080b1a', smoke:'#8a94b8', ink:'#0b1024', wood:'#6b4a35', wood_h:'#a2764d', wood_s:'#3a2a25'
};
const hex = h => [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const K = n => hex(C[n]);
const hash = (x,y,s=0) => { let n = Math.imul(x|0,374761393) ^ Math.imul(y|0,668265263) ^ Math.imul(s|0,2246822519); n = Math.imul(n^(n>>>13),1274126177); return ((n^(n>>>16))>>>0)/4294967296; };
const lum = c => { const f = v => { v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
const desat = (c,p) => { const y=lum(c)*255; return [0,1,2].map(i=>Math.round(c[i]+(y-c[i])*p)); };
const mix = (a,b,t) => [0,1,2].map(i=>Math.round(a[i]+(b[i]-a[i])*t));

class Buf {
  constructor(w,h,fill){ this.w=w; this.h=h; this.d=new Uint8Array(w*h*4);
    if(fill){ const c=hex(C[fill]||fill); for(let i=0;i<w*h;i++){ this.d[i*4]=c[0];this.d[i*4+1]=c[1];this.d[i*4+2]=c[2];this.d[i*4+3]=255; } } }
  blend(x,y,c,a=255){ x=Math.round(x); y=Math.round(y); if(x<0||y<0||x>=this.w||y>=this.h) return;
    const i=(y*this.w+x)*4, al=a/255, d=this.d;
    d[i]=Math.round(c[0]*al+d[i]*(1-al)); d[i+1]=Math.round(c[1]*al+d[i+1]*(1-al)); d[i+2]=Math.round(c[2]*al+d[i+2]*(1-al)); d[i+3]=255; }
  rect(x,y,w,h,c,a=255){ for(let yy=y;yy<y+h;yy++) for(let xx=x;xx<x+w;xx++) this.blend(xx,yy,c,a); }
  line(x0,y0,x1,y1,c,th=2,a=255){ const n=Math.max(1,Math.abs(x1-x0),Math.abs(y1-y0)); for(let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n); for(let dy=0;dy<th;dy++) for(let dx=0;dx<th;dx++) this.blend(x+dx,y+dy,c,a); } }
  circle(cx,cy,r,c,a=255){ const R=Math.ceil(r); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++) if(x*x+y*y<=r*r) this.blend(cx+x,cy+y,c,a); }
  ring(cx,cy,r0,r1,c,a=255){ const R=Math.ceil(r1); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); if(d<=r1&&d>r0) this.blend(cx+x,cy+y,c,a); } }
  save(n){ const p=new PNG({width:this.w,height:this.h}); p.data=Buffer.from(this.d); fs.writeFileSync(path.join(OUT,n),PNG.sync.write(p)); return n; }
}

/* ---------- 窗型：形状 = 任务类型（4 种，48×48 = BUILDING_SIZE） ---------- */
const WS = 48;
function winMask(shape){
  const O = new Uint8Array(WS*WS), I = new Uint8Array(WS*WS);
  const set=(A,x,y,v)=>{ if(x>=0&&x<WS&&y>=0&&y<WS) A[y*WS+x]=v; };
  for(let y=0;y<WS;y++) for(let x=0;x<WS;x++){
    let o=0, i=0;
    if(shape==='dev'){ o = 1; i = (x>=3&&x<=44&&y>=3&&y<=44) ? 1 : 0; }
    else if(shape==='test'){ const d=Math.hypot(x-23.5,y-16);
      o = (y>=16 && x>=0 && x<=47) ? 1 : (y<16 && d<=24 ? 1 : 0);
      i = (y>=16 && x>=3 && x<=44 && y<=44) ? 1 : (y<16 && d<=21 ? 1 : 0); }
    else if(shape==='research'){ const d=Math.hypot(x-23.5,y-23.5); o = d<=24?1:0; i = d<=21?1:0; }
    else { const sh=Math.floor((47-y)/8); o = (x>=2+sh && x<=45+sh) ? 1 : 0; i = (y>=3&&y<=44 && x>=5+sh && x<=42+sh) ? 1 : 0; }
    set(O,x,y,o); set(I,x,y,i);
  }
  const frame=new Uint8Array(WS*WS), glass=new Uint8Array(WS*WS);
  for(let k=0;k<WS*WS;k++){ if(I[k]) glass[k]=1; else if(O[k]) frame[k]=1; }
  return { frame, glass, shape };
}
const MASK = { dev:winMask('dev'), test:winMask('test'), research:winMask('research'), design:winMask('design') };

/* 类型剪影（画在玻璃里，8~26px）：形状之外的第二重编码，色弱也能分 */
function glyph(b,x0,y0,shape,col){
  if(shape==='dev'){ for(const [dy,len] of [[13,26],[21,17],[29,22],[37,12]]){ b.rect(x0+9,y0+dy,len,3,col); } b.rect(x0+9+22,y0+37,4,3,col); }
  else if(shape==='test'){ b.line(x0+12,y0+27,x0+20,y0+35,col,3); b.line(x0+20,y0+35,x0+36,y0+17,col,3); }
  else if(shape==='research'){ b.line(x0+24,y0+12,x0+24,y0+36,col,2); b.line(x0+12,y0+24,x0+36,y0+24,col,2);
    b.circle(x0+24,y0+24,4,col); b.rect(x0+13,y0+14,3,3,col); b.rect(x0+32,y0+31,3,3,col); b.rect(x0+33,y0+13,2,2,col); }
  else { b.line(x0+10,y0+34,x0+20,y0+14,col,3); b.line(x0+20,y0+14,x0+30,y0+34,col,3); b.line(x0+30,y0+34,x0+10,y0+34,col,3);
    b.circle(x0+34,y0+17,4,col); b.rect(x0+30,y0+36,8,3,col); }
}

/* 状态 → 玻璃配色（颜色 = 状态；形状已由窗型承担） */
const STATE = {
  queued:    { glass:'glass_off', hi:'glass_off_h', frame:'frame_s', glyph:'frame',   spill:null },
  running:   { glass:'amber',     hi:'amber_h',     frame:'frame',   glyph:'ink',     spill:'amber' },
  awaiting:  { glass:'amber_s',   hi:'amber',       frame:'frame',   glyph:'ink',     spill:'amber' },
  completed: { glass:'green',     hi:'green_h',     frame:'frame',   glyph:'ink',     spill:'green' },
  failed:    { glass:'red',       hi:'red_h',       frame:'frame',   glyph:'ink',     spill:'red' },
  cancelled: { glass:'grey_s',    hi:'grey',        frame:'grey',    glyph:'grey_h',  spill:null }
};

function drawWindow(b,cx,cy,type,state){
  const m = MASK[type], st = STATE[state], x0 = Math.round(cx-24), y0 = Math.round(cy-24);
  for(let y=0;y<WS;y++) for(let x=0;x<WS;x++){ const k=y*WS+x;
    if(m.frame[k]) b.blend(x0+x,y0+y,K(st.frame));
    else if(m.glass[k]){ const lit = st.glass!=='glass_off' && st.glass!=='grey_s';
      const edge = (x<8||y<8) ? st.hi : st.glass;
      b.blend(x0+x,y0+y,K(lit?edge:st.glass)); } }
  if(m.shape==='dev'){ b.rect(x0+23,y0+3,2,42,K(st.frame)); b.rect(x0+3,y0+23,42,2,K(st.frame)); }
  glyph(b,x0,y0,type,K(st.glyph));
  /* 1px 深描边（与 LPC 角色同规格） */
  for(let y=-1;y<=WS;y++) for(let x=-1;x<=WS;x++){ const k=y*WS+x, o=(y+1)*WS+(x+1);
    if(x<0||y<0||x>=WS||y>=WS){ continue; } }
  const out=new Uint8Array(WS*WS);
  for(let y=0;y<WS;y++) for(let x=0;x<WS;x++){ if(m.frame[y*WS+x]||m.glass[y*WS+x]) continue; let near=0;
    for(let dy=-1;dy<=1&&!near;dy++) for(let dx=-1;dx<=1;dx++){ const X=x+dx,Y=y+dy; if(X>=0&&X<WS&&Y>=0&&Y<WS&&(m.frame[Y*WS+X]||m.glass[Y*WS+X])){near=1;break;} }
    if(near) out[y*WS+x]=1; }
  for(let y=0;y<WS;y++) for(let x=0;x<WS;x++) if(out[y*WS+x]) b.blend(x0+x,y0+y,K('outline'));
  return { x0, y0 };
}

/* 空窗位（该 Mission 还没派到 12 条任务）：只有墙上凹痕，无框无光 —— 与 queued 明确区分 */
function drawEmptySlot(b,cx,cy){ b.rect(Math.round(cx-20),Math.round(cy-20),40,40,K('recess')); b.rect(Math.round(cx-20),Math.round(cy-20),40,1,K('tower_s')); b.rect(Math.round(cx-20),Math.round(cy-20),1,40,K('tower_s'));
  b.rect(Math.round(cx-20),Math.round(cy+19),40,1,K('tower_h')); b.rect(Math.round(cx+19),Math.round(cy-20),1,40,K('tower_h')); }

/* ---------- 楼（= Mission）与地基平台 ---------- */
function plinth(b,px,py,pw,ph,lit){
  b.rect(px,py,pw,ph,K('plinth_b'));
  b.rect(px,py,pw,2,K('plinth_h')); b.rect(px,py,2,ph,K('plinth_h'));
  b.rect(px,py+ph-2,pw,2,K('plinth_s')); b.rect(px+pw-2,py,2,ph,K('plinth_s'));
  for(let k=0;k<60;k++){ const hx=px+4+Math.floor(hash(px+k,py,31)*(pw-10)), hy=py+4+Math.floor(hash(px,py+k,32)*(ph-10)); b.rect(hx,hy,3,1,K('plinth_s')); }
  for(let k=0;k<26;k++){ const hx=px+4+Math.floor(hash(px+k,py,33)*(pw-10)), hy=py+4+Math.floor(hash(px,py+k,34)*(ph-10)); b.rect(hx,hy,2,1,K('plinth_h')); }
  for(const [bx,by] of [[px+6,py+6],[px+pw-14,py+6],[px+6,py+ph-14],[px+pw-14,py+ph-14]]){ b.rect(bx,by,8,8,K('plinth_h')); b.rect(bx,by,8,1,K('tower_top')); b.rect(bx,by+7,8,1,K('plinth_s')); }
  if(lit){ for(let i=0;i<3;i++) b.rect(px+i*2,py+i*2,pw-i*4,ph-i*4,K('green'),Math.round(26-i*8)); }
}
function tower(b,tx,ty,tw,th,phase){
  const ds = phase==='cancelled' ? 0.45 : 0;
  const f = c => ds ? desat(c,ds) : c;
  b.rect(tx,ty,tw,th,f(K('tower_b')));
  b.rect(tx,ty,3,th,f(K('tower_h'))); b.rect(tx+tw-3,ty,3,th,f(K('tower_s')));
  b.rect(tx,ty+th-3,tw,3,f(K('tower_s')));
  for(let r=0;r<Math.floor(th/16);r++) b.rect(tx,ty+16*r+15,tw,1,f(K('tower_s')));
  for(let r=0;r<Math.floor(th/16);r++) for(let c=0;c<Math.floor(tw/24);c++) b.rect(tx+((r%2)?12:0)+24*c+23,ty+16*r,1,16,f(K('tower_s')));
  if(phase!=='cancelled'){
    b.rect(tx+16,ty-34,tw-32,34,f(K('tower_b')));
    b.rect(tx+16,ty-34,tw-32,3,f(K('tower_top'))); b.rect(tx+16,ty-34,3,34,f(K('tower_h'))); b.rect(tx+tw-19,ty-34,3,34,f(K('tower_s')));
    b.rect(tx+16,ty-3,tw-32,3,f(K('tower_s')));
    for(let i=0;i<8;i++) b.rect(tx+16+i*((tw-32)/8),ty-34,2,34,f(K('tower_s')));
  } else { b.rect(tx,ty-4,tw,4,f(K('tower_s'))); }
  return { roofY: ty-34 };
}
function beacon(b,cx,by,on){
  b.rect(cx-9,by-12,18,12,K('tower_top')); b.rect(cx-9,by-12,18,2,K('frame')); b.rect(cx-11,by-2,22,3,K('tower_s'));
  if(on){ b.rect(cx-6,by-10,12,8,K('beam')); b.ring(cx,by-6,10,16,K('beam'),60); b.ring(cx,by-6,16,26,K('beam'),30); }
  else b.rect(cx-6,by-10,12,8,K('glass_off'));
}
function beam(b,cx,by,H){ for(let y=0;y<H;y++){ const t=y/H, w=8+Math.floor(t*46), a=Math.round(46*(1-t)*0.9+6);
    b.rect(cx-w,by-y,2*w,1,K('beam'),a); } }
function scaffold(b,tx,ty,tw,th){
  for(const px of [tx-10,tx+tw+4]){ b.rect(px,ty-6,4,th+6,K('wood')); b.rect(px,ty-6,1,th+6,K('wood_h')); b.rect(px+3,ty-6,1,th+6,K('wood_s')); }
  for(let ly=ty+18; ly<ty+th; ly+=44){ b.rect(tx-10,ly,tw+24,3,K('wood')); b.rect(tx-10,ly,tw+24,1,K('wood_h')); }
  b.line(tx-8,ty+th-4,tx+tw+6,ty+40,K('wood_s'),2); b.line(tx+tw+6,ty+th-4,tx-8,ty+40,K('wood_s'),2);
}
function greyFlag(b,cx,by){ b.rect(cx-1,by-26,2,26,K('grey_h')); b.rect(cx+1,by-26,14,9,K('grey')); b.rect(cx+1,by-26,14,1,K('grey_h')); }
function smoke(b,cx,cy){ for(let p=0;p<3;p++){ const pr=(0.3+p/3)%1; b.circle(Math.round(cx-4+p*4+pr*5),Math.round(cy-24-4-pr*16),3+pr*2.5,K('smoke'),Math.round(Math.sin(Math.PI*pr)*0.34*255)); } }
function awaitFlag(b,x0,y0){ b.rect(x0+44,y0-6,2,14,K('frame')); b.rect(x0+46,y0-6,12,8,K('amber')); b.rect(x0+46,y0-6,12,2,K('amber_h')); b.rect(x0+50,y0-3,4,3,K('ink')); }
function cancelTape(b,x0,y0){ b.line(x0+4,y0+6,x0+42,y0+42,K('grey_h'),4); b.line(x0+42,y0+6,x0+4,y0+42,K('grey_h'),4); }
function spill(b,cx,by,h,col){ for(let i=0;i<h;i++){ const t=i/h, w=14+Math.floor(t*22), a=Math.round(52*(1-t)+10); b.rect(Math.round(cx-w),by+i,2*w,1,K(col),a); } }
function crack(b,x0,y0){ b.line(x0+10,y0+8,x0+22,y0+24,K('ink'),2); b.line(x0+22,y0+24,x0+16,y0+40,K('ink'),2); b.line(x0+22,y0+24,x0+36,y0+30,K('ink'),2); }

/* ---------- 角色（源帧不缩放，脚点 (32,62)；832×256 = 13×4 个 64×64 帧） ---------- */
const SRC = PNG.sync.read(fs.readFileSync(path.join(WT,'reports/weak-model/task-213-composed-walk-claude-code.png')));
function drawChar(b,fx,fy,row,col,dim){ const x0=Math.round(fx-32), y0=Math.round(fy-62);
  for(let y=0;y<64;y++){ const sy=row*64+y; for(let x=0;x<64;x++){ const sx=col*64+x; const i=(sy*SRC.width+sx)*4; const a=SRC.data[i+3]; if(!a) continue;
    let c=[SRC.data[i],SRC.data[i+1],SRC.data[i+2]]; if(dim) c=desat(c,dim); b.blend(x0+x,y0+y,c,a); } } }
function shadow(b,fx,fy){ for(let y=-3;y<=3;y++) for(let x=-12;x<=12;x++) if((x*x)/144+(y*y)/9<=1) b.blend(fx+x,fy+1+y,K('outline'),110); }
function ringSel(b,fx,fy,col){ for(let k=0;k<12;k++){ const a0=k/12*Math.PI*2, a1=a0+Math.PI*2*0.55/12*2; for(let t=0;t<1;t+=0.02){ const a=a0+(a1-a0)*t; b.blend(fx+Math.cos(a)*17,fy+Math.sin(a)*7,col,200); } } }

/* ---------- 道具（8~16px，形状承担类型信息） ---------- */
function prop(b,x,y,kind){
  if(kind==='terminal'){ b.rect(x,y,16,12,K('tower_s')); b.rect(x+1,y+1,14,8,K('glass_off')); b.rect(x+2,y+3,9,1,K('amber')); b.rect(x+2,y+5,6,1,K('amber')); b.rect(x+2,y+7,11,1,K('amber_s')); b.rect(x+3,y+12,10,2,K('tower_top')); }
  else if(kind==='checkboard'){ b.rect(x,y,14,12,K('frame')); b.rect(x+1,y+1,12,10,K('glass_off')); b.line(x+3,y+6,x+6,y+9,K('green'),2); b.line(x+6,y+9,x+11,y+3,K('green'),2); b.rect(x+6,y+12,2,5,K('wood')); }
  else if(kind==='easel'){ b.line(x+2,y+16,x+8,y,K('wood'),2); b.line(x+14,y+16,x+8,y,K('wood'),2); b.rect(x+2,y+2,13,10,K('frame')); b.rect(x+3,y+3,11,8,K('glass_off')); b.rect(x+4,y+4,4,3,K('accent')); b.rect(x+9,y+4,4,3,K('amber')); b.rect(x+4,y+8,6,2,K('unit')); }
  else if(kind==='telescope'){ b.line(x+2,y+16,x+8,y+8,K('wood'),2); b.line(x+14,y+16,x+8,y+8,K('wood'),2); b.line(x+2,y+8,x+16,y+1,K('tower_top'),4); b.line(x+2,y+8,x+16,y+1,K('frame'),2); b.circle(x+17,y+1,2,K('accent')); }
  else if(kind==='toolbox'){ b.rect(x,y+4,14,9,K('wood')); b.rect(x,y+4,14,2,K('wood_h')); b.rect(x+5,y+1,4,3,K('wood_s')); b.rect(x+6,y+8,2,2,K('frame')); }
  else if(kind==='lantern'){ b.rect(x+3,y,2,3,K('frame')); b.rect(x,y+3,8,9,K('amber')); b.rect(x+1,y+4,6,7,K('amber_h')); b.rect(x,y+12,8,2,K('tower_top')); }
  else if(kind==='crate'){ b.rect(x,y,14,12,K('wood')); b.rect(x,y,14,2,K('wood_h')); b.rect(x,y,2,12,K('wood_h')); b.rect(x+12,y,2,12,K('wood_s')); b.rect(x,y+10,14,2,K('wood_s')); b.line(x+3,y+3,x+10,y+9,K('wood_s'),1); }
  else if(kind==='bollard'){ b.rect(x+1,y,8,12,K('plinth_h')); b.rect(x+1,y,8,2,K('tower_top')); b.rect(x+1,y+11,8,1,K('plinth_s')); b.rect(x,y+12,10,2,K('outline'),120); }
}

/* ---------- 场景 ---------- */
const W=960,H=720, b=new Buf(W,H,'background');
const REG = [
  { id:'R1', px:20,  py:16,  phase:'running',   tasks:[ {c:0,r:1,type:'dev',state:'running'}, {c:1,r:1,type:'test',state:'completed'}, {c:2,r:1,type:'research',state:'queued'} ] },
  { id:'R2', px:500, py:16,  phase:'confirmed', tasks:[ {c:0,r:0,type:'design',state:'awaiting'}, {c:1,r:1,type:'dev',state:'failed'}, {c:2,r:2,type:'test',state:'running'} ] },
  { id:'R3', px:20,  py:352, phase:'done',      tasks:[ {c:0,r:1,type:'dev',state:'completed'}, {c:1,r:1,type:'test',state:'completed'}, {c:2,r:1,type:'design',state:'completed'} ] },
  { id:'R4', px:500, py:352, phase:'cancelled', tasks:[ {c:0,r:0,type:'research',state:'cancelled'}, {c:1,r:1,type:'design',state:'queued'}, {c:2,r:2,type:'research',state:'awaiting'} ] }
];
const PW=440, PH=296, COLS=4, ROWS=3, COLW=96, ROWH=80, WIN=48;
const slotXY = (R,c,r) => ({ x: R.px+28+48+c*COLW, y: R.py+PH-20-44-r*ROWH });
const TOWER = R => ({ tx:R.px+28, tw:COLS*COLW, ty:R.py+48, th:PH-20-48+0 });

/* 地面：32px 石板 + 64px 格网（沿用 GROUND_STYLE.gridLineWidth=1） */
for(let ty=0;ty<H;ty+=32) for(let tx=0;tx<W;tx+=32){
  b.rect(tx,ty,32,32,K('deck_b'));
  const v=Math.floor(hash(tx,ty,5)*4);
  if(v===0||v===2){ b.rect(tx+5,ty+7,3,1,K('deck_s')); b.blend(tx+6,ty+8,K('deck_s')); }
  if(v===1||v===2){ b.blend(tx+12,ty+18,K('deck_h')); b.rect(tx+13,ty+17,2,1,K('deck_h')); }
  if(v===3){ b.rect(tx+20,ty+5,2,1,K('deck_s')); b.blend(tx+21,ty+6,K('deck_s')); b.blend(tx+8,ty+22,K('deck_h')); }
  b.rect(tx,ty,32,1,K('deck_line')); b.rect(tx,ty,1,32,K('deck_line'));
}
for(let x=0;x<W;x+=64) b.rect(x,0,1,H,K('grid'),140);
for(let y=0;y<H;y+=64) b.rect(0,y,W,1,K('grid'),140);

/* 光柱先画（压在地与楼之下） */
const R3 = REG[2], T3 = TOWER(R3);
beam(b, T3.tx+T3.tw/2, T3.ty-34-12, 330);

for(const R of REG){
  const T = TOWER(R);
  plinth(b, R.px, R.py, PW, PH, R.phase==='done');
  const t = tower(b, T.tx, T.ty, T.tw, T.th, R.phase);
  if(R.phase==='confirmed') scaffold(b, T.tx, T.ty, T.tw, T.th);
  beacon(b, T.tx+T.tw/2, t.roofY, R.phase==='done');
  if(R.phase==='cancelled') greyFlag(b, T.tx+T.tw/2, t.roofY+4);
  for(let r=0;r<ROWS;r++) for(let c=0;c<COLS;c++){
    const task = R.tasks.find(t=>t.c===c&&t.r===r);
    const p = slotXY(R,c,r);
    if(!task){ drawEmptySlot(b,p.x,p.y); continue; }
    const w0 = drawWindow(b,p.x,p.y,task.type,task.state);
    const st = STATE[task.state];
    if(st.spill) spill(b, p.x, R.py+PH-20, 20, st.spill);
    if(task.state==='awaiting') awaitFlag(b,w0.x0,w0.y0);
    if(task.state==='cancelled') cancelTape(b,w0.x0,w0.y0);
    if(task.state==='failed'){ crack(b,w0.x0,w0.y0); smoke(b,p.x,p.y); }
  }
}

/* 角色与道具（角色明度最高：暖橙 + 深描边 + 脚下影） */
const CH = [
  { fx:112, fy:300, row:1, col:1, prop:'terminal',   propX:132, propY:286, sel:true },
  { fx:208, fy:300, row:0, col:0, prop:'checkboard', propX:228, propY:284, sel:false },
  { fx:606, fy:300, row:1, col:3, prop:'easel',      propX:628, propY:282, sel:false },
  { fx:704, fy:300, row:0, col:2, prop:'toolbox',    propX:724, propY:286, sel:false, dim:0.5 },
  { fx:150, fy:636, row:2, col:0, prop:'lantern',    propX:172, propY:622, sel:true },
  { fx:640, fy:636, row:0, col:0, prop:'telescope',  propX:662, propY:620, sel:false, dim:0.25 }
];
for(const c of CH){ shadow(b,c.fx,c.fy); if(c.sel) ringSel(b,c.fx,c.fy,K('unit')); prop(b,c.propX,c.propY,c.prop); drawChar(b,c.fx,c.fy,c.row,c.col,c.dim); }
/* 纯装饰（上限 6 件）：系缆桩 */
for(const [x,y] of [[36,300],[444,300],[516,636],[924,636]]) prop(b,x,y,'bollard');

/* 图例条：6 态色块 + 4 窗型（无文字，靠形状/颜色自解释） */
b.rect(0,664,W,56,K('background')); b.rect(0,664,W,2,K('grid'));
['queued','running','awaiting','completed','failed','cancelled'].forEach((s,i)=>{
  const x=24+i*74, st=STATE[s];
  b.rect(x,676,44,32,K('outline')); b.rect(x+2,678,40,28,K(st.glass)); b.rect(x+2,678,40,6,K(st.hi)); b.rect(x+2,698,40,8,K(st.frame));
});
['dev','test','research','design'].forEach((t,i)=>{ drawWindow(b, 520+i*110, 692, t, 'running'); });
drawEmptySlot(b, 960-24, 692);

/* 边缘渐晕（沿用 GROUND_STYLE.vignetteAlpha=0.55 的量级） */
for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const d=Math.min(x,W-1-x,y,H-1-y); if(d<70){ const a=Math.round((1-d/70)*0.55*255); b.blend(x,y,[0,0,0],a); } }

console.log('wrote', b.save('mock-panorama.png'));
