#!/usr/bin/env node
/* ab-m4/render-kimi.cjs · 稿 K（kimi-environment.md）皮肤渲染
   场景定义（世界/区域/楼/角色/机位/zoom/灰度与色弱矩阵）逐字复制自
   qimo-review-m4/render.cjs；只替换皮肤与 LOD 表现。 */
const fs = require('fs'), path = require('path');
const WT = "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree";
const { PNG } = require(WT + '/node_modules/pngjs');
const OUT = path.join(WT, 'reports/design/task-214/ab-m4');
fs.mkdirSync(OUT, { recursive: true });

/* ---------- §4 色板 ---------- */
const C = {
  background:'#0d1126', grid:'#1a2140', unit:'#4fc3f7', progress:'#f0a020', success:'#2ecc71', danger:'#ff5470', accent:'#8a6bff',
  neutral:'#94a3b8', float:'#e8f1ff',
  'grass-s':'#18332f','grass-b':'#245044','grass-h':'#3a6b52',
  'earth-s':'#1b2430','earth-b':'#2b3442','earth-h':'#435364','stone':'#566274','stone-h':'#8a99a8','ground-dark':'#111827',
  'wood-s':'#3a2a25','wood-b':'#6b4a35','wood-h':'#a2764d',
  'wall-s':'#293747','wall-b':'#52677a','wall-h':'#8ea2b5',
  'roof-s':'#1f3d46','roof-b':'#315e63','roof-h':'#4f8178'
};
const hex = h => [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const K = n => hex(C[n]);
const lum = c => { const f = v => { v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
const desat = (c,p) => { const y=lum(c)*255; return [0,1,2].map(i=>Math.round(c[i]+(y-c[i])*p)); };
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
  ring(cx,cy,r0,r1,c,a=255){ const R=Math.ceil(r1); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); if(d<=r1&&d>r0) this.blend(cx+x,cy+y,c,a); } }
  save(n){ const p=new PNG({width:this.w,height:this.h}); p.data=Buffer.from(this.d); fs.writeFileSync(path.join(OUT,n),PNG.sync.write(p)); return n; }
}
function scale(src,z){ const w=Math.round(src.w*z), h=Math.round(src.h*z), o=new Buf(w,h);
  for(let y=0;y<h;y++){ const sy=Math.min(src.h-1,Math.floor(y/z)); for(let x=0;x<w;x++){ const sx=Math.min(src.w-1,Math.floor(x/z)); const i=(sy*src.w+sx)*4, j=(y*w+x)*4; o.d[j]=src.d[i];o.d[j+1]=src.d[i+1];o.d[j+2]=src.d[i+2];o.d[j+3]=255; } }
  return o; }
function tint(src,fn){ const o=new Buf(src.w,src.h); for(let i=0;i<src.w*src.h;i++){ const c=fn([src.d[i*4],src.d[i*4+1],src.d[i*4+2]]); o.d[i*4]=c[0];o.d[i*4+1]=c[1];o.d[i*4+2]=c[2];o.d[i*4+3]=255; } return o; }

