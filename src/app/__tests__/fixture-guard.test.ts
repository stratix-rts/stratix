/**
 * 文件职责：**夹具清理守卫** —— 扫「删字面前缀」模式（@since task_1798591622059_1）。
 *
 * 背景（2026-12-30 /tmp inode 危机，见 reports/weak-model/task_1798585993122_3.md）：测试夹具用
 *   「rmSync(join(tmpdir(), 字面前缀), 递归删)」删 mkdtemp 建出来的目录，而 mkdtemp 带**随机后缀**
 *   ⇒ 字面前缀对不上任何真实路径，`force:true` 静默成功 ⇒ 每跑一轮 jest 漏一棵，
 *   积累近八千棵把 /tmp inode 打满。
 *
 * 判据（**同文件内同时满足两条**才算违例，降低误报）：
 *   ① 删除侧：rmSync 的实参是「tmpdir + 字面前缀」的 join 形态 —— 前缀是**字符串字面量**
 *      （不是变量、不是 mkdtemp 的返回值、不是拼接式）；
 *   ② 创建侧：同一文件里存在**同前缀**的 mkdtemp 调用（mkdtempSync / mkdtemp 都算）。
 *
 * 豁免：确属合理的字面前缀删除 ⇒ 在该行**上方**加一行注释，注释里带守卫豁免标记与一句话理由
 *   （标记文本见下方 EXEMPT_MARK 常量）；**豁免必须写理由**（无理由按违例处理）。
 *
 * 扫描面：git **已跟踪**的「src 下任意 __tests__ 目录里的 .ts」与「src 下任意 .test.ts」
 *   （用 git ls-files 取清单，不扫构建产物与 node_modules）。
 *
 * 禁止事项：只读、只报告 —— 在本测试里不改被扫源码。
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

/** 豁免标记（拼装而成：守卫文件自身也在扫描面里，拼开避免自指）。 */
const EXEMPT_MARK = ['fixture-guard-', 'exempt'].join('') + ':';

/** 本守卫文件自身在扫描面里的相对路径（自指检查用）。 */
const SELF_PATH = 'src/app/__tests__/fixture-guard.test.ts';

/**
 * 扫描面判定：__tests__ 目录下的 .ts，或 .test.ts。
 * why 用仓内相对路径判定而不是 pathspec：`git ls-files` 的 pathspec 通配语义随 git 版本漂，
 *   仓内判定是唯一事实源（口径与任务指令给的扫描面逐字一致）。
 */
function isFixtureFile(relativePath: string): boolean {
  const inTestsDir = /(^|\/)__tests__\/.*\.ts$/.test(relativePath);
  const isTestFile = /\.test\.ts$/.test(relativePath);
  return inTestsDir || isTestFile;
}

