# 名册挤出后历史不可查 —— 数据留存探查报告

> 派单：task_1798561187644_7（SPEC mission_1798561139859_7）· 纯报告零代码
> 角色：试墨（minimax 通道）· 探查者只读，不写任何业务代码
> 探查时刻：2026-12-30 00:19–00:26 CST
> 探查对象：生产实例 `wsp_sandbox`（dataDir `/home/hotjp/Work/stratix-autopilot-data`），7724 网关在用
> 术语口径：按 [docs/UBIQUITOUS-LANGUAGE.md](../../docs/UBIQUITOUS-LANGUAGE.md) §2（编组任务 / 角色任务 / 名册 / 收尾 / 交付）

---

## 0. 结论速览（先给答案）

1. **挤出 = 只退出名册视图，不是物理删档 —— 但也不等于「历史还在」**。被挤出的编组任务从
   `WorldState.missions`（即 `world-snapshot.json` 的 `missions` 数组）里彻底消失，生产 DB 里
   **没有 missions 表**（49 张表逐表核过），所以**名册条目携带的那部分语义随条目一起丢**：
   标题、名册单位、brief 建单值、依赖、拆解审计记录、检查点。
2. **终态事实另有一份持久面，还在**：`<dataDir>/mission-settlements.jsonl`（只追加，一行一条
   `missionId + phase + settledAt`，本次探查 724 行 / 718 个不同 id）。三条实证 id **全在**，
   分别是 `cancelled` / `done` / `done`，收尾时刻齐全。
3. **名下角色任务与交付物还在**：生产 DB 的 `character_tasks` 表（2031 行，`mission_id` 列）里，
   三条编组任务各有 1 条角色任务行，输出与产物（`output` / `artifacts` / `prompt`）俱在；
   其中一条的并回结论在 `delivery-merges-audit.jsonl` 里可查（`outcome: merged` + mergeCommit）。
4. **所以现状是「半在半丢」**：**相位与收尾时刻可查**（在别处），**标题与 brief 不可查**（无处留存）。
   MCP 面回 `mission_not_found` 是**如实**的（名册里确实没有这条），不是读面 bug；
   缺的是**保留期语义只覆盖了名册视图**，没有覆盖「名册之外还能查什么」。
5. **这是面级缺口不是三条孤例**：gap-ledger 里 `mission_not_found` 累计 **494** 条，其中
   **457** 条来自 `stratix_mission_status`（口径：`gap-ledger.jsonl`）。
6. **最小方案**（§3）：**A 面** —— MCP 归档查询面（只读旁路，读已落盘的台账 + 新增的条目归档），
   顺带**B 面** —— 挤出前把名册条目追加归档（补上真正丢掉的 title/brief）。
   **不动状态机、不动在办名册语义、不动容量 100 本身**。

---

## 1. 现场证据

### 1.1 三条 not_found 的原始报错

**（a）网关错误台账里的原始行**（`gap-ledger.jsonl`，只读）：

```
$ grep -E '"tool":"stratix_mission_status","code":"mission_not_found"' gap-ledger.jsonl \
    | grep -E 'mission_1798252243929_3|mission_1798007918127_12|mission_1798252434286_7'
{"at":1798560955482,"surface":"mcp","tool":"stratix_mission_status","code":"mission_not_found","instance_id":null,"shape":"mission_id","args":{"mission_id":"mission_1798252243929_3"}}
{"at":1798560955545,"surface":"mcp","tool":"stratix_mission_status","code":"mission_not_found","instance_id":null,"shape":"mission_id","args":{"mission_id":"mission_1798007918127_12"}}
{"at":1798560955609,"surface":"mcp","tool":"stratix_mission_status","code":"mission_not_found","instance_id":null,"shape":"mission_id","args":{"mission_id":"mission_1798252434286_7"}}
```

三次报错在同一秒内（`at` 1798560955482 / …5545 / …5609 ⇒ 2026-12-30 00:15:55 CST），
即父会话「对 12-26 三条编组任务一律 not_found」的机器留痕。**错误码 `mission_not_found` 属实。**

**（b）工具侧的错误文案与 hint（源码口径，非本次调用回显）**：

