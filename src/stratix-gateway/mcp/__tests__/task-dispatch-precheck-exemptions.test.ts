/**
 * 文件职责：**派单入口两道预检的显式豁免出口**（@since task_1798222774585_54 ·
 *   mission_1798221630061_45「派单预检 MCP 通道残差：deliverables 闸联动豁免 +
 *   verificationReadonly schema」）。
 *
 * 背景（R1 task_1798217753500_37 已并入 master 294d9041 的残差面）：
 *   R1 在**脚本侧**（scripts/stratix-dispatch.py）修掉三类误报并加了两枚逃生门 ——
 *   `--allow-contract-mismatch`（放行留痕）与 `--verification-readonly`（整段跳过）；
 *   脚本侧还把 `--allow-contract-mismatch` **联动**到 brief.deliverables 覆盖预检
 *   （历史交付路径漏列从拒派降级为警告放行）。MCP 直调通道（stratix_task_assign）
 *   两处残缺：
 *     ① deliverables 闸不联动 —— allowContractMismatch=true 时它仍 invalid_arguments
 *        硬拒（实证 task_1798192047722_6 第二拒：关单验收单的 brief.deliverables
 *        点名历史交付路径 docs/MISSION-GOVERNANCE.md）；
 *     ② inputSchema 缺 verificationReadonly 布尔字段 —— 脚本侧透传的那个键在
 *        MCP 侧没有对应入参（照脚本发过去会被 schema 门拒成 invalid_arguments）。
 *
 * 本文件钉住三件事（= 派单验收 ④）：
 *   A. allowContractMismatch=true ⇒ deliverables 闸降级为**警告放行** + 回执留痕键
 *      （deliverable_scope_exemption）+ console.warn；false / 缺省 ⇒ 照旧硬拒
 *      （reason=deliverable_scope_violation，零副作用）。
 *   B. verificationReadonly=true ⇒ 派单合同一致性预检**整段跳过**（写形状落点不再
 *      要求落在 allowedPaths 内）+ 回执留痕键（verification_readonly）；false /
 *      缺省 ⇒ 照旧硬拒（reason=verification_command_path_outside_allowed）。
 *   C. 两道闸的豁免**只影响派单入口**：G2 交付审计（auditTaskWriteScope）的事后
 *      裁决语义一字不动 —— 本文件不碰它，只钉「入口放宽 ≠ 交付放水」的边界。
 *
 * 跨层同源：两处放行口径与 scripts/stratix-dispatch.py **同源**（脚本侧那两行留痕
 *   与 MCP 侧的 formatter 逐字比对，见末尾「跨层同源守卫」一节）。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）
 *   + 真 mission_create（brief 经编组任务落库，task_assign 挂 mission_id 读到的就是它）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 放行与拒派都必须在真链路上验证（拒派要真的没建单、没占角色）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import type { McpHost, ToolCallResult } from '../types';
import { missionCreateTool } from '../tools/mission';
import {
  formatDeliverableScopeExemption,
  formatVerificationReadonlyExemption,
  taskAssignTool,
} from '../tools/task';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');

/** 不属于快速档的验收命令 —— 不进基线实跑（基线 worktree 里没有 node_modules）。 */
const NEUTRAL_COMMAND = 'node -e "process.exit(0)"';

/**
 * **写形状**验收命令：命令往仓里写一个落点（重定向到 reports/release/）。
 *
 * why 用它钉只读声明：m17 之后只读引用（jest 的被验证对象）不再要求进写域，
 *   真正会撞写范围判据的是**写落点** —— 「验收命令本质只读」的声明正是对它的豁免。
 */
const WRITE_SHAPE_COMMAND = 'npx jest src/app/__tests__/x.test.ts > reports/release/out.json';

/** 写形状落点（不在合同面里）。 */
const WRITE_SHAPE_PATH = 'reports/release/out.json';

