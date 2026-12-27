/**
 * 文件职责：**验收环境不可用**（`verification_environment_unavailable`）新分类码的引擎侧单测。
 *
 * 背景（单 A · mission_1798238390079_5 · @since task_1798239073346_14）：
 *   G2 交付门禁跑验收命令的现场天生不齐（`src/{world,hud}` 已物理出树 ⇒ 任何任务 worktree
 *   都没有；dev 回退物化只挂 npm pre-hook ⇒ 裸 `npx jest` 不触发）⇒ 门禁落**判不了**分类码
 *   `verification_environment_unavailable`，**不**落 `verification_failed`。
 *
 * 归因（为什么进 hold 名单而不是连坐名单）：
 *   环境缺料 ⇒ 归因在**车道/环境**，不在「这单做砸了」⇒ 编组任务**不连带 cancel**
 *   （留在原相位，可对同一编组任务重派）—— 与 `workspace_unavailable`（工作区没腾出来）、
 *   `spawn_failed`（CLI 压根没起来）同一类判据。
 *
 * 真机证据（S3 · docs/designs/known-red-baseline.md §2.2）：任务 worktree 里裸
 *   `npx jest tests/asset-pipeline` 三套件 11 例红（TS2307 ×3 / vite「Could not resolve」），
 *   红因与 worker 改动集**零交集** —— 是环境缺口，不是这单做砸了。
 *
 * 本组钉三处各一（词表分支文案 / 前缀反推 / hold 判定）：
 *   ① `taskDeliveryFailureText` 的新分支 ⇒ 人话以「验收环境不齐：」开头（且说清「判不了」）；
 *   ② `taskFailureCode` 按该前缀反推出同一个码（词表 ⇄ 前缀表同一份真相）；
 *   ③ `missionDispositionForTaskFailure` 对该码 ⇒ `hold`（编组不连坐，可重派）。
 */

import {
  CLI_CRASH_FAILURE_CODES,
  GATE_SEMANTIC_FAILURE_CODES,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX,
  missionDispositionForTaskFailure,
  missionHoldNote,
  taskDeliveryFailureText,
  taskFailureCode,
  type TaskDeliveryReview,
} from '@stratix-rts/task-engine';

const ENV_REVIEW: TaskDeliveryReview = {
  status: 'failed',
  failureCode: VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  auditPath: '/tmp/delivery.json',
  audit: {
    version: 1,
    taskId: 'task_1',
    status: 'failed',
    failureCode: VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
    baseCommit: 'base',
    headCommit: 'head',
    changes: [],
    verificationCommands: ['npx jest tests/asset-pipeline'],
    verification: [],
    writeScope: { status: 'passed', allowedPaths: [], forbiddenPaths: [], violations: [] },
    auditPath: '/tmp/delivery.json',
    startedAt: '2026-12-26T00:00:00.000Z',
    endedAt: '2026-12-26T00:01:00.000Z',
  },
};

describe('验收环境不可用（verification_environment_unavailable）', () => {
  it('① 词表分支文案：以「验收环境不齐：」开头，且说清「判不了」而不是「做砸了」', () => {
    const text = taskDeliveryFailureText(ENV_REVIEW);
    expect(text.startsWith(`${VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX}：`)).toBe(true);
    expect(text).toContain('判不了');
    expect(text).not.toContain('交付验证失败');
  });

  it('② 前缀反推：同一条人话 ⇒ 同一个分类码（词表 ⇄ 前缀表同一份真相）', () => {
    const code = taskFailureCode({
      status: 'failed',
      output: taskDeliveryFailureText(ENV_REVIEW),
    });
    expect(code).toBe(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE);
    // 前缀互扰自证：与既有前缀互不为前缀（startsWith 串首锚定 ⇒ 表内次序不影响判定）。
    for (const other of [
      '零改动交付',
      '回合提前结束',
      '重启对账判死',
      '执行体失联',
      '写范围越界',
      '交付体积超限',
      '交付验证失败',
      '交付证据不完整',
      '空闲超时',
      '输出预算耗尽',
      'CLI 拉起失败',
      'CLI 启动崩溃',
      '隔离工作区创建失败',
      '执行超时',
      '墙钟超时',
      'CLI 异常退出',
      'CLI 报错',
      'CLI 触发上游限流',
      '重启中断',
      '已中断',
    ]) {
      expect(other.startsWith(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX)).toBe(false);
      expect(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_PREFIX.startsWith(other)).toBe(false);
    }
  });

  it('③ hold 判定：该码 ⇒ hold（编组不连坐 cancelled，可对同一编组任务重派）', () => {
    expect(missionDispositionForTaskFailure(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE)).toBe('hold');
  });

  it('④ 留痕文案不说假话：不得写「失败发生在干活之前」（worker 干了活儿，死在门禁现场上）', () => {
    const note = missionHoldNote({
      code: VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
      taskId: 'task_1',
      missionId: 'mission_1',
    });
    expect(note).toContain(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE);
    expect(note).toContain('不连带中止');
    expect(note).not.toContain('失败发生在干活之前');
  });

  it('⑤ 该码不进 CLI 崩溃改判枚举（它既不是 CLI 崩溃，也不是门禁红）', () => {
    expect(CLI_CRASH_FAILURE_CODES.has(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE)).toBe(false);
    expect(GATE_SEMANTIC_FAILURE_CODES.has(VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE)).toBe(false);
  });
});
