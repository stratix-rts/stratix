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
 *   ④ 尾缀通配钉子（@since task_1797458489606_9）：allowedPaths 尾缀 /** 折叠为裸目录
 *      前缀（目录递归语义）；其余通配按字面 —— 语义与 docs/MCP-SPEC.md §2.2 逐字一致。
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
import {
  findPlaceholderScopeWarnings,
  formatDeliverableScopeViolation,
  isPathPrefix,
  splitDeliverablePaths,
} from '../deliverable-intent';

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

describe('allowedPaths 尾缀通配语义（dir/** 折叠，task_1797458489606_9）', () => {
  it('钉A：reports/** 覆盖 reports/weak-model/x.md 与 reports/y.md（2026-12-17 真实误拒样例）', () => {
    const deliverables = '- 交付 `reports/weak-model/x.md` 与 `reports/y.md`';
    expect(splitDeliverablePaths(deliverables).writePaths).toEqual([
      'reports/weak-model/x.md',
      'reports/y.md',
    ]);
    expect(findUncoveredDeliverables(deliverables, ['reports/**'])).toEqual([]);
    expect(isPathPrefix('reports/**', 'reports/weak-model/x.md')).toBe(true);
    expect(isPathPrefix('reports/**', 'reports/y.md')).toBe(true);
  });

  it('钉B：裸前缀回归 —— reports 压 reports/a.md、不压 reports-x/a.md（路径段边界不回退）', () => {
    expect(findUncoveredDeliverables('- `reports/a.md`', ['reports'])).toEqual([]);
    expect(findUncoveredDeliverables('- `reports-x/a.md`', ['reports'])).toEqual(['reports-x/a.md']);
    expect(isPathPrefix('reports', 'reports/a.md')).toBe(true);
    expect(isPathPrefix('reports', 'reports-x/a.md')).toBe(false);
    // 尾缀 glob 不放松路径段边界：reports/** 与裸 reports 同一把尺。
    expect(isPathPrefix('reports/**', 'reports-x/a.md')).toBe(false);
    expect(isPathPrefix('reports/**', 'reportsx/a.md')).toBe(false);
  });

  it('钉C：reports/* 单星按字面 —— 不展开、覆盖不到任何真实路径（与 docs/MCP-SPEC.md §2.2「仅支持尾缀 /**，其余按字面」逐字一致）', () => {
    expect(isPathPrefix('reports/*', 'reports/y.md')).toBe(false);
    expect(isPathPrefix('reports/*', 'reports/weak-model/x.md')).toBe(false);
    expect(findUncoveredDeliverables('- `reports/weak-model/x.md`', ['reports/*'])).toEqual([
      'reports/weak-model/x.md',
    ]);
    // 中间 ** 与扩展名通配同样按字面。
    expect(isPathPrefix('a/**/b', 'a/x/b')).toBe(false);
    expect(isPathPrefix('docs/*.md', 'docs/a.md')).toBe(false);
  });

  it('钉D：裸 ** 与无斜杠尾缀 ** 的折叠 —— 裸 ** = 仓根全仓覆盖，dir** 与 dir/** 同效', () => {
    expect(isPathPrefix('**', 'src/anywhere/a.ts')).toBe(true);
    expect(isPathPrefix('**', 'reports/y.md')).toBe(true);
    expect(isPathPrefix('reports**', 'reports/a.md')).toBe(true);
    expect(isPathPrefix('reports**', 'reportsx/a.md')).toBe(false);
    // 尾斜杠先归一再折叠（findUncoveredWritePaths 的归一口径）。
    expect(findUncoveredDeliverables('- `reports/a.md`', ['reports/**/'])).toEqual([]);
  });

  it('钉E：G2 审计侧同效 —— 合同条目 reports/** 经任务引擎归一展开为 reports（判定结果等价）', () => {
    const audit = auditTaskWriteScope(
      ['reports/weak-model/x.md', 'reports/y.md'],
      { allowedPaths: ['reports/**'], forbiddenPaths: [] },
    );
    expect(audit.status).toBe('passed');
    expect(audit.allowedPaths).toEqual(['reports']);
  });

  it('钉F：forbiddenPaths 尾缀 /** 生效（G2 审计侧：forbidden 归一同尺、优先于 allowed）', () => {
    const audit = auditTaskWriteScope(
      ['reports/secret/x.md'],
      { allowedPaths: ['reports/**'], forbiddenPaths: ['reports/secret/**'] },
    );
    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual(['reports/secret/x.md']);
    expect(audit.allowedPaths).toEqual(['reports']);
    expect(audit.forbiddenPaths).toEqual(['reports/secret']);
  });

  it('钉G：forbidden 侧共享同一份判定 —— isPathPrefix 对 forbidden 条目同样折叠尾缀（task.ts 自洽预检与续 WIP 交集自动生效）', () => {
    expect(isPathPrefix('reports/secret/**', 'reports/secret/x.md')).toBe(true);
    expect(isPathPrefix('reports/secret/**', 'reports/secret')).toBe(true);
    expect(isPathPrefix('reports/secret/**', 'reports/other/x.md')).toBe(false);
  });
});

