#!/usr/bin/env node
/* 02-aigc-first · mock-panorama.cjs
   按「夜班工坊城」概念程序化渲染一张 960×720 全景 mock（与现有战场同比例）。
   4 个区域（街区）× 3 栋楼 = 12 栋，覆盖六态与四种任务类型，6 个 LPC 角色。
   角色帧从 reports/weak-model/task-213-composed-walk-claude-code.png 抠（64×64 帧，4 行 9 帧）。 */
const fs = require('fs'), path = require('path');
const WT = "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree";
const { PNG } = require(WT + '/node_modules/pngjs');
const OUT = path.join(WT, 'reports/design/task-214/concepts/02-aigc-first');
fs.mkdirSync(OUT, { recursive: true });

const W = 960, H = 720, ZOOM = 0.7;
const VW = Math.round(W / ZOOM), VH = Math.round(H / ZOOM);   // 世界窗口 1371×1029

/* ---------- §3 色板 ---------- */
const C = {
  bg:'#0d1126', grid:'#1a2140', unit:'#4fc3f7', progress:'#f0a020', success:'#2ecc71', danger:'#ff5470', accent:'#8a6bff',
  outline:'#0b0f1e',
  'wild-s':'#0f1428','wild-b':'#141a30','wild-h':'#1b2340',
  'pave-s':'#1a2038','pave-b':'#222a48','pave-h':'#2c3658',
  'wood-s':'#3a2a25','wood-b':'#5a4034','wood-h':'#7d5c48',
  'stone-s':'#2f394d','stone-b':'#46536b','stone-h':'#63718a',
  'iron-s':'#2b3344','iron-b':'#4a556b','iron-h':'#7a879e',
  'fire-s':'#8a3d1a','fire-b':'#d9652a','fire-h':'#ffb46b',
  'glass-s':'#1c3b4a','glass-b':'#2a5a6c','glass-h':'#5aa0b4',
  'brass-s':'#5a4424','brass-b':'#8f6f3a','brass-h':'#c79b55',
  'timber-s':'#4a3a2a','timber-b':'#7a6248','timber-h':'#b89a72',
  'lamp-s':'#a86a2a','lamp-b':'#f0a020','lamp-h':'#ffe2a0',
  'seal':'#94a3b8', 'smoke':'#6b7488', 'float':'#e8f1ff'
};
const hex = h => [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const K = n => hex(C[n]);
const hash = (x,y,s=0) => { let n = Math.imul(x|0,374761393) ^ Math.imul(y|0,668265263) ^ Math.imul(s|0,2246822519); n = Math.imul(n^(n>>>13),1274126177); return ((n^(n>>>16))>>>0)/4294967296; };

/* ---------- 画布（世界坐标绘制，最后按 ZOOM 最近邻缩放） ---------- */
class Buf {
  constructor(w,h,fill){ this.w=w; this.h=h; this.d=new Uint8Array(w*h*4);
    const c=hex(C[fill]||fill); for(let i=0;i<w*h;i++){ this.d[i*4]=c[0]; this.d[i*4+1]=c[1]; this.d[i*4+2]=c[2]; this.d[i*4+3]=255; } }
  px(x,y,c,a=255){ x=Math.round(x); y=Math.round(y); if(x<0||y<0||x>=this.w||y>=this.h) return;
    const i=(y*this.w+x)*4, al=a/255, d=this.d;
    d[i]=Math.round(c[0]*al+d[i]*(1-al)); d[i+1]=Math.round(c[1]*al+d[i+1]*(1-al)); d[i+2]=Math.round(c[2]*al+d[i+2]*(1-al)); d[i+3]=255; }
  rect(x,y,w,h,c,a=255){ for(let yy=Math.round(y);yy<Math.round(y+h);yy++) for(let xx=Math.round(x);xx<Math.round(x+w);xx++) this.px(xx,yy,c,a); }
  frame(x,y,w,h,c,th=1,a=255){ this.rect(x,y,w,th,c,a); this.rect(x,y+h-th,w,th,c,a); this.rect(x,y,th,h,c,a); this.rect(x+w-th,y,th,h,c,a); }
  line(x0,y0,x1,y1,c,th=1,a=255){ const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0))||1; for(let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n); for(let dy=0;dy<th;dy++) for(let dx=0;dx<th;dx++) this.px(x+dx,y+dy,c,a); } }
  disc(cx,cy,r,c,a=255){ const R=Math.ceil(r); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++) if(x*x+y*y<=r*r) this.px(cx+x,cy+y,c,a); }
  ring(cx,cy,r0,r1,c,a=255){ const R=Math.ceil(r1); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); if(d<=r1&&d>r0) this.px(cx+x,cy+y,c,a); } }
  ellipse(cx,cy,rx,ry,c,a=255){ for(let y=-Math.ceil(ry);y<=Math.ceil(ry);y++) for(let x=-Math.ceil(rx);x<=Math.ceil(rx);x++) if((x*x)/(rx*rx)+(y*y)/(ry*ry)<=1) this.px(cx+x,cy+y,c,a); }
  save(name){ const p=new PNG({width:this.w,height:this.h}); p.data=Buffer.from(this.d); fs.writeFileSync(path.join(OUT,name),PNG.sync.write(p)); return name; }
}
function scale(src,z){ const w=Math.round(src.w*z), h=Math.round(src.h*z), o=new Buf(w,h,'bg');
  for(let y=0;y<h;y++){ const sy=Math.min(src.h-1,Math.floor(y/z)); for(let x=0;x<w;x++){ const sx=Math.min(src.w-1,Math.floor(x/z)); const i=(sy*src.w+sx)*4, j=(y*w+x)*4; o.d[j]=src.d[i];o.d[j+1]=src.d[i+1];o.d[j+2]=src.d[i+2];o.d[j+3]=255; } }
  return o; }

