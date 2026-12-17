/**
 * 文件职责：派单预检的**读 / 写意图区分** —— 把 brief.deliverables 文本里的路径字面量
 *   分成「写语义交付物」与「读语义参考路径」两摞，供预检分别记账。
 *
 * 事故形态（2026-12-16 09:2x 两连拒，mission_1797384301306_34）：编组任务的 brief / SPEC
 *   只让 worker「读」仓库规程文档当术语参考（"术语按 docs/UBIQUITOUS-LANGUAGE.md"、
 *   "先读 reports/perf/baseline-2026-12-16.md 全文再动手"），预检却把文本里的路径字面量
 *   **一律**当写范围授权 ⇒ 报「路径未被 allowedPaths 覆盖」零副作用拒派，
 *   逼父会话把 SPEC 里所有非 allowed 路径字面量删掉才派得出去（可读性受损）。
 *
 * why 分两摞而不是只留一摞：写范围合同（allowedPaths）只管**写**；「先读 / 参考 / 术语按 / 遵循」
 *   这些路径是**读**语义 —— 判成写授权是冤杀。但也不能反手把它们塞进 allowedPaths
 *   （那等于凭空给一份写授权）—— 读路径与写范围**分开记账**：读路径只被记成「读过哪些参考」，
 *   G2 交付审计（auditTaskWriteScope）的裁决口径一个字不动。
 *
 * 判定口径（认不出就当写 —— 保守优先）：
 *   ① 显式 readPaths 段（`readPaths:` / `read_paths:` / `只读路径:`，或 ```readPaths 围栏块）
 *      —— 段内路径一律读语义；
 *   ② 行内读语义标记（先读 / 只读 / 仅读 / 通读 / 阅读 / 查阅 / 参考 / 参照 / 术语按 / 遵循 /
 *      依照 / 比照）：该行**只有**读标记 ⇒ 行内路径全算读；该行同时有写标记
 *      （交付 / 产出 / 写 / 落地 / 生成 / 输出 / 新建 / 修改 / 删除 / 追加 / 提交 / 发布 …）
 *      ⇒ 按「路径前面最后一个标记」定 —— 读标记 ⇒ 读语义、写标记 ⇒ 写语义；
 *   ③ 一行里没有任何标记 ⇒ 全算写（与旧口径逐字一致）。
 *
 * why 默认判写：这一层的作用是拦住真越界。认不出的情形宁可多拒一次，
 *   也不能把一条真越界的交付物放过去（旧口径就是拒 —— 放宽既有拒单场景是明令禁止的）。
 *
 * 边界（不做的事）：
 *   1. 不碰 G2 交付审计（@stratix/task-engine 的 auditTaskWriteScope）—— 它的裁决口径逐字不变；
 *   2. 不把读路径并进 allowedPaths —— 读路径永远不是写授权；
 *   3. 不改需求 / 验收两段的扫描口径 —— 预检仍然只判 deliverables（既有守卫逐字不变）。
 *
 * 占位形态路径（@since task_1797514271846_72 · mission_1797513983405_90）：
 *   brief.deliverables 里的**占位形态**路径（reports/weak-model/task_<id>.md）此前
 *   **识别不出** ⇒ fail-open 放行 ⇒ worker 照 brief 写出真实路径 ⇒ G2
 *   write_scope_violation ⇒ 任务 failed、编组 cancelled（整轮白跑约 18 分钟）。
 *   现在按**前缀目录归口校验**：取占位路径的已知目录前缀（第一个占位段之前的目录段），
 *   校验 allowedPaths 是否覆盖该前缀目录 —— 覆盖 ⇒ 放行；未覆盖 ⇒ 预检失败，报错点名
 *   「占位形态按前缀目录归口校验」并给出缺失目录；解析不出已知目录前缀 ⇒ 完全解析不了
 *   ⇒ fail-open 放行 + 警告（**不**收紧成一律拒派）。口径与 scripts/stratix-dispatch.py
 *   逐字对齐（跨层守卫：task-deliverable-scope-preflight.test.ts 的「两侧逐字同源」用例）。
 *
 * 顺带收着工具层的**路径段前缀判定**（isPathPrefix）—— 交付路径预检、续 WIP 预检与
 *   写范围自洽预检共用这一份，抄两份必然漂移（口径与 @stratix/task-engine 的
 *   matchesPathPrefix 同一把尺：那边在合同归一里把尾缀 dir/** 展开成 dir，
 *   这边在判定里认同一形态 —— 两层同效）。
 *
 * 尾缀 glob（@since task_1797458489606_9 · mission_1797458123890_10）：写范围条目以
 *   `/**` 或 `**` 结尾（含裸 `**`）⇔ 等价其去掉尾缀后的裸目录前缀（目录递归语义）——
 *   `reports/**` 覆盖 `reports/weak-model/x.md`（2026-12-17 真实误拒样例的正面）；
 *   其余通配形态（`reports/*`、中间 `**`、`*.md` 等）保持字面 —— 仅支持尾缀 /**，
 *   其余按字面（宁少支持、不静默错配；契约口径见 docs/MCP-SPEC.md §2.2）。
 */

