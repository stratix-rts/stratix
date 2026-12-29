# 数据留存面（Data Retention）

> **本文说什么**：编组任务（mission）的数据**留在哪儿、留多久、被挤出名册之后还能不能查**。
> 口径与出处见每条表格的「出处」列；术语按 [UBIQUITOUS-LANGUAGE.md](UBIQUITOUS-LANGUAGE.md) §2。
>
> 依据：`reports/design/mission-roster-archive-probe.md`（探查报告 · 2026-12-30 00:19–00:26 CST 实测）
> 与 `reports/weak-model/task_1798562255951_13.md`（本单实施战报）。
>
> @since task_1798562255951_13（mission_1798562221891_15 · 名册归档查询面 A+B）

---

## 0. 结论速览

1. **名册是视图，不是档案**：每副本只留 100 条（`MAX_MISSIONS`）—— **在办的一条不丢**，终态历史按
   **收尾先后**排队，腾位子时丢的是**最早收尾**的那条。挤出 = 从 `world-snapshot.json` 的 `missions`
   数组里**物理移出**（不是「标记隐藏」）。
2. **被挤出后仍然可查，但可查的是有界的几面**：终态事实（收尾台账）、名册条目归档（B 段新增）、
   名下交付（生产库 `character_tasks`）。工具面 = `stratix_mission_archive`（MCP-SPEC §2.92）。
3. **「丢」的那半是什么**：标题、brief 建单值、名册单位、依赖、父单、建单时刻 —— 这些只住在名册条目上，
   挤出即丢。B 段把它们在**终态迁移那一拍**归档下来（补历史，不改名册语义）。
4. **双源真相**：**名册为准、归档只补历史**；不一致时不静默合并，回执标 `source`。
5. **读回与关单不同源**：关单守门读的是**收尾台账**，归档查询面是**纯只读旁路**，**绝不参与任何关单裁决**。
6. **可查深度有界**：每一面都有自己的上限与淘汰口径（见 §3）—— 本文档不做「永久可查」的承诺。

---

## 1. 名册保留期（roster retention）

| 项 | 口径 | 出处 |
| --- | --- | --- |
| 容量 | 每副本 **100 条**（`MAX_MISSIONS`）—— 广播体积铁律，不因归档面调大 | `packages/contracts/src/core/types.ts` |
| 在办条 | **一条不丢** —— 淘汰只丢终态条（done / cancelled） | `packages/task-engine/src/mission-machine.ts` 的 `dropSettledMissions` |
| 终态条排序 | **按收尾先后**排队（进终态即移到名册末尾），不是按创建先后 | `src/core/mission/manager.ts` 的 `commit` |
| 挤出动作 | 从 `missions` 数组**物理移出** ⇒ 被挤出的条目在 `world-snapshot.json` 里彻底没有 | `world-snapshot.json`（实测：三条实证 id 命中 0） |
| 读回口径 | `stratix_mission_status` 与 `stratix_world_snapshot` 读的是**同一份名册** ⇒ 可见集合一致 | `src/stratix-gateway/mcp/tools/mission.ts` / `world.ts` |
| 被挤出的读法 | `stratix_mission_status` 回 `mission_not_found` —— **如实**（名册里确实没有这条），不是读面 bug | `src/stratix-gateway/mcp/tools/mission.ts` 的 `mission_not_found` 文案 |

**排期语义**：名册是「**最近在办 + 最近收尾**」的视图；更早的历史要**去别的面查**（§2），不能指望名册。

---

## 2. 保留期之外的可查面

被挤出的编组任务，**不是**「查无此项」—— 下面三面各自留着一部分：

| 面 | 落点 | 留住什么 | 读口 | 上限 / 淘汰 |
| --- | --- | --- | --- | --- |
| ① 终态事实（收尾台账） | `<dataDir>/mission-settlements.jsonl` | id + 终态相位（done / cancelled）+ 收尾时刻 | core 登记处 `MissionSettlementLedgerPort`（`src/core/mission/settlement.ts`） | 100 000 条（`MAX_MISSION_SETTLEMENT_RECORDS`），超限丢最旧 |
| ② 名册条目归档 | `<dataDir>/mission-archive.jsonl` | title / brief 建单值 / unitIds / dependsOn / parentId / createdAt（+ 相位与收尾时刻） | `stratix_mission_archive`（MCP-SPEC §2.92） | **512 条**（`MAX_MISSION_ARCHIVE_ENTRIES`），按收尾时刻淘汰最旧并**留水位** |
| ③ 名下交付 | 生产库 `character_tasks`（`mission_id` 列） | 名下角色任务：承接角色 / 状态 / 产出摘要 / 产物 | 同上（只读打开） | 随任务库自身的留存口径 |

**三源拼装工具**：`stratix_mission_archive`（入参 `mission_id?` / `limit?` / `instance_id?`）。

**双源真相口径**：**名册为准、归档只补历史**。
- 还在名册里的那条 ⇒ 字段取名册（回执 `source: "roster"`）；
- 已被挤掉的 ⇒ 字段取归档（`source: "archive"`）；
- 只有终态事实、连归档条目都没有的（**B 段上线之前**的历史）⇒ `source: "settlement"`，标题等字段为空。