/* ---------- 16×16 徽章 / 招牌（1px 深描边） ---------- */
function mkMask(){ return new Uint8Array(256); }
function mRect(m,x,y,w,h,v=1){ for(let j=y;j<y+h;j++) for(let i=x;i<x+w;i++) if(i>=0&&i<16&&j>=0&&j<16) m[j*16+i]=v; }
function mLine(m,x0,y0,x1,y1,th,v=1){ const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0))||1; for(let i=0;i<=n;i++){ mRect(m,Math.round(x0+(x1-x0)*i/n),Math.round(y0+(y1-y0)*i/n),th,th,v); } }
function mRing(m,cx,cy,r,th,v=1){ const R=Math.ceil(r+th); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); const px=Math.round(cx+x), py=Math.round(cy+y); if(px>=0&&px<16&&py>=0&&py<16&&d<=r&&d>=r-th) m[py*16+px]=v; } }
function drawMask(b,ox,oy,m,c,outline){ for(let j=0;j<16;j++) for(let i=0;i<16;i++) if(m[j*16+i]){
    const edge = (i===0||j===0||i===15||j===15) || !m[(j-1)*16+i] || !m[(j+1)*16+i] || !m[j*16+i-1] || !m[j*16+i+1];
    b.px(ox+i,oy+j, edge?outline:c); } }
const BADGE = {};
(function(){
  let m=mkMask(); mRect(m,2,2,12,12,1); mRect(m,4,4,8,8,0); BADGE.queued={m,color:'seal'};
  m=mkMask(); mLine(m,3,12,7,4,2,1); mLine(m,7,4,11,4,2,1); mLine(m,11,4,9,8,2,1); BADGE.running={m,color:'progress'};
  m=mkMask(); mRing(m,7.5,7.5,6,2,1); mLine(m,7,5,7,9,2,1); mRect(m,7,11,2,2,1); BADGE.awaiting={m,color:'progress'};
  m=mkMask(); mLine(m,3,8,6,11,2,1); mLine(m,6,11,12,4,2,1); BADGE.completed={m,color:'success'};
  m=mkMask(); mLine(m,3,3,12,12,2,1); mLine(m,12,3,3,12,2,1); BADGE.failed={m,color:'danger'};
  m=mkMask(); mRing(m,7.5,7.5,6,2,1); mLine(m,11,3,4,12,2,1); BADGE.cancelled={m,color:'seal'};
  BADGE.awaiting_approval = BADGE.awaiting;
})();
/* 四种类型招牌（形状识别，不用色相） */
const SIGN = {};
(function(){
  let m=mkMask(); mRect(m,2,7,12,3,1); mRect(m,4,10,8,2,1); mRect(m,6,12,4,1,1); mRect(m,5,4,6,3,1); SIGN.dev={m,color:'iron-h'};
  m=mkMask(); mRing(m,6.5,6.5,4.5,2,1); mLine(m,10,10,13,13,2,1); SIGN.test={m,color:'glass-h'};
  m=mkMask(); mRing(m,7.5,7.5,6,1.5,1); mRect(m,7,2,2,12,1); mRect(m,2,7,12,2,1); mRing(m,7.5,7.5,2.5,1.5,1); SIGN.research={m,color:'brass-h'};
  m=mkMask(); mRect(m,2,3,12,10,1); mRect(m,3,4,10,8,0); mLine(m,4,9,7,5,1,1); mLine(m,7,5,11,5,1,1); mRect(m,9,9,3,2,1); SIGN.design={m,color:'timber-h'};
})();

