import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const out = path.dirname(fileURLToPath(import.meta.url));
const candidateRoot = path.resolve(out, '../../../..');
const baselineRoot = '/home/hotjp/Work/stratix-ab-21004-base';
const baseline = '02f07b01524fbea8bc05375d7cce3239c86b9cdb';
const candidate = process.env.CANDIDATE_HEAD ?? 'autopilot/task-210-04-playback-controls-final';

const fixtureHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1114}#fixture-host{position:absolute;inset:0}#fixture-backdrop{position:absolute;inset:0;display:grid;place-items:center;color:#577078;font:16px monospace}#fixture-evidence{position:fixed;left:12px;bottom:12px;z-index:99999;max-width:min(520px,80vw);max-height:110px;overflow:auto;margin:0;padding:8px 10px;border:1px solid #557078;border-radius:6px;background:rgba(5,12,15,.94);color:#b8d8dc;font:11px/1.45 monospace;white-space:pre-wrap;pointer-events:none}
</style></head><body><div id="fixture-backdrop">RTS 画布 · 同一真实组件 / 同一 DemoTaskReplayData</div><div id="fixture-host"></div><pre id="fixture-evidence">fixture ready</pre>
<script type="module">
import defaultCss from '/src/hud/theme/tokens-default.css?inline';
import { mountDemoPlayback } from '/src/hud/components/demo-mode/demo-playback.ts';
import { installLayerTokens } from '/src/hud/theme/layer-tokens.ts';
import { installMotionTokens } from '/src/hud/theme/motion-tokens.ts';
import { createThemeController } from '/src/hud/theme/theme-controller.ts';
import { installVisualTokens } from '/src/hud/theme/visual-tokens.ts';

