/**
 * 文件职责：**交付血统判定的纯函数**（@since task_1797175679268_3）——
 *   输入一份「已完成任务的记录」（status=completed、headCommit ≠ baseCommit 才有判定资格），
 *   输出三态结论：merged（已并回）/ unmerged（未并回）/ unknown（判不了，不猜）。
 *   判据单源：`git merge-base --is-ancestor <head> <base>` 的退出码
 *   （0 = head 已是 base 的祖先 = 已并回；1 = 不是 = 未并回；其它 = 判不了）。
 *
 * 分层（与 src/core/mission/lineage.ts 同款纪律）：
 *   - 本文件 = 纯函数，零 IO：git 的事交给**可注入的探针**（DeliveryLineageProbe）；
 *   - app 层的 `createGitDeliveryLineageProbe`（task-service.ts，禁改参照）是它的一件实现，
 *     但那份探针只对着 `origin/master` 判（固定基线），本模块把基线显式收进入参
 *     —— 任务记录的 `workspace.baseCommit` 才是这次交付自己的基线；
 *   - Node 侧（gateway 组合根）另有一件可注入 runner 的实现，见 src/app/services/delivery-lineage-node.ts。
 *
 * 禁止事项：
 *   1. 在本文件跑 git / spawn / 读文件 —— 零 IO（core 铁律）；
 *   2. 把 unknown 说成 merged / unmerged —— 探针抛错、超时、基线或提交不可达，一律 unknown；
 *      为什么不猜：把 unknown 报成 unmerged 会催人去合并一份其实已经并回的交付；
 *      报成 merged 会让人以为安全而漏掉一份悬空的交付 —— 两边都是误报，宁可如实说判不了；
 *   3. 改任何状态机、新增状态词 —— 本模块只读判定：不写 store、不发命令、不合并、不 push。
 */

/** 血统判定三态（unknown = 判不了：探针抛错 / 超时 / 基线或提交不可达 —— 不猜）。 */
export type DeliveryLineageVerdict = 'merged' | 'unmerged' | 'unknown';

/**
 * 可注入的血统探针：问「head 是否已是 base 的祖先（已并回）」。
 *
 * @param head 要判的交付提交（任务工作区分支的末端提交）。
 * @param base 基线提交（交付时任务分支的起点，通常 = origin/master 在交付那刻的指向）。
 * @returns true = 已并回；false = 未并回；null = 判不了（探针失败 / 超时 / 引用不可达）。
 *
 * 约定：探针**只读** —— 不许 checkout / merge / push / 改引用；实现可以把「已并回」的正结论
 * 缓存住（master 只往前走 ⇒ 正结论单调有效），但「未并回」不许缓存（父会话合并后结论会翻）。
 */
export type DeliveryLineageProbe = (head: string, base: string) => boolean | null;

/**
 * 进入判定的资格门槛（@since task_1797175679268_3）：一份**已完成任务**的记录要同时满足
 *   ① status === 'completed'；② headCommit 与 baseCommit 都是**可判定的非空提交指称**
 *   （非空白、不是 null、也不是字面量 "null" —— 信封在没记下提交时会把字段落成字符串 "null"）；
 *   ③ head ≠ base（相等 = 分支从基线起没长过任何提交，没有「并没并回」可言）。
 * 不满足 ⇒ 这份记录**没有判定资格**：既不进判定、也不算 unknown —— unknown 只属于「有资格但判不了」。
 */
export interface DeliveryLineageSubject {
  /** 任务状态；只有 completed 有判定资格。 */
  readonly status: string;
  /** 交付提交（工作区分支末端）；不可判定 ⇒ 无资格。 */
  readonly headCommit: string | null;
  /** 基线提交；不可判定 ⇒ 无资格。 */
  readonly baseCommit: string | null;
}

/**
 * 信封里「没记下提交」的落法：字段存在但值是字符串 "null"。
 * （packages/task-engine 的 TaskResultWorkspace 语义：headCommit: string | null；
 *   JSON 往返或旧信封会把空值落成字面量 "null" —— 两种都当「没有」。）
 */
