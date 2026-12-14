#!/usr/bin/env node
/**
 * 窄屏左栏高度约束 · A/B 合并（mission_1796754020384_1 / R2 返修）。
 *
 * 读 capture/nr-capture-before.json 与 capture/nr-capture-after.json，
 * 写 ab-capture.json（父会话评审入口：机器事实 + failures）+ 生成 A/B 拼图。
 *
 * 事实口径（都在真浏览器里量出来的，不是推断）：
 *   - .hud-rail-left 的 clientHeight / scrollHeight / 可滚余量 / 盒底；
 *   - 「派发 / 取消」中心点的**合成树命中**（document.elementFromPoint 逐层下钻 shadowRoot）；
 *   - 看板首行的矩形与命中；
 *   - .hud-mission-slot 自己的可滚余量（窄屏修后，栏内多余高度落在这里）。
 *
 * 用法：node nr-merge.mjs <capture-dir> <out-dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CAP = process.argv[2] ?? path.join(HERE, 'capture');
const OUT = process.argv[3] ?? HERE;
const read = (name) => JSON.parse(fs.readFileSync(path.join(CAP, name), 'utf8'));
const before = read('nr-capture-before.json');
const after = read('nr-capture-after.json');

const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); };

const state = (rep, lens, name) => rep.lenses?.[lens]?.states?.[name] ?? null;
const railOf = (s) => s?.rail ?? null;

/** 一个状态的事实摘要（进 ab-capture.json）。 */
const fact = (s) => ({
  rail: s ? {
    clientHeight: railOf(s).clientHeight,
    scrollHeight: railOf(s).scrollHeight,
    maxScroll: railOf(s).maxScroll,
    overflowY: railOf(s).overflowY,
    position: railOf(s).position,
    boxBottom: s.railBox?.bottom ?? null,
    boxHeight: s.railBox?.height ?? null,
  } : null,
  slot: s?.slot ? { clientHeight: s.slot.clientHeight, scrollHeight: s.slot.scrollHeight, maxScroll: s.slot.maxScroll } : null,
  root: s?.root ? { clientHeight: s.root.clientHeight, scrollHeight: s.root.scrollHeight, maxScroll: s.root.maxScroll } : null,
  document: s?.document ?? null,
  submit: s?.submit ? { hit: s.submit.hit, inViewport: s.submit.inViewport, clipped: s.submit.clipped, rect: s.submit.rect, visibleRect: s.submit.visibleRect, hitEl: s.submit.hitEl } : null,
  cancel: s?.cancel ? { hit: s.cancel.hit, inViewport: s.cancel.inViewport, clipped: s.cancel.clipped, rect: s.cancel.rect, visibleRect: s.cancel.visibleRect, hitEl: s.cancel.hitEl } : null,
  boardRow: s?.boardRow ? { hit: s.boardRow.hit, inViewport: s.boardRow.inViewport, clipped: s.boardRow.clipped, rect: s.boardRow.rect, visibleRect: s.boardRow.visibleRect, hitEl: s.boardRow.hitEl, kind: s.boardRowKind ?? null } : null,
});

const LENSES = ['wide', 'narrow'];
const STATES = ['detail', 'formOpen', 'pipeline', 'scrolled', 'boardScrolled', 'boardInView'];

const frames = {};
for (const lens of LENSES) {
  frames[lens] = { a: {}, b: {} };
  for (const st of STATES) {
    frames[lens].a[st] = fact(state(before, lens, st));
    frames[lens].b[st] = fact(state(after, lens, st));
  }
}

