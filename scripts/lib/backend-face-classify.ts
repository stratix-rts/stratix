/**
 * 文件职责：面树自检「未知文件」的**纯判定分型**（mission_1798002913055_2 · R2 返修）。
 *
 * 背景（2026-12-23 拒启事故）：isolate-replay-check 自动补跑 sync-dev-fallback 把
 *   stratix-world planet-bundle 物化进主仓 `src/world/planet-bundle/**`（gitignored 未跟踪），
 *   而 `scripts/repo-split/manifest.json`（拆仓归属台账）未收录 ⇒ backend-face 面树自检把
 *   「合法物化副本」和「真源码漂移」一视同仁判死 ⇒ `npm run build:backend` 拒启网关。
 *
 * 分型口径（不可变判定，调用方不得二次放宽）：
 *   - `materializedCopies`：候选路径命中 `dev-fallback-manifest.json` 的物化目标路径
 *     ⇒ **豁免充分条件**。why 充分：物化清单由 sync-dev-fallback.mjs 维护（来源路径 +
 *     来源 blob sha + 物化摘要），副本本身 gitignored 未跟踪 ⇒「清单对账命中」即证明
 *     该文件是物化行为自己写下的副本，不是人手写进面树的新源码；
 *   - `unknownDrift`：其余候选 ⇒ 维持现行判死（归属未知 ⇒ 先补 manifest）。
 *     含防御分支：候选若已在 manifest 收录集合里（调用方过滤失效）⇒ 按漂移判死，
 *     宁可误红不可漏放（豁免只认物化清单这一条路）。
 *
 * 纯函数、零 I/O：读 `dev-fallback-manifest.json` / `manifest.json` 是调用方的事
 *   （backend-face.mjs 接线处），本模块只做集合对账，便于单测两型全覆盖。
 * why 放 scripts/lib/*.ts 并保持**可擦除类型**（无 enum / namespace / 参数属性）：
 *   backend-face.mjs 是 .mjs，经 node 23.11 类型剥离直 import（同 isolation-replay-plan.ts
 *   被 isolate-replay-check.mjs import 的先例），类型剥离不支持 TS 转译级语法。
 */

/** dev-fallback-manifest.json 的一条物化条目（目标路径 → 来源路径）。 */
export interface DevFallbackMaterializedEntry {
  /** 副本在本仓的物化目标路径（仓库相对，正斜杠）。 */
  target: string;
  /** 对端仓（stratix-world）的来源路径；清单旧条目可能缺 ⇒ 允许 null。 */
  source: string | null;
}

export interface BackendFaceClassifyInput {
  /**
   * 候选未知文件路径列表（仓库相对、正斜杠）——调用方从面树自检里筛出的
   * 「盘面存在 ∧ manifest 未收录」集合。
   */
  candidatePaths: readonly string[];
  /**
   * `manifest.json` 的收录路径集合（仓库相对）。用途：防御调用方过滤失效——
   * 已收录的候选不该出现在这里，出现即按漂移判死（保守侧）。
   */
  manifestPaths: ReadonlySet<string>;
  /** 物化条目映射：目标路径（仓库相对）→ 来源路径（允许 null）。 */
  materializedTargets: ReadonlyMap<string, string>;
}

export interface BackendFaceClassifyResult {
  /** 物化副本（清单对账命中）⇒ 调用方输出可审计豁免行，不判死。 */
  materializedCopies: string[];
  /** 真源码漂移（其余）⇒ 调用方维持现行判死 +「先补 manifest」指引。 */
  unknownDrift: string[];
}

/**
 * 把候选未知文件分成两型：物化副本（豁免）vs 源码漂移（判死）。
 * 两型输出均按字典序排序（豁免清单要进报告，顺序必须可复现）。
 */
