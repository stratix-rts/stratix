#!/usr/bin/env node
/**
 * 发版验收链 · python 自测步骤（task_1797440603134_10 · mission_1797439465255_11）
 * ---------------------------------------------------------------------------
 * 事故背景（实证 master 282ac09a）：`python3 -m unittest tests.test_stratix_dispatch`
 * 在 master 上是 4 failures + 6 errors（红），而发版验收链只有 typecheck + jest ——
 * python 自测**从不进验收链**，红着也能发版。
 *
 * 本脚本把仓内全部 python 自测套件并进发版验收链：
 *   · 套件目录：scripts/tests/*.py 与 scripts/__tests__/*.py（按 *.py 收，不碰 .mjs）。
 *   · 两种跑法都跑：
 *       ① 直跑形态：python3 <套件文件>（unittest 自带 main() 或自写 runner）。
 *       ② 模块形态：python3 -m unittest <点号模块名>（仅对 unittest.TestCase 型套件
 *          适用；自写 runner 的文件跑模块形态会 "NO TESTS RAN"，本脚本判为「不适用」
 *          而不是「红」—— 但记在报告里，不许悄悄跳过）。
 *   · 零第三方依赖（node 内置模块 + python3 标准库 unittest）。
 *   · 判定：任一套件任一形态红 / 超时 ⇒ 整体红 ⇒ **退出码非零** ⇒ 验收链挡发版。
 *   · 可读报告：markdown + JSON 两份，逐套件记形态 / 命令 / 退出码 / 耗时 / 判定 / 输出尾行。
 *
 * 取证契约（task_1797507663162_37 修）：红形态的失败明细**必须**带可取证输出 ——
 * stderr 里的 unittest traceback 优先，其次 stdout；确实没产出任何输出时必须显式写
 * 「无输出捕获」，不许出现静默空 ``` 块。
 *   历史事故：渲染端读的是 payload 里并不存在的 run.output 字段（payload 只带 outputTail），
 *   于是 JSON 里有完整 traceback、markdown 失败明细却全空 —— 取证链断在渲染层，不在捕获层。
 *
 * 用法：
 *   node scripts/check-python-selftests.mjs [--repo <仓根>] [--out <md 报告>]
 *       [--json <json 报告>] [--timeout-sec <秒>] [--python <解释器>] [--jobs <并发数>]
 *
 * 环境变量：
 *   SAC_PY_SELFTEST_PYTHON   解释器可执行名（缺省 python3）
 *   SAC_PY_SELFTEST_TIMEOUT  单套件超时秒数（缺省 180）
 *   STRATIX_DATA_DIR         报告缺省落点根：`<STRATIX_DATA_DIR>/artifacts/release-acceptance/`；
 *                            未设 / 相对路径 / 不可写时回退 os.tmpdir()（task_1797502190252_3，
 *                            运行产物绝不落仓库树 —— 实证旧缺省让 git status 被产物持续污染）
 *
 * 退出码：0 = 全绿；1 = 有红 / 超时；2 = 用法错误。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

/** 本脚本所在仓的根（被测树缺省；--repo 只改被测树。报告缺省落点见 defaultArtifactRoot）。 */
export const SELF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 收编 python 自测的目录（相对仓根）。 */
export const SUITE_DIRS = ['scripts/tests', 'scripts/__tests__'];

/**
 * 报告缺省落点（task_1797502190252_3）：数据目录下 `artifacts/release-acceptance/`。
 * 读 `STRATIX_DATA_DIR`（与引擎 runtime-paths 同源；必须是绝对路径，相对路径视为未设）；
 * 未设时回退 `os.tmpdir()`；目录不可写（只读数据目录等）时同样回退 —— 无论哪条路，都不落仓库树。
 * @param {Record<string, string | undefined>} [env] 环境变量（缺省 process.env）
 * @param {string} [fallbackRoot] 回退根（测试注入用；缺省 os.tmpdir()）
 * @returns {string} 缺省的报告目录绝对路径
 */
