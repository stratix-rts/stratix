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
 *   1. 不碰 G2 交付审计（@stratix-rts/task-engine 的 auditTaskWriteScope）—— 它的裁决口径逐字不变；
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
 *   写范围自洽预检共用这一份，抄两份必然漂移（口径与 @stratix-rts/task-engine 的
 *   matchesPathPrefix 同一把尺：那边在合同归一里把尾缀 dir/** 展开成 dir，
 *   这边在判定里认同一形态 —— 两层同效）。
 *
 * 尾缀 glob（@since task_1797458489606_9 · mission_1797458123890_10）：写范围条目以
 *   `/**` 或 `**` 结尾（含裸 `**`）⇔ 等价其去掉尾缀后的裸目录前缀（目录递归语义）——
 *   `reports/**` 覆盖 `reports/weak-model/x.md`（2026-12-17 真实误拒样例的正面）；
 *   其余通配形态（`reports/*`、中间 `**`、`*.md` 等）保持字面 —— 仅支持尾缀 /**，
 *   其余按字面（宁少支持、不静默错配；契约口径见 docs/MCP-SPEC.md §2.2）。
 *
 * goalPrompt 交付语境段扩源（@since task_1798146312907_33 · mission_1798056964308_44 R2）：
 *   事故三案（直接引用不必重推）：① m8 R1（task_1798039897456_25）SPEC 根因文件
 *   （src/app/services）不在 allowedPaths ⇒ worker 空等 30 分钟零回执、只交定位报告零代码；
 *   ② cbg R3（task_1798047484380_9）SPEC 写 scripts/repo-split 目录而 allowedPaths 只点名单文件
 *   ⇒ 完整交付被判 write_scope_violation、靠验尸收割；③ 池均衡 R1（task_1798051473178_18）
 *   SPEC 含 unit-balance-pinned-only.test.ts 而 brief.deliverables 漏列 ⇒ 整轮报废。
 *   根因：派单预检只扫 brief.deliverables（task.ts 的 assign 入口），SPEC（goalPrompt）与 brief
 *   漂移时拦不住 ⇒ 交付完成才死。
 *   口径（判据仍只有这一份，见文件末「goalPrompt 交付语境段扩源」节）：
 *     ① 提取边界 = 只从 goalPrompt 的**交付语境段**（标题命中交付族）提取；无此段 ⇒ 不拦；
 *     ② 排除口径 = 验证 / 门禁命令段 + 验证命令行 + 命令参数位 ⇒ 读面，不判写落点；
 *     ③ 与 allowedPaths 的关系 + 与 brief.deliverables 的同步面 ⇒ 两道拒派，均点名。
 *   既有分档口径（读 / 写、占位归口、单星字面、forbidden 优先）一字未动。
 */

/**
 * 路径字面量 token（保守识别）：必须是 repo-relative 形态且至少含一层斜杠。
 * 与 scripts/stratix-dispatch.py 的同名正则同款（跨语言同口径 —— 同一份合同两层看到同一批 token）。
 */
export const DELIVERABLE_PATH_TOKEN =
  /(?<![A-Za-z0-9_.@/-])([A-Za-z0-9_.@][A-Za-z0-9_.@/-]*\/[A-Za-z0-9_.@/-]+)/g;