// —— 取证自身的失败项（页面报错 / 状态缺失 / 门禁读数缺失）——
for (const [label, rep] of [['A', before], ['B', after]]) {
  for (const lens of LENSES) {
    const errs = (rep.lenses?.[lens]?.errors ?? []).filter((e) => !/404|Failed to load resource/.test(e));
    check(errs.length === 0, `${label} ${lens}：页面报错 ${errs.join(' | ')}`);
    for (const st of STATES) {
      check(!!state(rep, lens, st), `${label} ${lens}：缺状态 ${st}`);
    }
  }
}
// 修复口径本身（对照读数钉死，避免"改了就叫修好"）：
{
  const VIEW_H = 1200; // 640×1200
  const bForm = state(before, 'narrow', 'formOpen');
  const aForm = state(after, 'narrow', 'formOpen');
  const bPipe = state(before, 'narrow', 'pipeline');
  const aPipe = state(after, 'narrow', 'pipeline');
  // 窄屏：栏底回到视口内
  check(aForm.railBox.bottom <= VIEW_H, `B narrow/formOpen：栏底 ${aForm.railBox.bottom} 仍在视口外`);
  check(aPipe.railBox.bottom <= VIEW_H, `B narrow/pipeline：栏底 ${aPipe.railBox.bottom} 仍在视口外`);
  // 窄屏：栏内多余高度落到槽位（槽位自己可滚 ⇒ 溢出部分有地方落脚）
  check(aForm.slot.maxScroll > 0, `B narrow/formOpen：槽位没有可滚余量（${aForm.slot.maxScroll}）`);
  check(aPipe.slot.maxScroll > 0, `B narrow/pipeline：槽位没有可滚余量（${aPipe.slot.maxScroll}）`);
  // 修前确实越界（基线事实，A 侧要有差才说明这轮修的是它）
  check(bForm.railBox.bottom > VIEW_H, `A narrow/formOpen：基线栏底 ${bForm.railBox.bottom} 没越界（没有可比差异）`);
  check(bPipe.railBox.bottom > VIEW_H, `A narrow/pipeline：基线栏底 ${bPipe.railBox.bottom} 没越界（没有可比差异）`);
  // 修前：栏本身没有滚动余量（内容溢出栏盒后无处可滚）
  check(bForm.rail.maxScroll === 0, `A narrow/formOpen：基线栏可滚余量 ${bForm.rail.maxScroll}（不是"溢出去就没地方滚"）`);
  // 派发/取消：窄屏两态都必须命中（修后）
  for (const st of ['formOpen', 'pipeline', 'scrolled']) {
    const s = state(after, 'narrow', st);
    check(s.submit.hit === true, `B narrow/${st}：派发未命中（hit=${s.submit.hit}）`);
    check(s.cancel.hit === true, `B narrow/${st}：取消未命中（hit=${s.cancel.hit}）`);
    check(s.submit.inViewport === true, `B narrow/${st}：派发不在视口内`);
  }
  // 看板首行：滚进槽位可视区后必须可见且命中（修后窄屏）
  {
    const s = state(after, 'narrow', 'boardInView');
    check(s.boardRow !== null, `B narrow/boardInView：没有看板首行`);
    if (s.boardRow) {
      check(s.boardRow.inViewport === true, `B narrow/boardInView：看板首行不在视口内`);
      check(s.boardRow.hit === true, `B narrow/boardInView：看板首行未命中（hit=${s.boardRow.hit}）`);
    }
  }
  // 宽屏回归：栏高 / 内容高 / 命中在修前修后完全一致
  for (const st of STATES) {
    const a = state(before, 'wide', st);
    const b = state(after, 'wide', st);
    check(a.rail.clientHeight === b.rail.clientHeight, `wide/${st}：栏高变了（${a.rail.clientHeight} → ${b.rail.clientHeight}）`);
    check(a.rail.scrollHeight === b.rail.scrollHeight, `wide/${st}：栏内容高变了（${a.rail.scrollHeight} → ${b.rail.scrollHeight}）`);
    check(a.rail.boxBottom === b.rail.boxBottom, `wide/${st}：栏底变了（${a.rail.boxBottom} → ${b.rail.boxBottom}）`);
    check(a.submit?.hit === b.submit?.hit, `wide/${st}：派发命中状态变了（${a.submit?.hit} → ${b.submit?.hit}）`);
    check(a.boardRow?.hit === b.boardRow?.hit, `wide/${st}：看板首行命中状态变了（${a.boardRow?.hit} → ${b.boardRow?.hit}）`);
  }
}