/* ---------- 16×16 徽章（§5 常驻标志；1px 深描边 = ground-dark） ---------- */
function mkMask(){ return new Uint8Array(256); }
function mRect(m,x,y,w,h,v=1){ for(let j=y;j<y+h;j++) for(let i=x;i<x+w;i++) if(i>=0&&i<16&&j>=0&&j<16) m[j*16+i]=v; }
function mLine(m,x0,y0,x1,y1,th,v=1){ const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0)); for(let i=0;i<=n;i++){ const x=Math.round(x0+(x1-x0)*i/n), y=Math.round(y0+(y1-y0)*i/n); mRect(m,x,y,th,th,v); } }
function mRing(m,cx,cy,r,th,v=1){ const R=Math.ceil(r+th); for(let y=-R;y<=R;y++) for(let x=-R;x<=R;x++){ const d=Math.sqrt(x*x+y*y); const px=Math.round(cx+x), py=Math.round(cy+y); if(px>=0&&px<16&&py>=0&&py<16&&d<=r&&d>=r-th) m[py*16+px]=v; } }
const BADGE = {};
(function(){
  let m=mkMask(), g=mkMask(), post=mkMask();
  mRect(m,1,1,14,8,1); mRect(post,7,9,2,6,1);
  BADGE.queued={mask:m,post:post,color:'neutral'};
  m=mkMask(); g=mkMask();
  [[7,8],[6,9],[6,9],[5,10],[5,10],[4,11],[4,11],[3,12],[3,12],[2,13],[2,13],[1,14],[1,14]].forEach((r,i)=>mRect(m,r[0],i+1,r[1]-r[0]+1,1,1));
  mRect(g,4,8,8,2,1); mRect(g,7,10,2,3,1);
  BADGE.running={mask:m,glyph:g,color:'progress'};
  m=mkMask(); g=mkMask();
  [[4,11],[3,12],[2,13],[1,14],[1,14],[1,14],[1,14],[1,14],[1,14],[1,14],[1,14],[1,14],[2,13],[3,12],[4,11]].forEach((r,i)=>mRect(m,r[0],i+1,r[1]-r[0]+1,1,1));
  [[5,4,6],[5,5,2],[9,5,2],[9,6,2],[7,7,2],[7,8,2],[7,11,2],[7,12,2]].forEach(a=>mRect(g,a[0],a[1],a[2],1,1));
  BADGE.awaiting={mask:m,glyph:g,color:'progress'};
  m=mkMask(); mLine(m,3,8,6,11,2,1); mLine(m,6,11,12,4,2,1);
  BADGE.done={mask:m,color:'success'};
  m=mkMask(); mLine(m,3,3,12,12,2,1); mLine(m,12,3,3,12,2,1);
  BADGE.failed={mask:m,color:'danger'};
  m=mkMask(); mRing(m,7.5,7.5,6.5,2,1); mLine(m,11,3,4,12,2,1);
  BADGE.cancelled={mask:m,color:'neutral'};
})();
function drawBadge(b,cx,cy,st){
  const d=BADGE[st]; if(!d) return; const x0=Math.round(cx)-8, y0=Math.round(cy)-8;
  const m=d.mask, un=new Uint8Array(256);
  for(let i=0;i<256;i++) if(m[i]||(d.post&&d.post[i])) un[i]=1;
  const out=new Uint8Array(256);
  for(let j=0;j<16;j++) for(let i=0;i<16;i++){ if(un[j*16+i]) continue; let near=0;
    for(let dj=-1;dj<=1&&!near;dj++) for(let di=-1;di<=1;di++){ const x=i+di,y=j+dj; if(x>=0&&x<16&&y>=0&&y<16&&un[y*16+x]){near=1;break;} }
    if(near) out[j*16+i]=1; }
  for(let j=0;j<16;j++) for(let i=0;i<16;i++){ const k=j*16+i; if(out[k]) b.blend(x0+i,y0+j,K('ground-dark')); }
  for(let j=0;j<16;j++) for(let i=0;i<16;i++){ const k=j*16+i;
    if(d.post&&d.post[k]) b.blend(x0+i,y0+j,K('wood-b'));
    else if(m[k]) b.blend(x0+i,y0+j,K(d.color));
    if(d.glyph&&d.glyph[k]) b.blend(x0+i,y0+j,K('ground-dark')); }
}

