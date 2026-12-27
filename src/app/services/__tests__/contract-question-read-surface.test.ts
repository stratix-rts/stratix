/**
 * 读面针（@since task_1798143989943_23 · mission_1798043221356_38）：验收门禁只点
 *   `src/core/mission/__tests__` 与 `src/app/services/__tests__` 两个目录，而「合同提问可见性」
 *   的实现在引擎（packages/task-engine）与读口（src/stratix-gateway/mcp/tools/task.ts）——
 *   本文件把那条**读路**钉进门禁路径：
 *     ① 判据单源：任务侧阻塞位判据 `pendingBlockingQuestionOfTask` 只有引擎一份，
 *        `stratix_task_status` 读口只 import 投影，不另写口径（抄一份必然漂）；
 *     ② 读面接线：status 信封恒带 `blocked` + `pending_question` 两个键（提问可见 +
 *        裁决解除的对外读面）。
 *   逐字行为钉在各自的家（引擎单测 worker-result.test.ts；读口
 *   task-status-blocked-question.test.ts）—— 本文件钉的是「接线存在且指向单源」。
 *
 * 禁止事项：不跑运行环、不 mock 模块；纯文件读 + 模块形状断言。
 */

import * as fs from 'fs';
import * as path from 'path';

import { pendingBlockingQuestionOfTask } from '@stratix-rts/task-engine';

/** 仓库根（__dirname = src/app/services/__tests__）。 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TOOL_FILE = path.join(REPO_ROOT, 'src', 'stratix-gateway', 'mcp', 'tools', 'task.ts');
const ENGINE_FILE = path.join(REPO_ROOT, 'packages', 'task-engine', 'src', 'worker-result.ts');

describe('合同提问可见性 · 读面针（task_1798143989943_23）', () => {
  it('判据单源：引擎判据可从包入口取到（running + needs_copilot + 非空问题才算位挂起）', () => {
    expect(typeof pendingBlockingQuestionOfTask).toBe('function');
    expect(
      pendingBlockingQuestionOfTask({
        status: 'running',
        pipeline: {
          stage: 'needs_copilot',
          attempts: 1,
          question: { text: '能扩域吗？', askedAt: 1 },
        },
      }),
    ).toEqual({ text: '能扩域吗？', askedAt: 1 });
    expect(
      pendingBlockingQuestionOfTask({
        status: 'running',
        pipeline: { stage: 'implementing', attempts: 1, question: { text: '能扩域吗？', askedAt: 1 } },
      }),
    ).toBeNull();
    expect(
      pendingBlockingQuestionOfTask({ status: 'completed', pipeline: undefined }),
    ).toBeNull();
  });

  it('读面接线：stratix_task_status 只 import 引擎判据，且信封带 blocked + pending_question 两个键', () => {
    const tool = fs.readFileSync(TOOL_FILE, 'utf8');
    // 判据只有一份：@stratix-rts/task-engine 的 pendingBlockingQuestionOfTask，读口不另写口径。
    expect(tool).toContain('pendingBlockingQuestionOfTask,');
    // 信封恒有键：位挂起看 true/false + 提问段；位没挂看 null（不用判 undefined）。
    expect(tool).toContain('blocked: blockingQuestion !== null');
    expect(tool).toContain('pending_question: blockingQuestion');
    // 读口没抄判据：不 import 阶段常量、不写字符串字面量的阶段比较 —— 本地再写一份
    //   「stage === needs_copilot」就是第二份口径（抄一份必然漂）。
    expect(tool.includes('PIPELINE_STAGE_NEEDS_COPILOT')).toBe(false);
    expect(tool.includes("'needs_copilot'")).toBe(false);
  });

  it('机制留痕：两条读数（盘面文件 / 任务记录）各有读数且对账口径成文 —— 读口注释带 task 单号', () => {
    const tool = fs.readFileSync(TOOL_FILE, 'utf8');
    const engine = fs.readFileSync(ENGINE_FILE, 'utf8');
    expect(tool).toContain('@since task_1798143989943_23');
    expect(engine).toContain('@since task_1798143989943_23');
    // 盘面读数（pending_questions，实时读工作区文件）与任务记录位（blocked）在同一信封 —— 对账才成立。
    expect(tool).toContain('pending_questions:');
    expect(tool).toContain('blocked:');
  });
});
