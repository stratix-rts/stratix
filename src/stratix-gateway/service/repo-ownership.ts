/**
 * 文件职责：**派单写范围对拆仓归属（manifest）的受理面校验**（@since task_1798354347777_3）。
 *
 * 背景：拆仓规划（reports/design/repo-split/PLAN.md）已定「stratix 留服务端；
 *   stratix-world 放 UI/HUD/Electron/画布」，归属事实源是
 *   `scripts/repo-split/manifest.json`（2361 条 `files[].path → ownership` 精确清单，
 *   词表 server / stratix-world / contracts）。但派单合同此前**不知道归属**：
 *   一条写范围纯 world 文件（如 src/hud/**）的单子若按 target_repo=server 派，
 *   worktree 物化在主仓，交付落错仓、永不并回；反向（server 文件进 world 仓）同理。
 *
 * 本模块给派单受理面三件事：
 *   ① **读 manifest**：`loadRepoOwnershipManifest` —— 读文件 → JSON.parse → 形状校验，
 *      判别联合 `{ kind: 'missing'|'unreadable'|'invalid'|'ok' }`（不抛、如实分档；
 *      照 task-engine-build-evidence.ts readDistManifest 的先例）。
 *   ② **归属判定纯函数**：`classifyPaths` —— 先精确命中、再算前缀覆盖面；
 *      清单里没有的路径 = unlisted（**不猜前缀归属**：manifest 是唯一事实源）。
 *   ③ **交叉校验**：`validateOwnershipAgainstTarget` —— 合同声明的写范围与
 *      target_repo 承接仓对不上 ⇒ 结构化结论（含仓归属 + 建议去向），零副作用拒收。
 *
 * 判定口径（与既有夹具/真机流对齐，@since task_1798354347777_3）：
 *   - world 仓是**整仓镜像**（含全部 src/ 目录）⇒ 危险的是「纯其它归属的前缀」，
 *     不是「混合前缀」：`src/app` 同属两仓、跨归属（server/world/contracts 混合），
 *     迁移期两边都要承接 —— 混合前缀**不判死**（判死会把既有的 src/app 派单流全卡住）；
 *     纯其它归属的前缀（如 src/hud 全 world、src/stratix-database 全 server）才判死 ——
 *     这正是拆仓迁移要拦的「落错仓」事故面。
 *   - unlisted（清单外路径，如新文件 `src/hud/foo/new.ts`、README.md）⇒ 放行 ——
 *     新文件天生不在清单里，判死会把合法的新增面单全卡住。
 *   - 清单判不了（missing/unreadable/invalid）⇒ **fail-open**：判不了 ≠ 判没了，
 *     校验放行并给 reason 供受理面留痕（派单链照走，与引入前行为逐字一致）。
 *
 * 分层纪律（照 extra-repo-audit.ts 同款）：
 *   - 判定语义是**纯函数**（零 IO、零 git），IO 只在 loader；
 *   - **只读**：本模块不写任何文件、不跑任何 git 命令；
 *   - 不在本模块里按目录前缀**推断**归属（只把前缀当作「圈出哪些清单文件」的过滤器，
 *     归属结论永远来自 manifest 的逐文件事实）。
 *
 * docs 线（@since task_1798415991026_31）：第三种承接形态 = **同仓分支线**（`docs/product-atlas`，
 *   git 事实单源在 core/dispatch/target-repo.ts）。清单只有 src/ 代码面、没有 docs 归属词 ⇒ docs 线的
 *   归属判据是**否定式**：清单列到的路径（精确命中 / 前缀盖住，不分纯与混合）全是代码面，一条不受理
 *   —— 文档分支上改代码永不并回主仓，正是本模块要拦的「落错仓」事故面；清单外的（docs/** 、reports/**
 *   等文档面）放行。world 线「混合前缀不判死」的宽口径**不**套到 docs 线：迁移期两仓都要承接的是代码，
 *   文档线不承接任何代码。
 *
 * 禁止事项：
 *   1. 不把 unlisted / 混合前缀判死（见上「判定口径」—— 两类误杀都有实证成本）；
 *   2. 不在判定函数里做 IO（loader 与判定分离，测试可注入清单）；
 *   3. 不缓存 manifest 读数（每次现读 —— 清单可以被拆仓流程更新，新鲜度赢过省一次读盘）。
 */

import { existsSync, readFileSync } from 'fs';

