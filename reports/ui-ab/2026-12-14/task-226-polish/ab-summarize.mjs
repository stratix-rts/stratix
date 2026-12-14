#!/usr/bin/env node
/**
 * A/B 取证汇总（task_1797214550031_62）：把两侧的原始事实 JSON 汇成 ab-capture.json
 * （含逐条检查项的「修前 → 修后」与 failures）。
 *
 * why 要这一层：原始事实 JSON 是「量到什么」，本文件是「按规格的哪一条判、判过没过」——
 *   父会话复核时对着这张表看，不用自己去两份 JSON 里翻。
 *
 * 用法：node ab-summarize.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.dirname(new URL(import.meta.url).pathname);
const CAPTURE = path.join(DIR, 'capture');
const a = JSON.parse(fs.readFileSync(path.join(CAPTURE, 'a', 'facts-a.json'), 'utf8'));
const b = JSON.parse(fs.readFileSync(path.join(CAPTURE, 'b', 'facts-b.json'), 'utf8'));

const LENSES = ['1440x900', '640x1200'];
const failures = [];

/** 一条检查：修前值 / 修后值 / 判据 / 结论。 */
function check(name, spec, before, after, pass) {
  if (!pass) failures.push(name);
  return { name, spec, before, after, pass };
}

const checks = [];
for (const lens of LENSES) {
  const A = a.lenses[lens];
  const B = b.lenses[lens];
  const spec = lens === '1440x900' ? '桌面 1440×900' : '窄屏 640×1200';

  checks.push(check(
    `${spec} · 「项目」按钮左缘 − 品牌位右缘 ≤ 24px`,
    'SPEC 1（按钮归位到品牌位右侧）',
    A.open?.toggleGapPx,
    B.open?.toggleGapPx,
    typeof B.open?.toggleGapPx === 'number' && B.open.toggleGapPx <= 24,
  ));
  checks.push(check(
    `${spec} · 顶栏元素顺序（品牌位 →「项目」→ 任务 → 胶囊 → 角色 → ⋯）`,
    '设计规格 §1.4 / §3.2',
    JSON.stringify(A.open?.topbarItems),
    JSON.stringify(B.open?.topbarItems),
    JSON.stringify(B.open?.topbarItems) === JSON.stringify(['brand', 'projects', 'task', 'capsule', 'create-character', 'overflow']),
  ));
  checks.push(check(
    `${spec} · 焦点顺序（品牌位 →「项目」→ 搜索框 → 胶囊 → 角色 → ⋯）`,
    '设计规格 §3.2 焦点顺序表',
    JSON.stringify(A.open?.focusOrder?.map((f) => f.host)),
    JSON.stringify(B.open?.focusOrder?.map((f) => f.host)),
    JSON.stringify(B.open?.focusOrder?.map((f) => f.host)) === JSON.stringify(['return-atlas', 'project-drawer-toggle', 'focus-search-input', 'create-character', 'overflow']),
  ));
  checks.push(check(
    `${spec} · 搜索框宽度 ≥ 180px`,
    'SPEC 1（窄屏第 1 行搜索框宽度）',
    A.open?.searchWidth?.width,
    B.open?.searchWidth?.width,
    typeof B.open?.searchWidth?.width === 'number' && B.open.searchWidth.width >= 180,
  ));
  checks.push(check(
    `${spec} · 遮罩存在且顶边在顶栏之下（不挡顶栏）`,
    'SPEC 3（遮罩在顶栏之下、抽屉之下）',
    A.open?.scrim ? JSON.stringify(A.open.scrim.box) : '无遮罩',
    B.open?.scrim ? JSON.stringify(B.open.scrim.box) : '无遮罩',
    !!B.open?.scrim && B.open.scrim.box.top <= (B.open.drawerHost?.box?.top ?? 0) && B.open.brandHit === 'brand',
  ));
  checks.push(check(
    `${spec} · 残字区像素亮度跨度（文字可辨度）`,
    'SPEC 2（残字修复：修后不再露出）',
    A.residual?.pixels?.spread,
    B.residual?.pixels?.spread,
    typeof B.residual?.pixels?.spread === 'number' && B.residual.pixels.spread < (A.residual?.pixels?.spread ?? 0) / 2,
  ));
  checks.push(check(
    `${spec} · 残字位置命中测试（最上层是谁）`,
    'SPEC 2（残字被遮罩盖住）',
    A.residual?.hitAtGap?.tag,
    B.residual?.hitAtGap?.tag,
    B.residual?.hitAtGap?.tag === 'strat-project-drawer',
  ));
  checks.push(check(
    `${spec} · 面板投影（可辨投影）`,
    'SPEC 3（投影）',
    A.open?.panelShadow,
    B.open?.panelShadow,
    !!B.open?.panelShadow && B.open.panelShadow !== A.open?.panelShadow && B.open.panelShadow.includes('24px'),
  ));
  checks.push(check(
    `${spec} · 点遮罩 = 关闭抽屉`,
    'SPEC 3（点遮罩 = 关闭抽屉）',
    A.scrimClick?.skipped ?? '修前无遮罩',
    JSON.stringify(B.scrimClick),
    B.scrimClick?.hidden === true && B.scrimClick?.ariaExpanded === 'false',
  ));
  checks.push(check(
    `${spec} · 页面错误（pageerror + console error）`,
    '验收：真浏览器页面错误 0',
    JSON.stringify(A.errors),
    JSON.stringify(B.errors),
    B.errors.filter((e) => e.startsWith('pageerror')).length === 0,
  ));
}

const summary = {
  task: 'task_1797214550031_62',
  mission: 'mission_1797213817812_65',
  title: '项目抽屉打磨：「项目」按钮归位品牌位右侧 + 残字/投影/读屏三修',
  capturedAt: { a: a.capturedAt, b: b.capturedAt },
  setup: {
    a: '修前 = 本 worktree 未改动时的代码（基线 03496fea 的 src/hud 部分），同一台 vite（root = 本 worktree，端口 7731）、同一台 service 7724。',
    b: '修后 = 同一 worktree 改完后的代码，同一台 vite、同一台 service —— 两版只差代码，数据 / 视口 / 后端一致。',
    probes: [
      '残字探针：真实后端此刻左栏没有文字（无选中单位 / 无任务），不注入就没有复现条件 ⇒ 往左栏注入一行确定性长文（两侧同样注入）。',
      '窄屏左栏可见性：总览态下 ≤720px 按既有 CSS 规则隐藏左栏（既有产品规则）⇒ 探针把 html[data-rts-overview] 置 false，复现规格描述的「640 窄屏左栏被面板切断」场景（两侧同样处理）。',
    ],
  },
  shots: [
    'ab-1440x900-closed.png',
    'ab-1440x900-open.png',
    'ab-640x1200-closed.png',
    'ab-640x1200-open.png',
  ],
  rawFacts: ['capture/a/facts-a.json', 'capture/b/facts-b.json'],
  checks,
  failures,
};

fs.writeFileSync(path.join(DIR, 'ab-capture.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ checks: checks.length, failures }, null, 2));
for (const c of checks) {
  console.log(`${c.pass ? 'PASS' : 'FAIL'} | ${c.name} | ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`);
}
