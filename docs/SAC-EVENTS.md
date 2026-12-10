# SAC-EVENTS · 副驾事件包（copilot event packet）

> SAC D11（2026-12-10）。目标（DESIGN §12）：引擎事件打包成一份**事件包** —— SPEC、问题原文、diff 统计、门禁结果；
> 副驾在短命新会话里只处理这一件，每次介入 ≤ 5 万 token、与历史无关。
> 本文档说明事件包的形状、存档、读口，以及各「叫副驾」出口的接线现状。

## 1. 事件包是什么

纯模块 `src/core/needs-you/event-packet.ts`（零 IO、零依赖，分层与收件箱同层）：

```
CopilotEventPacket = {
  kind,            // 五类来源之一
  taskId?,         // 来源任务 id（空白 id 不出现键）
  title,           // 人话标题；缺省「任务 <id>」
  reason,          // 人话原因：为什么需要副驾
  context: {       // 给新会话看的最小事实；没给的字段不出现键
    specExcerpt,   // 任务规格摘录，≤ 1500 码点（按码点截，不切坏代理对）
    gateSummary,   // 门禁汇总（人话，与交付证据 gates.json 同源）
    question,      // worker 的提问原文（假设在 reason 里）
    unmatchedReason,  // core/dispatch 的 UnmatchedReason 粗词
    diffStat,      // 交付 diff 统计
  },
  createdAt,       // 拼装时刻（入参 now，缺省 Date.now()）
}
```

五类来源（`CopilotEventKind`）：

| kind | 出口 | 事件包 today |
|------|------|--------------|
| `gates_exhausted` | 交付门禁两轮未过 → `needs_copilot`（`delivery-gate-service`，SAC C07 落的通道） | kind / 拼装器就绪；**出口未接线**（见 §4） |
| `review_changes_overflow` | 评审打回超限 | kind / 拼装器就绪；**仓库里还没有评审机制**，出口无从接 |
| `unmatched` | 调度泵「等太久仍无人可领」（SAC B05 / F-22 的持续性原因口径） | **已接线**（泵去重后追加，与 `task.unmatched` 事件同一份去重口径） |
| `task_question` | worker 阻塞提问（`stratix_task_question` 阻塞分支，SAC B04） | kind / 拼装器就绪；needs-you 投影已改从事件包拼装；**写档出口未接线**（见 §4） |
| `worker_exited_without_result` | 回合结束没有交付（SAC B04 / FIX2 F-05） | kind / 拼装器就绪；**出口未接线**（见 §4） |

事件包是**内容的拼装器，不是新类别**：「需要你」的类别键一个没动（`task_question` 等六类原样）；
`needs-you-summary` 的 `task_question` 一路（B04 阻塞提问 + 门禁转副驾挂起的提问，两者都挂 `pipeline.question`）
的 title / detail 文案改从 `buildEventPacket` 来 —— 同一份拼装器，两处不再各写一份（B04 钉的文案逐字不变）。

## 2. 存档：`<dataDir>/copilot-events.jsonl`

- 落盘件：`createNodeCopilotEventArchive({ dataDir, logger? })`（`src/app/services/dispatch-pump-service.ts`；
  写范围没给独立的 persistence 文件，node 实现先落在泵服务文件里 —— 集成者要搬家，挪文件即可，core 纯逻辑不动）。
- 一行一份包（JSON），**只追加**；容量上限 `COPILOT_EVENTS_ARCHIVE_MAX = 500` 条，超限滚动丢弃最旧
  （未满上限走 `appendFileSync`；真挤掉旧条目时才同目录临时文件 + rename 整档重写，不留半截档）。
- 懒加载：构造与每拍 tick 都不碰磁盘；第一次 append / list 才读档。读档的坏行跳过（`parseCopilotEventPackets`
  返回 `skipped` 计数，不冒充「没有事件」）；落盘失败只告警 —— 存档是旁路观测面，不拦任务调度。
- 泵经选项注入替身：`createDispatchPumpService({ copilotEvents? })`（缺省 = 上面那个落盘件）。

## 3. 读口

- 数据面函数：`readCopilotEvents(host, limit)`（`src/stratix-gateway/mcp/tools/governance.ts`，与 `readNeedsYou`
  同一款只读纪律）：宿主带 `copilotEvents` 端口（结构：`{ list({ limit }) }`，即存档的 `list`）⇒ available；
  没接 ⇒ `not_available`（如实报，不冒充「没有事件包」）；读抛错 ⇒ `unavailable`（读失败不吞）。
  回包：`{ source, limit, returned, packets }`，`packets` **最新的在前**；`limit` 缺省 `COPILOT_EVENTS_DEFAULT_LIMIT = 50`。
- HTTP 路由**未挂**：`GET /api/copilot-events?limit=<N>` 的挂载留给集成者（与 F-18 的
  `GET /api/dispatch/pump` 同款处境）。挂载一行（照 `needs-you` 路由的样式）：
  `app.use('/api/copilot-events', (req, res) => res.json({ success: true, data: readCopilotEvents({ copilotEvents: archive }, Number(req.query.limit ?? 50)) }))`
  —— 组合根把 `createNodeCopilotEventArchive({ dataDir })` 的实例同时递给泵（写）与这一行（读）。
- MCP 查询工具**未加**：读写口还没有可在 MCP 面附着的生产端口（见 §4），加了也只是永远
  `not_available` 的假读口；等接线一起做。

## 4. 出口接线现状（给集成者）

写范围只给了 `dispatch-pump-service.ts` / `pipeline-service.ts` / `review-service.ts`（后者不存在）。
`unmatched` 在写范围里，已接线；其余三路真出口都在写范围外的文件里，**本切片没动**，接法都是同一句：

| 出口 | 文件:位置（D11 时的行号） | 接法 |
|------|--------------------------|------|
| 门禁两轮未过 | `src/app/services/delivery-gate-service.ts:512`（`return { action: 'needs_copilot', … }` 前） | `archive.append(buildEventPacket({ kind: 'gates_exhausted', taskId: task.id, spec: task.spec?.text, gateSummary: failureSummary }, now()))` |
| worker 阻塞提问 | `src/app/services/task-service.ts`（`askPullTaskQuestion`，阻塞分支落 `pipeline.stage = needs_copilot` 处） | `archive.append(buildEventPacket({ kind: 'task_question', taskId, question: { text, assumption? } }, now()))` |
| 回合结束没有交付 | `src/app/services/task-service.ts`（`endPullTaskRound` 落 `worker_exited_without_result` 处） | `archive.append(buildEventPacket({ kind: 'worker_exited_without_result', taskId, detail: <一句线索> }, now()))` |
| 评审打回超限 | 仓库里没有评审机制 | 机制落地时照 §1 的 kind 接 |

存档实例的归属建议：组合根建一个 `createNodeCopilotEventArchive({ dataDir })`，泵与各出口共用同一实例
（`McpHost` 若加 `copilotEvents` 端口，读口 `readCopilotEvents` 即可用）。

## 5. 性能与资源

- 存档有界：≤ 500 条、每行一份小 JSON；追加是 rare 事件（unmatched 有去重，转副驾是异常路径）。
- 读口每次调用现读现投影，不缓存、不订阅；定时器 / 监听器零新增；泵每拍不为空档付 IO（懒加载）。