import {
  DOCS_LINE_BRANCH,
  TARGET_REPO_VALUES,
  type TargetRepo,
} from '../../core/dispatch';

// 词表与类型改由 core/dispatch/target-repo.ts 单源持有（@since task_1798415991026_31：
//   血统探针 / 合并落盘侧（app 层）也要同一组名字，app 不能反向依赖 gateway）；这里再导出，
//   既有 import（mcp/tools/task.ts 等）零改动。
export { TARGET_REPO_VALUES, type TargetRepo };

/** manifest 的 ownership 词表（scripts/repo-split/manifest.json 顶部 ownershipValues 的镜像常量）。 */
export const REPO_OWNERSHIP_VALUES = ['server', 'stratix-world', 'contracts'] as const;
export type RepoOwnership = (typeof REPO_OWNERSHIP_VALUES)[number];

/** 拆仓规划里 stratix-world 承接的那份归属（manifest ownership 词）。 */
export const WORLD_OWNERSHIP: RepoOwnership = 'stratix-world';

/**
 * docs 线的承接归属词（@since task_1798415991026_31）—— **不在** manifest 词表里：
 * 清单只列 src/ 代码面，docs 线承接的是清单外的文档面。这个词只用于 target_repo 侧的
 * 「本仓归属」表达（TARGET_REPO_OWNERSHIP.docs），不参与 manifest 加载校验。
 */
export const DOCS_LINE_OWNERSHIP = 'docs' as const;

/** target_repo 侧的归属词：manifest 词 ∪ docs 线词。 */
export type TargetRepoOwnership = RepoOwnership | typeof DOCS_LINE_OWNERSHIP;

/** target_repo → 承接仓归属。world ⇒ stratix-world；docs ⇒ docs 线（同仓分支 `docs/product-atlas`）。 */
export const TARGET_REPO_OWNERSHIP: Readonly<Record<TargetRepo, TargetRepoOwnership>> = Object.freeze({
  server: 'server',
  world: WORLD_OWNERSHIP,
  docs: DOCS_LINE_OWNERSHIP,
});

/** target_repo → human 可读仓名（报错文案用）。 */
export const TARGET_REPO_LABELS: Readonly<Record<TargetRepo, string>> = Object.freeze({
  server: 'Stratix 主仓（stratix）',
  world: 'Stratix World 仓（stratix-world）',
  docs: `Stratix 文档线（stratix 同仓分支 ${DOCS_LINE_BRANCH}）`,
});

/** ownership → 建议去向的 target_repo（给「建议改派」文案用）。 */
const OWNERSHIP_TO_TARGET_REPO: Readonly<Record<RepoOwnership, TargetRepo>> = Object.freeze({
  server: 'server',
  'stratix-world': 'world',
  contracts: 'server',
});

/** manifest 位置的**环境变量覆盖**（部署侧清单不在本仓时指路；trim 后非空才生效）。 */
export const REPO_OWNERSHIP_MANIFEST_ENV = 'STRATIX_REPO_SPLIT_MANIFEST';

/** manifest 单条 file 记录的最小形状（形状校验的依据）。 */
interface ManifestFileEntry {
  readonly path?: unknown;
  readonly ownership?: unknown;
}

/** manifest 的最小形状（只消费 files[].path/ownership；其余字段不读）。 */
interface RepoSplitManifestShape {
  readonly files?: unknown;
}

/** 单条写范围条目的归属判定结论（exact 命中 + 前缀覆盖面统计）。 */
export interface OwnershipClassEntry {
  /** 归一后的条目（去尾斜杠 / `/**` 折叠；与合同归一同一把尺）。 */
  readonly path: string;
  /** 逐字等于某条清单文件 ⇒ 那条归属；否则 null。 */
  readonly exactOwnership: RepoOwnership | null;
  /** 前缀覆盖到的清单文件按归属计数（不含 exact 那条的重复计）。 */
  readonly underCounts: Readonly<Record<RepoOwnership, number>>;
  /** 每种归属的至多两条样例文件（报错文案里点名用）。 */
  readonly examples: Readonly<Record<RepoOwnership, readonly string[]>>;
}

/**
 * 清单读取结果（判别联合 —— 读不到/读不了**不抛**，如实分档）。
 *
 * why 不抛：清单是「增强校验」不是「依赖」（fail-open 纪律）；加载失败时受理面
 *   放行并留痕（哪个文件、什么原因），派单链照走（与引入前行为逐字一致）。
 */