- 抛点：`src/stratix-gateway/mcp/tools/mission.ts:2040-2046` ——
  ```ts
  throw new McpToolError('mission_not_found', `编组任务「${missionId}」不在名册里`, {
    hint:
      '名册每副本只留 100 条：在办的一条不丢，终态历史按收尾先后排队、最早收尾的先被挤出（刚关的单仍可查）。' +
      '确认 id 可用 stratix_mission_status 的列表模式（按创建时间倒序）或 stratix_world_snapshot 的 missions 段 —— ' +
      '两处读的是同一份名册，可见集合一致。',
  });
  ```
- 信封层的通用文案表：`src/stratix-gateway/mcp/envelope.ts:111-114` ——
  `mission_not_found: { message: '编组任务不存在', retryable: false, hint: '用 stratix_world_snapshot 确认 mission id' }`

**读法**：hint 自己就写明了「不在名册里」≠「不存在」，但**没有给出名册之外的落点**——
调用方只能靠聊天记录考古，这正是本单要补的缺口。

### 1.2 `stratix_world_snapshot` missions total=100（同源佐证）

```
$ jq -c '{keys: keys, missions_len: (.missions|length)}' world-snapshot.json
{"keys":["characters","missions","pipelines","savedAt","version"],"missions_len":100}
$ jq -c '[.missions[] | select(.id=="mission_1798252243929_3" or .id=="mission_1798007918127_12" or .id=="mission_1798252434286_7")] | length' world-snapshot.json
0
$ jq -c '[.missions[].phase] | group_by(.) | map({(.[0]): length}) | add' world-snapshot.json
{"awaiting_review":1,"cancelled":38,"done":58,"running":3}
```

- 名册**恰好 100 条 = 上限**（`MAX_MISSIONS = 100`，`packages/contracts/src/core/types.ts:96`），
  其中 96 条已终态、4 条在办。
- 三条实证 id **不在 `missions[].id` 里**（jq 命中 0）。
- 名册是**饱和**的 ⇒ 任何一条新收尾都会挤掉最早收尾的终态条。
- **同源属实**：`stratix_world_snapshot` 的 missions 段与 `stratix_mission_status` 读的是同一份
  `WorldState.missions`（`src/stratix-gateway/mcp/tools/world.ts:348-355` 对
  `src/stratix-gateway/mcp/tools/mission.ts:2028` 的 `state.missions`），
  工具描述与 [docs/MCP-SPEC.md:816](../../docs/MCP-SPEC.md) §3.2 明写「可见集合一致」。

### 1.3 挤出机制（代码自证）

| 环节 | 位置 | 口径 |
|---|---|---|
| 上限常量 | `packages/contracts/src/core/types.ts:96` | `export const MAX_MISSIONS = 100;` |
| 腾位子 | `packages/task-engine/src/mission-machine.ts:1476-1487` | `dropSettledMissions()` 从头扫，**只丢终态条**（done/cancelled），在办的一条不丢 |
| 终态移尾 | `src/core/mission/manager.ts:2927-2945` | 进终态即**移到名册末尾** ⇒ 终态段按**收尾先后**排队，被挤掉的是最早收尾的那条 |
| 收尾上报 | `src/core/mission/manager.ts:2946-2960` | `enteringTerminal` 时上报 `outcome.settled`（id/相位/收尾时刻）⇒ 交收尾台账 |
| 台账落盘 | `src/app/services/persistence/mission-settlement-ledger-node.ts:1-30,77` | `<dataDir>/mission-settlements.jsonl`，只追加 |
| 台账接线 | `src/stratix-gateway/service/task-execution.ts:888-919` | 组合根把台账注册进 core 的模块级登记处 |

**判据**：本单三条实证 id 是 **12-26 收尾**（settledAt 1798253170555 / 1798255358800 / 1798257521805
⇒ 2026-12-26 10:46 / 11:22 / 11:58 CST），而 12-26 之后本副本又收尾了 90+ 条编组任务 ⇒
**它们正是「最早收尾」那一批，被 FIFO 挤掉**。

---

## 2. 数据留存逐处查证

生产 DB 一律只读打开（`mode=ro` URI 或 `-readonly`），**未写、未删、未 checkpoint**。

### 2.1 生产 DB `/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite`

**（a）全部表名（49 张）**