/**
 * 路径字面量 token（保守识别）：必须是 repo-relative 形态且至少含一层斜杠。
 * 与 scripts/stratix-dispatch.py 的同名正则同款（跨语言同口径 —— 同一份合同两层看到同一批 token）。
 */
export const DELIVERABLE_PATH_TOKEN =
  /(?<![A-Za-z0-9_.@/-])([A-Za-z0-9_.@][A-Za-z0-9_.@/-]*\/[A-Za-z0-9_.@/-]+)/g;

/**
 * 占位形态路径 token（路径含 <…> 占位段，如 reports/weak-model/task_<id>.md）。
 *
 * 事故形态（task_1797504099445_16）：编组 brief.deliverables 写占位形态路径，
 *   合同 allowedPaths 未含该目录 ⇒ 预检对占位文件名**识别不出** ⇒ fail-open 放行 ⇒
 *   worker 照 brief 写出真实报告路径 ⇒ G2 write_scope_violation ⇒ 任务 failed、
 *   编组 cancelled，整轮白跑约 18 分钟。
 *
 * 判定口径（**占位形态按前缀目录归口校验**，与 scripts/stratix-dispatch.py 逐字对齐）：
 *   占位路径     = 含 <…> 占位段的路径 token；
 *   已知目录前缀 = **第一个占位段之前**的目录段 ——
 *                  reports/weak-model/task_<id>.md ⇒ reports/weak-model；
 *                  reports/<dir>/x.md             ⇒ reports；
 *                  task_<id>.md                   ⇒ 无（占位段在首段）；
 *   覆盖判定     = allowedPaths 覆盖该前缀目录 ⇒ 放行；未覆盖 ⇒ 预检失败，报错点名
 *                  「占位形态按前缀目录归口校验」并给出缺失目录；
 *   完全解析不了 = 解析不出已知目录前缀 ⇒ fail-open 放行 + 警告（不静默，
 *                  也不借机收紧成一律拒派）。
 */
export const DELIVERABLE_PLACEHOLDER_PATH_TOKEN =
  /(?<![A-Za-z0-9_.@/-])((?:[A-Za-z0-9_.@<>/-]*<[^<>\n]*>[A-Za-z0-9_.@<>/-]*))/g;

/** 占位段（<…>）的形态。 */
const PLACEHOLDER_SEGMENT_PATTERN = /<[^<>\n/]*>/;

/** 这个 token 是不是占位形态路径（含 <…> 占位段）。 */
export function isPlaceholderPath(path: string): boolean {
  return PLACEHOLDER_SEGMENT_PATTERN.test(path);
}

/**
 * 占位路径的**已知目录前缀**（第一个占位段之前的目录段）；没有则 null。
 *
 * reports/weak-model/task_<id>.md ⇒ reports/weak-model
 * reports/<dir>/x.md             ⇒ reports
 * task_<id>.md                   ⇒ null（占位段在首段 ⇒ 没有已知目录前缀）
 */
export function placeholderDirectoryPrefix(path: string): string | null {
  const segments = path.replace(/\/+$/, '').split('/');
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index].includes('<')) {
      const prefix = segments.slice(0, index).join('/');
      return prefix.length > 0 ? prefix : null;
    }
  }
  return null;
}

