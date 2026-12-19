/**
 * jest 全量日志解析（纯函数、零依赖、零相对 import）
 * ---------------------------------------------------------------------------
 * 用途：全量 jest 跑完后，从**完整日志**里抽「哪些套件红了 / 哪些用例红了 / 汇总行是多少」。
 *       背景是 flaky 排查第一版只落了 tail 4 行 ⇒ 红的时候连套件名都没捕到，
 *       只能靠人肉复现；本模块把「FAIL 行捕获」从一次性的人工动作变成可复用的工具能力。
 *
 * why 零相对 import：本文件被两条链路同时消费 ——
 *   ① `scripts/jest-full-logged.mjs` 用 node 23 的类型剥离直接 import（见该脚本头注）；
 *   ② `tests/jest-full-logged.test.ts` 用 ts-jest 编译后 import（仓内单测口径）。
 *   类型剥离只吃「可擦除语法」，本模块必须自洽、不能拖别的源文件进来。
 *
 * 纯函数：不做 IO、不读环境变量、不看时钟 ⇒ 同一份日志永远解析出同一个结果，便于夹具直测。
 */

/** jest 的失败用例分隔符（U+203A SINGLE RIGHT-POINTING ANGLE QUOTATION MARK）。 */
export const TEST_NAME_SEPARATOR = '›';

/** 汇总行里的**套件级**失败标记（套件整体跑挂，不是某条用例红）。 */
export const SUITE_FAILED_TO_RUN = 'Test suite failed to run';

/** 失败明细块里 `● Console` 是小节标题，不是失败用例 —— 要排除。 */
const CONSOLE_HEADING = 'Console';

/** ANSI 转义（jest 默认带色；输出到管道里色码照样在，不剥掉正则匹不中）。 */
const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;

/** `FAIL src/foo.test.ts` —— 末尾可能带耗时 `(1.23 s)`。 */
const FAIL_RE = /^FAIL\s+(.+?)\s*$/;
/** `PASS src/foo.test.ts` —— 同样可能带耗时。 */
const PASS_RE = /^PASS\s+(.+?)\s*$/;
/** 失败明细条目 `  ● describe › 用例名`（jest 固定两格缩进）。 */
const BULLET_RE = /^ {2}●\s+(.+?)\s*$/;
/** verbose 列表里的失败用例 `    ✕ 用例名 (4 ms)`。 */
const CROSS_RE = /^\s+✕\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?\s*$/;
/** 汇总行 `Test Suites: 1 failed, 2 passed, 3 total`。 */
const SUMMARY_RE = /^(Test Suites|Tests|Snapshots|Time):\s*(.*)$/;
/** 行尾耗时后缀 `(1.23 s)` / `(1.2 s)`。 */
const DURATION_SUFFIX_RE = /\s+\(\d+(?:\.\d+)?\s*m?s\)$/;
/** jest 的 worker 级警告（顶层一行，无缩进，无 `●`）。 */
const WORKER_WARNING_RE = /^A worker process has failed to exit gracefully/;

/** 一条失败用例。 */
export interface JestFailedTest {
  /** 所属套件文件（jest 的 PASS/FAIL 块头给的路径）。 */
  suite: string;
  /** 完整名（describe 路径 › 用例名），jest 原样。 */
  name: string;
  /** 叶子用例名（完整名最后一段）。 */
  leaf: string;
  /** 兼容字段：是否为「套件整体跑挂」（现在这类单列到 suiteErrors，故恒 false）。 */
  suiteFailedToRun: boolean;
}

/** 一个红了的套件及其失败明细。 */
export interface JestFailedSuite {
  /** 套件文件路径（jest PASS/FAIL 块头，已去掉耗时后缀）。 */
  file: string;
  /** 该套件内失败用例的完整名（去重保序）。 */
  tests: string[];
  /** 该套件内失败用例的叶子名（去重保序）。 */
  leafNames: string[];
  /** 套件是否整体跑挂（模块解析失败 / setup 抛错等）。 */
  failedToRun: boolean;
}

/** 汇总行里的各个计数（null = 日志里没有这一项）。 */
export interface JestCounts {
  suitesFailed: number | null;
  suitesPassed: number | null;
  suitesSkipped: number | null;
  suitesTotal: number | null;
  testsFailed: number | null;
  testsPassed: number | null;
  testsSkipped: number | null;
  testsTotal: number | null;
}