```
$ sqlite3 "file:/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite?mode=ro" ".tables"
agent_backgrounds  conversation_policies  task_flow
agent_capabilities  custom_agents  task_model_facts
agent_chat_messages  exp_events  task_run_receipts
agent_health_events  gateway_identity  task_timeline
agent_learned_skills  manual_placements  tasks
agent_messages  messages  templates
agent_zone_bindings  openclaw_connections  unit_positions
agent_zone_members  pipelines  zone_audit_log
agents  programs  zone_contexts
channels  projects  zone_contexts_simple
character_chat_messages  schema_version  zone_coordinators
character_id_map  session_events  zone_files
character_tasks  session_external_refs  zone_members
characters  sessions  zone_messages
command_logs  shared_skill_installs  zone_tasks
context_archives  shared_skills  zones
```

**（b）表名 / DDL / 列名里带 mission 的命中**

```
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT name FROM sqlite_master WHERE type='table' AND (lower(name) LIKE '%mission%' OR lower(sql) LIKE '%mission%');"
character_tasks
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT m.name||'.'||p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table' AND lower(p.name) LIKE '%mission%';"
character_tasks.mission_id
```

⇒ **没有 missions 表**（域知识切片里的旧记录本次**复核成立**，且现在有确切依据）：
`src/app/services/persistence/instance-loader.ts:75` 写得很直白 ——
「why 单独一个口：**库里没有 missions 表（missions 不可恢复）**，读口必须显式承认这件事，
而不是悄悄返回空数组假装『这个副本没有编组任务』」。
⇒ 编组任务的**名册视图是纯内存态**（`instance-loader.ts:163-170` 的 `createStoreMissionsProvider`），
跨重启靠 `world-snapshot.json` 落盘（`src/stratix-gateway/service/world-persist` 那一侧）。

**（c）三条实证 id 的行数（按 mission_id 关联角色任务）**

```
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT mission_id, COUNT(*) FROM character_tasks WHERE mission_id IN (...) GROUP BY mission_id;"
mission_1798007918127_12|1
mission_1798252243929_3|1
mission_1798252434286_7|1
```

角色任务行明细（`id | character_id | status | created_at | ended_at | mission_id | output 摘要`）：

| 角色任务 id | 承接角色 | 状态 | mission_id | 产出摘要 |
|---|---|---|---|---|
| `task_1798252230126_6` | `character_1796624114448_2` | completed | mission_1798007918127_12 | 「开工。基线 27c951dc，分支 `stratix/task_1798252230126_6`…」 |
| `task_1798252386551_8` | `character_1796478825289_3` | completed | mission_1798252243929_3 | 「I'll start by confirming my working directory and branch…」 |
| `task_1798252448173_10` | `character_1796562157452_1` | **failed** | mission_1798252434286_7 | 「交付验证失败：bash -c 'cd sprites/hunyuan/v2/closeup && python3 -c …'」 |

**判读**：**交付内容在**（输出、产物、SPEC 正文都在 `prompt` / `output` / `artifacts` 列里）。
第三条是「角色任务 failed ⇒ 编组任务 cancelled 墓碑」的形态（对得上 §2「任务 failed → 编组任务 cancelled」）。

**（d）`task_run_receipts`（每轮受理/结算事实）**

```
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT task_id, state FROM task_run_receipts WHERE task_id IN ('task_1798252230126_6','task_1798252386551_8','task_1798252448173_10');"
task_1798252230126_6|done
task_1798252386551_8|done
task_1798252448173_10|done
```

全表 519 行；三条任务的 `accepted_at` / `settled_at` 齐全（12-26 10:33–11:35）。
⇒ **「这单跑没跑、什么时候结算」这一层可查。**

**（e）`session_events`（会话事件热表）**

```
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT COUNT(*) FROM session_events WHERE payload LIKE '%mission_1798252243929_3%' OR payload LIKE '%mission_1798007918127_12%' OR payload LIKE '%mission_1798252434286_7%';"
0
$ sqlite3 ".../stratix.db.sqlite?mode=ro" \
    "SELECT COUNT(*), datetime(MIN(created_at)/1000,'unixepoch','localtime'), datetime(MAX(created_at)/1000,'unixepoch','localtime') FROM session_events;"
4096|2026-12-26 20:06:14|2026-12-30 00:22:32
```

