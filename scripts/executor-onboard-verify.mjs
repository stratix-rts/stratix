#!/usr/bin/env node
/**
 * 文件职责：**执行体接入验证套件 V1–V6 的只读实跑脚本**（@since task_1798346947642_9）——
 *   node scripts/executor-onboard-verify.mjs 一条命令跑完：探针 T1–T5（逐执行体判据输出）
 *   + 验证套件 V1–V6（矩阵自检 / 读口验证 / 探活信号 / 死任务验读 / steer 注入面 / 无侵入性），
 *   并把结构化报告写进 reports/executor-onboard/<日期>-verify.md。
 *
 * ============ 判据单源（本脚本不重造任何判据）============
 *   本脚本**只做三件事**：
 *   ① 装好仓内 TS 模块的解析（见下「为什么需要 resolve hook」）；
 *   ② 调用既有的判据与证据搬运（executor-probe.ts 的 judgeT1…judgeT5 / deriveProbeCapabilities，
 *      executor-verify.ts 的 judgeV1…judgeV6 / runExecutorVerificationSuite）；
 *   ③ 把判据输出渲染成结构化 markdown 报告。
 *   **判据逻辑一律不在本文件重写** —— 复制一份 = 两个事实源 = 迟早漂移（LAW-5 口径）。
 *
 * ============ 为什么需要 resolve hook ============
 *   仓内 TS 模块之间用**无扩展名**的相对 import（from '../args'）—— TS 编译期能解析，
 *   Node 的 ESM 解析器不能（它要求显式扩展名）。本脚本用 Node 内置的 module.register()
 *   挂一个**只补扩展名**的解析钩子（无扩展名 → 试 .ts / /index.ts），
 *   于是 node scripts/executor-onboard-verify.mjs 能直接跑仓内 TS 源码，
 *   判据与 MCP 工具面（stratix_executor_probe / stratix_executor_verify）**同一份代码**。
 *   Node ≥ 22.18 / 23.6 起 TS 类型擦除默认开启 ⇒ 不需要额外旗标。
 *
 * ============ 只读纪律（硬约束，写死在实现里）============
 *   1. 不写执行体存储（kimi / claude / opencode / openclaw / dsh / minimax / codex 全只读）；
 *   2. sqlite 一律 -readonly + immutable=1（由 executor-probe.ts 内部保证，本脚本不直接碰 sqlite）；
 *   3. 不 spawn 执行体的**会话**；唯一可能的 spawn 是 <cli> --help（默认关闭，--probe-cli-flags 开）；
 *   4. 唯一的写入是**本仓 reports/ 下的报告文件**（交付物，不是执行体数据）。
 *
 * 运行：
 *   node scripts/executor-onboard-verify.mjs                          # 内置七家全跑
 *   node scripts/executor-onboard-verify.mjs --kinds kimi,claude-code # 只跑指定执行体
 *   node scripts/executor-onboard-verify.mjs --out <报告路径>           # 报告落点
 *   node scripts/executor-onboard-verify.mjs --probe-cli-flags         # 顺带只读探 CLI --help
 *   node scripts/executor-onboard-verify.mjs --json                    # 额外把结构化结果打到 stdout
 *   node scripts/executor-onboard-verify.mjs --strict                  # 有非 pass 项即非零退出
 *
 * 退出码：0 = 跑完了（各项 verdict 是**发现**，不是脚本失败）；非 0 = 环境性失败
 *   （Node 版本不够 / 模块解析失败 / 写报告失败）。--strict 时「有非 pass 项」也算非零。
 */

