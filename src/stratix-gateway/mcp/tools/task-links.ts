/**
 * 文件职责：角色任务**外链回填**的持久化账本 —— `stratix_task_attach_link`
 *   （taskId + url + 可选 label，同 URL 幂等）的**唯一**落点。
 * 落点：`<dataDir>/task-links.json`（与 `mission-metadata.json` 同级的平铺文件）。
 *
 * why 单独成文件而不是塞进 tools/task.ts：账本有自己的口径（原子写、条数上限、按 updatedAt
 *   淘汰最旧、同 URL 幂等），读面（信封投影）与写面（回填工具）都要用它 —— 口径要有**一处**实现。
 *
 * why 落盘在 MCP 层：信封的真相（TaskResultEnvelope.links）定义在 @stratix-rts/task-engine，
 *   而把 links 折进**已交付**信封的改写面（task-artifacts / delivery-audit）不在本单写范围内
 *   （R1 情报：交付后任务常已回收工作区）。引擎零 IO（core 铁律）⇒ 与编组任务元数据、
 *   标签词表、双轨合成记录同一类**文件面**：core/引擎不认识文件，gateway 进程的地盘归 dataDir。
 *
 * 禁止事项：
 *   1. 在这里判任务相位 —— 相位裁决只在 core；本账本只存「任务 id → 外链清单」；
 *   2. 无界增长 —— 条数超上限按 updatedAt 淘汰最旧的（docs/PERFORMANCE_GUIDELINES.md）；
 *      单任务外链条数也有硬顶（LINKS_PER_TASK_LIMIT），防一条任务把广播体积撑爆；
 *   3. 编造合法性 —— URL 合法性判定只有一份（引擎的 normalizeTaskLinkUrl），这里不另写一套。
 *
 * @since task_1798285067365_129（演示 M1-C：信封 PR 字段 + attach-link 回填工具）。
 */

import * as fs from 'fs';
import * as path from 'path';
import { normalizeTaskLinkUrl } from '@stratix-rts/task-engine';

import { McpToolError } from '../envelope';
import { requireDataDir } from './mission-metadata-store';

/**
 * 结果读口端口（结构化最小面 —— 与 app/services 的 TaskResultService 同形）。
 * why 不直接 import app/services：mcp/tools 反向进货时要的是「够用的形状」，
 *   结构化类型让夹具与桩不必拖整个服务类型进来。
 */
export interface TaskResultServicePort {
  get(taskId: string): Promise<unknown>;
  list(filter: unknown): Promise<unknown>;
  wait(taskId: string, timeoutMs: number): Promise<{ readonly result: unknown; readonly timedOut: boolean } | null>;
  readonly aggregate?: (options?: { readonly limit?: number; readonly driver?: string }) => Promise<unknown>;
  readonly countTerminal?: () => Promise<number | null>;
}

/** 账本文件名（相对 dataDir）。 */
export const TASK_LINKS_FILENAME = 'task-links.json';

/** 全账本条数上限（每条 = 一条任务的外链清单；超限按 updatedAt 淘汰最旧的任务条目）。 */
export const MAX_TASK_LINK_ENTRIES = 512;

/** 单条任务的外链硬顶（演示面只读 pr 一个键，留余量给后续 issue / review 等外链）。 */
export const LINKS_PER_TASK_LIMIT = 8;

/** 单条外链 label 的码点上限（进审计与回执，有界字段纪律）。 */
export const TASK_LINK_LABEL_MAX_CODE_POINTS = 100;

/**
 * 一条外链（同 URL 幂等的去重键 = url 本身，trim 后逐字相等）。
 */
export interface TaskLinkEntry {
  /** 外链 URL（写入时已经 normalizeTaskLinkUrl 过 ⇒ 必为合法 http(s)，无空白）。 */
  readonly url: string;
  /** 可选人话标签（演示面目前不读它；留作 attach 时的上下文）。 */
  readonly label?: string;
  /** 首次回填时刻（毫秒时间戳）；读回坏行缺省可缺席（不是「时刻就是 0」的假象）。 */
  readonly attachedAt?: number;
}

/** 一条任务的外链清单条目。 */
export interface TaskLinkRecord {
  readonly taskId: string;
  readonly links: readonly TaskLinkEntry[];
  /** 最后一次写入时刻（毫秒时间戳）—— 淘汰最旧的按它排。 */
  readonly updatedAt: number;
}

/** 账本本体（文件内容）。 */
export interface TaskLinkLedger {
  readonly version: number;
  readonly savedAt: number;
  readonly tasks: Readonly<Record<string, TaskLinkRecord>>;
}

