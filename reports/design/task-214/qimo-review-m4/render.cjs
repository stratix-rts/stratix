#!/usr/bin/env node
/* qimo-review-m4 · 按 qimo-environment.md §4/§5/§6 的数值渲染像素（评审用，worktree 内随图入库） */
const fs = require('fs'), path = require('path');
const WT = "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree";
const { PNG } = require(WT + '/node_modules/pngjs');
const OUT = path.join(WT, 'reports/design/task-214/qimo-review-m4');
fs.mkdirSync(OUT, { recursive: true });

const C = {
  background:'#0d1126', grid:'#1a2140', unit:'#4fc3f7', progress:'#f0a020', success:'#2ecc71', danger:'#ff5470', accent:'#8a6bff',
  'env-heath':'#1a2140','env-heath-hollow':'#151b36','env-heath-tuft':'#232b4d','env-night-600':'#202747','env-earth-pad':'#161a30',
  'env-paved':'#272f52','env-paved-dark':'#1c2240','env-paved-light':'#36406c','env-night-700':'#181d36','env-night-500':'#2b3359',
  'env-night-400':'#3e4872','env-wood-dark':'#2a2433','env-wood':'#3b3346','env-wood-light':'#50465c','env-stone-dark':'#1c2240',
  'env-stone-light':'#36406c','env-roof':'#2a345c','env-roof-light':'#3a4676','env-roof-high':'#3c4773','env-ink':'#070912',
  'neutral-200':'#94a3b8','neutral-100':'#c9d1e2'
};
const hex = h => [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const K = n => hex(C[n]);
const M = {};
const lum = c => { const f = v => { v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
const cr = (a,b) => { const l1=lum(a), l2=lum(b); return +((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05)).toFixed(2); };
const hsl = c => { const r=c[0]/255,g=c[1]/255,b=c[2]/255, mx=Math.max(r,g,b), mn=Math.min(r,g,b), l=(mx+mn)/2; const s = mx===mn?0:(mx-mn)/(1-Math.abs(2*l-1)); return { s:+(s*100).toFixed(1), l:+(l*100).toFixed(1) }; };
const gray = c => { const y = Math.round(0.2126*c[0]+0.7152*c[1]+0.0722*c[2]); return [y,y,y]; };
const deutan = c => { const f=v=>{v/=255;return v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4);}, g=v=>{v=v<=0.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-0.055;return Math.round(Math.max(0,Math.min(1,v))*255);};
  const r=f(c[0]), gg=f(c[1]), b=f(c[2]);
  return [g(0.625*r+0.375*gg), g(0.70*r+0.30*gg), g(0.30*gg+0.70*b)]; };
const hash = (x,y,s=0) => { let n = Math.imul(x|0,374761393) ^ Math.imul(y|0,668265263) ^ Math.imul(s|0,2246822519); n = Math.imul(n^(n>>>13),1274126177); return ((n^(n>>>16))>>>0)/4294967296; };

class Buf {
  constructor(w,h,fill){ this.w=w; this.h=h; this.d=new Uint8Array(w*h*4);
    if(fill){ const c=hex(C[fill]||fill); for(let i=0;i<w*h;i++){ this.d[i*4]=c[0]; this.d[i*4+1]=c[1]; this.d[i*4+2]=c[2]; this.d[i*4+3]=255; } } }
  blend(x,y,c,a=255){ x=Math.round(x); y=Math.round(y); if(x<0||y<0||x>=this.w||y>=this.h) return;
    const i=(y*this.w+x)*4, al=a/255, d=this.d;
    d[i]=Math.round(c[0]*al+d[i]*(1-al)); d[i+1]=Math.round(c[1]*al+d[i+1]*(1-al)); d[i+2]=Math.round(c[2]*al+d[i+2]*(1-al)); d[i+3]=255; }
  rect(x,y,w,h,c,a=255){ for(let yy=y;yy<y+h;yy++) for(let xx=x;xx<x+w;xx++) this.blend(xx,yy,c,a); }
  line(x0,y0,x1,y1,c,th=2,a=255){ const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0)); for(let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n); for(let dy=0;dy<th;dy++) for(let dx=0;dx<th;dx++) this.blend(x+dx,y+dy,c,a); } }
  circle(cx,cy,r,c,a=255){ const R=Math.ceil(r); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++) if(x*x+y*y<=r*r) this.blend(cx+x,cy+y,c,a); }
  save(n){ const p=new PNG({width:this.w,height:this.h}); p.data=Buffer.from(this.d); fs.writeFileSync(path.join(OUT,n),PNG.sync.write(p)); return n; }
}
function scale(src,z){ const w=Math.round(src.w*z), h=Math.round(src.h*z), o=new Buf(w,h);
  for(let y=0;y<h;y++){ const sy=Math.min(src.h-1,Math.floor(y/z)); for(let x=0;x<w;x++){ const sx=Math.min(src.w-1,Math.floor(x/z)); const i=(sy*src.w+sx)*4, j=(y*w+x)*4; o.d[j]=src.d[i];o.d[j+1]=src.d[i+1];o.d[j+2]=src.d[i+2];o.d[j+3]=255; } }
  return o; }