/**
 * 占位 token 像不像一条路径（含斜杠，或带扩展名的文件名）。
 *
 * why 要这道闸：散文里的「<your-id>」这类纯占位记号没有路径形态 ⇒ 不提取
 * （提取了也判不出目录前缀，只会变成噪声警告）。
 */
function placeholderLooksLikePath(candidate: string): boolean {
  if (candidate.includes('/')) return true;
  const basename = candidate.replace(/\/+$/, '').split('/').slice(-1)[0] ?? '';
  const dot = basename.lastIndexOf('.');
  return dot > 0 && dot < basename.length - 1;
}

/** 占位形态路径的形态校验（段不许是空 / . / .. / .git —— 与 isRecognizablePath 同尺）。 */
function isRecognizablePlaceholderPath(candidate: string): boolean {
  if (candidate.toLowerCase().includes('http')) return false;
  const segments = candidate.replace(/\/+$/, '').split('/');
  return !segments.some(
    (segment) => !segment || segment === '.' || segment === '..' || segment === '.git',
  );
}

/** 读语义标记（出现在路径**之前**才算该路径的读语义上下文）。 */
const READ_INTENT_MARKERS: readonly string[] = [
  '先读',
  '只读',
  '仅读',
  '通读',
  '阅读',
  '查阅',
  '参考',
  '参照',
  '术语按',
  '术语以',
  '遵循',
  '依照',
  '比照',
];

/** 写语义标记（出现在路径之前 ⇒ 该路径是写语义交付物）。 */
const WRITE_INTENT_MARKERS: readonly string[] = [
  '交付',
  '产出',
  '输出',
  '生成',
  '新建',
  '创建',
  '修改',
  '改动',
  '改写',
  '删除',
  '追加',
  '提交',
  '发布',
  '合入',
  '落地',
  '写入',
  '写',
];

/**
 * 显式 readPaths 段的段首键（大小写不敏感；中文别名只认「只读路径 / 读路径」两个，
 * 不认「允许读」这类散文说法 —— 散文里「允许」到处都有，拿它当段首会把背景叙述当清单）。
 */
const READ_PATHS_KEY_PATTERN =
  /^\s*(?:[-*+]\s+)?(?:readPaths|read_paths|只读路径|读路径)\s*[:：=＝]/i;

