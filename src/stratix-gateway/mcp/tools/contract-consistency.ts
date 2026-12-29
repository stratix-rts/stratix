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
 * 验收命令词形提示（@since task_1798569526236_40 · R2 · 警告级）：合同↔验收一致性预检（findContractAcceptanceGaps）
 *   另带一摞 verificationLints —— 验收命令含 `git status --porcelain` / `-s` / `--short` 词形时提醒
 *   「该探针只看未提交改动、worker 提交后恒空」（实证 task_1798565207495_26：`test -n "$(git status --porcelain …)"`
 *   恒红 ⇒ verification_failed 假红，好交付被 merge 窄门拒）。判定 detectVerificationCommandLints
 *   与 scripts/stratix-dispatch.py 同源；**只 warn 不拦**（不进差集 / 不判红线 / 不建议补合同）。
 *   已知边界：MCP 派单面只在差集非空时渲染整份警告（与 compileConfigHints 同一既有边界），
 *   脚本层本地预检段是本提示的必达面。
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
 *
 * why `--testPathPatterns`（复数，jest 现役拼写）也在表里
 *   （@since task_1797926196239_11 · m17 SPEC）：旗标值**按旗标值整体处理** ——
 *   `--testPathPatterns "src/a.test.ts|src/b.test.ts"` 的值是**一条正则**，
 *   不是位置参数；不跳过它就会被当引用路径抽出去（拆成半截假路径 / 或整条
 *   含 `|` 的怪路径报进越界名单）。正则串的**半截**形态由
 *   collectRawPathTokens 的「`|` 分支不算路径」判据挡掉（见下）。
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
  '--testPathPattern', '--testPathPatterns', '--testRegex', '--testResultsProcessor',
  '--transform', '--watchPathIgnorePatterns', '--workerIdleMemoryLimit',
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
  // 仓内路径不可能含 `|`（正则交替）或 `=`（旗标赋值）⇒ 含它们的 token 是
  //   正则串 / 旗标值，不是路径 ⇒ 不提取（m17 SPEC：正则不拆假路径）。
  if (/[|=]/.test(trimmed)) return null;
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
 * 这条验收命令显式引用了哪些仓内路径（保序去重）。
 *
 * 判不准的形态一律**不提取**（识别不出 ⇒ 不当引用）—— 与既有预检同一纪律：
 * 只在**可证**的命令文本上作判定，不猜。
 *
 * @since task_1797926196239_11（m17 SPEC）：返回值含**读写形状** ——
 *   读形状（跑测试 / 跑检查时被**读**的路径）不再要求进写域；
 *   写形状（命令**往仓里写**的落点）仍要求进写域（既有拦截不放松）。
 *   需要形状时用 {@link extractVerificationReferences}。
 */
export function extractVerificationPathReferences(command: string): string[] {
  return extractVerificationReferences(command).map((reference) => reference.path);
}

/**
 * 一条验收命令里的仓内路径引用（带**读写形状**）。
 *
 * @since task_1797926196239_11（m17 SPEC）。
 */
export interface VerificationPathReference {
  /** 仓内相对路径（posix 归一后）。 */
  readonly path: string;
  /**
   * 形状：
   *   `read`  = 命令**只读**它（跑测试 / 跑检查的被验证对象）—— 不要求进写域；
   *   `write` = 命令**往仓里写**它（重定向落点 / tee / mkdir / touch / cp|mv 的目标）
   *             —— **要求**进写域（worker 无权写 ⇒ 命令注定失败）。
   */
  readonly shape: 'read' | 'write';
}

/**
 * **落盘形态**命令（其路径参数是**写落点**）。
 *
 * why 是「起步映射表」而不是「所有命令」：判「这个 token 是写落点」要能**证** ——
 *   只有明确的落盘命令（tee / mkdir / touch / cp / mv）+ 重定向目标才算；
 *   其余泛泛路径 token 判不出落点 ⇒ 不提取（与既有预检同一纪律）。
 */
const WRITE_FORM_COMMANDS: ReadonlySet<string> = new Set([
  'tee', 'mkdir', 'touch', 'cp', 'mv',
]);

/**
 * 落盘形态命令的**路径参数个数**（写落点落在哪个参数上）。
 *
 *   tee / mkdir / touch = 全部路径参数都是写落点；
 *   cp / mv = **最后一个**路径参数是目标（前面的是源，只读）。
 */
const WRITE_FORM_TAIL_ONLY_COMMANDS: ReadonlySet<string> = new Set(['cp', 'mv']);

/** 落盘形态命令里取值型旗标（旗标值不是路径参数）。 */
const WRITE_FORM_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-o', '--output', '-m', '--mode', '-d', '--directory',
]);

/**
 * 这个写落点像不像**仓内**路径（带目录段的仓内相对路径）。
 *
 * why 要求带目录段：仓根下的裸文件名（`out.txt`）落点**判不准** ——
 *   命令可能在子目录里跑、也可能落在临时目录 ⇒ 判不准就不提取（既有纪律）；
 *   带目录段的（`reports/x.json`、`src/a.ts`）才是可证的仓内落点。
 */
function isRepoTreeWriteTarget(path: string): boolean {
  return path.includes('/');
}

/**
 * 抽出这条验收命令里的**写落点**（落盘形态命令的目标 + 重定向目标；保序去重）。
 *
 * why 重定向目标也在这条通道里：`npx jest x > reports/out.json` 里的
 *   `reports/out.json` 是命令**往仓里写**的落点 ⇒ 它必须在写域内
 *   （worker 无权写 ⇒ 命令注定失败）—— 与读形状的引用（被验证的测试文件）
 *   分开记账。
 */
function extractWriteShapeReferences(command: string): string[] {
  const references: string[] = [];
  const push = (value: string): void => {
    const normalized = normalizeRepoRelativePath(value);
    if (normalized === null) return;
    if (!isRepoTreeWriteTarget(normalized)) return;
    if (!references.includes(normalized)) references.push(normalized);
  };
  const tokens = tokenize(command);
  /** 上一枚操作符（重定向的**方向**靠它判：`>` 写、`<` 读）。 */
  let previousOperator = '';
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    // 切段操作符之后是另一条命令 ⇒ 落点归属重新开始（重定向操作符不切段）。
    if (token.kind === 'operator' && !isRedirectOperator(token.text)) {
      previousOperator = token.text;
      continue;
    }
    if (token.kind === 'operator') {
      previousOperator = token.text;
      continue;
    }
    // 重定向目标（`> reports/out.json`）= 写落点（`2>/dev/null` 判不成仓内路径 ⇒ 跳过）；
    //   **输入**重定向（`< src/a.ts`）是**读** ⇒ 不是落点（源文件不需要写权限）。
    if (token.kind === 'redirect_target') {
      if (previousOperator.includes('>')) push(token.text);
      continue;
    }
    if (token.kind !== 'word') continue;
    const name = token.text.split('/').pop() ?? token.text;
    if (!WRITE_FORM_COMMANDS.has(name)) continue;
    // 收集该落盘命令的路径参数（跳过旗标与操作符）。
    const args: string[] = [];
    let cursor = index + 1;
    while (cursor < tokens.length) {
      const arg = tokens[cursor];
      if (arg.kind !== 'word') break;
      if (arg.text.startsWith('-')) {
        // 取值型旗标（`dd of=…` 之类）跳过它的值。
        if (WRITE_FORM_VALUE_FLAGS.has(arg.text)) cursor += 1;
        cursor += 1;
        continue;
      }
      args.push(arg.text);
      cursor += 1;
    }
    if (args.length === 0) continue;
    if (WRITE_FORM_TAIL_ONLY_COMMANDS.has(name)) {
      push(args[args.length - 1]);
    } else {
      for (const arg of args) push(arg);
    }
    index = cursor - 1;
  }
  return references;
}

/**
 * 这条验收命令引用了哪些仓内路径，及其**读写形状**（保序去重）。
 *
 * why 分形状是本轮的核心（@since task_1797926196239_11 · m17 SPEC）：
 *   预检的拦截理由是「worker 无权写这些路径，验收命令注定失败」——
 *   而**跑测试 / 跑检查只需要读**（`npx jest <测试路径>` 读那份测试文件，
 *   跑完不改它）⇒ 把只读回归目录扩进写域是**污染最小写域**（实证 S1 三次 +
 *   m18 一次派单：验收命令被收缩到写域内单文件，目录级回归退回父会话收割跑）。
 *   写形状（重定向 / tee / mkdir / touch / cp|mv 目标）才是真落盘 ⇒ 仍要求进写域。
 */
export function extractVerificationReferences(command: string): VerificationPathReference[] {
  const references: VerificationPathReference[] = [];
  const index = new Map<string, number>();
  const push = (path: string, shape: 'read' | 'write'): void => {
    const existing = index.get(path);
    if (existing !== undefined) {
      // 同一路径**既读又写**（`npx jest x > x`）⇒ 按**写**算 ——
      //   写落点必须进写域（读形状放行只对「只读」的路径成立）。
      if (shape === 'write' && references[existing].shape === 'read') {
        references[existing] = { path, shape: 'write' };
      }
      return;
    }
    index.set(path, references.length);
    references.push({ path, shape });
  };

  // ── 读形状：jest 的位置参数（被验证对象；只读）──
  const tokens = tokenize(command);
  const jestIndex = tokens.findIndex(
    (token) => token.kind === 'word' && isJestExecutable(token.text),
  );
  if (jestIndex >= 0) {
    for (let index = jestIndex + 1; index < tokens.length; index += 1) {
      const token = tokens[index];
      // 切段操作符（`&&` `||` `;` `|`）之后是另一条命令 ⇒ 引用提取到此为止；
      //   重定向操作符不切段（`npx jest src/a 2>/dev/null` 仍是一条 jest 命令）。
      if (token.kind === 'operator' && !isRedirectOperator(token.text)) break;
      // 重定向目标（`2>/dev/null` 里的 /dev/null）与操作符都不是被验证的文件引用。
      if (token.kind !== 'word') continue;
      if (token.text.startsWith('-')) {
        // 取值型旗标：跳过它的值（值不是位置参数；旗标值**按整体**处理，
        //   正则串不按 `|` 拆成多条路径）。
        if (JEST_VALUE_FLAGS.includes(token.text)) index += 1;
        continue;
      }
      const normalized = normalizeRepoRelativePath(token.text);
      if (normalized === null) continue;
      push(normalized, 'read');
    }
  }

  // ── 写形状：落盘形态命令的目标 + 重定向目标 ──
  for (const path of extractWriteShapeReferences(command)) {
    push(path, 'write');
  }

  return references;
}

/**
 * 合同一致性判定（纯函数，无副作用）：哪些**写形状**引用路径没被 allowedPaths 覆盖。
 *
 * 覆盖判定走 isPathPrefix（与写范围门禁、交付路径预检同一把尺：尾缀 glob 条目
 * `dir/**` 折叠为等价裸目录前缀，路径段前缀比）。
 *
 * why 只判**写形状**引用（@since task_1797926196239_11 · m17 SPEC）：
 *   本预检的拦截理由是「worker 无权写这些路径，验收命令注定失败」——
 *   而**跑测试 / 跑检查只需要读**（`npx jest <测试路径>` 读那份测试文件、跑完不改它）
 *   ⇒ 把只读回归目录扩进写域是**污染最小写域**（实证 S1 三次 + m18 一次派单：
 *   验收命令被收缩到写域内单文件，目录级回归退回父会话收割跑 —— 本应 worker 自验）。
 *   写形状（重定向落点 / tee / mkdir / touch / cp|mv 目标）才是真落盘 ⇒ 仍要求进写域，
 *   既有拦截零回归（该拦的照样拦）。
 *
 * @param commands 验收命令原文数组（合同面）
 * @param allowedPaths 合同面生效的写范围条目（归一后的目录前缀）
 * @returns 越界**写落点**清单（保序去重）；识别不出写落点 ⇒ 空数组（放行，不说话）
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
    for (const reference of extractVerificationReferences(command)) {
      // 读形状引用（被验证对象）**不要求**进写域 ⇒ 不进差集（放行 + 留痕，
      //   留痕在合同↔验收一致性预检的 readReferences 档）。
      if (reference.shape !== 'write') continue;
      if (seen.has(reference.path)) continue;
      seen.add(reference.path);
      if (normalizedAllowed.some((allowed) => isPathPrefix(allowed, reference.path))) continue;
      findings.push({ command, path: reference.path, allowedPaths: normalizedAllowed });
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

// ════════════════════════════════════════════════════════════════════════════
// 合同↔验收一致性预检（@since task_1797734010972_71 · mission_1797725381009_5）
// ════════════════════════════════════════════════════════════════════════════
//
// 与上面那条「合同一致性预检」的分工：
//   上面那条判的是**验收命令自己写明的引用**（jest 位置参数）—— 纯文本、零 IO、
//     命中即**拒派**。
//   本节判的是**验收标准蕴含、但合同没写**的强制触点 —— 需要读仓（grep 命中面、
//     import 闭包、测试影响面），命中**只警告 + 给补合同建议**（不拒派），
//     自动并入合同是**缺省关**的可配置开关（`autoExtendAllowedPaths`）。
//
// 事故形态（三条同型实证）：
//   ① task_1797684978433_28（R4 一句话建队向导）：任务指令点名真机证据落
//      `reports/live/2026-12-19-team-wizard-r4/`，合同 allowedPaths 只有
//      reports/design、reports/ui-ab、reports/weak-model ⇒ worker 写完被判
//      write_scope_violation（15 个文件越界），编组连坐 cancelled。
//   ② mission_1797713884137_13 R1（task_1797712743974_1）：需求点名
//      `dsh.ts` 要改（常量转发导出），合同却把
//      `src/app/services/cli-transport/adapters/dsh.ts` 放进 **forbiddenPaths**
//      ⇒ 合同自相矛盾（R2 才补列）。
//   ③ mission_1797693619888_90（task_1797723473637_3）：验收命令
//      `git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src` 要求零残留
//      +「全量 jest 0 失败」⇒ 强制改动 `api/routes/lra.ts`、`tests/contract/
//      rest-face.test.ts`、`tests/stratix-gateway/AgentOrchestrationService.test.ts`
//      三个合同外文件（另加 `scripts/dead-code-scan.ts` 的台账 ratchet）。
//
// **红线不动**：落在 forbiddenPaths 里的强制触点只报「合同自相矛盾」，**绝不放宽**
//   forbidden（也不并进 allowedPaths）—— 越界红线是派单方的红线，本预检只负责让
//   矛盾**看得见**。
//
// 零差集 ⇒ 零干扰：不产告警、回执**连键都不带**（与既有预检同一纪律）。
//
// 跨语言同源：本节判定**只在 MCP 层**（需要读仓；脚本层无仓视图）—— 脚本层
//   派单仍由既有「合同一致性预检」把关，两层分工在 docs/MCP-SPEC.md 写明。
//
// ── declared_path 降噪（@since task_1797747068496_21 · mission_1797747068496_21）──
//
// 反面实证（2026-12-20 双实证，5 连误报）：declared_path 启发式把 SPEC 正文里的
//   **纯读引用**误报成「worker 必须动」的强制写触点，每单都弹「补合同后重派」建议，
//   照做反而**错误扩写域**（警报疲劳 ⇒ 真漏列警告被淹）：
//   ① `tsconfig.build-backend.json` —— tsc --noEmit **只读**，永不该进写域；
//   ② `docs/UBIQUITOUS-LANGUAGE.md` —— 「术语按 XX」纯引用；
//   ③ `reports/design/whitebox-readiness-20261220.md` —— 背景引用；
//   ④ `packages/task-engine` —— 正文提及目录 ≠ 要写全目录
//      （实际只写 packages/task-engine/package.json 且已在 allowed）；
//   ⑤ import_closure **连坐**：把引用了 docs/UBIQUITOUS-LANGUAGE 的 src/ 下测试文件
//      标成「强制触点落在 forbiddenPaths 内 ⇒ 合同自相矛盾」，全为误报。
//
// 降噪判据（**只降噪、不放宽红线**、不自动改合同）：
//   1. **意图分档**（红线 / 只读 / 写域声明 / 写）：与 deliverable-intent 的
//      读/写分档同源，判据只有一份；
//   2. **纯读引用不判强制触点**：只读动词短语（跑 / 读 / 参照 / 按 XX 文档 /
//      术语按 / 对照 / 实证引用）、命令参数形态（`npx tsc -p tsconfig.x.json`）、
//      「按 XX 文档」⇒ 降级成纯读引用（结果里**看得见**，但不进差集、不连坐）；
//   3. **目录级提及被精确路径收窄**：正文同时点名了目录下的精确文件路径 ⇒
//      只对精确路径生效，**不推断整目录**是强制触点；
//   4. **连坐只从「必须写」的种子发起**：纯读来源**不连坐**（import_closure /
//      test_impact / route_mount 连带面都从真强制触点发起）。
//
// 双向钉死（回归见 __tests__/task-contract-consistency-noise-reduction.test.ts）：
//   ① 2026-12-20 两单 SPEC 重放 = **零误报告警**；
//   ② 历史真实漏列三例（adapters/dsh.ts / 零残留验收 4 文件 / 真机证据目录）
//      **仍要被抓到**（降噪不许降过头 ⇒ 不许把真漏列一起吞掉）。
//
// ── 读意图降噪 R1 + 影响面降提示面（@since task_1797859800715_34）──────────
//
// 实证 task_1797854243999_10（mission_1797836469395_41，纯调研单）：SPEC 的
//   「必读清单」列了 adapters/custom.ts、capability-registry.ts、claude.ts、
//   manifest.ts、claude-mcp-client.ts、src/core/custom-agent.ts、
//   packages/contracts/src/core/types.ts 与 docs 三件；合同 forbiddenPaths =
//   src/**、packages/**。派单预检却把这些**只读引用**判成 declared_path
//   「必须写」⇒ 连带 27 条 import_closure / test_impact 影响面全被报成
//   「验收蕴含必须动但合同没覆盖 / 合同自相矛盾」—— 噪音盖住真缺陷。
//
// 本轮两条改动（各管一头，**都不放宽红线**）：
//   ① **读意图补口**：「必读」进只读标记表（双向）、裸「读」进只向前标记表 ——
//      「必读清单：X、Y」整串判读来源（「必读」整词优先，不与内嵌的「读」双算）；
//   ② **影响面降提示面**：import_closure / test_impact 是「会被波及」的文件，
//      **不是**写目标 ⇒ 一律不进 uncovered / forbiddenConflicts /
//      suggestedAllowedPaths，改走 `impactAdvisories`（结果数据 + 警告文本的
//      信息段，能回答「这条为什么没报」）。种子成因（declared_path /
//      grep_residue / route_mount）判定**一字不动** ⇒ 真漏列仍要被抓到。
//
// ── 引文降噪 R2（@since task_1797893597171_1 · mission_1797886693053_12）────
//
// 实证（2026-12-22 m4 · mission_1797884550449_4 派单）：m4 的 brief 正文里
//   「交付信封 changes=[]、workspace.diff 空」这句**实证陈述**提到裸词 workspace.diff
//   —— 那是**交付信封的字段名**，不是仓内路径；但预检的「裸词 ⇒ 仓内唯一同名文件」
//   解析把它落到了仓里**唯一**叫 workspace.diff 的文件上：
//   reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff
//   —— 一份**历史探针工件** ⇒ 被判成 declared_path「必须动」⇒ 建议「补进 allowedPaths」。
// 实为**引文非写落点**：建议失真且**诱导扩权**（预检自身不自动改合同，但建议本身
//   就是错误信号 —— 照做会把写域扩到一份历史工件上）。
//
// 本轮在**既有意图分档**上加一档「引文」（不是另起炉灶，判据仍只有一份）：
//   1. **形态**：候选路径是**历史证据工件**形态 ——
//      reports/**/artifacts/<task_id>/…（历史探针工件目录）或
//      reports/**/<task_id>.<ext>（历史轮次产物，如 reports/weak-model/task_<id>.md）；
//      候选路径 = 路径词本身（带斜杠的）或它**唯一同名**解析出来的仓内文件（裸词）；
//   2. **语境**：所在句是**引用语境** —— 实证 / 背景 / 历史 / 上一轮 / 引文 …
//      **语气**，**或**只读作用域（如「动手前必读：…」清单里）；
//   两条**同时**成立 ⇒ 降为**只读引用**（进 readReferences，**不进** uncovered /
//      forbiddenConflicts / suggestedAllowedPaths，**不进**告警文案）。
//
// why 两条都要：只看形态会把**本轮的写落点**一起吞掉（「产出
//   reports/weak-model/task_<本任务id>.md」也是那个形态）；只看语气则会把普通路径词
//   也降掉（v1.86 已经降过一轮纯读引用，本轮只补「历史工件形态」这一类）。
//
// 写标记**直接支配**该路径时（标记与路径之间只隔着分隔符，如「产出 reports/x.md」）
//   ⇒ 那是真写落点，**降噪不许吞**（真漏列仍要被抓到）；写标记**非支配**时
//   （如「交付信封 changes=[]、workspace.diff 空」——「交付」支配的是「信封」，
//   不是那个字段名）⇒ 交给引文档判。
//
// ── 只读标注降噪 R3（@since task_1798274844503_91 · mission_1798268895840_94）────
//
// 实证（2026-12-26 task_1798268852485_80，纯报告盘点单）：SPEC 的「干活位置」列
//   全是**只读引用**（X 仓 docs/DEMO-MODE.md、world 仓 src/world/objects/ 等），
//   合同 allowedPaths=reports/ 完全正确（零代码单本来就不该动那些文件），
//   派单预检却产出 **7 条 declared_path 告警**并称「合同自相矛盾（要求动却禁改）」。
//   告警每单必响＝噪音，且会误导派单方**错误扩域**。
//
// 根因（三条，合起来才误报）：
//   ① **标注跨行**：SPEC 的只读标注写在**清单头**（「- **读源码（全部只读）**：」），
//      路径在**下一行**的清单项里 ⇒ 子句按 \n 切分后标记作用域断了 ⇒ 路径回落成
//      「默认写落点」；
//   ② **默认写当证据**：「无标记 ⇒ 默认写落点」这条兜底，把「**没提**」当成了
//      「要动」—— 但同一路径在别处有**显式只读标注** ⇒ 显式证据应压过兜底；
//   ③ **英文标注不认**：`read-only reference` 这类标注词不在任何词表里。
//
// 本轮口径（**只收窄 declared_path 误报面**，不动既有各档对外语义）：
//   1. **只读标注作用域**（新增一档判据，与红线档**不同源**）：
//      路径所在**片段**带只读标注（只读 / 只引用 / 禁碰 / 禁改 / read-only …）⇒
//      该片段的路径判**只读引用**（进 readReferences，不进 declared_path 触点集）；
//      标注在**清单头**时，作用域**延伸**到它引入的那串清单项（缩进更深者）。
//   2. **显式写证据压过只读标注**：写标记在路径**之前**（同子句），或**紧跟在**
//      路径之后（「src/x.ts 要改」）⇒ 那是真写落点 ⇒ 仍然进 declared_path
//      （降噪不许降过头 ⇒ 真漏列仍要被抓到）。
//   3. **合并优先级**（唯一改动的对外行为）：只读标注 > **默认**写落点；
//      显式写落点 > 只读标注；其余各档之间的相对关系**一字不动**。
//
// why 与红线档不同源：红线（「不许动」）是派单方的**禁区**，它进 readReferences
//   时带 `redline` 标记、且**绝不**进补写域建议；只读标注（「只看不改」）是
//   **修饰性**标注 —— 出现在**肯定句**里（「干活位置：X（只读引用）」），
//   语义是「这不是落点」，不是「这是禁区」。