/* ---------- 建筑绘制（占地 48×48，中心 cx,cy；frame 64×80） ---------- */
const TYPES = {
  dev:      { wall:['iron-s','iron-b','iron-h'],   roof:['stone-s','stone-b','stone-h'], light:'fire-b' },
  test:     { wall:['stone-s','stone-b','stone-h'], roof:['glass-s','glass-b','glass-h'], light:'glass-h' },
  research: { wall:['stone-s','stone-b','stone-h'], roof:['glass-s','glass-b','glass-h'], light:'brass-h' },
  design:   { wall:['timber-s','timber-b','timber-h'], roof:['wood-s','wood-b','wood-h'], light:'lamp-b' }
};
function footprint(b,cx,cy,state){
  // 占地投影 + 地基
  b.rect(cx-24,cy-24,48,48,K('outline'));
  if(state==='foundation'){ b.rect(cx-23,cy-23,46,46,K('wild-b')); b.frame(cx-23,cy-23,46,46,K('seal'),1,150);
    [[-21,-21],[19,-21],[-21,19],[19,19]].forEach(([dx,dy])=>{ b.rect(cx+dx,cy+dy,3,3,K('wood-b')); });
  } else { b.rect(cx-23,cy-23,46,46,K('pave-b')); b.frame(cx-23,cy-23,46,46,K('stone-s'),1); }
}
function scaffold(b,cx,cy,h,lean){
  const x0=cx-22, x1=cx+20, top=cy-24-h, bot=cy-22;
  const sx = lean? 3:0;
  [[x0,0],[x1,sx]].forEach(([x,o])=>{ b.rect(x+o,top,2,bot-top,K('wood-b')); });
  for(let y=bot-6;y>top;y-=10) b.rect(x0,y,42,1,K('wood-h'));
  b.line(x0,bot,x0+sx,top,K('wood-h'),1,140);
  b.line(x1,bot,x1+sx,top,K('wood-h'),1,140);
}
function crane(b,cx,cy,swing,lit){
  const bx=cx+16, by=cy-22;
  b.rect(bx,by-46,2,46,K('wood-b'));
  b.rect(bx-4,by-48,12,2,K('wood-h'));
  const ex=bx+ (swing>0?10:2), ey=by-48;
  b.line(bx+2,by-48,ex,ey+6,K('wood-h'),1);
  b.rect(ex-1,ey+6,1,10,K('seal'));
  b.rect(ex-3,ey+16,6,4,K('progress'));
  if(lit){ b.disc(bx+1,by-50,4,K('lamp-b'),90); b.disc(bx+1,by-50,2,K('lamp-h')); }
}
function body(b,cx,cy,type,done){
  const T=TYPES[type];
  if(type==='dev'){
    b.rect(cx-22,cy-40,44,40,K('outline')); b.rect(cx-21,cy-39,42,38,K(T.wall[1]));
    b.rect(cx-21,cy-39,42,3,K(T.wall[2])); b.rect(cx-21,cy-6,42,5,K(T.wall[0]));
    b.rect(cx-24,cy-46,48,7,K('outline')); b.rect(cx-23,cy-45,46,5,K(T.roof[1])); b.rect(cx-23,cy-45,46,2,K(T.roof[2]));
    b.rect(cx+8,cy-70,12,26,K('outline')); b.rect(cx+9,cy-69,10,24,K('stone-b')); b.rect(cx+9,cy-69,10,3,K('stone-h')); b.rect(cx+8,cy-72,12,3,K('outline'));
    b.rect(cx-14,cy-22,14,14,K('outline')); b.rect(cx-13,cy-21,12,12, done?K('fire-b'):K('fire-s'));
    if(done){ b.rect(cx-11,cy-19,8,8,K('fire-h')); b.disc(cx+13,cy-78,5,K('smoke'),110); b.disc(cx+17,cy-84,4,K('smoke'),80); }
  } else if(type==='test'){
    b.rect(cx-13,cy-64,26,64,K('outline')); b.rect(cx-12,cy-63,24,62,K(T.wall[1]));
    b.rect(cx-12,cy-63,3,62,K(T.wall[2])); b.rect(cx+9,cy-63,3,62,K(T.wall[0]));
    b.rect(cx-16,cy-70,32,7,K('outline')); b.rect(cx-15,cy-69,30,5,K(T.roof[1]));
    if(done){ b.rect(cx-6,cy-78,12,9,K('outline')); b.rect(cx-5,cy-77,10,7,K('glass-h'));
      b.line(cx-5,cy-74,cx-30,cy-58,K('glass-h'),3,70); b.line(cx-5,cy-72,cx-30,cy-50,K('glass-h'),2,40); }
    else { b.rect(cx-6,cy-76,12,6,K('stone-s')); }
    [[-6,-52],[-6,-36],[2,-52],[2,-36]].forEach(([dx,dy])=>b.rect(cx+dx,cy+dy,5,7, done?K('glass-h'):K('outline')));
  } else if(type==='research'){
    b.rect(cx-20,cy-36,40,36,K('outline')); b.rect(cx-19,cy-35,38,34,K(T.wall[1]));
    b.rect(cx-19,cy-35,38,3,K(T.wall[2])); b.rect(cx-19,cy-6,38,5,K(T.wall[0]));
    b.ellipse(cx,cy-36,21,18,K('outline')); b.ellipse(cx,cy-36,19,16,K(T.roof[1]));
    b.ellipse(cx-4,cy-40,9,6,K(T.roof[2]),160);
    if(done){ b.rect(cx-2,cy-54,5,20,K('outline')); b.line(cx+1,cy-52,cx-22,cy-70,K('brass-h'),3);
      b.disc(cx-24,cy-72,3,K('brass-h')); b.px(cx+14,cy-58,K('lamp-h')); b.px(cx+18,cy-64,K('lamp-h')); }
    else { for(let a=-60;a<=60;a+=20) b.line(cx,cy-36,cx+Math.sin(a*Math.PI/180)*19,cy-36-Math.cos(a*Math.PI/180)*16,K('brass-b'),1,170); }
    b.rect(cx-6,cy-24,12,12,K('outline')); b.rect(cx-5,cy-23,10,10, done?K('lamp-b'):K('brass-s'));
  } else {
    b.rect(cx-22,cy-34,44,34,K('outline')); b.rect(cx-21,cy-33,42,32,K(T.wall[1]));
    b.rect(cx-21,cy-33,42,3,K(T.wall[2])); b.rect(cx-21,cy-6,42,5,K(T.wall[0]));
    b.line(cx-24,cy-34,cx+24,cy-52,K('outline'),6); b.line(cx-24,cy-36,cx+24,cy-54,K(T.roof[1]),5); b.line(cx-22,cy-38,cx+22,cy-54,K(T.roof[2]),1,150);
    b.rect(cx-20,cy-48,12,10,K('outline')); b.rect(cx-19,cy-47,10,8, done?K('unit'):K('glass-s'));
    if(done){ b.rect(cx+2,cy-24,8,8,K('lamp-b')); b.rect(cx+12,cy-24,8,8,K('lamp-b')); b.rect(cx-12,cy-22,8,10,K('lamp-b')); }
    else { b.rect(cx+2,cy-24,8,8,K('outline')); b.rect(cx+12,cy-24,8,8,K('outline')); b.rect(cx-12,cy-22,8,10,K('outline')); }
  }
}
function building(b,cx,cy,type,status){
  const done = status==='completed';
  const cons = status==='running' || status==='awaiting_approval';
  footprint(b,cx,cy, cons||done?'solid':'foundation');
  if(done){
    b.ellipse(cx,cy-10,34,26,K('lamp-b'),26);
    body(b,cx,cy,type,true);
  } else if(cons){
    body(b,cx,cy,type,false);
    scaffold(b,cx,cy,40,false);
    if(status==='running'){ crane(b,cx,cy,1,true);
      b.disc(cx-14,cy-16,3,K('fire-h'),200); b.px(cx-9,cy-24,K('fire-h')); b.px(cx-17,cy-27,K('fire-b'));
    } else {
      crane(b,cx,cy,0,false);
      b.disc(cx,cy-74,5,K('lamp-b'),110); b.disc(cx,cy-74,2,K('lamp-h'));
      b.rect(cx-26,cy-30,8,10,K('outline')); b.rect(cx-25,cy-29,6,8,K('progress')); b.rect(cx-23,cy-27,2,4,K('outline')); b.rect(cx-23,cy-23,2,1,K('outline'));
    }
  } else if(status==='failed'){
    scaffold(b,cx,cy,30,true);
    b.rect(cx-16,cy-20,20,12,K('stone-s')); b.rect(cx-12,cy-16,10,6,K('stone-b'));
    b.disc(cx-6,cy-12,3,K('danger'),210); b.px(cx-2,cy-15,K('danger')); b.px(cx-10,cy-9,K('fire-b'));
    b.disc(cx+4,cy-34,6,K('smoke'),120); b.disc(cx+9,cy-44,5,K('smoke'),90); b.disc(cx+13,cy-54,4,K('smoke'),60);
  } else if(status==='cancelled'){
    b.line(cx-22,cy-22,cx+21,cy+21,K('seal'),3,170); b.line(cx+21,cy-22,cx-22,cy+21,K('seal'),3,170);
  } else { // queued
    b.rect(cx-3,cy-3,6,6,K('outline')); b.rect(cx-2,cy-2,4,4,K('stone-b'));
    b.disc(cx,cy-1,3,K('lamp-s'),120);
  }
  // 招牌（类型识别）+ 状态徽章
  if(status!=='queued' && status!=='cancelled'){ const s=SIGN[type]; drawMask(b,cx-8,cy+6,s.m,K(s.color),K('outline')); }
  const bd=BADGE[status]; drawMask(b,cx+14,cy-52,bd.m,K(bd.color),K('outline'));
  // 围挡牌（分支名）
  b.rect(cx-24,cy+22,20,6,K('outline')); b.rect(cx-23,cy+23,18,4,K('wood-b')); b.rect(cx-21,cy+24,10,2,K('timber-h'));
}