function tint(src,fn){ const o=new Buf(src.w,src.h); for(let i=0;i<src.w*src.h;i++){ const c=fn([src.d[i*4],src.d[i*4+1],src.d[i*4+2]]); o.d[i*4]=c[0];o.d[i*4+1]=c[1];o.d[i*4+2]=c[2];o.d[i*4+3]=255; } return o; }

/* ---------- §5.3 矩形表（相对 48×48 格中心锚点） ---------- */
const PAD=[[-24,-24,48,48,'env-earth-pad'],[-24,-24,48,2,'env-night-500'],[-24,-22,2,46,'env-night-500'],[22,-22,2,46,'env-ink'],[-24,22,48,2,'env-ink']];
const QUEUED=[[-20,2,40,10,'env-night-700'],[-20,2,40,2,'env-night-500'],[-20,-8,4,10,'env-wood'],[16,-8,4,10,'env-wood'],[-20,-8,1,10,'env-wood-light'],[16,-8,1,10,'env-wood-light'],[-16,-4,32,1,'env-wood-dark'],[-20,6,4,10,'env-wood'],[16,6,4,10,'env-wood'],[-20,6,1,10,'env-wood-light'],[16,6,1,10,'env-wood-light']];
const RUNNING=[[-20,0,40,12,'env-stone-dark'],[-20,0,40,2,'env-stone-light'],[-20,-18,4,18,'env-wood'],[16,-18,4,18,'env-wood'],[-20,-18,1,18,'env-wood-light'],[-20,-18,40,4,'env-wood'],[-20,-18,40,1,'env-wood-light']];
const LAMP=[[-16,-14,32,2,'progress']];
const DONE=[[-20,-30,40,42,'env-night-500'],[-20,-30,40,2,'env-night-400'],[-20,-28,2,40,'env-night-400'],[18,-28,2,40,'env-night-700'],[-24,-36,48,6,'env-roof'],[-24,-36,48,2,'env-roof-light'],[-18,-42,36,6,'env-roof'],[-18,-42,36,1,'env-roof-light'],[-12,-48,24,6,'env-roof-light'],[-12,-48,24,2,'env-roof-high']];
const WINDOWS=[-30,-14,2].flatMap(y=>[-14,6].map(x=>[x,y,8,8,'success']));
const CANCELLED=[[-20,2,40,10,'env-night-700'],[-20,2,40,2,'env-night-500']];
const ICON_RUN=['.####.','##..##','#..###','#..###','##..##','.####.'];
const ICON_WAIT=['######','.####.','..##..','..##..','.####.','######'];
function rects(b,ax,ay,list){ for(const [x,y,w,h,t] of list) b.rect(ax+x,ay+y,w,h,K(t)); }
function badge(b,ax,ay,color,icon){ b.rect(ax-24,ay-30,12,12,K('env-ink')); b.rect(ax-23,ay-29,10,10,K(color));
  icon.forEach((row,y)=>[...row].forEach((ch,x)=>{ if(ch==='#') b.rect(ax-21+x,ay-27+y,1,1,K('env-ink')); })); }