export type RepoOwnershipManifest =
  | { kind: 'ok'; entries: ReadonlyMap<string, RepoOwnership>; filePath: string }
  | { kind: 'missing' | 'unreadable' | 'invalid'; filePath: string; reason: string };

/** 可注入的文件读取口：status 0 = 读到 content；2 = 不存在；其余 = 读失败。 */
export type OwnershipManifestReader = (
  filePath: string
) => { status: 0 | 1 | 2; content: string | null };

/** 缺省读取实现（真 fs；测试注入替身，不碰真盘）。 */
const defaultManifestReader: OwnershipManifestReader = (filePath) => {
  if (!existsSync(filePath)) return { status: 2, content: null };
  try {
    return { status: 0, content: readFileSync(filePath, 'utf8') };
  } catch {
    return { status: 1, content: null };
  }
};

/**
 * 解析清单位置：env 覆盖（trim 非空、每次现读 —— 照 boot.ts 环境覆盖先例）优先，
 * 缺省落在 `<repoRoot>/scripts/repo-split/manifest.json`。
 */
export function resolveRepoOwnershipManifestPath(
  repoRoot: string,
  env: Record<string, string | undefined> = process.env
): string {
  const override = env[REPO_OWNERSHIP_MANIFEST_ENV]?.trim();
  if (override) return override;
  return `${repoRoot.replace(/\/+$/u, '')}/scripts/repo-split/manifest.json`;
}

/**
 * 读拆仓归属清单（唯一事实源 scripts/repo-split/manifest.json）。
 *
 * @param repoRoot 仓库根（绝对路径）；清单按 `resolveRepoOwnershipManifestPath` 定位。
 * @param reader 可注入的读取实现（缺省真 fs）。
 * @param env 环境变量源（缺省 process.env；测试注入）。
 * @returns 判别联合：ok = 带 path → ownership 映射；否则如实分档（fail-open 的依据）。
 */
export function loadRepoOwnershipManifest(
  repoRoot: string,
  reader: OwnershipManifestReader = defaultManifestReader,
  env: Record<string, string | undefined> = process.env
): RepoOwnershipManifest {
  const filePath = resolveRepoOwnershipManifestPath(repoRoot, env);
  const probe = reader(filePath);
  if (probe.status === 2) return { kind: 'missing', filePath, reason: '文件不存在' };
  if (probe.status !== 0 || probe.content === null) {
    return { kind: 'unreadable', filePath, reason: '文件读取失败（权限或 IO 错误）' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(probe.content);
  } catch (error) {
    return {
      kind: 'unreadable',
      filePath,
      reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'invalid', filePath, reason: '顶层不是对象' };
  }
  const files = (parsed as RepoSplitManifestShape).files;
  if (!Array.isArray(files)) return { kind: 'invalid', filePath, reason: '缺少 files 数组' };
  if (files.length === 0) return { kind: 'invalid', filePath, reason: 'files 数组为空' };
  const entries = new Map<string, RepoOwnership>();
  for (const entry of files) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { kind: 'invalid', filePath, reason: 'files 含非对象条目' };
    }
    const { path, ownership } = entry as ManifestFileEntry;
    if (typeof path !== 'string' || path.length === 0 || typeof ownership !== 'string') {
      return { kind: 'invalid', filePath, reason: '条目缺少 path/ownership 字符串' };
    }
    if (!(REPO_OWNERSHIP_VALUES as readonly string[]).includes(ownership)) {
      return { kind: 'invalid', filePath, reason: `未知归属词：${ownership}` };
    }
    const known = entries.get(path);
    if (known !== undefined && known !== ownership) {
      return { kind: 'invalid', filePath, reason: `同路径双归属：${path}` };
    }
    entries.set(path, ownership as RepoOwnership);
  }
  return { kind: 'ok', entries, filePath };
}

/**
 * 写范围条目归一（与合同归一同一把尺的最小面）：去尾斜杠、`/**` 折叠成目录前缀。
 * 只做形状折叠，不判合法性（绝对路径 / `..` 的裁决权在路径合法性门，那里先跑）。
 */
function normalizeScopeEntry(raw: string): string {
  let value = raw.trim();
  if (value.endsWith('/**')) value = value.slice(0, -3);
  return value.replace(/\/+$/u, '');
}

