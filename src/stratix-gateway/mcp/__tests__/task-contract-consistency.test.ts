/**
 * 文件职责：**派单合同一致性预检**的单测 ——
 *   验收命令里 jest 显式引用的仓内路径必须落在合同的 allowedPaths 之内；
 *   越界 ⇒ 派单入口零副作用拒派；显式豁免 ⇒ 放行但必须留痕。
 *
 * 事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：
 *   验收命令钉成
 *     `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
 *   而同一份合同的 allowedPaths 不含 src/stratix-gateway/** ⇒ worker 无权改那份测试文件
 *   ⇒ 任务注定 failed（白烧 10 分钟），还连坐取消编组。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒派必须真的没建单、没占角色（零副作用是本预检的卖点）；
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
import {
  extractVerificationPathReferences,
  findContractMismatchFindings,
  formatContractMismatchExemption,
  formatContractMismatchViolation,
  type ContractMismatchFinding,
} from '../tools/contract-consistency';
import { taskAssignTool } from '../tools/task';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');

/** 事故原型里的验收命令（引用了合同无权写的 gateway 测试文件）。 */
const ACCIDENT_COMMAND =
  'npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent';

/** 事故原型的合同面（不含 src/stratix-gateway/**）。 */
const ACCIDENT_ALLOWED_PATHS = [
  'src/app/services',
  'src/app/__tests__',
  'src/hud/lib',
  'src/hud/__tests__',
  'src/hud/panels',
  'reports/weak-model',
];

interface ReferenceVector {
  readonly command: string;
  readonly expected: readonly string[];
}