/* ---------- 建筑（64×80 帧：顶 y-56 / 底 y+24；占地 48×48） ---------- */
const TW=72, TH=96, TAX=36, TAY=72;
function withContour(b,ax,ay,fn,tintC){
  const t=new Buf(TW,TH); for(let i=0;i<TW*TH;i++){ t.d[i*4]=255;t.d[i*4+1]=0;t.d[i*4+2]=255;t.d[i*4+3]=255; }
  fn(t,TAX,TAY);
  const mask=new Uint8Array(TW*TH);
  for(let i=0;i<TW*TH;i++) if(!(t.d[i*4]===255&&t.d[i*4+1]===0&&t.d[i*4+2]===255)) mask[i]=1;
  let dil=mask.slice();
  for(let it=0;it<2;it++){ const nx=dil.slice();
    for(let y=0;y<TH;y++) for(let x=0;x<TW;x++){ if(dil[y*TW+x]) continue; let near=0;
      for(let dy=-1;dy<=1&&!near;dy++) for(let dx=-1;dx<=1;dx++){ const X=x+dx,Y=y+dy; if(X>=0&&X<TW&&Y>=0&&Y<TH&&dil[Y*TW+X]){near=1;break;} }
      if(near) nx[y*TW+x]=1; }
    dil=nx; }
  for(let y=0;y<TH;y++) for(let x=0;x<TW;x++){ const i=(y*TW+x)*4;
    if(mask[y*TW+x]){ const c=[t.d[i],t.d[i+1],t.d[i+2]]; b.blend(ax-TAX+x,ay-TAY+y,c);
      if(tintC) b.blend(ax-TAX+x,ay-TAY+y,tintC,15); }
    else if(dil[y*TW+x]) b.blend(ax-TAX+x,ay-TAY+y,K('ground-dark')); }
}
function pad(t,ax,ay,ds){
  const x=ax-24,y=ay-24, p=ds?0.35:0, f=c=>ds?desat(c,0.35):c;
  t.rect(x,y,48,48,f(K('earth-b')));
  t.rect(x,y,48,1,f(K('earth-h'))); t.rect(x,y,1,48,f(K('earth-h')));
  t.rect(x,y+47,48,1,f(K('earth-s'))); t.rect(x+47,y,1,48,f(K('earth-s')));
  for(let k=0;k<14;k++){ const hx=Math.floor(hash(ax+x+k,ay+y+k*3,11)*42)+3, hy=Math.floor(hash(ax+x+k,ay+y+k*3,12)*42)+3; t.rect(x+hx,y+hy,2,1,f(K('stone'))); }
  for(let k=0;k<6;k++){ const hx=Math.floor(hash(ax+x+k,ay+y+k*3,13)*42)+3, hy=Math.floor(hash(ax+x+k,ay+y+k*3,14)*42)+3; t.blend(x+hx,y+hy,f(K('stone-h'))); }
}
function piers(t,ax,ay,ds,skipBR){
  const f=c=>ds?desat(c,0.35):c;
  for(const [px,py] of [[ax-24,ay-24],[ax+16,ay-24],[ax-24,ay+16],[ax+16,ay+16]]){
    if(skipBR&&px===ax+16&&py===ay+16) continue;
    t.rect(px,py,8,8,f(K('stone'))); t.rect(px,py,8,1,f(K('stone-h'))); t.rect(px,py,1,8,f(K('stone-h')));
    t.rect(px,py+7,8,1,f(K('earth-s'))); t.rect(px+7,py,1,8,f(K('earth-s'))); }
}
function dashedSquare(t,x,y,w,h,c,th){ const dash=6,gap=4;
  for(let i=0;i<w;i++) if((i%(dash+gap))<dash){ t.rect(x+i,y,1,th,c); t.rect(x+i,y+h-th,1,th,c); }
  for(let j=0;j<h;j++) if((j%(dash+gap))<dash){ t.rect(x,y+j,th,1,c); t.rect(x+w-th,y+j,th,1,c); } }
function bQueued(t,ax,ay){ pad(t,ax,ay,false); dashedSquare(t,ax-22,ay-22,44,44,K('neutral'),2); piers(t,ax,ay,false,false);
  t.rect(ax-3,ay-4,6,8,K('wood-b')); t.rect(ax-3,ay-4,1,8,K('wood-h')); t.rect(ax+2,ay-4,1,8,K('wood-s')); t.rect(ax-3,ay-4,6,1,K('wood-h')); }
function bCancelled(t,ax,ay){ const f=c=>desat(c,0.35);
  pad(t,ax,ay,true);
  t.rect(ax-24,ay-24,48,4,f(K('stone'))); t.rect(ax-24,ay+20,48,4,f(K('stone'))); t.rect(ax-24,ay-24,4,48,f(K('stone'))); t.rect(ax+20,ay-24,4,48,f(K('stone')));
  t.rect(ax-24,ay-24,48,1,f(K('stone-h'))); t.rect(ax-24,ay-24,1,48,f(K('stone-h')));
  t.rect(ax-24,ay+23,48,1,f(K('earth-s'))); t.rect(ax+23,ay-24,1,48,f(K('earth-s')));
  piers(t,ax,ay,true,false); }
function bFailed(t,ax,ay){ pad(t,ax,ay,false); piers(t,ax,ay,false,true);
  for(let y=ay+10;y<ay+24;y++) for(let x=ax+10;x<ax+24;x++){ const i=(y*TW+x)*4; t.d[i]=255;t.d[i+1]=0;t.d[i+2]=255; }
  for(const [bx,by,bw,bh] of [[ax+2,ay+10,5,4],[ax-4,ay+14,4,3],[ax+6,ay+4,4,4]]){ t.rect(bx,by,bw,bh,K('stone')); t.rect(bx,by,bw,1,K('stone-h')); t.rect(bx,by+bh-1,bw,1,K('earth-s')); }
  t.line(ax-12,ay+16,ax+2,ay+22,K('wood-s'),2); t.line(ax-12,ay+16,ax+2,ay+22,K('wood-b'),1);
  t.line(ax+10,ay+12,ax+4,ay+6,K('danger'),2); t.line(ax+4,ay+6,ax-2,ay+9,K('danger'),2); t.line(ax-2,ay+9,ax-9,ay+1,K('danger'),2); }