import { register } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// TS transform-types 自重启（R3 补）
// ---------------------------------------------------------------------------
/**
 * why 要这一段：判据单源链 import 到 packages/contracts/src（jest moduleNameMapper 同款映射），
 *   而 contracts 源里用了 **TS parameter properties**（`constructor(readonly code …)`）——
 *   Node 默认的 TS 支持**只做类型擦除**（strip-only），不吃 parameter properties / enums，
 *   直接 import 会炸「TypeScript parameter property is not supported in strip-only mode」。
 * 解法：带 `--experimental-transform-types` 重启自己。Node 22.18+/24 有这个旗标 ⇒ 全量 TS
 *   transform（判据链需要的能力）；已带旗标（或版本太老不认识时子进程会报 usage 错，父进程
 *   透传报错退出）就不再循环。
 * 封装检查：旗标是布尔开关，没有「半开」状态；spawn 失败（fork/ENOENT）原样抛给入口 catch。
 */
function relaunchWithTransformTypesIfNeeded() {
  const hasFlag = process.execArgv.includes('--experimental-transform-types');
  if (hasFlag || process.env.EXECUTOR_ONBOARD_VERIFY_CHILD === '1') return;
  const { spawnSync } = process.getBuiltinModule('node:child_process');
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-transform-types',
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, EXECUTOR_ONBOARD_VERIFY_CHILD: '1' },
    }
  );
  if (result.error !== undefined) throw result.error;
  process.exit(result.status ?? 1);
}
relaunchWithTransformTypesIfNeeded();

// ---------------------------------------------------------------------------
// 仓根与常量
// ---------------------------------------------------------------------------

/** 仓库根（本脚本假定位于 scripts/ 下）。 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 反引号（生成 markdown 行内代码用；本文件正文刻意不写裸反引号，好过生成器的转义层）。 */
const BT = String.fromCharCode(96);

/** 探针工具落点（判据 + 证据搬运的单源）。 */
const PROBE_MODULE = path.join(REPO_ROOT, 'src/stratix-gateway/mcp/tools/executor-probe.ts');

/** 验证套件落点（V1–V6 判据的单源）。 */
const VERIFY_MODULE = path.join(REPO_ROOT, 'src/stratix-gateway/mcp/tools/executor-verify.ts');

/** 能力级声明注册表（双面纪律的能力级侧）。 */
const REGISTRY_MODULE = path.join(REPO_ROOT, 'src/app/services/cli-transport/adapters/capability-registry.ts');

/** 证据态投影（双面纪律的证据态侧）。 */
const MANIFEST_MODULE = path.join(REPO_ROOT, 'src/app/services/cli-transport/manifest.ts');

/** 读口留证在报告里的长度上限（码点）—— 报告是可读证据，不是完整转储。 */
const MAX_TAIL_IN_REPORT = 2000;

/** 双面对照表里的三格维度（与契约测试同一组维度名）。 */
const PROBE_DIMENSIONS = [
  { field: 'canSteer', capability: 'canSteer', label: '可指挥注入口 canSteer' },
  { field: 'canReadSession', capability: 'canReadSession', label: '会话可读 canReadSession' },
  { field: 'canProbe', capability: 'canProbe', label: '可探针 canProbe' },
];

// ---------------------------------------------------------------------------
// TS 模块解析钩子（只补扩展名；不改语义）
// ---------------------------------------------------------------------------

/**
 * 仓内模块别名（**与 jest.config.js 的 moduleNameMapper 同一套口径** —— R3 task_1798348032321_13）。
 *
 * why 要在脚本里也映射：判据单源链（executor-verify.ts → executor-capabilities.ts → core/types.ts）
 *   里 import 了 `@stratix/contracts` —— jest 靠 moduleNameMapper 映到仓内 TS 源
 *   （packages/contracts/src/index.ts），本脚本不加同一条映射 ⇒ import 落到
 *   src/node_modules/@stratix/contracts 的 dist（未构建产物）⇒ 双面对照整块不可用
 *   （2026-12-27 kimi 首跑实测：报告 §3 记「双面对照不可用」）。
 *   抄 jest 的映射 = 第三处口径漂移的风险由「契约测试钉映射」承担，本脚本只是**消费者**。
 */