/* ---------- 角色（从 LPC 表抠帧） ---------- */
const SPR = PNG.sync.read(fs.readFileSync(path.join(WT,'reports/weak-model/task-213-composed-walk-claude-code.png')));
function cutFrame(col,row){ const f=new Uint8Array(64*64*4); const ox=col*64, oy=row*64;
  for(let y=0;y<64;y++) for(let x=0;x<64;x++){ const i=((oy+y)*SPR.width+(ox+x))*4, j=(y*64+x)*4;
    f[j]=SPR.data[i]; f[j+1]=SPR.data[i+1]; f[j+2]=SPR.data[i+2]; f[j+3]=SPR.data[i+3]; }
  // 若无 alpha，则从边框洪泛填充近白背景
  let hasAlpha=false; for(let i=3;i<f.length;i+=4) if(f[i]<250){ hasAlpha=true; break; }
  if(!hasAlpha){ const seen=new Uint8Array(64*64), st=[];
    for(let x=0;x<64;x++){ st.push([x,0],[x,63]); } for(let y=0;y<64;y++){ st.push([0,y],[63,y]); }
    while(st.length){ const [x,y]=st.pop(); if(x<0||y<0||x>63||y>63) continue; const k=y*64+x; if(seen[k]) continue;
      const r=f[k*4], g=f[k*4+1], bl=f[k*4+2]; if(r>238&&g>238&&bl>238){ seen[k]=1; f[k*4+3]=0; st.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]); } } }
  return f; }