function bBuild(t,ax,ay,st){
  const x=ax-20;
  t.rect(x,ay-8,40,32,K('wall-b'));
  t.rect(x,ay-8,1,32,K('wall-h')); t.rect(x+37,ay-8,2,32,K('wall-s')); t.rect(x,ay+23,40,1,K('wall-s'));
  for(let r=0;r<4;r++){ t.rect(x,ay-8+8*r+7,40,1,K('wall-s')); for(let c=0;c<5;c++){ const ox=(r%2)?4:0; t.rect(x+ox+8*c+7,ay-8+8*r,1,8,K('wall-s')); } }
  t.rect(x,ay-32,16,24,K('wall-b')); t.rect(x,ay-32,1,24,K('wall-h')); t.rect(x+15,ay-32,1,24,K('wall-s')); t.rect(x,ay-32,16,1,K('wall-h'));
  for(let r=0;r<3;r++) t.rect(x,ay-32+8*r+7,16,1,K('wall-s'));
  for(const px of [x,x+37]){ t.rect(px,ay-32,3,56,K('wood-b')); t.rect(px,ay-32,1,56,K('wood-h')); t.rect(px+2,ay-32,1,56,K('wood-s')); }
  for(const ly of [ay-28,ay-14]){ t.rect(x,ly,40,2,K('wood-b')); t.rect(x,ly,40,1,K('wood-h')); }
  t.line(x+3,ay+22,x+36,ay-12,K('wood-s'),2);
  t.rect(ax-16,ay-50,3,18,K('stone-h')); t.rect(ax-14,ay-50,1,18,K('stone'));
  if(st==='running'){ t.line(ax-15,ay-46,ax+10,ay-54,K('stone-h'),2); t.line(ax-15,ay-46,ax-28,ay-42,K('stone-h'),2);
    t.line(ax+8,ay-53,ax+8,ay-45,K('stone'),1); t.rect(ax+7,ay-45,3,3,K('stone-h')); }
  else { t.rect(ax-28,ay-48,40,2,K('stone-h')); t.rect(ax-28,ay-48,40,1,K('stone')); t.rect(ax+9,ay-46,3,3,K('stone-h')); }
  t.rect(ax+7,ay-23,8,8,K('ground-dark')); t.rect(ax+8,ay-22,6,6,K('progress')); t.rect(ax+8,ay-22,6,1,K('progress')); }
function bDone(t,ax,ay){
  const x=ax-20;
  t.rect(x,ay-32,40,56,K('wall-b'));
  t.rect(x,ay-32,1,56,K('wall-h')); t.rect(x+38,ay-32,2,56,K('wall-s')); t.rect(x,ay+23,40,1,K('wall-s'));
  t.rect(ax-22,ay-34,44,2,K('unit'));
  t.rect(ax-24,ay-56,48,22,K('roof-b'));
  t.rect(ax-24,ay-56,48,2,K('roof-h')); t.rect(ax-24,ay-56,1,22,K('roof-h')); t.rect(ax+23,ay-56,1,22,K('roof-s')); t.rect(ax-24,ay-35,48,1,K('roof-s'));
  t.rect(ax-24,ay-46,48,1,K('roof-h'));
  for(const wy of [ay-24,ay-10,ay+4]) for(const wx of [ax-13,ax+5]){ t.rect(wx,wy,8,8,K('success')); t.rect(wx+1,wy+1,6,6,K('roof-s')); }
}
const STATES=['queued','running','awaiting','done','failed','cancelled'];
function drawState(t,ax,ay,st){
  if(st==='queued') bQueued(t,ax,ay);
  else if(st==='running'||st==='awaiting') bBuild(t,ax,ay,st);
  else if(st==='done') bDone(t,ax,ay);
  else if(st==='failed') bFailed(t,ax,ay);
  else if(st==='cancelled') bCancelled(t,ax,ay);
}
function smoke(b,ax,ay){ for(let p=0;p<3;p++){ const pr=(0.35+p/3)%1; b.circle(Math.round(ax-4+p*4+pr*5),Math.round(ay-24-4-pr*16),2.5+pr*2.5,K('neutral'),Math.round(Math.sin(Math.PI*pr)*0.3*255)); } }
function lightBand(b,cx,cy,r,color){ for(const [f0,f1,a] of [[0.75,1,0.03],[0.5,0.75,0.06],[0.25,0.5,0.09],[0,0.25,0.12]]) b.ring(cx,cy,r*f0,r*f1,K(color),Math.round(a*255)); }

