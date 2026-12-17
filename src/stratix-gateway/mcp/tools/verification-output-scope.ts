/**
 * 文件职责：派单预检的**验收命令自身文件副作用**识别 ——
 *   把 verificationCommands 里「会往仓里写文件」的命令认出来，核对合同的
 *   allowedPaths 是否覆盖那些落点；覆盖不了就按**分型**给警告或阻断。
 *
 * 事故形态（task_1797504576321_19 · mission_1797506992990_50）：
 *   worker 按合同跑验收命令 `scripts/check-python-selftests.mjs`，该脚本自身
 *   往仓内 `reports/release-acceptance/` 落下 10 份取证文件（md + json 各 5 份）；
 *   合同 allowedPaths 未含该根 ⇒ 写范围审计判 write_scope_violation ⇒ 任务 failed、
 *   编组 mission_1797503725679_13 连坐 cancelled（整轮白跑约 18 分钟）。
 *   预检 A / B 全绿放行 = fail-open 盲区：既有预检只管 brief 的交付路径，
 *   不管**验收命令自己**往哪儿写 —— 合同看着自洽，跑完却注定越界。
 *
 * 分型（现行分型；两层同一把尺）：
 *   A 缺省报告根   = 命令触发了**已知检查脚本**，而该脚本的仓内报告输出根
 *                    不在 allowedPaths 内 ⇒ **警告**（fail-open：脚本落点随环境
 *                    与参数变，预检判不准它会不会真写进仓 ⇒ 放行 + 留痕 + 回执点名）。
 *   B 显式输出路径 = 命令**显式**把仓内路径写成输出（`--out` / `--json`），
 *                    而该路径不在 allowedPaths 内 ⇒ **阻断**（可证：落点写在命令
 *                    文本里 ⇒ worker 照跑必写仓外 ⇒ 零副作用拒派，不建单不派活）。
 *
 * why A 不阻断（宁少支持、不误杀）：已知脚本的**缺省**落点会随环境变 ——
 *   `STRATIX_DATA_DIR` 设了就落数据目录（<dataDir>/artifacts/release-acceptance/），
 *   没设回退 os.tmpdir()，两者都在仓外；仓内那根是**旧缺省**与**显式 --out** 的落点。
 *   判「这条命令一定会写进仓内」是猜，猜错就把合法合同打死（冤杀）⇒ 只警告、
 *   点名要补的根，让派单方自己选：补 allowedPaths，或改用仓外落点。
 *   B 判得了（命令文本写死了落点）⇒ 判。
 *
 * 与相邻交付的分工（互补，不重写）：占位路径前缀归口校验（task_1797514271846_72）
 *   管的是 brief.deliverables 里的**占位形态路径**骗过预检；本模块管的是**验收
 *   命令自身**的输出副作用 —— 两者共用同一把覆盖尺（isPathPrefix，尾缀 glob 折叠
 *   口径与 deliverable-intent.ts 一致）。
 *
 * 跨语言同源：scripts/stratix-dispatch.py 的同名判定与文案**逐字对齐**
 *   （守卫见 src/stratix-gateway/mcp/tools/__tests__/task-verification-output-scope.test.ts
 *   的「两侧逐字同源」用例）。
 */

import { isPathPrefix } from './deliverable-intent';

/**
 * 一条已知检查脚本（**起步映射表**的一行）。
 *
 * why 是「已知脚本」而不是「所有命令」：预检要判的是脚本**自己的**落点，
 *  那是仓内事实（脚本文件就写在仓里）；命令文本里泛泛的路径（`npm test` 之类）
 *  判不出落点 ⇒ 识别不出就放行（与既有预检同口径）。
 */
export interface KnownCheckScript {
  /** 仓内脚本路径（repo-relative）。 */
  readonly script: string;
  /** 其它调用形态（npm 脚本别名等）—— 命中任一即认定这条命令触发了该脚本。 */
  readonly aliases: readonly string[];
  /** 该脚本在**仓内**的报告输出根（目录前缀，repo-relative）。 */
  readonly roots: readonly string[];
}

