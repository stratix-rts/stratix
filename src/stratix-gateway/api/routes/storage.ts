/**
 * 文件职责：**storage 读 API**（前后端分离 A3 / task_079）—— service 侧 SQLite 的**只读**门面。
 *   拓扑（docs/SERVICE-SPLIT-PLAN.md §2 目标拓扑 / 铁律 6）：SQLite 只由 service 进程打开写，
 *   其余进程（Electron 壳 / 浏览器 / 外部 client）经 HTTP 读 —— 本文件就是那条路的 HTTP 段。
 * 输入：service 侧的读取口（ServiceStorage 的读半边；缺省 = 端口未附着）。
 * 输出：六条 GET 路由（挂载点 /api/storage）：
 *   ① GET /api/storage/tasks/:id/output —— 任务输出全文（character_tasks.output）。
 *   ② GET /api/storage/chat/:characterId —— 某角色的对话历史（分页：limit + beforeId 游标）。
 *   ③ GET /api/storage/tasks/:characterId —— 某角色的任务列表（窗口 limit，缺省 20；可选 instanceId 过滤）。
 *   ④ GET /api/storage/task-stats —— 按角色×状态聚合的任务统计。
 *   ⑤ GET /api/storage/exp-events/:characterId —— 某角色 sinceMs 之后的经验事件。
 *   ⑥ GET /api/storage/growth-overview —— 全场活跃度聚合。
 *
 * ============ 读侧切 API（前后端分离 B 轨收尾 / task_159_01）============
 * why ③④⑤⑥ 放在本文件（而不是另起一个文件）：本文件的头纪律就是「**本文件只读**」——
 *   读写分文件是 task_158 的纪律（写路由另立 storage-write-routes.ts），读路由反过来：
 *   同为读面，凑在一个文件里才看得出「service 侧一共有哪些读口」。
 * 这四条对应 Electron main 里被切走前的四条 IPC 读通道（game:loadTasks / game:taskStats /
 *   game:loadExpEvents / game:growthOverview）—— 渲染层改读这里之后，
 *   「写归 service、读归 service」才真正闭合（此前写归 service、读归 Electron ⇒ A 库写、B 库读）。
 * 校验口径沿用既有 IPC 读通道（同一纪律，外部输入不可信）：
 *   characterId —— 非空、非空白、长度 ≤ 200，否则 400；
 *   limit       —— 缺省 20（与 game:loadTasks 同口径），窗口收紧到 [1, 100]；
 *                 **非数一律 400**（不静默回落缺省值 —— 那是「换个语义继续跑」）；
 *   instanceId  —— 只取非空字符串；缺省 / 空串 / 其它形状 = 不按副本过滤；
 *   sinceMs     —— 缺省 0（读该角色全部经验事件），非数一律 400。
 * 禁止事项：
 *   1. 在这里写库 —— 本文件**只读**。写入一律走 service 侧的存储件（service/storage.ts）；
 *   2. 在这里造第二条数据源 —— 每一行都从库里现读（不缓存、不预聚合）；
 *   3. 编造数据 —— 库里没有就是没有（output 为 null / messages 为空数组），不返回假内容；
 *   4. 端口缺席时假装正常 —— 端口不在就 503 + 如实说明「存储未附着」（铁律 ④：绝不假装成功）。
 *
 * 分页口径（与 chat-history-dao 的窗口查询一致）：
 *   limit 缺省 50（抽屉窗口口径），窗口收紧到 [1, 200]；
 *   beforeId 缺省 = 最近 limit 条；给了 = 该游标**之前**的 limit 条（向前翻页）；
 *   游标不是正整数（0 / 负数 / 非数字）→ 400（如实报错，不悄悄换个语义继续跑）。
 *
 * @since v3.42（task_079 / service-split A3）。
 */

import { Router, type Request, type Response } from 'express';

import type { PersistedChatMessage } from '../../../app/services/persistence/chat-history-dao';
import type { PersistedActivityRow, PersistedExpEvent } from '../../../app/services/persistence/exp-event-dao';
import type { InstanceReadOptions } from '../../../app/services/persistence/instance-scope';
import type { PersistedTaskRecord, PersistedTaskStatRow } from '../../../app/services/persistence/task-record-dao';

/**
 * 读口（service 侧存储件的读半边）。
 * why 只声明读的那几个方法：写口不进本文件的类型面 —— 类型即契约，
 *   一个「什么都能做」的端口会诱使后来者在只读路由里写库。
 */