/** 前缀盖住：条目等于目标，或目标是条目的路径段后继（`src/a` 盖住 `src/a/b`，不盖住 `src/ab`）。 */
function scopePrefixCovers(prefix: string, target: string): boolean {
  return prefix === target || target.startsWith(`${prefix}/`);
}

/**
 * 归属判定纯函数：逐条「先精确命中、再算前缀覆盖面」。
 *
 * why 不按前缀**推断**归属：src/app、src/core 等目录跨归属（拆仓按文件语义切的），
 *   前缀只用来圈出清单里的既有文件，归属结论永远是逐文件事实的统计。
 *
 * @param paths 合同里声明的写范围路径（顺序保留、不去重 —— 报错按原样引用）。
 * @param manifest 清单读取结果；kind !== 'ok' ⇒ 判不了（fail-open 由调用方处置）。
 * @returns 判不了 ⇒ { ok:false, reason }；判得了 ⇒ 逐条结论（含 unlisted：两处皆空）。
 */
export function classifyPaths(
  paths: readonly string[],
  manifest: RepoOwnershipManifest
): { ok: false; reason: string } | { ok: true; results: readonly OwnershipClassEntry[] } {
  if (manifest.kind !== 'ok') return { ok: false, reason: manifest.reason };
  const allPaths = [...manifest.entries.keys()];
  const results = paths.map((rawPath) => {
    const normalized = normalizeScopeEntry(rawPath);
    const exactOwnership = manifest.entries.get(normalized) ?? null;
    const underCounts: Record<RepoOwnership, number> = { server: 0, 'stratix-world': 0, contracts: 0 };
    const examples: Record<RepoOwnership, string[]> = { server: [], 'stratix-world': [], contracts: [] };
    for (const filePath of allPaths) {
      if (!scopePrefixCovers(normalized, filePath)) continue;
      const ownership = manifest.entries.get(filePath);
      if (ownership === undefined) continue;
      underCounts[ownership] += 1;
      if (examples[ownership].length < 2) examples[ownership].push(filePath);
    }
    return { path: normalized, exactOwnership, underCounts, examples };
  });
  return { ok: true, results };
}

/** 交叉校验的输入（生效写范围 + target + 清单读取结果）。 */
export interface OwnershipValidationInput {
  readonly targetRepo: TargetRepo;
  /** 生效写范围（归一后的 allowedPaths —— 派单面在合同归一之后调本函数）。 */
  readonly allowedPaths: readonly string[];
  readonly manifest: RepoOwnershipManifest;
}

/** 交叉校验结论：checked=false = 清单判不了（fail-open 放行并留 reason）。 */
export type OwnershipValidation =
  | { ok: true; checked: true }
  | { ok: true; checked: false; reason: string }
  | {
      ok: false;
      checked: true;
      /** 越界的写范围条目（归一后）。 */
      path: string;
      /** 冲突的归属词（精确命中 = 该条归属；前缀面 = 纯其它归属的那一词）。 */
      ownership: RepoOwnership;
      /** 人读的违规说明（含仓归属 + 建议去向 —— 受理面报错的文案主体）。 */
      reason: string;
    };

/**
 * 交叉校验：合同写范围 vs target_repo 承接仓（判据见文件头「判定口径」）。
 *
 * 每条 allowedPath：
 *   - 精确命中清单 ⇒ 按那一词判：非本仓归属（world 单 / docs 单）或 world 归属（server 单）⇒ 违规；
 *   - 前缀覆盖到清单文件 ⇒ **纯其它归属**才违规（纯本仓 / 混合 / 全 unlisted ⇒ 放行）；
 *     **docs 单例外**（@since task_1798415991026_31）：清单盖住的任何归属都是代码面 ⇒ 纯与混合一律违规
 *     （文档线不承接任何代码，见文件头「docs 线」段）；
 *   - 全 unlisted ⇒ 放行（新文件面 / 文档面）。
 * 清单判不了 ⇒ fail-open（checked:false + reason）。
 */
