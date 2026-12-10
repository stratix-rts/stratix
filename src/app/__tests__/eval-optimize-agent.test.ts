/** task_186：生产 CLI 适配器接线；验证独立 reviewer JSON 与逐阶段剩余预算。 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterView } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskEvalOptimizeAgent,
  parseEvalOptimizeDriverDecisionOutput,
  parseEvalOptimizeReviewOutput,
} from '../services/eval-optimize-agent';
import { createEvalOptimizeLoopService } from '../services/eval-optimize-loop';
import { createNodeEvalOptimizeDiffReader, createNodeEvalOptimizeVerifier } from '../services/eval-optimize-evidence-node';

const VERIFY = `node -e "const fs=require('fs');if(fs.readFileSync('result.txt','utf8').trim()!=='fixed')process.exit(1)"`;
const temps: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-agent-'));
  temps.push(root);
  git(root, 'init');
  git(root, 'config', 'user.email', 'agent@example.invalid');
  git(root, 'config', 'user.name', 'Agent Test');
  fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
  git(root, 'add', 'base.txt');
  git(root, 'commit', '-m', 'base');
  return { cwd: root, branch: 'master', baseCommit: git(root, 'rev-parse', 'HEAD').trim() };
}

function character(id: string): CharacterView {
  return { id, name: id, persona: '', level: 1, experience: 0, agentKind: 'kimi' };
}

afterEach(() => {
  for (const directory of temps.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

test('生产 worker/reviewer 复用 transport，reviewer 严格 JSON，共享剩余输出预算逐阶段递减', async () => {
  const workspace = site();
  const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => id === 'worker' || id === 'reviewer' ? character(id) : undefined,
    createTransport: () => ({
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options });
        return (async function *(): AsyncGenerator<TransportEvent> {
          if (prompt.includes('你是独立复核者')) {
            const passed = prompt.includes('"verification_passed": true');
            yield { type: 'message', text: JSON.stringify({
              decision: passed ? 'pass' : 'rework',
              summary: passed ? '证据通过' : '需要按差异修复',
              differences: passed ? [] : [{ path: 'result.txt', expected: 'fixed', actual: 'broken' }],
            }) };
          } else {
            const rework = prompt.includes('[STRATIX_EVAL_REWORK]');
            fs.writeFileSync(path.join(workspace.cwd, 'result.txt'), rework ? 'fixed\n' : 'broken\n');
            yield { type: 'message', text: rework ? '第二轮已修复' : '首轮自称完成' };
          }
          yield { type: 'done', exitCode: 0, text: null, sessionId: null };
        })();
      },
    }),
  });
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_agent', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 10,
  });
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('merge_confirmation');
  expect(state.attempts).toHaveLength(2);
  expect(spawns).toHaveLength(4);
  expect(spawns.map((spawn) => spawn.options?.cwd)).toEqual(Array(4).fill(workspace.cwd));
  expect(spawns.map((spawn) => spawn.options?.maxOutputEvents)).toEqual([10, 9, 8, 7]);
  const timeouts = spawns.map((spawn) => spawn.options?.timeoutMs);
  expect(timeouts.every((timeout) => typeof timeout === 'number' && timeout! <= state.budget.timeoutMs)).toBe(true);
  expect(timeouts[1]!).toBeLessThanOrEqual(timeouts[0]!);
  expect(timeouts[2]!).toBeLessThanOrEqual(timeouts[1]!);
  expect(timeouts[3]!).toBeLessThanOrEqual(timeouts[2]!);
  expect(state.budget.usedOutputEvents).toBe(4);
  expect(state.attempts[1]?.review?.summary).toBe('证据通过');
  expect(JSON.stringify(state)).not.toContain('reasoning');
});

test('transport 在单阶段中途耗尽输出预算也转人工，实际用量不会丢失或重置', async () => {
  const workspace = site();
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn: (): AsyncIterable<TransportEvent> => (async function *(): AsyncGenerator<TransportEvent> {
        for (let index = 0; index < 4; index += 1) yield { type: 'tool_use', tool: 'noop', id: String(index) };
        yield { type: 'error', code: 'output_budget_exceeded', message: 'shared output budget exhausted' };
      })(),
    }),
  });
  const service = createEvalOptimizeLoopService({
    implementer: agent, reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(), diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_mid_budget', prompt: 'consume budget', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: ['true'], maxOutputEvents: 4,
  });
  expect(state).toMatchObject({
    status: 'needs_human', humanAction: { reason: 'budget_exceeded' },
    budget: { maxOutputEvents: 4, usedOutputEvents: 5 }, currentAttempt: 1,
  });
  expect(state.attempts).toHaveLength(1);
  expect(state.attempts[0]?.verification).toEqual([]);
});

test('副驾确认只接受当前 driver 的结构化决策与数值增量', () => {
  expect(parseEvalOptimizeDriverDecisionOutput(JSON.stringify({
    driver_id: 'ui-copilot', decision: 'continue', summary: '追加一轮和输出预算',
    additional_attempts: 1, additional_output_events: 8,
  }), 'ui-copilot')).toEqual({
    driverId: 'ui-copilot', decision: 'continue', summary: '追加一轮和输出预算',
    additionalAttempts: 1, additionalOutputEvents: 8,
  });
  expect(() => parseEvalOptimizeDriverDecisionOutput(JSON.stringify({
    driver_id: 'worker', decision: 'approve_merge', summary: '冒名确认',
  }), 'ui-copilot')).toThrow('driver_id 不匹配');
  expect(() => parseEvalOptimizeDriverDecisionOutput('我同意', 'ui-copilot')).toThrow('纯 JSON');
});

test('reviewer 自由文本或非法差异不会被误认为结构化 pass', () => {
  expect(parseEvalOptimizeReviewOutput('{"decision":"pass","summary":"ok","differences":[]}')).toEqual({
    decision: 'pass', summary: 'ok', differences: [],
  });
  expect(parseEvalOptimizeReviewOutput('```json\n{"decision":"rework","summary":"fix","differences":[{"path":null,"expected":"a","actual":"b"}]}\n```').decision)
    .toBe('rework');
  expect(() => parseEvalOptimizeReviewOutput('pass，我觉得没问题')).toThrow('纯 JSON');
  expect(() => parseEvalOptimizeReviewOutput('{"decision":"pass","summary":"ok","differences":[{}]}'))
    .toThrow('path/expected/actual');
});

test('task_209：实现者同任务返修续会话（首轮 null → 第二轮带首轮真实会话 id），reviewer 恒为独立会话', async () => {
  const workspace = site();
  const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options });
        return (async function *(): AsyncGenerator<TransportEvent> {
          if (prompt.includes('你是独立复核者')) {
            const passed = prompt.includes('"verification_passed": true');
            yield { type: 'message', text: JSON.stringify({
              decision: passed ? 'pass' : 'rework',
              summary: passed ? '证据通过' : '第 1 轮真实验证失败，result.txt 仍是 broken',
              differences: passed ? [] : [{ path: 'result.txt', expected: 'fixed', actual: 'broken' }],
            }) };
            yield { type: 'done', exitCode: 0, text: null, sessionId: 'reviewer-session-must-not-resume' };
          } else {
            const rework = prompt.includes('[STRATIX_EVAL_REWORK]');
            fs.writeFileSync(path.join(workspace.cwd, 'result.txt'), rework ? 'fixed\n' : 'broken\n');
            yield { type: 'session', sessionId: ' sess-from-stderr ' };
            yield { type: 'message', text: rework ? '续会话返修完成' : '首轮自称完成' };
            yield { type: 'done', exitCode: 0, text: null, sessionId: rework ? 'sess-round-2' : 'sess-round-1-done' };
          }
        })();
      },
    }),
  });
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_session', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 20,
  });
  expect(state.status).toBe('needs_human');
  const [round1Impl, round1Review, round2Impl, round2Review] = spawns;
  expect(round1Impl?.options?.sessionId).toBeNull();
  expect(round1Review?.options?.sessionId).toBeNull();
  expect(round2Review?.options?.sessionId).toBeNull();
  // 第二轮实现者续接第一轮 done.sessionId 的真实会话 id（done 收尾值优先于流中 session 事件）。
  expect(round2Impl?.options?.sessionId).toBe('sess-round-1-done');
  expect(round1Impl?.prompt).not.toContain('[STRATIX_EVAL_REWORK]');
  expect(round2Impl?.prompt).toContain('[STRATIX_EVAL_REWORK]');
  expect(round2Impl?.prompt).toContain('第 1 轮真实验证失败');
  expect(round2Impl?.prompt).toContain('"expected": "fixed"');
  // 真实会话 id 进入该轮结构化 implementation 审计。
  expect(state.attempts[0]?.implementation?.sessionId).toBe('sess-round-1-done');
  expect(state.attempts[1]?.implementation?.sessionId).toBe('sess-round-2');
});

test('task_209：不同 task/loop 首轮一律 null，同一 adapter 实例不串会话', async () => {
  const siteA = site();
  const siteB = site();
  const sites = [siteA, siteB];
  const spawns: Array<{ prompt: string; options?: SpawnOptions }> = [];
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options });
        const target = sites.find((candidate) => candidate.cwd === options?.cwd) ?? siteA;
        return (async function *(): AsyncGenerator<TransportEvent> {
          if (prompt.includes('你是独立复核者')) {
            const passed = prompt.includes('"verification_passed": true');
            yield { type: 'message', text: JSON.stringify({
              decision: passed ? 'pass' : 'rework', summary: passed ? '通过' : '返修', differences: [],
            }) };
          } else {
            fs.writeFileSync(path.join(target.cwd, 'result.txt'), 'fixed\n');
            yield { type: 'done', exitCode: 0, text: '完成', sessionId: target === siteA ? 'sess-A' : 'sess-B' };
          }
        })();
      },
    }),
  });
  const base = {
    implementer: agent, reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(), diffReader: createNodeEvalOptimizeDiffReader(),
  };
  const stateA = await createEvalOptimizeLoopService(base).start({
    taskId: 'task_a', prompt: '任务 A', implementerId: 'worker', reviewerId: 'reviewer',
    workspace: siteA, verificationCommands: [VERIFY], maxOutputEvents: 10,
  });
  const stateB = await createEvalOptimizeLoopService(base).start({
    taskId: 'task_b', prompt: '任务 B', implementerId: 'worker', reviewerId: 'reviewer',
    workspace: siteB, verificationCommands: [VERIFY], maxOutputEvents: 10,
  });
  expect(spawns).toHaveLength(4);
  expect(spawns.map((spawn) => spawn.options?.sessionId)).toEqual([null, null, null, null]);
  expect(stateA.attempts[0]?.implementation?.sessionId).toBe('sess-A');
  expect(stateB.attempts[0]?.implementation?.sessionId).toBe('sess-B');
});

function contextAgent(workspace: { cwd: string }, prompts: string[]) {
  return createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn(prompt: string): AsyncIterable<TransportEvent> {
        prompts.push(prompt);
        return (async function *(): AsyncGenerator<TransportEvent> {
          if (prompt.includes('你是独立复核者')) {
            const passed = prompt.includes('"verification_passed": true');
            yield { type: 'message', text: JSON.stringify({
              decision: passed ? 'pass' : 'rework', summary: passed ? '通过' : '返修', differences: [],
            }) };
          } else {
            fs.writeFileSync(path.join(workspace.cwd, 'result.txt'), 'fixed\n');
            yield { type: 'done', exitCode: 0, text: '完成', sessionId: null };
          }
        })();
      },
    }),
  });
}

test('task_209：分层上下文按序注入实现者 prompt，摘要与只读展开口同时存在；reviewer prompt 无 worker 上下文', async () => {
  const workspace = site();
  const prompts: string[] = [];
  const agent = contextAgent(workspace, prompts);
  const service = createEvalOptimizeLoopService({
    implementer: agent, reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(), diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_ctx', prompt: '实现本子任务合同', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 10,
    workerContext: {
      projectGoal: 'PROJECT-GOAL-XYZ',
      parentTask: { taskId: 'parent-1', title: '父任务标题', contractSummary: 'PARENT-CONTRACT-SUMMARY' },
      completedSiblings: [
        { taskId: 'sib-1', title: '兄弟一', deliverySummary: 'SIB-1-DELIVERY' },
        { taskId: 'sib-2', title: '', deliverySummary: '' },
      ],
    },
  });
  expect(state.status).toBe('needs_human');
  const implementerPrompt = prompts.find((prompt) => !prompt.includes('你是独立复核者'))!;
  const reviewerPrompt = prompts.find((prompt) => prompt.includes('你是独立复核者'))!;
  // 顺序：角色人设 → 项目目标 → 父任务 → 已完成兄弟摘要 → 本子任务合同 → 任务指令。
  const markers = ['你将扮演', '项目目标', '父任务', '已完成兄弟任务', '本子任务合同', '【任务指令】']
    .map((marker) => implementerPrompt.indexOf(marker));
  expect(markers.every((position) => position >= 0)).toBe(true);
  expect([...markers].sort((a, b) => a - b)).toEqual(markers);
  expect(implementerPrompt).toContain('PROJECT-GOAL-XYZ');
  expect(implementerPrompt).toContain('PARENT-CONTRACT-SUMMARY');
  expect(implementerPrompt).toContain('SIB-1-DELIVERY');
  expect(implementerPrompt).toContain('taskId=task_ctx');
  // 摘要不是唯一信息通道：既有只读查询口 + 真实 id 同时出现在 prompt。
  expect(implementerPrompt).toContain('stratix_mission_status');
  expect(implementerPrompt).toContain('"mission_id":"parent-1"');
  expect(implementerPrompt).toContain('"task_id":"sib-1"');
  expect(implementerPrompt).toContain('"task_id":"task_ctx"');
  // reviewer prompt 不注入 worker 上下文，保持独立复核。
  expect(reviewerPrompt).not.toContain('PROJECT-GOAL-XYZ');
  expect(reviewerPrompt).not.toContain('分层上下文');
  expect(reviewerPrompt).not.toContain('stratix_mission_status');
  expect(state.workerContext).toMatchObject({ projectGoal: 'PROJECT-GOAL-XYZ' });
});

test('task_209：上下文逐层截断与兄弟省略在 prompt 留可见证据，未知思维链字段不进 prompt/state', async () => {
  const workspace = site();
  const prompts: string[] = [];
  const agent = contextAgent(workspace, prompts);
  const service = createEvalOptimizeLoopService({
    implementer: agent, reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(), diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_trunc', prompt: '实现合同', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 10,
    workerContext: {
      projectGoal: `${'G'.repeat(2500)}GOAL-TAIL-NEVER`,
      completedSiblings: [
        { taskId: 'sib-big', title: '大兄弟', deliverySummary: `${'D'.repeat(2500)}SIB-TAIL-NEVER`, reasoning: 'cot-big' },
        ...Array.from({ length: 6 }, (_, index) => ({
          taskId: `sib-${index}`, title: `兄弟${index}`, deliverySummary: `摘要${index}`, reasoning: `cot-${index}`,
        })),
      ],
    },
  });
  const implementerPrompt = prompts.find((prompt) => !prompt.includes('你是独立复核者'))!;
  expect(implementerPrompt).toContain('[...已截断...]');
  expect(implementerPrompt).not.toContain('GOAL-TAIL-NEVER');
  expect(implementerPrompt).not.toContain('SIB-TAIL-NEVER');
  expect(implementerPrompt).toContain('[...已省略 2 个已完成兄弟任务');
  expect(implementerPrompt).not.toContain('reasoning');
  expect(implementerPrompt).not.toContain('cot-');
  expect(state.workerContext?.completedSiblings).toHaveLength(5);
  expect(state.workerContext?.omittedSiblings).toBe(2);
  expect(JSON.stringify(state)).not.toContain('reasoning');
});

/** task_251：复核回执 repair-only —— 只修格式，不重做业务。 */