/** 一条**强制触点**的成因分类。 */
export type ContractAcceptanceTouchKind =
  /** 验收命令的 `git grep` 零残留命中面。 */
  | 'grep_residue'
  /** 交付要求（任务指令 / brief 三段）点名的落点。 */
  | 'declared_path'
  /** 路由挂载字面量连带面（被拆路由的挂载点 / 需求点名的新路由）。 */
  | 'route_mount'
  /** 编译依赖闭包（强制触点的引用方）。 */
  | 'import_closure'
  /** 验收 0 失败波及的测试文件。 */
  | 'test_impact';

/** 一条强制触点：验收/交付要求蕴含「必须动」的文件（仓内相对路径）。 */
export interface ContractAcceptanceTouchPoint {
  /** 仓内相对路径（posix 归一后；目录形态就是目录前缀）。 */
  readonly path: string;
  /** 成因分类。 */
  readonly kind: ContractAcceptanceTouchKind;
  /** 证据（命中的命令原文 / 文本片段 / 字面量）。 */
  readonly evidence: string;
}

/**
 * **影响面**成因（「会被波及」而不是「必须写」）。
 *
 * why 单列一档：这两条成因推出来的是强制触点的**引用方 / 测试波及面** ——
 *   它们「编译或验收会被波及」，但**不是**「worker 必须写」的落点。
 */
export type ContractAcceptanceImpactKind = 'import_closure' | 'test_impact';

/**
 * 一条**影响面**提示（不进差集、不判红线矛盾、不建议补合同）。
 *
 * why 单列一档（@since task_1797859800715_34）：实证 task_1797854243999_10
 *   （mission_1797836469395_41，纯调研单）里，SPEC 的「必读清单」被误判成
 *   「必须写」⇒ 连带 27 条 import_closure / test_impact 影响面全被报成
 *   「验收蕴含必须动但合同没覆盖 / 合同自相矛盾」—— **噪音盖住真缺陷**。
 *   影响面不是写目标 ⇒ 一律不进 `uncovered` / `forbiddenConflicts` /
 *   `suggestedAllowedPaths`；但**必须看得见**（否则「这条为什么没报」没人答）。
 *
 * why 降提示面 ≠ 降过头：种子成因（`declared_path` / `grep_residue` /
 *   `route_mount`）的判定**一字不动**，历史真实漏列仍要被抓到。
 */
export interface ContractAcceptanceImpactAdvisory {
  /** 仓内相对路径（posix 归一后）。 */
  readonly path: string;
  /** 成因（影响面的来源）。 */
  readonly kind: ContractAcceptanceImpactKind;
  /** 证据（命中面说明）。 */
  readonly evidence: string;
  /** 为什么它没进差集（机器可读地回答「这条为什么没报」）。 */
  readonly reason: string;
}

/** 影响面成因 ⇒ 提示文案里的「为什么没报」（单一出处）。 */
const IMPACT_ADVISORY_REASON: Readonly<Record<ContractAcceptanceImpactKind, string>> = {
  import_closure: '编译依赖闭包（引用了强制触点）—— 是「会被波及」的影响面，不是写目标',
  test_impact: '验收 0 失败波及的测试文件 —— 是「会被波及」的影响面，不是写目标',
};

/**
 * 编译配置面提示的一条命中（@since task_1798039631194_26 · mission_1798039631194_26）。
 *
 * **警告级**（不进差集 / 不判红线 / 不建议补合同）：验收命令含 typecheck / jest / tsc
 *   类命令 ⇒ 编译配置面文件（tsconfig*.json / jest.config.js）是这些命令的**强制读入
 *   配置** —— 合同漏列它们时，worker 无权补写 ⇒ 验收命令注定失败。必须在派单入口
 *   就看得见（文案与 scripts/stratix-dispatch.py **逐字同源**）。
 */
export interface ContractAcceptanceCompileConfigHint {
  /** 命中它的验收命令原文。 */
  readonly command: string;
  /** 该命令的强制读入配置面（固定词形 `tsconfig*.json` / `jest.config.js`，保序去重）。 */
  readonly configPaths: readonly string[];
}

/**
 * 编译配置面的成因文案（单一出处；警告段头部与 scripts/stratix-dispatch.py 的
 *   `_COMPILE_CONFIG_CLOSURE_NOTE` **逐字同源** —— 改这里必须同步改那边）。
 */
const COMPILE_CONFIG_CLOSURE_NOTE =
  'tsconfig*.json 与 jest.config.js 是这些命令的强制读入配置，'
  + '漏列进合同写范围 ⇒ worker 无权补写 ⇒ 验收命令注定失败';

/**
 * 编译配置面判定（纯函数、零副作用、零 IO）—— 与 scripts/stratix-dispatch.py 的
 *   `find_compile_config_hints` **逐字同源**（同一组分词口径 + 同一组命中词形）。
 *
 * 判据（@since task_1798039631194_26 · mission_1798039631194_26）：
 *   1. 复用 {@link tokenize}（引号感知 + 操作符切段 + 重定向目标标记）分词；
 *   2. **切段后**逐段看 word token：含 `typecheck` / `tsc` / `jest` 词形（词边界）
 *      ⇒ 该**整条命令**命中 `tsconfig*.json` 与 `jest.config.js` 两个固定词形
 *      （SPEC 原文钉的就是这两个词形；`npm run build:task-engine` 这类只含子串
 *      `task` 的命令**不**命中 —— 词边界判掉）；
 *   3. 零命中 ⇒ 返回空数组 ⇒ gap 字段为空、文案不渲染该段（零回归：无
 *      typecheck / jest 命令的既有合同预检输出一字不变）。
 */
export function detectCompileConfigClosureHints(
  verificationCommands: readonly string[],
): ContractAcceptanceCompileConfigHint[] {
  const hints: ContractAcceptanceCompileConfigHint[] = [];
  for (const command of verificationCommands) {
    const configPaths: string[] = [];
    for (const token of tokenize(command)) {
      if (token.kind !== 'word') continue;
      if (!/\b(?:typecheck|tsc|jest)\b/.test(token.text)) continue;
      for (const configPath of ['tsconfig*.json', 'jest.config.js']) {
        if (!configPaths.includes(configPath)) configPaths.push(configPath);
      }
      break;
    }
    if (configPaths.length === 0) continue;
    hints.push({ command, configPaths });
  }
  return hints;
}

/**
 * 验收命令词形提示的一条命中（@since task_1798569526236_40 · R2）。
 *
 * **警告级**（不进差集 / 不判红线 / 不建议补合同）：验收命令含 `git status --porcelain` /
 * `-s` / `--short` 词形 —— 它只看**未提交**改动，而交付要求 worker 先 commit、G2 在提交之后跑
 * ⇒ 输出恒空：非空断言恒红（假红，实证 task_1798565207495_26）、空断言恒真（验收失效）。
 * 派单入口必须看得见（文案与 scripts/stratix-dispatch.py **同源**）。
 */
export interface ContractAcceptanceVerificationLint {
  /** 词形分类（目前只有一族）。 */
  readonly kind: 'git_status_porcelain';
  /** 命中它的验收命令原文。 */
  readonly command: string;
}

/** git 的取值型全局选项（`git -C <path> status …`：选项后面跟的是值，不是子命令）。 */
const GIT_STATUS_GLOBAL_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
]);

/**
 * 验收命令词形的成因文案（单一出处；警告段头部与 scripts/stratix-dispatch.py 的
 * `_GIT_STATUS_PORCELAIN_NOTE` **逐字同源** —— 改这里必须同步改那边）。
 */
const GIT_STATUS_PORCELAIN_NOTE =
  'git status --porcelain / -s / --short 只看未提交改动，而交付要求 worker 先 commit、'
  + 'G2 在提交之后跑 ⇒ 输出恒空：非空断言恒红（假红）、空断言恒真（验收失效）';
const PORCELAIN_LONG_FLAGS: ReadonlySet<string> = new Set(['--porcelain', '--short']);
const PORCELAIN_LONG_PREFIX = '--porcelain=';
/** 含 s 的短旗标簇（-s / -sb / -bs …；`--show-stash` 这类双划线长旗标不命中）。 */
const PORCELAIN_SHORT_CLUSTER_PATTERN = /^-[A-Za-z]*s[A-Za-z]*$/;

function isPorcelainFamilyFlag(token: string): boolean {
  if (PORCELAIN_LONG_FLAGS.has(token) || token.startsWith(PORCELAIN_LONG_PREFIX)) return true;
  return PORCELAIN_SHORT_CLUSTER_PATTERN.test(token);
}

/** 剥掉 token 首尾的命令替换 / 反引号残片（`$(git` → `git`，`--porcelain)` → `--porcelain`）。 */
function stripSubstitutionFragments(token: string): string {
  let stripped = token.replace(/^`+|`+$/g, '');
  if (stripped.startsWith('$(')) stripped = stripped.slice(2);
  while (stripped.endsWith(')')) stripped = stripped.slice(0, -1);
  return stripped.replace(/^`+|`+$/g, '');
}

/** 同一命令段内：`git [全局选项…] status <porcelain 旗标…>` ⇒ true。 */
function wordsHitGitStatusPorcelain(words: readonly string[]): boolean {
  for (let index = 0; index < words.length; index += 1) {
    if (words[index] !== 'git') continue;
    let cursor = index + 1;
    while (cursor < words.length && words[cursor].startsWith('-')) {
      if (GIT_STATUS_GLOBAL_VALUE_FLAGS.has(words[cursor]) && cursor + 1 < words.length) cursor += 2;
      else cursor += 1;
    }
    if (cursor < words.length && words[cursor] === 'status') {
      return words.slice(cursor + 1).some(isPorcelainFamilyFlag);
    }
  }
  return false;
}

/**
 * 一条命令文本里是否含 `git status` porcelain 家族词形（引号感知 + 操作符切段 + 递归命令替换）。
 *
 * 与 scripts/stratix-dispatch.py 的 `_command_has_git_status_porcelain` **逐字同源**（守卫见
 * tools/__tests__/contract-consistency-verification-lint.test.ts 的跨语言向量比对）：
 *   1. 复用 {@link tokenize}；非重定向操作符切段后逐段看 word token；
 *   2. 段内 `git` 紧接（可隔取值型全局选项）`status`，其后任一 token 是 porcelain 家族旗标 ⇒ 命中；
 *   3. token 含 `$(` ⇒ 剥出 first `$(` 到 last `)` 的内层文本递归判；首尾残片 / 反引号剥掉再判；
 *   4. `echo "git status --porcelain"`（纯引号字面量、无 `$(`）⇒ 不命中（字面量不是探针）；
 *   5. 识别不出 ⇒ 不命中（fail-open）。
 */
function commandHasGitStatusPorcelain(command: string): boolean {
  let words: string[] = [];
  const flush = (): boolean => {
    const hit = wordsHitGitStatusPorcelain(words);
    words = [];
    return hit;
  };
  for (const token of tokenize(command)) {
    if (token.kind === 'operator' && !isRedirectOperator(token.text)) {
      if (flush()) return true;
    } else if (token.kind === 'word') {
      const text = token.text;
      const substitutionStart = text.indexOf('$(');
      if (substitutionStart >= 0) {
        let inner = text.slice(substitutionStart + 2);
        const substitutionEnd = inner.lastIndexOf(')');
        if (substitutionEnd >= 0) inner = inner.slice(0, substitutionEnd);
        if (inner.length > 0 && commandHasGitStatusPorcelain(inner)) return true;
      }
      if (text.length > 1 && text.startsWith('`') && text.endsWith('`') && commandHasGitStatusPorcelain(text.slice(1, -1))) {
        return true;
      }
      const normalized = stripSubstitutionFragments(text);
      if (normalized.length > 0) words.push(normalized);
    }
  }
  return flush();
}