/** 空账本（文件不存在时用 —— 缺省即没回填过任何外链，不是「读到了空账本」的假象）。 */
export function emptyTaskLinkLedger(): TaskLinkLedger {
  return { version: 1, savedAt: 0, tasks: {} };
}

/** 账本路径（拼路径前 taskId 不参与 —— 键是 JSON 对象的键，不进路径）。 */
export function taskLinksPath(dataDir: string): string {
  return path.join(dataDir, TASK_LINKS_FILENAME);
}

/**
 * 读账本。文件不存在 = 空账本（缺省，不是错误）。
 * 坏文件 = 抛错（不降级成空账本：降级会把已回填的外链**静默丢掉**，调用方还以为回填过）。
 */
export function loadTaskLinkLedger(dataDir: string): TaskLinkLedger {
  const file = taskLinksPath(dataDir);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return emptyTaskLinkLedger();
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`账本文件不是合法 JSON：${file}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`账本文件结构不对（要对象）：${file}`);
  }
  const record = parsed as { tasks?: unknown; version?: unknown; savedAt?: unknown };
  if (typeof record.tasks !== 'object' || record.tasks === null || Array.isArray(record.tasks)) {
    throw new Error(`账本文件缺 tasks 段：${file}`);
  }
  const tasks: Record<string, TaskLinkRecord> = {};
  for (const [taskId, value] of Object.entries(record.tasks as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue;
    const entry = value as { links?: unknown };
    if (!Array.isArray(entry.links)) continue;
    const links: TaskLinkEntry[] = [];
    for (const link of entry.links) {
      if (typeof link !== 'object' || link === null) continue;
      const candidate = link as { url?: unknown; label?: unknown; attachedAt?: unknown };
      if (typeof candidate.url !== 'string') continue;
      // 读回时再过一次合法性：账本被外部改坏也不往外漏非法 URL（写入口径的镜像）。
      const url = normalizeTaskLinkUrl(candidate.url);
      if (!url) continue;
      links.push(toLedgerEntry(
        url,
        typeof candidate.attachedAt === 'number' ? candidate.attachedAt : Number.NaN,
        typeof candidate.label === 'string' ? candidate.label : undefined,
      ));
    }
    if (links.length === 0) continue;
    tasks[taskId] = {
      taskId,
      links,
      updatedAt: typeof (value as { updatedAt?: unknown }).updatedAt === 'number'
        ? (value as { updatedAt: number }).updatedAt
        : 0,
    };
  }
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
    tasks,
  };
}

/**
 * 把读回的一条外链归一成账本条目（可选键缺席 = 键缺席，不写 undefined 值 ——
 * JSON 序列化面上 undefined 键会消失，但显式写 undefined 会让 exactOptionalPropertyTypes 拒收）。
 */
function toLedgerEntry(
  url: string,
  attachedAt: number,
  label?: string,
): TaskLinkEntry {
  return {
    url,
    ...(typeof label === 'string' && label.trim() !== '' ? { label } : {}),
    ...(Number.isSafeInteger(attachedAt) ? { attachedAt } : {}),
  };
}

/**
 * 写账本（原子替换：同目录临时文件 + rename —— 与标签词表同一款口径）。
 * why 原子：读-算-写之间没有 await，半写坏文件会让整份账本读不出来。
 */
export function saveTaskLinkLedger(dataDir: string, ledger: TaskLinkLedger): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = taskLinksPath(dataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** label 码点数（代理对合一个码点 —— 与 proxy 拒收原因同一款口径）。 */
function countCodePoints(text: string): number {
  return [...text].length;
}

/**
 * 回填一条外链（**同 URL 幂等**：同一任务同一 URL 再挂一次 = 更新 label（给了的话）、
 * 原样保留首次 attachedAt，不追加重复条目）。
 *
 * 契约：
 *   - url 必须过 {@link normalizeTaskLinkUrl}（非 http(s)、空串 ⇒ invalid_arguments 拒收）；
 *   - 单任务外链超 {@link LINKS_PER_TASK_LIMIT} ⇒ invalid_arguments（上限是防线，不是静默截断）；
 *   - 全账本超 {@link MAX_TASK_LINK_ENTRIES} 时按 updatedAt 淘汰最旧的任务条目（有界纪律）；
 *   - 没接 dataDir 的宿主（stdio 等）= 无处落盘 ⇒ internal_error（绝不假装回填过）。
 *
 * @returns 落盘后的任务外链记录（工具据此回执幂等与否与最终清单）。
 */
export function attachTaskLink(
  dataDir: string,
  input: { readonly taskId: string; readonly url: string; readonly label?: string },
  now: number = Date.now(),
): TaskLinkRecord {
  const url = normalizeTaskLinkUrl(input.url);
  if (!url) {
    throw new McpToolError(
      'invalid_arguments',
      'url 必须是合法的 http(s) 链接（空串 / 纯空白 / 其它协议一律拒收）',
      { hint: '示例：https://github.com/stratix-rts/stratix/pull/233' },
    );
  }
  const label = input.label?.trim() ?? '';
  if (label.length > 0 && countCodePoints(label) > TASK_LINK_LABEL_MAX_CODE_POINTS) {
    throw new McpToolError(
      'invalid_arguments',
      `label 超过 ${TASK_LINK_LABEL_MAX_CODE_POINTS} 码点上限`,
      { hint: '一句话说清这条链接是什么（如：修复 PR）' },
    );
  }
  const ledger = loadTaskLinkLedger(dataDir);
  const previous = ledger.tasks[input.taskId];
  const existing = previous?.links.find((link) => link.url === url) ?? null;
  // 同 URL 幂等：条目在 ⇒ 只在显式给了 label 时更新它；attachedAt 保持首次回填时刻。
  const nextLinks: TaskLinkEntry[] = existing
    ? previous!.links.map((link) => (link.url === url && label !== ''
      ? { ...link, label }
      : link))
    : [...(previous?.links ?? []), { url, ...(label !== '' ? { label } : {}), attachedAt: now }];
  if (nextLinks.length > LINKS_PER_TASK_LIMIT) {
    throw new McpToolError(
      'invalid_arguments',
      `任务「${input.taskId}」的外链已达上限 ${LINKS_PER_TASK_LIMIT} 条（不再新增）`,
      { hint: '换一条还没挂过的 URL，或先清理不再需要的链接' },
    );
  }
  const merged: Record<string, TaskLinkRecord> = { ...ledger.tasks };
  merged[input.taskId] = {
    taskId: input.taskId,
    links: nextLinks,
    updatedAt: now,
  };
  // 全账本有界：超上限按 updatedAt 淘汰最旧的任务条目（刚写过的这条 updatedAt 最新，不会被淘汰）。
  const ids = Object.keys(merged);
  let kept = merged;
  if (ids.length > MAX_TASK_LINK_ENTRIES) {
    const ordered = ids.sort((a, b) => merged[b].updatedAt - merged[a].updatedAt);
    const survivors = new Set(ordered.slice(0, MAX_TASK_LINK_ENTRIES));
    kept = Object.fromEntries(Object.entries(merged).filter(([id]) => survivors.has(id)));
  }
  saveTaskLinkLedger(dataDir, { version: 1, savedAt: now, tasks: kept });
  return merged[input.taskId];
}

/** 读一条任务的外链记录（没有 = null，不是空清单的假象）。 */
export function readTaskLinks(dataDir: string, taskId: string): TaskLinkRecord | null {
  return loadTaskLinkLedger(dataDir).tasks[taskId] ?? null;
}

/**
 * 账本里某条任务的 **PR URL 投影**（组合根折叠用）。
 *
 * why 取「最早回填的一条」：回填工具的典型时序是交付一并回就挂 PR（第一条），
 *   之后才可能补 review / issue 等外链；演示战报卡的 PR 行要的是「这单交付在哪个 PR」。
 *   完整外链清单仍以账本与审计台账为准 —— 信封 links.pr 只是**演示读口**的最小投影。
 * 没有外链 = null（信封保持无 links 键 —— 旧信封形状逐字不变）。
 */
export function taskLinkPrUrlFromLedger(ledger: TaskLinkLedger, taskId: string): string | null {
  const first = ledger.tasks[taskId]?.links[0];
  return typeof first?.url === 'string' && first.url !== '' ? first.url : null;
}

/**
 * 宿主的数据目录（读面用窄接口 —— 只认 dataDir 一个键；与 mission-metadata-store 的
 * readDataDir 同口径。why 不直接 import：那边的 readDataDir 未导出，为读一个键去改
 * 别人的导出面不值当 —— 两份实现共 4 行，口径由测试钉住）。
 */
function readDataDir(host: unknown): string | undefined {
  if (typeof host !== 'object' || host === null) return undefined;
  const value = (host as { readonly dataDir?: unknown }).dataDir;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 工具面读账本：没接 dataDir ⇒ 空账本（缺省，不是错误）。账本坏了 ⇒ 如实报 internal_error。 */
export function readTaskLinkLedgerForHost(host: unknown): TaskLinkLedger {
  const dataDir = readDataDir(host);
  if (!dataDir) return emptyTaskLinkLedger();
  try {
    return loadTaskLinkLedger(dataDir);
  } catch (error) {
    throw new McpToolError(
      'internal_error',
      `任务外链账本读不出来：${error instanceof Error ? error.message : String(error)}`,
      { hint: '查 dataDir 下的 task-links.json；本次调用没有改动任何外链' },
    );
  }
}

/** 回填工具的 dataDir 闸（复用 mission-metadata-store 的同一把尺 —— 没有目录就如实报错）。 */
export function requireDataDirForTaskLinks(host: unknown): string {
  return requireDataDir(host);
}

/** 外链回填审计台账文件名（落在网关数据根下）。 */
export const TASK_LINK_AUDIT_FILE_NAME = 'task-links-audit.jsonl';

/** 台账滚动上限（行）—— 与 contract-mismatch-audit / delivery-merges-audit 同一纪律。 */
export const TASK_LINK_AUDIT_MAX_LINES = 500;

/**
 * 一行外链回填审计记录（谁、何时、往哪条任务挂了哪个链接）。
 *
 * `actor` = 调用方自称的 driver 标识（审计留痕，不构成信任）；`attachedNewLink` =
 * 本次是新增条目还是同 URL 幂等命中（幂等命中也留痕 —— 谁在什么时候重复确认过这条链接）。
 */
export interface TaskLinkAuditLine {
  readonly kind: 'task_link_attached';
  /** 何时（epoch 毫秒）。 */
  readonly at: number;
  /** 调用方 driver 标识（自称；缺省 = 端点缺省 driver）。 */
  readonly actor: string | null;
  /** 任务 id。 */
  readonly taskId: string;
  /** 本次回填的 URL。 */
  readonly url: string;
  /** 本次是否新增（false = 同 URL 幂等命中）。 */
  readonly attachedNewLink: boolean;
}

/**
 * 追加一行外链回填审计（append-only jsonl；超上限滚动丢最旧）。
 *
 * why 与账本同文件分开：账本存「现在有效的外链清单」（可淘汰、可幂等合并），
 *   审计存「历史动作流水」（append-only，谁何时干过什么）—— 两件事各有各的生命周期。
 * why 写失败不炸工具回执：审计降级为 console.warn（与 contract-mismatch-audit 同款），
 *   外链本身已落账本 —— 证据链缺一环要如实留痕，但不能让已成功的回填假装失败。
 */
export async function appendTaskLinkAudit(
  dataDir: string,
  line: TaskLinkAuditLine,
): Promise<void> {
  const target = path.join(dataDir, TASK_LINK_AUDIT_FILE_NAME);
  let existing = '';
  try {
    existing = await fs.readFileSync(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[task-links] 审计台账读不出来（留痕降级为日志）：${error instanceof Error ? error.message : String(error)}`);
      console.warn(`[task-links] ${JSON.stringify(line)}`);
      return;
    }
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > TASK_LINK_AUDIT_MAX_LINES
    ? next.slice(next.length - TASK_LINK_AUDIT_MAX_LINES)
    : next;
  try {
    if (kept.length === lines.length + 1) {
      // 没触发滚动：纯追加一行（常态路径 O(1) 写，不整档重写）。
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, `${JSON.stringify(line)}\n`, { encoding: 'utf8' });
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
  } catch (error) {
    console.warn(`[task-links] 审计台账写不进去（留痕降级为日志）：${error instanceof Error ? error.message : String(error)}`);
    console.warn(`[task-links] ${JSON.stringify(line)}`);
  }
}