const FR = { down:cutFrame(0,2), down2:cutFrame(2,2), left:cutFrame(0,1), right:cutFrame(0,3), up:cutFrame(0,0) };
function drawChar(b,frame,cx,cy){
  b.ellipse(cx,cy+2,13,5,K('outline'),120);
  for(let y=0;y<64;y++) for(let x=0;x<64;x++){ const i=(y*64+x)*4; if(frame[i+3]<128) continue;
    b.px(cx-32+x, cy-56+y, [frame[i],frame[i+1],frame[i+2]]); }
}

/* ---------- 场景 ---------- */
const world = new Buf(VW, VH, 'bg');
// 地面：野地 + 稀疏杂草/裂纹
for(let y=0;y<VH;y++) for(let x=0;x<VW;x++){ const h=hash(x>>1,y>>1,1); world.px(x,y, h>0.93?K('wild-h'):(h<0.06?K('wild-s'):K('wild-b'))); }
for(let i=0;i<26;i++){ const x=Math.floor(hash(i,7,2)*VW), y=Math.floor(hash(i,9,2)*VH); world.line(x,y,x+6+Math.floor(hash(i,3,2)*8),y+2,K('wild-s'),1,200); }
// 格网（GROUND_GRID_STEP 64）
for(let x=0;x<VW;x+=64) world.rect(x,0,1,VH,K('grid'),140);
for(let y=0;y<VH;y+=64) world.rect(0,y,VW,1,K('grid'),140);