interface ReviewSpawn {
  readonly prompt: string;
  readonly options?: SpawnOptions;
}

/** worktree 的逐字节快照（状态 + diff + 文件内容）—— 证明修复前后现场不变。 */
function worktreeSnapshot(cwd: string): string {
  const status = git(cwd, 'status', '--porcelain');
  const diff = git(cwd, 'diff', 'HEAD');
  const files = fs.readdirSync(cwd, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
    .map((name) => `${name}::${fs.readFileSync(path.join(cwd, name), 'utf8')}`)
    .join('\n');
  return `${status}\n${diff}\n${files}`;
}

/**
 * 生产适配器夹具：前 badReviews 次复核返回坏 JSON，之后返回合法 JSON。
 * 每次复核都记一次 worktree 快照与真实会话 id。
 */
function reviewRepairAgent(
  site: { cwd: string },
  badReviews: number,
  spawns: ReviewSpawn[],
  snapshots: string[],
  sessions: string[],
  resolved: string[] = [],
) {
  let reviewCalls = 0;
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => {
      resolved.push(id);
      return character(id);
    },
    createTransport: () => ({
      spawn(prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options: spawnOptions });
        const isReview = prompt.includes('你是独立复核者') || prompt.includes('只做格式修复');
        if (!isReview) {
          return (async function *(): AsyncGenerator<TransportEvent> {
            fs.writeFileSync(path.join(site.cwd, 'result.txt'), 'fixed\n');
            yield { type: 'message', text: '首轮自称完成' };
            yield { type: 'done', exitCode: 0, text: null, sessionId: 'sess-impl-1' };
          })();
        }
        snapshots.push(worktreeSnapshot(site.cwd));
        reviewCalls += 1;
        const bad = reviewCalls <= badReviews;
        const sessionId = `sess-review-${reviewCalls}`;
        sessions.push(sessionId);
        return (async function *(): AsyncGenerator<TransportEvent> {
          yield { type: 'session', sessionId };
          yield { type: 'message', text: bad
            ? '我觉得没问题'
            : JSON.stringify({ decision: 'pass', summary: '证据通过', differences: [] }) };
          yield { type: 'done', exitCode: 0, text: null, sessionId: null };
        })();
      },
    }),
  });
  return { agent, reviewCalls: () => reviewCalls };
}