/* ---------- 角色（§3.1：不缩放源帧，沿用既有脚点 (32,62)） ---------- */
const SRC = PNG.sync.read(fs.readFileSync(path.join(WT,'reports/weak-model/task-213-composed-walk-claude-code.png')));
function drawChar(b,fx,fy,row,col){ const x0=Math.round(fx-32), y0=Math.round(fy-62);
  for(let y=0;y<64;y++){ const sy=row*64+y; for(let x=0;x<64;x++){ const sx=col*64+x; const i=(sy*SRC.width+sx)*4; const a=SRC.data[i+3]; if(!a) continue; b.blend(x0+x,y0+y,[SRC.data[i],SRC.data[i+1],SRC.data[i+2]],a); } } }

/* ---------- 地面：32×32 瓦片 + 64px 格网 + 区域九宫格 ---------- */
function grassTile(b,X,Y,tx,ty){ b.rect(X,Y,32,32,K('grass-b')); const v=Math.floor(hash(tx,ty,5)*4);
  if(v===0||v===2){ b.rect(X+5,Y+7,3,1,K('grass-s')); b.blend(X+6,Y+8,K('grass-s')); }
  if(v===1||v===2){ b.blend(X+12,Y+18,K('grass-h')); b.rect(X+13,Y+17,2,1,K('grass-h')); }
  if(v===3){ b.rect(X+20,Y+5,2,1,K('grass-s')); b.blend(X+21,Y+6,K('grass-s')); b.blend(X+8,Y+22,K('grass-h')); } }
function nineSlice(b,ox,oy,r){
  const X=r.x-ox, Y=r.y-oy, W=r.w, H=r.h;
  for(let ty=0;ty<H;ty+=32) for(let tx=0;tx<W;tx+=32){
    const w=Math.min(32,W-tx), h=Math.min(32,H-ty);
    const col = tx===0?0 : (tx+32>=W?2:1), row = ty===0?0 : (ty+32>=H?2:1);
    b.rect(X+tx,Y+ty,w,h,K('earth-b'));
    if(col===1&&row===1){ const hx=Math.floor(hash(r.x+tx,r.y+ty,21)*26)+3, hy=Math.floor(hash(r.x+tx,r.y+ty,22)*26)+3; b.blend(X+tx+hx,Y+ty+hy,K('earth-s')); b.rect(X+tx+hx+3,Y+ty+hy+2,2,1,K('earth-h')); }
    if(col===1&&row!==1) b.blend(X+tx+Math.floor(hash(r.x+tx,r.y+ty,23)*26)+3, Y+ty+(row===0?10:20), K('earth-s'));
    if(row===1&&col!==1) b.blend(X+tx+(col===0?10:20), Y+ty+Math.floor(hash(r.x+tx,r.y+ty,24)*26)+3, K('earth-s'));
    if(row===0){ b.rect(X+tx,Y+ty,w,1,K('earth-s')); b.rect(X+tx,Y+ty+1,w,1,K('earth-h')); }
    if(row===2){ b.rect(X+tx,Y+ty+h-1,w,1,K('earth-s')); b.rect(X+tx,Y+ty+h-2,w,1,K('earth-h')); }
    if(col===0){ b.rect(X+tx,Y+ty,1,h,K('earth-s')); b.rect(X+tx+1,Y+ty,1,h,K('earth-h')); }
    if(col===2){ b.rect(X+tx+w-1,Y+ty,1,h,K('earth-s')); b.rect(X+tx+w-2,Y+ty,1,h,K('earth-h')); }
    if((col===0||col===2)&&(row===0||row===2)){ b.rect(X+tx+4,Y+ty+4,3,2,K('stone')); b.blend(X+tx+5,Y+ty+4,K('stone-h')); }
  }
}
function ground(b,ox,oy,W,H,regions){
  b.rect(0,0,W,H,K('background'));
  for(let ty=Math.floor(oy/32)*32; ty<oy+H; ty+=32) for(let tx=Math.floor(ox/32)*32; tx<ox+W; tx+=32) grassTile(b,tx-ox,ty-oy,tx,ty);
  for(let gx=Math.floor(ox/64)*64; gx<ox+W; gx+=64) b.rect(gx-ox,0,1,H,K('grid'),166);
  for(let gy=Math.floor(oy/64)*64; gy<oy+H; gy+=64) b.rect(0,gy-oy,W,1,K('grid'),166);
  for(const r of regions){ nineSlice(b,ox,oy,r); b.rect(r.x-ox,r.y-oy,r.w,r.h,K('accent'),r.cleared?31:13); }
}

