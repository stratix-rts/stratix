/**
 * 派单前 deliverables ↔ allowedPaths 覆盖预检。
 * 事故形态：task_1797148263427_15 的 brief 写 reports/weak-model/x.md，
 * 合同却漏列 reports/weak-model，执行者照 brief 交付后被判 write_scope_violation。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import type { McpHost, ToolCallResult } from '../../types';
import { findUncoveredDeliverables, taskAssignTool } from '../task';
import {
  extractDeliverablePaths,
  formatDeliverableScopeViolation,
  splitDeliverablePaths,
} from '../deliverable-intent';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');
const MISSION_ID = 'mission_deliverable_scope';

interface CoverageCase {
  readonly deliverables: unknown;
  readonly allowedPaths: readonly string[];
  readonly uncovered: readonly string[];
}

const COVERAGE_CASES: readonly CoverageCase[] = [
  {
    deliverables: '- `reports/weak-model/x.md`',
    allowedPaths: ['src'],
    uncovered: ['reports/weak-model/x.md'],
  },
  {
    deliverables: '- `reports/weak-model/x.md`',
    allowedPaths: ['reports/weak-model'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/weak-model/x.md`',
    allowedPaths: ['reports/weak-model/x.md'],
    uncovered: [],
  },
  {
    deliverables: '- reports/weak-model/',
    allowedPaths: ['reports'],
    uncovered: [],
  },
  {
    deliverables: '- reports/weak-model-other/x.md',
    allowedPaths: ['reports/weak-model'],
    uncovered: ['reports/weak-model-other/x.md'],
  },
  {
    deliverables: '目录 reports/weak-model 与无扩展名文件 reports/weak-model/README 不作推断',
    allowedPaths: [],
    uncovered: [],
  },
  {
    deliverables: 'https://example.com/a/b.ts -src/a/b.ts ../outside/a.ts /absolute/a.ts',
    allowedPaths: [],
    uncovered: [],
  },
  {
    deliverables: 'reports/a.md，reports/a.md；reports/b/',
    allowedPaths: [],
    uncovered: ['reports/a.md', 'reports/b/'],
  },
  { deliverables: undefined, allowedPaths: [], uncovered: [] },
  // —— 通配残段守卫向量（@since task_1798577569358_3 · mission_1798575544564_13：
  //    mission_1798572022726_45 checkpoint 三连实证的幻影 token：散文里的
  //    `package*.json` / `vendor/**` 相邻词元被旧分词切成 `.json/vendor/` 幻影路径，
  //    ①派单回退「未被 allowedPaths 覆盖：「.json/vendor/」」②交付点验假缺项
  //    「缺 1/4 项交付物：.json/vendor/」。守卫后：散文词元不产幻影 ——
  //    真非法通配符（package*.json 进写范围合同）由合同归一层照旧拒，与本闸无关）——
  {
    deliverables:
      '单 commit；写范围＝src/a/**、reports/weak-model；禁止碰 package*.json/vendor/主检出。',
    allowedPaths: ['src/a', 'reports/weak-model'],
    // mission_45 原型：`.json/vendor/` 不再产出 ⇒ uncovered 为空。
    uncovered: [],
  },
  {
    deliverables: '交付 package*.json/vendor/x 与 reports/a.md',
    allowedPaths: [],
    // 幻影消失，真路径 `reports/a.md` 照旧提取并照旧判覆盖。
    uncovered: ['reports/a.md'],
  },
  {
    deliverables: '禁止碰 package*.json/task_<id>.md',
    allowedPaths: [],
    // 占位残段同型：`.json/task_<id>.md` 不再产出。
    uncovered: [],
  },
  // —— 尾缀 glob 折叠向量（task_1797464265460_23：脚本层预检对齐 MCP 侧 isPathPrefix；
  //    同一组向量 python / TS 两端逐字同判 —— 折叠只影响覆盖判定，报错点名仍是原文）——
  {
    deliverables: '- `reports/weak-model/x.md`\n- `reports/y.md`',
    allowedPaths: ['reports/**'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/a.md`',
    allowedPaths: ['reports**'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/a.md`',
    allowedPaths: ['reports/**/'],
    uncovered: [],
  },
  {
    deliverables: '- `reports-x/a.md`',
    allowedPaths: ['reports/**'],
    uncovered: ['reports-x/a.md'],
  },
  {
    deliverables: '- `reports/y.md`',
    allowedPaths: ['reports/*'],
    uncovered: ['reports/y.md'],
  },
  {
    deliverables: '- `src/comp/y.ts`',
    allowedPaths: ['src/**/y.ts'],
    uncovered: ['src/comp/y.ts'],
  },
  {
    deliverables: '- `docs/note.md`',
    allowedPaths: ['docs/*.md'],
    uncovered: ['docs/note.md'],
  },
  {
    deliverables: '- `src/deep/x.ts`\n- `reports/y.md`',
    allowedPaths: ['**'],
    uncovered: [],
  },
  // —— 占位形态向量（task_1797514271846_72 · mission_1797513983405_90）：占位路径按
  //    **前缀目录归口校验** —— 脚本层与 MCP 层对同一组向量必须逐字同判 ——
  {
    deliverables: '- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['src'],
    uncovered: ['reports/weak-model/task_<id>.md'],
  },
  {
    deliverables: '- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['reports/weak-model'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['reports'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['reports/**'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['reports/perf'],
    uncovered: ['reports/weak-model/task_<id>.md'],
  },
  {
    deliverables: '- `task_<id>.md`',
    allowedPaths: ['src'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/<dir>/x.md`',
    allowedPaths: ['src'],
    uncovered: ['reports/<dir>/x.md'],
  },
  {
    deliverables: '- `reports/<dir>/x.md`',
    allowedPaths: ['reports'],
    uncovered: [],
  },
  {
    deliverables: '- `reports/a.md`\n- `reports/weak-model/task_<id>.md`',
    allowedPaths: ['src'],
    uncovered: ['reports/a.md', 'reports/weak-model/task_<id>.md'],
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

interface ScriptRun {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly tools: readonly string[];
}

function runDispatchPreflight(deliverables: string, allowedPaths: readonly string[]): ScriptRun {
  const promptFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-deliverable-scope-')),
    'prompt.md',
  );
  fs.writeFileSync(promptFile, '交付物写范围预检\n', 'utf8');
  const missionStatus = {
    mission: {
      id: MISSION_ID,
      brief: {
        requirements: '只测预检',
        acceptance: '不发 assign',
        deliverables,
        constraints: '本地构造',
      },
    },
  };
  const harness = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
    'dispatch = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(dispatch)',
    'dispatch.discover = lambda: "local://mcp"',
    'called = []',
    `mission_status = json.loads(${JSON.stringify(JSON.stringify(missionStatus))})`,
    'def fake_call(base, tool, args, timeout=90):',
    '    called.append(tool)',
    '    if tool == "stratix_mission_status":',
    '        return mission_status',
    '    if tool == "stratix_driver_claim":',
    '        raise RuntimeError("DRIVER_CLAIM_REACHED")',
    '    raise RuntimeError("UNEXPECTED_ASSIGN")',
    'dispatch.call = fake_call',
    'status = dispatch.main(sys.argv[1:])',
    'print("TOOLS=" + json.dumps(called))',
    'sys.exit(status)',
  ].join('\n');
  const argv = [
    'assign',
    '--instance', 'wsp_test',
    '--character', 'character_test',
    '--prompt-file', promptFile,
    '--mission-id', MISSION_ID,
    '--verification-command', 'npm test',
    ...allowedPaths.flatMap((entry) => ['--allowed-path', entry]),
  ];
  try {
    const result = spawnSync('python3', ['-c', harness, ...argv], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const toolsLine = (result.stdout ?? '').split('\n').find((line) => line.startsWith('TOOLS='));
    return {
      status: result.status ?? -1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      tools: toolsLine ? JSON.parse(toolsLine.slice('TOOLS='.length)) : [],
    };
  } finally {
    fs.rmSync(path.dirname(promptFile), { recursive: true, force: true });
  }
}

describe('deliverables 路径覆盖纯函数', () => {
  it.each(COVERAGE_CASES)('MCP 判定 %#', ({ deliverables, allowedPaths, uncovered }) => {
    expect(findUncoveredDeliverables(deliverables, allowedPaths)).toEqual(uncovered);
  });

  // 通配残段守卫（@since task_1798577569358_3 · mission_1798575544564_13）：
  // mission_1798572022726_45 checkpoint 三连的幻影 token —— 散文里 `package*.json` 与
  // `vendor/**` 相邻出现时，旧分词在 `*` 处断开、从 `.json` 重新起锚产出 `.json/vendor/`
  // 幻影路径，①被预检拒「未被 allowedPaths 覆盖」②进点验清单假缺「缺 1/4 项交付物」。
  // 钉法：散文措辞不再产出幻影 token；真路径（含强调记号形态）零误杀。
  it('通配残段守卫：package*.json/vendor/ 相邻散文不再产出幻影 token', () => {
    // mission_1798572022726_45 归档 brief.deliverables 终稿（逐字）。
    const mission45Deliverables =
      '单 commit；写范围＝src/stratix-gateway/service/**（workspace prepare 面与其 __tests__）、'
      + 'src/stratix-gateway/mcp/tools/**、scripts/tests、scripts/__tests__、docs/MCP-SPEC.md、'
      + 'reports/weak-model；禁止碰 package*.json/vendor/主检出。';
    const scope = splitDeliverablePaths(mission45Deliverables);
    expect(scope.writePaths).not.toContain('.json/vendor/');
    expect(scope.readPaths).not.toContain('.json/vendor/');
    expect(extractDeliverablePaths(mission45Deliverables)).not.toContain('.json/vendor/');
    // 真路径照常提取（幻影消失 ≠ 全部丢失）。
    expect(scope.writePaths).toEqual(
      expect.arrayContaining(['src/stratix-gateway/service/', 'docs/MCP-SPEC.md']),
    );
    // 单测②③形态：混排文本里幻影消失、真路径保留。
    expect(splitDeliverablePaths('交付 package*.json/vendor/x 与 reports/a.md').writePaths)
      .toEqual(['reports/a.md']);
    expect(splitDeliverablePaths('禁止碰 package*.json/task_<id>.md').writePaths).toEqual([]);
    expect(extractDeliverablePaths('禁止碰 package*.json/task_<id>.md')).toEqual([]);
  });

  it('通配残段守卫不误杀：强调记号与正常路径照常提取', () => {
    // 前字符是 * 但再往前是空白 ⇒ 强调记号里的真路径，照常提取（宁少提取、不误杀）。
    expect(splitDeliverablePaths('强调 *reports/x.md* 保持提取').writePaths)
      .toEqual(['reports/x.md']);
    expect(splitDeliverablePaths('写 package.json 与 vendor/**。').writePaths).toEqual([]);
    // 正常交付零回归。
    expect(extractDeliverablePaths('交付 src/a/b.ts 与 docs/d.md'))
      .toEqual(['src/a/b.ts', 'docs/d.md']);
  });

  it('两侧拒收文案逐字同源（占位形态按前缀目录归口校验）', () => {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'cases = json.loads(sys.argv[1])',
      'print(json.dumps([dispatch.deliverable_scope_violation_message(case["uncovered"]) for case in cases], ensure_ascii=False))',
    ].join('\n');
    const cases = [
      { uncovered: ['reports/weak-model/task_<id>.md'] },
      { uncovered: ['reports/a.md'] },
      { uncovered: ['reports/a.md', 'reports/weak-model/task_<id>.md'] },
    ];
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(cases)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonMessages = JSON.parse(result.stdout);
    expect(pythonMessages).toEqual(
      cases.map((item) => formatDeliverableScopeViolation(item.uncovered)),
    );
    // 占位形态那一行必须点名归口校验与缺失目录（文案退化一眼可见）。
    expect(pythonMessages[0]).toContain('占位形态按前缀目录归口校验');
    expect(pythonMessages[0]).toContain('缺失目录「reports/weak-model」');
  });

  it('脚本层对同一组合同向量给出逐字相同的结果', () => {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'cases = json.loads(sys.argv[1])',
      'print(json.dumps([dispatch.find_uncovered_deliverables(case.get("deliverables"), case["allowedPaths"]) for case in cases], ensure_ascii=False))',
    ].join('\n');
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(COVERAGE_CASES)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(COVERAGE_CASES.map((item) => item.uncovered));
  });
});

describe('stratix_task_assign 的 deliverables 写范围预检', () => {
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

  function addMission(deliverables: string, requirements = '实现交付'): void {
    store.patch({
      missions: [{
        id: MISSION_ID,
        title: '交付物覆盖预检',
        phase: 'running',
        unitIds: [],
        createdAt: 1,
        brief: { requirements, acceptance: '测试通过', deliverables, constraints: '零副作用' },
      }],
    });
  }

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '交付物写范围预检',
      workspace: {},
      allowedPaths: ['src'],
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

  it('task_1797148263427_15 事故形态：漏列 reports/weak-model 时拒收并点名，零副作用', async () => {
    addMission('- `reports/weak-model/x.md`');
    const error = await rejection({ mission_id: MISSION_ID });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('reports/weak-model/x.md');
    expect(error.message).toContain('本次不派单');
    expect(error.details).toMatchObject({
      reason: 'deliverable_scope_violation',
      missionId: MISSION_ID,
      uncoveredDeliverables: ['reports/weak-model/x.md'],
    });
    expectZeroSideEffects();
  });

  it('目录前缀全覆盖时放行', async () => {
    addMission('- `reports/weak-model/x.md`\n- `reports/weak-model/`');
    const result = await assign({
      mission_id: MISSION_ID,
      allowedPaths: ['reports/weak-model'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('不带 mission_id 的派单不受 brief 预检影响', async () => {
    addMission('- `reports/weak-model/x.md`');
    const result = await assign({ allowedPaths: ['src'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks?.[0].missionId ?? null).toBeNull();
  });

  it('只读 deliverables，不扫描 requirements / acceptance 全文', async () => {
    addMission('- `src/a.ts`', 'requirements 提到 reports/not-allowed/y.md 也不参与判定');
    const result = await assign({ mission_id: MISSION_ID, allowedPaths: ['src'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
  });

  it('脚本层用本地 brief JSON 拦截事故形态，未发 driver_claim / assign', () => {
    const result = runDispatchPreflight('- `reports/weak-model/x.md`', ['src']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('reports/weak-model/x.md');
    expect(result.tools).toEqual(['stratix_mission_status']);
    expect(result.stderr).not.toContain('UNEXPECTED_ASSIGN');
  });

  it('脚本层全覆盖时通过本地预检，仍未真发 assign', () => {
    const result = runDispatchPreflight('- `reports/weak-model/x.md`', ['reports/weak-model']);

    expect(result.stderr).not.toContain('brief.deliverables 交付路径未被 allowedPaths 覆盖');
    expect(result.tools).toEqual(['stratix_mission_status', 'stratix_driver_claim']);
    expect(result.stderr).toContain('DRIVER_CLAIM_REACHED');
    expect(result.stderr).not.toContain('UNEXPECTED_ASSIGN');
  });
});
