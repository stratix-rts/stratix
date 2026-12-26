/**
 * 单测：演示模式渲染预算（唯一事实源）+ 门禁判定（@since v3.5，task_1798279589320_105）。
 *
 * 守什么：
 *   1. **数值锁定** —— 预算每一项都要对得上它的出处（散落的旧硬顶），不许悄悄漂；
 *   2. **一份真相** —— 视觉规格（REPLAY_METRICS）里的同源上限必须引用预算，不是各写一份；
 *   3. **判定为真** —— 门禁的「合不合格」逻辑是真的（不是恒真 / 恒假）；
 *   4. **脚本不自带死数** —— 阈值只住在事实源里，门禁脚本不许抄一份。
 *
 * why 第 4 条读的是 **patch 文件**而不是脚本本体：
 *   R2 的交付形态变了 —— world 仓一律只读，世界侧的门禁脚本以
 *   reports/weak-model/m1a-r2-world-gate.patch 的形态交付（worker 通道对 world 仓
 *   write/bash 被本地权限门禁整拦，见战报 §根因一）。
 *   纪律本身没变：门禁脚本里的阈值仍然只能来自事实源 ⇒ 断言对象换成「补丁落地后的脚本」。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  DEMO_AVATAR_SLOT_GRID,
  DEMO_RENDER_BUDGET,
  evaluateFrameBudget,
  summarizeFrameTimes,
  usableFrameTimes,
} from '../demo-render-budget';
import { REPLAY_METRICS } from '../visual-spec';

/** 仓根（本文件在 <仓根>/src/core/theme/__tests__/ 下 ⇒ 上溯四级）。 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

/** 门禁脚本的世界侧交付物（patch 形态）。 */
const WORLD_GATE_PATCH = path.join(REPO_ROOT, 'reports/weak-model/m1a-r2-world-gate.patch');

/** 造一批等长帧间隔。 */
const frames = (count: number, ms: number): number[] => Array.from({ length: count }, () => ms);

/**
 * 从 patch 里抽出「补丁落地后」的脚本正文（新增行 + 上下文行；去掉被删的行与 hunk 头）。
 * why 要重建：hunk 头里带行号（如 @@ -306,18 +360,40 @@），
 *   直接对 patch 全文 grep 数字会把**行号**当成阈值字面量 ⇒ 误判。
 */
function patchedScriptBody(patchText: string): string {
  const body: string[] = [];
  let inTarget = false;
  for (const line of patchText.split('\n')) {
    if (line.startsWith('diff --git')) {
      inTarget = line.includes('scripts/demo-mode-m0-evidence.mjs');
      continue;
    }
    if (!inTarget) continue;
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('@@')) continue;
    if (line.startsWith('index ') || line.startsWith('new file mode')) continue;
    if (line.startsWith('+') || line.startsWith(' ')) body.push(line.slice(1));
  }
  return body.join('\n');
}

