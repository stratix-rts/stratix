/**
 * 文件职责：**派单合同一致性预检** —— 验收命令里显式引用的仓内路径，
 *   必须落在合同的 allowedPaths 之内；越界 ⇒ 派单入口零副作用拒派。
 *
 * 事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：
 *   派单把验收命令钉成
 *     `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
 *   同一份合同的 allowedPaths 只有
 *     src/app/services、src/app/__tests__、src/hud/lib、src/hud/__tests__、src/hud/panels、reports/weak-model
 *   —— **不含 src/stratix-gateway/**。那条套件要编译通过就得改 team-previews.test.ts，
 *   worker 无权写 ⇒ 任务注定 failed（白烧 10 分钟），还把编组 mission_1797527718292_1
 *   连坐打成 cancelled。**合同自相矛盾（要求验一个无权修的文件）应当在派单入口被拦下**，
 *   而不是让 worker 烧完超时才知道。
 *
 * 判据（纯判定、零副作用、零 IO —— 排在基线预检**之前**，不浪费基线实跑）：
 *   1. **引用提取**：从验收命令里取 jest（含 `npx jest`）的**位置参数**
 *      （不以 `-` 开头的参数），视为被验证命令引用的仓内相对路径；
 *      `typecheck` / `npm run` 这类不带路径的命令**不算引用**；
 *   2. **归一化**：路径做 posix 归一（去掉 `./` 前缀、折叠重复斜杠、去尾斜杠），
 *      允许是文件或目录；
 *   3. **覆盖判定**：每条引用路径必须落在至少一个 allowedPath 之内
 *      （路径段前缀包含或精确相等 —— 与写范围门禁**同一把尺** isPathPrefix）。
 *   4. **越界 ⇒ 零副作用拒派**：invalid_arguments，details 逐条点名越界路径与
 *      命不中的 allowedPaths；零 spawn、零审计 success 行。
 *
 * 逃生门（`allowContractMismatch`，缺省 false）：显式 true 时放行，但**必须留痕**
 *   （审计台账一行 + console.warn + 回执键）—— 要么拒，要么留痕放行，
 *   不做「警告但放行」的半吊子。它**只豁免本预检**：交付门禁 G2 仍按同一份合同判越界
 *   （越界文件照样 write_scope_violation）—— 与 §逃生门 `allow_off_master`、
 *   续 WIP 预检 `allowForeign` 同一口径（显式强关口 + 审计留痕，不放宽下游裁决）。
 *
 * 与相邻交付的分工（互补，不重写）：verification-output-scope.ts 管的是验收命令
 *   **自己往哪儿写**（输出副作用）；本模块管的是验收命令**要读哪个文件**（输入引用）。
 *   两者共用同一把覆盖尺（isPathPrefix，尾缀 glob 折叠口径一致）。
 *
 * 跨语言同源：scripts/stratix-dispatch.py 的同名判定与文案**逐字对齐**
 *   （守卫见 src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts
 *   的「两侧逐字同源」用例）。
 *
 * 已知边界（两层生效写范围差一组）：MCP 层派单时还会并进「组合根接线缺省写域」
 *   （DEFAULT_WIRING_SCOPE_PATHS，九个组合根接线**文件**），脚本层的本地预检没有
 *   这份清单（Python 侧没有同一份派生）⇒ 脚本层可能比 MCP 层多拒一次。详见
 *   docs/MISSION-GOVERNANCE.md §派单合同一致性预检。
 */

import { isPathPrefix } from './deliverable-intent';

/**
 * 一条**越界引用**：验收命令显式引用的仓内路径，没被合同的 allowedPaths 覆盖。
 *
 * `allowedPaths` 一并带出（归一后的合同面生效清单）—— 拒收文案与 details 要能
 * 点名「命不中的那把尺子」，光说「没被覆盖」不够，调用方得知道拿哪几条去比。
 */
export interface ContractMismatchFinding {
  /** 命中它的验收命令原文。 */
  readonly command: string;
  /** 被引用的仓内相对路径（posix 归一后）。 */
  readonly path: string;
  /** 合同面生效的 allowedPaths（归一后）—— 命不中的那把尺子。 */
  readonly allowedPaths: readonly string[];
}