function isReviewSpawn(spawn: ReviewSpawn): boolean {
  return spawn.prompt.includes('你是独立复核者') || spawn.prompt.includes('只做格式修复');
}

test('task_251：reviewer 初次坏 JSON、第一次 repair 合法 ⇒ implementer 只调 1 次、reviewer 两轮同一 session、diff 逐字节不变', async () => {
  const workspace = site();
  const spawns: ReviewSpawn[] = [];
  const snapshots: string[] = [];
  const sessions: string[] = [];
  const resolved: string[] = [];
  const { agent, reviewCalls } = reviewRepairAgent(workspace, 1, spawns, snapshots, sessions, resolved);
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_repair_ok', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 10,
    workerContext: {
      projectGoal: 'PROJECT-GOAL-XYZ',
      parentTask: { taskId: 'parent-1', title: '父任务', contractSummary: 'PARENT-CONTRACT' },
      completedSiblings: [],
    },
  });

  const reviewSpawns = spawns.filter(isReviewSpawn);
  const implementSpawns = spawns.filter((spawn) => !isReviewSpawn(spawn));
  // 业务只做了一次：修复不是新的业务轮次。
  expect(implementSpawns).toHaveLength(1);
  expect(reviewCalls()).toBe(2);
  expect(reviewSpawns).toHaveLength(2);
  // 修复轮续**同一个** reviewer 会话（初次那一轮的真实 sessionId）。
  expect(reviewSpawns[0]?.options?.sessionId).toBeNull();
  expect(reviewSpawns[1]?.options?.sessionId).toBe('sess-review-1');
  // 修复前后 worktree 逐字节不变（没有新增 diff、没有改动现场）。
  expect(snapshots).toHaveLength(2);
  expect(snapshots[1]).toBe(snapshots[0]);
  expect(state.attempts[0]?.diff?.patch).toContain('result.txt');
  expect(state.attempts).toHaveLength(1);

  // 身份核对：修复轮仍由**同一个 reviewer** 承接（实现者角色不参与复核）。
  expect(resolved).toEqual(['worker', 'reviewer', 'reviewer']);
  expect(resolved).not.toContain('worker-agent');

  // 修复 prompt 的边界：只含格式错误 + 有界原输出 + 原 JSON 合同。
  const repairPrompt = reviewSpawns[1]!.prompt;
  expect(repairPrompt).toContain('只做格式修复');
  expect(repairPrompt).toContain('[STRATIX_REVIEW_REPAIR]');
  expect(repairPrompt).toContain('我觉得没问题');
  expect(repairPrompt).toContain('"decision":"pass|rework"');
  // 不携实现者上下文、原实施指令、思维链，也不发起新一轮业务 diff 复核。
  expect(repairPrompt).not.toContain('PROJECT-GOAL-XYZ');
  expect(repairPrompt).not.toContain('PARENT-CONTRACT');
  expect(repairPrompt).not.toContain('stratix_mission_status');
  expect(repairPrompt).not.toContain('implementation_summary');
  expect(repairPrompt).not.toContain('verification_passed');
  expect(repairPrompt).not.toContain('result.txt');
  expect(repairPrompt).not.toContain('你是独立复核者');

  // 权限不扩大：修复轮与初次复核同 cwd、同样的 spawn 选项形状（只多了续会话的 sessionId）。
  expect(reviewSpawns[1]?.options?.cwd).toBe(workspace.cwd);
  expect(Object.keys(reviewSpawns[1]?.options ?? {}).sort())
    .toEqual(Object.keys(reviewSpawns[0]?.options ?? {}).sort());
  expect(reviewSpawns[1]?.options?.maxOutputEvents).toBeLessThanOrEqual(reviewSpawns[0]?.options?.maxOutputEvents ?? 0);
  expect(reviewSpawns[1]?.options?.timeoutMs).toBeLessThanOrEqual(reviewSpawns[0]?.options?.timeoutMs ?? 0);

  // 结果按既有验证/复核规则结算；坏输出那一轮的真实用量也记进共享预算。
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('merge_confirmation');
  expect(state.attempts[0]?.review).toMatchObject({
    reviewerId: 'reviewer', decision: 'pass', effectiveDecision: 'pass', summary: '证据通过',
  });
  expect(state.attempts[0]?.review?.sessionId).toBe('sess-review-2');
  // 坏输出那一轮的真实用量也记进共享预算：实现者 1 条 + 复核两轮各 2 条（session + message）。
  expect(state.budget.usedOutputEvents).toBe(5);
  expect(state.audit.filter((item) => item.type === 'review_repair_attempted')).toHaveLength(1);
  expect(state.audit.filter((item) => item.type === 'review_repair_exhausted')).toHaveLength(0);
  // 修复不改 workspace / baseCommit / branch，也不新增业务轮次。
  expect(state.workspace).toEqual({ cwd: workspace.cwd, branch: workspace.branch, baseCommit: workspace.baseCommit });
  expect(state.currentAttempt).toBe(1);
  expect(state.maxAttempts).toBe(3);
});

