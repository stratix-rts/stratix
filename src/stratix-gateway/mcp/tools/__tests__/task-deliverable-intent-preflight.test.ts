/**
 * 文件职责：派单预检的**读 / 写意图区分**守卫（@since task_1797386391433_32 · mission_1797384301306_34）。
 *
 * 事故形态：编组任务的 brief / SPEC 只让 worker「读」仓库规程文档当术语参考
 *   （"术语按 docs/UBIQUITOUS-LANGUAGE.md"、"先读 reports/perf/baseline-2026-12-16.md"），
 *   预检却把文本里的路径字面量**一律**当写范围授权 ⇒ 报「路径未被 allowedPaths 覆盖」零副作用拒派，
 *   逼父会话把 SPEC 里所有非 allowed 路径字面量删掉才派得出去。
 *
 * 测试三钉：
 *   ① 读语义路径放行（先读 / 只读 / 参考 / 术语按 / 遵循 / 显式 readPaths 段）；
 *   ② 写语义路径照旧拒（既有拒单场景一个都不放宽：零副作用 + 点名 + 账目分开记）；
 *   ③ G2 交付审计语义不变（读路径**不是**写授权：真写它仍被判 write_scope_violation）。
 *
 * 禁止事项：不打桩 core（派单真过一遍状态机）；不断言「没抛」（每类失败都断言 error.code）。
 */

import { auditTaskWriteScope } from '@stratix/task-engine';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import type { McpHost, ToolCallResult } from '../../types';
import { findUncoveredDeliverables, taskAssignTool } from '../task';
import { splitDeliverablePaths } from '../deliverable-intent';

const MISSION_ID = 'mission_deliverable_intent';

interface SplitCase {
  readonly title: string;
  readonly deliverables: string;
  readonly write: readonly string[];
  readonly read: readonly string[];
}

const SPLIT_CASES: readonly SplitCase[] = [
  {
    title: '写语义：交付清单（无标记）按旧口径判写',
    deliverables: '- `reports/weak-model/x.md`',
    write: ['reports/weak-model/x.md'],
    read: [],
  },
  {
    title: '读语义：先读 ⇒ 参考路径不判写授权',
    deliverables: '- 先读 `docs/UBIQUITOUS-LANGUAGE.md` 再动手',
    write: [],
    read: ['docs/UBIQUITOUS-LANGUAGE.md'],
  },
  {
    title: '读语义：术语按 / 遵循 / 只读 / 参考 都算读',
    deliverables: '- 术语按 `docs/a.md`；遵循 `docs/b.md`；只读 `docs/c.md`；参考 `docs/d.md`',
    write: [],
    read: ['docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md'],
  },
  {
    title: '混合行：读标记在前、写标记在后 ⇒ 各归各',
    deliverables: '- 先读 `docs/a.md`，交付 `reports/x.md`',
    write: ['reports/x.md'],
    read: ['docs/a.md'],
  },
  {
    title: '混合行：写标记在前、读标记在后 ⇒ 读路径仍归读',
    deliverables: '- 交付 `reports/x.md`（参考 `docs/a.md` 的风格）',
    write: ['reports/x.md'],
    read: ['docs/a.md'],
  },
  {
    title: '显式 readPaths 段：段内路径一律读语义',
    deliverables: '- 交付 `reports/x.md`\nreadPaths: docs/a.md, docs/b.md',
    write: ['reports/x.md'],
    read: ['docs/a.md', 'docs/b.md'],
  },
  {
    title: '显式 readPaths 围栏块：块内路径一律读语义',
    deliverables: '- 交付 `reports/x.md`\n```readPaths\ndocs/a.md\n```',
    write: ['reports/x.md'],
    read: ['docs/a.md'],
  },
  {
    title: '目录形式（尾斜杠）无标记 ⇒ 写语义',
    deliverables: '- reports/perf/',
    write: ['reports/perf/'],
    read: [],
  },
  {
    title: '认不出的路径不提取（http / 绝对路径 / ..）',
    deliverables: '- https://example.com/a/b.ts /absolute/a.ts ../outside/a.ts',
    write: [],
    read: [],
  },
];

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '你是 Kimi',
      level: 7,
      experience: 120,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('交付路径的读 / 写意图分档（纯函数）', () => {
  it.each(SPLIT_CASES)('分档：$title', ({ deliverables, write, read }) => {
    expect(splitDeliverablePaths(deliverables)).toEqual({ writePaths: write, readPaths: read });
  });

  it('读语义路径不进未覆盖清单；写语义路径进', () => {
    const deliverables = '- 先读 `docs/a.md`，交付 `reports/x.md`';
    expect(findUncoveredDeliverables(deliverables, ['reports'])).toEqual([]);
    expect(findUncoveredDeliverables(deliverables, ['docs'])).toEqual(['reports/x.md']);
  });
});