/**
 * 通配残段守卫（@since task_1798577569358_3 · mission_1798575544564_13）：
 * 候选起锚处的前一个字符是 glob 元字符（* 或 ?）**且**再往前紧贴 ASCII 字母/数字/下划线
 * ⇒ 该候选是**通配词元内部断出的残段**（`package*.json/vendor/` 里从 `.json` 起锚的
 * `.json/vendor/`），不是真路径 —— 提取了就是幻影 token（实证 mission_1798572022726_45
 * 三连：①合同归一拒「package*.json」②预检拒「未被 allowedPaths 覆盖：「.json/vendor/」」
 * ③交付点验假缺项「缺 1/4」）。
 *
 * why 再往前那一位要是 ASCII 字母/数字：强调记号（`*reports/x.md*`）的前字符虽是 *，
 * 但再往前是空白/标点/行首 —— 那是真路径，照常提取；只有「字词直接粘着星号」的
 * `package*.json` 形态才是通配断点（宁少提取、不误杀真落点）。
 *
 * why 不把 * 请进字符类：字符类收 * 会把真 glob（`vendor/**`）整段提出来，而本分词面
 * **不支持 glob 形态**（docs/MCP-SPEC.md §2.2：仅尾缀 /** 折叠，那是 allowedPaths
 * 授权面的写法，不属于 deliverables 散文分词）—— 通配词元残段一律不提。
 *
 * why 不是放宽校验：真非法通配符（`package*.json` 进写范围合同）由合同归一层
 * （@stratix-rts/task-engine 的 normalizeTaskDeliveryContract）照旧拒收，判据一字不动；
 * 这道守卫只管「散文分词不产幻影」—— 残段不是路径，不提取 ≠ 放行。
 */