const NULL_COMMIT = 'null';

/** 提交指称可判定：非空白、非 null、非字面量 "null"。 */
function isUsableCommit(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== NULL_COMMIT;
}

/**
 * 一份已完成的任务记录有没有判定资格（见 DeliveryLineageSubject 的三条门槛）。
 * 探针与判定函数共用这道门：调用方可以用它先筛一遍再喂 probeDeliveryLineage。
 */
export function hasDeliveryLineageSubject(subject: DeliveryLineageSubject): boolean {
  if (subject.status !== 'completed') return false;
  if (!isUsableCommit(subject.headCommit) || !isUsableCommit(subject.baseCommit)) return false;
  // 分支从基线起没长过任何提交：head 就是 base，没有「并没并回」可言。
  return subject.headCommit.trim() !== subject.baseCommit.trim();
}

/**
 * 判一份已完成交付并没并回（三态，纯函数）。
 *
 * 口径：
 *   - **无资格**（status 不是 completed / 提交指称不可用 / head === base，判据见
 *     {@link hasDeliveryLineageSubject}）⇒ unknown：三态返回里没有「不合格」这一档，
 *     调用方应当先用资格筛把无资格的记录挡在外面；漏筛的到这里按 unknown 落地，不猜。
 *   - **有资格**：探针 true ⇒ merged；false ⇒ unmerged；null（探针自己判不了）⇒ unknown；
 *   - 探针**抛错**（git 不在 / 仓不可读 / 实现自己的意外）⇒ unknown —— 不让一个探针的崩
 *     把整份读口掀翻，也不把它冒充成「未并回」。
 */
export function probeDeliveryLineage(subject: DeliveryLineageSubject, probe: DeliveryLineageProbe): DeliveryLineageVerdict {
  if (!hasDeliveryLineageSubject(subject)) return 'unknown';
  try {
    const merged = probe(subject.headCommit as string, subject.baseCommit as string);
    if (merged === true) return 'merged';
    if (merged === false) return 'unmerged';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * **failed 交付**的判定资格（@since task_1797854573942_16）——
 *   failed 任务也可能**留下交付快照**（工作区分支长出过提交）：典型形态是「门禁全绿后死在
 *   写交付报告步」（真机 m35）。那笔交付一样是**悬空的交付**，父会话要么并回、要么废弃 ——
 *   与 completed 交付同一把尺，只是资格门槛的 status 那一项不同。
 *
 * 口径与 {@link hasDeliveryLineageSubject} 同款，只有一处不同：status 认 `failed`
 *   （`cancelled` 也算 —— 取消的挂载任务若已落快照，同样是悬空交付）。
 *
 * why 不放宽提交指称那两道门：不可判定的 head/base 与 head === base 都不是交付
 *   （后者 = 分支从基线起没长过任何提交，没有「并没并回」可言）。
 */
export function hasFailedDeliveryLineageSubject(subject: DeliveryLineageSubject): boolean {
  if (subject.status !== 'failed' && subject.status !== 'cancelled') return false;
  if (!isUsableCommit(subject.headCommit) || !isUsableCommit(subject.baseCommit)) return false;
  return subject.headCommit.trim() !== subject.baseCommit.trim();
}

/**
 * 判一份 failed 交付并没并回（三态，纯函数）—— 与 {@link probeDeliveryLineage} 同款口径，
 *   只把资格门换成 {@link hasFailedDeliveryLineageSubject}。
 *
 * why 单独一份而不是给 {@link probeDeliveryLineage} 加参数：既有两处消费面（completed 交付
 *   的清单扫描）一个字不动；failed 交付是新维度，判据只有这一份。
 */
export function probeFailedDeliveryLineage(subject: DeliveryLineageSubject, probe: DeliveryLineageProbe): DeliveryLineageVerdict {
  if (!hasFailedDeliveryLineageSubject(subject)) return 'unknown';
  try {
    const merged = probe(subject.headCommit as string, subject.baseCommit as string);
    if (merged === true) return 'merged';
    if (merged === false) return 'unmerged';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