describe('演示模式渲染预算 · 唯一事实源', () => {
  test('每一项都与它的出处同值（数值锁定）', () => {
    // 出处：w:src/hud/components/demo-mode/demo-task-replay.ts:94 MAX_DEMO_PROCESS_STEPS = 24
    expect(DEMO_RENDER_BUDGET.maxReplayBeats).toBe(24);
    // 出处：src/core/theme/visual-spec.ts:1004 REPLAY_METRICS.maxEntries = 600
    expect(DEMO_RENDER_BUDGET.maxEventEntries).toBe(600);
    // 出处：w:src/world/objects/replay-board.ts:17「48 个格子，48 个角色以内不会挤爆」
    expect(DEMO_RENDER_BUDGET.maxOnStageAvatars).toBe(48);
    expect(DEMO_AVATAR_SLOT_GRID.columns * DEMO_AVATAR_SLOT_GRID.rows).toBe(48);
    // 出处：w:src/hud/components/demo-mode/demo-replay-controller.ts:2「一个计时器」
    expect(DEMO_RENDER_BUDGET.timerCount).toBe(1);
    // 出处：src/core/theme/visual-spec.ts:992 bubbleEveryN = 2（频率减半）
    expect(DEMO_RENDER_BUDGET.bubbleEveryN).toBe(2);
    // 出处：主仓盘点报告 §3.3（:239）目标 16.7ms / 降级线 33ms + NORTH-STAR.md:291
    expect(DEMO_RENDER_BUDGET.frameTimeTargetMs).toBe(16.7);
    expect(DEMO_RENDER_BUDGET.frameTimeDegradeMs).toBe(33);
    // 推导：连续 2 帧超 33ms ⇒ 卡顿 ≥ 66ms = w:src/world/scenes/spike/lod/lod-main.ts:43
    expect(DEMO_RENDER_BUDGET.consecutiveDropLimit).toBe(2);
    expect(DEMO_RENDER_BUDGET.consecutiveDropLimit * DEMO_RENDER_BUDGET.frameTimeDegradeMs).toBe(66);
  });

  test('预算对象被冻结（运行时改不动）', () => {
    expect(Object.isFrozen(DEMO_RENDER_BUDGET)).toBe(true);
    expect(Object.isFrozen(DEMO_AVATAR_SLOT_GRID)).toBe(true);
  });

  test('视觉规格里的同源上限引用预算（不是两份数）', () => {
    expect(REPLAY_METRICS.bubbleEveryN).toBe(DEMO_RENDER_BUDGET.bubbleEveryN);
    expect(REPLAY_METRICS.maxEntries).toBe(DEMO_RENDER_BUDGET.maxEventEntries);
    expect(REPLAY_METRICS.slotGrid.columns).toBe(DEMO_AVATAR_SLOT_GRID.columns);
    expect(REPLAY_METRICS.slotGrid.rows).toBe(DEMO_AVATAR_SLOT_GRID.rows);
    // why 还要断言**同一个对象**：只比值的话，「抄一份一样的死数」也能过（值恰好相等）
    //   ⇒ 那正是「一处改、处处不改」的老毛病。引用必须落到**同一个冻结对象**上。
    expect(REPLAY_METRICS.slotGrid).toBe(DEMO_AVATAR_SLOT_GRID);
  });

  test('视觉规格里不再自己写一份同源死数（源码级）', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'src/core/theme/visual-spec.ts'), 'utf8');
    // 真的从事实源取值。
    expect(source).toContain("from './demo-render-budget'");
    expect(source).toContain('bubbleEveryN: DEMO_RENDER_BUDGET.bubbleEveryN');
    expect(source).toContain('maxEntries: DEMO_RENDER_BUDGET.maxEventEntries');
    expect(source).toContain('slotGrid: DEMO_AVATAR_SLOT_GRID');
    // 旧的两份死数不许还在（这两条正是首轮的写法）。
    expect(source).not.toContain('bubbleEveryN: 2,');
    expect(source).not.toContain('maxEntries: 600,');
    expect(source).not.toContain('slotGrid: Object.freeze(');
  });
});

describe('帧时间统计口径', () => {
  test('剔掉第一帧与不可用样本（≤0 / 非有限）', () => {
    const usable = usableFrameTimes([0, 16, Number.NaN, 18, -1, 20]);
    // 先剔不可用样本（0 / NaN / 负数），再丢第一帧（首帧量的是启动等待，不是帧间隔）。
    expect(usable).toEqual([18, 20]);
  });

  test('p95 取排序后第 floor(n×0.95) 个，末位兜底', () => {
    const summary = summarizeFrameTimes(frames(100, 16.7));
    expect(summary.samples).toBe(99);
    expect(summary.p95FrameMs).toBe(16.7);
    expect(summary.meanFrameMs).toBe(16.7);
  });
});