/** ```readPaths 围栏块的围栏行（开或闭）。 */
const READ_PATHS_FENCE_PATTERN = /^\s*```\s*([A-Za-z_][A-Za-z0-9_]*)?\s*$/;

/** 意图分档结果 —— 写语义与读语义两摞分开记账。 */
export interface DeliverableScopeSplit {
  /** 写语义交付物（要判 allowedPaths 覆盖的就是这一摞）。 */
  readonly writePaths: readonly string[];
  /** 读语义参考路径（只记账，不判写授权）。 */
  readonly readPaths: readonly string[];
}

/** 一条路径字面量及其在文本中的位置。 */
interface PathCandidate {
  readonly path: string;
  readonly index: number;
}

/**
 * 保守判一个 token 是不是「可落到具体路径」的条目（与旧口径逐字一致）：
 * 文件须带扩展名，目录须带尾斜杠；含 . / .. / .git 段的认不出。
 */
function isRecognizablePath(candidate: string): boolean {
  if (candidate.toLowerCase().includes('http')) return false;
  const directory = candidate.endsWith('/');
  const normalized = candidate.replace(/\/+$/, '');
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment === '.git')) {
    return false;
  }
  const basename = segments[segments.length - 1];
  const extensionAt = basename.lastIndexOf('.');
  if (!directory && (extensionAt <= 0 || extensionAt === basename.length - 1)) return false;
  return true;
}

/** 抽出一段文本里的全部路径字面量（保序，带位置）。 */
function extractPathCandidates(text: string): PathCandidate[] {
  const out: PathCandidate[] = [];
  // 占位形态路径（reports/weak-model/task_<id>.md）**也**提取 ——
  // 「识别不出即放行」正是 task_1797504099445_16 的盲区。
  const placeholderSpans: Array<[number, number]> = [];
  for (const match of text.matchAll(DELIVERABLE_PLACEHOLDER_PATH_TOKEN)) {
    const candidate = match[1];
    if (!isRecognizablePlaceholderPath(candidate)) continue;
    if (!placeholderLooksLikePath(candidate)) continue;
    const index = match.index ?? 0;
    placeholderSpans.push([index, index + candidate.length]);
    out.push({ path: candidate, index });
  }
  for (const match of text.matchAll(DELIVERABLE_PATH_TOKEN)) {
    const candidate = match[1];
    const index = match.index ?? 0;
    // 占位路径的**部分匹配**（reports/weak-model/task_）不重复计入 ——
    // 同一段文本只按占位形态判一次（否则同一个 token 被记两条）。
    if (placeholderSpans.some(([from, to]) => index >= from && index + candidate.length <= to)) {
      continue;
    }
    if (!isRecognizablePath(candidate)) continue;
    out.push({ path: candidate, index });
  }
  out.sort((left, right) => left.index - right.index);
  return out;
}

/** 行内标记（读 / 写）及其位置。 */
interface IntentMarker {
  readonly index: number;
  readonly kind: 'read' | 'write';
}

/** 扫一行里的全部意图标记（同一位置命中多个词时取更长的那个 —— "改写" 胜过 "写"）。 */
function findIntentMarkers(line: string): IntentMarker[] {
  const markers: IntentMarker[] = [];
  const collect = (word: string, kind: 'read' | 'write'): void => {
    let from = 0;
    for (;;) {
      const at = line.indexOf(word, from);
      if (at < 0) break;
      markers.push({ index: at, kind });
      from = at + word.length;
    }
  };
  for (const word of READ_INTENT_MARKERS) collect(word, 'read');
  for (const word of WRITE_INTENT_MARKERS) collect(word, 'write');
  // 同位置去重：留更长的词（"术语按" 胜过 "按"、"改写" 胜过 "写"）。
  const byIndex = new Map<number, IntentMarker>();
  for (const marker of markers) {
    const existing = byIndex.get(marker.index);
    if (!existing) {
      byIndex.set(marker.index, marker);
      continue;
    }
    const lengthOf = (candidate: IntentMarker): number => {
      const words = candidate.kind === 'read' ? READ_INTENT_MARKERS : WRITE_INTENT_MARKERS;
      const word = words.find((entry) => line.startsWith(entry, candidate.index));
      return word ? word.length : 0;
    };
    if (lengthOf(marker) > lengthOf(existing)) byIndex.set(marker.index, marker);
  }
  return [...byIndex.values()].sort((left, right) => left.index - right.index);
}

/**
 * 把 deliverables 文本拆成写语义与读语义两摞路径字面量。
 *
 * why 是纯函数：预检（拒不拒）与工具回执（分档明细）读同一份判定 —— 两处各写一套必然漂移。
 */
export function splitDeliverablePaths(deliverables: unknown): DeliverableScopeSplit {
  if (typeof deliverables !== 'string') return { writePaths: [], readPaths: [] };
  const write: string[] = [];
  const read: string[] = [];
  const seenWrite = new Set<string>();
  const seenRead = new Set<string>();
  const push = (bucket: string[], seen: Set<string>, path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    bucket.push(path);
  };

  const lines = deliverables.split('\n');
  let inReadPathsFence = false;
  let readPathsContinuation = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');

    // 围栏块：```readPaths … ``` 段内路径一律读语义；别的围栏按普通文本处理。
    const fence = READ_PATHS_FENCE_PATTERN.exec(line);
    if (fence) {
      if (inReadPathsFence) {
        inReadPathsFence = false;
        continue;
      }
      if (fence[1] && /^read_?paths$/i.test(fence[1])) {
        inReadPathsFence = true;
        continue;
      }
      continue;
    }
    if (inReadPathsFence) {
      for (const candidate of extractPathCandidates(line)) {
        push(read, seenRead, candidate.path);
      }
      continue;
    }

    // 显式 readPaths 段：段首行剩余部分 + 后续缩进续行。
    const key = READ_PATHS_KEY_PATTERN.exec(line);
    if (key) {
      for (const candidate of extractPathCandidates(line.slice(key[0].length))) {
        push(read, seenRead, candidate.path);
      }
      readPathsContinuation = true;
      continue;
    }
    if (readPathsContinuation) {
      if (line.trim().length === 0) {
        readPathsContinuation = false;
        continue;
      }
      if (/^\s/.test(line)) {
        for (const candidate of extractPathCandidates(line)) {
          push(read, seenRead, candidate.path);
        }
        continue;
      }
      readPathsContinuation = false;
    }

    // 普通行：按行内标记定意图。
    const markers = findIntentMarkers(line);
    const hasWrite = markers.some((marker) => marker.kind === 'write');
    const hasRead = markers.some((marker) => marker.kind === 'read');
    for (const candidate of extractPathCandidates(line)) {
      if (hasWrite) {
        let before: IntentMarker | undefined;
        for (const marker of markers) {
          if (marker.index >= candidate.index) break;
          before = marker;
        }
        if (before && before.kind === 'read') {
          push(read, seenRead, candidate.path);
        } else {
          push(write, seenWrite, candidate.path);
        }
        continue;
      }
      if (hasRead) {
        push(read, seenRead, candidate.path);
        continue;
      }
      push(write, seenWrite, candidate.path);
    }
  }

  return { writePaths: write, readPaths: read };
}

/**
 * 从结构化 deliverables 提取可保守识别的 repo-relative 文件与目录（旧口径：全部路径字面量）。
 *
 * why 保留这个「不分意图」的入口：脚本层（scripts/stratix-dispatch.py）与既有守卫用例
 *   用的就是这一摞；**预检**走的是分意图后的 findUncoveredDeliverables。
 */
export function extractDeliverablePaths(deliverables: unknown): string[] {
  if (typeof deliverables !== 'string') return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const candidate of extractPathCandidates(deliverables)) {
    if (seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    paths.push(candidate.path);
  }
  return paths;
}

/**
 * 尾缀 glob 折叠（@since task_1797458489606_9）：写范围条目以 `/**` 或 `**` 结尾
 * （含裸 `**`）时返回其去掉尾缀后的裸目录前缀；非尾缀 glob 返回 null（按字面参与判定）。
 *
 * why 只折这一种形态：`reports/*`、夹在段中间的 `**`、`*.md`、`re**ports` 等
 *   其余通配一律按字面 —— 宁少支持、不静默错配（不做完整 glob 引擎；
 *   契约口径见 docs/MCP-SPEC.md §2.2：仅支持尾缀 /**，其余按字面）。
 *   裸 `**` 折成空串 = 仓根前缀（判定层按全仓覆盖判；合同入参面仍由任务引擎归一
 *   拒收含 * 形态 —— 两层口径各自诚实，见 SPEC 同段）。
 */
