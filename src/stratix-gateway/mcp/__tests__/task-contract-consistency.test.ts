/**
 * 文件职责：**派单合同一致性预检**的单测 ——
 *   验收命令里**写形状**的落点（命令往仓里写的路径）必须落在合同的 allowedPaths 之内；
 *   越界 ⇒ 派单入口零副作用拒派；显式豁免 ⇒ 放行但必须留痕。
 *
 * 口径变更（@since task_1797926196239_11 · m17 SPEC）：
 *   预检的拦截理由是「worker 无权写这些路径，验收命令注定失败」—— 而**跑测试 /
 *   跑检查只需要读**（`npx jest <测试路径>` 读那份测试文件、跑完不改它）
 *   ⇒ **只读引用不再要求进写域**（放行 + 留痕进 readReferences）；**写形状**
 *   （重定向 / tee / mkdir / touch / cp|mv 的目标）仍要求进写域，拦截零回归。
 *   实证：S1 派单三次 + m18 派单一次（四例真机）—— 只读回归目录被硬塞进写域，
 *   验收命令被迫收缩到写域内单文件，目录级回归退回父会话收割跑（本应 worker 自验）。
 *
 * 事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：
 *   验收命令钉成
 *     `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
 *   而同一份合同的 allowedPaths 不含 src/stratix-gateway/** ⇒ **当年的拦截理由**
 *   是「worker 无权改那份测试文件」—— 按本轮口径，这条是**只读引用** ⇒ 放行
 *   （写落点那侧仍然拦，见 WRITE_SHAPE_* 用例）。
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
  extractDeclaredPathTokens,
  extractVerificationPathReferences,
  extractVerificationReferences,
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

/**
 * **写形状**验收命令：命令往仓里**写**一个落点（重定向到 reports/release/）。
 *
 * why 单列：m17 SPEC 之后，只读引用（jest 的被验证对象）不再要求进写域；
 *   真正要拦的是**写落点** —— worker 无权写它 ⇒ 命令注定失败。
 */
const WRITE_SHAPE_COMMAND =
  'npx jest src/app/__tests__/x.test.ts > reports/release/out.json';

/** 写形状落点（不在合同面里）。 */
const WRITE_SHAPE_PATH = 'reports/release/out.json';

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

/**
 * **两侧口径一致**的判定向量（脚本层 ↔ MCP 层「逐字同源」的比对面）。
 *
 * why（m18 · task_1798217753500_37 更新）：脚本层已按 MCP 侧 m17 口径完成
 *   读/写形状分型镜像同步（此前合同修订回路把 scripts/stratix-dispatch.py
 *   列进 missing_paths，两层曾分叉，由「已知分叉」钉子记账）⇒
 *   比对面扩回**全量**：READ_SHAPE_VECTORS 与 WRITE_SHAPE_VECTORS 一并
 *   纳入「逐字同源」比对（本表只保留两侧共通的基础向量与文案比对面）。
 */