/**
 * 读口投影装饰器（组合根专用，@since task_1798285067365_129 · 演示 M1-C）。
 *
 * what：把外链账本里的 PR URL 折进已交付任务的**已投影**结果信封（`links` 段，可选整键缺席）。
 *
 * why 装饰在这里而不是 task-result-node 的 `project()`：投影函数不在本单裁决出的写范围
 *   （granted_paths 无 src/app/services）⇒ 退一步在**组合根**包一层 ——
 *   service 信封类型继承引擎信封（Omit g2），`links` 键自动带出，服务层零类型改动；
 *   账本没挂的宿主（夹具 / 只读桩）原样透传，零行为变化 —— 同一款「装饰器退化为恒等」纪律。
 *
 * 边界：
 *   - 只折 `get` 与 `wait`（单条读口 —— REST GET /api/tasks/:id/result、stratix_task_result、
 *     stratix_task_wait 都走它们）；list/aggregate 是批量摘要面，不带 PR 行，不折；
 *   - 只对**已投影**的信封生效（信封里没有 taskId 字段 = 没投影出来 ⇒ 原样返回）；
 *   - 账本没这条任务的外链 ⇒ 原样返回（信封保持无 links 键，旧形状逐字不变）；
 *   - 读账本抛错（文件坏）⇒ 原样返回**不带** links：读口的职责是把投影出的信封如实送达，
 *     账本坏了不能把整条结果读口打死（审计台账与 console.warn 已经留痕）。
 */