function stripTrailingGlob(entry: string): string | null {
  if (entry === '**') return '';
  if (entry.endsWith('/**')) return entry.slice(0, -3);
  if (entry.endsWith('**')) {
    const base = entry.slice(0, -2);
    return base.endsWith('/') ? base.slice(0, -1) : base;
  }
  return null;
}

/**
 * 路径段前缀判定（与 task-engine 的 matchesPathPrefix 同一口径），并认写范围条目的
 * **尾缀 glob**（@since task_1797458489606_9）：prefix 以 `/**` 或 `**` 结尾（含裸 `**`）
 * ⇔ 等价其去掉尾缀后的裸目录前缀（目录递归语义）—— `reports/**` 覆盖
 * `reports/weak-model/x.md` 与 `reports/y.md`；裸 `**` = 仓根（覆盖任何 repo-relative 路径）。
 *
 * 其余通配形态（`reports/*`、中间 `**`、`*.md` 等）保持字面 —— 含 `*` 的字面 prefix
 * 覆盖不到任何真实路径（宁少支持、不静默错配；见 docs/MCP-SPEC.md §2.2 契约段）。
 *
 * why 按**路径段**比而不是裸字符串前缀：`src/a/b` 压住 `src/a/b/c`，
 *   但**不**压住 `src/a/bc` —— 后者是另一个目录，裸 startsWith 会把它误判成越界。
 * why 只折 prefix 不折 candidate：glob 是写范围合同（授权面）的写法，被覆盖的交付路径是具体文件。
 */