/**
 * 验收命令词形判定（纯函数、零副作用、零 IO）—— 与 scripts/stratix-dispatch.py 的
 * `find_git_status_porcelain_commands` **逐字同源**：逐条命令整条判，命中按序去重；零命中 ⇒ []
 * ⇒ gap 字段为空、文案不渲染该段（零回归：无该词形的既有合同预检输出一字不变）。
 */
export function detectVerificationCommandLints(
  verificationCommands: readonly string[],
): ContractAcceptanceVerificationLint[] {
  const lints: ContractAcceptanceVerificationLint[] = [];
  for (const command of verificationCommands) {
    if (lints.some((lint) => lint.command === command)) continue;
    if (commandHasGitStatusPorcelain(command)) lints.push({ kind: 'git_status_porcelain', command });
  }
  return lints;
}

/** 合同↔验收一致性预检的判定结果（纯数据，无副作用）。 */
export interface ContractAcceptanceGap {
  /**
   * 全部**强制触点**（保序去重）—— 「必须动」的落点。
   *
   * why 不含影响面（@since task_1797859800715_34）：影响面（`import_closure` /
   *   `test_impact`）不是写目标，混进来会让「强制触点 ⊆ 差集」这条不变量失真；
   *   它们另走 {@link ContractAcceptanceGap.impactAdvisories} 一档。
   */
  readonly touchPoints: readonly ContractAcceptanceTouchPoint[];
  /** 没被 allowedPaths 覆盖的那些（= 差集）。 */
  readonly uncovered: readonly ContractAcceptanceTouchPoint[];
  /** 差集里**同时**落在 forbiddenPaths 内的那些（合同自相矛盾）。 */
  readonly forbiddenConflicts: readonly ContractAcceptanceTouchPoint[];
  /** 建议补进 allowedPaths 的条目（**不含** forbidden 冲突项 —— 红线不放宽）。 */
  readonly suggestedAllowedPaths: readonly string[];
  /**
   * 被降噪掉的**纯读引用**（术语表 / 背景文档 / 验收命令参数 / 被精确路径收窄的目录提及）。
   *
   * why 留在结果里：这摞路径**不是**强制触点（不进差集、不连坐），但降噪降了什么
   *   必须**看得见** —— 否则「为什么这条没报」没人能答（2026-12-20 的 5 连误报就是
   *   因为「为什么老报这条」没人答得上来）。
   */
  readonly readReferences: readonly DeclaredReadReference[];
  /**
   * **影响面**提示（`import_closure` / `test_impact` 成因 ⇒ 不进差集）。
   *
   * 只收**没被 allowedPaths 覆盖**的那些（已被合同覆盖的影响面没人关心）。
   * 它们**不进** `uncovered` / `forbiddenConflicts` / `suggestedAllowedPaths` ——
   * 是「会被波及」的文件，不是「你必须写」的落点（连落在 forbiddenPaths 内也
   * **不构成**合同自相矛盾）。
   */
  readonly impactAdvisories: readonly ContractAcceptanceImpactAdvisory[];
  /**
   * 编译配置面提示（@since task_1798039631194_26 · mission_1798039631194_26）。
   *
   * **警告级**（不进差集 / 不判红线 / 不建议补合同 —— 零回归：命中才出现，
   *   零命中 ⇒ 空数组、文案不渲染该段）。验收命令含 typecheck / jest / tsc 类命令
   *   ⇒ tsconfig*.json / jest.config.js 是强制读入配置，漏列 ⇒ worker 无权补写
   *   ⇒ 验收注定失败 —— 派单入口必须看得见。
   */
  readonly compileConfigHints: readonly ContractAcceptanceCompileConfigHint[];
  /**
   * 验收命令词形提示（@since task_1798569526236_40 · R2）。
   *
   * **警告级**（不进差集 / 不判红线 / 不建议补合同 —— 零回归：命中才出现，零命中 ⇒ 空数组、
   * 文案不渲染该段）。验收命令含 `git status --porcelain` / `-s` / `--short` 词形 ⇒ 该探针只看
   * 未提交改动、提交后恒空（非空断言恒红 = 假红；空断言恒真 = 验收失效）—— 派单入口必须看得见。
   *
   * **已知边界（如实记）**：本段与编译配置面提示段共用 `formatContractAcceptanceWarning`
   * 这一出口，而派单面（tools/task.ts，不在本单写域）只在差集非空时才渲染整份警告 ——
   * 差集为空的 lint-only 场景在 MCP 派单面**不渲染**（与 compileConfigHints 同一既有边界）；
   * 脚本层（stratix-dispatch.py 本地预检段）零命中不打印、命中必打印，是本提示的必达面。
   */
  readonly verificationLints: readonly ContractAcceptanceVerificationLint[];
}

/**
 * 仓视图（注入）：本模块**不自己碰磁盘**（保持纯判定、可单测）——
 *   文件清单、字面量检索、单文件读取由调用方（task.ts 的 git 视图）提供。
 */
export interface ContractAcceptanceRepoView {
  /** 仓内文件清单（repo-relative，posix）。 */
  readonly files: readonly string[];
  /** 含这些字面量的文件清单（任一命中即算）。 */
  grep(literals: readonly string[]): readonly string[];
  /** 读单个文件内容（取不到 ⇒ null）。 */
  read(path: string): string | null;
}

/** 一条「零残留」验收命令（`git grep` 的否定式断言）。 */
export interface GrepResidueCommand {
  /** 命令原文（证据）。 */
  readonly command: string;
  /** 拆出来的字面量（`-E` 的 `A|B|C` 拆成三条；`-F` 原样一条）。 */
  readonly literals: readonly string[];
  /** 命令里 `--` 之后的 pathspec（证据；判定面按全仓扫，见下）。 */
  readonly scope: readonly string[];
}

/** `git grep` 出现在命令里的位置。 */
const GIT_GREP_PATTERN = /git\s+grep\b/g;

/**
 * 「这条 git grep 是不是**零残留断言**」。
 *
 * why 只认否定式：`git grep` 在验收命令里既可能是「断言没有残留」（`! git grep …`），
 *   也可能只是「列一下命中」（`git grep -n TODO -- src`）—— 后者不是强制触点信号。
 *   认三种否定式写法：`! git grep`、`-z "$(git grep …"`、`git grep … && exit 1`。
 */