describe('stratix_task_assign 的交付路径预检（读 / 写意图区分）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    host = createCoreMcpHost({ store, dispatch });
  });

  afterEach(() => stopRuntime());

  function addMission(deliverables: string): void {
    store.patch({
      missions: [{
        id: MISSION_ID,
        title: '交付路径意图区分预检',
        phase: 'running',
        unitIds: [],
        createdAt: 1,
        brief: {
          requirements: '实现交付',
          acceptance: '测试通过',
          deliverables,
          constraints: '零副作用',
        },
      }],
    });
  }

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '交付路径意图区分预检',
      workspace: {},
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
      ...args,
    }, host);
  }

  async function rejection(args: Record<string, unknown>): Promise<McpToolError> {
    try {
      await assign(args);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('合同应当被拒收，但派单成功了');
  }

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it('钉一：读语义路径（先读 / 术语按）放行 —— 不判写授权', async () => {
    addMission('- 先读 `docs/UBIQUITOUS-LANGUAGE.md`，交付 `reports/weak-model/x.md`');
    const result = await assign({ mission_id: MISSION_ID });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('钉一之二：显式 readPaths 段放行', async () => {
    addMission('- 交付 `reports/weak-model/x.md`\nreadPaths: docs/UBIQUITOUS-LANGUAGE.md');
    const result = await assign({ mission_id: MISSION_ID });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
  });

  it('钉二：写语义路径照旧拒（零副作用 + 点名 + 读路径分开记账）', async () => {
    addMission('- 先读 `docs/a.md`，交付 `reports/weak-model/x.md`');
    // 写范围只给 src ⇒ 那条**写语义**交付物没被覆盖 ⇒ 照旧拒（读语义那条不参与判定）。
    const error = await rejection({ mission_id: MISSION_ID, allowedPaths: ['src'] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('reports/weak-model/x.md');
    expect(error.message).toContain('本次不派单');
    // 读语义路径不判写授权，但**如实报出来**（分开记账，不是静默丢掉）。
    expect(error.message).not.toContain('docs/a.md');
    expect(error.details).toMatchObject({
      reason: 'deliverable_scope_violation',
      missionId: MISSION_ID,
      uncoveredDeliverables: ['reports/weak-model/x.md'],
      readDeliverables: ['docs/a.md'],
    });
    expectZeroSideEffects();
  });

  it('钉二之二：既有拒单场景回归（task_1797148263427_15 事故形态）—— 漏列 reports/weak-model 仍拒', async () => {
    addMission('- `reports/weak-model/x.md`');
    const error = await rejection({ mission_id: MISSION_ID, allowedPaths: ['src'] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('reports/weak-model/x.md');
    expect(error.details).toMatchObject({
      reason: 'deliverable_scope_violation',
      uncoveredDeliverables: ['reports/weak-model/x.md'],
    });
    expectZeroSideEffects();
  });

  it('钉三：G2 交付审计语义不变 —— 读路径不是写授权（真写它仍判越界）', () => {
    const audit = auditTaskWriteScope(
      ['docs/UBIQUITOUS-LANGUAGE.md'],
      { allowedPaths: ['reports'], forbiddenPaths: [] },
    );

    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual(['docs/UBIQUITOUS-LANGUAGE.md']);
    // 读路径**没有**被并进 allowedPaths（预检的意图区分只改判定，不改写范围合同）。
    expect(audit.allowedPaths).toEqual(['reports']);
  });
});