**两层原因（都探明了，不许含糊）**：
1. **mission 级会话事件本来就不记 mission id**：`session_mission_run_*` 的 payload 是
   `{"title":"任务单：mission_1798560…","participants":[…]}` —— **id 是截断的标题**，不可机读。
2. **热表是滚动窗口**：`MAX_SESSION_EVENTS_PER_INSTANCE = 4096`、`MAX_SESSION_EVENTS_PER_SESSION = 512`
   （`src/core/capacity.ts:65,74`），超限把最老的行**搬进**归档分片再删热表行
   （`src/app/services/persistence/session-event-archive.ts:1-30`）。热表最早只到 12-26 20:06，
   而三条单的会话事件发生在 12-26 上午 ⇒ **早已搬走**。

⇒ **结论：不存在「mission 终态事件流」这个东西**。终态事实的唯一机器可读落点是收尾台账。

### 2.2 `world-snapshot.json`（同目录）

| 项 | 结果 |
|---|---|
| 文件 | `/home/hotjp/Work/stratix-autopilot-data/world-snapshot.json`，313 486 字节，**单行无换行**（`wc -lc` → `0 313486`） |
| 顶层键 | `characters` / `missions` / `pipelines` / `savedAt` / `version` —— **没有历史段、没有归档段** |
| `missions` 数组 | 长度 **100**（= 上限，饱和）；形态 = `{id,title,phase,unitIds,createdAt,priority,brief?,instanceId?,…}` |
| 三条实证 id | `missions[].id` 里**没有**（jq 命中 0） |
| 唯一的文本命中 | `["missions",99,"brief","requirements"]` —— 名册第 100 条的 brief 正文里**提到**其中一条 id（人写的引用），**不是该 id 的条目** |
| 相位分布 | done 58 / cancelled 38 / running 3 / awaiting_review 1 |
| 副本归属 | 全部 `instanceId = "wsp_sandbox"` |

**判读**：**挤出 = 物理移出这份文件**。这份文件是名册视图的落盘形态，不是历史档案。
被挤出的编组任务，其 `title` / `unitIds` / `brief`（建单值）**在这份文件里彻底没有**。

### 2.3 events / audit 流

| 落点 | 规模 | 三条实证 id | 判读 |
|---|---|---|---|
| `<dataDir>/mission-settlements.jsonl` | 724 行 / 718 个不同 id | **全在**（行 515 / 517 / 519） | **终态相位 + 收尾时刻的唯一机器可读落点** |
| `<dataDir>/delivery-mission-bindings.jsonl` | 522 行 | **全在**（各 1 行） | 交付任务 ↔ 编组任务绑定（`taskId` ↔ `missionId` ↔ `instanceId`） |
| `<dataDir>/mission-metadata.json` | 386 条目（上限 512，按 `updatedAt` 淘汰最旧） | **全在**，但内容只有 `{confirmedAt, updatedAt}` | 只存**非相位**字段（priority/labels/brief **补丁**/confirmedAt）；**没改过的 brief 段不在这里** |
| `<dataDir>/gap-ledger.jsonl` | 38 280 行 | 2 / 3 / 2 行 | 错误审计台账；`mission_not_found` 累计 494 条（457 条来自 `stratix_mission_status`） |
| `<dataDir>/delivery-merges-audit.jsonl` | 175 行 | 命中 1 行（`task_1798252386551_8`） | `outcome:"merged"` + `mergeCommit:"0333c252…"` ⇒ **并回结论可查** |
| `<dataDir>/atlas-copilot-audit.jsonl` / `copilot-events.jsonl` | 2011 / 500 行 | 0 | 按 `taskId` 记，不按 `missionId` ⇒ mission 级收尾事件不在此 |
| `<dataDir>/worker-records.json` | 307 KB | 0 | 同上 |
| `/home/hotjp/Work/stratix-autopilot/.stratix/history/session-events-202612.jsonl` | 16 862 行 | 命中 3 行 | **全部是 `task_started` 的 summary 里引用了 mission id**（SPEC 正文），**不是 mission 终态事件** |
| `…/.stratix/history/missions-202612.jsonl`（project-archive 面） | 仅存于 12-15 的未跟踪副本，2 行 | 0 | **设计上就排除终态**：`src/app/services/persistence/project-archive.ts:26-27` 禁止事项第 3 条「**归档已终结的 mission** —— 终态不属于『未终结』」 |
| sqlite `context_archives` 表 | 0 行 | — | 空面 |