const themeController=createThemeController({sources:{default:defaultCss,pixel:defaultCss},initial:'default'});
installLayerTokens();installMotionTokens();installVisualTokens();
const baseEntries=[
 {at:1000,kind:'spawn',characterId:'ch_dom',taskId:'task_normal',label:'衡镜接到真实任务',sessionId:'s'},
 {at:2000,kind:'work',characterId:'ch_dom',taskId:'task_normal',label:'执行真实验证命令',sessionId:'s'},
 {at:4000,kind:'done',characterId:'ch_dom',taskId:'task_normal',label:'完成并保存结果信封',sessionId:'s'},
];
const result={taskId:'task_normal',characterId:'ch_dom',instanceId:'wsp_dom',status:'completed',failureCode:null,workspace:{path:'/work/dom',branch:'feat/dom',baseCommit:'a',headCommit:'b',wipCommit:null},changes:{files:[{path:'src/real.ts',added:18,removed:2}],untracked:[]},verification:{command:'npm test',exitCode:0,passed:42,failed:0,skipped:null,logPath:null},artifacts:{reportPath:null,rescueDir:null,diffPath:null,sessionLogPath:null},dependsOn:[],blockedBy:null,segments:[]};
const many=Array.from({length:100},(_,index)=>({at:2500+index,kind:'work',characterId:'ch_dom',taskId:'task_big',label:'真实施工拍 '+index,sessionId:'s'}));
const port={load:async(taskId)=>{
 if(taskId==='failure')throw new Error('真实会话读取失败：结果信封存在，但 session.log 不可读；请检查 service 后重试');
 if(taskId==='long')return {result:{...result,taskId},entries:baseEntries.map(x=>({...x,taskId})),warning:'读取成功，但有一段真实长警告：'+('验证输出包含超长路径与中文说明·'.repeat(18))};
 if(taskId==='big')return {result:{...result,taskId},entries:[baseEntries[0],...many.map(x=>({...x,taskId})),{...baseEntries[2],taskId}]};
 return {result:{...result,taskId},entries:baseEntries.map(x=>({...x,taskId}))};
}};
const host=document.getElementById('fixture-host');const evidence=document.getElementById('fixture-evidence');
let enabled=true;const listeners=new Set();const demo={get enabled(){return enabled},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},set(value){enabled=value;listeners.forEach(fn=>fn(value))}};
let mounted=null;let beats=[];
const renderEvidence=()=>{evidence.textContent=beats.map(b=>'replay.beat '+(b.control??b.kind)+(b.characterId?' · '+b.characterId:'')).join('\\n')||'无 replay.beat';};
const reset=()=>{mounted?.unmount();host.innerHTML='';beats=[];enabled=true;mounted=mountDemoPlayback(host,{demo,port,emitBeat:(beat)=>{beats.push(beat);renderEvidence()},enterInstance:async()=>{},characterName:()=> '衡镜'});renderEvidence();};
const load=async(id)=>await mounted.element.load(id);
const pause=()=>mounted.element.controller?.pause();
const play=()=>mounted.element.controller?.play();
const finish=()=>{pause();const c=mounted.element.controller;c?.seek(c.state.steps.length-1)};
const snapshot=()=>{const e=mounted.element;const root=e.shadowRoot;const controls=root?.querySelector('[data-role="controls"]');const panel=root?.querySelector('.panel');return {status:e.controller?.state.status??null,steps:e.controller?.state.steps.length??0,statusText:root?.querySelector('[data-role="status"]')?.textContent??null,controlsState:controls?.dataset.state??null,controlsHidden:controls?.hidden??null,playLabel:root?.querySelector('[data-role="play"]')?.textContent??null,beats:beats.map(b=>b.control??b.kind),viewport:{width:innerWidth,height:innerHeight},panel:panel?{width:panel.getBoundingClientRect().width,scrollWidth:panel.scrollWidth,clientWidth:panel.clientWidth}:null};};
window.fixture={reset,load,pause,play,finish,snapshot,scenario:async(name)=>{reset();if(name==='empty')return;if(name==='failure'){await load('failure');return}if(name==='playing'){await load('normal');return}if(name==='paused'){await load('normal');pause();return}if(name==='long'){await load('long');pause();return}if(name==='big'){await load('big');pause();return}if(name==='finished'){await load('normal');finish();return}throw new Error('unknown scenario '+name)}};
reset();window.fixtureReady=true;
</script></body></html>`;

async function serve(root,port,cacheName){const server=await createServer({root,configFile:false,cacheDir:path.join(out,cacheName),logLevel:'error',server:{host:'127.0.0.1',port,strictPort:true},plugins:[{name:'demo-playback-fixture',configureServer(vite){vite.middlewares.use((req,res,next)=>{if((req.url??'').split('?')[0]!=='/playback-fixture.html')return next();res.setHeader('Content-Type','text/html; charset=utf-8');res.end(fixtureHtml)})}}]});await server.listen();return server}
const servers=[];const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium'});
const capture={baseline,candidate,fixture:'真实 mountDemoPlayback + 同一 DemoTaskReplayData / 同一交互路径',viewports:{desktop:{width:1440,height:900},narrow:{width:640,height:900}},scenarios:{},errors:{}};
try{
 for(const [side,root,port] of [['A',baselineRoot,7821],['B',candidateRoot,7822]]){
  const server=await serve(root,port,`.vite-${side}`);servers.push(server);const page=await browser.newPage({viewport:capture.viewports.desktop});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(`[${side} pageerror]`,e.message)});page.on('console',msg=>{if(msg.type()==='error')console.error(`[${side} console]`,msg.text())});page.on('requestfailed',req=>console.error(`[${side} requestfailed]`,req.url(),req.failure()?.errorText));
  await page.goto(`http://127.0.0.1:${port}/playback-fixture.html`);
  try{await page.waitForFunction(()=>window.fixtureReady===true,{},{timeout:15000})}catch(error){console.error(`[${side} body]`,await page.locator('body').innerText());throw error}capture.errors[side]=errors;
  for(const [sizeName,viewport] of Object.entries(capture.viewports)){
   await page.setViewportSize(viewport);
   for(const scenario of ['empty','failure','playing','paused','long','big','finished']){
    await page.evaluate(s=>window.fixture.scenario(s),scenario);await page.waitForTimeout(60);
    const name=`${side}-${scenario}-${sizeName}.png`;await page.screenshot({path:path.join(out,name),fullPage:true});
    capture.scenarios[`${scenario}-${sizeName}`]??={};capture.scenarios[`${scenario}-${sizeName}`][side]={file:name,snapshot:await page.evaluate(()=>window.fixture.snapshot())};
   }
  }
  await page.close();
 }
 await writeFile(path.join(out,'capture.json'),JSON.stringify(capture,null,2)+'\n');
}finally{await browser.close();await Promise.all(servers.map(s=>s.close()))}
console.log(`captured ${Object.keys(capture.scenarios).length} A/B scenarios`);