/** 实证 task_1798192047722_6 第二拒点名的历史交付路径（关单验收单的 brief.deliverables）。 */
const HISTORICAL_DELIVERABLE = 'docs/MISSION-GOVERNANCE.md';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '按合同执行', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
    ],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('派单入口两道预检的显式豁免出口（@since task_1798222774585_54）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dispatch-exemptions-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /** 建一条带 deliverables 的编组任务（auto_confirm ⇒ running，可挂任务）。 */
  async function makeMissionWithDeliverables(deliverables: string): Promise<string> {
    const result = await missionCreateTool.handler({
      title: '派单豁免出口钉',
      units: ['unit_kimi'],
      auto_confirm: true,
      brief: {
        requirements: '关单验收单（只读验收）',
        acceptance: '验收命令只读，不写仓',
        deliverables,
        constraints: '',
      },
    }, host);
    // 建编组任务本身会发 core 指令（mission.create / assign / confirm）——
    //   清掉计数，零副作用断言只盯**这次派单**这一步。
    dispatch.mockClear();
    return (result.structuredContent as { data: { mission_id: string } }).data.mission_id;
  }

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单入口豁免出口',
      workspace: {},
      allowedPaths: ['src/app'],
      verificationCommands: [NEUTRAL_COMMAND],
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
    // 零副作用 = 没建单、没占角色。
    //   派单失败时工具自己给编组任务**回退相位**（mission.checkpoint /
    //   mission.withdraw-confirm）—— 那是回退，不是占用，不算副作用。
    const dispatchedTypes = dispatch.mock.calls.map((call) => (call[0] as { type: string }).type);
    expect(dispatchedTypes.filter((type) => type.startsWith('task.'))).toEqual([]);
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  // ── 案卷②：deliverables 闸联动豁免 ────────────────────────────────────────
  describe('案卷② brief.deliverables 写域闸 ↔ allowContractMismatch 联动', () => {
    it('★ 显式豁免：闸降级为警告放行 + 回执留痕键（谁/何时/漏列了哪几条）', async () => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const missionId = await makeMissionWithDeliverables(`交付 ${HISTORICAL_DELIVERABLE}`);
      const result = await assign({
        mission_id: missionId,
        allowContractMismatch: true,
      });

      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      const exemption = data.deliverable_scope_exemption as {
        status: string;
        at: number;
        actor: string;
        origin: string;
        task_id: string;
        mission_id: string;
        paths: string[];
        read_deliverables: string[];
        allowed_paths: string[];
        exemption: string;
      };
      expect(exemption).toBeDefined();
      expect(exemption.status).toBe('allowed_deliverable_scope_mismatch');
      // 漏列的交付路径逐条点名（不是「有漏列」这种没有指向的话）。
      expect(exemption.paths).toEqual([HISTORICAL_DELIVERABLE]);
      expect(exemption.mission_id).toBe(missionId);
      expect(exemption.read_deliverables).toEqual([]);
      expect(exemption.allowed_paths).toContain('src/app');
      expect(exemption.task_id).toBeTruthy();
      expect(exemption.actor).toBeTruthy();
      expect(exemption.origin).toBeTruthy();
      expect(typeof exemption.at).toBe('number');
      // 留痕文案点名「警告放行（审计留痕）」与「G2 仍按同一份合同判越界」——
      //   后半句是这道豁免的边界声明（允许派单 ≠ 允许交付）。
      expect(exemption.exemption).toContain('警告放行（审计留痕）');
      expect(exemption.exemption).toContain('G2 交付门禁仍按同一份合同判越界');
      expect(exemption.exemption).toContain(HISTORICAL_DELIVERABLE);
      // console.warn 留痕带既有前缀（与 contract_mismatch_exemption 同款）。
      expect(warning.mock.calls.some((call) => String(call[0]).includes('[Stratix][gateway]'))).toBe(true);
      expect(warning.mock.calls.some((call) => String(call[0]).includes('警告放行（审计留痕）'))).toBe(true);
      // 降级是**放行**：单照样建（不是静默吞掉）。
      expect(store.getState().tasks ?? []).toHaveLength(1);
      warning.mockRestore();
    });

    it('★ 显式 false：照旧硬拒（零副作用，reason=deliverable_scope_violation）', async () => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const missionId = await makeMissionWithDeliverables(`交付 ${HISTORICAL_DELIVERABLE}`);
      const error = await rejection({
        mission_id: missionId,
        allowContractMismatch: false,
      });

      expect(error.code).toBe('invalid_arguments');
      expect(error.message).toContain(HISTORICAL_DELIVERABLE);
      expect(error.message).toContain('本次不派单');
      expect(error.details).toMatchObject({
        reason: 'deliverable_scope_violation',
        missionId,
        uncoveredDeliverables: [HISTORICAL_DELIVERABLE],
      });
      expectZeroSideEffects();
      warning.mockRestore();
    });

    it('★ 缺省（不给该键）：照旧硬拒 —— 豁免必须显式，不做「默认放行」', async () => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const missionId = await makeMissionWithDeliverables(`交付 ${HISTORICAL_DELIVERABLE}`);
      const error = await rejection({ mission_id: missionId });

      expect(error.code).toBe('invalid_arguments');
      expect(error.details).toMatchObject({ reason: 'deliverable_scope_violation' });
      expectZeroSideEffects();
      warning.mockRestore();
    });

    it('豁免只降级这一闸：合同覆盖得住的交付物照旧零告警零键', async () => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const missionId = await makeMissionWithDeliverables('交付 src/app/notes.md');
      const result = await assign({
        mission_id: missionId,
        allowContractMismatch: true,
      });

      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      expect(data.deliverable_scope_exemption).toBeUndefined();
      expect(store.getState().tasks ?? []).toHaveLength(1);
      warning.mockRestore();
    });
  });

  // ── 案卷①：verificationReadonly ──────────────────────────────────────────
  describe('案卷① verificationReadonly ⇒ 合同一致性预检整段跳过', () => {
    it('★ 显式声明只读：写形状落点不再要求写权 + 回执留痕键（点名被放行的引用）', async () => {
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const result = await assign({
        verificationCommands: [WRITE_SHAPE_COMMAND],
        allowedPaths: ['src/app'],
        verificationReadonly: true,
      });

      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      const receipt = data.verification_readonly as {
        status: string;
        at: number;
        actor: string;
        origin: string;
        task_id: string;
        commands: string[];
        released_paths: string[];
        exemption: string;
      };
      expect(receipt).toBeDefined();
      expect(receipt.status).toBe('declared_readonly_verification');
      expect(receipt.released_paths).toEqual([WRITE_SHAPE_PATH]);
      expect(receipt.commands).toEqual([WRITE_SHAPE_COMMAND]);
      expect(receipt.task_id).toBeTruthy();
      expect(receipt.actor).toBeTruthy();
      expect(receipt.origin).toBeTruthy();
      expect(typeof receipt.at).toBe('number');
      expect(receipt.exemption).toBe(formatVerificationReadonlyExemption());
      // 整段跳过 ⇒ 不走「合同不一致豁免」那条路（两道豁免不叠加、不互相顶替）。
      expect(data.contract_mismatch_exemption).toBeUndefined();
      expect(warning.mock.calls.some((call) => String(call[0]).includes('声明只读验收'))).toBe(true);
      expect(store.getState().tasks ?? []).toHaveLength(1);
      warning.mockRestore();
    });

    it('★ 显式 false：照旧硬拒（零副作用，reason=verification_command_path_outside_allowed）', async () => {
      const error = await rejection({
        verificationCommands: [WRITE_SHAPE_COMMAND],
        allowedPaths: ['src/app'],
        verificationReadonly: false,
      });

      expect(error.code).toBe('invalid_arguments');
      expect(error.message).toContain(WRITE_SHAPE_PATH);
      expect(error.message).toContain('本次不派单');
      expect(error.details).toMatchObject({
        reason: 'verification_command_path_outside_allowed',
        paths: [WRITE_SHAPE_PATH],
      });
      expectZeroSideEffects();
    });

    it('★ 缺省：写形状越界照旧硬拒 —— 声明必须显式', async () => {
      const error = await rejection({
        verificationCommands: [WRITE_SHAPE_COMMAND],
        allowedPaths: ['src/app'],
      });

      expect(error.code).toBe('invalid_arguments');
      expect(error.details).toMatchObject({
        reason: 'verification_command_path_outside_allowed',
      });
      expectZeroSideEffects();
    });

    it('只读声明与合同不一致豁免是两条独立出口：声明优先（整段跳过 ⇒ 不出豁免键）', async () => {
      const result = await assign({
        verificationCommands: [WRITE_SHAPE_COMMAND],
        allowedPaths: ['src/app'],
        verificationReadonly: true,
        allowContractMismatch: true,
      });

      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      expect(data.verification_readonly).toBeDefined();
      expect(data.contract_mismatch_exemption).toBeUndefined();
      expect(store.getState().tasks ?? []).toHaveLength(1);
    });
  });

  // ── 回执形状：零命中时连键都不带 ─────────────────────────────────────────
  describe('回执形状（缺省调用逐字不变）', () => {
    it('缺省派单：两把新键都不出现（回执形状与旧版逐字不变）', async () => {
      const result = await assign();

      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      expect(data.verification_readonly).toBeUndefined();
      expect(data.deliverable_scope_exemption).toBeUndefined();
      expect(store.getState().tasks ?? []).toHaveLength(1);
    });

    it('两把新键的键名不带下划线别名残留（回执键是 MCP 侧的 snake 口径，入参是 camel）', async () => {
      const spec = taskAssignTool;
      const properties = (spec.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      // 入参键 = camel（与 scripts/stratix-dispatch.py 透传的请求键逐字一致）。
      expect(Object.keys(properties)).toContain('verificationReadonly');
      expect(Object.keys(properties)).not.toContain('verification_readonly');
    });
  });
});