const evidence = {
  mission: 'mission_1796754020384_1',
  startedAt: before.capturedAt,
  finishedAt: after.capturedAt,
  labels: ['a-baseline', 'b-candidate'],
  notes: [
    'A = 基线（77f32a95，窄屏 @container 段把 .hud-rail-left 一起「放平」：position:static + max-height:none）；',
    'B = 候选（本单 WIP d994ef22 捡回：窄屏给 .hud-rail-left 补 max-height: calc(100% - var(--hud-topbar-h) - var(--srf-mode-strip-h,0px) - 140px) + overflow-y:auto）。',
    '两侧同数据面：同一台真 service（world-sync 7724 + /api/tasks 7724），两台 vite dev（基线 7746 / 候选 7745），同一份探测脚本。',
    '命中判定：document.elementFromPoint → 逐层 shadowRoot.elementFromPoint 下钻，取**最深层**元素；',
    '  它就是目标按钮（或目标的子孙）才记 hit=true —— 上轮探针用 ShadowRoot.elementsFromPoint（不存在）⇒ shadowTop 恒 null ⇒ 结论无效，本轮已修。',
    '命中点取**可见交集**的中心（跨 shadow 边界求裁剪链）：元素被祖先裁掉时，几何中心可能落在裁切线外，',
    '  那不是用户能点的地方（上轮探针正是在这里误判）。clipped=true 表示该行被裁切。',
    '看板首行口径：本实例看板是 0 张任务卡（面板显示「0 条真实任务结果」）⇒ 唯一有数据的行是待办（编组任务）折叠区标题；',
    '  宽屏下它被栏/槽裁出视口（boardRow=NULL，命中点在别处），窄屏修后它在栏内可见，滚进槽位即可命中。',
    '可滚余量（maxScroll）= scrollHeight - clientHeight：窄屏修后，栏内多余高度落进 .hud-mission-slot（它 overflow:auto）⇒ 溢出部分有地方落脚。',
    '已知遗留（本单禁改 src/hud/panels/task-board.ts）：看板内部「列标题」与「待办区」有叠放，',
    '  窄屏 pipeline 态看板首行的命中点落在 span.column-summary 上 —— 属看板自身排版，不是左栏高度引入的。',
  ],
  frames,
  failures,
};
fs.writeFileSync(path.join(OUT, 'ab-capture.json'), JSON.stringify(evidence, null, 2));

// —— 拼图：640 × 两种表单 × 修前/修后（+ 底部裁切对照）——
const CAP4 = (label, lens, st) => path.join(CAP, `${label}-${lens}-${st}.png`);
try {
  execFileSync('montage', [
    '-label', 'A 修前 · 单任务表单', CAP4('before', 'narrow', 'formOpen'),
    '-label', 'B 修后 · 单任务表单', CAP4('after', 'narrow', 'formOpen'),
    '-label', 'A 修前 · 自定义流水线', CAP4('before', 'narrow', 'pipeline'),
    '-label', 'B 修后 · 自定义流水线', CAP4('after', 'narrow', 'pipeline'),
    '-tile', '2x2', '-geometry', '640x1200+8+8', '-background', '#111318', '-fill', '#e8ecf4', '-pointsize', '22',
    path.join(OUT, 'ab-narrow-rail.png'),
  ], { stdio: 'inherit' });
  // 底部 320px 裁切：看栏底落在视口内还是被切掉
  execFileSync('montage', [
    '-label', 'A 修前 · 底部 320px', path.join(CAP, 'before-narrow-pipeline.png'),
    '-label', 'B 修后 · 底部 320px', path.join(CAP, 'after-narrow-pipeline.png'),
    '-tile', '2x1', '-geometry', '640x320+8+8', '-background', '#111318', '-fill', '#e8ecf4', '-pointsize', '22',
    path.join(OUT, 'ab-narrow-rail-bottom.png'),
  ], { stdio: 'inherit' });
} catch (err) {
  failures.push(`拼图生成失败：${String(err).slice(0, 200)}`);
  fs.writeFileSync(path.join(OUT, 'ab-capture.json'), JSON.stringify(evidence, null, 2));
}

console.log(`failures=${failures.length}`, failures);
if (failures.length) process.exitCode = 1;