**收尾台账原文（三条实证 id）**：

```
$ grep -n -E 'mission_1798252243929_3|mission_1798007918127_12|mission_1798252434286_7' mission-settlements.jsonl
515:{"v":1,"missionId":"mission_1798252434286_7","phase":"cancelled","settledAt":1798253170555}
517:{"v":1,"missionId":"mission_1798252243929_3","phase":"done","settledAt":1798255358800}
519:{"v":1,"missionId":"mission_1798007918127_12","phase":"done","settledAt":1798257521805}
$ wc -l < mission-settlements.jsonl
724
```

**交付并回审计原文**：

```
$ grep -E 'task_1798252230126_6|task_1798252386551_8|task_1798252448173_10' delivery-merges-audit.jsonl
{"kind":"delivery_merge","at":1798255083755,"actor":"external:xunji","taskId":"task_1798252386551_8","branch":"stratix/task_1798252386551_8","baseCommit":"29071b23b63a7714463a17b14a9ea20aeb75ddc0","mergeCommit":"0333c252b8398f2ef7f81b02d384985f703d1703","outcome":"merged"}
```

### 2.4 留存汇总（逐字段：存 / 丢）

| 编组任务字段 | 挤出后还在哪 | 状态 |
|---|---|---|
| `id` | mission-settlements.jsonl / delivery-mission-bindings.jsonl / character_tasks.mission_id | ✅ 在 |
| 终态相位（done/cancelled） | mission-settlements.jsonl | ✅ 在 |
| 收尾时刻 | mission-settlements.jsonl（`settledAt`） | ✅ 在 |
| 名下角色任务（角色/状态/输出/产物） | DB `character_tasks` | ✅ 在 |
| 交付并回结论 | DB `task_run_receipts` + `delivery-merges-audit.jsonl` | ✅ 在 |
| priority / labels / confirmedAt | mission-metadata.json | ✅ 在（上限 512 条，会被淘汰） |
| brief **改过的段** | mission-metadata.json（补丁形态） | ✅ 在（没改过的段不在） |
| **title** | —— | ❌ **丢** |
| **brief 建单值（没改过的段）** | —— | ❌ **丢** |
| **名册单位 unitIds** | —— | ❌ **丢** |
| **depends_on / parent_id / 拆解审计记录** | —— | ❌ **丢** |
| **checkpoints（关单留痕）** | —— | ❌ **丢**（只在名册条目里） |
| createdAt | —— | ❌ 丢（仅能从 id 时间戳推断，**不作为事实**） |

---

## 3. 最小实现方案

### 3.0 探查结论 ⇒ 走「A 为主 + B 补齐」

§2.4 逐字段判定：**数据在**（终态相位、收尾时刻、下属交付、任务↔编组绑定）**且数据丢**
（标题、brief 建单值、名册单位、依赖、拆解记录、检查点）。
所以两段都要：**A 段零新写入**（把已经在的落盘接到查询面），**B 段是一处很小的追加归档**
（把真正丢的那部分补回来）。

### 3.1 A 段：MCP 归档查询面（只读旁路）

**A-1 查询面形状（两选一，推荐 B）**

| 方案 | 改法 | 代价 / 风险 |
|---|---|---|
| **A-1 加参数**（派单点名的那种） | `stratix_mission_status` 的 inputSchema 加 `include_archived`（boolean，缺省 `false`）。单条模式：名册找不到 ⇒ 若 `include_archived=true` 则改查归档面并回「已归档条目 + 终态事实」；列表模式：把归档里的终态条目并入列表（须写明排序口径：归档按 `settledAt` 倒序，名册按 `createdAt` 倒序，**两段各按自己的序**） | 改既有工具的 inputSchema ⇒ 触碰 [docs/MCP-SPEC.md:5777](../../docs/MCP-SPEC.md) v1.54 的「工具面零变更」承诺；缺省 `false` 时行为逐字不变 |
| **A-2 新增只读工具**（推荐） | 新增 `stratix_mission_archive`（条目号取当前最大 +1，排序位插进 mission 域 —— 照 [docs/MCP-SPEC.md:199](../../docs/MCP-SPEC.md) 「只加不删」纪律），入参 `mission_id?` / `limit?` / `instance_id?`，只读 | 既有工具的入参与返回形状**零变更**，v1.54 承诺不破；代价是工具数 +1（worker 面默认不给看，白名单纪律照旧） |

