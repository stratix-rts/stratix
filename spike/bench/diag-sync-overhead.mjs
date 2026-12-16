/**
 * 诊断：为什么 stacking 里 canvas2d(A) 31ms 比 PixiJS(WebGL, B) 86ms 快？
 *
 * 假设：本机无 GPU，canvas2d 走 Skia 软件光栅（本来就是 CPU 侧），
 *       WebGL 走 SwiftShader + 每帧 readPixels 同步 ⇒ 每次同步都要把整帧搬回 CPU，
 *       且 SwiftShader 的纹理采样/混合比 Skia 的 blit 慢。
 * 本脚本对同一份 stacking 工作负载，量「不同步」与「同步」两种口径的耗时，
 * 把「提交开销」与「同步/搬运开销」拆开 ⇒ 报告里据此说明 B 档数字的偏置方向。
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797423972769_19/worktree/node_modules/playwright-core');
const HERE = dirname(fileURLToPath(import.meta.url));
const SPIKE = join(HERE, '..');

const PAGE = `<!doctype html><html><body><div id=host></div><script type="module">
import { Application, Rectangle, Sprite, Texture } from '/vendor/pixi.mjs';
const SLICE=64,B=50,L=30,W=1280,H=720;
const atlas=document.createElement('canvas');atlas.width=B*SLICE;atlas.height=L*SLICE;
{const x=atlas.getContext('2d');let s=1337;const rnd=()=>{s=(s*1103515245+12345)&0x7fffffff;return s/0x7fffffff;};
 for(let b=0;b<B;b++)for(let l=0;l<L;l++){const h=18+rnd()*40,sh=40+rnd()*60;
  x.fillStyle='hsl('+h+',45%,'+sh+'%)';x.fillRect(b*SLICE,l*SLICE,SLICE,SLICE);}}
const out={};
function stats(a){const s=[...a].sort((x,y)=>x-y);return {avg:+(a.reduce((p,c)=>p+c,0)/a.length).toFixed(2),p95:+s[Math.floor(s.length*0.95)].toFixed(2)};}

// ── canvas2d：1500 次 drawImage
{
 const cv=document.createElement('canvas');cv.width=W;cv.height=H;document.getElementById('host').appendChild(cv);
 const ctx=cv.getContext('2d',{alpha:false});
 const noSync=[],withSync=[];
 for(let f=0;f<40;f++){
  const t0=performance.now();
  ctx.fillStyle='#101018';ctx.fillRect(0,0,W,H);
  for(let b=0;b<B;b++)for(let l=0;l<L;l++){ctx.drawImage(atlas,b*SLICE,l*SLICE,SLICE,SLICE,(b%10)*(W/10)+40-SLICE/2,Math.floor(b/10)*(H/10)+120-l*3,SLICE,SLICE);}
  const t1=performance.now();
  ctx.getImageData(0,0,1,1);
  const t2=performance.now();
  if(f>=5){noSync.push(t1-t0);withSync.push(t2-t0);}
 }
 out.canvas2d={noSync:stats(noSync),withSync:stats(withSync)};
}

// ── PixiJS WebGL：1500 sprite，同一图集不同帧
{
 const app=new Application();
 await app.init({width:W,height:H,backgroundColor:0x101018,antialias:false,resolution:1,preference:'webgl'});
 document.getElementById('host').appendChild(app.canvas);
 const gl=app.renderer.gl;
 const base=Texture.from(atlas);
 const sps=[];
 for(let b=0;b<B;b++)for(let l=0;l<L;l++){
  const sp=new Sprite(new Texture({source:base.source,frame:new Rectangle(b*SLICE,l*SLICE,SLICE,SLICE)}));
  sp.anchor.set(0.5,1);
  sp.x=(b%10)*(W/10)+40; sp.y=Math.floor(b/10)*(H/10)+120-l*3; sp.zIndex=sp.y;
  app.stage.addChild(sp); sps.push(sp);
 }
 app.stage.sortableChildren=true;
 const px=new Uint8Array(4);
 const noSync=[],withSync=[];
 for(let f=0;f<40;f++){
  const t0=performance.now();
  app.renderer.render(app.stage);
  const t1=performance.now();
  gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
  const t2=performance.now();
  if(f>=5){noSync.push(t1-t0);withSync.push(t2-t0);}
 }
 out.pixiWebGL={noSync:stats(noSync),withSync:stats(withSync)};
}
window.__D__=out;
</script></body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  const file = url.pathname === '/vendor/pixi.mjs'
    ? join(SPIKE, 'node_modules', 'pixi.js', 'dist', 'pixi.mjs')
    : join(HERE, 'pages', url.pathname);
  try {
    const body = await readFile(file);
    const ctype = file.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8';
    res.writeHead(200, { 'content-type': ctype });
    res.end(body);
  } catch (e) {
    res.writeHead(404); res.end(String(e.message));
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => window.__D__, null, { timeout: 180000 });
console.log(await page.evaluate(() => window.__D__));
await browser.close();
server.close();