/**
 * jest 里**取值型**旗标（旗标值不是位置参数）。
 *
 * why 需要这张表：`npx jest --config jest.config.js src/a` 里的 `jest.config.js`
 *   是**配置路径**，不是被验证的文件引用 —— 不跳过它就会把配置路径当成引用，
 *   合同里没列 jest.config.js 就被拒（冤杀）。
 *
 * why 只列 jest 自己的 CLI 旗标：本模块认的是 `jest` 这个可执行名
 *   （jest / npx jest / node_modules/.bin/jest），别的 runner 的旗标不在本表里。
 */
const JEST_VALUE_FLAGS: readonly string[] = [
  '--cacheDirectory', '--changedSince', '--collectCoverageFrom', '--config',
  '--coverageDirectory', '--coverageReporters', '--errorOnDeprecated',
  '--filter', '--globalSetup', '--globalTeardown', '--init', '--maxWorkers',
  '--moduleDirectories', '--moduleFileExtensions', '--moduleNameMapper',
  '--modulePathIgnorePatterns', '--notifyMode', '--outDir', '--outputFile',
  '--prettierPath', '--preset', '--projects', '--reporters', '--resolver',
  '--roots', '--runner', '--selectProjects', '--setupFiles', '--setupFilesAfterEnv',
  '--snapshotFormat', '--snapshotResolver', '--testEnvironment',
  '--testEnvironmentOptions', '--testMatch', '--testPathIgnorePatterns',
  '--testPathPattern', '--testRegex', '--testResultsProcessor', '--transform',
  '--watchPathIgnorePatterns', '--workerIdleMemoryLimit',
  '-c', '-r', '-t',
];

/** 一个命令 token（带「是不是 shell 操作符 / 重定向目标」的标记）。 */
interface CommandToken {
  readonly text: string;
  readonly kind: 'word' | 'operator' | 'redirect_target';
}

/** 重定向操作符（`>` `>>` `<` `<<`，可带 fd 前缀 `2>` `&>` …）。 */
const REDIRECT_OPERATOR_PATTERN = /^(?:\d+|&)?(?:>>?|<<?)$/;

/**
 * 这个操作符是不是「重定向」。
 *
 * why 单列：重定向**不切段**（`npx jest src/a > out.txt` 仍是一条 jest 命令），
 *   但它的**目标**不是被验证的文件引用（`2>/dev/null` 不是仓内路径）。
 */
function isRedirectOperator(text: string): boolean {
  return REDIRECT_OPERATOR_PATTERN.test(text);
}

/**
 * 命令分词（引号感知 + 操作符切段 + 重定向目标标记）。
 *
 * why 切段：`npx jest src/a && npm run build` 里 `npm run build` 段没有 jest ——
 *   不切段就会把整条命令后面的 token 都算成 jest 的参数。
 * why 引号感知：`--testNamePattern "some name"` 里的引号内容是一个整体 token，
 *   引号内含空白 ⇒ 不是路径（由归一那层判掉）。
 * why 认重定向（@since task_1797569090089_52）：`npx jest src/a 2>/dev/null` 里
 *   `2>/dev/null` 是**重定向目标**，不是被验证的仓内路径 —— 不认它，合同一致性预检
 *   就会要求派单方把 `2>/dev/null` 补进 allowedPaths（冤杀：同日实测）。
 * why 认 `!`（同上任务）：`!` 是 shell 逻辑非（前缀操作符），不是路径、也不是命令词。
 */