export function defaultArtifactRoot(env = process.env, fallbackRoot = os.tmpdir()) {
  const dataDir = env.STRATIX_DATA_DIR;
  if (dataDir && path.isAbsolute(dataDir)) {
    const artifacts = path.join(dataDir, 'artifacts', 'release-acceptance');
    try {
      mkdirSync(artifacts, { recursive: true });
      return artifacts;
    } catch {
      // 数据目录只读 / 路径被文件占用等 ⇒ 回退 tmpdir，不挡验收链。
    }
  }
  return path.join(fallbackRoot, 'artifacts', 'release-acceptance');
}

/** 模块形态的判定依据：unittest.TestCase 型套件才跑 `python3 -m unittest <模块>`。 */
const UNITTEST_MARK = 'unittest.TestCase';

/** 直跑形态标签 / 模块形态标签（报告与守卫用例都按这两个字面认）。 */
export const FORM_DIRECT = '直跑';
export const FORM_MODULE = '模块';

/** 单形态 stdout / stderr 各自的捕获上限（字符）——防输出无界增长，超出部分丢弃并记 truncated。 */
export const MAX_CAPTURE_CHARS = 200_000;

/** 报告里每个失败形态展示的尾部行数（够装下 unittest traceback 全貌）。 */
export const DEFAULT_TAIL_LINES = 40;

/** 超时 SIGKILL 之后仍拿不到 close 事件时的强制结算宽限（毫秒）——验收链不许无限期挂死。 */
const KILL_GRACE_MS = 3_000;

const USAGE = `用法：
  node scripts/check-python-selftests.mjs [参数]

参数：
  --repo <目录>        被测树根（缺省本脚本所在仓根）
  --out <文件>         markdown 报告输出路径
                       （缺省 <dataDir>/artifacts/release-acceptance/python-selftests-<时间戳>.md；
                       dataDir = STRATIX_DATA_DIR，未设或不可写时回退 os.tmpdir()，不落仓库树）
  --json <文件>        JSON 报告输出路径（缺省与 --out 同目录同名 .json）
  --timeout-sec <秒>   单套件超时（缺省 180）
  --jobs <并发数>      并发跑的形态数（缺省 4；这些套件是等出来的，并发省墙钟不烧 CPU）
  --python <可执行名>  python 解释器（缺省环境变量 SAC_PY_SELFTEST_PYTHON 或 python3）
  -h/--help            打印本用法

退出码：0 = 全绿；1 = 有红 / 超时；2 = 用法错误。`;

/* ------------------------------------------------------------------ *
 * 纯函数（守卫用例可直接 import）
 * ------------------------------------------------------------------ */