describe('占位形态路径：按前缀目录归口校验（task_1797514271846_72）', () => {
  const PLACEHOLDER = '- 交付 `reports/weak-model/task_<id>.md`';

  it('钉A：前缀目录没被 allowedPaths 覆盖 ⇒ 拦下并点名缺失目录', () => {
    expect(findUncoveredDeliverables(PLACEHOLDER, ['src'])).toEqual([
      'reports/weak-model/task_<id>.md',
    ]);
    // 同级的其它目录不算覆盖。
    expect(findUncoveredDeliverables(PLACEHOLDER, ['reports/perf'])).toEqual([
      'reports/weak-model/task_<id>.md',
    ]);
  });

  it('钉B：前缀目录被覆盖（前缀本身 / 父目录 / 尾缀 glob）⇒ 放行', () => {
    expect(findUncoveredDeliverables(PLACEHOLDER, ['reports/weak-model'])).toEqual([]);
    expect(findUncoveredDeliverables(PLACEHOLDER, ['reports'])).toEqual([]);
    expect(findUncoveredDeliverables(PLACEHOLDER, ['reports/**'])).toEqual([]);
    expect(findUncoveredDeliverables(PLACEHOLDER, ['reports**'])).toEqual([]);
  });

  it('钉C：完全解析不了（占位段在首段 ⇒ 没有已知目录前缀）⇒ fail-open + 警告', () => {
    expect(findUncoveredDeliverables('- 交付 `task_<id>.md`', ['src'])).toEqual([]);
    const warnings = findPlaceholderScopeWarnings('- 交付 `task_<id>.md`');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('占位形态按前缀目录归口校验');
    expect(warnings[0]).toContain('task_<id>.md');
  });

  it('钉D：占位段在中间段 ⇒ 已知前缀是它之前的目录段', () => {
    expect(findUncoveredDeliverables('- 交付 `reports/<dir>/x.md`', ['src'])).toEqual([
      'reports/<dir>/x.md',
    ]);
    expect(findUncoveredDeliverables('- 交付 `reports/<dir>/x.md`', ['reports'])).toEqual([]);
  });

  it('钉E：读语义占位路径不判写授权（先读 …）', () => {
    expect(splitDeliverablePaths('- 先读 `docs/<name>.md`').writePaths).toEqual([]);
    expect(splitDeliverablePaths('- 先读 `docs/<name>.md`').readPaths).toEqual([
      'docs/<name>.md',
    ]);
  });

  it('钉F：占位路径与普通路径并存 ⇒ 各判各的；普通路径文案逐字不变', () => {
    const deliverables = '- `reports/a.md`\n- `reports/weak-model/task_<id>.md`';
    expect(findUncoveredDeliverables(deliverables, ['src'])).toEqual([
      'reports/a.md',
      'reports/weak-model/task_<id>.md',
    ]);
    expect(formatDeliverableScopeViolation(['reports/a.md'])).toBe(
      'brief.deliverables 交付路径未被 allowedPaths 覆盖：「reports/a.md」 —— 本次不派单',
    );
  });

  it('钉G：拒收文案点名「占位形态按前缀目录归口校验」并给出缺失目录', () => {
    expect(formatDeliverableScopeViolation(['reports/weak-model/task_<id>.md'])).toBe(
      'brief.deliverables 交付路径未被 allowedPaths 覆盖：'
      + '「reports/weak-model/task_<id>.md」'
      + '（占位形态按前缀目录归口校验：缺失目录「reports/weak-model」）'
      + ' —— 本次不派单',
    );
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

  /**
   * 拒单后的副作用断言（@since task_1798037696563_18 更新口径）。
   *
   * why 口径变了：**任务侧零副作用一字未改**（不建单、不起 CLI、单位面板不动）；
   *   变的是**编组侧** —— 本单要求「带 mission_id 的 assign 被拒 ⇒ 编组任务回 pending」
   *   （旧口径是「不动编组相位」，那条口径正是白占在制名额的成因）。
   *   ⇒ 断言从「dispatch 一条命令都没发」改成「任务侧没建单 + 编组侧回 pending 且留了审计检查点」。
   */
  function expectZeroSideEffects(): void {
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
    // 编组侧：回 pending（不再 running + 零挂载白占在制名额）+ 一条写明原因的审计检查点。
    const mission = store.getState().missions?.find((item) => item.id === MISSION_ID);
    expect(mission?.phase).toBe('pending');
    expect(
      (mission?.checkpoints ?? []).some((checkpoint) => checkpoint.note.includes('派单失败回退'))
    ).toBe(true);
    // 任务侧：一条 task.assign 都没发（没建单、没起 CLI）。
    const commands = dispatch.mock.calls.map((call) => (call[0] as { type: string })?.type);
    expect(commands.filter((type) => type === 'task.assign')).toHaveLength(0);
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

  it('钉四：allowedPaths 尾缀 /** —— reports/** 覆盖 brief 交付路径（真实误拒样例放行，零副作用受理）', async () => {
    addMission('- 交付 `reports/weak-model/x.md` 与 `reports/y.md`');
    const result = await assign({ mission_id: MISSION_ID, allowedPaths: ['reports/**'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('钉五：裸前缀路径段边界回归 —— allowedPaths reports 不覆盖 reports-x 交付（既有拒单口径不回退）', async () => {
    addMission('- `reports-x/a.md`');
    const error = await rejection({ mission_id: MISSION_ID, allowedPaths: ['reports'] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toMatchObject({
      reason: 'deliverable_scope_violation',
      uncoveredDeliverables: ['reports-x/a.md'],
    });
    expectZeroSideEffects();
  });

  it('钉六：单星 allowedPaths reports/* 在合同面被拒（invalid_arguments 点名原条目，不到判定层）', async () => {
    addMission('- `reports/y.md`');
    const error = await rejection({ mission_id: MISSION_ID, allowedPaths: ['reports/*'] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('reports/*');
    expect(error.message).toContain('通配符');
    expectZeroSideEffects();
  });

  it('钉七：forbidden 侧同语义 —— allowed reports/** 撞 forbidden reports/secret 是收窄（放行）', async () => {
    addMission('- `reports/weak-model/x.md`');
    const result = await assign({
      mission_id: MISSION_ID,
      allowedPaths: ['reports/**'],
      forbiddenPaths: ['reports/secret'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('钉七之二：forbidden 压住尾缀 glob 合同 —— allowed reports/** 撞 forbidden reports 判自相矛盾拒收', async () => {
    addMission('- `reports/weak-model/x.md`');
    const error = await rejection({
      mission_id: MISSION_ID,
      allowedPaths: ['reports/**'],
      forbiddenPaths: ['reports'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('写范围合同自相矛盾');
    expect(error.message).toContain('allowedPaths「reports」');
    expectZeroSideEffects();
  });

  it('钉八：占位形态交付路径的目录没进合同 ⇒ 拒收并点名缺失目录，零副作用', async () => {
    addMission('- 交付 `reports/weak-model/task_<id>.md`');
    const error = await rejection({ mission_id: MISSION_ID, allowedPaths: ['src'] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('占位形态按前缀目录归口校验');
    expect(error.message).toContain('reports/weak-model');
    expect(error.details).toMatchObject({
      reason: 'deliverable_scope_violation',
      uncoveredDeliverables: ['reports/weak-model/task_<id>.md'],
    });
    expectZeroSideEffects();
  });

  it('钉八之二：前缀目录进了合同 ⇒ 放行（不冤杀占位形态交付物）', async () => {
    addMission('- 交付 `reports/weak-model/task_<id>.md`');
    const result = await assign({
      mission_id: MISSION_ID,
      allowedPaths: ['reports/weak-model'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});