/**
 * 套件级错误（**不是**某条用例红）——
 * 典型两种：`Test suite failed to run`（模块解析失败等，套件整体跑挂）、
 * `Cannot log after tests are done. …`（用例都跑完了还有异步在打日志的收尾噪音）。
 *
 * why 单列：这两类都长得像 `●` 条目，混进失败用例会让「抓到几条红」与 `Tests:` 行的
 * failed 计数对不上（实测：一条真实用例红 + 一条收尾噪音 ⇒ 抓成 2 条，汇总说 1 条）。
 */
export interface JestSuiteError {
  /** 归属套件文件。 */
  suite: string;
  /** 错误文本（jest 原样）。 */
  message: string;
  /** 是不是「套件整体跑挂」。 */
  failedToRun: boolean;
}

/** 一次全量跑的解析结果。 */
export interface JestLogSummary {
  /** 红了的套件（按日志里首次出现的顺序）。 */
  failedSuites: JestFailedSuite[];
  /** 所有失败用例（按日志里首次出现的顺序）。 */
  failedTests: JestFailedTest[];
  /** 套件级错误（套件整体跑挂 / 收尾噪音），与用例失败分开记账。 */
  suiteErrors: JestSuiteError[];
  /** jest 打出来的 worker 级警告（如「A worker process has failed to exit gracefully」）。 */
  workerWarnings: string[];
  /** 绿了的套件文件（去重保序）。 */
  passedSuites: string[];
  /** `Test Suites: …` 原始值。 */
  suitesSummary: string | null;
  /** `Tests: …` 原始值。 */
  testsSummary: string | null;
  /** `Snapshots: …` 原始值。 */
  snapshotsSummary: string | null;
  /** `Time: …` 原始值。 */
  timeSummary: string | null;
  /** 汇总行解析出的计数。 */
  counts: JestCounts;
  /** 有没有 FAIL。 */
  hasFailure: boolean;
  /** 汇总行（Test Suites / Tests）是否齐全。 */
  hasSummary: boolean;
  /** 抓到的失败用例条数（去重后）与 `Tests:` 行的 failed 计数是否一致。 */
  countsConsistent: boolean;
  /** 实际抓到的失败用例条数（去重后）。 */
  failedTestCount: number;
}

/** 剥掉 ANSI 色码。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

/** 从 `Test Suites: 1 failed, 2 passed, 3 total` 这类值里抽计数。 */
export function parseCounts(value: string): Record<string, number | null> {
  const pick = (word: string): number | null => {
    const m = new RegExp(`(\\d+)\\s+${word}\\b`).exec(value);
    return m ? Number(m[1]) : null;
  };
  return {
    failed: pick('failed'),
    passed: pick('passed'),
    skipped: pick('skipped'),
    total: pick('total'),
  };
}

/** 拆完整用例名：最后一段是叶子名，前面是 describe 路径。 */
export function splitTestName(fullName: string): { leaf: string; describePath: string[] } {
  const parts = fullName.split(TEST_NAME_SEPARATOR).map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) return { leaf: fullName.trim(), describePath: [] };
  return { leaf: parts[parts.length - 1], describePath: parts.slice(0, -1) };
}

/** 去掉 PASS/FAIL 行末尾的耗时后缀。 */
export function stripDurationSuffix(file: string): string {
  return file.replace(DURATION_SUFFIX_RE, '').trim();
}

/**
 * 解析 jest 全量日志文本。
 *
 * 归属规则（jest 29 默认 reporter，按套件成块打印）：
 *   · `PASS <file>` / `FAIL <file>` 是**块头**，块里后面的一切（verbose 列表、`●` 条目）
 *     都归属这个套件；
 *   · `●` 条目分三类：
 *       - 跟在 `FAIL` 块头后、且该套件的 `✕` 列表里有同名叶子用例 ⇒ **用例失败**；
 *       - `● Test suite failed to run` ⇒ **套件整体跑挂**（模块解析失败等，不是某条用例红）；
 *       - 跟在 `PASS` 块头后（或 `✕` 列表里查无此名）⇒ **套件级收尾噪音**
 *         （典型：`Cannot log after tests are done. …` —— 用例跑完了还有异步在打日志）。
 *   · 末尾 "Summary of all failing tests" 段会重打一次 FAIL 块头 ⇒ 归属仍正确，
 *     重复项按 (套件, 用例名) 去重。
 */