export function validateOwnershipAgainstTarget(input: OwnershipValidationInput): OwnershipValidation {
  const { targetRepo, allowedPaths, manifest } = input;
  if (manifest.kind !== 'ok') {
    return { ok: true, checked: false, reason: `归属清单判不了（${manifest.kind}）：${manifest.reason}` };
  }
  const classified = classifyPaths(allowedPaths, manifest);
  if (!classified.ok) {
    return { ok: true, checked: false, reason: classified.reason };
  }
  const expectedOwnership = TARGET_REPO_OWNERSHIP[targetRepo];
  for (const entry of classified.results) {
    // 精确命中：那一词就是这条的归属事实（docs 单：清单里没有 docs 词 ⇒ 命中即违规）。
    if (entry.exactOwnership !== null) {
      const ownership = entry.exactOwnership;
      if (ownership === expectedOwnership) continue;
      return {
        ok: false,
        checked: true,
        path: entry.path,
        ownership,
        reason: formatOwnershipViolation(targetRepo, entry.path, ownership, [entry.path]),
      };
    }
    // 前缀覆盖面：只对「纯其它归属」判死（混合 = 迁移期两仓都要承接，不猜）。
    const others = (REPO_OWNERSHIP_VALUES as readonly RepoOwnership[]).filter(
      (ownership) => ownership !== expectedOwnership && entry.underCounts[ownership] > 0
    );
    const owns = (REPO_OWNERSHIP_VALUES as readonly RepoOwnership[]).filter(
      (ownership) => ownership === expectedOwnership && entry.underCounts[ownership] > 0
    );
    // docs 单（@since task_1798415991026_31）：清单盖住的**任何**归属都是代码面 ⇒ 纯与混合一律违规
    //   —— 「迁移期两仓都要承接」的宽口径只给代码线；文档分支上的代码改动永不并回主仓。
    const rejectsCovered = targetRepo === 'docs'
      ? others.length > 0
      : owns.length === 0 && others.length === 1;
    if (rejectsCovered) {
      const ownership = others[0];
      return {
        ok: false,
        checked: true,
        path: entry.path,
        ownership,
        reason: formatOwnershipViolation(targetRepo, entry.path, ownership, entry.examples[ownership]),
      };
    }
    // 混合 / 全 unlisted ⇒ 放行（不猜；交付门禁 G2 仍按合同逐文件判越界）。
  }
  return { ok: true, checked: true };
}

/**
 * 违规文案（受理面报错的主体 —— 验收口径：含**仓归属**与**建议去向**）。
 * 样例文件至多点两条（evidence 截断防报错膨胀）。
 */
function formatOwnershipViolation(
  targetRepo: TargetRepo,
  entry: string,
  ownership: RepoOwnership,
  exampleFiles: readonly string[]
): string {
  const samples = exampleFiles.length > 0 ? `（如 ${exampleFiles.map((f) => `"${f}"`).join('、')}）` : '';
  const suggested = OWNERSHIP_TO_TARGET_REPO[ownership];
  if (targetRepo === 'docs') {
    return (
      `写范围「${entry}」按拆仓清单归属 ${ownership} 仓${samples}，是代码面；`
      + `这条单声明 target_repo=docs（${TARGET_REPO_LABELS.docs}）——`
      + '文档线只承接拆仓清单之外的文档面（如 docs/**），文档分支上的代码改动永不并回主仓。改派 '
      + `target_repo=${suggested}，或把该路径（含其子路径）移出写范围。`
    );
  }
  if (targetRepo === 'world') {
    return (
      `写范围「${entry}」按拆仓清单归属 ${ownership} 仓${samples}，不是 ${WORLD_OWNERSHIP}；`
      + `这条单声明 target_repo=world（${TARGET_REPO_LABELS.world}）——`
      + '落错仓的改动永不并回。改派 '
      + `target_repo=${suggested}，或把该路径（含其子路径）移出写范围。`
    );
  }
  return (
    `写范围「${entry}」按拆仓清单归属 ${ownership} 仓${samples}；`
    + `这条单声明 target_repo=server（${TARGET_REPO_LABELS.server}）——`
    + '拆仓后主仓不再承接这些文件。改派 '
    + `target_repo=${suggested}（worktree 会物化在 world 仓），或把该路径（含其子路径）移出写范围。`
  );
}

/** 清单读取结果的一句话描述（受理面留痕/日志用）。 */
export function describeRepoOwnershipManifest(manifest: RepoOwnershipManifest): string {
  if (manifest.kind === 'ok') {
    return `归属清单已载入（${manifest.entries.size} 条 · ${manifest.filePath}）`;
  }
  return `归属清单判不了（${manifest.kind}）：${manifest.reason}（${manifest.filePath}）`;
}
