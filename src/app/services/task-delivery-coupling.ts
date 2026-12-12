import { promises as fs, type Dirent } from 'fs';
import path from 'path';

/**
 * G2 类型耦合扫（task_1797114243802_63 · mission_1797113821059_71）。
 *
 * 背景：worker 改共享类型面（例：`src/app/services/task-result.ts` 信封字段必填化）后，
 * 合同内 typecheck 与定向 jest 全绿，但**不 import 该改动行的**其它测试套件因构造夹具缺新
 * 必填字段，ts-jest 编译红 —— 只有父会话全量才暴露。本模块给 G2 补盲区：diff 触碰的模块
 * 若被其它测试套件引用，把这些套件追加进验证集。
 *
 * 设计取舍：
 * - 纯静态 import 说明符字符串匹配，不做模块解析器 / 语法树（不引第三方依赖，预算 ≤10s）。
 *   代价是注释里/字符串里的 `from '…'` 会被误认 —— 方向是**多选套件**（宁可多验不可漏验），
 *   且模板字符串、正则字面量里的假阳性极少见；漏选（假阴性）才是本单要消灭的故障模式。
 * - 说明符规范化只覆盖仓库 `tsconfig.json#paths` 的两式样别名 + 相对路径 + 裸裸包名跳过：
 *   `@/*` → `src/*`（tsconfig paths + jest moduleNameMapper `^@/(.*)$` 同口径）、
 *   `@stratix-core/*` → `src/stratix-core/*`、`@stratix/task-engine` →
 *   `packages/task-engine/src/index.ts`（tsconfig.test.json paths + jest moduleNameMapper 同口径）。
 *   其余裸包名（`jest` / `node:*` / npm 包）不可能指向仓内 diff 文件，直接跳过。
 * - 同名冲突：仓库别名叫 `@/...` 而 npm 上也存在 `@/...` 包 —— jest moduleNameMapper
 *   优先拦截，仓内解析必中，不存在歧义。
 * - 只扫 `src/**\/__tests__\/*.test.ts`：G2 追加集的靶子是 worker 侧测试套件
 *   （ts-jest 用 tsconfig.test.json 编译 src 下的测试）；walk 进 `__tests__` 后整棵收集
 *   （现仓无嵌套 `__tests__`，深度分布实测全部为 1 层，见复演报告），`__tests__` 之外的
 *   `*.test.ts` 与非测试目录一律不进。
 * - changedFiles 是 repo-relative POSIX 路径（与 `TaskDeliveryAudit.changes` 同源，
 *   由 `normalizeRepoRelativePath` 归一化）；deleted 文件没有 import 指向它，天然选不中。
 */

/** 扫描超时预算：超过即放弃追加（调用方如实记录 skipped，不判失败）。 */
export const COUPLING_SWEEP_SCAN_BUDGET_MS = 10_000;
/** 追加套件数上限：超出按路径排序后截断（调用方在记录里如实标注 truncated）。 */
export const COUPLING_SWEEP_MAX_SUITES = 30;

export interface TypeCouplingSweepPlan {
  /** 被追加进验证集的测试套件（repo-relative POSIX 路径，按路径排序，≤30 个）。 */
  readonly suites: readonly string[];
  /** true = 命中套件超过上限被截断（truncation 按 `[...suites].sort()` 后的字典序取前 30）。 */
  readonly truncated: boolean;
  /** 扫描实际耗时（毫秒）；调用方写进审计，便于事后核对预算。 */
  readonly durationMs: number;
}

/** 扫描中途超时/异常的放弃结果：不判失败，调用方记录 skipped。 */
export interface TypeCouplingSweepSkipped {
  readonly suites: readonly [];
  readonly truncated: false;
  readonly durationMs: number;
  readonly skipped: true;
  readonly skipReason: string;
}

export type TypeCouplingSweepResult = TypeCouplingSweepPlan | TypeCouplingSweepSkipped;

export function isTypeCouplingSweepSkipped(
  result: TypeCouplingSweepResult,
): result is TypeCouplingSweepSkipped {
  return 'skipped' in result && result.skipped;
}

/** 归一化 import 说明符到 repo-relative POSIX 路径；不属于仓内文件映射的返回 null。 */
export function resolveImportSpecifierToRepoPath(specifier: string): string | null {
  const value = specifier.trim();
  if (value.length === 0) return null;
  // tsconfig paths：`@/*` → `src/*`
  if (value.startsWith('@/')) return `src/${value.slice(2)}`;
  // tsconfig paths：`@stratix-core/*` → `src/stratix-core/*`
  if (value.startsWith('@stratix-core/')) return `src/stratix-core/${value.slice('@stratix-core/'.length)}`;
  // tsconfig.test.json paths：`@stratix/task-engine` → packages/task-engine/src/index.ts
  // （子路径 `@stratix/task-engine/...` 不是既定别名，跳过）
  if (value === '@stratix/task-engine') return 'packages/task-engine/src/index.ts';
  // 相对路径（套件文件相对）：调用方负责拼上套件所在目录再调本函数之外的部分 —— 这里只认
  // 已经拼好的形状；以 . 开头的说明符由 sweepMatch 的调用点先转绝对再转 repo-relative。
  if (value.startsWith('./') || value.startsWith('../')) return value;
  // 裸包名（npm 包 / node: 前缀 / jest 等模块全集）：不可能指向仓内 diff 文件。
  return null;
}