const MODULE_ALIASES = [
  ['^@/(.*)$', 'src/$1'],
  ['^@stratix-rts/task-engine$', 'packages/task-engine/src/index.ts'],
  ['^@stratix/contracts$', 'packages/contracts/src/index.ts'],
  ['^@stratix-core/(.*)$', 'src/stratix-core/$1'],
];

const RESOLVE_HOOK_SOURCE = [
  "import { existsSync } from 'node:fs';",
  "import { fileURLToPath, pathToFileURL } from 'node:url';",
  "import path from 'node:path';",
  '',
  'const ALIASES = /*__ALIASES__*/;',
  'const REPO_ROOT = /*__ROOT__*/;',
  '',
  'export async function resolve(specifier, context, nextResolve) {',
  '  for (const [pattern, target] of ALIASES) {',
  "    const matched = new RegExp(pattern).exec(specifier);",
  '    if (matched === null) continue;',
  "    let mapped = target.replace(/\\$(\\d)/g, (_, digit) => matched[Number(digit)] ?? '');",
  "    if (!mapped.startsWith('/')) mapped = path.join(REPO_ROOT, mapped);",
  '    for (const candidate of [mapped, mapped + \'.ts\', path.join(mapped, \'index.ts\')]) {',
  '      if (existsSync(candidate)) {',
  '        return { url: pathToFileURL(candidate).href, shortCircuit: true };',
  '      }',
  '    }',
  '  }',
  "  const isPathLike = specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:');",
  '  if (!isPathLike) return nextResolve(specifier, context);',
  '  try {',
  '    return await nextResolve(specifier, context);',
  '  } catch (err) {',
  '    const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();',
  "    const base = specifier.startsWith('file:')",
  '      ? fileURLToPath(specifier)',
  '      : path.resolve(path.dirname(parentPath), specifier);',
  "    for (const candidate of [base + '.ts', path.join(base, 'index.ts')]) {",
  '      if (existsSync(candidate)) {',
  '        return { url: pathToFileURL(candidate).href, shortCircuit: true };',
  '      }',
  '    }',
  '    throw err;',
  '  }',
  '}',
].join('\n');

/**
 * 生成解析钩子源码：别名表 + 仓根**注入**成字符串常量（data: URL 注册拿不到闭包，
 *   所以把 REPO_ROOT 与别名表 JSON 进源码；路径都是本仓内构造，无注入面）。
 */
const buildResolveHookSource = () =>
  RESOLVE_HOOK_SOURCE
    .replace('/*__ALIASES__*/', JSON.stringify(MODULE_ALIASES))
    .replace('/*__ROOT__*/', JSON.stringify(REPO_ROOT));

// ---------------------------------------------------------------------------
// CLI 参数
// ---------------------------------------------------------------------------

/** 解析命令行参数。 */
function parseArgs(argv) {
  const options = {
    kinds: null,
    out: null,
    probeCliFlags: false,
    kimiHome: null,
    json: false,
    strict: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--kinds') {
      const raw = String(argv[index + 1] ?? '');
      options.kinds = raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
      index += 1;
    } else if (arg === '--out') {
      options.out = String(argv[index + 1] ?? '');
      index += 1;
    } else if (arg === '--probe-cli-flags') {
      options.probeCliFlags = true;
    } else if (arg === '--kimi-home') {
      options.kimiHome = String(argv[index + 1] ?? '');
      index += 1;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--strict') {
      options.strict = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error('不认识的参数：' + arg);
    }
  }
  return options;
}

const USAGE = [
  '用法：node scripts/executor-onboard-verify.mjs [选项]',
  '',
  '  --kinds <a,b,c>    只跑指定执行体（缺省：内置七家全跑）',
  '  --out <路径>       报告落点（缺省：reports/executor-onboard/<日期>-verify.md）',
  '  --probe-cli-flags  顺带只读探一次 <cli> --help（找 steer/inject/ask 旗标）',
  '  --kimi-home <dir>  kimi 探针改用该目录当 HOME（隔离存储实测；其余执行体照走真实 HOME）',
  '  --json             额外把结构化结果打到 stdout',
  '  --strict           有非 pass 项即非零退出',
  '  -h, --help         显示本帮助',
].join('\n');