/** 引用提取的判定向量（jest 位置参数 / 旗标值 / 归一化 / 不算引用）。 */
const REFERENCE_VECTORS: readonly ReferenceVector[] = [
  // 事故原型：两个位置参数（`…` 那一段也是仓内相对路径形态）。
  {
    command: ACCIDENT_COMMAND,
    expected: ['src/app/__tests__/…', 'src/stratix-gateway/api/routes/__tests__/team-previews.test.ts'],
  },
  // 裸 jest / npx jest / 本地二进制三种形态都认。
  { command: 'jest src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  {
    command: './node_modules/.bin/jest src/app/__tests__/x.test.ts',
    expected: ['src/app/__tests__/x.test.ts'],
  },
  // 目录也算引用（允许是文件或目录）。
  { command: 'npx jest src/app/__tests__', expected: ['src/app/__tests__'] },
  // `./` 前缀归一 + 重复斜杠 + 尾斜杠归一。
  { command: 'npx jest ./src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest src//app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest src/app/__tests__/', expected: ['src/app/__tests__'] },
  // 旗标不算引用；取值型旗标的值也不算引用（配置路径不是被验证的文件）。
  { command: 'npx jest --silent src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest --config jest.config.js src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest --config config/jest.config.js src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  // 不带路径的命令不算引用。
  { command: 'npm run typecheck', expected: [] },
  { command: 'npm test', expected: [] },
  { command: 'npx tsc --noEmit', expected: [] },
  { command: 'node scripts/check-python-selftests.mjs', expected: [] },
  // 复合命令：只有 jest 那一段算引用。
  { command: 'npm run typecheck && npx jest src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
  { command: 'npx jest src/app/__tests__/x.test.ts && npm run build', expected: ['src/app/__tests__/x.test.ts'] },
  // 判不准的形态不提取：绝对路径、家目录、环境变量、glob、越界段。
  { command: 'npx jest /etc/passwd', expected: [] },
  { command: 'npx jest ~/notes.md', expected: [] },
  { command: 'npx jest $HOME/notes.md', expected: [] },
  { command: 'npx jest "src/app/**/*.test.ts"', expected: [] },
  { command: 'npx jest ../outside/x.test.ts', expected: [] },
  // 裸词（无目录段、末段不像文件名）不算路径引用。
  { command: 'npx jest __tests__', expected: [] },
  // 末段像文件名的单段也算引用（允许是文件）。
  { command: 'npx jest root.test.ts', expected: ['root.test.ts'] },
  // 重定向目标不是仓内路径引用（task_1797569090089_52）：`2>/dev/null` 是重定向目标，
  //   不是被验证的文件 —— 不该被要求补进 allowedPaths（同日实测的冤杀）。
  {
    command: 'npx jest src/app/__tests__/x.test.ts 2>/dev/null',
    expected: ['src/app/__tests__/x.test.ts'],
  },
  {
    command: 'npx jest 2>/dev/null src/app/__tests__/x.test.ts',
    expected: ['src/app/__tests__/x.test.ts'],
  },
  {
    command: 'npx jest src/app/__tests__/x.test.ts > out.txt',
    expected: ['src/app/__tests__/x.test.ts'],
  },
  {
    command: 'npx jest src/app/__tests__/x.test.ts 2>&1',
    expected: ['src/app/__tests__/x.test.ts'],
  },
  // `!` 是 shell 逻辑非（前缀操作符），不是路径引用。
  { command: '! npx jest src/app/__tests__/x.test.ts', expected: ['src/app/__tests__/x.test.ts'] },
];

interface MismatchVector {
  readonly commands: readonly string[];
  readonly allowedPaths: readonly string[];
  /** 期望的越界路径清单（保序）。 */
  readonly expected: readonly string[];
}

const MISMATCH_VECTORS: readonly MismatchVector[] = [
  // 事故原型：多路径部分越界（第一个在合同内、第二个在合同外）。
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ACCIDENT_ALLOWED_PATHS,
    expected: ['src/stratix-gateway/api/routes/__tests__/team-previews.test.ts'],
  },
  // 全部在合同内 ⇒ 零命中。
  {
    commands: ['npx jest src/app/__tests__/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // 精确相等也算命中（allowedPaths 可以直接写那个文件）。
  {
    commands: ['npx jest src/app/__tests__/x.test.ts'],
    allowedPaths: ['src/app/__tests__/x.test.ts'],
    expected: [],
  },
  // 目录前缀命中目录引用。
  {
    commands: ['npx jest src/app/__tests__'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // 尾缀 glob 折叠（dir/** ≡ dir）。
  {
    commands: ['npx jest src/app/__tests__/x.test.ts'],
    allowedPaths: ['src/app/**'],
    expected: [],
  },
  // 路径段前缀比：src/app 不压 src/application（不误伤）。
  {
    commands: ['npx jest src/application/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: ['src/application/x.test.ts'],
  },
  // 多个引用、多个越界 ⇒ 逐条点名。
  {
    commands: ['npx jest src/a/x.test.ts src/b/y.test.ts src/c/z.test.ts'],
    allowedPaths: ['src/a'],
    expected: ['src/b/y.test.ts', 'src/c/z.test.ts'],
  },
  // 不带路径的命令不误伤（typecheck / npm test）。
  {
    commands: ['npm run typecheck', 'npm test', 'npx tsc --noEmit'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // `./` 前缀归一后再判覆盖。
  {
    commands: ['npx jest ./src/app/__tests__/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  {
    commands: ['npx jest ./src/other/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: ['src/other/x.test.ts'],
  },
  // 重定向修正（task_1797569090089_52）：重定向目标不算引用 ⇒ 不产生越界。
  {
    commands: ['npx jest src/app/__tests__/x.test.ts 2>/dev/null'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  {
    commands: ['npx jest 2>/dev/null src/app/__tests__/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  {
    commands: ['npx jest src/app/__tests__/x.test.ts > out.txt'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // 真越界 + 重定向：修正不放宽覆盖判定。
  {
    commands: ['npx jest src/other/x.test.ts 2>/dev/null'],
    allowedPaths: ['src/app'],
    expected: ['src/other/x.test.ts'],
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

/** 跑脚本层的本地预检（不真发 assign：driver_claim 桩抛错即停）。 */
function runDispatchPreflight(
  commands: readonly string[],
  allowedPaths: readonly string[],
  extraArgs: readonly string[] = [],
): ScriptRun {
  const promptFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-contract-consistency-')),
    'prompt.md',
  );
  fs.writeFileSync(promptFile, '派单合同一致性预检\n', 'utf8');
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
    ...commands.flatMap((command) => ['--verification-command', command]),
    ...allowedPaths.flatMap((entry) => ['--allowed-path', entry]),
    ...extraArgs,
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

describe('验收命令引用提取（纯函数）', () => {
  it.each(REFERENCE_VECTORS)('判定向量「$command」', ({ command, expected }) => {
    expect(extractVerificationPathReferences(command)).toEqual(expected);
  });

  it('typecheck / npm run 这类不带路径的命令不算引用', () => {
    expect(extractVerificationPathReferences('npm run typecheck')).toEqual([]);
    expect(extractVerificationPathReferences('npm run -s typecheck && npm test')).toEqual([]);
  });
});

describe('合同一致性判定（纯函数）', () => {
  it.each(MISMATCH_VECTORS)(
    '判定向量（命令 $commands / 合同 $allowedPaths）',
    ({ commands, allowedPaths, expected }) => {
      const findings = findContractMismatchFindings(commands, allowedPaths);
      expect(findings.map((finding) => finding.path)).toEqual(expected);
    },
  );

  it('越界项带出命不中的 allowedPaths（details 要点名那把尺子）', () => {
    const findings = findContractMismatchFindings([ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS);
    expect(findings).toHaveLength(1);
    expect(findings[0].command).toBe(ACCIDENT_COMMAND);
    expect(findings[0].path).toBe('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(findings[0].allowedPaths).toEqual(ACCIDENT_ALLOWED_PATHS);
  });

  it('两层判定与文案逐字同源（脚本层 ↔ MCP 层）', () => {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'vectors = json.loads(sys.argv[1])',
      'out = []',
      'for vector in vectors:',
      '    findings = dispatch.find_contract_mismatch_findings(',
      '        vector["commands"], vector["allowedPaths"])',
      '    out.append({',
      '        "findings": findings,',
      '        "violation": dispatch.contract_mismatch_violation_message(findings) if findings else None,',
      '        "exemption": dispatch.contract_mismatch_exemption_message(findings) if findings else None,',
      '    })',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const vectors = MISMATCH_VECTORS.map((vector) => ({
      commands: vector.commands,
      allowedPaths: vector.allowedPaths,
    }));
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(vectors)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonSide = JSON.parse(result.stdout) as Array<{
      findings: ContractMismatchFinding[];
      violation: string | null;
      exemption: string | null;
    }>;
    const tsSide = vectors.map((vector) => {
      const findings = findContractMismatchFindings(vector.commands, vector.allowedPaths);
      return {
        findings,
        violation: findings.length > 0 ? formatContractMismatchViolation(findings) : null,
        exemption: findings.length > 0 ? formatContractMismatchExemption(findings) : null,
      };
    });
    expect(pythonSide).toEqual(tsSide);
    // 拒收文案必须点名越界路径与「本次不派单」；豁免文案必须点名「放行（审计留痕）」。
    const violation = tsSide.find((item) => item.violation !== null)?.violation ?? '';
    expect(violation).toContain('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(violation).toContain('本次不派单');
    const exemption = tsSide.find((item) => item.exemption !== null)?.exemption ?? '';
    expect(exemption).toContain('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(exemption).toContain('放行（审计留痕）');
  });
});

describe('stratix_task_assign 的合同一致性预检', () => {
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
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-contract-audit-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单合同一致性预检',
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

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it('越界引用：零副作用拒派并逐条点名', async () => {
    const error = await rejection({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(error.message).toContain('本次不派单');
    expect(error.details).toMatchObject({
      reason: 'verification_command_path_outside_allowed',
      paths: ['src/stratix-gateway/api/routes/__tests__/team-previews.test.ts'],
    });
    expectZeroSideEffects();
  });

  it('多路径部分越界：只点名越界的那条（在合同内的不误伤）', async () => {
    const error = await rejection({
      verificationCommands: ['npx jest src/app/__tests__/x.test.ts src/hud/panels/y.test.ts'],
      allowedPaths: ['src/app/__tests__'],
    });

    expect(error.details).toMatchObject({ paths: ['src/hud/panels/y.test.ts'] });
    // 拒收文案逐条点名的是**越界**那条（在合同内的那条不单独成句）。
    expect(error.message).toContain('引用路径 src/hud/panels/y.test.ts');
    expect(error.message).not.toContain('引用路径 src/app/__tests__/x.test.ts');
    expectZeroSideEffects();
  });

  it('合法路径：照派（零键，回执形状不变）', async () => {
    const result = await assign({
      verificationCommands: ['npx jest src/app/__tests__/x.test.ts'],
      allowedPaths: ['src/app'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.contract_mismatch_exemption).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('typecheck 类命令不误伤：照派', async () => {
    const result = await assign({
      verificationCommands: ['npm run -s typecheck', 'npm test'],
      allowedPaths: ['src/app'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.contract_mismatch_exemption).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('./ 前缀归一：归一后落在合同内 ⇒ 照派', async () => {
    const result = await assign({
      verificationCommands: ['npx jest ./src/app/__tests__/x.test.ts'],
      allowedPaths: ['src/app'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.contract_mismatch_exemption).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('显式豁免：放行 + 回执留痕（谁/何时/哪些越界路径）', async () => {
    const result = await assign({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
      allowContractMismatch: true,
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    const exemption = data.contract_mismatch_exemption as {
      status: string;
      at: number;
      actor: string;
      origin: string;
      task_id: string;
      paths: string[];
      commands: string[];
      allowed_paths: string[];
      exemption: string;
    };
    expect(exemption.status).toBe('allowed_contract_mismatch');
    expect(exemption.paths).toEqual(['src/stratix-gateway/api/routes/__tests__/team-previews.test.ts']);
    expect(exemption.commands).toEqual([ACCIDENT_COMMAND]);
    // 合同面生效的 allowedPaths = 显式条目 ⊕ 组合根接线缺省写域（派生条目也在内）——
    //   显式条目一条不缺地落在里面才算数。
    for (const entry of ACCIDENT_ALLOWED_PATHS) {
      expect(exemption.allowed_paths).toContain(entry);
    }
    expect(exemption.actor).toBeTruthy();
    expect(exemption.origin).toBeTruthy();
    expect(exemption.task_id).toBeTruthy();
    expect(typeof exemption.at).toBe('number');
    expect(exemption.exemption).toContain('放行（审计留痕）');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('显式豁免：审计台账追加一行（谁、何时、哪些越界路径）', async () => {
    const result = await assign({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
      allowContractMismatch: true,
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    const taskId = (data.task_id as string);
    const auditPath = path.join(dataDir, 'contract-mismatch-audit.jsonl');
    const lines = fs.readFileSync(auditPath, 'utf8').split('\n').filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]) as {
      kind: string;
      at: number;
      actor: string;
      origin: string;
      taskId: string | null;
      paths: string[];
      commands: string[];
      allowedPaths: string[];
    };
    expect(line.kind).toBe('contract_mismatch_exemption');
    expect(line.taskId).toBe(taskId);
    expect(line.paths).toEqual(['src/stratix-gateway/api/routes/__tests__/team-previews.test.ts']);
    expect(line.commands).toEqual([ACCIDENT_COMMAND]);
    for (const entry of ACCIDENT_ALLOWED_PATHS) {
      expect(line.allowedPaths).toContain(entry);
    }
    expect(line.actor).toBeTruthy();
    expect(line.origin).toBeTruthy();
    expect(typeof line.at).toBe('number');
  });

  it('不豁免：豁免键缺省（false）时仍然拒派', async () => {
    const error = await rejection({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
      allowContractMismatch: false,
    });

    expect(error.code).toBe('invalid_arguments');
    expectZeroSideEffects();
  });
});

describe('脚本层（scripts/stratix-dispatch.py）的合同一致性预检', () => {
  // 说明：桩里 driver_claim 会抛错 ⇒ 放行路径的退出码是 1（driver_claim 失败），
  //   拒派路径的退出码是 2（本地预检拒单）；判定「有没有走到 driver_claim」看 tools。
  it('越界引用：零副作用拒派（不发 driver_claim / assign）', () => {
    const result = runDispatchPreflight([ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(result.stderr).toContain('本次不派单');
    expect(result.tools).toEqual([]);
  });

  it('合法路径：放行（仍走到 driver_claim）', () => {
    const result = runDispatchPreflight(['npx jest src/app/__tests__/x.test.ts'], ['src/app']);

    expect(result.stderr).not.toContain('派单合同一致性预检');
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });

  it('显式豁免（--allow-contract-mismatch）：放行 + stderr 留痕一行', () => {
    const result = runDispatchPreflight(
      [ACCIDENT_COMMAND],
      ACCIDENT_ALLOWED_PATHS,
      ['--allow-contract-mismatch'],
    );

    expect(result.stderr).toContain('派单合同一致性预检');
    expect(result.stderr).toContain('放行（审计留痕）');
    expect(result.stderr).toContain('src/stratix-gateway/api/routes/__tests__/team-previews.test.ts');
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });
});