export interface StorageReadPort {
  /** 任务输出全文；库里没有返回 null。 */
  readonly readTaskOutput: (taskId: string) => string | null;
  /** 某角色最近 limit 条对话（时间正序）。 */
  readonly loadChatMessages: (characterId: string, limit?: number) => PersistedChatMessage[];
  /** 某角色 beforeId 之前的 limit 条对话（向前翻页；时间正序）。 */
  readonly loadEarlierChatMessages: (
    characterId: string,
    beforeId: number,
    limit?: number
  ) => PersistedChatMessage[];
  /** 某角色最近 limit 条任务（时间正序；可选按副本过滤）。 */
  readonly loadTasks: (
    characterId: string,
    limit?: number,
    options?: InstanceReadOptions
  ) => PersistedTaskRecord[];
  /** 按角色×状态聚合的任务统计（task_159_01）。 */
  readonly loadTaskStats: () => PersistedTaskStatRow[];
  /** 某角色 sinceMs 之后的经验事件（时间正序；task_159_01）。 */
  readonly loadExpEvents: (characterId: string, sinceMs: number) => PersistedExpEvent[];
  /** 全场活跃度聚合（task_159_01）。 */
  readonly loadGrowthOverview: () => PersistedActivityRow[];
}

/** 对话历史窗口的缺省条数（与抽屉的 CHAT_HISTORY_LOAD_LIMIT 同口径）。 */
export const STORAGE_CHAT_PAGE_LIMIT = 50;
/** 对话历史窗口的硬上限（不信任外部传入的任意值 —— 与 IPC 校验层同一纪律）。 */
const MAX_CHAT_PAGE_LIMIT = 200;
/** 角色 id 长度上限（与存储件的守卫同口径）。 */
const MAX_CHARACTER_ID_LEN = 200;
/** 任务列表窗口的缺省条数（与 game:loadTasks 的 038 队列可见性口径一致）。 */
export const STORAGE_TASK_WINDOW_LIMIT = 20;
/** 任务列表窗口的硬上限（与 game:loadTasks 同口径：收紧到 [1, 100]）。 */
const MAX_TASK_WINDOW_LIMIT = 100;

/**
 * 取整并收紧到 [min, max]；非数字 / NaN 一律回落缺省值（外部输入不可信）。
 */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.floor(parsed), max));
}

/**
 * 严格解析正整数游标；不是正整数（0 / 负数 / 非数字 / 小数）一律返回 null（= 坏游标）。
 *
 * why 不用 clampInt 收紧游标：游标是**位置**不是**窗口** —— 把 0 悄悄夹成 1 等于
 *   换个语义继续跑（客户端拿到的是「另一个窗口」却以为是自己要的）。
 *   游标错了就该如实报错（400），让客户端重新取窗口。
 */