function crane(b,ax,ay){ b.line(ax,ay-30,ax+30,ay-30,K('progress'),2,242); b.line(ax+30,ay-30,ax+30,ay-21,K('progress'),2,242); b.circle(ax,ay-30,2.5,K('progress'),242); }
function smoke(b,ax,ay,t=0.35){ for(let p=0;p<3;p++){ const pr=(t+p/3)%1; b.circle(Math.round(ax-4+p*4+pr*5),Math.round(ay-24-4-pr*16),2.5+pr*2.5,K('neutral-200'),Math.round(Math.sin(Math.PI*pr)*0.3*255)); } }
const STATES=['queued','running','awaiting','done','failed','cancelled'];
function drawDetail(b,ax,ay,st,opt={}){
  rects(b,ax,ay,PAD);
  if(st==='queued') rects(b,ax,ay,QUEUED);
  else if(st==='running'||st==='awaiting'){ rects(b,ax,ay,RUNNING); b.line(ax-16,ay,ax+16,ay-14,K('env-wood-dark'),2); rects(b,ax,ay,LAMP);
    if(opt.crane!==false) crane(b,ax,ay); badge(b,ax,ay,st==='running'?'progress':'accent',st==='running'?ICON_RUN:ICON_WAIT); }
  else if(st==='done'){ rects(b,ax,ay,DONE); rects(b,ax,ay,WINDOWS); b.circle(ax,ay-54,3,K('success')); }
  else if(st==='failed'){ rects(b,ax,ay,QUEUED); b.line(ax-16,ay-16,ax+16,ay+16,K('danger'),2,230); b.line(ax+16,ay-16,ax-16,ay+16,K('danger'),2,230); if(opt.smoke!==false) smoke(b,ax,ay); }
  else if(st==='cancelled'){ rects(b,ax,ay,CANCELLED); b.line(ax-16,ay+10,ax+16,ay-6,K('neutral-200'),2,204); }
}
function drawChip(b,ax,ay,st){
  rects(b,ax,ay,PAD);
  if(st==='queued'||st==='cancelled'){ b.rect(ax-22,ay-22,44,4,K('env-night-400')); b.rect(ax-22,ay+18,44,4,K('env-night-400')); b.rect(ax-22,ay-18,4,36,K('env-night-400')); b.rect(ax+18,ay-18,4,36,K('env-night-400'));
    if(st==='cancelled') b.line(ax-14,ay+14,ax+14,ay-14,K('neutral-200'),4); }
  else { b.rect(ax-22,ay-22,44,44,K('env-ink'));
    if(st==='running') b.rect(ax-18,ay-18,36,36,K('progress'));
    else if(st==='awaiting') b.rect(ax-18,ay-18,36,36,K('accent'));
    else if(st==='done'){ b.rect(ax-18,ay-18,36,36,K('env-night-500')); b.rect(ax-18,ay-18,36,4,K('success')); }
    else if(st==='failed') b.rect(ax-18,ay-18,36,36,K('danger')); }
}

/* ---------- 角色（图1 抠帧，0.8 最近邻） ---------- */
const SRC = PNG.sync.read(fs.readFileSync(path.join(WT,'reports/weak-model/task-213-composed-walk-claude-code.png')));
const ZC = 0.8;
function drawChar(b,fx,fy,row,col){ const x0=Math.round(fx-32*ZC), y0=Math.round(fy-62*ZC), fw=Math.round(64*ZC), fh=Math.round(64*ZC);
  for(let y=0;y<fh;y++){ const sy=row*64+Math.min(63,Math.floor(y/ZC)); for(let x=0;x<fw;x++){ const sx=col*64+Math.min(63,Math.floor(x/ZC)); const i=(sy*SRC.width+sx)*4; const a=SRC.data[i+3]; if(!a) continue; b.blend(x0+x,y0+y,[SRC.data[i],SRC.data[i+1],SRC.data[i+2]],a); } } }