export function parseJestLog(rawText: string): JestLogSummary {
  const text = stripAnsi(rawText);
  const lines = text.split(/\r?\n/);

  const failedSuiteOrder: string[] = [];
  const failedSuiteMap = new Map<string, JestFailedSuite>();
  const failedTestOrder: string[] = [];
  const failedTestMap = new Map<string, JestFailedTest>();
  const suiteErrorOrder: string[] = [];
  const suiteErrorMap = new Map<string, JestSuiteError>();
  const workerWarnings: string[] = [];
  const passedSuites: string[] = [];
  const passedSeen = new Set<string>();
  /** 每个套件的 verbose 列表里出现过的失败用例叶子名（把套件级噪音与用例失败分开）。 */
  const verboseLeaves = new Map<string, Set<string>>();
  const sawVerbose = new Set<string>();

  let currentSuite = '';
  let currentSuitePassed = false;
  let suitesSummary: string | null = null;
  let testsSummary: string | null = null;
  let snapshotsSummary: string | null = null;
  let timeSummary: string | null = null;

  const ensureSuite = (file: string): JestFailedSuite => {
    let suite = failedSuiteMap.get(file);
    if (!suite) {
      suite = { file, tests: [], leafNames: [], failedToRun: false };
      failedSuiteMap.set(file, suite);
      failedSuiteOrder.push(file);
    }
    return suite;
  };

  for (const line of lines) {
    const failMatch = FAIL_RE.exec(line);
    if (failMatch) {
      currentSuite = stripDurationSuffix(failMatch[1]);
      currentSuitePassed = false;
      ensureSuite(currentSuite);
      continue;
    }

    const passMatch = PASS_RE.exec(line);
    if (passMatch) {
      const file = stripDurationSuffix(passMatch[1]);
      currentSuite = file;
      currentSuitePassed = true;
      if (!passedSeen.has(file)) {
        passedSeen.add(file);
        passedSuites.push(file);
      }
      continue;
    }

    const bulletMatch = BULLET_RE.exec(line);
    if (bulletMatch) {
      const name = bulletMatch[1];
      // `● Console` 是小节标题，不是失败用例。
      if (name === CONSOLE_HEADING) continue;
      const suiteFile = currentSuite || '(unknown)';
      const leaf = splitTestName(name).leaf;
      const isSuiteFail = name === SUITE_FAILED_TO_RUN;
      // 算不算「用例失败」：块头是 FAIL，且该套件的 ✕ 列表里有同名叶子用例。
      const leaves = verboseLeaves.get(suiteFile);
      const looksLikeTestFailure =
        !isSuiteFail &&
        !currentSuitePassed &&
        (!sawVerbose.has(suiteFile) || (leaves?.has(leaf) ?? false));

      if (!looksLikeTestFailure) {
        // 套件级错误：整体跑挂 / 收尾噪音 —— 单列记账，不混进用例失败数。
        const key = `${suiteFile} ${name}`;
        if (!suiteErrorMap.has(key)) {
          suiteErrorMap.set(key, { suite: suiteFile, message: name, failedToRun: isSuiteFail });
          suiteErrorOrder.push(key);
          if (isSuiteFail) ensureSuite(suiteFile).failedToRun = true;
        }
        continue;
      }

      const suite = ensureSuite(suiteFile);
      const key = `${suiteFile} ${name}`;
      if (!failedTestMap.has(key)) {
        failedTestMap.set(key, {
          suite: suiteFile,
          name,
          leaf,
          suiteFailedToRun: false,
        });
        failedTestOrder.push(key);
        if (!suite.tests.includes(name)) suite.tests.push(name);
        if (!suite.leafNames.includes(leaf)) suite.leafNames.push(leaf);
      }
      continue;
    }

    const crossMatch = CROSS_RE.exec(line);
    if (crossMatch) {
      // verbose 列表里的失败用例名（bullet 里也会出现同一份，去重靠 key）。
      const leaf = crossMatch[1];
      const suiteFile = currentSuite || '(unknown)';
      sawVerbose.add(suiteFile);
      let leaves = verboseLeaves.get(suiteFile);
      if (!leaves) {
        leaves = new Set<string>();
        verboseLeaves.set(suiteFile, leaves);
      }
      leaves.add(leaf);
      const suite = ensureSuite(suiteFile);
      if (!suite.leafNames.includes(leaf)) suite.leafNames.push(leaf);
      continue;
    }

    const summaryMatch = SUMMARY_RE.exec(line);
    if (summaryMatch) {
      const key = summaryMatch[1];
      const value = summaryMatch[2].trim();
      if (key === 'Test Suites') suitesSummary = value;
      else if (key === 'Tests') testsSummary = value;
      else if (key === 'Snapshots') snapshotsSummary = value;
      else if (key === 'Time') timeSummary = value;
      continue;
    }

    if (WORKER_WARNING_RE.test(line) && !workerWarnings.includes(line)) {
      workerWarnings.push(line);
    }
  }

  const suiteCounts = suitesSummary ? parseCounts(suitesSummary) : {};
  const testCounts = testsSummary ? parseCounts(testsSummary) : {};

  const failedSuites = failedSuiteOrder.map((f) => failedSuiteMap.get(f) as JestFailedSuite);
  const failedTests = failedTestOrder.map((k) => failedTestMap.get(k) as JestFailedTest);
  const suiteErrors = suiteErrorOrder.map((k) => suiteErrorMap.get(k) as JestSuiteError);

  const testsFailed = testCounts.failed ?? null;
  const countsConsistent = testsFailed === null ? true : failedTests.length === testsFailed;

  return {
    failedSuites,
    failedTests,
    suiteErrors,
    workerWarnings,
    passedSuites,
    suitesSummary,
    testsSummary,
    snapshotsSummary,
    timeSummary,
    counts: {
      suitesFailed: suiteCounts.failed ?? null,
      suitesPassed: suiteCounts.passed ?? null,
      suitesSkipped: suiteCounts.skipped ?? null,
      suitesTotal: suiteCounts.total ?? null,
      testsFailed,
      testsPassed: testCounts.passed ?? null,
      testsSkipped: testCounts.skipped ?? null,
      testsTotal: testCounts.total ?? null,
    },
    hasFailure: failedSuites.length > 0 || failedTests.length > 0,
    hasSummary: suitesSummary !== null && testsSummary !== null,
    countsConsistent,
    failedTestCount: failedTests.length,
  };
}