function isZeroResidueAssertion(command: string, matchIndex: number): boolean {
  const before = command.slice(Math.max(0, matchIndex - 16), matchIndex);
  if (/!\s*$/.test(before)) return true;
  if (/-z\s*"?\$\(\s*$/.test(before)) return true;
  const after = command.slice(matchIndex);
  if (/^git\s+grep\b[\s\S]*&&\s*exit\s+1\b/.test(after)) return true;
  return false;
}

/**
 * 把一条 `-E` 正则拆成字面量备选（按未转义的 `|` 切）。
 *
 * why 只认**字面量**备选：本预检要拿字面量去仓里做**逐字**检索（不跑正则引擎 ——
 *   验收命令里的正则是派单方随手写的，不保证可执行；跑不起来就判不了 ⇒ 不猜）。
 */
function splitExtendedPattern(pattern: string): string[] {
  const literals: string[] = [];
  let current = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '\\' && index + 1 < pattern.length) {
      current += pattern[index + 1];
      index += 1;
      continue;
    }
    if (char === '|') {
      literals.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  literals.push(current);
  return literals.map((literal) => literal.trim()).filter((literal) => literal.length > 0);
}

/**
 * 从验收命令里抽出「零残留断言」形态的 `git grep`（含字面量备选与 pathspec）。
 *
 * 判定面按**全仓**扫（不按命令里的 pathspec 收窄）：实证 mission_90
 * task_1797723473637_3 就是这样 —— 命令写的是 `-- src`，但真正逼 worker 改的还有
 * `scripts/dead-code-scan.ts`（台账 ratchet）与 `tests/**`（全量 jest 0 失败）。
 * 路径只在证据里如实带出，不当收窄条件。
 */
export function parseGrepResidueCommands(commands: readonly string[]): GrepResidueCommand[] {
  const parsed: GrepResidueCommand[] = [];
  for (const command of commands) {
    GIT_GREP_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = GIT_GREP_PATTERN.exec(command);
    while (match !== null) {
      const matchIndex = match.index;
      if (isZeroResidueAssertion(command, matchIndex)) {
        const tail = command.slice(matchIndex + match[0].length);
        const tokens = tokenize(tail);
        let fixedString = false;
        let extended = false;
        const patterns: string[] = [];
        const scope: string[] = [];
        let scopeStarted = false;
        for (let index = 0; index < tokens.length; index += 1) {
          const token = tokens[index];
          // 切段操作符（`&&` / `||` / `;`）之后是**另一条命令** ⇒ scope 到此为止
          //   （`git grep … -- src && exit 1` 的 scope 是 src，不是 src/exit/1）。
          if (token.kind === 'operator' && !isRedirectOperator(token.text)) {
            if (scopeStarted) break;
            continue;
          }
          if (token.kind !== 'word') continue;
          const word = token.text;
          if (word.length === 0) continue;
          if (scopeStarted) {
            scope.push(word);
            continue;
          }
          if (word === '--') {
            scopeStarted = true;
            continue;
          }
          if (word === '-F' || word === '--fixed-strings') {
            fixedString = true;
            continue;
          }
          if (word === '-E' || word === '--extended-regexp') {
            extended = true;
            continue;
          }
          if (word === '-e') {
            const value = tokens[index + 1];
            if (value !== undefined && value.kind === 'word') {
              patterns.push(value.text);
              index += 1;
            }
            continue;
          }
          if (word.startsWith('--')) continue;
          if (word.startsWith('-') && word.length > 1) {
            // 组合短旗标（`-nE` / `-lF` …）：逐字符认 E（扩展正则）/ F（定串）/ e（取值）。
            const cluster = word.slice(1);
            for (let offset = 0; offset < cluster.length; offset += 1) {
              const flag = cluster[offset];
              if (flag === 'F') {
                fixedString = true;
                continue;
              }
              if (flag === 'E') {
                extended = true;
                continue;
              }
              if (flag === 'e') {
                const value = tokens[index + 1];
                if (value !== undefined && value.kind === 'word') {
                  patterns.push(value.text);
                  index += 1;
                }
                break;
              }
            }
            continue;
          }
          patterns.push(word);
        }
        const literals: string[] = [];
        for (const pattern of patterns) {
          if (fixedString) literals.push(pattern);
          else if (extended) literals.push(...splitExtendedPattern(pattern));
          else literals.push(pattern);
        }
        if (literals.length > 0) {
          parsed.push({ command, literals: [...new Set(literals)], scope });
        }
      }
      match = GIT_GREP_PATTERN.exec(command);
    }
  }
  return parsed;
}

/** 「这不是源码/测试，是文档与产物」—— 零残留面不判散文目录（验收口径常写「除文档引用」）。 */
function isProsePath(path: string): boolean {
  if (path.endsWith('.md')) return true;
  return path.startsWith('docs/') || path.startsWith('reports/');
}

/** 这个仓内路径像不像测试文件（`.test.ts` / `.spec.ts` / `__tests__/` 下）。 */
export function looksLikeTestPath(path: string): boolean {
  if (/(^|\/)__tests__\//.test(path)) return true;
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

/** 路径词里带占位符（`<任务id>` / `{…}` / `*`）⇒ 判不了落点，不提取。 */
const PLACEHOLDER_CHARACTERS = new Set(['<', '>', '{', '}', '[', ']', '*']);

/** 这个路径词里有没有占位符字符。 */
function hasPlaceholderCharacter(value: string): boolean {
  for (const character of value) {
    if (PLACEHOLDER_CHARACTERS.has(character)) return true;
  }
  return false;
}

/**
 * 交付要求文本里点名的**落点路径词**（**写语义**）。
 *
 * 四条纪律：
 *   1. **只认仓内相对形态**（含 `/` 的多段路径，或带扩展名的单文件名）；
 *      绝对路径、含 `@`（`node@23.11.1`、`@deepseek-ai/dsh`）、占位符一律不提取
 *      （路径词**后面**紧跟占位符也不提取：`reports/weak-model/<任务id>.md` 判不了落点）；
 *   2. **禁改语境不算落点**：「禁改 / 不得改 / 零改动 / 不动 / 禁伪造」这类词 ⇒ 该 token
 *      是**红线**不是落点（实证 case 1 合同里「package.json、vendor、src/core 禁改」——
 *      那是禁止项，不是要动的地方）；红线标记管**整个列表**（「禁改：A、B、C」三样全中）。
 *   3. **读语义不算落点**（「先读 docs/X.md」是参考，不是写落点）；纯读引用降级成
 *      {@link DeclaredReadReference}，**不进**强制触点（降噪，见文件头）。
 *   4. **写域声明不算落点**（「只许动：X、Y」是许可范围，不是「必须动」的地方）。
 */
export interface DeclaredPathToken {
  /** 归一后的路径词（未解析成仓内绝对落点）。 */
  readonly token: string;
  /** 证据：所在子句（截断）。 */
  readonly evidence: string;
}

/**
 * 交付要求文本里的**纯读引用**（被降噪掉的路径词）。
 *
 * why 单列一摞：纯读引用（术语表 / 背景文档 / 验收命令参数）**不是**强制触点 ——
 *   它们连「差集」都不该进（进了就弹「补合同后重派」，派单方照做反而错误扩写域：
 *   2026-12-20 的 5 连误报就是这么来的）。留一摞是为了**可核对**：
 *   降噪降掉了哪些路径，派单方一眼看得见。
 */
export interface DeclaredReadReference {
  /** 归一后的路径词。 */
  readonly token: string;
  /** 证据：所在子句（截断）。 */
  readonly evidence: string;
  /**
   * 这一条是不是**引文**（历史证据引用）降下来的（@since task_1797893597171_1）。
   *
   * why 带这个标记：引文与纯读引用**都不进**强制触点，但引文多一条判据
   *   （历史工件形态 + 实证/背景语气）⇒ 降噪降了什么、为什么降，要能核对
   *   （纯读引用那一摞没有形态判据，标不出来）。
   */
  readonly citation?: boolean;
  /**
   * 这一条是不是**只读标注**（肯定句里的修饰性只读标注）降下来的
   *   （@since task_1798274844503_91 · mission_1798268895840_94）。
   *
   * why 带这个标记：只读标注是**一种独立的降噪理由**（与引文 / 红线 / 纯读引用
   *   分开）⇒ 降噪降了什么、为什么降，要能核对（「这条为什么没报」答得上来）。
   */
  readonly readonlyAnnotation?: boolean;
  /**
   * 这一条是不是**红线**（禁改声明里的路径）降下来的
   *   （@since task_1797926196239_11 · m17 SPEC）。
   *
   * why 带这个标记：禁改声明里的路径**绝不允许**被建议「补进 allowedPaths」
   *   （照做等于把禁改的东西授权出去）—— 它进引用档留痕，但要能核对出
   *   「这条是禁改的、不是普通参考」。
   */
  readonly redline?: boolean;
}

/** 路径词形态：带扩展名的（`a.ts` / `a/b.test.ts`）。 */
const FILE_TOKEN_PATTERN = /[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z][A-Za-z0-9]*/g;
/** 路径词形态：目录型（`a/b` / `a/b/`）。 */
const DIR_TOKEN_PATTERN = /[A-Za-z0-9_][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_.-]+)+\/?/g;

// ══════════════════════════════════════════════════════════════════════════
// 意图分档（红线 / 读 / 写）—— declared_path 降噪的判据
// ══════════════════════════════════════════════════════════════════════════

/**
 * 意图分档的结果。
 *
 * why 分三档而不是两档：红线（「不许动」）与只读（「只看不改」）都**排除落点**，
 *   但语义不同 —— 红线是派单方的禁区（还要报 forbiddenPaths 矛盾），
 *   只读是参考来源（什么都不该报）。
 *
 * why 再加一档「引文」（@since task_1797893597171_1）：引文也是**排除落点**的一档，
 *   但它与纯读引用不同 —— 纯读引用是「这句话在讲**这份文档**」，引文是
 *   「这句话在**引用一份历史证据**」（历史探针工件 / 历史轮次产物）。
 *   两者都不进强制触点；引文这一档额外带着「形态 + 语气」两条判据（可核对）。
 */
type DeclaredIntent = 'redline' | 'read' | 'scope' | 'citation' | 'write';

/**
 * 否定禁令词表的**词干**（stem）。
 *
 * why 程序化生成 stem × verb 组合（@since task_1798201245503_33 ·
 *   mission_1798178011642_17）：禁令句式在 SPEC 正文里形态极多
 *   （不要改 / 不许动 / 不得动 / 严禁改 / 不可碰 / 勿写 …）—— 逐条手写必然漏，
 *   漏一条就等于「禁令句被当成授权句」。词干 + 动词两维笛卡尔积 ⇒ 覆盖面
 *   由词表保证，不靠逐条枚举碰运气。
 *
 * why 词干里带「不」单字：'不改' / '不修改' / '不动' / '不碰' / '不删除' …
 *   都是禁令；单字「不」只与**动宾动词**组合才成词（动词表见下）⇒ 不会把
 *   「不依赖 / 不涉及 / 不连坐」这类普通否定误判成禁令（那些走读引用档）。
 *
 * why 再补六个词干（@since task_1798202406040_41 · mission_1798178011642_17）：
 *   R1 补齐的是「不要改 / 不许动 / 不要动 / 不得改 / 勿动」那一簇；实测仍有
 *   同类漏判：**「不准改 X」「不能改 X」** 在两侧仍被判成**授权句**（gateway 侧
 *   extractDeclaredPathTokens 判 write；脚本侧 split_deliverable_paths 落
 *   writePaths）⇒ 与本单要消灭的事故形态**完全同类**（禁令句被判必动触点 ⇒
 *   落点在 forbiddenPaths 内时反判「合同自相矛盾」⇒ 诱导扩 forbidden 红线）。
 *   补进来的六个词干分两类，语义都是「**不是授权**」：
 *   ① 硬禁令：'不准' / '不能'（「不准改 X」「不能动 X」）；
 *   ② 无需授权：'无需' / '不必' / '不用' / '不需要'（「无需改 X」——
 *      「不必动」不是落点，落进 declared_path 同样是「要求动却禁改」的镜像误报）。
 *   与脚本侧 PROHIBITION_RULES 的既有整词口径（不得? / 不许 / 不准 / 禁止 /
 *   严禁 / 切勿 / 勿 / 不要 / 不能）**同源** ⇒ 两侧不再有「一簇判禁令、另一簇
 *   判授权」的裂缝。
 */
const NEGATIVE_PROHIBITION_STEMS: readonly string[] = [
  '不要', '不许', '不得', '严禁', '不可', '勿', '别', '不',
  '不准', '不能', '无需', '不必', '不用', '不需要',
];

/**
 * 否定禁令词表的**动词**（verb）。
 *
 * why 只收「动宾型落点动词」：改 / 修改 / 改动 / 动 / 碰 / 写 / 写入 / 删除 /
 *   新增 / 创建 / 伪造 —— 这些动词后面的宾语才可能是「一个要动的落点」。
 *   不收 '遗漏' / '忘记' / '依赖' 之类（那不是对落点的禁令，见 stem 说明）。
 */
const NEGATIVE_PROHIBITION_VERBS: readonly string[] = [
  '改', '修改', '改动', '动', '碰', '写', '写入', '删除', '新增', '创建', '伪造',
];

/** 否定禁令标记（stem × verb 全组合，去重后按长度降序 —— 扫描器取同位置最长词）。 */
const NEGATIVE_PROHIBITION_MARKERS: readonly string[] = [
  ...new Set(
    NEGATIVE_PROHIBITION_STEMS.flatMap((stem) =>
      NEGATIVE_PROHIBITION_VERBS.map((verb) => `${stem}${verb}`),
    ),
  ),
].sort((left, right) => right.length - left.length);

/**
 * 红线标记（「这条不许动」）：命中即**不是落点**。
 *
 * why 单独成表：禁改语境在**列表**里要能管住整串（「禁改：package.json、vendor、
 *   src/core」）—— 旧口径只认 token 前后 24 字的短窗口，列表第 2、3 项就漏了
 *   （实测：`vendor` / `packages` 被误判成落点 ⇒ 预检弹「补合同后重派」）。
 *
 * why 补进否定禁令句式（@since task_1798201245503_33 · mission_1798178011642_17）：
 *   实证 task_1798177835749_12 派单时，SPEC 正文一句「**不要改
 *   `src/stratix-gateway/mcp/types.ts`**（并行在途单占用）」被 B 分型判成
 *   declared_path（必动触点）⇒ 反判「合同自相矛盾（要求动却禁改）」⇒ **危险方向**：
 *   诱导派单方错误扩大 forbidden 红线。
 *   根因：旧表只认「禁改 / 不得改 / 禁止 / 勿动」这一簇，「不要改 / 不许动 /
 *   不要动」没进表 ⇒ 扫描器只认到禁令**里面的**写动词「改 / 动」⇒ 禁令句被
 *   当成授权句。补齐后：禁令句里的路径落**红线档**（不进 declared_path、
 *   不产矛盾告警），真授权句（「动 X」「改 X 实现」）照旧进 declared_path。
 */
const REDLINE_INTENT_MARKERS: readonly string[] = [
  '禁改', '不得改', '禁止改', '不可改', '勿改', '不改', '别改',
  '禁动', '勿动', '不动', '零改动', '禁伪造',
  '禁止', '禁', '不连坐', '不引', '禁写', '不写',
  ...NEGATIVE_PROHIBITION_MARKERS,
];

/**
 * 写域声明标记（「只许动 / 只改 / 允许改 …」）。
 *
 * why 单列一档：写域声明列的是**许可范围**，不是**必须动的地方** ——
 *   「只许动：src/app/services/x.ts」说的是「你只能改它」，不是「你要改它」。
 *   把它当落点 ⇒ 预检会拿合同自己的写范围去反推「合同漏列」⇒ 自我误报
 *   （2026-12-20 两单 SPEC 的 §4「边界」段全是这一形态）。
 * why 只认**许可**措辞（「只许动 / 允许改 / 写范围」）：裸「只改 / 只动 / 只写」
 *   多半是「唯一要动的是它」⇒ **是**落点（「实际只写 packages/task-engine/package.json」）。
 */
const SCOPE_INTENT_MARKERS: readonly string[] = [
  '只许动', '只允许动', '只允许改', '只许改', '只许写', '只允许写',
  '允许改', '允许动', '允许写', '可改', '可动', '可写',
  '写范围', '改范围', '写域',
];

/**
 * 只读语义标记（**双向**作用：出现在路径前 ⇒ 该路径是读来源；出现在路径后 ⇒ 同）。
 *
 * why 双向：「先读 docs/X.md」与「docs/X.md —— 只读」是同一件事（都只读不改）。
 *   2026-12-20 双实证的 5 连误报里有三条落在这里：`docs/UBIQUITOUS-LANGUAGE.md`
 *   （「术语按 XX」纯引用）、`reports/design/whitebox-readiness-20261220.md`
 *   （背景引用）、`tsconfig.build-backend.json`（tsc --noEmit 只读）。
 *
 * why 加「必读」（@since task_1797859800715_34）：实证 task_1797854243999_10
 *   （mission_1797836469395_41，纯调研单）的 SPEC 正文是「必读清单：A、B、C」——
 *   「必读」不在本表 ⇒ 整串清单被判「必须写」⇒ 连带 27 条 import_closure /
 *   test_impact 影响面全被报成「验收蕴含必须动但合同没覆盖 / 合同自相矛盾」，
 *   噪音盖住真缺陷。「必读」与「先读 / 只读 / 阅读」同类（双向）。
 *
 * why 再加否定语义与案例引用四类
 *   （@since task_1797926196239_11 · m17 SPEC；实证 m18 r4 · task_1797895777786_15）：
 *   ① **否定语义**（「验收不依赖 X」「不依赖 X」「不涉及 X」「无需改动 X」）——
 *      这些路径是「**不必动**」的 ⇒ 判成读引用（进 readReferences，不进差集、
 *      不进补合同建议）。不认 ⇒ 「验收不依赖 `src/x.ts`」里的 x.ts 被判成
 *      「必须动」⇒ 预检建议把它补进写域（建议失真 ⇒ 诱导扩权）。
 *   ② **案例引用**（「案例文件 X」「案例引用 X」「证据引用 X」）—— SPEC 背景段
 *      拿某个源文件当**实证案例**引用时，那个文件是**来源**不是落点。
 */
const READ_INTENT_MARKERS: readonly string[] = [
  '先读', '只读', '仅读', '通读', '阅读', '查阅', '参考', '参照', '遵循', '依照', '比照',
  '依据', '参见', '详见', '另见', '术语按', '术语以', '对照', '引用', '必读',
  // 否定语义（m17 SPEC）：路径是「不必动 / 不依赖」的 ⇒ 读引用。
  '验收不依赖', '不依赖', '不涉及', '无需改动',
  // 案例引用（m17 SPEC）：SPEC 背景段拿源文件当实证案例引用 ⇒ 来源，不是落点。
  '案例文件', '案例引用', '证据引用',
];

/**
 * 动词类只读标记（**只向前**作用）。
 *
 * why 不双向：「跑 npx jest src/a.test.ts」里的「跑」说的是**命令**，不是路径 ——
 *   实证 mission_1797713884137_13 的正文里「agent-detector.ts:98 … 只跑 npx …」
 *   那个 agent-detector.ts 恰恰是**要改的落点**；双向作用会把它误吞（真漏列）。
 *
 * why 加裸「读」（@since task_1797859800715_34）：纯调研单/对照单的正文常用
 *   「读 A、B、C」这种不带前缀的形态（「先读」是带前缀的）—— 不认裸「读」⇒
 *   整串清单被判「必须写」。裸「读」与「跑 / 执行 / 运行」同类：**只向前**作用
 *   （路径**之后**的裸「读」不回头判读，避免「A 改完读 B 确认」这类正文里
 *   B 被误吞）。
 *
 * why 不入「调研 / 研究」（同单裁决）：调研单里这两个词后面跟的路径**常常**就是
 *   要落笔的产物（结论报告落点），入表会吞真落点；「必读 + 裸读」两条已覆盖
 *   实证的清单形态 ⇒ 不加词、少误吞。
 */
const FORWARD_ONLY_READ_MARKERS: readonly string[] = ['跑', '执行', '运行', '读'];

/**
 * 写语义标记（出现在路径之前 ⇒ 该路径是写语义落点）。
 *
 * why 比 deliverable-intent 的清单多「改 / 修 / 动」：读语义标记一旦先出现，
 *   后面的路径会被误判成读来源 ——「先读 docs/A.md，改 src/B.ts」里的 src/B.ts
 *   恰恰是写落点（定档靠**最近的前驱标记**，写标记必须能被认出来）。
 */
const WRITE_INTENT_MARKERS: readonly string[] = [
  '交付', '产出', '输出', '生成', '新建', '创建', '修改', '改动', '改写', '删除', '追加',
  '提交', '发布', '合入', '落地', '写入', '写', '改', '修', '动',
];

/** 标记词表（分类 + 能否向后作用）。 */
const INTENT_MARKER_TABLES: readonly {
  readonly intent: DeclaredIntent;
  readonly backwardApplies: boolean;
  readonly words: readonly string[];
}[] = [
  { intent: 'redline', backwardApplies: true, words: REDLINE_INTENT_MARKERS },
  { intent: 'scope', backwardApplies: true, words: SCOPE_INTENT_MARKERS },
  { intent: 'read', backwardApplies: true, words: READ_INTENT_MARKERS },
  { intent: 'read', backwardApplies: false, words: FORWARD_ONLY_READ_MARKERS },
  { intent: 'write', backwardApplies: false, words: WRITE_INTENT_MARKERS },
];

/**
 * 中性复合词（既不是读也不是写，**且不切断**前一个标记的作用域）。
 *
 * why 需要：「读/写意图分档」这种术语里的「写」是**复合词的一部分**，不是写意图 ——
 *   认成写标记会把整串「先读：A（读/写意图分档）、B」里的 B 判成写落点
 *   （B 恰恰是只读来源）。当中性词处理 ⇒ 前面的「先读」作用域照旧。
 */
const NEUTRAL_COMPOUND_PATTERN = /^读\s*\/\s*写/;

/** 标记词首字集合（扫描加速：首字不命中就跳过整表）。 */
const INTENT_MARKER_FIRST_CHARS: ReadonlySet<string> = (() => {
  const chars = new Set<string>();
  for (const table of INTENT_MARKER_TABLES) {
    for (const word of table.words) chars.add(word[0]);
  }
  return chars;
})();

/** 一处意图标记（词 + 位置 + 分类 + 能否向后作用）。 */
interface DeclaredIntentMarker {
  /** 标记词起点（相对子句文本）。 */
  readonly index: number;
  /** 标记词终点（相对子句文本）。 */
  readonly end: number;
  readonly intent: DeclaredIntent;
  /** 能否**向后**作用（出现在路径之后也算数）。 */
  readonly backwardApplies: boolean;
}

/**
 * 红线标记**吸收**紧随其后的写动词（'禁止' + '修改' ⇒ **一条**红线标记）。
 *
 * why 需要（@since task_1798201245503_33 · mission_1798178011642_17）：
 *   禁令句式常写成「禁止**修改** X」「不要**改动** X」「不**写入** X」—— 若红线
 *   标记只覆盖到「禁止 / 不要 / 不」，紧随其后的写动词会被扫描成**独立的写标记**
 *   ⇒ 路径的最近前驱标记变成写标记 ⇒ 禁令句又被当成授权句（实测 '禁止修改 X' /
 *   '不要改动 X' 在补齐词表前仍被判成 declared_path）。
 *   吸收后整条禁令只发一个红线标记 ⇒ 路径落红线档。
 *
 * why 只吸收**紧邻**的动词（中间隔一个字都不算）：「禁止（所有）改动 X」这类
 *   隔字写法判不准 ⇒ 保守按原口径走（宁多报一次，也不吞真落点）。
 */
const PROHIBITION_ABSORB_VERBS: readonly string[] = [
  '修改', '改动', '触碰', '重写', '更改', '新增', '创建', '新建', '删除', '写入',
  '动', '碰', '写', '删',
];

/**
 * 扫出一个子句里的全部意图标记。
 *
 * why 同位置取**最长**词：`不改`（红线）必须压过 `改`（写）、`不动`（红线）必须
 *   压过 `动`（写）—— 否则「不改 src/a.ts」会被当成「改 src/a.ts」（写落点）。
 *
 * why 这条纪律同时兜住「必读」与裸「读」（@since task_1797859800715_34）：
 *   「必读」两字里第二个字就是「读」—— 若两条都被认成标记，「必读清单：X、Y」
 *   会先吃到「必读」（双向）再吃到「读」（只向前），**双算**两个标记。
 *   但「必读」的**首字在前** ⇒ 扫描到「必」时同位置最长词就是「必读」（len 2），
 *   命中后 `index += bestWord.length` **跳过内嵌的「读」** ⇒ 只发一个标记、
 *   且是「必读」整词（双向）—— 不双算、不降级。
 */
function scanDeclaredIntentMarkers(text: string): DeclaredIntentMarker[] {
  const markers: DeclaredIntentMarker[] = [];
  let index = 0;
  while (index < text.length) {
    // 中性复合词（「读/写」）：整段吃掉，**不发标记**（前一个标记的作用域照旧）。
    const neutral = NEUTRAL_COMPOUND_PATTERN.exec(text.slice(index));
    if (neutral !== null) {
      index += neutral[0].length;
      continue;
    }
    if (!INTENT_MARKER_FIRST_CHARS.has(text[index])) {
      index += 1;
      continue;
    }
    let bestWord = '';
    let bestIntent: DeclaredIntent = 'write';
    let bestBackward = false;
    for (const table of INTENT_MARKER_TABLES) {
      for (const word of table.words) {
        if (word.length <= bestWord.length) continue;
        if (!text.startsWith(word, index)) continue;
        bestWord = word;
        bestIntent = table.intent;
        bestBackward = table.backwardApplies;
      }
    }
    if (bestWord.length === 0) {
      index += 1;
      continue;
    }
    let end = index + bestWord.length;
    // 红线标记吸收紧邻的写动词（'禁止' + '修改' ⇒ 一条红线标记）——
    //   否则禁令里的动词会被当成独立的**写标记** ⇒ 禁令句又被当成授权句。
    if (bestIntent === 'redline') {
      for (const verb of PROHIBITION_ABSORB_VERBS) {
        if (!text.startsWith(verb, end)) continue;
        end += verb.length;
        break;
      }
    }
    markers.push({
      index,
      end,
      intent: bestIntent,
      backwardApplies: bestBackward,
    });
    index = end;
  }
  return markers;
}

/** 子句分隔符（句级）。 */
const CLAUSE_DELIMITER_CHARS: ReadonlySet<string> = new Set(['。', '；', '！', '？', '!', '?', '\n']);

/**
 * 把交付要求文本切成子句。
 *
 * why **不**按逗号切：逗号只是句内停顿，标记作用域要跨逗号（「禁改：A、B、C」
 *   是一个子句；「先读 docs/A.md，改 src/B.ts」里 src/B.ts 要靠**最近的前驱标记**
 *   才能定成写）。句号/分号/换行才是作用域边界。
 */
function splitDeclaredClauses(text: string): { start: number; end: number }[] {
  const clauses: { start: number; end: number }[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (!CLAUSE_DELIMITER_CHARS.has(text[index])) continue;
    clauses.push({ start, end: index });
    start = index + 1;
  }
  clauses.push({ start, end: text.length });
  return clauses;
}

/** 后向窗口长度（路径**之后**多远内的标记还算数）。 */
const BACKWARD_INTENT_WINDOW = 24;

/** 命令形态回看长度（路径之前多远内的命令词还算数）。 */
const COMMAND_LOOKBACK_WINDOW = 48;

/**
 * 命令词（验收/构建命令的可执行名）。
 *
 * why 认它：`npx tsc -p tsconfig.build-backend.json --noEmit` 里那个
 *   tsconfig 是**命令参数**（tsc 只读它），不是「要改的落点」—— 2026-12-20 双实证
 *   的 5 连误报第一条就栽在这儿（tsc --noEmit 只读，永不该进写域）。
 */
const COMMAND_WORD_PATTERN =
  /(?:^|[\s`"'([])(?:npx|npm|pnpm|yarn|node|jest|vitest|tsc|eslint|prettier|git|bash|sh|zsh|python3?|make|deno|bun|rg|grep|cd|ls|cat|find|pytest)(?=$|[\s`"'()\];&|])/;

/** 文档型扩展名（「按 XX 文档」⇒ 文档是**来源**不是落点）。 */
const DOC_LIKE_EXTENSIONS: readonly string[] = [
  '.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc', '.pdf',
];

/** 这个路径词像不像一份文档。 */
function isDocLikeToken(token: string): boolean {
  const last = token.split('/').pop() ?? '';
  const lower = last.toLowerCase();
  return DOC_LIKE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** 路径前紧邻的这些词（隔空格也算）⇒ 路径是「按 XX」的来源。 */
function isPrecededByAny(text: string, tokenStart: number, words: readonly string[]): boolean {
  const before = text.slice(Math.max(0, tokenStart - 8), tokenStart).replace(/\s+$/, '');
  return words.some((word) => before.endsWith(word));
}

/**
 * 这个路径是不是**命令参数**（长在命令形态里 ⇒ 被验证对象，不是落点）。
 *
 * why 写标记优先：显式说「改 X」时即便 X 长在命令形态里也按写落点算。
 */
function isCommandArgument(
  clauseText: string,
  tokenStart: number,
  markers: readonly DeclaredIntentMarker[],
): boolean {
  const lookbackStart = Math.max(0, tokenStart - COMMAND_LOOKBACK_WINDOW);
  const window = clauseText.slice(lookbackStart, tokenStart);
  if (window.length === 0) return false;
  const match = COMMAND_WORD_PATTERN.exec(window);
  if (match === null) return false;
  const commandEnd = lookbackStart + match.index + match[0].length;
  // 命令词与路径之间还有写标记 ⇒ 那是显式写落点，不按命令参数算。
  for (const marker of markers) {
    if (marker.intent !== 'write') continue;
    if (marker.index >= commandEnd && marker.end <= tokenStart) return false;
  }
  return true;
}

// ══════════════════════════════════════════════════════════════════════════
// 引文档（历史证据引用）—— declared_path 降噪 R2 的判据
// ══════════════════════════════════════════════════════════════════════════

/**
 * **历史任务号段**形态（task_1797793062273_1 / mission_1797884550449_4）。
 *
 * why 认**段形态**而不认具体 id：换一轮任务 id 不改判据（判据要跨轮次稳）。
 */
const HISTORICAL_TASK_ID_SEGMENT = /^(?:task|mission)_[0-9]+_[0-9]+$/;

/**
 * 这个仓内路径是不是**历史证据工件**形态（过去某轮任务产出的工件，不是本轮写落点）。
 *
 * 两条窄规则（实证 m4 · mission_1797884550449_4）：
 *   ① reports 之下、artifacts 目录里以历史任务号命名的工件目录 ——
 *      reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff；
 *   ② reports 之下、文件名就是历史任务号的产物文件 ——
 *      reports/weak-model/task_1797793062273_1.md。
 *
 * why **不**把 reports/live 下的「日期-…」目录（真机证据目录）算进来：那是
 *   **本轮要写**的落点形态 —— task_1797684978433_28 的真机证据目录漏列是
 *   **历史真实漏列**之一，降噪不许把它一起吞掉（判据只认上面那两条窄规则）。
 */
export function isHistoricalArtifactPath(path: string): boolean {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2 || segments[0] !== 'reports') return false;
  for (let index = 0; index + 1 < segments.length; index += 1) {
    if (segments[index] === 'artifacts' && HISTORICAL_TASK_ID_SEGMENT.test(segments[index + 1])) {
      return true;
    }
  }
  const base = (segments[segments.length - 1] ?? '').replace(/\.[A-Za-z0-9]+$/, '');
  return HISTORICAL_TASK_ID_SEGMENT.test(base);
}

/**
 * **实证 / 背景引用**语气标记（引文语境）。
 *
 * why 是「语气」而不是路径形态单独定案：历史工件形态的路径**也可能是本轮的写落点**
 *   （「产出 reports/weak-model/task_<本任务id>.md」）—— 只看形态会把真落点一起吞掉。
 */
const CITATION_TONE_MARKERS: readonly string[] = [
  '实证', '背景', '历史', '既往', '早前', '上一轮', '上轮', '前轮',
  '引文', '复现', '重放', '溯源', '佐证', '记载', '据实',
];

/** 这个子句是不是「实证 / 背景引用」语气。 */
function hasCitationTone(clauseText: string): boolean {
  return CITATION_TONE_MARKERS.some((word) => clauseText.includes(word));
}

/**
 * 这个路径所在的位置是不是「引文 / 引用语境」。
 *
 * 两条出处（任一成立即可）：
 *   ① **实证 / 背景语气**（实证 / 背景 / 历史 / 上一轮 / 引文 …）—— 整句在讲**往事**；
 *   ② **只读作用域**里 —— 「动手前必读：A、交付信封组装面（B）」里的 B 仍属那份
 *      必读清单（m4 实证：workspace.diff 的**第二处**就在这种必读清单里）。
 *      ②要求**没有写标记直接支配**这个路径 —— 那样的是真写落点（判据见
 *      classifyDeclaredIntent 的写标记分支：直接支配 ⇒ 写落点，优先于本判据）。
 *
 * why 要②：写标记也会出现在**非支配**位置（「交付」支配的是「信封」不是
 *   「task-delivery-node / workspace.diff」）—— 只看语气会漏掉必读清单里的那一处。
 */
function hasCitationContext(
  clauseText: string,
  markers: readonly DeclaredIntentMarker[],
  tokenStart: number,
): boolean {
  if (hasCitationTone(clauseText)) return true;
  return markers.some(
    (marker) =>
      marker.intent === 'read' && marker.backwardApplies && marker.end <= tokenStart,
  );
}

/**
 * 「标记 → 路径」之间**只隔着分隔符** ⇒ 该标记**直接支配**这个路径。
 *
 * why 需要这道闸：写标记也会出现在**非支配**位置 —— m4 实证的
 *   「交付信封 changes=[]、workspace.diff 空」里，「交付」支配的是「信封」
 *   （交付信封这个**名词短语**），不是那个 workspace.diff（交付信封的**字段名**）。
 *   不分「支配 / 非支配」就分不出「真写落点」与「实证句里的字段名提及」。
 */
const SEPARATOR_GAP_PATTERN = /^[\s:：,，、。;；!！?？「」『』（）()\[\]【】"'~～—\-\/]*$/;

function isDirectlyGoverned(clauseText: string, markerEnd: number, tokenStart: number): boolean {
  return SEPARATOR_GAP_PATTERN.test(clauseText.slice(markerEnd, tokenStart));
}

/**
 * **裸路径词**的仓内解析器：把不带斜杠的路径词解析成仓内**唯一同名**的文件
 * （解析不了 ⇒ null）。
 *
 * why 需要它：裸词（如 workspace.diff）本身看不出是不是历史工件，但它在仓里
 *   **唯一同名**的那个文件能看出来（m4 实证：仓里唯一叫 workspace.diff 的文件
 *   恰是历史探针工件 ⇒ 那个裸词是「交付信封的字段名」，不是路径）。
 */
export type DeclaredPathResolver = (token: string) => string | null;

/**
 * 这个路径是不是「引文语境的历史证据引用」（⇒ 降为只读引用，不进补合同建议）。
 *
 * 两条**同时**成立才算（少一条都判不成立 ⇒ 宁多报一次，也不吞真落点）：
 *   ① **形态**：候选路径是历史证据工件形态（isHistoricalArtifactPath）；
 *      候选路径 = 路径词本身（带斜杠的）或它**唯一同名**解析出来的仓内文件（裸词）；
 *   ② **语境**：所在句是引用语境（hasCitationContext：实证 / 背景语气，或只读作用域）。
 */
function isHistoricalCitation(
  clauseText: string,
  markers: readonly DeclaredIntentMarker[],
  tokenStart: number,
  token: string,
  resolvedPath: string | null,
): boolean {
  const candidate = token.includes('/') ? token : resolvedPath;
  if (candidate === null) return false;
  if (!isHistoricalArtifactPath(candidate)) return false;
  return hasCitationContext(clauseText, markers, tokenStart);
}

// ══════════════════════════════════════════════════════════════════════════
// 只读标注（肯定句里的**修饰性**只读标注）—— declared_path 降噪 R3 的判据
// ══════════════════════════════════════════════════════════════════════════

/**
 * **只读标注**词表（肯定句里的修饰性标注 —— 与红线档**不同源**）。
 *
 * why 单列一表（不塞进 REDLINE / READ 标记表）：红线（「不许动」）是**禁区**，
 *   只读标注（「只看不改」）是**修饰语** —— 它出现在**肯定句**里
 *   （「干活位置：X 仓 docs/DEMO-MODE.md（只读引用）」），语义是「这不是落点」。
 *   两者的**作用域**也不同：红线靠「禁改：A、B、C」清单链回溯，只读标注还要能
 *   **跨行**管辖清单头引入的那串清单项（见 collectReadonlyAnnotatedClauses）。
 *
 * why 带英文形态：实证 SPEC 里 `read-only reference` 这类写法不认 ⇒ 整句回落成
 *   默认写落点（实测 src/world/objects 被判必动触点 ⇒ 反判合同自相矛盾）。
 */
const READONLY_ANNOTATION_MARKERS: readonly string[] = [
  // 中文：只读 / 只引用 / 禁碰 / 禁改 一簇。
  '只读', '只引用', '仅引用', '只查看', '只参照', '禁碰', '禁改',
  // 英文：read-only 一簇（大小写不敏感匹配）。
  'read-only', 'readonly', 'read only', 'reference only', 'no-write',
  'do not modify', "don't modify",
];

/** 这个片段（子句）里有没有**只读标注**。 */
function hasReadonlyAnnotation(clauseText: string): boolean {
  const lower = clauseText.toLowerCase();
  return READONLY_ANNOTATION_MARKERS.some((word) => lower.includes(word.toLowerCase()));
}

/** 列表项形态（`- ` / `* ` / `+ ` / `1. ` 开头）。 */
const LIST_ITEM_PATTERN = /^\s*(?:[-*+•]|\d+[.)])\s+/;

/** 这个片段是不是**列表项**。 */
function isListItemClause(clauseText: string): boolean {
  return LIST_ITEM_PATTERN.test(clauseText);
}

/** 片段的**缩进宽度**（前导空白长度）。 */
function measureClauseIndent(clauseText: string): number {
  const match = /^\s*/.exec(clauseText);
  return match === null ? 0 : match[0].length;
}

/**
 * 这个片段是不是以**清单引导符**收尾（`：` / `:`）⇒ 它引入一串清单。
 *
 * why 只认**行尾**：正文里的冒号（「主仓 /path：docs/A.md、docs/B.md」）不引入
 *   清单，只有点头（`…（全部只读）**：`）才是。
 */
function endsWithListIntroducer(clauseText: string): boolean {
  const trimmed = clauseText.trimEnd();
  return trimmed.endsWith('：') || trimmed.endsWith(':');
}

/**
 * 算出**被只读标注管辖**的子句下标集合。
 *
 * 两条作用域规则（缺一不可）：
 *   ① **同片段**：带只读标注的那一句本身（肯定句里的修饰性标注）；
 *   ② **清单延伸**：标注所在片段以**清单引导符**收尾（清单头）⇒ 它引入的那串
 *      清单项也在作用域内 —— 直到出现**非列表项**片段为止；标注片段本身是
 *      列表项时，遇到**缩进不深于**它的列表项就停（同级的下一条是兄弟条目，
 *      不归它管）。
 *
 * why 要规则②（实证 task_1798268852485_80）：SPEC 的只读标注写在清单头
 *   （`- **读源码（全部只读）**：`），路径在下一行的清单项里 —— 子句按 \n 切分后
 *   标记作用域断了 ⇒ 整串清单回落成「默认写落点」⇒ 7 条误报告警。
 *
 * why 停得这么窄（只停同级 / 非列表项）：作用域一旦放宽，就会把**真落点**一起
 *   吞掉（降噪不许降过头）—— 清单头之后的兄弟条目（「- **改**：src/x.ts」）必须
 *   留在作用域外。
 */
function collectReadonlyAnnotatedClauses(
  clauses: readonly { readonly start: number; readonly end: number }[],
  text: string,
): Set<number> {
  const annotated = new Set<number>();
  for (let index = 0; index < clauses.length; index += 1) {
    const clauseText = text.slice(clauses[index].start, clauses[index].end);
    if (!hasReadonlyAnnotation(clauseText)) continue;
    annotated.add(index);
    if (!endsWithListIntroducer(clauseText)) continue;
    const headerIndent = measureClauseIndent(clauseText);
    const headerIsListItem = isListItemClause(clauseText);
    for (let next = index + 1; next < clauses.length; next += 1) {
      const nextText = text.slice(clauses[next].start, clauses[next].end);
      if (nextText.trim().length === 0) {
        // 空行：清单项**之间**的空行不终止作用域（清单头与清单项常隔一个空行）；
        //   标注片段**不是**列表项时，空行即终止（那不是清单，是段落）。
        if (!headerIsListItem) break;
        continue;
      }
      if (!isListItemClause(nextText)) break;
      if (headerIsListItem && measureClauseIndent(nextText) <= headerIndent) break;
      annotated.add(next);
    }
  }
  return annotated;
}

/**
 * **落点声明词**（「落点：X」= 被点名要动的落点）。
 *
 * why 单列、不进写标记表：写标记表是**全局**词表（进了就把所有提到「落点」的
 *   句子都判成写意图 —— 「每条带范围 / 落点 / 数据源」这类正文会误伤）；
 *   而「落点：X」这种形态**只**在「只读标注 vs 写意图」这条赛道上需要分辨 ⇒
 *   收窄成**显式写证据**的一种形态（降噪不许降过头）。
 */
const WRITE_TARGET_DECLARATION_MARKERS: readonly string[] = ['落点'];

/** 后置写动词与路径之间的**填充词**（「要改 / 需要修改」里的连接语气）。 */
const POSTPOSED_WRITE_GAP_PATTERN = /^[\s要需须得会将要应给我去再是则]{0,4}$/;

/** 后置写动词与路径之间的**最大间隔**（字符数）。 */
const POSTPOSED_WRITE_WINDOW = 6;

/**
 * 这个路径有没有**显式写证据**（⇒ 真写落点，降噪不许吞）。
 *
 * 三条形态：
 *   ① **前置**：写标记在路径**之前**（同一子句）——「改 src/x.ts」「产出
 *      reports/x.md」「只写：reports/x.md」；
 *   ② **落点声明**：「落点：src/x.ts」—— 直接支配该路径；
 *   ③ **后置**：写标记**紧跟**在路径之后（「src/x.ts 要改」）—— 间隔只隔着
 *      填充词。
 *
 * why 要有显式写证据这一档：只读标注与「默认写落点」相遇时，前者该赢（显式
 *   证据压过「没提」的兜底），但**显式写**必须赢过只读标注（否则真落点被吞
 *   ⇒ 真漏列不再被抓到 ⇒ 降噪降过头）。
 */
function hasExplicitWriteEvidence(
  clauseText: string,
  tokenStart: number,
  tokenEnd: number,
  markers: readonly DeclaredIntentMarker[],
): boolean {
  for (const marker of markers) {
    if (marker.intent !== 'write') continue;
    if (marker.end > tokenStart) continue;
    return true;
  }
  // **落点声明词**（「落点：X」= 被点名要动的落点）—— 只在这条赛道上起作用：
  //   它不进写标记表（那会把所有提到「落点」的句子都判成写），但「落点：X」这种
  //   形态**就是**写意图的明证 ⇒ 只读标注不许把它降成只读引用。
  for (const word of WRITE_TARGET_DECLARATION_MARKERS) {
    let index = clauseText.indexOf(word);
    while (index >= 0) {
      if (index + word.length <= tokenStart
        && isDirectlyGoverned(clauseText, index + word.length, tokenStart)) {
        return true;
      }
      index = clauseText.indexOf(word, index + word.length);
    }
  }
  for (const marker of markers) {
    if (marker.intent !== 'write') continue;
    if (marker.index < tokenEnd) continue;
    if (marker.index > tokenEnd + POSTPOSED_WRITE_WINDOW) break;
    if (!POSTPOSED_WRITE_GAP_PATTERN.test(clauseText.slice(tokenEnd, marker.index))) continue;
    return true;
  }
  return false;
}

/**
 * 一个路径词的**定档裁决**（意图档 + 写语义强度）。
 *
 * why 不只回一个意图档（@since task_1798274844503_91）：合并同一路径词在全文
 *   里的多次出现时，需要知道「这一次的写是**显式写**还是**默认落点**」——
 *   没有这一条就分不出「显式证据压过兜底」与「降噪不许降过头」。
 */
interface DeclaredIntentVerdict {
  /** 意图档（红线 / 读 / 写域声明 / 引文 / 写）。 */
  readonly intent: DeclaredIntent;
  /** 写语义是**显式写**（写标记授权）还是**默认落点**（无标记的兜底）。 */
  readonly explicitWrite: boolean;
}

/** 红线档裁决。 */
const REDLINE_VERDICT: DeclaredIntentVerdict = {
  intent: 'redline',
  explicitWrite: false,
};

/** 普通读引用裁决（非引文）。 */
const READ_VERDICT: DeclaredIntentVerdict = {
  intent: 'read',
  explicitWrite: false,
};

/** 引文（历史证据引用）裁决。 */
const CITATION_VERDICT: DeclaredIntentVerdict = {
  intent: 'citation',
  explicitWrite: false,
};

/** 只读标注（肯定句里的修饰性只读标注）裁决。 */
const READONLY_ANNOTATION_VERDICT: DeclaredIntentVerdict = {
  intent: 'read',
  explicitWrite: false,
};

/** 显式写落点裁决（写标记授权 ⇒ 真落点，降噪不许吞）。 */
const WRITE_VERDICT: DeclaredIntentVerdict = {
  intent: 'write',
  explicitWrite: true,
};

/** 默认写落点裁决（无任何标记的兜底 ⇒ 证据最弱）。 */
const DEFAULT_WRITE_VERDICT: DeclaredIntentVerdict = {
  intent: 'write',
  explicitWrite: false,
};

/**
 * 给一个路径词定意图档（红线 / 读 / 引文 / 写）。
 *
 * 定档顺序（谁压谁）：
 *   1. **最近的前驱标记**定档（标记管到下一个标记为止）——
 *      「先读 A、改 B」⇒ A 读、B 写；「禁改：A、B、C」⇒ 三个全是红线；
 *   2. 「按 XX 文档」压过写标记（「界面改动按 docs/X.md」⇒ 文档是来源）；
 *   3. **后向窗口**（路径后 24 字内）里的红线/只读标记补刀
 *      （「A、B 禁改」这种红线在列表尾巴的写法）；
 *   4. 都没有 ⇒ 看是不是**命令参数**（被验证对象）⇒ 读；再没有 ⇒ 写（默认落点）。
 *
 * why 写标记这一档要**再分「支配 / 非支配」（@since task_1797893597171_1）：
 *   写标记**直接支配**该路径（标记与路径之间只隔着分隔符，如「产出 reports/x.md」）
 *   ⇒ 那是真写落点，**引文降噪不许吞**；写标记**非支配**（中间隔着别的词，如
 *   「交付信封 changes=[]、workspace.diff 空」——「交付」支配的是「信封」）
 *   ⇒ 这条路径可能是实证句里的**字段名提及** ⇒ 交给引文档判。
 *   口径**只在写标记这一档**分叉，其余各档与 v1.86 逐字一致（零回归）。
 *
 * @since task_1798274844503_91（只读标注降噪 R3）多一参 `readonlyAnnotated`：
 *   所在**片段**带只读标注时，该路径判**只读引用**（除非有**显式写证据** ——
 *   写标记在它之前、或紧跟在它之后 ⇒ 真写落点，降噪不许吞）。
 */
function classifyDeclaredIntent(
  clauseText: string,
  tokenStart: number,
  tokenEnd: number,
  markers: readonly DeclaredIntentMarker[],
  token: string,
  resolvedPath: string | null,
  trailingRedline: boolean,
  readonlyAnnotated: boolean,
): DeclaredIntentVerdict {
  let before: DeclaredIntentMarker | undefined;
  for (const marker of markers) {
    if (marker.end <= tokenStart) before = marker;
    else break;
  }
  let nearestAfter: DeclaredIntentMarker | undefined;
  for (const marker of markers) {
    if (marker.index < tokenEnd) continue;
    if (marker.index > tokenEnd + BACKWARD_INTENT_WINDOW) break;
    nearestAfter = marker;
    break;
  }
  const after = nearestAfter?.backwardApplies === true ? nearestAfter : undefined;
  /** 显式写证据（写标记在路径之前，或紧跟在它之后）。 */
  const explicitWrite = hasExplicitWriteEvidence(clauseText, tokenStart, tokenEnd, markers);

  if (before?.intent === 'redline') return REDLINE_VERDICT;
  if (before === undefined && after?.intent === 'redline') return REDLINE_VERDICT;
  // 「X 禁改」清单作用域（@since task_1797926196239_11 · m17 SPEC）：红线标记管住
  //   它前面的**整串清单** —— 后向 24 字窗口只够管住短清单（实测「禁改：package.json、
  //   vendor、src/core 禁改」刚好够），长清单（m18 r4 实证：五六个文件一串）里
  //   排头的几个离标记太远 ⇒ 落回「必须写」⇒ 报差集 + 建议把它们补进写域
  //   （建议失真 ⇒ 诱导跨车道扩权）。
  //   但**写标记直接支配**的路径不算红线（那是被点名要改的落点，禁改与它矛盾时
  //   保守按写处理 ⇒ 不吞真落点）。
  if (trailingRedline && !isDirectlyGovernedByWrite(clauseText, markers, tokenStart)) {
    return REDLINE_VERDICT;
  }
  if (isDocLikeToken(token) && isPrecededByAny(clauseText, tokenStart, ['按'])) return READ_VERDICT;
  if (before?.intent === 'read' || before?.intent === 'scope') return READ_VERDICT;
  if (before?.intent === 'write') {
    // 写标记**直接支配**这个路径 ⇒ 真写落点（引文降噪不许吞）。
    if (isDirectlyGoverned(clauseText, before.end, tokenStart)) return WRITE_VERDICT;
    // 写标记**非支配**（中间隔着别的词）⇒ 这条路径可能是实证句里的**字段名提及**
    //   （m4 实证：「交付信封 changes=[]、workspace.diff 空」）⇒ 交给引文档判；
    //   判不中（形态 / 语气不成立）⇒ 仍是写落点（其余口径一字不动）。
    if (isHistoricalCitation(clauseText, markers, tokenStart, token, resolvedPath)) {
      return CITATION_VERDICT;
    }
    return WRITE_VERDICT;
  }
  if (after?.intent === 'read' || after?.intent === 'scope') return READ_VERDICT;
  if (isCommandArgument(clauseText, tokenStart, markers)) return READ_VERDICT;
  // 无前驱写标记 ⇒ 也可能是引文（历史工件形态 + 实证/背景/只读作用域语境）。
  if (isHistoricalCitation(clauseText, markers, tokenStart, token, resolvedPath)) {
    return CITATION_VERDICT;
  }
  // 只读标注作用域（@since task_1798274844503_91 · mission_1798268895840_94）：
  //   所在**片段**带只读标注（肯定句里的修饰性标注）⇒ 该路径是**只读引用**，
  //   不是必动触点。**显式写证据**压过它（真写落点不许被吞 ⇒ 真漏列仍被抓到）。
  if (readonlyAnnotated && !explicitWrite) return READONLY_ANNOTATION_VERDICT;
  return explicitWrite ? WRITE_VERDICT : DEFAULT_WRITE_VERDICT;
}

/** 一个被分析过的路径词（已定档）。 */
interface AnalyzedDeclaredPath {
  readonly token: string;
  readonly evidence: string;
  readonly intent: 'read' | 'write';
  /**
   * 这一条是不是**引文**（历史证据引用）降下来的（@since task_1797893597171_1）。
   *
   * why 单独带一个标记：引文与纯读引用**都不进**强制触点，但引文多带一条判据
   *   （历史工件形态 + 引用语境）⇒ 降噪降了什么、为什么降，要能核对。
   */
  readonly citation: boolean;
  /**
   * 这一条是不是**红线**（禁改声明里的路径）降下来的
   *   （@since task_1797926196239_11 · m17 SPEC）。
   *
   * why 单独带一个标记：红线路径**绝不允许**出现在补写域建议里（照做会把
   *   禁改的东西授权出去）—— 它进引用档留痕，但带标记区分于普通读引用。
   */
  readonly redline: boolean;
  /**
   * 这一条是不是**只读标注**（肯定句里的修饰性只读标注）降下来的
   *   （@since task_1798274844503_91 · mission_1798268895840_94）。
   *
   * why 单独带一个标记：只读标注是**一种独立的降噪理由**（与红线 / 引文 /
   *   纯读引用分开）⇒ 降噪降了什么、为什么降，要能核对。
   */
  readonly readonlyAnnotation: boolean;
  /**
   * 写语义是**显式写**（写标记授权）还是**默认落点**（无任何标记的兜底）
   *   （@since task_1798274844503_91）。
   *
   * why 要分这一档：只读标注压过「默认落点」（显式证据压过「没提」的兜底），
   *   但**压不过**显式写（真落点不许被吞 ⇒ 真漏列仍要被抓到）。两档不分开，
   *   这条「不许降过头」的底线就没地方钉。
   */
  readonly explicitWrite: boolean;
}

/**
 * 一条定档的**优先级**（大者胜；同档先到先得 —— 与旧口径一致）。
 *
 * 唯一的对外行为变化（@since task_1798274844503_91）：**只读标注（3）压过
 *   默认写落点（2）**。其余各档之间的相对关系与旧口径**一字不动**
 *   （显式写 5 > 默认写 2 > 纯读引用 1）。
 */
function declaredIntentRank(entry: AnalyzedDeclaredPath): number {
  if (entry.intent === 'write') return entry.explicitWrite ? 5 : 2;
  return entry.readonlyAnnotation ? 3 : 1;
}

/**
 * 合并两条同路径词的定档（跨全文）。
 *
 * why 合并规则要**显式排名**而不是「写优先」一句话：只读标注这一档必须能压过
 *   「默认写落点」，又必须被「显式写」压住 —— 两头都要钉死。
 */
function mergeAnalyzedDeclaredPaths(
  existing: AnalyzedDeclaredPath,
  incoming: AnalyzedDeclaredPath,
): AnalyzedDeclaredPath {
  const existingRank = declaredIntentRank(existing);
  const incomingRank = declaredIntentRank(incoming);
  if (incomingRank < existingRank) return existing;
  if (incomingRank > existingRank) {
    if (incoming.intent === 'write') {
      // 写语义盖过读语义 ⇒ 读那一摞的标记（引文 / 红线 / 只读标注）全部作废
      //   （旧口径同款：写盖读时 citation / redline 归零）。
      return {
        ...incoming,
        citation: false,
        redline: false,
        readonlyAnnotation: false,
      };
    }
    // 读语义盖过读语义 ⇒ 标记取并集（红线 / 引文 / 只读标注都留痕）。
    return {
      ...incoming,
      citation: incoming.citation || existing.citation,
      redline: incoming.redline || existing.redline,
      readonlyAnnotation: incoming.readonlyAnnotation || existing.readonlyAnnotation,
    };
  }
  // 同档 ⇒ 先到先得（旧口径同款）。
  return existing;
}

/**
 * 这个路径词有没有被**写标记直接支配**（⇒ 它是被点名要改的落点）。
 *
 * why 需要它：「X 禁改」清单作用域（m17 SPEC）判红线时，得让**真写落点**
 *   逃出红线作用域 —— 否则「改 A、B 禁改」这种矛盾句里 A 会被当成红线吞掉
 *   （吞真落点 = 降噪降过头）。
 */
function isDirectlyGovernedByWrite(
  clauseText: string,
  markers: readonly DeclaredIntentMarker[],
  tokenStart: number,
): boolean {
  for (const marker of markers) {
    if (marker.intent !== 'write') continue;
    if (marker.end > tokenStart) continue;
    if (isDirectlyGoverned(clauseText, marker.end, tokenStart)) return true;
  }
  return false;
}

/**
 * 清单项之间的**分隔**（两项之间只隔着这些 ⇒ 同一串清单）。
 *
 * why 不含「，」：逗号隔开的两项更可能是两句话（「改 A，B 禁改」里的 A 是写落点），
 *   而顿号 / 斜杠 / 「和与或及」是**同串清单**的连接（m18 r4 实证的禁改声明形态：
 *   「`a`、`b`、`c` 禁改」）。
 */
const REDLINE_LIST_GAP_PATTERN = /^[\s`、/和与或及]*$/;

/**
 * 「X 禁改」清单作用域：红线标记**管到它前面的整串清单**。
 *
 * 事故形态（m18 r4 实证 · task_1797895777786_15）：SPEC 的禁改声明写成
 *   「`a`、`b`、`c`、`package.json`、`package-lock.json` 禁改」—— 红线标记在
 *   **列表尾巴**，而后向窗口只有 24 字 ⇒ 排头几项离标记太远 ⇒ 落回「必须写」
 *   ⇒ 报差集 + 建议把它们补进写域（建议失真 ⇒ 诱导跨车道扩权；实证里建议指向
 *   另一条在途单正在改的文件）。
 *
 * why 只沿**清单链**回溯：两项之间只隔着清单分隔符才算同一串；撞到别的字符
 *   （逗号 / 括号 / 普通词）就停 ⇒ 不越界吞邻句的写落点。
 */
function collectTrailingRedlineScope(
  clauseText: string,
  markers: readonly DeclaredIntentMarker[],
  items: readonly { readonly start: number; readonly end: number }[],
): Set<number> {
  const scope = new Set<number>();
  for (const marker of markers) {
    if (marker.intent !== 'redline') continue;
    let position = marker.index;
    for (;;) {
      // position 之前最近的那个路径词。
      let candidate: { readonly start: number; readonly end: number } | undefined;
      for (const item of items) {
        if (item.end > position) continue;
        if (!candidate || item.end > candidate.end) candidate = item;
      }
      if (!candidate) break;
      if (!REDLINE_LIST_GAP_PATTERN.test(clauseText.slice(candidate.end, position))) break;
      scope.add(candidate.start);
      position = candidate.start;
    }
  }
  return scope;
}

/**
 * 这个路径词是不是**正则交替**（`a|b`）的一个分支 ⇒ 不是路径。
 *
 * why（@since task_1797926196239_11 · m17 SPEC）：旗标值（`--testPathPatterns
 *   "src/a.test.ts|src/b.test.ts"`、`--testMatch` 的通配值）按**整体**处理；
 *   逐字切在 `|` 上会把一条正则切成两条**半截假路径** ⇒ 它们会被当「必须动」
 *   报进差集 / 补合同建议（实证：报错信息里出现 `.test.ts` 被切半的假路径）。
 *
 * why 只认**紧邻**的 `|`（不跳空白）：带空格的 `a | b` 更可能是正文里的
 *   并列 / 表格分隔，而不是正则交替 ⇒ 不动它（宁少降噪，不吞真落点）。
 */
function isRegexAlternationBranch(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return before === '|' || after === '|';
}

/** 抽出一段文本里的原始路径词（带位置；不过滤意图）。 */
function collectRawPathTokens(text: string): {
  readonly token: string;
  readonly start: number;
  readonly end: number;
  readonly isFileForm: boolean;
}[] {
  const items: {
    readonly token: string;
    readonly start: number;
    readonly end: number;
    readonly isFileForm: boolean;
  }[] = [];
  const patterns: readonly { readonly pattern: RegExp; readonly isFileForm: boolean }[] = [
    { pattern: FILE_TOKEN_PATTERN, isFileForm: true },
    { pattern: DIR_TOKEN_PATTERN, isFileForm: false },
  ];
  for (const entry of patterns) {
    const pattern = entry.pattern;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match !== null) {
      const raw = match[0];
      const start = match.index;
      const end = start + raw.length;
      match = pattern.exec(text);
      if (raw.includes('@')) continue;
      if (hasPlaceholderCharacter(raw)) continue;
      if (/^\d/.test(raw)) continue;
      // 路径词后面紧跟占位符（`reports/weak-model/<任务id>.md`）⇒ 判不了落点。
      if (hasPlaceholderCharacter(text.slice(end, end + 1))) continue;
      // 正则交替（`src/a.test.ts|src/b.test.ts`）的**分支** ⇒ 不是路径
      //   （@since task_1797926196239_11 · m17 SPEC：正则不拆假路径 ——
      //   旗标值按**整体**处理，不按 `|` 切成多条路径；否则半截路径会被当
      //   「必须动」报进差集，错误信息里出现 `.test.ts` 被切半的假路径）。
      if (isRegexAlternationBranch(text, start, end)) continue;
      const normalized = normalizeRepoRelativePath(raw);
      if (normalized === null) continue;
      items.push({ token: normalized, start, end, isFileForm: entry.isFileForm });
    }
  }
  return items;
}

/** 证据片段（路径词前后各 24 字，压平空白）。 */
function makeDeclaredEvidence(text: string, start: number, end: number): string {
  return text
    .slice(Math.max(0, start - 24), Math.min(text.length, end + 24))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 分析交付要求文本里的路径词，分**写落点**与**纯读引用**两摞。
 *
 * why 分两摞而不是一摞 + 过滤：纯读引用（术语表、背景文档、验收命令参数）**根本不是**
 *   强制触点 —— 它们连「差集」都不该进（进了就会弹「补合同后重派」，派单方照做反而
 *   错误扩写域：2026-12-20 的 5 连误报就是这么来的）。留一摞纯读引用是为了**可核对**：
 *   降噪掉的到底是哪些路径，派单方一眼看得见。
 *
 * why 收一个**解析器**（@since task_1797893597171_1）：引文档要判「裸路径词是不是
 *   历史工件」—— 裸词本身看不出来，得看它在仓里**唯一同名**的那个文件是什么
 *   （m4 实证：仓里唯一叫 workspace.diff 的文件恰是历史探针工件）。
 *   解析器由调用方注入（仓视图在判定层之外），不给 ⇒ 只判路径词本身（带斜杠的）。
 */
function analyzeDeclaredPaths(
  texts: readonly string[],
  resolver?: DeclaredPathResolver,
): {
  readonly writes: AnalyzedDeclaredPath[];
  readonly reads: AnalyzedDeclaredPath[];
} {
  // 全文**一份**最优定档表（@since task_1798274844503_91）：旧口径用「writes /
  //   reads 两个 Map + 写优先」表达档位关系，本轮要表达的是「只读标注压过
  //   **默认**写落点、但压不过**显式**写」—— 两档要分开 ⇒ 合并改成**排名**。
  const best = new Map<string, AnalyzedDeclaredPath>();

  for (const text of texts) {
    if (!text) continue;
    /** 本条正文里点名的路径词（带意图档）。 */
    const perText: {
      readonly token: string;
      readonly intent: 'read' | 'write';
      readonly citation: boolean;
      readonly redline: boolean;
      readonly readonlyAnnotation: boolean;
      readonly explicitWrite: boolean;
      readonly evidence: string;
      readonly isFileForm: boolean;
    }[] = [];
    const clauses = splitDeclaredClauses(text);
    // 只读标注作用域（@since task_1798274844503_91 · mission_1798268895840_94）：
    //   带只读标注的片段 + 它引入的那串清单项 ⇒ 路径判只读引用。
    const readonlyAnnotatedClauses = collectReadonlyAnnotatedClauses(clauses, text);
    for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex += 1) {
      const clause = clauses[clauseIndex];
      const clauseText = text.slice(clause.start, clause.end);
      if (clauseText.length === 0) continue;
      const markers = scanDeclaredIntentMarkers(clauseText);
      const clauseItems = collectRawPathTokens(clauseText);
      // 「X 禁改」清单作用域（m17 SPEC）：红线标记管住它前面的整串清单。
      const trailingRedline = collectTrailingRedlineScope(clauseText, markers, clauseItems);
      const readonlyAnnotated = readonlyAnnotatedClauses.has(clauseIndex);
      for (const item of clauseItems) {
        // 裸路径词 ⇒ 查仓内唯一同名的文件（引文档的候选路径）；带斜杠的 ⇒ 它自己。
        const resolvedPath = item.token.includes('/')
          ? null
          : (resolver?.(item.token) ?? null);
        const verdict = classifyDeclaredIntent(
          clauseText,
          item.start,
          item.end,
          markers,
          item.token,
          resolvedPath,
          trailingRedline.has(item.start),
          readonlyAnnotated,
        );
        perText.push({
          token: item.token,
          intent: verdict.intent === 'write' ? 'write' : 'read',
          citation: verdict.intent === 'citation',
          // 红线档（禁改声明里的路径）也进引用档留痕 —— 但带标记区分，
          //   且**绝不**进补写域建议（那是红线的底线）。
          redline: verdict.intent === 'redline',
          // 只读标注标记：**片段落在只读标注作用域内** + 该路径判读语义 +
          //   不是红线档（红线有自己那一档标记，不混在一起）。
          readonlyAnnotation: readonlyAnnotated && verdict.intent === 'read',
          explicitWrite: verdict.explicitWrite,
          evidence: makeDeclaredEvidence(text, clause.start + item.start, clause.start + item.end),
          isFileForm: item.isFileForm,
        });
      }
    }
    // 目录级提及的**收窄**：正文同时点名了目录下的精确文件路径 ⇒
    //   只对精确路径生效，**不推断整目录**是强制触点
    //   （实证：正文提及 `packages/task-engine`（实际只写 packages/task-engine/package.json
    //   且已在 allowed）—— 目录形态被误判成「要写全目录」⇒ 误报告警）。
    const preciseFiles = perText
      .filter((item) => item.isFileForm)
      .map((item) => item.token);
    // 被同正文的精确文件路径**收窄**的目录形态：降级成纯读引用（不是强制触点）。
    const narrowedTokens = new Set<string>();
    for (const item of perText) {
      if (item.isFileForm) continue;
      if (!preciseFiles.some((file) => file.startsWith(`${item.token}/`))) continue;
      narrowedTokens.add(item.token);
    }
    for (const item of perText) {
      const narrowed = narrowedTokens.has(item.token);
      const intent = narrowed ? 'read' : item.intent;
      const entry: AnalyzedDeclaredPath = {
        token: item.token,
        intent,
        evidence: item.evidence,
        // 目录级收窄（narrowedTokens）把写语义降成读语义时，**不算**引文
        //   （它是「目录提及被精确文件收窄」，与引文两码事）。
        citation: item.citation && !narrowed,
        redline: item.redline,
        readonlyAnnotation: item.readonlyAnnotation && intent === 'read',
        explicitWrite: intent === 'write' && item.explicitWrite,
      };
      const existing = best.get(item.token);
      best.set(
        item.token,
        existing === undefined ? entry : mergeAnalyzedDeclaredPaths(existing, entry),
      );
    }
  }

  const writes = [...best.values()].filter((entry) => entry.intent === 'write');
  const reads = [...best.values()].filter((entry) => entry.intent === 'read');
  return { writes, reads };
}

/**
 * 抽取交付要求文本里的落点路径词（**写语义**；保序去重）。
 *
 * why 子句切分用「整段文本 + 邻近窗口」而不是「按句号切段再整体判定」：
 *   实证 case 2 的需求正文是一整段（「…runtime dsh.ts:141 已认本机 PATH 有 dsh 并留
 *   快路径——探测与运行两张皮。方向：双通道探测＝…不连坐 node 图。」）—— 段级判定会
 *   把段尾的「不连坐」误判成段首 `dsh.ts` 的红线 ⇒ 真强制触点被吞掉。
 */
export function extractDeclaredPathTokens(
  texts: readonly string[],
  resolver?: DeclaredPathResolver,
): DeclaredPathToken[] {
  const { writes } = analyzeDeclaredPaths(texts, resolver);
  return writes.map((entry) => ({ token: entry.token, evidence: entry.evidence }));
}

/**
 * 抽取交付要求文本里的**纯读引用**（降噪后不判强制触点）。
 *
 * why 单列一摞：这摞是「被降噪掉的纯读来源」（术语表 / 背景文档 / 验收命令参数）——
 *   它们**不参与连坐**（import_closure 只从「必须写」的种子发起），
 *   但要能列出来核对（降噪降了什么，得看得见）。
 */
export function extractDeclaredReadReferences(
  texts: readonly string[],
  resolver?: DeclaredPathResolver,
): DeclaredReadReference[] {
  const { reads } = analyzeDeclaredPaths(texts, resolver);
  return reads.map((entry) => ({
    token: entry.token,
    evidence: entry.evidence,
    // 引文（历史证据引用）额外带标记 ⇒ 降噪降了什么、为什么降，可核对。
    ...(entry.citation ? { citation: true } : {}),
    // 只读标注（肯定句里的修饰性只读标注）额外带标记 ⇒ 同上，可核对。
    ...(entry.readonlyAnnotation ? { readonlyAnnotation: true } : {}),
    // 红线（禁改声明里的路径）额外带标记 ⇒ 「这条是禁改的」也看得见，
    //   但它**绝不**进补写域建议（m17 SPEC 的底线）。
    ...(entry.redline ? { redline: true } : {}),
  }));
}

/** 路由挂载字面量（`/api/xxx` / `/health/xxx` / `/mcp/xxx`）。 */
const ROUTE_MOUNT_PATTERN = /\/(?:api|health|mcp)\/[A-Za-z0-9_/-]+/g;

/**
 * 抽取交付要求文本里的路由挂载字面量（保序去重）。
 *
 * why 单独一条通道：挂载字面量以 `/` 开头（REST 路径形态），仓内相对路径的归一
 *   口径会把它当绝对路径扔掉 —— 但它恰恰是「新路由文件」的线索。
 */
export function extractRouteMountLiterals(texts: readonly string[]): string[] {
  const mounts: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    ROUTE_MOUNT_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = ROUTE_MOUNT_PATTERN.exec(text);
    while (match !== null) {
      const literal = match[0].replace(/\/+$/, '');
      if (!seen.has(literal)) {
        seen.add(literal);
        mounts.push(literal);
      }
      match = ROUTE_MOUNT_PATTERN.exec(text);
    }
  }
  return mounts;
}

/** 网关路由文件的仓内约定位置（`/api/xxx` ⇒ `src/stratix-gateway/api/routes/xxx.ts`）。 */
const GATEWAY_ROUTE_DIR = 'src/stratix-gateway/api/routes';

/** 网关组合根（挂载表从这里读）。 */
const GATEWAY_COMPOSITION_ROOT = 'src/stratix-gateway/index.ts';

/**
 * 从路由挂载字面量（`/api/team-guardrails/:missionId`）推出约定的路由文件。
 *
 * why 只推「**还不存在**」的路由文件：需求里提到一个**已存在**的端点，多半是
 *   「用它」而不是「改它」（改不改由验收反推，不由提及反推）。
 */
function deriveRouteFileFromMount(mount: string, existingFiles: ReadonlySet<string>): string | null {
  const match = /^\/api\/([A-Za-z0-9_-]+)/.exec(mount);
  if (!match) return null;
  const routeFile = `${GATEWAY_ROUTE_DIR}/${match[1]}.ts`;
  if (existingFiles.has(routeFile)) return null;
  return routeFile;
}

/**
 * 组合根里的「路由文件 ⇒ 挂载字面量」映射。
 *
 * why 需要它：路由文件被拆时，**钉着该挂载点的测试**（`tests/contract/rest-face.test.ts`
 *   的关键端点清单里有 `/api/lra`）也必须跟着改 —— 但那份测试和组合根本身都不在
 *   grep 命中面里（它们不含被拆模块名），只靠「grep 残留」判不出来。
 */
function readRouteMountMap(repo: ContractAcceptanceRepoView): Map<string, string> {
  const mountMap = new Map<string, string>();
  const source = repo.read(GATEWAY_COMPOSITION_ROOT);
  if (!source) return mountMap;
  const importedRouteVars = new Map<string, string>();
  const importPattern = /import\s+([A-Za-z0-9_]+)\s+from\s+['"]([^'"]*api\/routes\/[^'"]+)['"]/g;
  let importMatch: RegExpExecArray | null = importPattern.exec(source);
  while (importMatch !== null) {
    const variable = importMatch[1];
    const modulePath = importMatch[2];
    const fileName = modulePath.split('/').pop() ?? '';
    if (fileName.length > 0) {
      importedRouteVars.set(variable, `${GATEWAY_ROUTE_DIR}/${fileName}.ts`);
    }
    importMatch = importPattern.exec(source);
  }
  const usePattern = /app\.use\(\s*['"]([^'"]+)['"]\s*,\s*([A-Za-z0-9_]+)\s*\)/g;
  let useMatch: RegExpExecArray | null = usePattern.exec(source);
  while (useMatch !== null) {
    const mount = useMatch[1];
    const variable = useMatch[2];
    const routeFile = importedRouteVars.get(variable);
    if (routeFile) mountMap.set(routeFile, mount);
    useMatch = usePattern.exec(source);
  }
  return mountMap;
}

/** 强制触点扩展的预算（每次预检最多展开这么多条触点 —— 受理路径不做无界检索）。 */
const CONTRACT_ACCEPTANCE_EXPANSION_BUDGET = 8;

/** 强制触点的判定输入（纯数据）。 */
export interface ContractAcceptanceInput {
  /** 合同面验收命令原文。 */
  readonly verificationCommands: readonly string[];
  /** 交付要求文本（任务指令 + brief 的 requirements / acceptance / deliverables）。 */
  readonly requirementTexts: readonly string[];
  /** 仓视图（注入；空视图 ⇒ 只判文本面）。 */
  readonly repo: ContractAcceptanceRepoView;
  /** 合同面生效的 allowedPaths。 */
  readonly allowedPaths: readonly string[];
  /** 合同面生效的 forbiddenPaths。 */
  readonly forbiddenPaths: readonly string[];
}

/**
 * 一个仓内文件的「模块路径尾巴」清单（import 判据用）。
 *
 * why 要多几条：同一个模块能被不同形态 import ——
 *   `from './api/routes/lra'`（相对带目录）、`from '@/app/services/x'`（别名）、
 *   `from './x'`（同目录裸名）、清单里写全名 `src/app/services/x.ts`。
 *   判「有没有 import 它」时，引用串可能以其中任一条结尾。
 */
function modulePathTails(filePath: string): string[] {
  const withoutExtension = filePath.replace(/\.[A-Za-z0-9]+$/, '');
  const tails: string[] = [withoutExtension];
  if (filePath !== withoutExtension) tails.push(filePath);
  const slashIndex = withoutExtension.indexOf('/');
  if (slashIndex >= 0) {
    const tail = withoutExtension.slice(slashIndex + 1);
    if (!tails.includes(tail)) tails.push(tail);
  }
  const baseName = withoutExtension.split('/').pop() ?? '';
  if (baseName.length > 0 && !tails.includes(baseName)) tails.push(baseName);
  return tails;
}

/** 引号字符串（单引号 / 双引号；**反引号不算** —— 文档里的代码块引用不是 import）。 */
const QUOTED_LITERAL_PATTERN = /'([^'\n]*)'|"([^"\n]*)"/g;

/**
 * 这个文件内容里有没有**模块引用串**指向该模块（= 真的 import / mock 了它）。
 *
 * why 这么挑：字面量检索命中的是「**提到过**该路径」的文件（文档、报告、清单都会
 *   提到）—— 那不是「必须动」。真判据是「有一个**引号里的模块说明符**以该模块路径
 *   结尾」：`from './x'` / `jest.mock('@/x')` / `require('./x')`。
 *   why 排除绝对路径形态的引号串（`'/api/lra'`）：那是**挂载点**（规则 3b 判），
 *   不是模块说明符 —— 混进来会把「提到挂载点的注释」当成 import。
 */
function quotesModule(content: string, tails: readonly string[]): boolean {
  QUOTED_LITERAL_PATTERN.lastIndex = 0;
  let match = QUOTED_LITERAL_PATTERN.exec(content);
  while (match !== null) {
    const literal = match[1] ?? match[2] ?? '';
    const isModuleSpecifier = !literal.startsWith('/') && !literal.includes('://');
    if (isModuleSpecifier) {
      for (const tail of tails) {
        if (literal === tail) return true;
        if (literal.endsWith(`/${tail}`)) return true;
      }
    }
    match = QUOTED_LITERAL_PATTERN.exec(content);
  }
  return false;
}

/**
 * 合同↔验收一致性判定（纯函数、无副作用）。
 *
 * 五条反推规则（缺一不可 —— 各自对应一类实证事故）：
 *   1. `grep_residue`：验收命令里的零残留 `git grep` ⇒ 命中文件必须改；
 *   2. `declared_path`：交付要求点名的落点（路径词 / 唯一 basename 文件）；
 *   3. `route_mount`：需求点名的新路由文件 + 被拆路由的挂载字面量连带面；
 *   4. `import_closure`：强制触点的引用方（编译依赖闭包）—— **影响面**；
 *   5. `test_impact`：引用强制触点的测试（验收 0 失败波及面）—— **影响面**。
 *
 * 差集 = 强制触点里没被 allowedPaths 覆盖的那些 ⇒ 警告 + 补合同建议。
 * 落在 forbiddenPaths 里的 ⇒ 判「合同自相矛盾」，**不进建议**（红线不放宽）。
 *
 * 规则 4 / 5 是**影响面**（「会被波及」），不是写目标 ⇒ 一律不进差集 / 红线矛盾 /
 *   补合同建议，改走 `impactAdvisories`（@since task_1797859800715_34，见文件头）。
 */
export function findContractAcceptanceGaps(
  input: ContractAcceptanceInput,
): ContractAcceptanceGap {
  const existingFiles = new Set(input.repo.files);
  // 强制触点（种子成因：declared_path / grep_residue / route_mount）与
  // **影响面**（import_closure / test_impact）分两摞存 —— 后者不是写目标，
  // 一律不进差集 / 红线矛盾 / 补合同建议（@since task_1797859800715_34）。
  const seedTouchPoints = new Map<string, ContractAcceptanceTouchPoint>();
  const impactTouchPoints = new Map<string, ContractAcceptanceImpactAdvisory>();
  // basename 索引（裸路径词 ⇒ 仓内**唯一同名**的文件）：两处同尺一份索引 ——
  //   ① 规则②的落点解析（裸词 ⇒ 唯一同名文件才算落点）；
  //   ② 引文档的候选路径解析（裸词 ⇒ 唯一同名文件恰是历史工件 ⇒ 那条裸词是
  //      「实证句里的字段名提及」，不是路径 —— m4 实证）。
  const basenameIndex = new Map<string, string[]>();
  for (const file of input.repo.files) {
    const base = file.split('/').pop() ?? '';
    if (base.length === 0) continue;
    const bucket = basenameIndex.get(base);
    if (bucket) bucket.push(file);
    else basenameIndex.set(base, [file]);
  }
  /** 裸路径词 ⇒ 仓内唯一同名文件（同名多个 ⇒ 判不了 ⇒ null）。 */
  const resolveBareToken = (token: string): string | null => {
    const bucket = basenameIndex.get(token);
    if (bucket && bucket.length === 1) return bucket[0];
    return null;
  };
  // 纯读引用（降噪掉的那摞）：**不是**强制触点 ⇒ 不进 touchPoints、不参与连坐。
  const proseReadReferences = extractDeclaredReadReferences(
    input.requirementTexts,
    resolveBareToken,
  );
  // 验收命令里的**读形状**引用（@since task_1797926196239_11 · m17 SPEC）：
  //   读形状引用**不要求**进写域（跑测试 / 跑检查只需要读）⇒ 放行；留痕进
  //   readReferences（口径同 m12 引文：降噪降了什么必须看得见 ⇒ 才答得上
  //   「这条为什么没报」）。
  const verificationReadReferences: DeclaredReadReference[] = [];
  for (const command of input.verificationCommands) {
    for (const reference of extractVerificationReferences(command)) {
      if (reference.shape !== 'read') continue;
      if (verificationReadReferences.some((entry) => entry.token === reference.path)) continue;
      verificationReadReferences.push({ token: reference.path, evidence: command });
    }
  }
  const readReferences = [...proseReadReferences, ...verificationReadReferences];
  // 连坐的「纯读来源」判据**只看正文那一摞**（口径逐字不变）：验收命令的读引用
  //   是**另一条通道**的留痕，若拿它挡连坐，会把「同一路径在正文里被点名要改」
  //   的真漏列的连带面（import_closure / test_impact）一起吞掉。
  const readOnlyPaths = new Set(proseReadReferences.map((entry) => entry.token));
  /**
   * 记一条触点。
   *
   * why 影响面与强制触点分摞、且**种子优先**：影响面是「会被波及」的文件，
   *   强制触点是「你必须写」的落点 —— 同一个文件若两处都命中，按**种子**判
   *   （旧口径里它进差集；新口径不许把真漏列降成影响面 ⇒ 红线不动）。
   */
  const push = (path: string, kind: ContractAcceptanceTouchKind, evidence: string): void => {
    if (path.length === 0) return;
    if (kind === 'import_closure' || kind === 'test_impact') {
      if (seedTouchPoints.has(path)) return;
      if (!impactTouchPoints.has(path)) {
        impactTouchPoints.set(path, {
          path,
          kind,
          evidence,
          reason: IMPACT_ADVISORY_REASON[kind],
        });
      }
      return;
    }
    impactTouchPoints.delete(path);
    if (!seedTouchPoints.has(path)) {
      seedTouchPoints.set(path, { path, kind, evidence });
    }
  };

  // ── 规则 1：零残留 grep 命中面 ────────────────────────────────────────────
  for (const residue of parseGrepResidueCommands(input.verificationCommands)) {
    for (const file of input.repo.grep(residue.literals)) {
      if (isProsePath(file)) continue;
      push(file, 'grep_residue', residue.command);
    }
  }

  // ── 规则 2：交付要求点名的落点 ────────────────────────────────────────────
  //   basenameIndex 已在上面建好（规则②与引文档共用一份，见上）。
  const topLevelDirs = new Set<string>();
  for (const file of input.repo.files) {
    const head = file.split('/')[0];
    if (head.length > 0) topLevelDirs.add(head);
  }
  for (const declared of extractDeclaredPathTokens(input.requirementTexts, resolveBareToken)) {
    const token = declared.token;
    if (!token.includes('/')) {
      // 单段词：只认**仓内唯一**的同名文件（`dsh.ts` ⇒ adapters/dsh.ts；
      //   `README.md`（38 处同名）、`index.ts` 这类多命中判不了 ⇒ 不猜）。
      // why 不走「仓内真有同名文件」那条捷径：仓根 `README.md` 几乎每个仓都有 ——
      //   需求里说的「证据目录里放个 README.md」会被错认成「要改仓根 README.md」
      //   （实测：反推建议里冒出了仓根 README.md）。同名不唯一 ⇒ 判不了落点。
      const bucket = basenameIndex.get(token);
      if (bucket && bucket.length === 1) {
        push(bucket[0], 'declared_path', declared.evidence);
      }
      continue;
    }
    if (existingFiles.has(token)) {
      push(token, 'declared_path', declared.evidence);
      continue;
    }
    const head = token.split('/')[0];
    if (!topLevelDirs.has(head)) continue;
    // 目录形态：落在仓内真实顶层目录之下 ⇒ 可能是新落点（允许）。
    push(token, 'declared_path', declared.evidence);
  }

  // ── 规则 3a：需求点名的新路由文件（约定位置，且**尚不存在**）────────────
  //   why 单独抽：路由字面量以 `/` 开头 —— 仓内相对路径的归一口径（normalizeRepoRelativePath）
  //   会把它判成绝对路径扔掉，所以不能走落点词那条通道。
  for (const mount of extractRouteMountLiterals(input.requirementTexts)) {
    const routeFile = deriveRouteFileFromMount(mount, existingFiles);
    if (routeFile) push(routeFile, 'route_mount', `路由挂载点 ${mount}`);
  }

  const normalizedAllowed = input.allowedPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  const normalizedForbidden = input.forbiddenPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  const isCovered = (path: string): boolean =>
    normalizedAllowed.some((allowed) => isPathPrefix(allowed, path));
  const isForbidden = (path: string): boolean =>
    normalizedForbidden.some(
      (forbidden) => isPathPrefix(forbidden, path) || isPathPrefix(path, forbidden),
    );

  // ── 规则 3b / 4 / 5：连带面与闭包（**只展开差集里的种子**）───────────────
  // why 只展开「没被合同覆盖」的种子：已被覆盖的文件，它的引用方 / 测试**未必**要动
  //   （模块的公开面可能不变）—— 展开它们只会把「文档里提到过」的文件算成强制触点
  //   （实测噪声：一句「把 X 的常量补齐」会把 docs/ 与 reports/ 里提到 X 的文件
  //   全算成「必须动」）。差集里的种子才是真缺口 ⇒ 它的连带面才是真强制触点。
  const mountMap = readRouteMountMap(input.repo);
  let expansion = 0;
  for (const touchPoint of [...seedTouchPoints.values()]) {
    if (expansion >= CONTRACT_ACCEPTANCE_EXPANSION_BUDGET) break;
    if (isCovered(touchPoint.path)) continue;
    // 连坐只从「必须写」的种子发起（2026-12-20 降噪）：纯读来源（术语表 / 背景文档 /
    //   验收命令参数）**不是**强制触点 ⇒ 不连坐 —— 否则「引用了 docs/X 的测试文件」
    //   会被连坐成「强制触点落在 forbiddenPaths 内 ⇒ 合同自相矛盾」（实测全为误报）。
    if (readOnlyPaths.has(touchPoint.path)) continue;
    expansion += 1;
    if (looksLikeTestPath(touchPoint.path)) continue;
    // 3b：被拆/被改路由的挂载字面量 ⇒ 钉着该挂载点的文件（组合根 + 契约测试）必须跟着改。
    const mount = mountMap.get(touchPoint.path);
    if (mount) {
      for (const file of input.repo.grep([mount])) {
        if (file === touchPoint.path) continue;
        push(file, 'route_mount', `挂载点 ${mount}（路由 ${touchPoint.path}）`);
      }
    }
    if (!existingFiles.has(touchPoint.path)) continue;
    // 4：编译依赖闭包 —— **真的 import 了**该模块的文件必须跟着改。
    //   why 要落到「引号里的模块路径」这一层：字面量检索命中的是「**提到过**该路径」的
    //   文件（文档、报告、清单都会提到）—— 那不是「必须动」。判据收紧成：文件内容里有
    //   一个**引号字符串**以该模块路径结尾（`from './x'` / `jest.mock('@/x')` 形态）。
    const moduleTails = modulePathTails(touchPoint.path);
    const closureLiterals = moduleTails.filter((tail) => tail.includes('/'));
    for (const file of input.repo.grep(closureLiterals)) {
      if (file === touchPoint.path) continue;
      if (isProsePath(file)) continue;
      const content = input.repo.read(file);
      if (content === null || !quotesModule(content, moduleTails)) continue;
      push(file, 'import_closure', `引用 ${moduleTails[0]}`);
    }
    // 5：验收 0 失败波及的测试 —— 引用强制触点模块的测试文件必须跟着改。
    const stem = (touchPoint.path.split('/').pop() ?? '').replace(/\.[A-Za-z0-9]+$/, '');
    if (stem.length < 6) continue;
    for (const file of input.repo.grep([stem])) {
      if (file === touchPoint.path) continue;
      if (!looksLikeTestPath(file)) continue;
      const content = input.repo.read(file);
      if (content === null || !quotesModule(content, moduleTails)) continue;
      push(file, 'test_impact', `引用 ${stem}`);
    }
  }

  const touchPoints = [...seedTouchPoints.values()];
  const uncovered = touchPoints.filter((touchPoint) => !isCovered(touchPoint.path));
  const forbiddenConflicts = uncovered.filter((touchPoint) => isForbidden(touchPoint.path));
  const suggestedAllowedPaths = [
    ...new Set(
      uncovered
        .filter((touchPoint) => !isForbidden(touchPoint.path))
        .map((touchPoint) => touchPoint.path),
    ),
  ];
  // 影响面提示（@since task_1797859800715_34）：只收**没被合同覆盖**的那些 ——
  //   已被 allowedPaths 覆盖的影响面没人关心；未覆盖的才需要回答
  //   「这条为什么没报」（它是影响面，不是写目标 ⇒ 不进差集 / 不判红线矛盾 /
  //   不建议补合同 —— 连落在 forbiddenPaths 内也不构成「合同自相矛盾」）。
  const impactAdvisories: ContractAcceptanceImpactAdvisory[] = [];
  for (const advisory of impactTouchPoints.values()) {
    if (isCovered(advisory.path)) continue;
    impactAdvisories.push(advisory);
  }
  // 编译配置面提示（@since task_1798039631194_26 · mission_1798039631194_26）：
  //   **警告级**（不进差集 / 不判红线 / 不建议补合同）—— 命中才在文案里出现该段，
  //   零命中 ⇒ 空数组 + 不渲染 ⇒ 无 typecheck / jest 命令的既有预检输出一字不变。
  const compileConfigHints = detectCompileConfigClosureHints(input.verificationCommands);
  // 验收命令词形提示（@since task_1798569526236_40 · R2）：同是**警告级**（不进差集 / 不判红线 /
  //   不建议补合同）—— 命中才在文案里出现该段，零命中 ⇒ 空数组 + 不渲染（零回归）。
  const verificationLints = detectVerificationCommandLints(input.verificationCommands);
  return {
    touchPoints,
    uncovered,
    forbiddenConflicts,
    suggestedAllowedPaths,
    readReferences,
    impactAdvisories,
    compileConfigHints,
    verificationLints,
  };
}

/**
 * 警告文案（**非阻断**：警告放行，不拦派单）。
 *
 * why 非阻断：本预检给的是「建议」，不是「判决」—— 派单方可能有正当理由让某个文件
 *   落在合同外（例如台账类纪律触点），硬拒会把合法合同打死（与 gitignore 冲突预检
 *   同一口径：看得见风险，单照派）。真正拦人的是交付门禁 G2 事后审计。
 */
export function formatContractAcceptanceWarning(gap: ContractAcceptanceGap): string {
  const lines = [
    '合同↔验收一致性预检（警告放行，不拦派单）：以下文件由验收命令 / 交付要求蕴含「必须动」，'
      + '但合同的 allowedPaths 没覆盖 —— worker 无权写 ⇒ 交付时会被写范围门禁判越界'
      + '（实证：task_1797684978433_28 真机证据目录越界、mission_1797713884137_13 R1 合同漏列 '
      + 'adapters/dsh.ts、mission_1797693619888_90 零残留验收强制改 4 个合同外文件）。',
  ];
  for (const touchPoint of gap.uncovered) {
    lines.push(`  · ${touchPoint.path}（成因：${touchPoint.kind}；证据：${touchPoint.evidence}）`);
  }
  if (gap.forbiddenConflicts.length > 0) {
    lines.push(
      '以下强制触点同时落在 forbiddenPaths 内 —— 合同自相矛盾（要求动却禁改）：'
        + gap.forbiddenConflicts.map((touchPoint) => touchPoint.path).join('、')
        + '。本预检**不放宽** forbidden（越界红线不动），请派单方裁决：要么把该路径从 forbiddenPaths '
        + '移除并补进 allowedPaths，要么改需求/验收口径让该文件不必动。',
    );
  }
  if (gap.suggestedAllowedPaths.length > 0) {
    lines.push(
      `补合同建议：把 ${gap.suggestedAllowedPaths.join('、')} 补进 allowedPaths`
        + '（或它们的目录前缀）后重派；本预检不自动改合同。',
    );
  }
  // ── 影响面信息段（@since task_1797859800715_34）──────────────────────────
  //   why 要有这一段：影响面（import_closure / test_impact）从差集里拿掉之后，
  //   「这条为什么没报」必须有人答得上来 —— 否则降噪又变成「悄悄少报」。
  if (gap.impactAdvisories.length > 0) {
    lines.push(
      `影响面提示（**不进差集**，共 ${gap.impactAdvisories.length} 条）：以下文件是强制触点的`
        + '编译依赖闭包 / 验收波及测试 —— 它们是「会被波及」的影响面，**不是**「你必须写」的落点 ⇒ '
        + '本预检不把它们计入差集、不判「合同自相矛盾」、也不建议补进 allowedPaths'
        + '（即便它们落在 forbiddenPaths 内也**不构成**合同自相矛盾）：',
    );
    for (const advisory of gap.impactAdvisories) {
      lines.push(
        `  · 影响面：${advisory.path}（成因：${advisory.kind}；证据：${advisory.evidence}；`
          + `没报原因：${advisory.reason}）`,
      );
    }
  }
  // ── 编译配置面提示段（@since task_1798039631194_26 · mission_1798039631194_26）──
  //   why 放在影响面段之后、合同提问兜底段之前：它也走「补进写范围」同一句劝，
  //   但**警告级**（不进差集 / 不建议补合同条目）⇒ 零命中 ⇒ 不渲染该段 ⇒
  //   无 typecheck / jest 命令的既有文案逐字不变（零回归）。
  if (gap.compileConfigHints.length > 0) {
    lines.push(
      `编译配置面提示（**不进差集**，共 ${gap.compileConfigHints.length} 条）：验收命令含 typecheck / jest / tsc 类命令 —— `
        + COMPILE_CONFIG_CLOSURE_NOTE
        + '；派单前请把这两类编译配置文件补进合同写范围（或确认已在其中），'
        + '漏列同样走下面的合同修订回路兜底。',
    );
    for (const hint of gap.compileConfigHints) {
      lines.push(`  · 编译配置面：命令「${hint.command}」→ 强制读入配置 ${hint.configPaths.join('、')}`);
    }
  }
  // ── 验收命令词形提示段（@since task_1798569526236_40 · R2）────────────────────────
  //   why 同样是警告级：它判的是验收命令**自身的语义有效性**（提交后恒空的探针），不是写范围 ——
  //   不进差集、不建议补合同；零命中 ⇒ 不渲染（零回归）。成因文案与 scripts/stratix-dispatch.py 的
  //   `_GIT_STATUS_PORCELAIN_NOTE` **逐字同源**（改这里必须同步改那边）。
  if (gap.verificationLints.length > 0) {
    lines.push(
      `验收命令词形提示（**不进差集**，共 ${gap.verificationLints.length} 条）：验收命令含 \`git status --porcelain\` / \`-s\` / \`--short\` 词形 —— `
        + GIT_STATUS_PORCELAIN_NOTE
        + '（实证 task_1798565207495_26：验收命令提交后恒空 ⇒ verification_failed 假红，'
        + '好交付被 merge 窄门拒、被迫整轮 R2 零内容重交付）；'
        + '改用基于提交面的探针（如 git diff --name-only <base>..HEAD、git log <base>..HEAD --oneline）。'
        + '警告放行，不拦派单。',
    );
    for (const lint of gap.verificationLints) {
      lines.push(`  · 验收词形：命令「${lint.command}」→ 只看未提交改动的探针，提交后恒空 / 恒真`);
    }
  }
  // 与 worker 侧「合同提问通道」的接口（@since task_1797742123403_1 · mission_1797734977554_72 ·
  //   条款 8 口径修订 @since task_1797995120832_14）：
  //   口径对齐 AGENT-LOOPS.md §3 条款 8：合同外的改动**不许私约提问、不许轮询等回执** ——
  //   优先走成文提问通道（stratix_task_question 记账 ⇒ 问题落到任务的 pendingQuestions，
  //   确认者/副驾每轮收割前查 pendingQuestions，逐条 stratix_task_steer 应答或明确拒绝）；
  //   worker 通道无 MCP 客户端接线时才走合同修订回路（问题同样落到 pendingQuestions）。
  //   本预检管**派单方**的合同缺口（派单那一刻就能看出来）；回路管**worker 侧**才发现的缺口
  //   （合同漏列的落点要等干活时才知道）。两者互为兜底：预检说「补进 allowedPaths」，回路说
  //   「补不补得成由父会话裁决，裁决落地后写范围当场扩开」。
  lines.push(
    '运行时兜底（合同提问通道）：合同漏列的落点若在 worker 干活时才发现，走成文提问通道 —— '
      + '合同外的改动不许私约提问、不许轮询等回执。'
      + '① worker 侧有 stratix_task_question 接线（网关 MCP 协议工具）⇒ 直接调用它把问题记账：'
      + '问题落进任务的 pendingQuestions，确认者（副驾）每轮收割前查 pendingQuestions，'
      + '逐条 stratix_task_steer 应答或明确拒绝。'
      + '② worker 侧没有 MCP 客户端接线（CC / minimax 等通道）⇒ 才走合同修订回路：'
      + '在自己工作区的 .stratix-scratch/contract-question.json 写下提问'
      + '（派单泵每拍拾取 ⇒ 父会话在「需要你」里看到这条提问；问题同样落到任务的 pendingQuestions）'
      + '⇒ 父会话裁决扩域（stratix_task_steer 的补授权模式：allowed_paths + reason '
      + '⇒ 合同当场扩开 + G2 复验 + 授权审计）'
      + '⇒ 回执写回 .stratix-scratch/contract-answer.json ⇒ worker 按裁决继续干（不必硬写越界）。'
      + '两种走法都**不许轮询硬等回执**（不许每 10 秒读一次 contract-answer.json 等回执）：'
      + '先把合同内的活干完并如实写进报告，回执到了再按回执里的 allowed_paths / granted_paths 续写。',
  );
  return lines.join('\n');
}

/**
 * 显式豁免放行时的留痕文案（`autoExtendAllowedPaths=true` ⇒ 自动并入合同）。
 */
export function formatContractAcceptanceAutoExtend(
  gap: ContractAcceptanceGap,
  addedPaths: readonly string[],
): string {
  const lines = [
    '合同↔验收一致性预检（autoExtendAllowedPaths=true）：已把强制触点并进 allowedPaths —— '
      + '本次派单的写范围按补合同建议生效。',
  ];
  for (const path of addedPaths) lines.push(`  · 并入 ${path}`);
  if (gap.forbiddenConflicts.length > 0) {
    lines.push(
      `forbiddenPaths 内的强制触点未并入（红线不放宽）：`
        + gap.forbiddenConflicts.map((touchPoint) => touchPoint.path).join('、'),
    );
  }
  if (gap.impactAdvisories.length > 0) {
    lines.push(
      `影响面未并入（不是写目标，共 ${gap.impactAdvisories.length} 条）：`
        + gap.impactAdvisories.map((advisory) => advisory.path).join('、'),
    );
  }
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