export function classifyUnknownFiles(input: BackendFaceClassifyInput): BackendFaceClassifyResult {
  const materializedCopies: string[] = [];
  const unknownDrift: string[] = [];
  for (const candidate of input.candidatePaths) {
    // 防御分支：调用方该先把 manifest 已收录的筛掉；漏筛 ⇒ 按漂移判死（保守侧）。
    if (input.manifestPaths.has(candidate)) {
      unknownDrift.push(candidate);
      continue;
    }
    if (input.materializedTargets.has(candidate)) materializedCopies.push(candidate);
    else unknownDrift.push(candidate);
  }
  materializedCopies.sort();
  unknownDrift.sort();
  return { materializedCopies, unknownDrift };
}

/**
 * world 归属件的**显式允许清单**条目（dist 产物路径 → 理由）。
 *
 * 口径（★ R6 · task_1798047484380_9）：
 *   - 允许清单是「人做的决策」⇒ 逐条点名，不做全局跳过；
 *   - 点名粒度 = **模块**（.js + .d.ts + 两个 .map 同生命周期 ⇒ 点一个即点整族，
 *     不会出现「.js 留、.d.ts 被剪」的半拉子）；
 *   - 清单缺失 / 损坏 ⇒ **零豁免**（判死口径不放宽）。
 */
export interface WorldAllowlistEntry {
  /** 被点名的 dist 产物路径（仓库相对，正斜杠）；推荐写模块的 .js 主产物。 */
  dist: string;
  /** 为什么这个 world 件必须留在 backend 产物面（可审计，缺失按空串处理）。 */
  reason?: string | null;
}

/**
 * dist 产物路径 → 模块主干名。
 * 口径同 face-prune.mjs 的 moduleStem 对「产物族」的展开：
 *   x.js / x.d.ts / x.js.map / x.d.ts.map ⇒ 同一个模块 x。
 */
export function worldArtifactStem(distPath: string): string {
  for (const suffix of ['.d.ts.map', '.js.map', '.d.ts', '.js']) {
    if (distPath.endsWith(suffix)) return distPath.slice(0, -suffix.length);
  }
  return distPath;
}

/**
 * 从已 JSON.parse 的允许清单对象构建「模块主干名 → 理由」映射。
 * 纯函数、零 I/O（读文件是调用方的事）：形状口径只有本模块一处出处。
 * 损坏条目逐条跳过（缺 dist / dist 非字符串 / 条目非对象）⇒ 宁可少豁免也不误豁免。
 */
export function buildWorldAllowlistMap(parsed: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (parsed === null || typeof parsed !== 'object') return map;
  const entries = (parsed as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return map;
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const dist = (entry as { dist?: unknown }).dist;
    if (typeof dist !== 'string' || dist.length === 0) continue;
    const reason = (entry as { reason?: unknown }).reason;
    map.set(
      worldArtifactStem(dist),
      typeof reason === 'string' ? reason : '',
    );
  }
  return map;
}

/**
 * 从 `dev-fallback-manifest.json` 解析结果（已 JSON.parse 的对象）构建目标路径映射。
 * 放在本模块（而不是调用方）是为了让「清单条目 → target 映射」的形状口径只有一个出处。
 * 清单形状：{ schemaVersion, files: [{ path, source, sourceBlob, ... }] }；
 * 容错：files 非数组 / 条目缺 path ⇒ 跳过该条（清单损坏时宁可无豁免也不误豁免）。
 */
export function buildMaterializedTargetMap(
  manifest: unknown,
): Map<string, string | null> {
  const targets = new Map<string, string | null>();
  if (manifest === null || typeof manifest !== 'object') return targets;
  const files = (manifest as { files?: unknown }).files;
  if (!Array.isArray(files)) return targets;
  for (const entry of files) {
    if (entry === null || typeof entry !== 'object') continue;
    const path = (entry as { path?: unknown }).path;
    if (typeof path !== 'string' || path.length === 0) continue;
    const source = (entry as { source?: unknown }).source;
    targets.set(path, typeof source === 'string' ? source : null);
  }
  return targets;
}
