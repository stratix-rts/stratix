#!/usr/bin/env node
/**
 * 隔离复跑口径的执行器（@since task_1797854254594_12）
 * -------------------------------------------------------------------------------------------
 * 干什么：把「主检出全量红 ⇒ 先隔离复跑 ×2 定性 ⇒ 再定性负载伪红」这条判据**跑成一条命令**。
 *
 * 判据的权威出处：docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）。
 * 口径命令：node scripts/isolate-replay-check.mjs --rounds 2
 *
 * 它做四件事：
 *   ① 前置体检：引擎 dist 构建清单在不在、World 面物化了没（缺了就补齐，补不了就报「环境未备」；
 *      ★ R5 · mission_1798002913055_2：自动补跑物化后必须复跑 backend-face --check，红 ⇒ 中止）； 
 *   ② 按计划跑：每轮 = 各套件**单跑**（隔离）+ **合跑**，轮数默认 2（判据要求 ×2）；
 *   ③ 前后核对**共享可变路径**有没有被别的进程改写（改写了 ⇒ 那轮结果「判不了」，不算红也不算绿）；
 *   ④ 出判定：可判「负载伪红」候选 / 真红 / 判不了（并给出三条硬条件的逐条结论）。
 *
 * 退出码（给门禁/脚本消费）：
 *   0 = 全绿且硬条件齐备 ⇒ 可判「负载伪红」候选
 *   1 = 有用例级红         ⇒ 真红线索（按回归处理）
 *   2 = 环境未备           ⇒ 判不了（先补环境，别当红也别当绿）
 *   3 = 判不了             ⇒ 共享可变路径在复跑期间被改写 / 套件级错误（不是用例红）
 *
 * why 不把「隔离复跑」只写成一句注释：2026-12-21 三例同族负载伪红里，父会话靠经验做隔离复跑定性，
 *   判据没入文档、夹具没加固 ⇒ 每轮重交学费。本脚本把「怎么做」固化成一条可复制粘贴的命令。
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  buildIsolationReplayPlan,
  ISOLATION_REPLAY_CANONICAL_COMMAND,
  ISOLATION_REPLAY_SHARED_MUTABLE_PATHS,
  ISOLATION_REPLAY_TARGET_SUITES,
} from './lib/isolation-replay-plan.ts';
import { parseJestLog } from './lib/jest-log-parse.ts';
import { buildChildEnv, DEFAULT_JEST_HEAP_MB } from './lib/jest-child-env.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JEST_ENTRY = path.join(REPO_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');

/** 本仓钉版 node（CLAUDE.md：node 钉 23.11.1）。 */
const PINNED_NODE_VERSION = '23.11.1';

/** 引擎 dist 的构建清单（指纹套件的被测对象；worktree 默认没有 ⇒ 脚本会先补一次构建）。 */
const ENGINE_MANIFEST_REL = 'packages/task-engine/dist/build-manifest.json';

/** e2e 套件依赖的 World 面物化副本（缺 ⇒ 编译红 TS2307，那是环境型红、不是回归）。 */
const WORLD_MATERIALIZED_REL = 'src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts';

/** 复跑期间必须没被改写的共享可变路径。 */
const WATCHED_PATHS = ISOLATION_REPLAY_SHARED_MUTABLE_PATHS;

function usage() {
  return [
    '用法：node scripts/isolate-replay-check.mjs [选项]',
    '',
    '选项：',
    '  --rounds <n>        复跑轮次（默认 2；判据要求隔离复跑 ×2）',
    '  --max-workers <n>   jest 并发上限（默认 2；本仓硬约束 ≤2）',
    '  --suites <a,b>      目标套件（逗号分隔；默认两套目标套件）',
    '  --json <路径>       判定结果写 JSON',
    '  --dry-run           只打印命令与前置体检，不真跑',
    '  -h, --help          打用法',
    '',
    '权威口径命令：' + ISOLATION_REPLAY_CANONICAL_COMMAND,
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    rounds: 2,
    maxWorkers: 2,
    suites: [...ISOLATION_REPLAY_TARGET_SUITES],
    jsonPath: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--rounds') opts.rounds = Number(argv[++i]);
    else if (arg === '--max-workers') opts.maxWorkers = Number(argv[++i]);
    else if (arg === '--suites') opts.suites = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--json') opts.jsonPath = argv[++i];
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else {
      console.error('[isolation-replay] 不认识的参数：' + arg);
      process.exit(2);
    }
  }
  return opts;
}

function out(line) {
  console.log(line);
}