function parsePositiveInt(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * 解析「窗口」型查询参数（limit）：非数一律 null（= 坏形状）。
 *
 * why 不用 clampInt（chat 的 limit 走的那条）：clampInt 把非数回落成缺省值 ——
 *   对**窗口**来说那是「换个语义继续跑」（客户端要 10 条，拿到的是 20 条，却以为是自己要的）。
 *   窗口错了就该如实报错（400），让客户端重新给一个合法的窗口。
 */
function parseWindowQuery(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.floor(value) : null;
  if (typeof value === 'string') {
    const raw = value.trim();
    if (raw === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.floor(parsed) : null;
  }
  return null;
}

/**
 * 解析时间戳型查询参数（sinceMs）：非数一律 null（= 坏形状）。
 *
 * why 与 parseWindowQuery 分开：sinceMs 是**位置**（从哪一刻起），不是窗口 ——
 *   位置被悄悄改掉 = 读到另一段历史，客户端却以为是自己要的那段。
 */
function parseTimestampQuery(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const raw = value.trim();
    if (raw === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * 角色 id 是否可用：非空、非纯空白、长度 ≤ 200。
 *
 * why 连「纯空白」也拒（%20 解码出来是空格）：那不是角色 id —— 放过去等于查一个不存在的角色，
 *   回一个空列表，调用方会以为「这个角色真的没有任务/事件」（假空态比报错更误导）。
 */
function isValidCharacterId(characterId: string): boolean {
  return characterId.trim().length > 0 && characterId.length <= MAX_CHARACTER_ID_LEN;
}

/**
 * 造 storage 读路由。
 *
 * @param port 读取口；null = 存储未附着（路由会如实报 503，不返回空态假装正常）。
 */
export function createStorageRoutes(port: StorageReadPort | null): Router {
  const router = Router();

  /**
   * GET /tasks/:id/output —— 任务输出全文。
   *
   * 为什么要这条：core 的 CharacterTask.output 只存摘要（上限 2000 字符），
   *   全文只在库里（docs/MCP-SPEC.md §2.3）。库与状态机是两份真相，
   *   经 API 取全文是「非 service 进程」的唯一合法路径。
   */
  router.get('/tasks/:id/output', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    if (taskId.length === 0 || taskId.length > 64) {
      res.status(400).json({ success: false, error: 'bad task id' });
      return;
    }
    try {
      const output = port.readTaskOutput(taskId);
      // 库里没有这一条 → output 为 null（200，不是 404 —— 「没落库」是常态，不是请求错误）。
      res.json({ success: true, data: { taskId, output } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read task output',
      });
    }
  });

  /**
   * GET /chat/:characterId —— 某角色的对话历史（分页）。
   *
   * 查询参数：
   *   limit    —— 条数（缺省 50，收紧到 [1, 200]）；
   *   beforeId —— 游标（缺省 = 最近 limit 条；给了 = 该游标之前的 limit 条）。
   */
  router.get('/chat/:characterId', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const characterId = String(req.params.characterId ?? '');
    if (characterId.length === 0 || characterId.length > MAX_CHARACTER_ID_LEN) {
      res.status(400).json({ success: false, error: 'bad characterId' });
      return;
    }
    const limit = clampInt(req.query.limit, 1, MAX_CHAT_PAGE_LIMIT, STORAGE_CHAT_PAGE_LIMIT);
    const rawBeforeId = req.query.beforeId;
    const beforeId = rawBeforeId === undefined ? null : parsePositiveInt(rawBeforeId);
    if (rawBeforeId !== undefined && beforeId === null) {
      res.status(400).json({ success: false, error: 'bad beforeId' });
      return;
    }
    try {
      const messages =
        beforeId === null
          ? port.loadChatMessages(characterId, limit)
          : port.loadEarlierChatMessages(characterId, beforeId, limit);
      res.json({
        success: true,
        data: { characterId, limit, beforeId, messages },
      });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read chat history',
      });
    }
  });

  /**
   * GET /tasks/:characterId —— 某角色的任务列表（窗口 limit，缺省 20，收紧到 [1, 100]；
   * 非空 instanceId 只读该副本，缺省 / 空串保持全副本读取）。
   *
   * why 缺省 20 / 上限 100：与 Electron main 当年的 game:loadTasks 同口径（038 队列可见性量级）——
   *   读口换了地方，口径不许跟着漂（否则同一个库两处读出的条数不一样）。
   */
  router.get('/tasks/:characterId', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const characterId = String(req.params.characterId ?? '');
    if (!isValidCharacterId(characterId)) {
      res.status(400).json({ success: false, error: 'bad characterId' });
      return;
    }
    const rawLimit = req.query.limit;
    let limit = STORAGE_TASK_WINDOW_LIMIT;
    if (rawLimit !== undefined) {
      const parsed = parseWindowQuery(rawLimit);
      if (parsed === null) {
        res.status(400).json({ success: false, error: 'bad limit' });
        return;
      }
      // 收紧到 [1, 100]（0 → 1、999 → 100）：窗口是「读多少」不是「位置」——
      //   夹一下就够（外部传入的窗口不被信任，但也不因此报错，与 game:loadTasks 同纪律）。
      limit = Math.max(1, Math.min(parsed, MAX_TASK_WINDOW_LIMIT));
    }
    const rawInstanceId = req.query.instanceId;
    const instanceId = typeof rawInstanceId === 'string' && rawInstanceId.length > 0
      ? rawInstanceId
      : undefined;
    try {
      const tasks = port.loadTasks(characterId, limit, { instanceId });
      res.json({ success: true, data: { characterId, limit, tasks } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read tasks',
      });
    }
  });

  /**
   * GET /task-stats —— 按角色×状态聚合的任务统计（无入参）。
   *
   * why 没有入参：全量聚合的行数天然有界（角色数 × 六态）—— 没有可校验的外部输入，
   *   路由只兜底「端口在不在 / 读口报不报错」（与 game:taskStats 同口径）。
   */
  router.get('/task-stats', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    try {
      const rows = port.loadTaskStats();
      res.json({ success: true, data: { rows } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read task stats',
      });
    }
  });

  /**
   * GET /exp-events/:characterId —— 某角色 sinceMs 之后的经验事件（时间正序）。
   *
   * sinceMs 缺省 = 0（读该角色的全部经验事件）—— 位置语义明确（从 0 开始就是全部），
   *   不必报错；给了但不是数 → 400（坏形状不静默改语义）。
   */
  router.get('/exp-events/:characterId', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const characterId = String(req.params.characterId ?? '');
    if (!isValidCharacterId(characterId)) {
      res.status(400).json({ success: false, error: 'bad characterId' });
      return;
    }
    const rawSinceMs = req.query.sinceMs;
    const sinceMs = rawSinceMs === undefined ? 0 : parseTimestampQuery(rawSinceMs);
    if (sinceMs === null) {
      res.status(400).json({ success: false, error: 'bad sinceMs' });
      return;
    }
    try {
      const events = port.loadExpEvents(characterId, sinceMs);
      res.json({ success: true, data: { characterId, sinceMs, events } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read exp events',
      });
    }
  });

  /**
   * GET /growth-overview —— 全场活跃度聚合（无入参）。
   *
   * why 与 /task-stats 同款：聚合口径归 DAO（路由只搬运，不重算），端口不在就 503。
   */
  router.get('/growth-overview', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    try {
      const rows = port.loadGrowthOverview();
      res.json({ success: true, data: { rows } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to read growth overview',
      });
    }
  });

  return router;
}

export default createStorageRoutes;