describe('跨层同源守卫：scripts/stratix-dispatch.py 的两枚逃生门', () => {
  /** 跑脚本层的本地预检（不真发 assign：driver_claim 桩抛错即停）。 */
  function runScriptPreflight(extraArgs: readonly string[]): { status: number; stderr: string } {
    const promptFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dispatch-exemptions-')),
      'prompt.md',
    );
    fs.writeFileSync(promptFile, '派单豁免出口\n', 'utf8');
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'dispatch.discover = lambda: "local://mcp"',
      'called = []',
      'def fake_call(base, tool, args, timeout=90):',
      '    called.append(tool)',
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
      '--verification-command', WRITE_SHAPE_COMMAND,
      '--allowed-path', 'src/app',
      ...extraArgs,
    ];
    try {
      const result = spawnSync('python3', ['-c', harness, ...argv], {
        encoding: 'utf8',
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      return { status: result.status ?? -1, stderr: result.stderr ?? '' };
    } finally {
      fs.rmSync(path.dirname(promptFile), { recursive: true, force: true });
    }
  }

  it('只读声明的留痕文案：两侧逐字同源（脚本侧那一行 = MCP 侧 formatter）', () => {
    const result = runScriptPreflight(['--verification-readonly']);
    const line = result.stderr
      .split('\n')
      .find((item) => item.includes('声明只读验收'));
    expect(line).toBeDefined();
    // 逐字比对（脚本侧那行不带 [Stratix][gateway] 前缀 ⇒ 取行尾比）。
    expect(line!.trim().endsWith(formatVerificationReadonlyExemption())).toBe(true);
    expect(formatVerificationReadonlyExemption()).toBe(
      '派单合同一致性预检：声明只读验收 —— 合同一致性预检跳过（审计留痕）。',
    );
  });

  it('deliverables 豁免的留痕文案：两侧同段同款（尾段逐字一致，头段各说各的调用姿势）', () => {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'cases = json.loads(sys.argv[1])',
      'print(json.dumps([dispatch.deliverable_scope_exemption_message(case["uncovered"]) for case in cases], ensure_ascii=False))',
    ].join('\n');
    const cases = [{ uncovered: [HISTORICAL_DELIVERABLE] }];
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(cases)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonMessages = JSON.parse(result.stdout) as string[];
    const mcpMessage = formatDeliverableScopeExemption([HISTORICAL_DELIVERABLE]);

    // 同段：两侧点名同一条漏列路径、同一句「警告放行（审计留痕）」、
    //   同一句边界声明「G2 交付门禁仍按同一份合同判越界」。
    const TAIL = '；警告放行（审计留痕）。G2 交付门禁仍按同一份合同判越界。';
    expect(pythonMessages[0].endsWith(TAIL)).toBe(true);
    expect(mcpMessage.endsWith(TAIL)).toBe(true);
    expect(pythonMessages[0]).toContain(`「${HISTORICAL_DELIVERABLE}」`);
    expect(mcpMessage).toContain(`「${HISTORICAL_DELIVERABLE}」`);
    // 头段各说各的调用姿势：脚本侧点名旗标名，MCP 侧点名入参名（同一个逃生门）。
    expect(pythonMessages[0]).toContain('--allow-contract-mismatch');
    expect(mcpMessage).toContain('allowContractMismatch');
    // MCP 侧不得出现脚本侧那枚旗标名（MCP 通道里没有这个旗标 —— 说它等于说胡话）。
    expect(mcpMessage).not.toContain('--allow-contract-mismatch');
  });
});