/**
 * 钉版 node：当前不是 23.11.1 时，尝试用 mise 找到钉版并**原地重启自己**。
 * why：口径命令必须「原样可跑」—— 复制粘贴的那一行不该因为 shell 里的 node 版本不同而行为漂移。
 */
function ensurePinnedNode() {
  if (process.version === 'v' + PINNED_NODE_VERSION) return;
  if (process.env.STRATIX_ISOLATION_REPLAY_REEXEC === '1') {
    out('[isolation-replay] ⚠ 已是重启后的进程，node 仍不是 ' + PINNED_NODE_VERSION + ' ⇒ 继续用当前 node（如实告警）');
    return;
  }
  const mise = spawnSync('mise', ['where', 'node@' + PINNED_NODE_VERSION], { encoding: 'utf8' });
  if (mise.status === 0) {
    const root = String(mise.stdout ?? '').trim().split('\n').pop();
    const binDir = root ? path.join(root, 'bin') : '';
    const nodeBin = binDir ? path.join(binDir, 'node') : '';
    if (nodeBin && existsSync(nodeBin)) {
      out('[isolation-replay] 当前 node=' + process.version + ' ≠ 钉版 ' + PINNED_NODE_VERSION + ' ⇒ 用钉版重启：' + nodeBin);
      const child = spawnSync(nodeBin, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
        stdio: 'inherit',
        env: {
          ...process.env,
          PATH: binDir + path.delimiter + (process.env.PATH ?? ''),
          STRATIX_ISOLATION_REPLAY_REEXEC: '1',
        },
      });
      process.exit(child.status === null ? 1 : child.status);
    }
  }
  out('[isolation-replay] ⚠ 找不到钉版 node@' + PINNED_NODE_VERSION + '（mise where 失败）⇒ 继续用当前 node=' + process.version);
}

/** 本检出是不是「独立 worktree」（共享主检出里跑 ⇒ 共享可变路径被并发改写的风险最高）。 */
function detectCheckoutKind() {
  const gitDir = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const commonDir = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: REPO_ROOT, encoding: 'utf8' });
  if (gitDir.status !== 0 || commonDir.status !== 0) return { kind: 'unknown', detail: 'git 不可用' };
  const g = path.resolve(REPO_ROOT, String(gitDir.stdout).trim());
  const c = path.resolve(REPO_ROOT, String(commonDir.stdout).trim());
  const kind = g === c ? 'primary' : 'linked-worktree';
  return { kind, detail: detail(g, c) };
}

function detail(g, c) {
  return 'git-dir=' + g + ' common-dir=' + c;
}

/** 目录树摘要（相对路径 + 大小 + mtime）⇒ 用来发现「复跑期间被别的进程改写」。 */
function digestTree(relative) {
  const abs = path.join(REPO_ROOT, relative);
  const hash = createHash('sha256');
  let files = 0;
  if (!existsSync(abs)) return { digest: 'absent:' + relative, files: 0 };
  const stack = [abs];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(p);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const st = statSync(p);
        files += 1;
        hash.update(path.relative(REPO_ROOT, p) + '\u0000' + st.size + '\u0000' + st.mtimeMs + '\u0001');
      } catch {
        // 读不到（被并发删了）也算「变了」—— 摘要因此与上一次不同。
        hash.update(path.relative(REPO_ROOT, p) + '\u0000gone\u0001');
      }
    }
  }
  return { digest: hash.digest('hex'), files };
}

/** 共享可变路径的整体快照。 */
function snapshotShared() {
  const parts = WATCHED_PATHS.map((rel) => {
    const d = digestTree(rel);
    return rel + '=' + d.digest + '(' + d.files + ')';
  });
  return { parts };
}

function runCommand(command, args) {
  return spawnSync(command, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: process.env,
    stdio: 'pipe',
  });
}