const SHARED_MISMATCH_VECTORS: readonly MismatchVector[] = [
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
  // 重定向修正（task_1797569090089_52）：重定向目标不算**读引用** ⇒ 不产生越界。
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
  // ★ 文案比对面（两侧都命中**同一条**路径 ⇒ 拒收文案逐字可比）：
  //   写落点与只读引用指向同一个仓外文件 ⇒ MCP 层按写形状拦、脚本层按旧口径
  //   按 jest 引用拦 ⇒ 两侧点名同一条路径 ⇒ 文案逐字同源这条断言才有内容
  //   （否则只读引用放行后，两侧文案比对面会空掉）。
  {
    commands: ['npx jest src/other/x.test.ts > src/other/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: ['src/other/x.test.ts'],
  },
];

/**
 * **只读引用**的向量（MCP 层放行；脚本层本轮未同步 ⇒ 见「已知分叉」用例）。
 */
const READ_SHAPE_VECTORS: readonly MismatchVector[] = [
  // ★ 事故原型原样重放：jest 引用合同外的测试文件 ⇒ **只读引用** ⇒ 放行。
  {
    commands: [ACCIDENT_COMMAND],
    allowedPaths: ACCIDENT_ALLOWED_PATHS,
    expected: [],
  },
  // 路径段前缀比：src/app 不压 src/application —— 只读引用不误伤也不拦。
  {
    commands: ['npx jest src/application/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // 多个只读引用、多个在合同外 ⇒ 一条都不拦（跑测试只需要读）。
  {
    commands: ['npx jest src/a/x.test.ts src/b/y.test.ts src/c/z.test.ts'],
    allowedPaths: ['src/a'],
    expected: [],
  },
  {
    commands: ['npx jest ./src/other/x.test.ts'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  {
    commands: ['npx jest src/other/x.test.ts 2>/dev/null'],
    allowedPaths: ['src/app'],
    expected: [],
  },
  // ★ 正则旗标值按**整体**处理：`--testPathPatterns "a|b"` 不拆成两条假路径，
  //   整条正则也不当成一条「怪路径」⇒ 零命中。
  {
    commands: ['npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"'],
    allowedPaths: ['src/app'],
    expected: [],
  },
];

/**
 * **写形状**的向量（命令往仓里写的落点 ⇒ 必须进写域；MCP 层拦）。
 */
const WRITE_SHAPE_VECTORS: readonly MismatchVector[] = [
  {
    commands: [WRITE_SHAPE_COMMAND],
    allowedPaths: ACCIDENT_ALLOWED_PATHS,
    expected: [WRITE_SHAPE_PATH],
  },
  // 写落点在合同内 ⇒ 放行（零命中）。
  {
    commands: [WRITE_SHAPE_COMMAND],
    allowedPaths: [...ACCIDENT_ALLOWED_PATHS, 'reports/release'],
    expected: [],
  },
  // tee 的落点 / mkdir 的目录 / touch 的文件 / cp|mv 的目标 ⇒ 都是写落点。
  {
    commands: ['tee reports/release/out.json < src/app/a.ts'],
    allowedPaths: ['src/app'],
    expected: ['reports/release/out.json'],
  },
  {
    commands: ['mkdir -p reports/release/dir'],
    allowedPaths: ['src/app'],
    expected: ['reports/release/dir'],
  },
  {
    commands: ['touch src/other/a.ts'],
    allowedPaths: ['src/app'],
    expected: ['src/other/a.ts'],
  },
  {
    commands: ['cp /tmp/x src/other/b.ts'],
    allowedPaths: ['src/app'],
    expected: ['src/other/b.ts'],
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
  it.each(SHARED_MISMATCH_VECTORS)(
    '两侧同源向量（命令 $commands / 合同 $allowedPaths）',
    ({ commands, allowedPaths, expected }) => {
      const findings = findContractMismatchFindings(commands, allowedPaths);
      expect(findings.map((finding) => finding.path)).toEqual(expected);
    },
  );

  it.each(READ_SHAPE_VECTORS)(
    '★ 只读引用不拦（命令 $commands / 合同 $allowedPaths）',
    ({ commands, allowedPaths, expected }) => {
      const findings = findContractMismatchFindings(commands, allowedPaths);
      expect(findings.map((finding) => finding.path)).toEqual(expected);
    },
  );

  it.each(WRITE_SHAPE_VECTORS)(
    '★ 写形状仍拦（命令 $commands / 合同 $allowedPaths）',
    ({ commands, allowedPaths, expected }) => {
      const findings = findContractMismatchFindings(commands, allowedPaths);
      expect(findings.map((finding) => finding.path)).toEqual(expected);
    },
  );

  it('越界项带出命不中的 allowedPaths（details 要点名那把尺子）', () => {
    const findings = findContractMismatchFindings([WRITE_SHAPE_COMMAND], ACCIDENT_ALLOWED_PATHS);
    expect(findings).toHaveLength(1);
    expect(findings[0].command).toBe(WRITE_SHAPE_COMMAND);
    expect(findings[0].path).toBe(WRITE_SHAPE_PATH);
    expect(findings[0].allowedPaths).toEqual(ACCIDENT_ALLOWED_PATHS);
  });

  it('★ 只读引用的**形状**看得见（读形状不要求进写域，写形状要）', () => {
    const references = extractVerificationReferences(
      'npx jest src/app/__tests__/x.test.ts > reports/release/out.json',
    );
    expect(references).toEqual([
      { path: 'src/app/__tests__/x.test.ts', shape: 'read' },
      { path: 'reports/release/out.json', shape: 'write' },
    ]);
  });

  it('★ 正则旗标值按**整体**处理（不拆假路径、也不当怪路径）', () => {
    expect(extractVerificationPathReferences(
      'npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"',
    )).toEqual([]);
    expect(extractVerificationPathReferences(
      'npx jest --testMatch "**/*.test.ts" src/app/__tests__/x.test.ts',
    )).toEqual(['src/app/__tests__/x.test.ts']);
  });

  it('两层判定与文案逐字同源（脚本层 ↔ MCP 层 · 全量比对面，m18 同步后）', () => {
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
    // m18（task_1798217753500_37）：脚本层完成读/写形状镜像同步 ⇒ 比对面扩回全量
    //   （SHARED + READ_SHAPE + WRITE_SHAPE；此前的分叉段由下方「口径同源守卫」钉）。
    const vectors = [
      ...SHARED_MISMATCH_VECTORS,
      ...READ_SHAPE_VECTORS,
      ...WRITE_SHAPE_VECTORS,
    ].map((vector) => ({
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
    expect(violation).toContain('src/other/x.test.ts');
    expect(violation).toContain('本次不派单');
    const exemption = tsSide.find((item) => item.exemption !== null)?.exemption ?? '';
    expect(exemption).toContain('src/other/x.test.ts');
    expect(exemption).toContain('放行（审计留痕）');
  });

  it('口径同源守卫（m18 同步后：脚本层不再拦只读引用，写形状仍拦）', () => {
    // why 这条用例是「镜像纪律守卫」：m18（task_1798217753500_37）脚本层已按
    //   MCP 侧 m17 口径完成读/写形状同步 ⇒ 只读引用两侧一致放行、写形状两侧
    //   一致拦截。谁单侧改口径（扩/缩任一层），这条会红 ⇒ 提醒两侧一起改，
    //   并把「逐字同源」比对面重新扩回全量。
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
      '    out.append([finding["path"] for finding in findings])',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const vectors = READ_SHAPE_VECTORS.map((vector) => ({
      commands: vector.commands,
      allowedPaths: vector.allowedPaths,
    }));
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(vectors)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonSide = JSON.parse(result.stdout) as string[][];
    // 脚本层（已同步）：只读引用放行 ⇒ 全部零命中 —— 与 MCP 层同口径。
    expect(pythonSide).toEqual(READ_SHAPE_VECTORS.map(() => []));
    // MCP 层：只读引用放行 ⇒ 零命中（两侧同一句话）。
    expect(findContractMismatchFindings([ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS)).toEqual([]);
    // 写形状对照面：两侧都拦同一条落点（镜像纪律的双向验证）。
    expect(findContractMismatchFindings(
      [WRITE_SHAPE_COMMAND], ACCIDENT_ALLOWED_PATHS,
    ).map((finding) => finding.path)).toEqual([WRITE_SHAPE_PATH]);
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

  it('★ 只读引用不拦：jest 引用合同外的测试目录 ⇒ 照派（零键）', async () => {
    // m17 SPEC 的核心行为变化：跑测试 / 跑检查**只需要读** ⇒ 只读回归目录
    //   不必进写域（进写域 = 污染最小写域；实证 S1 三次 + m18 一次派单）。
    const result = await assign({
      verificationCommands: [ACCIDENT_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.contract_mismatch_exemption).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('★ 正则旗标值不拆假路径：`--testPathPatterns "a|b"` ⇒ 照派', async () => {
    const result = await assign({
      verificationCommands: ['npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"'],
      allowedPaths: ['src/app'],
    });

    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    expect(data.contract_mismatch_exemption).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('★ 写形状仍拦：命令往合同外写 ⇒ 零副作用拒派并逐条点名', async () => {
    const error = await rejection({
      verificationCommands: [WRITE_SHAPE_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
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

  it('多路径部分越界：只点名越界的那条（在合同内的不误伤）', async () => {
    const error = await rejection({
      verificationCommands: [
        'npx jest src/app/__tests__/x.test.ts > src/app/__tests__/out.json',
        'tee src/hud/panels/out.json',
      ],
      allowedPaths: ['src/app/__tests__'],
    });

    expect(error.details).toMatchObject({ paths: ['src/hud/panels/out.json'] });
    // 拒收文案逐条点名的是**越界**那条（在合同内的那条不单独成句）。
    expect(error.message).toContain('引用路径 src/hud/panels/out.json');
    expect(error.message).not.toContain('引用路径 src/app/__tests__/out.json');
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
      verificationCommands: [WRITE_SHAPE_COMMAND],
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
    expect(exemption.paths).toEqual([WRITE_SHAPE_PATH]);
    expect(exemption.commands).toEqual([WRITE_SHAPE_COMMAND]);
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
      verificationCommands: [WRITE_SHAPE_COMMAND],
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
    expect(line.paths).toEqual([WRITE_SHAPE_PATH]);
    expect(line.commands).toEqual([WRITE_SHAPE_COMMAND]);
    for (const entry of ACCIDENT_ALLOWED_PATHS) {
      expect(line.allowedPaths).toContain(entry);
    }
    expect(line.actor).toBeTruthy();
    expect(line.origin).toBeTruthy();
    expect(typeof line.at).toBe('number');
  });

  it('不豁免：豁免键缺省（false）时仍然拒派', async () => {
    const error = await rejection({
      verificationCommands: [WRITE_SHAPE_COMMAND],
      allowedPaths: ACCIDENT_ALLOWED_PATHS,
      allowContractMismatch: false,
    });

    expect(error.code).toBe('invalid_arguments');
    expectZeroSideEffects();
  });
});

describe('脚本层（scripts/stratix-dispatch.py）的合同一致性预检', () => {
  // m18（task_1798217753500_37）口径：脚本层已按 MCP 侧 m17 读/写形状分型完成
  //   镜像同步（此前两层分叉，由「已知分叉」钉子记账，见上方守卫用例）——
  //   只读引用放行、写形状仍拦。下面三条钉脚本层的**当前事实**（新口径）。
  //
  // 说明：桩里 driver_claim 会抛错 ⇒ 放行路径的退出码是 1（driver_claim 失败），
  //   拒派路径的退出码是 2（本地预检拒单）；判定「有没有走到 driver_claim」看 tools。
  it('只读引用：放行（走到 driver_claim；m18 同步后新口径）', () => {
    const result = runDispatchPreflight([ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS);

    expect(result.tools).toEqual(['stratix_driver_claim']);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('本次不派单');
  });

  it('合法路径：放行（仍走到 driver_claim）', () => {
    const result = runDispatchPreflight(['npx jest src/app/__tests__/x.test.ts'], ['src/app']);

    expect(result.stderr).not.toContain('派单合同一致性预检');
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });

  it('写形状越界（重定向落点）：零副作用拒派（不发 driver_claim / assign）', () => {
    const result = runDispatchPreflight([WRITE_SHAPE_COMMAND], ACCIDENT_ALLOWED_PATHS);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(WRITE_SHAPE_PATH);
    expect(result.stderr).toContain('本次不派单');
    expect(result.tools).toEqual([]);
  });

  it('写形状越界 + 显式豁免（--allow-contract-mismatch）：放行 + stderr 留痕一行', () => {
    const result = runDispatchPreflight(
      [WRITE_SHAPE_COMMAND],
      ACCIDENT_ALLOWED_PATHS,
      ['--allow-contract-mismatch'],
    );

    expect(result.stderr).toContain('派单合同一致性预检');
    expect(result.stderr).toContain('放行（审计留痕）');
    expect(result.stderr).toContain(WRITE_SHAPE_COMMAND);
    expect(result.tools).toEqual(['stratix_driver_claim']);
  });

  it('只读声明（--verification-readonly）：写形状预检整段跳过 + stderr 留痕', () => {
    const result = runDispatchPreflight(
      [WRITE_SHAPE_COMMAND],
      ACCIDENT_ALLOWED_PATHS,
      ['--verification-readonly'],
    );

    expect(result.tools).toEqual(['stratix_driver_claim']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('声明只读验收 —— 合同一致性预检跳过（审计留痕）');
    expect(result.stderr).not.toContain('本次不派单');
  });
});

/**
 * 跨层守卫：remove-verb 触发词判定（脚本层 ↔ MCP 层同源 · task_1798222853145_56）。
 *
 * why 这一组落在 MCP 侧测试树：remove-verb 判定（预检 A 的**标识符**通道）只存在
 * 于**脚本层** —— 它要拿基线 git grep 引用处，而 MCP 层的仓视图没有 git 访问面
 * （MCP 层只判**路径词**：FILE_TOKEN_PATTERN / DIR_TOKEN_PATTERN）。于是同一份合同
 * 在两层看到的是两种东西：
 *   · 脚本层：SPEC 正文里的**标识符**（dropSteerDeliveryOutcome）会被 remove-verb
 *     通道点名 —— 真删除意图要判，**纯提及不能判**；
 *   · MCP 层：标识符不是路径词 ⇒ 零 declared_path 落点 ⇒ 零补写域建议。
 * 本组钉住两侧对「纯提及既有 drop 前缀 API 名」的**一致口径**：两侧都不判删除、
 * 都不据此拒派 —— 即本单期望语义「对既有符号名的纯引用（提及 / 调用 / 文档式提及）
 * 不判删除」。
 *
 * 实证（mission_1798208590920_17）：SPEC 散文里引用既有函数名
 * `dropSteerDeliveryOutcome`（steer 交付出队既有函数，词头 drop-）⇒ 旧口径把驼峰
 * 词头当独立删除动词、把名字后半截（SteerDeliveryOutcome）当成被点名的删除对象 ⇒
 * 去基线 grep 该词引用处（src/app/services/task-service.ts）⇒ 该文件不在写范围 ⇒
 * **正常引用即被拒派**。
 */
describe('remove-verb 触发词判定（跨层同源）', () => {
  /** 纯提及：既有 drop 前缀 API 名（实证句式，逐字取自派单文本）。 */
  const PURE_MENTION =
    '实证：SPEC 散文里引用既有函数名 `dropSteerDeliveryOutcome`' +
    '（steer 交付出队既有函数，词头 drop-），remove-verb 判定把它当成' +
    '「要求删除该符号」→ 正常引用即被拒派。';
  /** 对照面：动词真的指向那个符号名 ⇒ 必须仍判删除。 */
  const REAL_DELETE_INTENT = '删除 dropSteerDeliveryOutcome 函数';
  /** 既有符号所在文件（真实仓内位置；纯提及时它**不在**写范围里）。 */
  const EXISTING_SYMBOL_FILE = 'src/app/services/task-service.ts';

  /** 跑脚本层的 remove-verb 判定（真脚本，跨层逐条比对）。 */
  function runScriptRemoveVerb(
    texts: readonly string[],
  ): Array<{ targets: string[][]; warnings: string[] }> {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'texts = json.loads(sys.argv[1])',
      'out = []',
      'for text in texts:',
      '    targets, warnings = dispatch.find_identifier_targets(text)',
      '    out.append({"targets": [list(item) for item in targets], "warnings": warnings})',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(texts)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as Array<{ targets: string[][]; warnings: string[] }>;
  }

  /** 跑脚本层的预检 A 全流程（真仓 + 真基线 ⇒ 引用处越界与否逐条比对）。 */
  function runScriptReferenceCoverage(
    texts: readonly string[],
    allowedPaths: readonly string[],
  ): { violations: string[]; warnings: string[] } {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'texts = json.loads(sys.argv[1])',
      'allowed = json.loads(sys.argv[2])',
      'violations, warnings = dispatch.precheck_reference_coverage(',
      `    texts, allowed, "HEAD", repo_root=${JSON.stringify(REPO_ROOT)})`,
      'print(json.dumps({"violations": violations, "warnings": warnings}, ensure_ascii=False))',
    ].join('\n');
    const result = spawnSync(
      'python3',
      ['-c', harness, JSON.stringify(texts), JSON.stringify(allowedPaths)],
      { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as { violations: string[]; warnings: string[] };
  }

  it('① 纯提及既有 drop 前缀 API 名 ⇒ 脚本层零删除目标（不判删除意图）', () => {
    const [mention] = runScriptRemoveVerb([PURE_MENTION]);
    expect(mention.targets).toEqual([]);
    expect(mention.warnings).toEqual([]);
  });

  it('① 纯提及 ⇒ 预检 A 零违规（该文件不在写范围也不据此拒派）', () => {
    const result = runScriptReferenceCoverage([PURE_MENTION], ['reports/weak-model']);
    expect(result.violations).toEqual([]);
  });

  it('② 对照面：真删除意图仍判删除目标、仍按引用处越界拒派（不放宽）', () => {
    const [realDelete] = runScriptRemoveVerb([REAL_DELETE_INTENT]);
    expect(realDelete.targets).toContainEqual(['remove-verb', 'remove', 'dropSteerDeliveryOutcome']);
    // 驼峰后半截不得再被当成独立删除对象（那正是本单误报的形态）。
    expect(realDelete.targets.map((entry) => entry[2])).not.toContain('SteerDeliveryOutcome');

    const result = runScriptReferenceCoverage([REAL_DELETE_INTENT], ['reports/weak-model']);
    expect(result.violations.join('\n')).toContain(EXISTING_SYMBOL_FILE);
  });

  it('③ MCP 层同源：标识符不是路径词 ⇒ 纯提及零 declared_path 落点', () => {
    const tokens = extractDeclaredPathTokens([PURE_MENTION, REAL_DELETE_INTENT]);
    expect(tokens.map((entry) => entry.token)).not.toContain('dropSteerDeliveryOutcome');
    expect(tokens.map((entry) => entry.token)).not.toContain('SteerDeliveryOutcome');
  });
});