/* ---------- 场景 ---------- */
const REGION_W=408, REGION_H=432;
function slot(rx,ry,i,j){ return [Math.round(rx+27.13+24+i*102.29), Math.round(ry+48+24+j*144)]; }
function ground(b,ox,oy,W,H,regions){
  b.rect(0,0,W,H,K('background'));
  for(let ty=Math.floor(oy/32)*32; ty<oy+H; ty+=32) for(let tx=Math.floor(ox/32)*32; tx<ox+W; tx+=32){
    const inLot = regions.some(r=>tx>=r.x-32&&tx<r.x+r.w&&ty>=r.y-32&&ty<r.y+r.h);
    if(inLot) continue;
    b.rect(tx-ox,ty-oy,32,32,K('env-heath'));
    for(let k=0;k<6;k++){ const hx=Math.floor(hash(tx,ty,k*7+1)*30)+1, hy=Math.floor(hash(tx,ty,k*7+2)*30)+1; b.blend(tx-ox+hx,ty-oy+hy,K('env-heath-tuft')); }
    for(let k=0;k<4;k++){ const hx=Math.floor(hash(tx,ty,k*7+3)*30)+1, hy=Math.floor(hash(tx,ty,k*7+4)*30)+1; b.blend(tx-ox+hx,ty-oy+hy,K('env-heath-hollow')); }
  }
  for(let gx=Math.floor(ox/64)*64; gx<ox+W; gx+=64) b.rect(gx-ox,0,1,H,K('grid'),128);
  for(let gy=Math.floor(oy/64)*64; gy<oy+H; gy+=64) b.rect(0,gy-oy,W,1,K('grid'),128);
  for(const r of regions){
    const base = r.cleared? K('env-paved') : K('env-night-600');
    for(let ty=Math.floor(r.y/32)*32; ty<r.y+r.h; ty+=32) for(let tx=Math.floor(r.x/32)*32; tx<r.x+r.w; tx+=32){
      const w=Math.min(32,r.x+r.w-tx), h=Math.min(32,r.y+r.h-ty);
      b.rect(tx-ox,ty-oy,w,h,base);
      if(r.cleared){ for(let by=0;by<h;by+=16) for(let bx=0;bx<w;bx+=16){ b.rect(tx-ox+bx,ty-oy+by,Math.min(16,w-bx),1,K('env-paved-dark')); b.rect(tx-ox+bx,ty-oy+by,1,Math.min(16,h-by),K('env-paved-dark')); b.rect(tx-ox+bx+1,ty-oy+by+1,Math.min(14,w-bx-1),1,K('env-paved-light')); } }
      else for(let k=0;k<3;k++){ const hx=Math.floor(hash(tx,ty,k*5+11)*28)+2, hy=Math.floor(hash(tx,ty,k*5+12)*28)+2; b.blend(tx-ox+hx,ty-oy+hy,K('env-night-500')); }
    }
    b.rect(r.x-ox,r.y-oy,r.w,2,K('env-night-500')); b.rect(r.x-ox,r.y-oy,2,r.h,K('env-night-500'));
    b.rect(r.x-ox,r.y+r.h-2-oy,r.w,2,K('env-night-700')); b.rect(r.x+r.w-2-ox,r.y-oy,2,r.h,K('env-night-700'));
    b.rect(r.x-ox,r.y-oy,r.w,r.h,K('accent'),r.cleared?31:13);
  }
}
function fence(b,ox,oy,r,lit){
  const X=r.x-ox, Y=r.y-oy, W=r.w, H=r.h, top = lit? K('success') : K('env-wood-light'), ta = lit? 230 : 255;
  b.rect(X+4,Y+3,W-8,1,top,ta); b.rect(X+4,Y+4,W-8,1,K('env-wood-dark')); b.rect(X+4,Y+5,W-8,1,K('env-ink'));
  b.rect(X+3,Y+4,1,H-8,top,ta); b.rect(X+4,Y+4,1,H-8,K('env-wood-dark')); b.rect(X+5,Y+4,1,H-8,K('env-ink'));
  b.rect(X+4,Y+H-5,W-8,1,top,ta); b.rect(X+4,Y+H-4,W-8,1,K('env-wood-dark')); b.rect(X+4,Y+H-3,W-8,1,K('env-ink'));
  b.rect(X+W-4,Y+4,1,H-8,top,ta); b.rect(X+W-5,Y+4,1,H-8,K('env-wood-dark')); b.rect(X+W-6,Y+4,1,H-8,K('env-ink'));
  for(const [px,py] of [[X+2,Y+1],[X+W-6,Y+1],[X+2,Y+H-7],[X+W-6,Y+H-7]]){ b.rect(px,py,4,1,K('env-wood-light')); b.rect(px,py+1,4,4,K('env-wood')); b.rect(px,py+5,4,1,K('env-ink')); }
}
function decor(b,ox,oy,r,id){
  const kinds=['stone','crate','lamp','bush'];
  for(let k=0;k<4;k++){ const kind=kinds[Math.floor(hash(id,k,77)*4)]; const side=Math.floor(hash(id,k,78)*4); const t=Math.floor(hash(id,k,79)*(side<2?r.w-8:r.h-8));
    let x = side===0? r.x+t : side===1? r.x+t : side===2? r.x-20 : r.x+r.w+12;
    let y = side===0? r.y-20 : side===1? r.y+r.h+12 : r.y+t;
    const X=Math.round(x-ox), Y=Math.round(y-oy);
    if(kind==='stone'){ b.rect(X,Y+2,8,6,K('env-stone-dark')); b.rect(X,Y+2,8,1,K('env-stone-light')); b.rect(X+2,Y,4,2,K('env-stone-light')); }
    else if(kind==='crate'){ b.rect(X,Y,8,8,K('env-wood')); b.rect(X,Y,8,1,K('env-wood-light')); b.rect(X,Y,1,8,K('env-wood-light')); b.rect(X,Y+7,8,1,K('env-wood-dark')); b.rect(X+7,Y,1,8,K('env-wood-dark')); }
    else if(kind==='lamp'){ b.rect(X+3,Y+4,2,12,K('env-wood-dark')); b.rect(X+2,Y,4,4,K('neutral-200')); b.rect(X+2,Y+4,4,1,K('env-wood')); b.rect(X+1,Y-1,6,1,K('env-wood')); }
    else { b.rect(X,Y+2,8,6,K('env-heath-tuft')); b.rect(X+1,Y,6,2,K('env-heath-tuft')); b.rect(X+1,Y+6,6,2,K('env-heath-hollow')); } }
}
function vignette(b,W,H,ox,oy,worldW,worldH,band=180,alpha=0.55){
  for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const wx=x+ox, wy=y+oy;
    const d=Math.min(wx,wy,worldW-1-wx,worldH-1-wy); if(d<band) b.blend(x,y,[0,0,0],Math.round(alpha*(1-d/band)*255)); } }