/**
 * 从一份套件源码文本里抽出所有静态/动态 import 说明符。
 * 两式样（单/双引号、`import … from 'x'` / `import('x')` / `export … from 'x'` /
 * `require('x')`）—— 与 ts 原生解析宽松对齐，不引依赖。
 */
export function extractImportSpecifiers(sourceText: string): readonly string[] {
  const specifiers: string[] = [];
  // 四式样：`from 'x'`（静态/导出再导出）、`import('x')`（动态）、`require('x')`、`import 'x'`（副作用导入）。
  const pattern =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sourceText)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

interface SuiteEntry {
  readonly repoRelative: string;
  readonly absolute: string;
}

async function collectTestSuites(repoRoot: string, deadline: number): Promise<readonly SuiteEntry[]> {
  const suites: SuiteEntry[] = [];
  const walk = async (directory: string, insideTestDir: boolean): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      // 目录不存在（例：极简夹具仓库没有 src/）＝「无候选套件」，不是扫描失败；
      // 其余读目录异常继续上抛，由 planTypeCouplingSweep 记 skipped。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (Date.now() >= deadline) throw new Error('coupling-sweep-scan-budget-exceeded');
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        await walk(absolute, insideTestDir || entry.name === '__tests__');
        continue;
      }
      if (!insideTestDir || !entry.name.endsWith('.test.ts')) continue;
      suites.push({ absolute, repoRelative: path.relative(repoRoot, absolute).split(path.sep).join('/') });
    }
  };
  await walk(path.join(repoRoot, 'src'), false);
  return suites;
}

function normalizeCandidate(value: string): string {
  return value.split(path.sep).join('/').replace(/^\.\//, '');
}

function candidateMatchesChangedFile(candidate: string, changedSet: ReadonlySet<string>): boolean {
  // 说明符到磁盘实体可以带也可能不带扩展名（ts 约定 .ts/.tsx 与目录 `/index.ts` 省略），
  // diff 路径永远带全名 —— 六种形状都试一遍，命中任一即算引用。
  const withoutIndex = candidate.endsWith('/index')
    ? candidate.slice(0, -'/index'.length)
    : candidate;
  for (const shape of [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${withoutIndex}.ts`,
    `${withoutIndex}/index.ts`,
    `${withoutIndex}/index.tsx`,
  ]) {
    if (changedSet.has(shape)) return true;
  }
  return false;
}

/**
 * 主入口：输入 diff 触碰的 repo-relative 文件清单 + 仓库根，输出应追加进验证集的测试套件。
 * 扫描超预算 / 读目录异常时返回 skipped 结果（调用方如实记录、不判失败）。
 */
export async function planTypeCouplingSweep(
  changedFiles: readonly string[],
  repoRoot: string,
  options: { readonly scanBudgetMs?: number } = {},
): Promise<TypeCouplingSweepResult> {
  const startedAt = Date.now();
  const budgetMs = options.scanBudgetMs ?? COUPLING_SWEEP_SCAN_BUDGET_MS;
  const deadline = startedAt + budgetMs;
  try {
    const changedSet = new Set(
      changedFiles.map((file) => file.split(path.sep).join('/')).filter((file) => file.length > 0),
    );
    if (changedSet.size === 0) return { suites: [], truncated: false, durationMs: Date.now() - startedAt };
    const suites = await collectTestSuites(repoRoot, deadline);
    const selected = new Set<string>();
    for (const suite of suites) {
      const sourceText = await fs.readFile(suite.absolute, 'utf8');
      for (const specifier of extractImportSpecifiers(sourceText)) {
        const resolved = resolveImportSpecifierToRepoPath(specifier);
        if (resolved === null) continue;
        const candidate = specifier.startsWith('./') || specifier.startsWith('../')
          ? normalizeCandidate(path.relative(repoRoot, path.resolve(path.dirname(suite.absolute), specifier)))
          : normalizeCandidate(resolved);
        if (candidateMatchesChangedFile(candidate, changedSet)) {
          selected.add(suite.repoRelative);
          break;
        }
      }
      if (Date.now() >= deadline) throw new Error('coupling-sweep-scan-budget-exceeded');
    }
    const ordered = [...selected].sort();
    const truncated = ordered.length > COUPLING_SWEEP_MAX_SUITES;
    return {
      suites: truncated ? ordered.slice(0, COUPLING_SWEEP_MAX_SUITES) : ordered,
      truncated,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const budgetExceeded = error instanceof Error && error.message === 'coupling-sweep-scan-budget-exceeded';
    return {
      suites: [],
      truncated: false,
      durationMs: Date.now() - startedAt,
      skipped: true,
      skipReason: budgetExceeded
        ? `类型耦合扫超出扫描预算 ${budgetMs}ms，放弃追加`
        : `类型耦合扫失败放弃追加：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