**A-2 读哪个存储**

| 读面 | 落点 | 提供什么 | 现状 |
|---|---|---|---|
| 终态事实 | `<dataDir>/mission-settlements.jsonl`（只追加，718 个不同 id） | 相位（done/cancelled）+ 收尾时刻 | **已在**（核心侧读口现成：`src/core/mission/settlement.ts` 的 `MissionSettlementLedgerPort.read`） |
| 名册条目归档 | `<dataDir>/mission-archive.jsonl`（B 段新建） | title / unitIds / brief 建单值 / createdAt / dependsOn / parentId | 待建 |
| 名下交付 | 生产 DB `character_tasks`（`mission_id` 列） | 角色任务清单 + 状态 + 输出摘要 + 并回结论 | 已在（读口现成） |

**A-3 为什么不动状态机与在办名册语义（「在办一条不丢」铁律不破坏）**

- 归档查询面是**纯只读**：不写 `WorldState`、不碰相位、不发 `HudCommand`、不改 `dropSettledMissions`。
- 「在办的一条不丢」的保证点在 `packages/task-engine/src/mission-machine.ts:1476-1487`：
  `dropSettledMissions()` **只丢终态条**，在办条永远不参与淘汰。归档面**在这条路径之外**，
  不新增任何淘汰点 ⇒ 铁律不受影响。
- 名册容量 `MAX_MISSIONS = 100` **不动**（广播体积铁律，见 [docs/MCP-SPEC.md:4950](../../docs/MCP-SPEC.md)）。
- 读回与关单**不同源**这件事要正面处理：关单守门读的是收尾台账（`core/mission/machine.ts` 的
  `evaluateParentMissionCompletionWithSettlementRuling`），归档查询面**只读不改**，
  绝不参与任何放行裁决 ⇒ 不制造「读回说挡门、关单却放行」那类机器死角。
- **双源真相的口径要写死**：**名册为准、归档只补历史**。归档条目与名册条目不一致时（理论上不该发生），
  以名册为准并在回执里标 `source: "archive"`，不静默合并。

### 3.2 B 段：挤出前把名册条目归档（补上真丢的那半）

**B-1 写点（在哪落）**

- 落点：**终态迁移落地的那一拍**，与既有的收尾台账上报**同一拍** ——
  `src/core/mission/manager.ts:2946-2960` 的 `enteringTerminal` 分支（`outcome.settled` 上报处）。
- **core 零 IO 铁律不许直接写文件** ⇒ 照 `src/core/mission/settlement.ts` 的同款分层：
  core 只定义**类型 + 模块级登记处**，落盘实现在服务侧（`src/app/services/persistence/` 下新增一个
  `mission-archive-node.ts`），由组合根注册（**接线点照 `src/stratix-gateway/service/task-execution.ts:888-919`
  那一处** —— 收尾台账已经在那儿接线了，档案口挂同一个口）。
- **一条只写一次**：终态迁移落地那一刻写一行 ⇒ 写入速率 = 收尾速率，**不随名册容量增长**。

**B-2 落盘形状（照 `delivery-merges-audit.jsonl` 先例）**

```
{"kind":"mission_archive","at":1798257521805,"missionId":"mission_1798007918127_12","instanceId":"wsp_sandbox",
 "phase":"done","settledAt":1798257521805,"title":"…","unitIds":[…],"createdAt":1798252243929,
 "brief":{"requirements":"…","acceptance":"…","deliverables":"…","constraints":"…"},
 "dependsOn":[…],"parentId":null}
```

- **append-only**（只追加、不重写）—— 与 `delivery-merges-audit.jsonl` / `mission-settlements.jsonl` 同纪律。
- 分片可选：按月切（照 `src/app/services/persistence/project-archive.ts:155` 的 `missions-YYYYMM.jsonl` 口径），
  避免单文件无界增长。