/**
 * 已知检查脚本 → 仓内报告输出根（起步映射）。
 *
 * `scripts/check-python-selftests.mjs` 的实证：跑一次就在
 * `reports/release-acceptance/` 下落 `python-selftests-<时间戳>.{md,json}`
 * （task_1797504576321_19：10 份取证文件越界 ⇒ 任务 failed、编组 cancelled）。
 * 仓内那根至今可达：脚本近期的**缺省**落点迁到了数据目录
 * （<dataDir>/artifacts/release-acceptance/），但 `--out` / `--json` 显式指仓内、
 * 旧检出（base_ref 早于落点迁移的提交）都还写仓内；.gitignore 里也留着该根的
 * 兜底条目 —— 这条落点在本仓是真实存在的事实，不是猜测。
 */
export const KNOWN_CHECK_SCRIPTS: readonly KnownCheckScript[] = [
  {
    script: 'scripts/check-python-selftests.mjs',
    aliases: ['verify:python-selftests'],
    roots: ['reports/release-acceptance'],
  },
];

/** 分型 A：已知脚本的缺省报告输出根未被覆盖（警告）。 */
export type VerificationOutputScopeKind = 'default_root' | 'explicit_output';

/** 一条验收命令输出副作用的判定结果。 */
export interface VerificationOutputScopeFinding {
  /** 分型：`default_root` = 已知脚本的仓内报告根；`explicit_output` = 命令显式指定的仓内输出路径。 */
  readonly kind: VerificationOutputScopeKind;
  /** 命中它的验收命令原文。 */
  readonly command: string;
  /** 触发的已知检查脚本（仓内路径）。 */
  readonly script: string;
  /** 分型 A 的仓内报告输出根（目录前缀）；分型 B 为 null。 */
  readonly root: string | null;
  /** 分型 B 的仓内输出路径（文件）；分型 A 为 null。 */
  readonly path: string | null;
}

/** 脚本路径的末段（`scripts/x.mjs` → `x.mjs`）—— 命令里常写成 `./scripts/x.mjs`。 */
function scriptBasename(script: string): string {
  const index = script.lastIndexOf('/');
  return index >= 0 ? script.slice(index + 1) : script;
}

/**
 * 这条命令触发了哪些已知检查脚本（按表序、去重）。
 *
 * why 认 basename 而非全路径：验收命令里的写法五花八门
 * （`node scripts/x.mjs` / `node ./scripts/x.mjs` / `npm run -s verify:python-selftests`）；
 * 认 basename + 别名即可覆盖这些形态，又不会把别的脚本误认（表里就一条，起步映射）。
 */
export function findKnownCheckScripts(command: string): KnownCheckScript[] {
  return KNOWN_CHECK_SCRIPTS.filter((entry) => {
    if (command.includes(scriptBasename(entry.script))) return true;
    return entry.aliases.some((alias) => command.includes(alias));
  });
}

/**
 * 命令里显式指定的输出路径参数（`--out` / `--json`；两种拼写：空格分隔与 `=` 连写）。
 *
 * why 只认这两个旗标：它们是已知检查脚本**写死**的报告落点参数；
 * 泛泛的路径 token（命令里任何像路径的词）判不出落点 ⇒ 不提取。
 */
const EXPLICIT_OUTPUT_FLAG_PATTERN = /(?:^|\s)(--out|--json)(?:=|\s+)(\S+)/g;

/** 这个 token 像不像一个**文件名**（有扩展名）—— 与仓内既有判定同尺。 */
function looksLikeFileName(segment: string): boolean {
  const dot = segment.lastIndexOf('.');
  return dot > 0 && dot < segment.length - 1;
}

/**
 * 这个 token 是不是一条**仓内相对路径**（可判的输出落点）。
 *
 * 排除：绝对路径（`/…`）、家目录（`~…`）、环境变量（`$…`）、含通配符 / 引号的
 * （判不准 ⇒ 不提取），以及含 `.` / `..` / `.git` 段的（不是干净的仓内相对路径）。
 */
function isRepoRelativeOutputPath(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('/') || value.startsWith('~') || value.startsWith('$')) return false;
  if (/[*?"'`]/.test(value)) return false;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment === '.git')) {
    return false;
  }
  // 至少一层目录，或末段像文件名 —— 否则 `--out json` 这类格式词会被当成路径。
  return segments.length >= 2 || looksLikeFileName(segments[segments.length - 1]);
}

/** 命令里显式指定的仓内输出路径（保序去重；判不出 ⇒ 空）。 */
export function extractExplicitOutputPaths(command: string): string[] {
  const paths: string[] = [];
  for (const match of command.matchAll(EXPLICIT_OUTPUT_FLAG_PATTERN)) {
    const value = match[2];
    if (!isRepoRelativeOutputPath(value)) continue;
    if (!paths.includes(value)) paths.push(value);
  }
  return paths;
}