export function decorateTaskResultServiceWithLinks<S extends TaskResultServicePort>(
  service: S,
  options: { readonly dataDir: string | null },
): S {
  if (!options.dataDir) return service;
  const readPrUrl = (taskId: string): string | null => {
    try {
      return taskLinkPrUrlFromLedger(loadTaskLinkLedger(options.dataDir as string), taskId);
    } catch {
      return null;
    }
  };
  const foldLinks = <T>(
    value: T,
    pickTaskId: (item: T) => string | null,
  ): T => {
    // 任务已消失/回收 ⇒ 读口如实回 null（task-result-node：record 查无 return null）——
    // 不许在 null 上找 taskId（那是 -32603 服务端崩溃，task_1798448674822_3）。
    if (value === null || value === undefined) return value;
    const taskId = pickTaskId(value);
    if (!taskId) return value;
    const prUrl = readPrUrl(taskId);
    if (!prUrl) return value;
    const envelope = value as { readonly links?: unknown };
    if (envelope.links !== undefined) return value;
    return { ...value, links: { pr: prUrl } };
  };
  const innerGet = service.get.bind(service);
  const innerWait = service.wait.bind(service);
  const innerList = service.list.bind(service);
  // 泛型保形：S 的读口面被逐成员转发 + get/wait/list 折 links。S 若有超出端口面的成员，
  // 由调用点保证其与信封读口无关（当前两个组合根的 S 恰为 TaskResultService 全面）。
  const decorated = {
    get: async (taskId: string) => foldLinks(await innerGet(taskId), (envelope) => (
      typeof (envelope as { taskId?: unknown }).taskId === 'string'
        ? (envelope as { taskId: string }).taskId
        : taskId
    )),
    list: async (filter: unknown) => {
      const page = (await innerList(filter)) as { readonly tasks?: readonly unknown[] };
      // 批量面也折（勋章脚注从批量视图数 PR 回填数）：整页只读一次账本，逐封按键查
      // （分页有界 ⇒ 体积有界，PERFORMANCE 纪律成立）。
      let ledger: TaskLinkLedger | null = null;
      try {
        ledger = loadTaskLinkLedger(options.dataDir as string);
      } catch {
        ledger = null;
      }
      if (!ledger) return page;
      const tasks = (page.tasks ?? []).map((envelope) => {
        // 页里也允许 null（信封恰好被清走的竞态）—— 原样跳过，不投影不折叠（同上不炸纪律）。
        if (envelope === null || envelope === undefined) return envelope;
        const taskId = typeof (envelope as { taskId?: unknown }).taskId === 'string'
          ? (envelope as { taskId: string }).taskId
          : null;
        if (!taskId) return envelope;
        const prUrl = taskLinkPrUrlFromLedger(ledger as TaskLinkLedger, taskId);
        if (!prUrl) return envelope;
        if ((envelope as { links?: unknown }).links !== undefined) return envelope;
        return { ...(envelope as Record<string, unknown>), links: { pr: prUrl } };
      });
      return { ...page, tasks };
    },
    wait: async (taskId: string, timeoutMs: number) => {
      const waited = await innerWait(taskId, timeoutMs);
      if (!waited) return waited;
      const folded = foldLinks(waited.result, (envelope) => (
        typeof (envelope as { taskId?: unknown }).taskId === 'string'
          ? (envelope as { taskId: string }).taskId
          : taskId
      ));
      if (folded === waited.result) return waited;
      return { ...waited, result: folded };
    },
    ...(service.aggregate ? { aggregate: service.aggregate.bind(service) } : {}),
    ...(service.countTerminal ? { countTerminal: service.countTerminal.bind(service) } : {}),
  };
  return decorated as unknown as S;
}