function scene(o){
  const b=new Buf(o.W,o.H,'background');
  ground(b,o.ox,o.oy,o.W,o.H,o.regions);
  for(const r of o.regions){ fence(b,o.ox,o.oy,r,r.cleared); decor(b,o.ox,o.oy,r,r.id); }
  if(o.vignette==='under') vignette(b,o.W,o.H,o.ox,o.oy,o.worldW,o.worldH);
  for(const bd of o.buildings){ const [ax,ay]=bd.pos; const X=ax-o.ox, Y=ay-o.oy;
    if(o.lod==='chip') drawChip(b,X,Y,bd.state); else drawDetail(b,X,Y,bd.state,bd.opt||{}); }
  if(o.vignette==='over') vignette(b,o.W,o.H,o.ox,o.oy,o.worldW,o.worldH);
  for(const ch of o.chars||[]) drawChar(b,ch.x-o.ox,ch.y-o.oy,ch.row,ch.col);
  return b;
}

/* ---------- (a) 六态 ×1 / ×4 + 角色对照 ---------- */
function statesSheet(z){
  const cw=124, ch=104, b=new Buf(cw*6,ch,'env-heath');
  STATES.forEach((st,i)=>{ const ax=i*cw+46, ay=74; drawDetail(b,ax,ay,st); drawChar(b,ax+52,ay+12,0,2); });
  return z===1? b : scale(b,z);
}

