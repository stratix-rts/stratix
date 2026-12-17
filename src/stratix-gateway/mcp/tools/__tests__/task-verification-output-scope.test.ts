/**
 * 派单前「验收命令自身文件副作用」预检。
 *
 * 事故形态（task_1797504576321_19 · mission_1797506992990_50）：worker 按合同跑
 * 验收命令 scripts/check-python-selftests.mjs，该脚本自身往仓内
 * reports/release-acceptance/ 落 10 份取证文件；合同 allowedPaths 未含该根 ⇒
 * 写范围审计判 write_scope_violation ⇒ 任务 failed、编组 mission_1797503725679_13
 * 连坐 cancelled。预检 A / B 全绿放行 = fail-open 盲区（只管 brief 的交付路径，
 * 不管验收命令自己的落点）。
 *
 * 分型（现行分型）：
 *   A 缺省报告根（default_root）   ⇒ 警告放行 + 回执点名（落点随环境变，判不准）；
 *   B 显式输出路径（explicit_output）⇒ 零副作用拒派（落点写在命令文本里，判得了）。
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
import { taskAssignTool } from '../task';
import {
  findVerificationOutputScopeFindings,
  formatVerificationOutputScopeViolation,
  formatVerificationOutputScopeWarning,
  type VerificationOutputScopeFinding,
} from '../verification-output-scope';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');

/** 事故原型里的验收命令（脚本自身往仓内 reports/release-acceptance/ 落取证文件）。 */
const ACCIDENT_COMMAND = 'node scripts/check-python-selftests.mjs';

interface ScopeVector {
  readonly commands: readonly string[];
  readonly allowedPaths: readonly string[];
  /** 期望的分型清单（kind / root / path）。 */
  readonly expected: readonly Pick<VerificationOutputScopeFinding, 'kind' | 'root' | 'path'>[];
}