function followsWildcardMetacharacter(text: string, index: number): boolean {
  if (index <= 0) return false;
  const previous = text[index - 1];
  if (previous !== '*' && previous !== '?') return false;
  if (index - 2 < 0) return false;
  return /[A-Za-z0-9_]/.test(text[index - 2]);
}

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
    // 通配残段守卫：前字符是 * / ? ⇒ glob 残段（package*.json/task_<id>.md ⇒ .json/task_<id>.md），
    // 不是真路径 —— 不提取（幻影 token 成因同上，占位形态同样适用）。
    if (followsWildcardMetacharacter(text, match.index ?? 0)) continue;
    if (!isRecognizablePlaceholderPath(candidate)) continue;
    if (!placeholderLooksLikePath(candidate)) continue;
    const index = match.index ?? 0;
    placeholderSpans.push([index, index + candidate.length]);
    out.push({ path: candidate, index });
  }
  for (const match of text.matchAll(DELIVERABLE_PATH_TOKEN)) {
    const candidate = match[1];
    const index = match.index ?? 0;
    // 通配残段守卫：前字符是 * / ? ⇒ glob 残段，不提取（幻影 token 的直接成因，
    // mission_1798572022726_45 逐字复现：package*.json/vendor/ 曾产出 .json/vendor/）。
    if (followsWildcardMetacharacter(text, index)) continue;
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

/** 一行路径的意图分档结果。 */
interface LinePathIntents {
  readonly writePaths: readonly string[];
  readonly readPaths: readonly string[];
}

/**
 * 普通行的读 / 写意图分档（**唯一**一份实现 —— brief.deliverables 与 goalPrompt 两条链路共用）。
 *
 * includeCommandInvocationsAsRead = false（**brief.deliverables 那条链**）：
 *   与旧口径逐字一致（显式标记三分支，既有钉一字未动）。
 *
 * includeCommandInvocationsAsRead = true（**goalPrompt 那条链**）：在显式标记之上多两档**按位置**的读面 ——
 *   ① 命令**参数位**：某命令调用（npx jest / npm run / tsc …）之后的**第一个**路径 token，
 *      且其间无显式标记 ⇒ 读面（被命令读的对象不是写落点）；
 *   ② 验证**旗标值位**：`--verification-command` / `verificationCommands` 旗标之后的路径
 *      ⇒ 读面（旗标里那条命令读的是被验证对象）。
 *   why 按位置而不是整行丢：整行丢会把**同行**的真交付落点一起丢（漏判）；
 *   按位置丢则只有旗标/命令**覆盖到的那几个 token**降级，同行其它落点照旧判写。
 *   why 命令词要限定「命令位 + 右邻空白」：`src/npm-runner.ts` 这种**路径内部**的 npm
 *   曾被当成命令词 ⇒ 整行降级成读面（违反「认不出就当写」，漏判真落点）。
 */
function classifyOrdinaryLine(line: string, includeCommandInvocationsAsRead: boolean): LinePathIntents {
  const markers = findIntentMarkers(line);
  const hasWrite = markers.some((marker) => marker.kind === 'write');
  const hasRead = markers.some((marker) => marker.kind === 'read');
  const candidates = extractPathCandidates(line);
  const commandPositions = includeCommandInvocationsAsRead ? findCommandInvocationPositions(line) : [];
  const flagPositions = includeCommandInvocationsAsRead ? findVerificationFlagPositions(line) : [];
  const writePaths: string[] = [];
  const readPaths: string[] = [];

  /** 这个候选是不是「命令参数位 / 旗标值位」（⇒ 读面）。 */
  const isPositionalRead = (candidateIndex: number): boolean => {
    // ② 旗标值位：旗标之后、且其间无显式标记 ⇒ 读面。
    for (const flagIndex of flagPositions) {
      if (flagIndex >= candidateIndex) break;
      const explicitBetween = markers.some(
        (marker) => marker.index > flagIndex && marker.index < candidateIndex,
      );
      if (!explicitBetween) return true;
    }
    // ① 命令参数位：该命令之后的**第一个**候选路径，且其间无显式标记 ⇒ 读面。
    for (const commandIndex of commandPositions) {
      if (commandIndex >= candidateIndex) break;
      const first = candidates.find((item) => item.index > commandIndex);
      if (!first || first.index !== candidateIndex) continue;
      const explicitBetween = markers.some(
        (marker) => marker.index > commandIndex && marker.index < candidateIndex,
      );
      if (!explicitBetween) return true;
    }
    return false;
  };

  for (const candidate of candidates) {
    if (includeCommandInvocationsAsRead && isPositionalRead(candidate.index)) {
      readPaths.push(candidate.path);
      continue;
    }
    if (hasWrite) {
      let before: IntentMarker | undefined;
      for (const marker of markers) {
        if (marker.index >= candidate.index) break;
        before = marker;
      }
      if (before && before.kind === 'read') {
        readPaths.push(candidate.path);
      } else {
        writePaths.push(candidate.path);
      }
      continue;
    }
    if (hasRead) {
      readPaths.push(candidate.path);
      continue;
    }
    writePaths.push(candidate.path);
  }
  return { writePaths, readPaths };
}

/** 一行里全部命令调用的位置（命令词起点；限定命令位 + 右邻空白 —— 见 COMMAND_INVOCATION_PATTERN）。 */
function findCommandInvocationPositions(line: string): number[] {
  const positions: number[] = [];
  for (const match of line.matchAll(COMMAND_INVOCATION_PATTERN)) {
    positions.push((match.index ?? 0) + (match[1]?.length ?? 0));
  }
  return positions;
}

/** 一行里全部验证旗标（--verification-command / verificationCommands …）的位置。 */
function findVerificationFlagPositions(line: string): number[] {
  const positions: number[] = [];
  for (const marker of VERIFICATION_COMMAND_LINE_MARKERS) {
    let from = 0;
    for (;;) {
      const at = line.indexOf(marker, from);
      if (at < 0) break;
      positions.push(at);
      from = at + marker.length;
    }
  }
  return positions.sort((left, right) => left - right);
}

/**
 * 把 deliverables 文本拆成写语义与读语义两摞路径字面量。
 *
 * why 是纯函数：预检（拒不拒）与工具回执（分档明细）读同一份判定 —— 两处各写一套必然漂移。
 */
export function splitDeliverablePaths(
  deliverables: unknown,
  options: { readonly commandInvocationsAsRead?: boolean } = {},
): DeliverableScopeSplit {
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

    // 普通行：按行内标记定意图（命令调用形态那档只在 goalPrompt 链路上生效）。
    const classified = classifyOrdinaryLine(line, options.commandInvocationsAsRead === true);
    for (const candidate of classified.writePaths) {
      push(write, seenWrite, candidate);
    }
    for (const candidate of classified.readPaths) {
      push(read, seenRead, candidate);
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
/* =============================================================================
 * goalPrompt 交付语境段扩源（@since task_1798146312907_33 · mission_1798056964308_44 R2）
 *
 * why 需要这一层：派单预检此前**只扫 brief.deliverables**（task.ts 的 assign 入口），
 *   SPEC（goalPrompt = assign 的 prompt 入参）与 brief 漂移时拦不住 ——
 *   m8 R1 / cbg R3 / 池均衡 R1 三案全是「派得出去、交不回来」：
 *   交付完成才被判 write_scope_violation ⇒ 整轮报废（编组连坐 cancelled）。
 *
 * 判定口径（三件事，各自独立、互不吞）：
 *   ① **交付语境段提取**：从 goalPrompt 的「交付语境段」提取路径 token，
 *      复用既有 extractDeliverablePaths 与读 / 写意图分档（同一把尺，不另造一套）。
 *   ② **验证 / 门禁命令排除**（误杀高危）：验证命令段、验证旗标行、命令参数位上的路径
 *      —— 那是**读面**（跑命令读的是被验证对象），不得判成未覆盖的写路径。
 *   ③ **漏列检测**：goalPrompt 交付语境段的写语义路径而 brief.deliverables 漏列 ⇒
 *      同样拒派并点名差异（防 cbg 类「目录 vs 名单文件」漂移）。
 *
 * 边界（不做的事）：
 *   1. brief.deliverables 那条链的既有口径一字不改（读 / 写分档、占位归口、单星字面、
 *      forbidden 优先全部逐字不变；命令参数位那档**只**在本链生效）；
 *   2. 不碰 G2 交付审计（@stratix-rts/task-engine 的 auditTaskWriteScope）裁决口径；
 *   3. 不并写范围 —— 读面路径永远不是写授权。
 * ========================================================================== */

/**
 * 交付语境段的标题关键词（中文）—— 标题命中即该段是「交付语境段」。
 *
 * why 列得全（复核实证的漏检面）：复合标题（"## 交付说明" / "## 交付要求" / "## 交付内容" /
 *   "## 交付格式" / "## 交付细则" / "## 产物说明"）原先命中不了 —— 关键词后须是分隔符，
 *   而复合标题的尾巴是汉字 ⇒ 整段漏检（真落点抽不出来 ⇒ 预检失效）。
 *   词表补齐 ⇒ 复合标题命中；分隔符规则保留（其余形态仍不算命中 —— 保守优先）。
 */
const DELIVERY_SECTION_TITLE_KEYWORDS: readonly string[] = [
  '交付',
  '交付物',
  '交付物清单',
  '交付清单',
  '交付范围',
  '交付说明',
  '交付要求',
  '交付内容',
  '交付格式',
  '交付细则',
  '产物',
  '产物说明',
  '产出',
  '验收物',
  '验收标准',
  '验收',
];

/** 交付语境段的标题关键词（英文）。 */
const DELIVERY_SECTION_TITLE_EN_KEYWORDS: readonly string[] = [
  'deliverable',
  'deliverables',
  'acceptance',
  'acceptance criteria',
];

/**
 * 验证 / 门禁命令段的标题关键词 —— 命中即该段内的路径是**读面**（命令读的被验证对象）。
 *
 * why 优先于交付族：同段既说交付又说验证命令时按验证段处理（宁少判、勿误杀）。
 */
const VERIFICATION_SECTION_TITLE_KEYWORDS: readonly string[] = [
  '验证命令',
  '验收命令',
  '门禁命令',
  'verification command',
  'verification commands',
  'acceptance command',
  'acceptance commands',
  'gate command',
  'gate commands',
];

/**
 * 验证 / 门禁命令的**行内**标记 —— 命中行的路径按读面处理（跑的命令读的是被验证对象）。
 *
 * 形态：--verification-command 旗标行、verificationCommands 键行。
 */
const VERIFICATION_COMMAND_LINE_MARKERS: readonly string[] = [
  '--verification-command',
  '--verification-commands',
  'verificationCommands',
  'verification_commands',
  'verificationCommand',
];

/**
 * 命令调用形态（命令词）—— 参数位上的路径是**读面**（被命令读的对象）。
 *
 * why 单列这一档：SPEC 的验收命令常写成 npx jest src/foo.test.ts --silent，
 *   那个 test 文件**不是** worker 的交付落点（只是被验证对象）——
 *   判成写路径 ⇒ 误杀（高危：会把一批正常合同判死）。
 *   词表刻意保守（不含 go / make 这类散文常见词）—— 宁可少降一档，不误伤真落点。
 */
const COMMAND_INVOCATION_PATTERN =
  /(^|[\s`'"（(【])(?:npx|npm|yarn|pnpm|node|jest|vitest|tsc|eslint|prettier|pytest|python3?|bash|sh|cargo)(?=[\s:：=＝(]|$)[^\n]*/g;

/** 标题行（Markdown ATX 标题）：## 交付 / ### deliverables / ## 验证命令。 */
const HEADING_LINE_PATTERN = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

/**
 * 标题归一：去掉括注与尾部标点（"## acceptance（worker 侧自验）" ⇒ "acceptance"）。
 *
 * why 连带剥收尾括号：只剥开括号会留下孤立的收尾括号（"acceptance）"）——
 *   残留符号会让关键词匹配失配（关键字后面跟的不是分隔符）⇒ 整段认不出来 ⇒ 漏检。
 *   实证（自查探针）："## acceptance（worker 侧自验）" 曾整段抽不出路径。
 */
function normalizeHeadingTitle(title: string): string {
  return title
    // 圆括号注解整块去掉（"## acceptance（worker 侧自验）" ⇒ "acceptance"）。
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[（(][^）)]*$/, '')
    // 方括号**保留内容**（"## 【交付】" ⇒ "交付"；整块剥掉会掏空标题 ⇒ 段认不出来）。
    .replace(/【([^】]*)】/g, '$1')
    .replace(/\[([^\]]*)\]/g, '$1')
    .replace(/[：:、,，.。\-–—_]+$/, '')
    .trim();
}

/** 关键词后允许出现的分隔符（其余形态不算命中 —— 保守优先）。 */
const TITLE_KEYWORD_DELIMITERS = ' \t:：、,，;；/／\\-–—=＝·｜|＞>+）)】]';

/** 标题是否命中某关键词（开头命中 + 其后是分隔符或标题结束）。 */
function headingMatchesKeyword(title: string, keyword: string): boolean {
  const normalized = title.toLowerCase();
  const target = keyword.toLowerCase();
  if (!normalized.startsWith(target)) return false;
  const rest = normalized.slice(target.length);
  if (rest.length === 0) return true;
  return TITLE_KEYWORD_DELIMITERS.includes(rest[0]);
}

/** 标题是否命中任一关键词（中文表 + 英文表）。 */
function headingMatchesAny(title: string, keywords: readonly string[]): boolean {
  return keywords.some((keyword) => headingMatchesKeyword(title, keyword));
}

/**
 * 一段标题是不是「验证 / 门禁命令段」（读面）。
 *
 * why 优先于交付族：同段既说交付又说验证命令时按验证段处理（宁少判、勿误杀）。
 */
function isVerificationSectionTitle(title: string): boolean {
  const normalized = normalizeHeadingTitle(title);
  return headingMatchesAny(normalized, VERIFICATION_SECTION_TITLE_KEYWORDS);
}

/** 一段标题是不是「交付语境段」（写落点清单）。 */
function isDeliverySectionTitle(title: string): boolean {
  const normalized = normalizeHeadingTitle(title);
  if (headingMatchesAny(normalized, VERIFICATION_SECTION_TITLE_KEYWORDS)) return false;
  return (
    headingMatchesAny(normalized, DELIVERY_SECTION_TITLE_KEYWORDS)
    || headingMatchesAny(normalized, DELIVERY_SECTION_TITLE_EN_KEYWORDS)
  );
}

/** goalPrompt 交付语境段的**路径分档**（读 / 写两摞）。 */
export function splitGoalPromptDeliveryPaths(goalPrompt: unknown): DeliverableScopeSplit {
  if (typeof goalPrompt !== 'string') return { writePaths: [], readPaths: [] };
  const write: string[] = [];
  const read: string[] = [];
  const seenWrite = new Set<string>();
  const seenRead = new Set<string>();
  const push = (bucket: string[], seen: Set<string>, path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    bucket.push(path);
  };

  const lines = goalPrompt.split('\n');
  const deliveryLines: string[] = [];
  // 标题栈：{level, kind}；kind = delivery | verification | neutral。
  const stack: Array<{ level: number; kind: 'delivery' | 'verification' | 'neutral' }> = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');

    const heading = HEADING_LINE_PATTERN.exec(line);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2];
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({
        level,
        kind: isVerificationSectionTitle(title)
          ? 'verification'
          : isDeliverySectionTitle(title)
            ? 'delivery'
            : 'neutral',
      });
      continue;
    }

    // 归属判定：从最内层往外找**第一个**有身份的段（交付 / 验证）。
    //   内层是中性段（"### 只动这些文件"）⇒ 看它所属的外层段（"## 交付" ⇒ 仍属交付语境）。
    let owner: 'delivery' | 'verification' | null = null;
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const kind = stack[index].kind;
      if (kind === 'neutral') continue;
      owner = kind;
      break;
    }
    if (owner !== 'delivery') continue;

    // 旗标行（--verification-command / verificationCommands）**不整行丢** ——
    //   旗标覆盖到的路径在分档层按位置降级成读面（同行真交付落点照旧判写 ⇒ 不漏判）。
    deliveryLines.push(line);
  }

  // 段内仍走**既有**分档（splitDeliverablePaths：读Paths 段 / 围栏块 / 行内标记全复用）——
  //   只多开一档「命令调用形态算读标记」（本链独有；brief.deliverables 那条链一字未动）。
  const scope = splitDeliverablePaths(deliveryLines.join('\n'), { commandInvocationsAsRead: true });
  for (const path of scope.writePaths) {
    push(write, seenWrite, path);
  }
  for (const path of scope.readPaths) {
    push(read, seenRead, path);
  }

  return { writePaths: write, readPaths: read };
}

/**
 * goalPrompt 交付语境段里**未被 allowedPaths 覆盖**的写语义路径。
 *
 * why 复用 findUncoveredWritePaths：覆盖判定（路径段前缀 + 尾缀 glob 折叠 + 占位归口）
 *   必须是同一把尺 —— 两处各判一次必然漂移。
 */
export function findUncoveredGoalPromptPaths(
  goalPrompt: unknown,
  allowedPaths: readonly string[],
): string[] {
  return findUncoveredWritePaths(splitGoalPromptDeliveryPaths(goalPrompt), allowedPaths);
}

/**
 * goalPrompt 交付语境段的写语义路径而 brief.deliverables 漏列的那些（防 cbg 类漂移）。
 *
 * 口径：brief.deliverables 的**写语义**路径里找不到覆盖 goalPrompt 那条写语义路径的条目 ⇒ 漏列。
 *   - 目录形态：brief 写 scripts/repo-split/（目录）⇒ 覆盖其下文件（路径段前缀口径）；
 *   - 名单文件形态：brief 只点 scripts/repo-split/a.py 而 goalPrompt 要整个目录
 *     ⇒ **判漏列**（这正是 cbg R3 的形态：目录 vs 名单文件）；
 *   - 读语义路径不算「已交付」（读面不是写授权）。
 */
export function findDeliverablesMissingFromBrief(
  goalPrompt: unknown,
  briefDeliverables: unknown,
): string[] {
  const goalScope = splitGoalPromptDeliveryPaths(goalPrompt);
  if (goalScope.writePaths.length === 0) return [];
  const briefWrite = splitDeliverablePaths(briefDeliverables).writePaths;
  const missing: string[] = [];
  for (const candidate of goalScope.writePaths) {
    const covered = briefWrite.some((entry) => briefEntryCoversCandidate(entry, candidate));
    if (!covered) missing.push(candidate);
  }
  return missing;
}

/**
 * brief 的一条交付条目**是否覆盖** goalPrompt 的那条写语义路径。
 *
 * 口径（与写范围覆盖判定同一把尺，另加占位归口）：
 *   - 普通条目：路径段前缀（brief 写目录 ⇒ 覆盖其下文件；brief 写同一文件 ⇒ 覆盖）；
 *   - 占位条目（reports/weak-model/task_<id>.md）：按**已知目录前缀**归口比
 *     （占位文件名两两不同也算同一目录 ⇒ 不算漏列 —— 否则每次派单都误杀）。
 *   - 反向不算覆盖：goalPrompt 要整个目录而 brief 只点名单文件（cbg R3 形态）⇒ 判漏列。
 */
function briefEntryCoversCandidate(entry: string, candidate: string): boolean {
  const normalizedEntry = entry.replace(/\/+$/, '');
  const normalizedCandidate = candidate.replace(/\/+$/, '');
  const candidateIsPlaceholder = isPlaceholderPath(normalizedCandidate);
  const entryIsPlaceholder = isPlaceholderPath(normalizedEntry);
  // 占位候选：按**已知目录前缀**归口（与 findUncoveredWritePaths 的占位口径同一把尺）。
  //   解析不出已知目录前缀（占位段在首段）⇒ 判不了 ⇒ **fail-open**（算覆盖，不判漏列）——
  //   与既有链同向；判成漏列 ⇒ 冤杀一份合法合同（复核实证）。
  const candidatePrefix = candidateIsPlaceholder
    ? placeholderDirectoryPrefix(normalizedCandidate)
    : normalizedCandidate;
  if (candidatePrefix === null) return true;
  const entryPrefix = entryIsPlaceholder
    ? placeholderDirectoryPrefix(normalizedEntry)
    : normalizedEntry;
  if (entryPrefix === null) return true;
  if (candidateIsPlaceholder) {
    // brief 条目覆盖候选的已知目录 ⇒ 算跟上。
    if (isPathPrefix(entryPrefix, candidatePrefix)) return true;
    // brief 条目落在**同一目录**之下（reports/weak-model/task_x.md vs 目录 reports/weak-model）⇒ 算跟上。
    const slash = entryPrefix.lastIndexOf('/');
    const entryDirectory = slash < 0 ? '' : entryPrefix.slice(0, slash + 1);
    return entryDirectory.length > 0 && isPathPrefix(candidatePrefix, entryDirectory);
  }
  // 普通候选：brief 条目须**覆盖**候选（路径段前缀，单向）——
  //   反向（候选是目录、条目是名单文件）不算覆盖 ⇒ 那正是 cbg R3 的漂移形态。
  return isPathPrefix(entryPrefix, candidatePrefix);
}

/** goalPrompt 交付语境段路径未被 allowedPaths 覆盖时的拒收文案。 */
export function formatGoalPromptScopeViolation(paths: readonly string[]): string {
  const entries = paths.map((path) => deliverableScopeEntryLabel(path)).join('、');
  return 'goalPrompt 交付语境段路径未被 allowedPaths 覆盖：' + entries + ' —— 本次不派单';
}

/** goalPrompt 交付语境段路径未在 brief.deliverables 列出时的拒收文案。 */
export function formatDeliverablesBriefMismatch(paths: readonly string[]): string {
  const entries = paths.map((path) => deliverableScopeEntryLabel(path)).join('、');
  return 'goalPrompt 交付语境段路径未在 brief.deliverables 列出：' + entries + ' —— 本次不派单';
}