- **必须有上限**：按 `mission-metadata.json` 的同款口径（`MAX_MISSION_METADATA_ENTRIES = 512`，
  按时间淘汰最旧并留淘汰水位）—— 否则归档文件随收尾速率**无限增长**，
  违反 [docs/PERFORMANCE_GUIDELINES.md](../../docs/PERFORMANCE_GUIDELINES.md) 的「数据不会无限增长」硬约束。

**B-3 名册保留策略文字（该写进哪份 docs）**

| docs | 写什么 |
|---|---|
| `docs/MCP-SPEC.md` §2.6 / §3.2（保留期段，现文在 :816） | 新增「**保留期之外的可查面**」小节：名册 100 条不变；被挤出的终态条**去哪查**（台账 + 归档 + 角色任务表）；归档查询面是**只读旁路**，不进任何放行裁决 |
| `docs/MCP-SPEC.md` 版本行（现 v1.54 在 :5777） | 新版本行：写清「工具面零变更」或「新增只读工具」+ 行为变更项 + 报告链接 |
| `docs/UBIQUITOUS-LANGUAGE.md` §2 | 新增词条「**编组归档**」「**名册保留期**」+ file:line 出处（该表规矩：每个词条必须给出处） |
| `docs/MISSION-GOVERNANCE.md` | 归档查询口径（谁在什么场景查哪一面）与「名册为准、归档只补历史」的双源口径 |

### 3.3 判不了的点（如实标出，不许含糊）

- 本单**只探查了 `wsp_sandbox` 这一个副本**的数据面；副本隔离口径（同 `MAX_MISSIONS` 每副本）
  意味着别的副本的留存面未核。
- `mission-metadata.json` 与 `mission-settlements.jsonl` 的**条数上限**（512 / 无显式上限）
  决定了它们**各自也会老化**：718 个不同 id 分布在 724 行里，而 `mission-metadata.json` 只剩 386 条
  ⇒ 「历史可查」的**深度**是**有界的**，不是永久档案。这一点必须写进契约文案，否则又是一张空头支票。
- `session_events` / `task_run_receipts` 的**滚动淘汰策略**（`MAX_SESSION_EVENTS_PER_INSTANCE=4096`、
  `MAX_TASK_RUN_RECEIPTS=200` 的进程内账）⇒ 「事件流可查」同样是**近期窗口**，不是全量历史。
- **本单不判**「这些落点是否会在更长的周期内继续存在」—— 那要看各落点的淘汰水位，本单只核了「此刻在不在」。

---

## 4. 风险与不做清单

### 4.1 本方案**不改**什么（明写）

| 不改项 | 依据 |
|---|---|
| **任务状态机**（相位裁决、迁移边、聚合验收门） | 归档查询面是只读旁路；裁决仍只在 `packages/task-engine/src/mission-machine.ts` |
| **在办名册语义**（在办一条不丢、终态按收尾先后排队） | `dropSettledMissions` 与 `manager.ts` 的终态移尾逻辑逐字不动 |
| **容量 100 数值本身**（`MAX_MISSIONS = 100`） | 广播体积铁律，不因归档面而调大 |
| **`stratix_mission_status` / `stratix_world_snapshot` 的既有返回形状** | 只在显式 opt-in（A-1）或新工具（A-2）下增加，不改既有字段与既有键 |
| **收尾台账的既有行格式与写入路径** | `mission-settlements.jsonl` 的 `{v,missionId,phase,settledAt}` 逐字不动 |
| **生产 DB 结构与数据** | 本单只读；实施单也不该改 missions 表（编组任务本就不落库） |

### 4.2 风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| **双源真相漂移** | 名册与归档两处都存终态条目 | 口径写死「名册为准、归档只补历史」；回执标 `source`；归档只读不改 |
| **归档面被当成权威** | 有人拿归档条目去放行/改相位 | 归档读口**只读**、不进任何裁决路径（与 §3.3 一致） |
| **归档文件无界增长** | 收尾速率 ≫ 名册变更速率 | 上限 + 按时间淘汰（照 512 条口径）+ 淘汰水位留痕 |
| **「可查深度有界」被写成「永久可查」** | 台账/元数据/事件流各有自己的老化口径 | 契约文案写明上限与淘汰规则，不空头支票 |
| **探查结论有时效** | 现场数据在滚（12-30 00:2x 快照；7724 实例在跑） | 报告标注探查时刻与命令，实施单须复跑关键命令 |
| **既有缺口面更大** | `mission_not_found` 累计 494 条（457 来自 status） | 本单只报事实与方案；是否批量回补由父会话决策 |