/* ---------- §6.1 围栏（直段/转角 16×24，门 32×24，南边中央 32px 门洞） ---------- */
function fencePiece(b,X,Y,w,h){ b.rect(X,Y+6,w,2,K('wood-b')); b.rect(X,Y+16,w,2,K('wood-b'));
  for(let px=0;px<w;px+=6){ b.rect(X+px,Y+2,2,h-3,K('wood-b')); b.rect(X+px,Y+2,2,1,K('wood-h')); if(px+2<w) b.rect(X+px+2,Y+3,1,h-4,K('wood-s')); }
  b.rect(X,Y+h-1,w,1,K('wood-s')); }
function post(b,X,Y,lit){ b.rect(X+4,Y,4,24,K('wood-b')); b.rect(X+4,Y,1,24,K('wood-h')); b.rect(X+7,Y,1,24,K('wood-s')); b.rect(X+4,Y,4,1,K('wood-h')); b.rect(X+3,Y+23,6,1,K('wood-s'));
  if(lit){ b.rect(X+4,Y+2,4,4,K('accent')); b.rect(X+4,Y+2,4,1,K('accent')); } }
function fenceRun(b,ox,x0,x1,Y){ for(let sx=x0; sx<x1; sx+=16){ const w=Math.min(16,x1-sx); if(w>0) fencePiece(b,sx-ox,Y,w,24); } }
function fence(b,ox,oy,r,lit){
  const X=r.x-ox, Y=r.y-oy, W=r.w, H=r.h;
  const g0=r.x+Math.round(W/2)-16, g1=g0+32;
  fenceRun(b,ox,r.x+16,r.x+W-16,Y);
  fenceRun(b,ox,r.x+16,g0-4,Y+H-24); fenceRun(b,ox,g1+4,r.x+W-16,Y+H-24);
  for(let sy=r.y+24; sy<r.y+H-24; sy+=24){ const h=Math.min(24,r.y+H-24-sy); fencePiece(b,X,sy-oy,16,h); fencePiece(b,X+W-16,sy-oy,16,h); }
  for(const [cx,cy] of [[r.x,r.y],[r.x+W-16,r.y],[r.x,r.y+H-24],[r.x+W-16,r.y+H-24]]) post(b,cx-ox,cy-oy,lit);
  post(b,g0-4-ox,Y+H-24,lit); post(b,g1-ox,Y+H-24,lit);
}

