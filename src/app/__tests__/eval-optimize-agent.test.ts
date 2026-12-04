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
