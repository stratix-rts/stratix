/**
 * 把全局选择集归位（只发一条 HUD 自带的瞬态 unit.select）。
 *
 * why 单独一个脚本：capture5 的还原步骤排在截图之后，那时主线程已被真机事件流压死，
 * evaluate 必然超时（实测「还原选择集失败：evaluate 超时 4000ms」）。本脚本**只做选择**、
 * 且在页面刚起来（主线程还活着）时立刻发，抢在那 0–3.5s 窗口里。
 *
 * 纪律：只读 —— 不立单 / 不取消 / 不确认任何任务，不改网关配置。
 */
import { launchChromium, Cdp, openPage, evaluate } from './cdp.mjs';

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const UNIT_ID = process.argv[3];
if (!UNIT_ID) throw new Error('用法：_restore-selection.mjs <hudUrl> <unitId>');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { proc, port, version } = await launchChromium({ port: Number(process.env.CDP_PORT || 9345) });
const cdp = await Cdp.connect(version.webSocketDebuggerUrl);
const { sessionId } = await openPage(cdp, URL, { width: 1440, height: 900 });

// 等 HUD 起来（主线程还活着的窗口很短，轮询要快）
let ready = false;
for (let i = 0; i < 25; i += 1) {
  await sleep(250);
  try {
    const ok = await evaluate(cdp, sessionId, `(() => !!(window.__srfApp && window.__srfApp.snapshot))()`, { awaitPromise: false });
    if (ok) { ready = true; break; }
  } catch { /* 主线程忙，继续快轮询 */ }
}
if (!ready) { proc.kill('SIGKILL'); throw new Error('HUD 没起来'); }

const before = await evaluate(cdp, sessionId, `(() => {
  const s = window.__srfApp.snapshot();
  return { selection: s.selection, units: (s.units || []).map((u) => ({ id: u.id, name: u.name })) };
})()`, { awaitPromise: false });
const already = (before.selection?.unitIds || []).includes(UNIT_ID);
console.log('采样前选择集：', JSON.stringify(before.selection));
if (already) {
  console.log('已经是目标单位，无需归位');
} else {
  const r = await evaluate(cdp, sessionId, `(() => {
    try {
      window.__srfApp.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(UNIT_ID)}], mode: 'set' });
      return 'ok';
    } catch (e) { return 'fail:' + e.message; }
  })()`, { awaitPromise: false });
  console.log('unit.select →', r);
  await sleep(800);
  const after = await evaluate(cdp, sessionId, `(() => window.__srfApp.snapshot().selection)()`, { awaitPromise: false });
  console.log('归位后选择集：', JSON.stringify(after));
}
cdp.close();
proc.kill('SIGKILL');
console.log('结束');