test('task_251：reviewer 连续坏到修复上限 ⇒ implementer 不重演、实现/验证/diff 保留、needs_human/review_failed 且证据有界可读', async () => {
  const workspace = site();
  const spawns: ReviewSpawn[] = [];
  const snapshots: string[] = [];
  const sessions: string[] = [];
  const { agent } = reviewRepairAgent(workspace, 99, spawns, snapshots, sessions);
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_repair_exhausted', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 20,
  });

  // 初次 + 最多两次修复 = 三次回执；实现者始终只有一次调用。
  expect(spawns.filter(isReviewSpawn)).toHaveLength(3);
  expect(spawns.filter((spawn) => !isReviewSpawn(spawn))).toHaveLength(1);
  expect(sessions).toEqual(['sess-review-1', 'sess-review-2', 'sess-review-3']);
  expect(spawns.filter(isReviewSpawn).map((spawn) => spawn.options?.sessionId))
    .toEqual([null, 'sess-review-1', 'sess-review-2']);

  // 业务结果与证据全部保留：不重跑实现者、不把业务结果判 pass。
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('review_failed');
  expect(state.attempts).toHaveLength(1);
  expect(state.attempts[0]?.implementation?.summary).toBe('首轮自称完成');
  expect(state.attempts[0]?.verification[0]).toMatchObject({ status: 'passed', exitCode: 0 });
  expect(state.attempts[0]?.diff?.patch).toContain('result.txt');
  expect(state.attempts[0]?.review).toBeNull();
  expect(state.attempts[0]?.status).toBe('failed');
  // 现场与 worktree 仍在。
  expect(fs.readFileSync(path.join(workspace.cwd, 'result.txt'), 'utf8')).toBe('fixed\n');

  // 有界错误证据可读：初次错误 + 两次修复错误都在审计里。
  const repairs = state.audit.filter((item) => item.type === 'review_repair_attempted');
  expect(repairs).toHaveLength(2);
  expect(state.audit.filter((item) => item.type === 'review_repair_exhausted')).toHaveLength(1);
  expect(repairs[0]?.summary).toContain('纯 JSON');
  expect(repairs[0]?.summary).toContain('我觉得没问题');
  expect(state.humanAction?.summary).toContain('纯 JSON');
  expect(state.attempts[0]?.failureReason).toContain('纯 JSON');
  // 审计摘要有界（不会把整段输出灌进审计）。
  expect(repairs[0]!.summary.length).toBeLessThan(12_000);
});