/** 取 git 已跟踪的扫描面文件清单（相对仓根）；本进程内只取一次。 */
let trackedCache: string[] | null = null;
function trackedFixtureFiles(): string[] {
  if (trackedCache) return trackedCache;
  const stdout = execFileSync('git', ['ls-files', '-z', '--', 'src'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  trackedCache = stdout.split('\0').filter((entry) => entry.length > 0 && isFixtureFile(entry));
  return trackedCache;
}

/** 「tmpdir()」实参形态（含 os.tmpdir() 与两处 import 形态）。 */
const TMPDIR_CALL = '(?:os\\.)?tmpdir\\s*\\(\\s*\\)';
/** 「join(tmpdir(), 字面前缀)」形态（join 可省 path. 前缀）。 */
const JOIN_CALL =
  '(?:fs\\.)?(?:path\\.)?join\\s*\\(\\s*' + TMPDIR_CALL + '\\s*,\\s*(["\'`])([^"\'`]*)\\1';
/** 创建侧：mkdtemp 调用（mkdtempSync / mkdtemp 都算）。 */
const CREATE_RE = new RegExp('mkdtemp(?:Sync)?\\s*\\(\\s*' + JOIN_CALL, 'g');
/** 删除侧：rmSync 调用。 */
const DELETE_RE = new RegExp('rmSync\\s*\\(\\s*' + JOIN_CALL, 'g');

/** 一处违例的定位。 */
interface Violation {
  /** 相对仓根的文件路径。 */
  readonly file: string;
  /** 删除侧调用的行号（1 起）。 */
  readonly line: number;
  /** 被删的字面前缀。 */
  readonly prefix: string;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/**
 * 该行是否带豁免标记：同行（行尾注释）或**上一行**（注释独占一行）都算。
 * @returns 豁免理由（空串 = 有标记但没写理由 ⇒ 不算豁免）。
 */
function exemptionReason(lines: readonly string[], line: number): string {
  const candidates = [lines[line - 1], lines[line - 2]].filter((v): v is string => typeof v === 'string');
  for (const candidate of candidates) {
    const at = candidate.indexOf(EXEMPT_MARK);
    if (at < 0) continue;
    const reason = candidate.slice(at + EXEMPT_MARK.length).trim();
    return reason.replace(/\*\/\s*$/, '').trim();
  }
  return '';
}

/** 文本里的一处删除侧命中（未判豁免）。 */
interface RawHit {
  readonly line: number;
  readonly prefix: string;
  readonly reason: string;
}

/** 扫一段文本：返回删除侧命中（创建侧与删除侧前缀相同才留）。 */
function rawHits(text: string): RawHit[] {
  const created = new Set<string>();
  CREATE_RE.lastIndex = 0;
  for (let match = CREATE_RE.exec(text); match; match = CREATE_RE.exec(text)) {
    created.add(match[2]);
  }
  const lines = text.split('\n');
  const hits: RawHit[] = [];
  DELETE_RE.lastIndex = 0;
  for (let match = DELETE_RE.exec(text); match; match = DELETE_RE.exec(text)) {
    const prefix = match[2];
    if (!created.has(prefix)) continue; // 两条判据要同时成立才算违例。
    const line = lineOf(text, match.index);
    hits.push({ line, prefix, reason: exemptionReason(lines, line) });
  }
  return hits;
}

/** 扫一段文本，返回违例清单（豁免生效的、没写理由的都不算违例 —— 后者单列）。 */
function scanText(text: string): Violation[] {
  return rawHits(text)
    .filter((hit) => hit.reason.length === 0)
    .map((hit) => ({ file: '', line: hit.line, prefix: hit.prefix }));
}

/** 扫一个仓内文件，返回违例清单。 */
function scanFile(relativePath: string): Violation[] {
  const text = fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
  return scanText(text).map((hit) => ({ ...hit, file: relativePath }));
}

/** 违例的可读定位串（点名 文件:行号 与前缀）。 */
function locate(violations: readonly Violation[]): string[] {
  return violations.map((v) => `${v.file}:${v.line} 前缀=${v.prefix}`);
}

/**
 * 守卫本文件的自扫描安全网：向量里的引号用占位符 @ 代替，跑之前解码。
 * why：守卫文件自己也在扫描面里，若向量写成真引号，守卫会把自己判成违例（自指）。
 */
function decodeVector(vector: string): string {
  return vector.replace(/@/g, "'");
}

/** 上一单已合规的四套夹具（合规形态参照 —— 登记真实路径 + afterEach 删登记路径）。 */
const COMPLIANT_FILES = [
  'src/app/__tests__/cli-transport-dsh-endpoint.test.ts',
  'src/app/services/cli-transport/__tests__/reaper-cgroup-fallback.test.ts',
  'src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts',
  'src/stratix-gateway/service/__tests__/delivery-gate-uncommitted.test.ts',
];

describe('夹具清理守卫：禁止「rmSync 删 mkdtemp 的字面前缀」（task_1798591622059_1）', () => {
  it('扫描面非空且覆盖到已知夹具文件（git ls-files 失败 ⇒ 空扫假绿 ⇒ 判红）', () => {
    const files = trackedFixtureFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain('src/stratix-gateway/__tests__/delivery-merge-failed.test.ts');
    expect(files).toContain('src/stratix-gateway/mcp/tools/__tests__/delivery-merge-error-code.test.ts');
    expect(files).toContain('src/stratix-gateway/mcp/tools/__tests__/delivery-merge-review-override.test.ts');
    for (const file of COMPLIANT_FILES) {
      expect(files).toContain(file);
    }
  });

  it('全仓扫描面零违例（删字面前缀 ⇒ 对不上 mkdtemp 的随机后缀 ⇒ 每轮漏一棵 /tmp 目录）', () => {
    const violations: Violation[] = [];
    for (const file of trackedFixtureFiles()) {
      violations.push(...scanFile(file));
    }
    expect(locate(violations)).toEqual([]);
  });

  it('守卫文件自身零违例（自指检查：本文件的字面量不得把自己判红）', () => {
    expect(locate(scanFile(SELF_PATH))).toEqual([]);
  });

  it('上一单已合规的四套夹具零误报', () => {
    for (const file of COMPLIANT_FILES) {
      expect(locate(scanFile(file))).toEqual([]);
    }
  });

  it('判据自检：两条同时成立才判违例（单独一条不判红）', () => {
    // 删除侧 + 同前缀创建侧 ⇒ 违例。
    const both = decodeVector(
      [
        'const dir = mkdtempSync(path.join(tmpdir(), @demo-@));',
        'rmSync(path.join(tmpdir(), @demo-@), { recursive: true, force: true });',
      ].join('\n'),
    );
    expect(scanText(both).map((v) => v.prefix)).toEqual(['demo-']);

    // 只有删除侧（没有配对 mkdtemp）⇒ 不判红（删固定路径是合理形态）。
    const deleteOnly = decodeVector('rmSync(path.join(tmpdir(), @solo-@), { force: true });');
    expect(scanText(deleteOnly)).toEqual([]);

    // 删除侧实参是变量（不是字面前缀）⇒ 不判红。
    const variableArg = decodeVector(
      ['const dir = mkdtempSync(path.join(tmpdir(), @demo-@));', 'rmSync(dir, { force: true });'].join('\n'),
    );
    expect(scanText(variableArg)).toEqual([]);

    // 创建侧与删除侧前缀不同 ⇒ 不判红。
    const differentPrefix = decodeVector(
      [
        'const dir = mkdtempSync(path.join(tmpdir(), @aaa-@));',
        'rmSync(path.join(tmpdir(), @bbb-@), { force: true });',
      ].join('\n'),
    );
    expect(scanText(differentPrefix)).toEqual([]);
  });

  it('豁免机制：上一行的豁免注释逐条生效', () => {
    const exempt = decodeVector(
      [
        'const dir = mkdtempSync(path.join(tmpdir(), @demo-@));',
        `// ${EXEMPT_MARK} 删的是固定路径，不是配对的 mkdtemp 目录`,
        'rmSync(path.join(tmpdir(), @demo-@), { force: true });',
      ].join('\n'),
    );
    expect(scanText(exempt)).toEqual([]);

    // 豁免没写理由 ⇒ 不算豁免（仍然判红）。
    const bareExempt = decodeVector(
      [
        'const dir = mkdtempSync(path.join(tmpdir(), @demo-@));',
        `// ${EXEMPT_MARK}`,
        'rmSync(path.join(tmpdir(), @demo-@), { force: true });',
      ].join('\n'),
    );
    expect(scanText(bareExempt).map((v) => v.prefix)).toEqual(['demo-']);
  });

  it('豁免必须写清理由（扫描面里每条豁免标记后面都有可读理由）', () => {
    const offenders: string[] = [];
    for (const file of trackedFixtureFiles()) {
      const lines = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').split('\n');
      lines.forEach((line: string, index: number) => {
        const at = line.indexOf(EXEMPT_MARK);
        if (at < 0) return;
        const reason = line.slice(at + EXEMPT_MARK.length).trim().replace(/\*\/\s*$/, '').trim();
        if (reason.length === 0) offenders.push(`${file}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