/** 仓根下某个目录里的 python 套件文件（按名排序）。 */
export function listSuiteFiles(repoRoot, suiteDir) {
  const dir = path.join(repoRoot, suiteDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.py'))
    .sort()
    .map((name) => ({
      suiteDir,
      fileName: name,
      absPath: path.join(dir, name),
      relPath: path.posix.join(suiteDir, name),
    }));
}

/** 套件是不是 unittest.TestCase 型（决定模块形态是否适用）。 */
export function isUnittestSuite(absPath) {
  try {
    return readFileSync(absPath, 'utf8').includes(UNITTEST_MARK);
  } catch {
    return false;
  }
}

/** 相对仓根的点号模块名（scripts/tests/test_x.py ⇒ scripts.tests.test_x）。 */
export function moduleNameOf(relPath) {
  return relPath.replace(/\.py$/, '').split('/').join('.');
}

/**
 * 发现全部要跑的「形态」。
 * 返回 [{ suiteDir, fileName, relPath, form, command, args, cwd, applicable }]：
 *   · 直跑形态永远适用；
 *   · 模块形态仅对 unittest.TestCase 型适用；自写 runner 的套件记 applicable=false（报告里可见）。
 */
export function discoverRuns(repoRoot, pythonBin = 'python3') {
  const runs = [];
  for (const suiteDir of SUITE_DIRS) {
    for (const file of listSuiteFiles(repoRoot, suiteDir)) {
      const unittestBased = isUnittestSuite(file.absPath);
      runs.push({
        suiteDir,
        fileName: file.fileName,
        relPath: file.relPath,
        form: FORM_DIRECT,
        command: `${pythonBin} ${file.relPath}`,
        args: [file.relPath],
        cwd: repoRoot,
        applicable: true,
      });
      runs.push({
        suiteDir,
        fileName: file.fileName,
        relPath: file.relPath,
        form: FORM_MODULE,
        command: `${pythonBin} -m unittest ${moduleNameOf(file.relPath)}`,
        args: ['-m', 'unittest', moduleNameOf(file.relPath)],
        cwd: repoRoot,
        applicable: unittestBased,
      });
    }
  }
  return runs;
}

/** 汇总判定：任一「适用且红/超时」的形态 ⇒ 整体红。 */
export function summarize(runs) {
  const applicable = runs.filter((run) => run.applicable);
  const failed = applicable.filter((run) => run.status !== 'green');
  return {
    total: runs.length,
    applicable: applicable.length,
    skipped: runs.length - applicable.length,
    failed: failed.length,
    verdict: failed.length === 0 ? 'green' : 'red',
  };
}

/* ------------------------------------------------------------------ *
 * 执行
 * ------------------------------------------------------------------ */

/** 追加捕获内容并封顶（防无界增长）。 */
function appendCapped(current, chunk, limit) {
  const text = current + chunk;
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

/**
 * 跑一条形态，返回 { rc, durationMs, timedOut, output, stdout, stderr, stdoutTruncated, stderrTruncated }。
 *
 * 捕获链要点（逐条自查过，task_1797507663162_37）：
 *   · stdio 显式 ['ignore','pipe','pipe']：stdin 必须 ignore —— 默认管道既不读也不关，
 *     子进程一旦读 stdin 就会一直挂到超时。
 *   · stdout / stderr 分流捕获 + StringDecoder：多字节字符被 chunk 切开时不会变乱码。
 *   · 结算只认 close 事件（close 在 stdio 流关闭之后才发 ⇒ 数据已收齐），
 *     settled 闸门防 error/close 双触发重复结算。
 *   · 超时 SIGKILL 后给 KILL_GRACE_MS 宽限强制结算：孙子进程若仍攥着管道写端，
 *     close 可能迟迟不来 —— 宁可带差异早失败，不许整条验收链无限期挂死。
 */
export function runOne(run, timeoutMs, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const child = spawn(run.pythonBin, run.args, {
      cwd: run.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (rc, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        rc,
        durationMs: Date.now() - started,
        timedOut,
        output,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      killTimer = setTimeout(() => finish(124, `${stdout}${stderr}`.trimEnd()), KILL_GRACE_MS);
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      const next = appendCapped(stdout, stdoutDecoder.write(chunk), MAX_CAPTURE_CHARS);
      stdout = next.text;
      stdoutTruncated = stdoutTruncated || next.truncated;
    });
    child.stderr?.on('data', (chunk) => {
      const next = appendCapped(stderr, stderrDecoder.write(chunk), MAX_CAPTURE_CHARS);
      stderr = next.text;
      stderrTruncated = stderrTruncated || next.truncated;
    });
    child.on('error', (error) =>
      finish(127, `${stdout}${stderr}${String(error?.message ?? error)}`.trimEnd())
    );
    child.on('close', (code) =>
      finish(
        code === null ? (timedOut ? 124 : 1) : code,
        `${stdout}${stdoutDecoder.end()}${stderr}${stderrDecoder.end()}`.trimEnd()
      )
    );
  });
}

/**
 * 并发跑一批形态（默认并发 4 —— 这些套件是「等」出来的，不是烧 CPU 的）。
 * 并发上限可调（--jobs / SAC_PY_SELFTEST_JOBS），避免一次开太多进程压机器。
 */
export async function runAll(runs, jobs, timeoutMs, env, onResult) {
  const queue = runs.map((run, index) => ({ run, index }));
  const worker = async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      const outcome = await runOne(item.run, timeoutMs, env);
      onResult(item.index, item.run, outcome);
    }
  };
  const workerCount = Math.max(1, Math.min(jobs, runs.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

/** 尾行截断（报告可读性）。 */
function tail(text, lines) {
  const all = String(text ?? '').replace(/\s+$/, '').split('\n');
  return all.slice(Math.max(0, all.length - lines)).join('\n');
}

/**
 * 代码块围栏：内容里含 ``` 时自动加长围栏，避免提前闭合把证据撑破。
 */
function fenceFor(text) {
  const runs = String(text ?? '').match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * 失败形态的取证文本（task_1797507663162_37 修）。
 *
 * 历史事故：这里读的是 run.output —— 而 payload 的 runs[] 只有 outputTail，没有 output，
 * 于是 tail(undefined) 恒等于空串，markdown 失败明细永远是空 ``` 块（JSON 里却好端端
 * 留着 traceback）。现在按「payload 里真实存在的字段」取：stderrTail → stdoutTail →
 * outputTail → output（兼容旧 payload 形状），并显式区分两条流。
 *
 * @returns {string} 取证文本；空串 = 该形态确实没有任何输出（调用方须显式标注「无输出捕获」）。
 */
export function buildFailureEvidence(run, tailLines = DEFAULT_TAIL_LINES) {
  const stderr = tail(run.stderrTail ?? run.stderr ?? '', tailLines).trim();
  const stdout = tail(run.stdoutTail ?? run.stdout ?? '', tailLines).trim();
  const combined = tail(run.outputTail ?? run.output ?? '', tailLines).trim();
  const parts = [];
  if (stderr) parts.push(`【stderr】\n${stderr}`);
  if (stdout && stdout !== stderr) parts.push(`【stdout】\n${stdout}`);
  if (!parts.length && combined) parts.push(combined);
  return parts.join('\n\n');
}

/** 报告用的时间戳（文件名安全）。 */
function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, 'Z').replace('T', '-');
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const values = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '-h' || flag === '--help') return { help: true };
    if (!['--repo', '--out', '--json', '--timeout-sec', '--python', '--jobs'].includes(flag)) {
      throw new Error(`未知参数：${flag}`);
    }
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少值`);
    if (values.has(flag)) throw new Error(`${flag} 不得重复`);
    values.set(flag, value);
    i += 1;
  }
  const timeoutSec = Number(values.get('--timeout-sec') ?? process.env.SAC_PY_SELFTEST_TIMEOUT ?? '180');
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new Error('--timeout-sec 必须是正数');
  const jobs = Number(values.get('--jobs') ?? process.env.SAC_PY_SELFTEST_JOBS ?? '4');
  if (!Number.isInteger(jobs) || jobs <= 0) throw new Error('--jobs 必须是正整数');
  return {
    help: false,
    repo: values.get('--repo') ?? SELF_ROOT,
    out: values.get('--out') ?? null,
    json: values.get('--json') ?? null,
    timeoutSec,
    jobs,
    python: values.get('--python') ?? process.env.SAC_PY_SELFTEST_PYTHON ?? 'python3',
  };
}