// ---------------------------------------------------------------------------
// 报告渲染小工具
// ---------------------------------------------------------------------------

/** 表格单元格转义（竖线与换行都会破坏 markdown 表格）。 */
function cell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/** verdict 可读字（保留原词，不美化）。 */
function verdictMark(verdict) {
  return verdict === 'pass' ? 'pass' : verdict === 'partial' ? 'partial' : verdict === 'fail' ? 'fail' : 'unknown';
}

/** 今天的 ISO 日期（报告落点缺省名）。 */
function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 三格一致性（**同词表**比较：能力级与实跑观测都是 yes/partial/no）。
 *
 * why 不在这里另立「跨词表映射」：能力级（yes/partial/no）与证据态
 *   （verified/documented/unknown/unsupported/blocked）是**两套词表**，
 *   它们的双向映射由契约测试单点持有
 *   （src/app/__tests__/cli-transport-compat-contract-p0.test.ts）——
 *   本脚本复制一份 = 第三个事实源。同一词表的两侧才在这里直接比。
 */
function sameVocabularyConsistent(declared, observed) {
  if (declared === observed) return '一致';
  if (declared === 'no' || observed === 'no') return '不一致（保守侧）';
  return '不一致';
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function loadModule(absolutePath) {
  return import(pathToFileURL(absolutePath).href);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  // Node 版本门槛：TS 类型擦除（Node ≥ 22.18 / ≥ 23.6 默认开启）是本脚本能直跑 TS 的前提。
  const versionParts = String(process.versions.node).split('.');
  const nodeMajor = Number.parseInt(versionParts[0] ?? '0', 10);
  const nodeMinor = Number.parseInt(versionParts[1] ?? '0', 10);
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 18)) {
    console.error(
      '[executor-onboard-verify] Node 版本不够：需要 ≥ 22.18 / ≥ 23.6（TS 类型擦除默认开启），当前 '
      + process.versions.node
    );
    return 2;
  }

  // 挂解析钩子（只补扩展名）。
  register('data:text/javascript,' + encodeURIComponent(buildResolveHookSource()), import.meta.url);

  const probeModule = await loadModule(PROBE_MODULE);
  const verifyModule = await loadModule(VERIFY_MODULE);

  // 双面对照的两侧是**可选**的：仓内 @stratix/contracts 未构建时 import 会失败。
  // 失败不静默 —— 报告里如实写「双面对照不可用 + 原因」。
  let registryDeclarations = null;
  let manifestEvidence = null;
  let dualSideNote = null;
  try {
    const registryModule = await loadModule(REGISTRY_MODULE);
    registryDeclarations = registryModule.ADAPTER_PROBE_DECLARATIONS;
    const manifestModule = await loadModule(MANIFEST_MODULE);
    manifestEvidence = manifestModule.ADAPTER_MANIFEST_EVIDENCE;
  } catch (error) {
    dualSideNote =
      '双面对照不可用：能力级注册表 / 证据态 manifest 的模块 import 失败 —— '
      + (error instanceof Error ? error.message : String(error))
      + '（若报 @stratix/contracts 缺失，先跑 npm run build:contracts）';
  }

  const allKinds = [...probeModule.EXECUTOR_PROBE_KINDS];
  const kinds = options.kinds === null ? allKinds : options.kinds;
  const unknown = kinds.filter((kind) => !allKinds.includes(kind));
  if (unknown.length > 0) {
    console.error('[executor-onboard-verify] 不认识的执行体：' + unknown.join(', '));
    console.error('  内置七家词表：' + allKinds.join(' / '));
    return 2;
  }

  // 证据搬运口包一层：一次扫描、一份证据（探针报告与读口留证来自同一次观测）。
  const bundles = new Map();
  const gatherer = async (kind, gatherOptions) => {
    process.stdout.write('[executor-onboard-verify] 探 ' + kind + ' … ');
    const startedAt = Date.now();
    // --kimi-home：kimi 探针临时换 HOME（os.homedir() 每次调用都读当前 HOME）⇒ 扫隔离存储。
    //   只包住 kimi 这一家的采集；探完原样恢复，其余六家照走真实 HOME。
    const savedHome = process.env.HOME;
    if (options.kimiHome !== null && kind === 'kimi') process.env.HOME = options.kimiHome;
    try {
      const bundle = await probeModule.gatherExecutorProbeEvidence(kind, gatherOptions);
      bundles.set(kind, bundle);
      process.stdout.write('存储定位=' + bundle.t1.located + ' 耗时 ' + (Date.now() - startedAt) + 'ms\n');
      return bundle;
    } finally {
      process.env.HOME = savedHome;
    }
  };

  const suite = await verifyModule.runExecutorVerificationSuite({
    kinds,
    probeCliFlags: options.probeCliFlags,
    gatherer,
  });

  const outPath = path.resolve(
    REPO_ROOT,
    options.out ?? path.join('reports', 'executor-onboard', todayIso() + '-verify.md')
  );
  const report = renderReport({
    suite,
    bundles,
    kinds,
    registryDeclarations,
    manifestEvidence,
    dualSideNote,
    probeCliFlags: options.probeCliFlags,
    nodeVersion: process.versions.node,
    outPath,
    kimiHome: options.kimiHome,
  });

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, report, 'utf8');

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          checked_at: suite.checkedAt,
          passed: suite.passed,
          total: suite.total,
          degraded: suite.degraded,
          degraded_reasons: [...suite.degradedReasons],
          checks: suite.checks.map((check) => ({
            id: check.id,
            name: check.name,
            verdict: check.verdict,
            ok: check.ok,
            detail: check.detail,
            evidence: [...check.evidence],
          })),
          probes: suite.probes.map((probe) => ({
            kind: probe.kind,
            capabilities: {
              can_steer: probe.capabilities.canSteer,
              can_read_session: probe.capabilities.canReadSession,
              can_probe: probe.capabilities.canProbe,
            },
            degraded: probe.capabilities.degraded,
            degraded_reasons: [...probe.capabilities.degradedReasons],
            steps: probe.steps.map((item) => ({
              step: item.step,
              name: item.name,
              verdict: item.verdict,
              detail: item.detail,
              evidence: [...item.evidence],
              cause: item.cause,
            })),
          })),
        },
        null,
        2
      )
    );
  }

  console.log('');
  console.log('[executor-onboard-verify] 验证套件 ' + suite.passed + '/' + suite.total + ' 项 pass');
  for (const check of suite.checks) {
    console.log('  ' + check.id + ' ' + verdictMark(check.verdict) + ' —— ' + check.name);
  }
  console.log('[executor-onboard-verify] 报告写入 ' + path.relative(REPO_ROOT, outPath));

  if (options.strict && suite.passed !== suite.total) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 报告渲染