export function isPathPrefix(prefix: string, candidate: string): boolean {
  const base = stripTrailingGlob(prefix);
  if (base === null) return candidate === prefix || candidate.startsWith(prefix + '/');
  if (base.length === 0) return candidate.length > 0;
  return candidate === base || candidate.startsWith(base + '/');
}

/**
 * 返回未被 allowedPaths 路径段前缀覆盖的**写语义**交付物条目（保序去重）。
 * allowedPaths 条目支持尾缀 glob（isPathPrefix 折叠）：`dir/**` 与裸前缀 `dir` 同效。
 *
 * why 只判写语义那一摞：读语义路径不是写授权（判它 = 冤杀）；但它们**不被忽略** ——
 *   分档明细由调用方单独记账（见 stratix_task_assign 的 details.readDeliverables）。
 */
export function findUncoveredDeliverables(
  deliverables: unknown,
  allowedPaths: readonly string[],
): string[] {
  return findUncoveredWritePaths(splitDeliverablePaths(deliverables), allowedPaths);
}

/**
 * 同一份覆盖判定，但吃**已分档**的结果 —— 调用方已经算过分档时不必再算一遍
 * （分档 + 覆盖各算一次 = 两处口径漂移的入口）。
 */
export function findUncoveredWritePaths(
  split: DeliverableScopeSplit,
  allowedPaths: readonly string[],
): string[] {
  const normalizedAllowed = allowedPaths
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  return split.writePaths.filter((candidate) => {
    if (isPlaceholderPath(candidate)) {
      // 占位形态按**前缀目录归口校验**：判定对象是已知目录前缀，不是占位文件名。
      const prefix = placeholderDirectoryPrefix(candidate);
      // 解析不出已知目录前缀 ⇒ 完全解析不了 ⇒ fail-open（放行 + 警告，不拦）。
      if (prefix === null) return false;
      return !normalizedAllowed.some((allowed) => isPathPrefix(allowed, prefix));
    }
    const normalized = candidate.replace(/\/+$/, '');
    return !normalizedAllowed.some((allowed) => isPathPrefix(allowed, normalized));
  });
}

/**
 * 一条未覆盖交付路径的标签。
 *
 * 占位形态追加「占位形态按前缀目录归口校验」与缺失目录 —— 与
 * scripts/stratix-dispatch.py 的 deliverable_scope_entry_label **逐字同源**
 * （跨层守卫：task-deliverable-scope-preflight.test.ts 的「两侧逐字同源」用例
 * 逐字比对两层的输出）。
 */
export function deliverableScopeEntryLabel(path: string): string {
  if (isPlaceholderPath(path)) {
    const prefix = placeholderDirectoryPrefix(path);
    if (prefix) {
      return `「${path}」（占位形态按前缀目录归口校验：缺失目录「${prefix}」）`;
    }
  }
  return `「${path}」`;
}

/**
 * 交付物未覆盖的拒收文案（逐条点名）—— 与 scripts/stratix-dispatch.py 的
 * deliverable_scope_violation_message **逐字同源**。
 */
export function formatDeliverableScopeViolation(paths: readonly string[]): string {
  const entries = paths.map((path) => deliverableScopeEntryLabel(path)).join('、');
  return `brief.deliverables 交付路径未被 allowedPaths 覆盖：${entries} —— 本次不派单`;
}

/**
 * 占位路径解析不出已知目录前缀时的 fail-open 警告（与脚本层逐字同源）。
 *
 * why 单独一个出口：这类输入**判不了**（没有已知目录前缀可归口）⇒ 放行，
 * 但绝不静默 —— 调用方把警告打进 stderr / 工具回执。
 */
export function findPlaceholderScopeWarnings(deliverables: unknown): string[] {
  return splitDeliverablePaths(deliverables).writePaths
    .filter((path) => isPlaceholderPath(path) && placeholderDirectoryPrefix(path) === null)
    .map(
      (path) =>
        `交付物预检：占位路径「${path}」解析不出已知目录前缀`
        + '（占位形态按前缀目录归口校验判不了）—— 放行（fail-open）',
    );
}