/* ---------- §6.2 装饰（16×16，每区 ≤8，hash(region.id,tileX,tileY)） ---------- */
function drawDecor(b,X,Y,kind){
  if(kind==='tuft'){ b.rect(X+3,Y+10,2,4,K('grass-h')); b.rect(X+7,Y+7,2,7,K('grass-h')); b.rect(X+11,Y+11,2,3,K('grass-h')); b.blend(X+4,Y+14,K('grass-s')); b.blend(X+8,Y+14,K('grass-s')); b.blend(X+12,Y+14,K('grass-s')); }
  else if(kind==='gravel'){ b.rect(X+2,Y+8,5,4,K('stone')); b.rect(X+2,Y+8,5,1,K('stone-h')); b.rect(X+9,Y+11,4,3,K('stone')); b.rect(X+9,Y+11,4,1,K('stone-h')); b.rect(X+6,Y+4,3,2,K('stone')); b.blend(X+6,Y+4,K('stone-h')); }
  else if(kind==='crate'){ b.rect(X+2,Y+3,12,12,K('wood-b')); b.rect(X+2,Y+3,12,1,K('wood-h')); b.rect(X+2,Y+3,1,12,K('wood-h')); b.rect(X+2,Y+14,12,1,K('wood-s')); b.rect(X+13,Y+3,1,12,K('wood-s')); b.rect(X+2,Y+9,12,1,K('wood-s')); b.rect(X+8,Y+3,1,12,K('wood-s')); }
  else { b.rect(X+7,Y+8,2,8,K('wood-b')); b.rect(X+2,Y+2,12,7,K('wood-b')); b.rect(X+2,Y+2,12,1,K('wood-h')); b.rect(X+2,Y+8,12,1,K('wood-s')); b.rect(X+2,Y+2,1,7,K('wood-h')); b.rect(X+13,Y+2,1,7,K('wood-s')); }
}
function decor(b,ox,oy,r,buildings,chars){
  const kinds=['tuft','gravel','crate','sign'], items=[];
  for(let ty=Math.floor((r.y-32)/32); ty<=Math.floor((r.y+r.h+32)/32); ty++) for(let tx=Math.floor((r.x-32)/32); tx<=Math.floor((r.x+r.w+32)/32); tx++){
    const cx=tx*32+16, cy=ty*32+16;
    const inOuter = cx<r.x||cx>=r.x+r.w||cy<r.y||cy>=r.y+r.h;
    const near = cx>=r.x-32&&cx<r.x+r.w+32&&cy>=r.y-32&&cy<r.y+r.h+32;
    const inRing = inOuter ? near : (cx<r.x+32||cx>=r.x+r.w-32||cy<r.y+32||cy>=r.y+r.h-32);
    if(!inRing) continue;
    const h=hash(r.id,tx,ty); if(h>=0.16) continue;
    items.push({h:h,tx:tx,ty:ty,cx:cx,cy:cy,kind:kinds[Math.floor(hash(r.id,tx,ty,1)*4)]});
  }
  items.sort((p,q)=>p.h-q.h);
  let n=0;
  for(const it of items){ if(n>=8) break;
    if(buildings.some(bd=>it.cx+16>bd.pos[0]-36&&it.cx-16<bd.pos[0]+36&&it.cy+16>bd.pos[1]-60&&it.cy-16<bd.pos[1]+28)) continue;
    if(it.cx>r.x+188-16&&it.cx<r.x+220+16&&it.cy>r.y+r.h-32&&it.cy<r.y+r.h+64) continue;
    if(chars&&chars.some(c=>Math.abs(c.x-it.cx)<24&&Math.abs(c.y-it.cy)<24)) continue;
    drawDecor(b,it.cx-ox-8,it.cy-oy-8,it.kind); n++; }
}
function vignette(b,W,H,ox,oy,worldW,worldH,band=180,alpha=0.35){
  for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const wx=x+ox, wy=y+oy;
    const d=Math.min(wx,wy,worldW-1-wx,worldH-1-wy); if(d<band) b.blend(x,y,[0,0,0],Math.round(alpha*(1-d/band)*255)); } }
const LOWCOL={queued:'neutral',running:'progress',awaiting:'progress',done:'success',failed:'danger',cancelled:'neutral'};
function lowBuilding(b,X,Y,st){ const c=K(LOWCOL[st]);
  b.rect(X-24,Y-24,48,2,c); b.rect(X-24,Y+22,48,2,c); b.rect(X-24,Y-24,2,48,c); b.rect(X+22,Y-24,2,48,c); }
function scene(o){
  const b=new Buf(o.W,o.H,'background');
  ground(b,o.ox,o.oy,o.W,o.H,o.regions);
  for(const r of o.regions){ fence(b,o.ox,o.oy,r,r.cleared); if(o.lod!=='low') decor(b,o.ox,o.oy,r,o.buildings||[],o.chars||[]); }
  if(o.vignette==='under') vignette(b,o.W,o.H,o.ox,o.oy,o.worldW,o.worldH);
  for(const bd of o.buildings){ const X=bd.pos[0]-o.ox, Y=bd.pos[1]-o.oy;
    const lc = bd.state==='done'?'success':((bd.state==='running'||bd.state==='awaiting')?'progress':null);
    if(lc) lightBand(b,X,Y,bd.state==='done'?32:24,lc);
    if(o.lod==='low'){ lowBuilding(b,X,Y,bd.state); }
    else { withContour(b,X,Y,(t,ax,ay)=>drawState(t,ax,ay,bd.state), lc?K(lc):null);
      if(bd.state==='failed') smoke(b,X,Y);
      drawBadge(b,X+24,Y-40,bd.state); } }
  if(o.vignette==='over') vignette(b,o.W,o.H,o.ox,o.oy,o.worldW,o.worldH);
  for(const ch of o.chars||[]) drawChar(b,ch.x-o.ox,ch.y-o.oy,ch.row,ch.col);
  return b;
}
function lowBadges(screen,o,zoom){ for(const bd of o.buildings){ const X=(bd.pos[0]-o.ox)*zoom, Y=(bd.pos[1]-o.oy)*zoom;
  drawBadge(screen,Math.round(X+24*zoom),Math.round(Y-40*zoom),bd.state); } }