const CW = 457, CH = 480, PAD = 24, OX = Math.round((VW - CW*2)/2), OY = Math.round((VH - CH*2)/2);
const regions = [
  { name:'登录重构', phase:'running', lit:false, flags:2, items:[['dev','running'],['test','running'],['dev','completed']] },
  { name:'支付网关', phase:'pending', lit:false, flags:3, items:[['test','awaiting_approval'],['dev','failed'],['design','running']] },
  { name:'数据调研', phase:'done',    lit:true,  flags:1, items:[['research','completed'],['research','completed'],['design','completed']] },
  { name:'未归属任务', phase:'free',  lit:false, flags:0, items:[['design','queued'],['dev','cancelled'],['test','failed']] }
];
const R = [];
regions.forEach((rg,i)=>{
  const col=i%2, row=Math.floor(i/2);
  const x0=OX+col*CW+PAD, y0=OY+row*CH+PAD, w=CW-PAD*2, h=CH-PAD*2;
  // 铺装
  for(let y=y0;y<y0+h;y++) for(let x=x0;x<x0+w;x++){ const h2=hash(x>>2,y>>2,5); world.px(x,y, h2>0.9?K('pave-h'):(h2<0.1?K('pave-s'):K('pave-b'))); }
  if(rg.lit){ world.rect(x0,y0,w,h,K('accent'),30); world.frame(x0,y0,w,h,K('accent'),2,120); }
  // 围栏
  for(let x=x0;x<x0+w;x+=16){ world.rect(x,y0,2,10,K('wood-b')); world.rect(x+2,y0+3,12,2,K('wood-h')); world.rect(x,y0+h-10,2,10,K('wood-b')); world.rect(x+2,y0+h-7,12,2,K('wood-h')); }
  for(let y=y0;y<y0+h;y+=16){ world.rect(x0,y,10,2,K('wood-b')); world.rect(x0+3,y+2,2,12,K('wood-h')); world.rect(x0+w-10,y,10,2,K('wood-b')); world.rect(x0+w-7,y+2,2,12,K('wood-h')); }
  // 街口旗（优先级计数）
  for(let f=0;f<rg.flags;f++){ const fx=x0+18+f*12, fy=y0+8; world.rect(fx,fy,2,26,K('wood-h')); world.rect(fx+2,fy,9,6,K(f===0?'danger':'accent')); }
  // 路灯（街角，上限 4）
  [[x0+8,y0+h-30],[x0+w-14,y0+h-30],[x0+w-14,y0+20]].forEach(([lx,ly])=>{ world.rect(lx,ly,2,20,K('iron-b')); world.rect(lx-2,ly-4,6,5,K('lamp-b')); world.disc(lx+1,ly-1,10,K('lamp-b'),34); });
  // 木箱 / 桶（纯装饰，每街 ≤3）
  [[x0+w-40,y0+h-46],[x0+w-58,y0+h-42]].forEach(([bx,by],k)=>{ world.rect(bx,by,12,12,K('outline')); world.rect(bx+1,by+1,10,10,K('wood-b')); world.rect(bx+1,by+1,10,2,K('wood-h')); if(k) world.rect(bx+4,by+4,4,4,K('wood-s')); });
  R.push({rg,x0,y0,w,h});
});
// 光缆（依赖 / 聚合）：区域 0 → 区域 1（依赖），区域 2 → 区域 0（聚合）
function cable(a,b2,color,broken){ const A=R[a], B=R[b2];
  const ax=A.x0+A.w, ay=A.y0+A.h/2, bx=B.x0+B.w/2, by=B.y0+B.h;
  world.line(ax,ay,bx,ay,color,2,broken?200:150); world.line(bx,ay,bx,by,color,2,broken?200:150);
  if(!broken) for(let i=0;i<6;i++){ const t=(i/6); world.disc(ax+(bx-ax)*t,ay,2,K('float'),200); } }