/** 摘要渲染用的元信息。 */
export interface JestSummaryMeta {
  /** 摘要标题（默认「jest 全量跑摘要」；增量快门那条链路传「jest 增量快门摘要」）。 */
  title?: string;
  /** 日志落盘路径。 */
  logPath?: string;
  /** jest 的退出码。 */
  exitCode?: number;
  /** 跑耗时（毫秒）。 */
  durationMs?: number;
  /** 本次实际传给 jest 的参数。 */
  jestArgs?: string[];
}

/** 把解析结果渲染成人能读的摘要（打 stdout 的那一份）。 */
export function formatJestSummary(summary: JestLogSummary, meta: JestSummaryMeta = {}): string {
  const out: string[] = [];
  out.push(`=== ${meta.title ?? 'jest 全量跑摘要'} ===`);
  if (meta.logPath) out.push(`日志：${meta.logPath}`);
  if (meta.exitCode !== undefined) out.push(`退出码：${meta.exitCode}`);
  if (meta.durationMs !== undefined) out.push(`耗时：${(meta.durationMs / 1000).toFixed(1)} s`);
  if (meta.jestArgs && meta.jestArgs.length > 0) out.push(`jest 参数：${meta.jestArgs.join(' ')}`);
  out.push('');
  out.push(`Test Suites: ${summary.suitesSummary ?? '(日志里没有该行)'}`);
  out.push(`Tests:       ${summary.testsSummary ?? '(日志里没有该行)'}`);
  if (summary.snapshotsSummary) out.push(`Snapshots:   ${summary.snapshotsSummary}`);
  if (summary.timeSummary) out.push(`Time:        ${summary.timeSummary}`);

  out.push('');
  if (summary.failedSuites.length === 0) {
    out.push('--- FAIL 套件：0（本次无失败套件）---');
  } else {
    out.push(`--- FAIL 套件：${summary.failedSuites.length} ---`);
    for (const suite of summary.failedSuites) {
      out.push(`FAIL ${suite.file}${suite.failedToRun ? '  [套件整体跑挂]' : ''}`);
      if (suite.tests.length === 0) {
        out.push('  （未抓到具体用例名 —— 看日志里该套件的原始段落）');
      } else {
        for (const name of suite.tests) out.push(`  ● ${name}`);
      }
    }
  }

  if (summary.suiteErrors.length > 0) {
    out.push('');
    out.push(`--- 套件级错误（不是用例红）：${summary.suiteErrors.length} ---`);
    for (const err of summary.suiteErrors) {
      out.push(`  [${err.suite}] ${err.failedToRun ? '[整体跑挂] ' : ''}${err.message}`);
    }
  }

  if (summary.workerWarnings.length > 0) {
    out.push('');
    out.push(`--- worker 警告：${summary.workerWarnings.length} ---`);
    for (const w of summary.workerWarnings) out.push(`  ${w}`);
  }

  if (!summary.hasSummary) {
    out.push('');
    out.push('⚠ 日志里没抓到 Test Suites/Tests 汇总行 —— 多半是 jest 没跑起来或输出被截断。');
  }
  if (!summary.countsConsistent) {
    out.push('');
    out.push(
      `⚠ 抓到的失败用例数（${summary.failedTestCount}）与 Tests: 行的 failed 计数不一致 —— 摘要可能被截断。`,
    );
  }
  return out.join('\n');
}