test('task_251：第二次 repair 才合法时同样只按格式修复结算，修复轮数不超过上限', async () => {
  const workspace = site();
  const spawns: ReviewSpawn[] = [];
  const snapshots: string[] = [];
  const sessions: string[] = [];
  const { agent } = reviewRepairAgent(workspace, 2, spawns, snapshots, sessions);
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_repair_second', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 20,
  });
  expect(spawns.filter(isReviewSpawn)).toHaveLength(3);
  expect(spawns.filter((spawn) => !isReviewSpawn(spawn))).toHaveLength(1);
  expect(state.audit.filter((item) => item.type === 'review_repair_attempted')).toHaveLength(2);
  expect(state.attempts[0]?.review).toMatchObject({ decision: 'pass', effectiveDecision: 'pass' });
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('merge_confirmation');
});

test('task_251：传输失败（非零退出 / 错误事件）不是格式修复机会，绝不多跑一轮复核', async () => {
  const workspace = site();
  const spawns: ReviewSpawn[] = [];
  let reviewCalls = 0;
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn(prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options: spawnOptions });
        if (prompt.includes('你是独立复核者') || prompt.includes('只做格式修复')) {
          reviewCalls += 1;
          return (async function *(): AsyncGenerator<TransportEvent> {
            yield { type: 'error', code: 'cli_error', message: 'CLI 自报失败' };
          })();
        }
        return (async function *(): AsyncGenerator<TransportEvent> {
          fs.writeFileSync(path.join(workspace.cwd, 'result.txt'), 'fixed\n');
          yield { type: 'done', exitCode: 0, text: null, sessionId: 'sess-impl-1' };
        })();
      },
    }),
  });
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_repair_transport', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: [VERIFY], maxOutputEvents: 20,
  });
  expect(reviewCalls).toBe(1);
  expect(state.audit.filter((item) => item.type === 'review_repair_attempted')).toHaveLength(0);
  expect(state.status).toBe('needs_human');
  expect(state.humanAction?.reason).toBe('review_failed');
});