/* ---------- 指标 ---------- */
function metrics(){
  const out={};
  out.palette={}; for(const k of Object.keys(C)){ const c=K(k); out.palette[k]={hex:C[k],...hsl(c),lum:+lum(c).toFixed(4)}; }
  out.stateBBox={};
  for(const st of STATES){ const b=new Buf(64,104,'background'); drawDetail(b,32,74,st,{crane:false,smoke:false});
    let minx=99,miny=99,maxx=-1,maxy=-1; for(let y=0;y<104;y++) for(let x=0;x<64;x++){ const i=(y*64+x)*4; if(b.d[i]!==13||b.d[i+1]!==17||b.d[i+2]!==38){ if(x<minx)minx=x; if(x>maxx)maxx=x; if(y<miny)miny=y; if(y>maxy)maxy=y; } }
    out.stateBBox[st]={ x:[minx-32,maxx-32], y:[miny-74,maxy-74], heightAboveContact:+(12-(miny-74)).toFixed(1), belowContact:+(maxy-74-12).toFixed(1) }; }
  const chipCol={queued:['env-night-400','env-night-400'],running:['progress','progress'],awaiting:['accent','accent'],done:['env-night-500','success'],failed:['danger','danger'],cancelled:['env-night-400','neutral-200']};
  out.chip={}; for(const st of STATES){ const [inner,mark]=chipCol[st]; out.chip[st]={ inner, innerHex:C[inner], mark, markHex:C[mark],
    grayInner:gray(K(inner)), deutanInner:deutan(K(inner)), lumInner:+lum(K(inner)).toFixed(3), lumMark:+lum(K(mark)).toFixed(3),
    grayLumInner:+lum(gray(K(inner))).toFixed(3), deutanLumInner:+lum(deutan(K(inner))).toFixed(3) }; }
  const names=STATES; const pairs=[];
  for(let i=0;i<6;i++) for(let j=i+1;j<6;j++){ const a=out.chip[names[i]], c=out.chip[names[j]];
    pairs.push({ pair:names[i]+'/'+names[j], dLumGray:+Math.abs(a.grayLumInner-c.grayLumInner).toFixed(3), dLumDeutan:+Math.abs(a.deutanLumInner-c.deutanLumInner).toFixed(3), crGray:cr(gray(K(a.inner)),gray(K(c.inner))), crDeutan:cr(deutan(K(a.inner)),deutan(K(c.inner))) }); }
  out.chipPairs=pairs.sort((p,q)=>p.crGray-q.crGray).slice(0,8);
  out.gridVsHeath={ gridHex:C.grid, heathHex:C['env-heath'], contrast:cr(K('grid'),K('env-heath')) };
  out.vignetteCross={ dangerHex:C.danger, vsPad:cr(K('danger'),K('env-earth-pad')), vsPadVignetteEdge:cr(K('danger').map(v=>Math.round(v*0.45)),K('env-earth-pad').map(v=>Math.round(v*0.45))) };
  return out;
}

const R=(cx,cy)=>({ x:Math.round(cx*457.14+24), y:Math.round(cy*480+24), w:REGION_W, h:REGION_H });
const regions=[ {id:1,...R(1,1),cleared:false}, {id:2,...R(3,1),cleared:true}, {id:3,...R(2,2),cleared:false}, {id:4,...R(4,3),cleared:true} ];
const B=(r,i,j,state,opt)=>({ pos:slot(r.x,r.y,i,j), state, opt });
const panoBuildings=[ B(regions[0],0,0,'queued'), B(regions[0],1,0,'running'), B(regions[0],2,0,'awaiting'), B(regions[0],3,0,'done'),
  B(regions[0],0,1,'failed'), B(regions[0],2,1,'cancelled'), B(regions[1],1,0,'done'), B(regions[1],2,0,'running'),
  B(regions[1],0,2,'queued'), B(regions[2],1,1,'awaiting'), B(regions[2],3,2,'failed'), B(regions[3],1,1,'done') ];
const panoChars=[ {x:regions[0].x+200,y:regions[0].y+300,row:0,col:2}, {x:regions[0].x+300,y:regions[0].y+380,row:1,col:2},
  {x:regions[1].x+150,y:regions[1].y+320,row:2,col:2}, {x:regions[1].x+250,y:regions[1].y+400,row:3,col:2},
  {x:regions[2].x+180,y:regions[2].y+250,row:0,col:4}, {x:regions[3].x+220,y:regions[3].y+300,row:1,col:4} ];

const files=[];
files.push(statesSheet(1).save('a-states-x1.png'));
files.push(statesSheet(4).save('a-states-x4.png'));

const pano=scene({ ox:0, oy:0, W:3200, H:2400, worldW:3200, worldH:2400, regions, buildings:panoBuildings, chars:panoChars, lod:'chip' });
const panoScreen=scale(pano,0.3);
files.push(panoScreen.save('b-panorama-zoom0.3.png'));
files.push(tint(panoScreen,gray).save('d-panorama-gray.png'));
files.push(tint(panoScreen,deutan).save('d-panorama-deutan.png'));

const detailRegions=[ {id:9, x:400, y:300, w:REGION_W, h:REGION_H, cleared:false} ];
const detailBuildings=[ B(detailRegions[0],0,0,'queued'), B(detailRegions[0],1,0,'running'), B(detailRegions[0],2,0,'awaiting'),
  B(detailRegions[0],3,0,'done'), B(detailRegions[0],0,1,'failed'), B(detailRegions[0],2,1,'cancelled') ];