const SCOPE_VECTORS: readonly ScopeVector[] = [
  // —— 分型 A：已知脚本的缺省报告根未被覆盖 ⇒ 警告 ——
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ['src'],
    expected: [{ kind: 'default_root', root: 'reports/release-acceptance', path: null }],
  },
  {
    commands: ['npm run -s verify:python-selftests'],
    allowedPaths: ['src'],
    expected: [{ kind: 'default_root', root: 'reports/release-acceptance', path: null }],
  },
  {
    commands: ['node ./scripts/check-python-selftests.mjs --timeout-sec 120'],
    allowedPaths: ['src'],
    expected: [{ kind: 'default_root', root: 'reports/release-acceptance', path: null }],
  },
  // 覆盖了就零命中（含尾缀 glob 与父目录两种写法）。
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ['reports/release-acceptance'],
    expected: [],
  },
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ['reports'],
    expected: [],
  },
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ['reports/**'],
    expected: [],
  },
  // 不认识的命令 ⇒ 不说话（识别不出 ⇒ 放行）。
  {
    commands: ['npm test'],
    allowedPaths: ['src'],
    expected: [],
  },
  {
    commands: ['python3 scripts/tests/test_x.py'],
    allowedPaths: ['src'],
    expected: [],
  },
  // —— 分型 B：命令显式把仓内路径写成输出且未被覆盖 ⇒ 阻断 ——
  {
    commands: [`${ACCIDENT_COMMAND} --out reports/release-acceptance/x.md`],
    allowedPaths: ['src'],
    expected: [{ kind: 'explicit_output', root: null, path: 'reports/release-acceptance/x.md' }],
  },
  {
    commands: [`${ACCIDENT_COMMAND} --json=reports/release-acceptance/x.json`],
    allowedPaths: ['src'],
    expected: [{ kind: 'explicit_output', root: null, path: 'reports/release-acceptance/x.json' }],
  },
  // 显式输出路径被覆盖 ⇒ 零命中（且默认根不再重复报）。
  {
    commands: [`${ACCIDENT_COMMAND} --out reports/release-acceptance/x.md`],
    allowedPaths: ['reports/release-acceptance'],
    expected: [],
  },
  // 仓外落点（绝对路径）判不了 ⇒ 不提取；默认根仍照常判（警告）。
  {
    commands: [`${ACCIDENT_COMMAND} --out /tmp/selftest.md`],
    allowedPaths: ['src'],
    expected: [{ kind: 'default_root', root: 'reports/release-acceptance', path: null }],
  },
  // 格式词不是路径 ⇒ 不提取（否则 `--out json` 会被当成仓根文件）。
  {
    commands: [`${ACCIDENT_COMMAND} --out json`],
    allowedPaths: ['src'],
    expected: [{ kind: 'default_root', root: 'reports/release-acceptance', path: null }],
  },
  // 显式输出路径落在别的目录（不在已知根下）⇒ 只报分型 B。
  {
    commands: [`${ACCIDENT_COMMAND} --out reports/other/x.md`],
    allowedPaths: ['reports/release-acceptance'],
    expected: [{ kind: 'explicit_output', root: null, path: 'reports/other/x.md' }],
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
function runDispatchPreflight(commands: readonly string[], allowedPaths: readonly string[]): ScriptRun {
  const promptFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-verification-output-scope-')),
    'prompt.md',
  );
  fs.writeFileSync(promptFile, '验收命令输出副作用预检\n', 'utf8');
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

describe('验收命令输出副作用纯函数', () => {
  it.each(SCOPE_VECTORS)('判定向量 %#', ({ commands, allowedPaths, expected }) => {
    const findings = findVerificationOutputScopeFindings(commands, allowedPaths);
    expect(findings.map((finding) => ({
      kind: finding.kind,
      root: finding.root,
      path: finding.path,
    }))).toEqual(expected);
  });

  it('命令与脚本字段如实带出（回执点名要靠它）', () => {
    const findings = findVerificationOutputScopeFindings([ACCIDENT_COMMAND], ['src']);
    expect(findings).toHaveLength(1);
    expect(findings[0].command).toBe(ACCIDENT_COMMAND);
    expect(findings[0].script).toBe('scripts/check-python-selftests.mjs');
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
      '    findings = dispatch.find_verification_output_scope_findings(',
      '        vector["commands"], vector["allowedPaths"])',
      '    warnings = [item for item in findings if item["kind"] == "default_root"]',
      '    blocking = [item for item in findings if item["kind"] == "explicit_output"]',
      '    out.append({',
      '        "findings": findings,',
      '        "warning": dispatch.verification_output_scope_warning_message(warnings) if warnings else None,',
      '        "violation": dispatch.verification_output_scope_violation_message(blocking) if blocking else None,',
      '    })',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const vectors = SCOPE_VECTORS.map((vector) => ({
      commands: vector.commands,
      allowedPaths: vector.allowedPaths,
    }));
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(vectors)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonSide = JSON.parse(result.stdout) as Array<{
      findings: VerificationOutputScopeFinding[];
      warning: string | null;
      violation: string | null;
    }>;
    const tsSide = vectors.map((vector) => {
      const findings = findVerificationOutputScopeFindings(vector.commands, vector.allowedPaths);
      const warnings = findings.filter((finding) => finding.kind === 'default_root');
      const blocking = findings.filter((finding) => finding.kind === 'explicit_output');
      return {
        findings,
        warning: warnings.length > 0 ? formatVerificationOutputScopeWarning(warnings) : null,
        violation: blocking.length > 0 ? formatVerificationOutputScopeViolation(blocking) : null,
      };
    });
    expect(pythonSide).toEqual(tsSide);
    // 警告文案必须点名根与「不拦派单」；拒收文案必须点名路径与「本次不派单」。
    const warning = tsSide.find((item) => item.warning !== null)?.warning ?? '';
    expect(warning).toContain('reports/release-acceptance');
    expect(warning).toContain('不拦派单');
    const violation = tsSide.find((item) => item.violation !== null)?.violation ?? '';
    expect(violation).toContain('reports/release-acceptance/x.md');
    expect(violation).toContain('本次不派单');
  });
});

describe('stratix_task_assign 的验收命令输出副作用预检', () => {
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

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '验收命令输出副作用预检',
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

  it('缺报告根：警告放行，回执点名（任务照建）', async () => {
    const result = await assign({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ['src'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.verification_output_scope).toMatchObject({ status: 'warned' });
    expect(JSON.stringify(data.verification_output_scope)).toContain('reports/release-acceptance');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('报告根已覆盖：零告警，回执不带键', async () => {
    const result = await assign({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ['src', 'reports/release-acceptance'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.verification_output_scope).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('显式输出路径未覆盖：零副作用拒派并点名', async () => {
    const error = await rejection({
      verificationCommands: [`${ACCIDENT_COMMAND} --out reports/release-acceptance/x.md`],
      allowedPaths: ['src'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('reports/release-acceptance/x.md');
    expect(error.message).toContain('本次不派单');
    expect(error.details).toMatchObject({ reason: 'verification_output_scope_violation' });
    expectZeroSideEffects();
  });

  it('显式输出路径已覆盖：放行且零告警', async () => {
    const result = await assign({
      verificationCommands: [`${ACCIDENT_COMMAND} --out reports/release-acceptance/x.md`],
      allowedPaths: ['reports/release-acceptance'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.verification_output_scope).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('不认识的验收命令：行为与旧版逐字不变（零键、照派）', async () => {
    const result = await assign({ verificationCommands: ['npm test'], allowedPaths: ['src'] });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.verification_output_scope).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});

describe('脚本层（scripts/stratix-dispatch.py）的输出副作用预检', () => {
  // 说明：桩里 driver_claim 会抛错 ⇒ 放行路径的退出码是 1（driver_claim 失败），
  //   拒派路径的退出码是 2（本地预检拒单）；判定「有没有走到 driver_claim」看 tools。
  it('缺报告根：stderr 警告 + 放行（仍走到 driver_claim）', () => {
    const result = runDispatchPreflight([ACCIDENT_COMMAND], ['src']);

    expect(result.stderr).toContain('验收命令输出副作用预检');
    expect(result.stderr).toContain('reports/release-acceptance');
    expect(result.stderr).toContain('不拦派单');
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });

  it('报告根已覆盖：零告警', () => {
    const result = runDispatchPreflight([ACCIDENT_COMMAND], ['reports/release-acceptance']);

    expect(result.stderr).not.toContain('验收命令输出副作用预检');
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });

  it('显式输出路径未覆盖：零副作用拒派（不发 driver_claim / assign）', () => {
    const result = runDispatchPreflight(
      [`${ACCIDENT_COMMAND} --out reports/release-acceptance/x.md`],
      ['src'],
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('reports/release-acceptance/x.md');
    expect(result.stderr).toContain('本次不派单');
    expect(result.tools).toEqual([]);
  });
});