function tokenize(command: string): CommandToken[] {
  const tokens: CommandToken[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  /** 重定向操作符之后：下一个词是**重定向目标**（不是引用路径）。 */
  let pendingRedirectTarget = false;

  const flush = (kind: CommandToken['kind']): void => {
    if (!started) return;
    tokens.push({ text: current, kind });
    current = '';
    started = false;
  };

  /**
   * 冲掉当前词（带形态判定）。
   *
   * why 形态判定在这里做（而不是在调用点）：重定向目标**紧跟**操作符、中间可以隔空格 ——
   *   `> out.txt` 的目标词是在操作符**之后**的空白处才成词；若在空白处就把 pending
   *   清掉，目标词会被当成普通词（⇒ 又被当仓内路径引用 —— 那正是本次要修的误判）。
   */
  const flushWord = (): void => {
    if (!started) return;
    flush(pendingRedirectTarget ? 'redirect_target' : 'word');
    pendingRedirectTarget = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (quote !== null) {
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      flushWord();
      continue;
    }
    if (char === '>' || char === '<') {
      // 重定向操作符（`>` `>>` `<` `<<`，可带 fd 前缀 `2>` `1>`）。
      let fd = '';
      if (started) {
        if (/^\d+$/.test(current)) {
          fd = current;
          current = '';
          started = false;
        } else {
          flush('word');
        }
      }
      let operator = `${fd}${char}`;
      if (next === char) {
        operator += char;
        index += 1;
      }
      tokens.push({ text: operator, kind: 'operator' });
      pendingRedirectTarget = true;
      continue;
    }
    if (char === '&' && pendingRedirectTarget) {
      // `2>&1` —— 目标是 fd 复制（&1），不是路径。
      current += char;
      started = true;
      while (index + 1 < command.length && /\d/.test(command[index + 1])) {
        current += command[index + 1];
        index += 1;
      }
      continue;
    }
    if (char === '&' && next === '&') {
      flushWord();
      pendingRedirectTarget = false;
      tokens.push({ text: '&&', kind: 'operator' });
      index += 1;
      continue;
    }
    if (char === '|' && next === '|') {
      flushWord();
      pendingRedirectTarget = false;
      tokens.push({ text: '||', kind: 'operator' });
      index += 1;
      continue;
    }
    if (char === '|' || char === ';') {
      flushWord();
      pendingRedirectTarget = false;
      tokens.push({ text: char, kind: 'operator' });
      continue;
    }
    if (char === '!' && !started && (next === undefined || /\s/.test(next))) {
      // 独立的 `!`（shell 逻辑非）：前缀操作符，不是引用路径。
      tokens.push({ text: '!', kind: 'operator' });
      continue;
    }
    current += char;
    started = true;
  }
  flush(pendingRedirectTarget ? 'redirect_target' : 'word');
  return tokens;
}

/**
 * 这个 token 是不是 jest 的可执行名。
 *
 * 认三种形态：`jest`（PATH 上的）、`npx jest`（npx 后面那个 token 本身就是 jest）、
 * `node_modules/.bin/jest`（本地二进制）。
 *
 * why 不认「路径末段叫 jest」（`src/jest` 那种目录引用）：那是**被验证的文件**，
 *   不是可执行名 —— 认成可执行名会把后面的 token 误当成它的位置参数。
 */
function isJestExecutable(token: string): boolean {
  if (token === 'jest') return true;
  return token.endsWith('/.bin/jest');
}

/** 末段像不像一个文件名（有扩展名、不以点开头、不以点结尾）。 */
function looksLikeFileName(segment: string): boolean {
  const dot = segment.lastIndexOf('.');
  return dot > 0 && dot < segment.length - 1;
}

/**
 * posix 归一 + 「像不像仓内相对路径」的判定；不是 ⇒ null（不提取）。
 *
 * 归一：`./src/a` → `src/a`；`src//a/` → `src/a`。
 * 排除：绝对路径（`/`）、家目录（`~`）、环境变量（`$`）、含通配符 / 引号 /
 *   反斜杠 / 空白的（判不准 ⇒ 不提取）、含 `..` 或 `.git` 段的（不是干净的
 *   仓内相对路径）。
 * 「像路径」：至少两段（`src/app/__tests__`），或单段但末段像文件名（`a.test.ts`）。
 */
export function normalizeRepoRelativePath(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('~') || trimmed.startsWith('$')) return null;
  if (/[*?"'`]/.test(trimmed)) return null;
  if (/[\s\\]/.test(trimmed)) return null;
  const segments: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (segment === '') continue;
    if (segment === '.') continue;
    if (segment === '..' || segment === '.git') return null;
    segments.push(segment);
  }
  if (segments.length === 0) return null;
  if (segments.length === 1 && !looksLikeFileName(segments[0])) return null;
  return segments.join('/');
}

/**
 * 这条验收命令显式引用了哪些仓内路径（jest 的位置参数；保序去重）。
 *
 * 判不准的形态一律**不提取**（识别不出 ⇒ 不当引用）—— 与既有预检同一纪律：
 * 只在**可证**的命令文本上作判定，不猜。
 */
export function extractVerificationPathReferences(command: string): string[] {
  const references: string[] = [];
  const tokens = tokenize(command);
  const jestIndex = tokens.findIndex(
    (token) => token.kind === 'word' && isJestExecutable(token.text),
  );
  if (jestIndex < 0) return references;
  for (let index = jestIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    // 切段操作符（`&&` `||` `;` `|`）之后是另一条命令 ⇒ 引用提取到此为止；
    //   重定向操作符不切段（`npx jest src/a 2>/dev/null` 仍是一条 jest 命令）。
    if (token.kind === 'operator' && !isRedirectOperator(token.text)) break;
    // 重定向目标（`2>/dev/null` 里的 /dev/null）与操作符都不是被验证的文件引用。
    if (token.kind !== 'word') continue;
    if (token.text.startsWith('-')) {
      // 取值型旗标：跳过它的值（值不是位置参数）。
      if (JEST_VALUE_FLAGS.includes(token.text)) index += 1;
      continue;
    }
    const normalized = normalizeRepoRelativePath(token.text);
    if (normalized === null) continue;
    if (!references.includes(normalized)) references.push(normalized);
  }
  return references;
}

/**
 * 合同一致性判定（纯函数，无副作用）：哪些引用路径没被 allowedPaths 覆盖。
 *
 * 覆盖判定走 isPathPrefix（与写范围门禁、交付路径预检同一把尺：尾缀 glob 条目
 * `dir/**` 折叠为等价裸目录前缀，路径段前缀比）。
 *
 * @param commands 验收命令原文数组（合同面）
 * @param allowedPaths 合同面生效的写范围条目（归一后的目录前缀）
 * @returns 越界引用清单（保序去重）；识别不出引用 ⇒ 空数组（放行，不说话）
 */
export function findContractMismatchFindings(
  commands: readonly string[],
  allowedPaths: readonly string[],
): ContractMismatchFinding[] {
  const normalizedAllowed = allowedPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  const findings: ContractMismatchFinding[] = [];
  const seen = new Set<string>();
  for (const command of commands) {
    for (const path of extractVerificationPathReferences(command)) {
      if (seen.has(path)) continue;
      seen.add(path);
      if (normalizedAllowed.some((allowed) => isPathPrefix(allowed, path))) continue;
      findings.push({ command, path, allowedPaths: normalizedAllowed });
    }
  }
  return findings;
}

/**
 * 拒收文案（越界 ⇒ 零副作用拒派）。
 *
 * 与 scripts/stratix-dispatch.py 的 contract_mismatch_violation_message
 * **逐字同源**（跨层守卫逐字比对两层的输出）。
 */
export function formatContractMismatchViolation(
  findings: readonly ContractMismatchFinding[],
): string {
  const lines = [
    '派单合同一致性预检：以下验收命令显式引用的仓内路径不在合同的 allowedPaths 内 —— '
      + 'worker 无权写这些路径，验收命令注定失败（实证 task_1797527722434_1：验收命令要跑 '
      + 'src/stratix-gateway/api/routes/__tests__/team-previews.test.ts，合同 allowedPaths 不含 '
      + 'src/stratix-gateway/** ⇒ 任务注定 failed 并连坐取消编组）；本次不派单。',
  ];
  for (const finding of findings) {
    lines.push(
      `  · 命令「${finding.command}」→ 引用路径 ${finding.path} 未被 allowedPaths 覆盖`,
    );
  }
  lines.push('请把该引用路径（或其目录前缀）补进 allowedPaths 后重派；或改用落在合同写范围内的验收命令。');
  return lines.join('\n');
}

/**
 * 显式豁免放行时的留痕文案（`allowContractMismatch=true` ⇒ 放行但必须留痕）。
 *
 * 与 scripts/stratix-dispatch.py 的 contract_mismatch_exemption_message
 * **逐字同源**。
 */
export function formatContractMismatchExemption(
  findings: readonly ContractMismatchFinding[],
): string {
  const lines = [
    '派单合同一致性预检（显式豁免放行）：以下验收命令显式引用的仓内路径不在合同的 allowedPaths 内 —— '
      + 'worker 无权写这些路径，验收命令注定失败；本次按 allowContractMismatch 放行（审计留痕）。',
  ];
  for (const finding of findings) {
    lines.push(
      `  · 命令「${finding.command}」→ 引用路径 ${finding.path} 未被 allowedPaths 覆盖`,
    );
  }
  lines.push('请把该引用路径（或其目录前缀）补进 allowedPaths 后重派；或改用落在合同写范围内的验收命令。');
  return lines.join('\n');
}
