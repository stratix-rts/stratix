#!/usr/bin/env node
/**
 * 文件职责：拆仓 M2 准备④——推广物料对外数字一键重算（防口径漂移）。
 *
 *   输入：
 *     - git 仓库（只读：rev-list 数提交）
 *     - jest 配置（只读：--listTests 数套件文件）
 *     - --jest-output <文件>（可选：最近一次全量 jest 的汇总输出，解析补用例数）
 *   输出：
 *     - stdout JSON（机器口径，稳定字段名）
 *     - stdout 人读文本（同一批数字的另一副面孔）
 *
 *   数字口径（与 reports/design/split-m2/promo-stats.md 一一对应）：
 *     commits.total  —— `git rev-list --count HEAD`，当前 HEAD 血统上的提交总数；
 *     jest.suites    —— `npx jest --listTests` 输出行数，当前 jest 配置发现的测试套件文件数；
 *     jest.tests     —— 最近一次全量 jest 汇总行的 Tests 数；未喂 --jest-output 时如实为 null
 *                       （脚本不代跑全量，全量由收割会话跑完喂回对账，不硬凑数字）。
 *
 *   禁止事项：
 *     1. 不跑全量 jest —— 本脚本只数 --listTests，全量执行留给收割会话；
 *     2. 不写仓库任何文件 —— 纯只读重算，输出走 stdout；
 *     3. 缺参不编数 —— 用例数缺失就输出 null + 缺失原因。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..'); // 本脚本直放 scripts/，仓库根只隔一层（gen-manifest 在 repo-split/ 子目录才是两层）

/** 解析 argv：--jest-output <文件>（其余参数不认，报错退出）。 */
function parseArgv(argv) {
  const opts = { jestOutputPath: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--jest-output') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        console.error(`promo-stats: --jest-output 需要跟一个文件路径，收到：${value ?? '(缺参)'}`);
        process.exit(2);
      }
      opts.jestOutputPath = value;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      console.error(`promo-stats: 不认识的参数：${arg}（只支持 --jest-output <文件> / --help）`);
      process.exit(2);
    }
  }
  return opts;
}

/** jest 全量汇总行形如「Tests:       14541 passed, 14541 total」；两组数字都取，校验一致。 */
function parseJestSummaryLine(line) {
  const numbers = [...line.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, '')));
  if (numbers.length === 0) return null;
  return numbers;
}

/** 从 jest 输出全文提取 Tests 与 Test Suites 汇总行数字；取最后一组（多项目输出时最后一组是总计）。 */
function parseJestOutput(text) {
  const lines = text.split('\n');
  const result = { suites: null, tests: null, sourceLine: {} };
  const pick = (label) => {
    const matches = lines.filter((l) => l.trim().startsWith(`${label}:`));
    return matches.length > 0 ? matches[matches.length - 1] : null;
  };
  const suiteLine = pick('Test Suites');
  const testLine = pick('Tests');
  if (suiteLine) {
    const nums = parseJestSummaryLine(suiteLine);
    if (nums) {
      result.suites = nums;
      result.sourceLine.suites = suiteLine.trim();
    }
  }
  if (testLine) {
    const nums = parseJestSummaryLine(testLine);
    if (nums) {
      result.tests = nums;
      result.sourceLine.tests = testLine.trim();
    }
  }
  return result;
}

function main() {
  const opts = parseArgv(process.argv.slice(2));
  if (opts.help) {
    console.log('用法：node scripts/promo-stats.mjs [--jest-output <jest全量汇总输出文件>]');
    console.log('输出：JSON（机器口径）+ 人读文本；不跑全量 jest，只数提交/套件与解析已喂入的汇总。');
    process.exit(0);
  }

  console.error('进度：[1/3] git rev-list --count HEAD …');
  const commitsTotal = Number(
    execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
  );

  console.error('进度：[2/3] npx jest --listTests …');
  const listTestsOut = execFileSync('npx', ['jest', '--listTests'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const suiteFiles = listTestsOut.split('\n').filter((l) => l.trim().length > 0);
  const suitesTotal = suiteFiles.length;

  let jestParse = null;
  let testsMissingReason = null;
  if (opts.jestOutputPath) {
    console.error(`进度：[3/3] 解析 --jest-output ${opts.jestOutputPath} …`);
    const abs = resolve(process.cwd(), opts.jestOutputPath);
    if (!existsSync(abs)) {
      console.error(`promo-stats: --jest-output 文件不存在：${abs}`);
      process.exit(2);
    }
    jestParse = parseJestOutput(readFileSync(abs, 'utf8'));
    if (!jestParse.tests) {
      testsMissingReason = `--jest-output 文件里没有以「Tests:」开头的汇总行（文件：${abs}）`;
    }
  } else {
    console.error('进度：[3/3] 未提供 --jest-output，用例数如实置 null');
    testsMissingReason =
      '未提供 --jest-output（脚本不代跑全量 jest；收割会话全量跑完把汇总输出喂进来对账）';
  }

  const testsTotal =
    jestParse && jestParse.tests ? Math.max(...jestParse.tests) : null;

  const stats = {
    generatedBy: 'scripts/promo-stats.mjs',
    commits: {
      total: commitsTotal,
      source: 'git rev-list --count HEAD',
    },
    jest: {
      suites: suitesTotal,
      suitesSource: 'npx jest --listTests（输出行数）',
      tests: testsTotal,
      testsSource: opts.jestOutputPath
        ? `--jest-output ${opts.jestOutputPath} 的「Tests:」汇总行`
        : null,
      testsMissingReason: testsTotal === null ? testsMissingReason : null,
      summaryLines: jestParse ? jestParse.sourceLine : null,
    },
  };

  console.log(JSON.stringify(stats, null, 2));
  console.log('');
  console.log('── 推广物料数字（人读口径）──────────────────────');
  console.log(`master 提交总数     ：${stats.commits.total}`);
  console.log(`jest 套件数         ：${stats.jest.suites}`);
  console.log(
    stats.jest.tests === null
      ? `jest 用例数         ：null（${testsMissingReason}）`
      : `jest 用例数         ：${stats.jest.tests}`,
  );
}

main();