/**
 * 验收命令输出副作用的判定（纯函数，无副作用）。
 *
 * 覆盖判定走 isPathPrefix（与 deliverable-intent.ts / 交付路径预检同一把尺：
 * 尾缀 glob 条目 `dir/**` 折叠为等价裸目录前缀，路径段前缀比）。
 *
 * @param commands 验收命令原文数组（合同面）
 * @param allowedPaths 合同面生效的写范围条目（归一后的目录前缀）
 * @returns 判定结果清单；识别不出任何已知脚本 ⇒ 空数组（放行，不说话）
 */
export function findVerificationOutputScopeFindings(
  commands: readonly string[],
  allowedPaths: readonly string[],
): VerificationOutputScopeFinding[] {
  const normalizedAllowed = allowedPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  const covered = (candidate: string): boolean =>
    normalizedAllowed.some((allowed) => isPathPrefix(allowed, candidate));
  const findings: VerificationOutputScopeFinding[] = [];
  for (const command of commands) {
    const scripts = findKnownCheckScripts(command);
    if (scripts.length === 0) continue;
    // 分型 B：命令显式指定的仓内输出路径（可证 ⇒ 阻断）。
    const explicitPaths: string[] = [];
    for (const path of extractExplicitOutputPaths(command)) {
      if (!explicitPaths.includes(path)) explicitPaths.push(path);
    }
    for (const path of explicitPaths) {
      if (covered(path)) continue;
      findings.push({
        kind: 'explicit_output',
        command,
        script: scripts[0].script,
        root: null,
        path,
      });
    }
    // 分型 A：已知脚本的仓内报告输出根（判不准 ⇒ 警告）。
    for (const entry of scripts) {
      for (const root of entry.roots) {
        if (covered(root)) continue;
        // 同一条落点已被分型 B 点名 ⇒ 不重复报（一条落点只给一句话）。
        if (explicitPaths.some((path) => path === root || path.startsWith(`${root}/`))) continue;
        findings.push({ kind: 'default_root', command, script: entry.script, root, path: null });
      }
    }
  }
  return findings;
}

/**
 * 分型 A 的警告文案（警告放行，不拦派单）。
 *
 * 与 scripts/stratix-dispatch.py 的 verification_output_scope_warning_message
 * **逐字同源**（跨层守卫逐字比对两层的输出）。
 */
export function formatVerificationOutputScopeWarning(
  findings: readonly VerificationOutputScopeFinding[],
): string {
  const lines = [
    '验收命令输出副作用预检（警告放行，不拦派单）：以下验收命令触发的已知检查脚本，'
      + '其仓内报告输出根不在合同的 allowedPaths 内 —— worker 跑完会在仓内落下取证文件，'
      + '写范围审计会判 write_scope_violation（实证 task_1797504576321_19：10 份取证文件越界 '
      + '⇒ 任务 failed、编组 cancelled）。',
  ];
  for (const finding of findings) {
    lines.push(
      `  · 命令「${finding.command}」→ 脚本 ${finding.script} 的报告输出根 ${finding.root} `
        + '未被 allowedPaths 覆盖',
    );
  }
  lines.push('请把上面的输出根（或其目录前缀）补进 allowedPaths，或改用落在仓外的输出落点。');
  return lines.join('\n');
}

/**
 * 分型 B 的拒收文案（可证的仓外写入 ⇒ 零副作用拒派）。
 *
 * 与 scripts/stratix-dispatch.py 的 verification_output_scope_violation_message
 * **逐字同源**。
 */
export function formatVerificationOutputScopeViolation(
  findings: readonly VerificationOutputScopeFinding[],
): string {
  const lines = [
    '验收命令输出副作用预检：以下验收命令显式把仓内路径写成输出，而该路径不在合同的 '
      + 'allowedPaths 内 —— worker 照跑必写仓外，写范围审计会判 write_scope_violation；本次不派单。',
  ];
  for (const finding of findings) {
    lines.push(
      `  · 命令「${finding.command}」→ 输出路径 ${finding.path} 未被 allowedPaths 覆盖`,
    );
  }
  lines.push('请把该输出路径（或其目录前缀）补进 allowedPaths 后重派。');
  return lines.join('\n');
}