test('task_251：不同 attempt 的 reviewer 仍独立 —— 修复轮不跨业务轮续上一轮的会话', async () => {
  const workspace = site();
  const spawns: ReviewSpawn[] = [];
  const snapshots: string[] = [];
  const sessions: string[] = [];
  let reviewCalls = 0;
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id) => character(id),
    createTransport: () => ({
      spawn(prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> {
        spawns.push({ prompt, options: spawnOptions });
        const isReview = prompt.includes('你是独立复核者') || prompt.includes('只做格式修复');
        if (!isReview) {
          return (async function *(): AsyncGenerator<TransportEvent> {
            fs.writeFileSync(path.join(workspace.cwd, 'result.txt'), `attempt-${spawns.length}\n`);
            yield { type: 'done', exitCode: 0, text: null, sessionId: 'sess-impl-1' };
          })();
        }
        snapshots.push(worktreeSnapshot(workspace.cwd));
        reviewCalls += 1;
        const sessionId = `sess-review-${reviewCalls}`;
        sessions.push(sessionId);
        // 第 1 次复核（attempt 1）合法但要求返修；第 2 次复核（attempt 2）先坏 JSON 再修复成功。
        const text = reviewCalls === 1
          ? JSON.stringify({ decision: 'rework', summary: '需要返修', differences: [] })
          : (reviewCalls === 2 ? '还是不行' : JSON.stringify({ decision: 'pass', summary: '通过', differences: [] }));
        return (async function *(): AsyncGenerator<TransportEvent> {
          yield { type: 'session', sessionId };
          yield { type: 'message', text };
          yield { type: 'done', exitCode: 0, text: null, sessionId: null };
        })();
      },
    }),
  });
  const service = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: agent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
  });
  const state = await service.start({
    taskId: 'task_repair_independent', prompt: '修复文件', implementerId: 'worker', reviewerId: 'reviewer',
    workspace, verificationCommands: ['true'], maxAttempts: 3,
  });
  const reviewSpawns = spawns.filter(isReviewSpawn);
  // attempt 1 复核（独立会话）→ attempt 2 复核（仍是独立会话）→ attempt 2 的修复轮续它自己那一轮。
  expect(reviewSpawns.map((spawn) => spawn.options?.sessionId)).toEqual([null, null, 'sess-review-2']);
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[0]?.review?.effectiveDecision).toBe('rework');
  expect(state.attempts[1]?.review?.effectiveDecision).toBe('pass');
});