### 4.3 本单**不做**（合同级）

- 零代码改动：未改 `src/`、`packages/`、`package*.json`、`vendor/`；只写了 `reports/` 下两份文件。
- 未写/未删/未 checkpoint 生产 DB（全程 `mode=ro` URI）。
- 未 push / PR / merge；未碰 7724 实例；未在本工作区跑 `npm ci` / `npm install`。
- 未改主检出（`/home/hotjp/Work/stratix-autopilot`）任何文件 —— 只读了它的
  `.stratix/history/session-events-202612.jsonl`（只读打开）。

---

## 5. 复跑清单（抽 2 条复跑即可对数）

```bash
cd /home/hotjp/Work/stratix-autopilot-data
DB="file:/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite?mode=ro"   # 只读 URI（等价 -readonly）

# ① 现场证据：三条 not_found 原始行
grep -E '"tool":"stratix_mission_status","code":"mission_not_found"' gap-ledger.jsonl \
  | grep -E 'mission_1798252243929_3|mission_1798007918127_12|mission_1798252434286_7'

# ② 名册饱和 + 三条 id 不在名册
jq -c '{keys: keys, missions_len: (.missions|length)}' world-snapshot.json
jq -c '[.missions[] | select(.id=="mission_1798252243929_3" or .id=="mission_1798007918127_12" or .id=="mission_1798252434286_7")] | length' world-snapshot.json

# ③ 终态台账：三条 id 全在
grep -n -E 'mission_1798252243929_3|mission_1798007918127_12|mission_1798252434286_7' mission-settlements.jsonl

# ④ DB：没有 missions 表；角色任务行还在
sqlite3 "$DB" "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) LIKE '%mission%';"
sqlite3 "$DB" "SELECT mission_id, COUNT(*) FROM character_tasks WHERE mission_id IN ('mission_1798252243929_3','mission_1798007918127_12','mission_1798252434286_7') GROUP BY mission_id;"

# ⑤ 缺口是面级的
grep -c '"code":"mission_not_found"' gap-ledger.jsonl
```

---

## 6. 术语与出处对照（本文引用的一手出处）

| 词 | 出处 |
|---|---|
| 编组任务 / 角色任务 / 名册 / 收尾 / 交付 | `docs/UBIQUITOUS-LANGUAGE.md` §2 / §3 |
| 名册容量与挤出（FIFO、在办不丢） | `packages/task-engine/src/mission-machine.ts:1476`（`dropSettledMissions`）；`src/core/mission/manager.ts:34-42, 2927-2945` |
| 收尾台账（core 端口 / 登记处 / 落盘） | `src/core/mission/settlement.ts:1-30`；`src/app/services/persistence/mission-settlement-ledger-node.ts:1-30,77`；`src/app/services/mission-settlement-ledger.ts:28` |
| 「库里没有 missions 表」 | `src/app/services/persistence/instance-loader.ts:75` |
| project-archive 只收未终结 mission | `src/app/services/persistence/project-archive.ts:26-27` |
| session_events 滚动归档 | `src/app/services/persistence/session-event-archive.ts:1-30`；`src/core/capacity.ts:65,74` |
| 查询面同源 | `src/stratix-gateway/mcp/tools/mission.ts:1954-2050`；`src/stratix-gateway/mcp/tools/world.ts:348-355`；`docs/MCP-SPEC.md:816` |
| 保留期文档化（v1.53 / v1.54） | `docs/MCP-SPEC.md:816, 5777`；`src/stratix-gateway/mcp/tools/mission.ts:60-70, 1976-1977` |
| 容量上限常量 | `packages/contracts/src/core/types.ts:96`（`MAX_MISSIONS = 100`） |
| 元数据账本（上限 512） | `src/stratix-gateway/mcp/tools/mission-metadata-store.ts:1-40` |
| 错误码文案 | `src/stratix-gateway/mcp/envelope.ts:111-114`；`src/stratix-gateway/mcp/tools/mission.ts:2040-2046` |
