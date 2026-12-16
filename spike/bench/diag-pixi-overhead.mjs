/**
 * 诊断：stacking/B 里 PixiJS 86ms 的成本归属（是 CPU 侧开销还是光栅化）。
 * 拆三段计时：① 逐 sprite 更新 x  ② renderer.render（含排序+批缓冲写） ③ 光栅化同步。
 * 再跑一档「关掉 sortableChildren」对照，量深度排序的占比。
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
const SLICE=64, B=50, L=30, W=1280, H=720;
function buildAtlas(){
  const c=document.createElement('canvas'); c.width=B*SLICE; c.height=L*SLICE;
  const x=c.getContext('2d'); let s=1337; const rnd=()=>{s=(s*1103515245+12345)&0x7fffffff;return s/0x7fffffff;};
  for(let b=0;b<B;b++)for(let l=0;l<L;l++){const h=18+rnd()*40,sh=40+rnd()*60;
    x.fillStyle='hsl('+h+',45%,'+sh+'%)'; x.fillRect(b*SLICE,l*SLICE,SLICE,SLICE);}
  return c;
}
const app=new Application();
await app.init({width:W,height:H,backgroundColor:0x101018,antialias:false,resolution:1,preference:'webgl'});
document.getElementById('host').appendChild(app.canvas);
const gl=app.renderer.gl;
const base=Texture.from(buildAtlas());
const sprites=[];
let s2=20251216; const rnd=()=>{s2=(s2*1103515245+12345)&0x7fffffff;return s2/0x7fffffff;};
for(let b=0;b<B;b++){const gx=(b%10)*(W/10)+40, gy=Math.floor(b/10)*(H/10)+120;
 for(let l=0;l<L;l++){
  const sp=new Sprite(new Texture({source:base.source, frame:new Rectangle(b*SLICE,l*SLICE,SLICE,SLICE)}));
  sp.anchor.set(0.5,1); const bx=gx+rnd()*8, by=gy-l*3;
  sp.x=bx; sp.y=by; sp.zIndex=by; sp.__bx=bx; sp.__sway=0.2+rnd()*0.6; sp.__layer=l;
  app.stage.addChild(sp); sprites.push(sp);
 }}
const px=new Uint8Array(4);
function bench(label, sortable){
  app.stage.sortableChildren=sortable;
  const acc={update:0,render:0,sync:0,frames:0};
  for(let f=0;f<40;f++){
    const t0=performance.now();
    for(const sp of sprites){ sp.x=sp.__bx+Math.sin(f*0.1+sp.__sway*6+sp.__layer*0.05)*(1+sp.__layer*0.35); }
    const t1=performance.now();
    app.renderer.render(app.stage);
    const t2=performance.now();
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
    const t3=performance.now();
    if(f>=5){ acc.update+=t1-t0; acc.render+=t2-t1; acc.sync+=t3-t2; acc.frames++; }
  }
  return {label, updateMs:+(acc.update/acc.frames).toFixed(2), renderMs:+(acc.render/acc.frames).toFixed(2), syncMs:+(acc.sync/acc.frames).toFixed(2)};
}
const out=[bench('sortableChildren=true', true), bench('sortableChildren=false', false)];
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
page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack));
page.on('console', (m) => console.log('CONSOLE', m.type(), m.text()));
page.on('requestfailed', (r) => console.log('REQFAIL', r.url(), r.failure()?.errorText));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => window.__D__, null, { timeout: 120000 });
console.log(await page.evaluate(() => window.__D__));
await browser.close();
server.close();