/* ---------- 场景数值（逐字复制自 qimo-review-m4/render.cjs） ---------- */
const REGION_W=408, REGION_H=432;
function slot(rx,ry,i,j){ return [Math.round(rx+27.13+24+i*102.29), Math.round(ry+48+24+j*144)]; }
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
function statesSheet(z){
  const cw=124, ch=104, b=new Buf(cw*6,ch,'grass-b');
  STATES.forEach((st,i)=>{ const ax=i*cw+46, ay=74;
    const lc = st==='done'?'success':((st==='running'||st==='awaiting')?'progress':null);
    if(lc) lightBand(b,ax,ay,st==='done'?32:24,lc);
    withContour(b,ax,ay,(t,tx,ty)=>drawState(t,tx,ty,st), lc?K(lc):null);
    if(st==='failed') smoke(b,ax,ay);
    drawBadge(b,ax+24,ay-40,st);
    drawChar(b,ax+52,ay+12,0,2); });
  return z===1? b : scale(b,z);
}
files.push(statesSheet(4).save('kimi-states-x4.png'));

const panoOpt={ ox:0, oy:0, W:3200, H:2400, worldW:3200, worldH:2400, regions, buildings:panoBuildings, chars:panoChars, lod:'low' };
const pano=scene(panoOpt);
const panoScreen=scale(pano,0.3); lowBadges(panoScreen,panoOpt,0.3);
files.push(panoScreen.save('kimi-panorama-zoom0.3.png'));
files.push(tint(panoScreen,gray).save('kimi-panorama-gray.png'));
files.push(tint(panoScreen,deutan).save('kimi-panorama-deutan.png'));

const detailRegions=[ {id:9, x:400, y:300, w:REGION_W, h:REGION_H, cleared:false} ];
const detailBuildings=[ B(detailRegions[0],0,0,'queued'), B(detailRegions[0],1,0,'running'), B(detailRegions[0],2,0,'awaiting'),
  B(detailRegions[0],3,0,'done'), B(detailRegions[0],0,1,'failed'), B(detailRegions[0],2,1,'cancelled') ];
const detailChars=[ {x:detailRegions[0].x+160,y:detailRegions[0].y+250,row:0,col:2}, {x:detailRegions[0].x+300,y:detailRegions[0].y+260,row:1,col:2} ];
const s=scene({ ox:340, oy:260, W:800, H:560, worldW:3200, worldH:2400, regions:detailRegions, buildings:detailBuildings, chars:detailChars, lod:'detail' });
files.push(s.save('kimi-detail-zoom1.0.png'));

const narrowRegions=[ {id:5, x:600, y:800, w:REGION_W, h:REGION_H, cleared:true} ];
const narrowB=[ B(narrowRegions[0],0,0,'running'), B(narrowRegions[0],1,0,'awaiting'), B(narrowRegions[0],2,0,'done'), B(narrowRegions[0],3,0,'failed'), B(narrowRegions[0],0,1,'queued'), B(narrowRegions[0],2,1,'cancelled') ];
const nOpt={ ox:400, oy:700, W:948, H:2180, worldW:3200, worldH:2400, regions:narrowRegions, buildings:narrowB, chars:[{x:820,y:1100,row:0,col:2}], lod:'low' };
const nw=scene(nOpt);
const nScreen=scale(nw,0.25); lowBadges(nScreen,nOpt,0.25);
const narrow=new Buf(640,900,'#161b23');
narrow.rect(0,0,640,39,hex('#0b1114')); narrow.rect(0,39,179,900-39,hex('#161b23')); narrow.rect(640-192,39,192,900-39,hex('#161b23')); narrow.rect(179,900-300,640-179-192,300,hex('#161b23'));
const bx=179+16, by=39+16;
for(let y=0;y<nScreen.h;y++) for(let x=0;x<nScreen.w;x++){ const i=(y*nScreen.w+x)*4; narrow.blend(bx+x,by+y,[nScreen.d[i],nScreen.d[i+1],nScreen.d[i+2]]); }
files.push(narrow.save('kimi-narrow-640x900.png'));

const vRegions=[ {id:7, x:60, y:150, w:REGION_W, h:REGION_H, cleared:false} ];
const vB=[ B(vRegions[0],0,0,'failed'), B(vRegions[0],1,0,'queued'), B(vRegions[0],2,0,'done') ];
const vOver=scene({ ox:0, oy:100, W:700, H:500, worldW:3200, worldH:2400, regions:vRegions, buildings:vB, chars:[{x:300,y:420,row:0,col:2}], lod:'detail', vignette:'over' });
files.push(vOver.save('kimi-vignette-over.png'));

console.log(JSON.stringify({files:files},null,1));
