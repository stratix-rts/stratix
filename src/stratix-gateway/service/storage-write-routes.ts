/**
 * 文件职责：**storage 写 API**（前后端分离 A4 收尾 / task_158）—— service 侧 SQLite 的**写**门面。
 *   拓扑（docs/SERVICE-SPLIT-PLAN.md §2 目标拓扑 / 铁律 6）：SQLite 只由 service 进程打开写，
 *   其余进程（Electron 壳 / 浏览器 / 外部 client）把「要写的东西」交给 service，
 *   **由 service 落库** —— 写者仍然只有一个（不是「谁都能写同一个文件」）。
 *
 * why 需要这半边（A3 只做了一半）：
 *   A3 退役了 Electron main 的两条写通道（game:saveChatMessage / game:saveExpEvent），
 *   并在 service 侧做好了存储件（storage.ts 的 persistChatMessage / persistExpEvent），
 *   却**只补了读 API**（api/routes/storage.ts）—— 于是壳里的写动作两头落空：
 *   旧的 IPC 通道已退役（No handler registered for 'game:saveChatMessage'），
 *   新的写口又没人接 ⇒ 对话消息 / 经验事件**一条都不落库**（真实的数据丢失）。
 *   本文件补上那半边：请求进 service，**service 进程**落库。
 *
 * 输入：service 侧的存储写口（ServiceStorage 的写半边；缺省 = 端口未附着）。
 * 输出：两条 POST 路由（挂载点 /api/storage，与读路由同前缀、不同路径）：
 *   ① POST /api/storage/chat —— 落一条对话消息（character_chat_messages 表）；
 *   ② POST /api/storage/exp-events —— 落一条经验事件（exp_events 表）。
 *   （另有 POST /tasks、/task-timeline、/manual-placements 三条 —— 同属写半边。）
 *
 * 禁止事项：
 *   1. 在这里写 SQL —— 本文件只**调存储件的写口**（DAO 与建表归 storage.ts）；
 *   2. 自己造第二条数据源 —— 每一行都经存储件落进同一张表（单一真相源）；
 *   3. 编造成功 —— 落库失败 / 形状坏 ⇒ 如实报错（400 / 500），绝不回 200 假装写成功；
 *   4. 端口缺席时假装正常 —— 端口不在就 503 + 如实说明「存储未附着」（铁律 4）；
 *   5. 偷偷改口径 —— 形状校验复用 storage.ts 的守卫（guardChatMessage / guardExpEvent），
 *      与 Electron main 当年的 IPC 校验层同一口径。
 *
 * why 单独成文件（而不是塞进 api/routes/storage.ts）：那个文件的头纪律是「**本文件只读**」——
 *   读写混在一个文件里，写口迟早会顺手在读路由里写库。读写分文件，各自的纪律看得见。
 *
 * @since v3.x（task_158 / service-split A4 收尾）。
 */

import { Router, type Request, type Response } from 'express';

import type { ChatPersistInput } from '../../app/services/persistence/chat-history';
import type { PersistedTaskRecord } from '../../app/services/persistence/task-record-dao';
import { isTaskTimelineEventType, type ManualPlacementRecord, type TaskTimelineEntry } from '../../core/types';

import { guardChatMessage, guardExpEvent, guardManualPlacement, guardTaskRecord } from './storage';
import type { StratixExpEventInsert } from './stratix-service';

/**
 * 写口（service 侧存储件的写半边）。
 * why 只声明写的这两个方法：类型即契约 —— 一个「什么都能做」的端口会诱使后来者在路由里
 *   绕过存储件直接碰库（铁律 6 的 owner 就成了摆设）。
 */
export interface StorageWritePort {
  /** 落一条对话消息（character_chat_messages 表）。 */
  readonly persistChatMessage: (message: ChatPersistInput) => void;
  /** 落一条经验事件（exp_events 表）。 */
  readonly persistExpEvent: (insert: StratixExpEventInsert) => void;
  /** 落一条任务快照（character_tasks 表；completed 带输出全文）。 */
  readonly persistTask: (record: PersistedTaskRecord) => void;
  /**
   * 追加一条任务时间线条目（task_timeline 表；append-only、按天分区）。
   * why 单独一个口：时间线是事件流，任务快照是当前态 —— 两件事两种语义。
   */
  readonly persistTimeline: (entry: TaskTimelineEntry) => void;
  /**
   * 落一条手动摆位（manual_placements 表；@since mission_102）。
   * why 单独一个口：摆位是**事实**（用户把谁摆在哪），与投影算出来的位置是两回事。
   */
  readonly persistManualPlacement: (placement: ManualPlacementRecord) => void;
}