/** 前置体检：引擎 dist 清单 + World 面物化。缺就补齐；补不了 ⇒ 环境未备。 */
function ensurePreconditions() {
  const notes = [];
  if (!existsSync(path.join(REPO_ROOT, ENGINE_MANIFEST_REL))) {
    out('[isolation-replay] 前置：引擎构建清单缺失 ⇒ 先跑 npm run build:task-engine');
    const build = runCommand('npm', ['run', 'build:task-engine']);
    if (build.status !== 0 || !existsSync(path.join(REPO_ROOT, ENGINE_MANIFEST_REL))) {
      out('[isolation-replay] ✗ 环境未备：npm run build:task-engine 失败 ⇒ 判不了（不是回归）');
      return { ready: false, notes };
    }
    notes.push('已补跑 npm run build:task-engine');
  } else {
    notes.push('引擎构建清单在位（' + ENGINE_MANIFEST_REL + '）');
  }
  if (!existsSync(path.join(REPO_ROOT, WORLD_MATERIALIZED_REL))) {
    out('[isolation-replay] 前置：World 面物化副本缺失 ⇒ 先跑 node scripts/sync-dev-fallback.mjs');
    const sync = runCommand(process.execPath, [path.join(REPO_ROOT, 'scripts', 'sync-dev-fallback.mjs')]);
    if (!existsSync(path.join(REPO_ROOT, WORLD_MATERIALIZED_REL))) {
      out('[isolation-replay] ✗ 环境未备：World 面物化失败（TS2307 编译红属于环境型红，不是回归）');
      out('[isolation-replay]   对端仓候选：--world <stratix-world 路径> / STRATIX_WORLD_PATH=<路径>');
      if (sync.stdout) out(String(sync.stdout).trim());
      if (sync.stderr) out(String(sync.stderr).trim());
      return { ready: false, notes };
    }
    notes.push('已补跑 scripts/sync-dev-fallback.mjs');
    // ★ R5 复验闭环（mission_1798002913055_2 · 2026-12-23 拒启事故）：
    //   物化副本落进面树（src/world/planet-bundle/** 等）而 backend-face 自检还按「归属未知」判死
    //   ⇒ 不能带病起复跑。物化后必须复跑 node scripts/repo-split/backend-face.mjs --check：
    //   红（未登记副本判死 / 排除面漂移）⇒ ready:false ⇒ main 返回非 0 中止；绿 ⇒ 继续。
    const faceCheck = runCommand(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'repo-split', 'backend-face.mjs'), '--check'],
    );
    if (faceCheck.status !== 0) {
      out(
        '[isolation-replay] ✗ 复验闭环：补跑物化后 backend-face --check 红（exit ' +
          faceCheck.status +
          '）⇒ 中止，不许带病继续',
      );
      if (faceCheck.stdout) out(String(faceCheck.stdout).trim());
      if (faceCheck.stderr) out(String(faceCheck.stderr).trim());
      notes.push('物化后复验 backend-face --check 红 ⇒ 中止');
      return { ready: false, notes };
    }
    notes.push('物化后复验 backend-face --check 绿');
    // ★ R5 豁免可审计：绿跑的豁免清单也透传（复跑日志里能逐条对回 dev-fallback-manifest）。
    if (faceCheck.stdout) {
      for (const line of String(faceCheck.stdout).trim().split('\n')) out('[isolation-replay]   ' + line);
    }
  } else {
    notes.push('World 面物化副本在位（' + WORLD_MATERIALIZED_REL + '）');
  }
  return { ready: true, notes };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    out(usage());
    return 0;
  }

  out('[isolation-replay] 权威口径：' + ISOLATION_REPLAY_CANONICAL_COMMAND);
  out('[isolation-replay] 判据出处：docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）');
  ensurePinnedNode();
  out('[isolation-replay] node = ' + process.version);
  out('[isolation-replay] 检出 = ' + REPO_ROOT);

  const checkout = detectCheckoutKind();
  out('[isolation-replay] 检出形态 = ' + checkout.kind + '（' + checkout.detail + '）');
  if (checkout.kind === 'primary') {
    out('[isolation-replay] ⚠ 本检出不是独立 worktree ⇒ 共享可变路径被并发改写的风险最高');
    out('[isolation-replay]   判「负载伪红」前请换独立 worktree 复跑（判据硬条件 ② 的前提）');
  }

  const pre = ensurePreconditions();
  for (const note of pre.notes) out('[isolation-replay] 前置：' + note);
  if (!pre.ready) return 2;

  const plan = buildIsolationReplayPlan({
    rounds: opts.rounds,
    maxWorkers: opts.maxWorkers,
    suites: opts.suites,
  });
  out('[isolation-replay] 轮次 = ' + plan.rounds + ' · jest 并发 = ' + plan.maxWorkers + ' · 套件 = ' + plan.suites.length);
  out('[isolation-replay] 共享可变路径（复跑期间被改写 ⇒ 判不了）：' + WATCHED_PATHS.join(' / '));

  if (opts.dryRun) {
    out('[isolation-replay] --dry-run：将执行的命令：');
    for (const step of plan.steps) {
      out('  [' + step.label + '] node ' + step.command);
    }
    return 0;
  }

  const steps = [];
  let sharedStable = true;
  const env = buildChildEnv(process.env, DEFAULT_JEST_HEAP_MB);

  for (let round = 0; round < plan.rounds; round += 1) {
    const before = snapshotShared();
    const prefix = '第 ' + (round + 1) + ' 轮';
    const roundSteps = plan.steps.filter((step) => step.label.startsWith(prefix));
    for (const step of roundSteps) {
      out('');
      out('[isolation-replay] ▶ ' + step.label);
      out('[isolation-replay] $ node ' + step.command);
      const startedAt = Date.now();
      const result = spawnSync(process.execPath, [JEST_ENTRY, ...step.argv.slice(1)], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env,
      });
      const durationMs = Date.now() - startedAt;
      const log = String(result.stdout ?? '') + '\n' + String(result.stderr ?? '');
      const summary = parseJestLog(log);
      const record = {
        label: step.label,
        kind: step.kind,
        command: 'node ' + step.command,
        suites: step.suites,
        exitCode: result.status,
        durationMs,
        testsSummary: summary.testsSummary,
        suitesSummary: summary.suitesSummary,
        failedTests: summary.failedTests.map((t) => t.name),
        suiteErrors: summary.suiteErrors.map((e) => e.message),
        failedToRun: summary.suiteErrors.some((e) => e.failedToRun),
      };
      steps.push(record);
      out('[isolation-replay]   → Tests: ' + (summary.testsSummary ?? '(无)')
        + ' · Test Suites: ' + (summary.suitesSummary ?? '(无)')
        + ' · 用时 ' + (durationMs / 1000).toFixed(1) + 's · 退出码 ' + result.status);
      for (const t of record.failedTests) out('[isolation-replay]   ✕ 用例红：' + t);
      for (const e of record.suiteErrors) out('[isolation-replay]   ✕ 套件级错误：' + e);
      if (result.status !== 0 && record.failedTests.length === 0 && record.suiteErrors.length === 0) {
        out('[isolation-replay]   （日志里没抓到失败明细 —— 判不了，原始输出见上面的退出码）');
      }
    }
    const after = snapshotShared();
    const changed = after.parts
      .map((part, index) => (part === before.parts[index] ? null : part))
      .filter(Boolean);
    if (changed.length > 0) {
      sharedStable = false;
      out('');
      out('[isolation-replay] ⚠ 本轮共享可变路径被改写 ⇒ 该轮结果「判不了」（不算红也不算绿）：');
      for (const c of changed) out('[isolation-replay]   ' + c);
    } else {
      out('');
      out('[isolation-replay] ✓ 本轮共享可变路径未被改写');
    }
  }

  const allGreen = steps.every((s) => s.exitCode === 0 && s.failedTests.length === 0);
  const noSuiteLevelError = steps.every((s) => !s.failedToRun);
  const anyAssertionRed = steps.some((s) => s.failedTests.length > 0);

  out('');
  out('=== 隔离复跑判定 ===');
  out('[isolation-replay] 硬条件 ① 隔离复跑 ×' + plan.rounds + ' 全绿：' + (allGreen ? '✅' : '❌'));
  out('[isolation-replay] 硬条件 ② 共享可变路径未被改写：' + (sharedStable ? '✅' : '❌'));
  out('[isolation-replay] 硬条件 ③ 不是套件级错误（compile error / worker OOM / suite failed to run）：' + (noSuiteLevelError ? '✅' : '❌'));

  let verdict;
  let exitCode;
  if (allGreen && sharedStable && noSuiteLevelError) {
    verdict = '可判「负载伪红」候选';
    exitCode = 0;
  } else if (anyAssertionRed) {
    verdict = '真红线索（隔离复跑里同样红 ⇒ 按回归处理）';
    exitCode = 1;
  } else {
    verdict = '判不了（环境未备 / 共享路径被改写 / 套件级错误）—— 既不判伪红也不判真红';
    exitCode = sharedStable && noSuiteLevelError ? 2 : 3;
  }
  out('[isolation-replay] 判定：' + verdict);
  out('[isolation-replay] 后续动作见 docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）');

  const payload = {
    tool: 'isolate-replay-check',
    canonicalCommand: ISOLATION_REPLAY_CANONICAL_COMMAND,
    node: process.version,
    repoRoot: REPO_ROOT,
    checkout,
    rounds: plan.rounds,
    maxWorkers: plan.maxWorkers,
    suites: plan.suites,
    steps,
    sharedPathsStable: sharedStable,
    allGreen,
    noSuiteLevelError,
    verdict,
    exitCode,
  };
  if (opts.jsonPath) {
    writeFileSync(opts.jsonPath, JSON.stringify(payload, null, 2) + '\n');
    out('[isolation-replay] 判定结果已落盘：' + opts.jsonPath);
  }
  return exitCode;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exit(main());
}