describe('门禁判定 evaluateFrameBudget', () => {
  test('合格：健康样本 ⇒ ok 且未降级', () => {
    const verdict = evaluateFrameBudget(frames(120, 16.7));
    expect(verdict.ok).toBe(true);
    expect(verdict.degraded).toBe(false);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.samples).toBe(119);
  });

  test('降级：p95 落在目标档与降级线之间 ⇒ 记降级但仍算合格', () => {
    const verdict = evaluateFrameBudget(frames(120, 25));
    expect(verdict.ok).toBe(true);
    expect(verdict.degraded).toBe(true);
    expect(verdict.p95FrameMs).toBe(25);
    expect(verdict.reasons.join()).toContain('超目标档');
  });

  test('超标：p95 超降级线 ⇒ 不合格，原因里带实测值 / 阈值 / 采样数', () => {
    // 快慢交替 ⇒ 没有任何连续超阈（把两条规则分开验）
    const alternating = Array.from({ length: 40 }, (_unused, index) => (index % 2 === 0 ? 20 : 60));
    const verdict = evaluateFrameBudget(alternating);
    expect(verdict.ok).toBe(false);
    expect(verdict.maxConsecutiveOverDegrade).toBe(1);
    expect(verdict.p95FrameMs).toBeGreaterThan(DEMO_RENDER_BUDGET.frameTimeDegradeMs);
    const reason = verdict.reasons.join();
    expect(reason).toContain('p95 帧时间');
    expect(reason).toContain('超降级线');
    expect(reason).toContain(`降级线 ${DEMO_RENDER_BUDGET.frameTimeDegradeMs}ms`);
    expect(reason).toContain(`采样 ${verdict.samples} 帧`);
  });

  test('超标：连续 N 帧超阈 ⇒ 不合格（哪怕 p95 没被推高）', () => {
    // 40 帧正常 + 连续 2 帧 100ms + 40 帧正常 ⇒ p95 仍是 16.7，但连击够阈值
    const burst = [...frames(40, 16.7), ...frames(2, 100), ...frames(40, 16.7)];
    const verdict = evaluateFrameBudget(burst);
    expect(verdict.p95FrameMs).toBe(16.7);
    expect(verdict.maxConsecutiveOverDegrade).toBe(2);
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons.join()).toContain('在办任务掉帧');
  });

  test('边界：连续掉帧只差一帧 ⇒ 判不了不合格（上限是硬边界）', () => {
    const burst = [...frames(40, 16.7), 100, ...frames(40, 16.7)];
    const verdict = evaluateFrameBudget(burst);
    expect(verdict.maxConsecutiveOverDegrade).toBe(1);
    expect(verdict.ok).toBe(true);
  });

  test('边界：第一帧的启动等待不计入连续掉帧（它不是帧间隔）', () => {
    const samples = [500, 500, ...frames(60, 16.7)];
    const verdict = evaluateFrameBudget(samples);
    expect(verdict.maxConsecutiveOverDegrade).toBe(1);
    expect(verdict.ok).toBe(true);
  });

  test('边界：p95 恰好等于降级线 ⇒ 合格（严格大于才判不合格）', () => {
    const verdict = evaluateFrameBudget(frames(40, 33));
    expect(verdict.p95FrameMs).toBe(33);
    expect(verdict.ok).toBe(true);
    expect(verdict.degraded).toBe(true);
  });

  test('边界：p95 恰好等于目标档 ⇒ 不记降级（严格大于才记）', () => {
    const verdict = evaluateFrameBudget(frames(40, 16.7));
    expect(verdict.p95FrameMs).toBe(16.7);
    expect(verdict.degraded).toBe(false);
    expect(verdict.ok).toBe(true);
  });

  test('边界采样数：没有可用样本 ⇒ 不合格（无证据不判通过）', () => {
    const verdict = evaluateFrameBudget([]);
    expect(verdict.ok).toBe(false);
    expect(verdict.samples).toBe(0);
    expect(verdict.degraded).toBe(false);
    expect(verdict.reasons.join()).toContain('无证据不判通过');
  });

  test('边界采样数：只有一条原始样本 ⇒ 剔掉首帧后剩 0 条 ⇒ 不合格', () => {
    const verdict = evaluateFrameBudget([16.7]);
    expect(verdict.samples).toBe(0);
    expect(verdict.ok).toBe(false);
  });

  test('边界采样数：两条原始样本 ⇒ 剩 1 条可用样本 ⇒ 判得出结论', () => {
    const verdict = evaluateFrameBudget([16.7, 16.7]);
    expect(verdict.samples).toBe(1);
    expect(verdict.p95FrameMs).toBe(16.7);
    expect(verdict.ok).toBe(true);
  });

  test('判定是纯函数（同一批样本两次结论相同）', () => {
    const samples = frames(30, 50);
    expect(evaluateFrameBudget(samples)).toEqual(evaluateFrameBudget(samples));
  });

  test('判定接受别的预算实例（阈值可注入，但默认恒为事实源那份）', () => {
    const lenient = { ...DEMO_RENDER_BUDGET, frameTimeDegradeMs: 100, consecutiveDropLimit: 5 };
    const samples = frames(40, 60);
    expect(evaluateFrameBudget(samples).ok).toBe(false);
    expect(evaluateFrameBudget(samples, lenient).ok).toBe(true);
    // 默认参数必须就是那份事实源（不是某次调用传进来的替身）。
    expect(evaluateFrameBudget(samples).degradeMs).toBe(DEMO_RENDER_BUDGET.frameTimeDegradeMs);
  });
});

describe('门禁脚本不许自带死数（阈值只住在事实源里）', () => {
  test('世界侧门禁补丁存在，且改的是 world 仓的门禁脚本', () => {
    expect(fs.existsSync(WORLD_GATE_PATCH)).toBe(true);
    const patch = fs.readFileSync(WORLD_GATE_PATCH, 'utf8');
    expect(patch).toContain('scripts/demo-mode-m0-evidence.mjs');
  });

  test('补丁落地后的脚本从事实源取阈值，且不出现 16.7 / 33 这两个阈值字面量', () => {
    const patch = fs.readFileSync(WORLD_GATE_PATCH, 'utf8');
    const script = patchedScriptBody(patch);
    expect(script.length).toBeGreaterThan(0);
    // 动态 import 叶子模块（带 .ts 后缀 ⇒ Node ≥22.6 的类型擦除认它）。
    expect(script).toContain('demo-render-budget.ts');
    expect(script).toContain('evaluateFrameBudget');
    // 阈值不许抄一份进脚本。
    expect(script).not.toMatch(/\b16\.7\b/);
    expect(script).not.toMatch(/\b33\b/);
  });
});
