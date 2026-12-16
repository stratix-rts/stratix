/**
 * 一次性诊断脚本（spike 内部）：验证 WebGL2 路径是否真的在光栅化。
 * 问题：初测 lighting/B 每帧 0.06ms —— 921k 像素 × 12 tap 不可能这么快。
 * 本脚本对比 finish() vs readPixels() 同步，并回读像素确认画面非空。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797423972769_19/worktree/node_modules/playwright-core');
const HERE = dirname(fileURLToPath(import.meta.url));

const PAGE = `<!doctype html><html><body><canvas id="c" width="1280" height="720"></canvas><script>
const gl = document.getElementById('c').getContext('webgl2');
const vs = \`#version 300 es
precision highp float; in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }\`;
const fs = \`#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
void main(){ vec3 acc=vec3(0.0); for(int i=0;i<12;i++){ acc+=texture(uTex,vUv).rgb; } o=vec4(acc/12.0,1.0); }\`;
function sh(t,s){const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);
 if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(x));return x;}
const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,vs));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,fs));
gl.linkProgram(p); if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
gl.useProgram(p);
const c2=document.createElement('canvas');c2.width=1280;c2.height=720;const cx=c2.getContext('2d');
cx.fillStyle='#ff8800';cx.fillRect(0,0,1280,720);
const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c2);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
const qb=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,qb);
gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
const ap=gl.getAttribLocation(p,'aPos');gl.enableVertexAttribArray(ap);gl.vertexAttribPointer(ap,2,gl.FLOAT,false,0,0);
gl.viewport(0,0,1280,720);
const out={};
// 变体1：finish()
let t0=performance.now(); for(let i=0;i<10;i++){gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);gl.finish();}
out.finishMs=(performance.now()-t0)/10;
// 变体2：readPixels 强制同步
const px=new Uint8Array(4);
t0=performance.now(); for(let i=0;i<10;i++){gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);}
out.readPixelsMs=(performance.now()-t0)/10;
out.pixel=[...px];
// 变体3：不 finish 不读
t0=performance.now(); for(let i=0;i<10;i++){gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);}
out.noSyncMs=(performance.now()-t0)/10;
// 变体4：readPixels 全屏
t0=performance.now(); for(let i=0;i<5;i++){gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);gl.readPixels(0,0,1280,720,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(1280*720*4));}
out.readFullMs=(performance.now()-t0)/5;
window.__D__=out;
</script></body></html>`;

const server = createServer(async (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__D__);
console.log(await page.evaluate(() => window.__D__));
await browser.close();
server.close();