cable(0,1,'accent',false); cable(2,0,'accent',false);

// 楼 + 角色
const chars = [];
R.forEach((r,ri)=>{
  r.rg.items.forEach(([type,status],bi)=>{
    const cx = r.x0 + 70 + bi*130, cy = r.y0 + 150 + (bi%2)*150;
    building(world,cx,cy,type,status);
    if(ri<3 || bi===0) chars.push({ cx: cx+ (bi%2? -40:40), cy: cy+34, f: bi===1?'left':(bi===2?'right':'down') });
  });
});
chars.slice(0,6).forEach((c,i)=>drawChar(world, FR[c.f], c.cx, c.cy));
// 角色头顶进度环（busy）
chars.slice(0,6).forEach((c,i)=>{ if(i%2===0){ world.ring(c.cx,c.cy-62,8,11,K('progress'),230); } });

// 薄雾带（纯装饰，1 层）
for(let y=0;y<70;y++) for(let x=0;x<VW;x++){ const a=Math.round(46*(1-y/70)); world.px(x,y,K('float'),a); }
for(let y=VH-70;y<VH;y++) for(let x=0;x<VW;x++){ const a=Math.round(46*((y-(VH-70))/70)); world.px(x,y,K('float'),a); }
// 渐晕（VIGNETTE_DEPTH 180 → 按窗口缩放）
for(let y=0;y<VH;y++) for(let x=0;x<VW;x++){ const d=Math.min(x,y,VW-1-x,VH-1-y); if(d<126){ const a=Math.round(150*(1-d/126)); world.px(x,y,K('outline'),a); } }
// 区域名浮字（用最简 5×7 点阵，避免字体依赖）
const FONT = { '登':'111101111101111','录':'111101101101111','重':'111111111111111','构':'101111101111101','支':'111001111001111','付':'111011111010111','网':'101111111111101','关':'111101101101111','数':'111101111101111','据':'101111101111101','研':'111101111101111','调':'111101111101111','未':'111111010111111','归':'111101111101111','属':'111101111101111','任':'111101101101111','务':'111101111101111' };
function glyph(ch){ const s=FONT[ch]; if(!s) return null; const m=[]; for(let i=0;i<15;i++) m.push(s[i]==='1'); return m; }
function text(b,str,x,y,c){ let ox=x; for(const ch of str){ const g=glyph(ch); if(g){ for(let j=0;j<5;j++) for(let i=0;i<3;i++) if(g[j*3+i]) b.rect(ox+i*3,y+j*3,3,3,c); } ox+=14; } }
R.forEach(r=>{ const label=r.rg.name; text(world,label,r.x0+60,r.y0+16,K('float')); });

const out = scale(world, ZOOM);
out.save('mock-panorama.png');
console.log('wrote mock-panorama.png', out.w+'x'+out.h, 'world window', VW+'x'+VH, 'zoom', ZOOM);