/** 经验事件的理由词表（与表 CHECK 约束一致；坏词一律 400，不静默塞别的）。 */
const EXP_REASONS: readonly StratixExpEventInsert['reason'][] = [
  'task_completed',
  'task_failed',
  'chat_round',
  'level_up',
];

/**
 * 造 storage 写路由。
 *
 * @param port 写入口；null = 存储未附着（路由会如实报 503，不假装写成功）。
 */
export function createStorageWriteRoutes(port: StorageWritePort | null): Router {
  const router = Router();

  /**
   * POST /chat —— 落一条对话消息。
   *
   * 载荷：{ characterId, role, content, sessionRef? }
   *   why 用 content：这是**库行**口径（chat_messages 表的列名，也是渲染侧旧 IPC 端口的
   *   字段名）—— 跨进程传话用大家都认的那一套；service 内部再译成落库端口口径（text）。
   *   时间戳不收：落库时刻由**唯一写者**盖章（存储件统一 Date.now()），客户端的钟不掺进真相。
   */
  router.post('/chat', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const message: ChatPersistInput = {
      characterId: String(body.characterId ?? ''),
      role: body.role as ChatPersistInput['role'],
      text: typeof body.content === 'string' ? body.content : '',
      sessionRef: typeof body.sessionRef === 'string' ? body.sessionRef : null,
    };
    // 先判形状再落库：存储件对坏形状只记一行警告就返回 —— 路由若直接回 200 就是「假装成功」。
    const problem = guardChatMessage(message);
    if (problem) {
      res.status(400).json({ success: false, error: problem });
      return;
    }
    try {
      port.persistChatMessage(message);
      res.json({ success: true, data: { characterId: message.characterId, role: message.role } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to persist chat message',
      });
    }
  });

  /**
   * POST /exp-events —— 落一条经验事件。
   *
   * 载荷：{ characterId, delta, reason, level, createdAt }
   *   why createdAt 由调用方给：经验事件的时刻是**业务事实**（聊天回合 / 任务收尾），
   *   不是「谁先到谁盖戳」—— service 侧不替调用方猜时刻。
   */
  router.post('/exp-events', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const insert: StratixExpEventInsert = {
      characterId: String(body.characterId ?? ''),
      delta: typeof body.delta === 'number' ? body.delta : Number.NaN,
      reason: body.reason as StratixExpEventInsert['reason'],
      level: typeof body.level === 'number' ? body.level : null,
      createdAt: typeof body.createdAt === 'number' ? body.createdAt : Number.NaN,
    };
    const problem = guardExpEvent(insert);
    if (problem) {
      res.status(400).json({ success: false, error: problem });
      return;
    }
    // 理由词表再兜一层：守卫认的是 DAO 的词表，路由认的是 HTTP 面的词表 —— 两者同源但各自可读。
    if (!EXP_REASONS.includes(insert.reason)) {
      res.status(400).json({ success: false, error: 'bad reason: ' + String(insert.reason) });
      return;
    }
    try {
      port.persistExpEvent(insert);
      res.json({ success: true, data: { characterId: insert.characterId, reason: insert.reason } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to persist exp event',
      });
    }
  });

  /**
   * POST /tasks —— 落一条任务快照（character_tasks 表）。
   *
   * 载荷：PersistedTaskRecord（库行口径 —— 渲染侧旧 IPC 端口的字段名，跨进程传话用它）。
   *   completed 那条带 output 全文（库里的全文真相就在这一列，状态机里只留摘要）。
   */
  router.post('/tasks', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const record = {
      id: String(body.id ?? ''),
      characterId: String(body.characterId ?? ''),
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      status: body.status as PersistedTaskRecord['status'],
      output: typeof body.output === 'string' ? body.output : '',
      createdAt: typeof body.createdAt === 'number' ? body.createdAt : Number.NaN,
      startedAt: typeof body.startedAt === 'number' ? body.startedAt : null,
      endedAt: typeof body.endedAt === 'number' ? body.endedAt : null,
      artifacts: typeof body.artifacts === 'string' ? body.artifacts : null,
      ...(typeof body.plan === 'string' ? { plan: body.plan } : {}),
      ...(typeof body.pipelineId === 'string' ? { pipelineId: body.pipelineId } : {}),
      ...(typeof body.missionId === 'string' ? { missionId: body.missionId } : {}),
      // task-214 契约增补①/②：任务类型 / 批准时刻 / 取消时刻 —— 白名单字段表少一个 = 那一列
      //   永远写不进去（instance_id 漏过一次的老账），故这三个字段逐个显式带过。
      ...(typeof body.kind === 'string' && body.kind.length > 0 ? { kind: body.kind } : {}),
      ...(typeof body.approvedAt === 'number' ? { approvedAt: body.approvedAt } : {}),
      ...(typeof body.cancelledAt === 'number' ? { cancelledAt: body.cancelledAt } : {}),
      // 幂等键必须穿过渲染侧 → service 写 API；缺了它，跨进程派单会绕过唯一约束。
      ...(body.idempotencyKey === undefined || body.idempotencyKey === null
        ? {}
        : { idempotencyKey: body.idempotencyKey as string }),
      ...(body.driver === undefined || body.driver === null
        ? {}
        : { driver: body.driver as string }),
      // 副本归属（@since task_161）：载荷带上就会到 —— 但**原样带上**，不预先洗形状：
      //   坏形状（非串 / 空串 / 超长）交给下面的 guardTaskRecord 判 400，
      //   静默洗成 NULL 正是本单要修的病（归属丢了却没人知道）。
      ...(body.instanceId === undefined || body.instanceId === null
        ? {}
        : { instanceId: body.instanceId as PersistedTaskRecord['instanceId'] }),
    } as PersistedTaskRecord;
    const problem = guardTaskRecord(record);
    if (problem) {
      res.status(400).json({ success: false, error: problem });
      return;
    }
    try {
      port.persistTask(record);
      res.json({ success: true, data: { id: record.id, status: record.status } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to persist task record',
      });
    }
  });

  /**
   * POST /task-timeline —— 追加一条任务时间线条目（task_timeline 表）。
   *
   * 载荷：{ taskId, characterId, type, at, day, payload? }
   *   type 必须是词表内的值（词表外 ⇒ 400，不静默塞别的）；at 必须是数字；
   *   day 是分区日（'YYYY-MM-DD'）—— 缺省时由 service 侧按 at 的本地日补齐。
   *
   * why 单独一条路由而不是搭 /tasks 的顺风车：时间线条目与任务快照是**两次不同的写**
   *   （快照是 upsert、可覆盖；时间线是 append、不可改）—— 混在一个请求里，
   *   「这条快照要不要顺带记一拍」的判断就落到了路由里，职责错位。
   */
  router.post('/task-timeline', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const type = String(body.type ?? '');
    if (!isTaskTimelineEventType(type)) {
      res.status(400).json({ success: false, error: `未知的任务时间线事件类型：${type || '(空)'}` });
      return;
    }
    const at = typeof body.at === 'number' ? body.at : Number.NaN;
    if (!Number.isFinite(at)) {
      res.status(400).json({ success: false, error: '任务时间线条目缺少合法的事件时刻' });
      return;
    }
    const entry: TaskTimelineEntry = {
      taskId: String(body.taskId ?? ''),
      characterId: String(body.characterId ?? ''),
      type,
      at,
      day: typeof body.day === 'string' ? body.day : '',
      ...(typeof body.payload === 'string' && body.payload.length > 0
        ? { payload: body.payload }
        : {}),
    };
    try {
      port.persistTimeline(entry);
      res.json({ success: true, data: { taskId: entry.taskId, type: entry.type } });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to persist task timeline entry',
      });
    }
  });

  /**
   * POST /manual-placements —— 落一条手动摆位（manual_placements 表）。
   *
   * 载荷：{ scope, targetId, x, y, at? }
   *   scope    —— 'unit'（角色站位）或 'building'（建筑站位）；词表外 ⇒ 400；
   *   targetId —— 角色 id 或建筑 id（= task id）；
   *   x / y    —— 世界坐标（必须是有限数）；
   *   at       —— 摆位时刻（缺省时由 service 侧盖章 —— 唯一写者定事实的时刻）。
   *
   * why pinned 不收：能进这张表的就是**手动**摆位（用户显式决定）⇒ 落库即 pinned=1。
   *   让客户端自己声明 pinned 只会给出一条「手动摆的位但 pinned=0」的自相矛盾行。
   */
  router.post('/manual-placements', (req: Request, res: Response): void => {
    if (!port) {
      res.status(503).json({ success: false, error: 'storage not attached' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const placement: ManualPlacementRecord = {
      scope: String(body.scope ?? '') as ManualPlacementRecord['scope'],
      targetId: String(body.targetId ?? ''),
      x: typeof body.x === 'number' ? body.x : Number.NaN,
      y: typeof body.y === 'number' ? body.y : Number.NaN,
      pinned: true,
      // 时刻缺省时由唯一写者盖章（跨进程时钟不掺进事实）。
      at: typeof body.at === 'number' && Number.isFinite(body.at) ? body.at : Date.now(),
    };
    const problem = guardManualPlacement(placement);
    if (problem) {
      res.status(400).json({ success: false, error: problem });
      return;
    }
    try {
      port.persistManualPlacement(placement);
      res.json({
        success: true,
        data: { scope: placement.scope, targetId: placement.targetId },
      });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'failed to persist manual placement',
      });
    }
  });

  return router;
}

export default createStorageWriteRoutes;