**不静默合并**：同一个 id 两处都有 ⇒ 以名册为准；归档字段**不**悄悄合进名册字段。
（理论上门槛不该出现 —— 但「双源漂移」是真实风险，所以口径写死而不是靠「应该不会」。）

---

## 3. 数据留存面清单（编组任务域）

| 落点 | 内容 | 写入方 | 读取方 | 上限 / 淘汰口径 |
| --- | --- | --- | --- | --- |
| `<dataDir>/world-snapshot.json` 的 `missions` 段 | 名册条目（相位 / 标题 / 单位 / brief / 检查点 / 依赖） | core 世界态持久化 | `stratix_mission_status`、`stratix_world_snapshot` 等 | **每副本 100 条**；终态按收尾先后排队，最早收尾的先被挤掉 |
| `<dataDir>/mission-settlements.jsonl` | 终态事实（id / 相位 / 收尾时刻） | core 终态迁移那一拍（`src/core/mission/manager.ts`） | 聚合关单门（裁决）+ 归档查询面（只读） | 100 000 条；超限丢最旧 |
| `<dataDir>/mission-archive.jsonl` | 名册条目归档（标题 / brief 建单值 / 单位 / 依赖 / 父单 / 建单时刻） | **B 段**：core 终态迁移那一拍（与收尾台账同一拍） | `stratix_mission_archive`（只读） | **512 条**；按收尾时刻淘汰最旧 + 水位行（`mission_archive_watermark`） |
| `<dataDir>/mission-metadata.json` | 非相位字段（priority / labels / brief 覆盖 / confirmedAt） | `stratix_mission_update` / `stratix_mission_create` | 读面先合账本再回 | 512 条；按 `updatedAt` 淘汰最旧 |
| 生产库 `character_tasks` | 角色任务行（含 `mission_id` 列、output、artifacts） | 角色任务落库链 | 任务结果面 + 归档查询面（只读） | 随任务库口径 |
| `<dataDir>/delivery-mission-bindings.jsonl` | 交付任务 ↔ 编组任务绑定 | 交付派单链 | 交付并回面 | 随该账本口径 |

---

## 4. 读回与关单**不同源**（正面写死）

| 用途 | 读的面 | 落点 |
| --- | --- | --- |
| **关单裁决**（父聚合验收门） | 收尾台账 + 名册 | `src/core/mission/machine.ts` 的 `evaluateParentMissionCompletionWithSettlementRuling` |
| **归档查询**（本单新增） | 收尾台账 + 归档档 + 交付库 | `stratix_mission_archive`（只读旁路） |

**纪律**：归档查询面**只读、绝不参与任何放行裁决**。
why：两处若不同源而都参与裁决，就会出现「读回说挡门、关单却放行」的机器死角。
本单的口径是：**裁决只认收尾台账**（fail closed —— 读不出来 ≠ 已结算）；归档面只回答「那条单当时是什么」。

**归档面缺档案不会挡住关单**：归档写失败（写口抛错、落盘失败）只影响「挤出后查不到标题」，
不产生假放行，也不改变任何命令结果（core 侧旁路写口不 await、不重试、不抛）。

---

## 5. 可查深度**有界**（不做空头支票）

| 面 | 能查到多早 | 依据 |
| --- | --- | --- |
| 名册 | 最近 100 条（在办 + 最近收尾） | §1 |
| 收尾台账 | 最近 100 000 个不同 id | `MAX_MISSION_SETTLEMENT_RECORDS` |
| 归档档 | 最近 **512** 条终态条目；更早的**已被淘汰**（回执带 `evicted` 与 `evicted_before` 水位） | `MAX_MISSION_ARCHIVE_ENTRIES` |
| 名下交付 | 随任务库自身的留存口径 | 生产库 |

**未覆盖的字段（诚实列出）**：关单检查点（checkpoints）与拆解审计记录（decomposition）**不进归档档** ——
它们只住在名册条目上，条目被挤出后即丢（B 段的归档形状照探查报告 §3.2-B2，不含这两段）。

**副本维度**：归档档与收尾台账都是**每 dataDir 一份**（跨副本共享 dataDir 时条目混在一起）；
条目带 `instance_id`（名册条目与归档条目有；收尾台账的行**没有** ⇒ 按副本过滤只对带副本信息的条目生效）。

---

## 6. 术语与出处

| 词 | 出处 |
| --- | --- |
| 编组任务 / 角色任务 / 名册 / 收尾 / 交付 | [UBIQUITOUS-LANGUAGE.md](UBIQUITOUS-LANGUAGE.md) §2 / §3 |
| 名册容量与挤出（FIFO、在办不丢） | `packages/task-engine/src/mission-machine.ts` 的 `dropSettledMissions`；`src/core/mission/manager.ts` 的 `commit` |
| 收尾台账（core 端口 / 登记处 / 落盘） | `src/core/mission/settlement.ts`；`src/app/services/persistence/mission-settlement-ledger-node.ts` |
| 归档条目（core 端口 / 登记处 / 落盘） | `src/core/mission/archive.ts`；`src/app/services/persistence/mission-archive-node.ts` |
| 归档查询面（工具） | `src/stratix-gateway/mcp/tools/mission-archive.ts`（规范条目 [MCP-SPEC.md](MCP-SPEC.md) §2.92） |
| 「库里没有 missions 表」 | `src/app/services/persistence/instance-loader.ts` |