const detailChars=[ {x:detailRegions[0].x+160,y:detailRegions[0].y+250,row:0,col:2}, {x:detailRegions[0].x+300,y:detailRegions[0].y+260,row:1,col:2} ];
for(const z of [0.6,1.0,1.6]){
  const s=scene({ ox:340, oy:260, W:800, H:560, worldW:3200, worldH:2400, regions:detailRegions, buildings:detailBuildings, chars:detailChars, lod:'detail' });
  files.push(scale(s,z).save('c-detail-zoom'+z.toFixed(1)+'.png'));
}

const narrowRegions=[ {id:5, x:600, y:800, w:REGION_W, h:REGION_H, cleared:true} ];
const narrowB=[ B(narrowRegions[0],0,0,'running'), B(narrowRegions[0],1,0,'awaiting'), B(narrowRegions[0],2,0,'done'), B(narrowRegions[0],3,0,'failed'), B(narrowRegions[0],0,1,'queued'), B(narrowRegions[0],2,1,'cancelled') ];
const nw=scene({ ox:400, oy:700, W:948, H:2180, worldW:3200, worldH:2400, regions:narrowRegions, buildings:narrowB, chars:[{x:820,y:1100,row:0,col:2}], lod:'chip' });
const nScreen=scale(nw,0.25);
const narrow=new Buf(640,900,'#161b23');
narrow.rect(0,0,640,39,hex('#0b1114')); narrow.rect(0,39,179,900-39,hex('#161b23')); narrow.rect(640-192,39,192,900-39,hex('#161b23')); narrow.rect(179,900-300,640-179-192,300,hex('#161b23'));
const bx=179+16, by=39+16;
for(let y=0;y<nScreen.h;y++) for(let x=0;x<nScreen.w;x++){ const i=(y*nScreen.w+x)*4; narrow.blend(bx+x,by+y,[nScreen.d[i],nScreen.d[i+1],nScreen.d[i+2]]); }
files.push(narrow.save('e-narrow-640x900.png'));

const vRegions=[ {id:7, x:60, y:150, w:REGION_W, h:REGION_H, cleared:false} ];
const vB=[ B(vRegions[0],0,0,'failed'), B(vRegions[0],1,0,'queued'), B(vRegions[0],2,0,'done') ];
const vOver=scene({ ox:0, oy:100, W:700, H:500, worldW:3200, worldH:2400, regions:vRegions, buildings:vB, chars:[{x:300,y:420,row:0,col:2}], lod:'detail', vignette:'over' });
const vUnder=scene({ ox:0, oy:100, W:700, H:500, worldW:3200, worldH:2400, regions:vRegions, buildings:vB, chars:[{x:300,y:420,row:0,col:2}], lod:'detail', vignette:'under' });
const vSheet=new Buf(1420,500,'background');
for(let y=0;y<500;y++) for(let x=0;x<700;x++){ const i=(y*700+x)*4; vSheet.blend(x+10,y+10,[vOver.d[i],vOver.d[i+1],vOver.d[i+2]]); vSheet.blend(x+720,y+10,[vUnder.d[i],vUnder.d[i+1],vUnder.d[i+2]]); }
files.push(vSheet.save('f-vignette-over-vs-under.png'));

const m=metrics();
m.files=files; m.zoom={panorama:0.3,narrow:0.25,detail:[0.6,1.0,1.6]};
m.screenSizes={ chipInnerPxAt0_3:+(36*0.3).toFixed(1), chipOuterPxAt0_3:+(44*0.3).toFixed(1), charBodyPxAt0_3:[+(25.6*0.3).toFixed(1),+(38.4*0.3).toFixed(1)], chipInnerAreaAt0_3:+(36*0.3*36*0.3).toFixed(1), charBodyAreaAt0_3:+(25.6*0.3*38.4*0.3).toFixed(1) };
fs.writeFileSync(path.join(OUT,'metrics.json'), JSON.stringify(m,null,1));
console.log(JSON.stringify({files, stateBBox:m.stateBBox, chipPairs:m.chipPairs, gridVsHeath:m.gridVsHeath, vignetteCross:m.vignetteCross, screenSizes:m.screenSizes},null,1));