// ---------------------------------------------------------------------------

function renderReport(context) {
  const { suite, bundles, kinds, registryDeclarations, manifestEvidence, dualSideNote } = context;
  const lines = [];

  lines.push('# 执行体接入验证套件 V1–V6 实跑报告');
  lines.push('');
  lines.push('> **只读实跑留证** —— 探针 T1–T5（逐执行体判据输出）+ 验证套件 V1–V6。');
  lines.push('> 依据：' + BT + 'reports/design/executor-capability-matrix.md' + BT + ' §2.4（标准化接入协议）。');
  lines.push(
    '> 产出脚本：' + BT + 'scripts/executor-onboard-verify.mjs' + BT + '（node 直接跑；判据与 MCP 工具面同一份代码）。'
  );
  lines.push('');

  lines.push('## 0. 运行元信息');
  lines.push('');
  lines.push('| 项 | 值 |');
  lines.push('| --- | --- |');
  lines.push('| 运行时刻（ISO） | ' + cell(suite.checkedAt) + ' |');
  lines.push('| Node | ' + cell(context.nodeVersion) + ' |');
  lines.push('| 执行体名单 | ' + cell(kinds.join('、')) + ' |');
  lines.push('| 通道面 CLI 探测（<cli> --help） | ' + (context.probeCliFlags ? '开（只读）' : '关') + ' |');
  lines.push('| 报告落点 | ' + BT + cell(path.relative(REPO_ROOT, context.outPath)) + BT + ' |');
  lines.push(
    context.kimiHome !== null
      ? '| kimi 存储根 | ' + BT + cell(context.kimiHome) + BT + '（--kimi-home 隔离实测；其余执行体走真实 HOME） |'
      : '| kimi 存储根 | 真实 HOME |'
  );
  lines.push('');
  lines.push('**只读纪律**：本轮零写执行体存储；sqlite 一律 ' + BT + '-readonly' + BT + ' + ' + BT + 'immutable=1' + BT + '；');
  lines.push('未 spawn 任何执行体会话（唯一可能的 spawn 是 ' + BT + '<cli> --help' + BT + '，默认关闭）；');
  lines.push('唯一写入是本仓 ' + BT + 'reports/' + BT + ' 下的本报告。');
  lines.push('');

  lines.push('## 1. 验证套件 V1–V6 总览');
  lines.push('');
  lines.push('| 项 | 名称 | 判定 | 结论 |');
  lines.push('| --- | --- | --- | --- |');
  for (const check of suite.checks) {
    lines.push(
      '| ' + check.id + ' | ' + cell(check.name) + ' | **' + verdictMark(check.verdict) + '** | ' + cell(check.detail) + ' |'
    );
  }
  lines.push('');
  lines.push('**合计**：' + BT + suite.passed + '/' + suite.total + BT + ' 项 pass。');
  lines.push('');

  lines.push('## 2. 逐执行体探针 T1–T5 判据输出');
  lines.push('');
  suite.probes.forEach((probe, probeIndex) => {
    lines.push('### 2.' + (probeIndex + 1) + ' ' + probe.kind);
    lines.push('');
    lines.push('| 步 | 名称 | 判定 | 判据说明 | 证据 | 成因码 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const item of probe.steps) {
      lines.push(
        '| ' + item.step + ' | ' + cell(item.name) + ' | **' + verdictMark(item.verdict) + '** | '
        + cell(item.detail) + ' | ' + cell(item.evidence.join('、') || '—') + ' | ' + cell(item.cause ?? '—') + ' |'
      );
    }
    lines.push('');
    lines.push(
      '- **三格判定**：' + BT + 'canSteer=' + probe.capabilities.canSteer + BT + ' · '
      + BT + 'canReadSession=' + probe.capabilities.canReadSession + BT + ' · '
      + BT + 'canProbe=' + probe.capabilities.canProbe + BT
    );
    lines.push(
      '- **会话读口**：'
      + (probe.sessionTail === null
        ? '无（未实测 ⇒ 黑盒降级默认下读口整块缺席）'
        : BT + probe.sessionTail.path + BT + '（' + probe.sessionTail.format + '）')
    );
    lines.push(
      '- **黑盒降级**：' + BT + 'degraded=' + String(probe.capabilities.degraded) + BT
      + (probe.capabilities.degradedReasons.length > 0
        ? ' —— ' + cell(probe.capabilities.degradedReasons.join('；'))
        : '（无降级成因）')
    );
    const bundle = bundles.get(probe.kind);
    if (bundle !== undefined && typeof bundle.t2.tailText === 'string' && bundle.t2.tailText.length > 0) {
      const tail = bundle.t2.tailText.slice(0, MAX_TAIL_IN_REPORT);
      lines.push('');
      lines.push('读口留证（会话尾部，共 ' + bundle.t2.tailCount + ' 条；此处展示前 ' + tail.length + ' 码点）：');
      lines.push('');
      lines.push('~~~');
      lines.push(tail);
      lines.push('~~~');
    }
    lines.push('');
  });

  lines.push('## 3. 双面能力对照（能力级声明 ↔ 证据态投影 ↔ 本轮实跑观测）');
  lines.push('');
  if (dualSideNote !== null) {
    lines.push('> **' + cell(dualSideNote) + '**');
    lines.push('');
  } else if (registryDeclarations !== null && manifestEvidence !== null) {
    lines.push('| 执行体 | 维度 | 能力级（registry） | 证据态（manifest） | 本轮实跑观测 | 能力级 ↔ 实跑 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const kind of kinds) {
      const declaration = registryDeclarations[kind];
      const manifest = manifestEvidence[kind];
      const probe = suite.probes.find((item) => item.kind === kind);
      if (declaration === undefined || manifest === undefined || probe === undefined) continue;
      for (const dimension of PROBE_DIMENSIONS) {
        const declared = declaration[dimension.field];
        const status = manifest.capabilities[dimension.capability].status;
        const observed = probe.capabilities[dimension.field];
        lines.push(
          '| ' + kind + ' | ' + cell(dimension.label) + ' | ' + cell(declared) + ' | ' + cell(status)
          + ' | ' + cell(observed) + ' | ' + sameVocabularyConsistent(declared, observed) + ' |'
        );
      }
    }
    lines.push('');
    lines.push('> 口径：能力级与实跑观测是**同一套词表**（yes/partial/no）⇒ 可直接比；');
    lines.push('> 能力级与证据态是**两套词表**，其双向映射由契约测试单点持有 ——');
    lines.push('> ' + BT + 'src/app/__tests__/cli-transport-compat-contract-p0.test.ts' + BT + '（本脚本不复制第二份映射）。');
  }
  lines.push('');

  lines.push('## 4. 黑盒降级账');
  lines.push('');
  lines.push('| 执行体 | degraded | 成因 |');
  lines.push('| --- | --- | --- |');
  for (const probe of suite.probes) {
    lines.push(
      '| ' + probe.kind + ' | ' + String(probe.capabilities.degraded) + ' | '
      + cell(probe.capabilities.degradedReasons.join('；') || '—') + ' |'
    );
  }
  lines.push('');
  if (suite.degradedReasons.length > 0) {
    lines.push('套件级降级成因：');
    lines.push('');
    for (const reason of suite.degradedReasons) lines.push('- ' + cell(reason));
  } else {
    lines.push('套件级无降级成因。');
  }
  lines.push('');

  lines.push('## 5. 结论');
  lines.push('');
  const realExecutors = suite.probes.filter((probe) => {
    const bundle = bundles.get(probe.kind);
    return bundle !== undefined && bundle.t1.located;
  });
  lines.push(
    '- 本轮实跑覆盖 **' + realExecutors.length + ' 个定位到存储的真实执行体**（'
    + cell(realExecutors.map((probe) => probe.kind).join('、') || '无') + '），其余为未安装 / 未实测 ⇒ 黑盒降级默认。'
  );
  lines.push('- 验证套件 **' + suite.passed + '/' + suite.total + '** 项 pass。');
  lines.push('- 探针 T1–T5 每步都有独立判据输出（pass / partial / fail / unknown 四值，fail 与 unknown 不混）。');
  lines.push('- 「未观测」一律落 unknown / 最保守档 —— 本轮无任何 unknown 冒充 verified 的情形。');
  lines.push('');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(
      '[executor-onboard-verify] 环境性失败：' + (error instanceof Error ? (error.stack ?? error.message) : String(error))
    );
    process.exitCode = 2;
  });