/** 渲染 markdown 报告。 */
export function renderMarkdown(payload) {
  const lines = [];
  lines.push(`# python 自测（发版验收链步骤）· ${payload.generatedAt}`);
  lines.push('');
  lines.push(`- 判定：**${payload.summary.verdict === 'green' ? '绿' : '红'}**`);
  lines.push(`- 被测树：\`${payload.repo}\``);
  lines.push(`- 解释器：\`${payload.python}\`，单套件超时 ${payload.timeoutSec}s`);
  lines.push(
    `- 形态：${payload.summary.applicable} 个适用（直跑 ${payload.summary.direct} · 模块 ${payload.summary.module}）` +
      `，${payload.summary.skipped} 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）`
  );
  lines.push(`- 失败形态：${payload.summary.failed}`);
  lines.push('');
  lines.push('| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |');
  lines.push('|---|------|------|--------|----------|------|------|');
  payload.runs.forEach((run, index) => {
    const verdict =
      !run.applicable ? '不适用' : run.status === 'green' ? '绿' : run.timedOut ? '红（超时）' : '红';
    lines.push(
      `| ${index + 1} | ${run.relPath} | ${run.form} | ${run.applicable ? run.rc : '—'} | ${
        run.applicable ? run.durationMs : '—'
      } | ${verdict} | \`${run.command}\` |`
    );
  });
  lines.push('');
  const failed = payload.runs.filter((run) => run.applicable && run.status !== 'green');
  if (failed.length > 0) {
    lines.push('## 失败明细');
    lines.push('');
    for (const run of failed) {
      lines.push(`### ${run.relPath}（${run.form}）`);
      lines.push('');
      lines.push(`- 命令：\`${run.command}\``);
      lines.push(`- 退出码：${run.rc}${run.timedOut ? '（超时）' : ''}`);
      const bytes = run.outputBytes ?? {};
      lines.push(
        `- 输出字节：stdout ${bytes.stdout ?? 0} · stderr ${bytes.stderr ?? 0}` +
          `${run.stdoutTruncated || run.stderrTruncated ? '（超出捕获上限，已截断）' : ''}`
      );
      lines.push('');
      // 取证：读 payload 里真实存在的字段（stderrTail/stdoutTail/outputTail），
      // 不再读不存在的 run.output —— 那是空代码块的根因。
      const evidence = buildFailureEvidence(run, payload.tailLines ?? DEFAULT_TAIL_LINES);
      if (evidence) {
        const fence = fenceFor(evidence);
        lines.push(fence);
        lines.push(evidence);
        lines.push(fence);
      } else {
        // 没输出就明说没输出，绝不留静默空块。
        lines.push('（无输出捕获：该形态没有产出任何 stdout/stderr，无法取证。）');
      }
      lines.push('');
    }
  } else {
    lines.push('## 失败明细');
    lines.push('');
    lines.push('无：全部适用形态绿。');
    lines.push('');
  }
  lines.push(`判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。`);
  lines.push('');
  return lines.join('\n');
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}\n`);
    process.exit(2);
    return;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const repoRoot = path.resolve(options.repo);
  if (!existsSync(repoRoot)) {
    process.stderr.write(`被测树不存在：${repoRoot}\n`);
    process.exit(2);
    return;
  }

  const timeoutMs = options.timeoutSec * 1000;
  // PYTHONUNBUFFERED：管道下 python 默认块缓冲，超时 SIGKILL 会丢掉缓冲区里的输出 ——
  // 无缓冲让 stdout/stderr 立刻落管道，红跑的取证更完整。
  const env = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
  };
  const runs = discoverRuns(repoRoot, options.python).map((run) => ({
    ...run,
    pythonBin: options.python,
  }));

  if (runs.length === 0) {
    process.stderr.write(
      `被测树 ${repoRoot} 下没找到任何 python 自测套件（${SUITE_DIRS.join(' / ')}）。\n` +
        '这是「无处可验」，不是「验过了」—— 验收链按红处理。\n'
    );
    process.exit(1);
    return;
  }

  const executed = new Array(runs.length);
  const entries = runs.map((run, index) => ({ run, index }));
  const applicableEntries = entries.filter((item) => item.run.applicable);
  for (const entry of entries) {
    if (entry.run.applicable) continue;
    executed[entry.index] = {
      ...entry.run,
      rc: null,
      durationMs: 0,
      timedOut: false,
      output: '',
      status: 'skipped',
    };
  }
  await runAll(applicableEntries.map((item) => item.run), options.jobs, timeoutMs, env, (position, run, outcome) => {
    const status = outcome.timedOut || outcome.rc !== 0 ? 'red' : 'green';
    executed[applicableEntries[position].index] = { ...run, ...outcome, status };
    const verdict = status === 'green' ? '绿' : outcome.timedOut ? '红（超时）' : '红';
    process.stdout.write(
      `[python-selftest] ${run.form} ${run.relPath} ⇒ ${verdict}（exit=${outcome.rc}，${outcome.durationMs}ms）\n`
    );
  });

  const summary = summarize(executed);
  const payload = {
    generatedAt: new Date().toISOString(),
    repo: repoRoot,
    python: options.python,
    timeoutSec: options.timeoutSec,
    jobs: options.jobs,
    tailLines: DEFAULT_TAIL_LINES,
    summary: {
      ...summary,
      direct: executed.filter((run) => run.form === FORM_DIRECT && run.applicable).length,
      module: executed.filter((run) => run.form === FORM_MODULE && run.applicable).length,
    },
    runs: executed.map((run) => {
      const stdoutText = run.stdout ?? '';
      const stderrText = run.stderr ?? '';
      return {
        suiteDir: run.suiteDir,
        fileName: run.fileName,
        relPath: run.relPath,
        form: run.form,
        command: run.command,
        applicable: run.applicable,
        rc: run.rc,
        durationMs: run.durationMs,
        timedOut: run.timedOut,
        status: run.status,
        outputBytes: {
          stdout: Buffer.byteLength(stdoutText, 'utf8'),
          stderr: Buffer.byteLength(stderrText, 'utf8'),
        },
        stdoutTruncated: Boolean(run.stdoutTruncated),
        stderrTruncated: Boolean(run.stderrTruncated),
        // 没抓到任何输出时显式标出来（机器可读），报告里对应写「无输出捕获」。
        // skipped（形态不适用，没跑过）不算「无输出捕获」⇒ null。
        noOutputCaptured:
          run.status === 'skipped' ? null : stdoutText.trim() === '' && stderrText.trim() === '',
        stdoutTail: tail(stdoutText, DEFAULT_TAIL_LINES),
        stderrTail: tail(stderrText, DEFAULT_TAIL_LINES),
        outputTail: tail(run.output, DEFAULT_TAIL_LINES),
      };
    }),
  };

  const usingDefaultSink = !options.out || !options.json;
  const defaultOutDir = usingDefaultSink ? defaultArtifactRoot() : null;
  const outPath = path.resolve(
    options.out ?? path.join(defaultOutDir, `python-selftests-${stamp()}.md`)
  );
  const jsonPath = path.resolve(
    options.json ?? outPath.replace(/\.md$/, '.json')
  );
  if (usingDefaultSink) {
    process.stdout.write(
      `[python-selftest] 报告落点：${defaultOutDir}（数据目录 artifacts，task_1797502190252_3；` +
        '未设/不可写 STRATIX_DATA_DIR 时回退 os.tmpdir()，不落仓库树）\n'
    );
  }
  mkdirSync(path.dirname(outPath), { recursive: true });
  mkdirSync(path.dirname(jsonPath), { recursive: true });
  writeFileSync(outPath, renderMarkdown(payload), 'utf8');
  writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  process.stdout.write(`[python-selftest] 报告：${outPath}\n`);
  process.stdout.write(`[python-selftest] 判定：${summary.verdict === 'green' ? '绿（放行）' : '红（挡发版）'}\n`);
  if (summary.verdict !== 'green') {
    process.stderr.write(
      `[python-selftest] 有 ${summary.failed} 个形态红 —— python 自测不过，不得发版。\n`
    );
    process.exit(1);
    return;
  }
  process.stdout.write('[python-selftest] 全部适用形态绿。\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
