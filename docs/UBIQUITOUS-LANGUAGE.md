# 统一语言（Ubiquitous Language）—— Stratix 派单术语表

> **状态**：术语口径说明（v1.4，2026-12-17，mission_23 一句话建队补 §7b；v1.3 swimlane-v3 泳道编排域）　**性质**：口径文档（不含实现代码）
> **用途**：派单票面长期要求「术语按 docs/UBIQUITOUS-LANGUAGE.md」—— 此前该文件在仓库不存在
> （先例：[docs/deprecations/agent-panel-group-mode.md:83](deprecations/agent-panel-group-mode.md)、
> [reports/weak-model/character-naming-20261213.md:170](../reports/weak-model/character-naming-20261213.md)），
> 本表补上这份缺口。词条按域分组；**每个词条注明出处（file:line）**，出处是词条语义的唯一权威 ——
> 表文与实现不一致时以代码为准（同 [MCP-SPEC §5.4](MCP-SPEC.md) 的裁决口径）。
> 行号对齐分支 `stratix/task_1797197932150_4`（HEAD `bf06ced1`）。

---

## 0. 使用规则

1. 派单票面、SPEC、报告里的领域词**以本表为准**；本表没有的词，第一次出现时就地定义并回头补表。
2. 每个词条的「出处」给出 file:line —— 读语义点出处，不靠本表的转述脑补。
3. 本表是**口径说明**，不是规范：MCP 工具契约的权威描述在 [docs/MCP-SPEC.md](MCP-SPEC.md)，
   交付门禁的权威描述在 [docs/SAC-GATES.md](SAC-GATES.md)，任务工作区生命周期在
   [docs/TASK-WORKSPACE-LIFECYCLE.md](TASK-WORKSPACE-LIFECYCLE.md)。

---

## 1. 总线契约（core ↔ hud ↔ world）

**契约面** — `src/core/types.ts` 是 world 层与 hud 层之间全部通信类型的兼容契约面；core/agent-link、gateway 与 MCP 层都只认这一份。
出处：src/core/types.ts:1-6、src/core/types.ts:103-104。

**WorldState** — 世界状态；core → 两层（hud / world）**全量广播**的唯一真相源。工具返回的一切都能在 WorldState（或其 SQLite 投影）里对上。
出处：src/core/types.ts:6、src/core/types.ts:85；docs/MCP-SPEC.md:3604（§3.1「MCP 不持有自己的真相源」）。

**HudCommand** — hud → core 的写命令联合类型（任务派发 / 编组建查收尾 / 镜头等）；`src/core/types.ts` 第 1707 行起的联合类型。
出处：src/core/types.ts:6、src/core/types.ts:14、src/core/types.ts:1707；docs/MCP-SPEC.md:3604。

**WorldEvent** — world → core 的事件通道。
出处：src/core/types.ts:6、src/core/types.ts:14。

**通信铁律** — `hud → core` 只允许 HudCommand；`world → core` 只允许 WorldEvent；`core → 两层` 只广播 WorldState。任何 hud ↔ world 的直接调用都是架构违规。
出处：src/core/types.ts:13-14。

**窄口端口** — 不走 HudCommand 的程序化写面：core manager 上只暴露一个方法的端口（如 `McpHost.missionWriter` 上的 `MissionManager.dualTrackMission`），既不改总线契约，也不让调用方绕过 core 写面。
出处：docs/MCP-SPEC.md:3489、docs/MCP-SPEC.md:3616。

---

## 2. 编组域（mission）

**编组任务** — 一条解题线的容器：从一份需求派生出的、有相位（draft / pending / running / awaiting_review / done / cancelled 等）的任务整体；由若干子任务（角色任务）构成，全部子任务结算后经**聚合验收门**收尾。
出处：docs/design/2026-12-12-quota-mission-semantics.md:1、docs/design/2026-12-12-quota-mission-semantics.md:9；docs/MCP-SPEC.md:57。

**任务合同** — 派单时随任务下发的结构化约定：写范围（allowed/forbidden）、验收命令（verification commands）、预算与超时、交付声明（如 `allowEmptyDelivery`）；worker 只在合同内干活。
出处：docs/design/2026-12-12-quota-mission-semantics.md:9、docs/design/2026-12-12-quota-mission-semantics.md:199（重派语义「同 `missionId`、同 SPEC 文本与版本基线」）；docs/MISSION-GOVERNANCE.md:29（「交付合同声明了 `allowEmptyDelivery`」）。

**brief 四段** — 方案的结构化正文契约：requirements / acceptance / deliverables / constraints，四段全部必填；双轨派生时是各轨道共享的同一份需求。
出处：docs/MCP-SPEC.md:3436、docs/MCP-SPEC.md:3481（「四段全部必填」）。

**确认开工（confirm）** — 编组任务从 `pending` 转 `running` 的唯一迁移：core 状态机只认 `pending`；确认 = 接单并开工，**确认不派活** —— 具体做什么仍要派带 `mission_id` 的角色任务（双轨轨道还须补派执行单，见 [MCP-SPEC §2.56「轨道执行单派发」](MCP-SPEC.md)）。
出处：docs/MCP-SPEC.md:993（§2.14 边界）；docs/MCP-SPEC.md:3439。

**收尾** — 编组任务落终态（`done` / `cancelled`）；前提是全部子任务「已结算」（进终态），判据单源 `isTerminalPhase`。
出处：docs/design/2026-12-12-quota-mission-semantics.md:19（「任务 failed → 编组任务 cancelled 的判定链」）；docs/MCP-SPEC.md:3439、docs/MCP-SPEC.md:4096（v1.57「已结算」口径）。

**墓碑** — 已开工编组任务的终态残留：**撤掉（remove）**针对从未开工的（`draft`/`pending`），不留墓碑；**叫停（cancel）**针对已开跑的，留一条 `cancelled` 终态墓碑（历史不改写）。
出处：docs/MCP-SPEC.md:57、docs/MCP-SPEC.md:1044。

**聚合验收门** — 父编组任务的关单守门：全部子任务进终态（`done` / `cancelled` 都算已结算）才放行收尾；缺失 child 仍挡门。
出处：docs/MCP-SPEC.md:4096（v1.57）、docs/MCP-SPEC.md:3439。

---

## 2a. units 记名语义与跨车道改派（task_1797856647383_22 增补）

> 本节是「units 判据」的**权威出处**；docs/MISSION-GOVERNANCE.md 的「units 记名判据与跨车道
> assign 语义」小节与本节同一口径、引用本节。

**编组单位名单（units）** — 建单时的**记名（roster record）**：把选中的单位记到编组任务名下，
可读（状态 / 看板 / 面板可见性）、可作为派单**偏好**与改道候选，**不是派单闸** ——
`stratix_task_assign` 挂 `mission_id` 时不校验承接角色是否在名单里，名单外角色（跨车道）挂载照样受理；
**名单可改，但只在 `draft` / `pending` 相位**（`stratix_mission_update` 的 `units` 入参，替换语义；
场上没有的单位 id ⇒ `invalid_arguments`，改名单**不静默剔除**）—— 确认后（`confirmed` / `running`）
名单已生效、不可改，要换车道走 `stratix_mission_withdraw` 撤回确认退回 `pending` 再改。
出处：src/stratix-gateway/mcp/tools/mission.ts（mission_update 的 `units` 入参与名单落地，@since task_1798080315930_23）；
src/stratix-gateway/mcp/tools/task.ts:2571（assign 挂 mission_id 只查存在性与相位）、src/core/task/manager.ts:184（「core 不裁决关联关系」）；
src/stratix-gateway/mcp/tools/unit-balance.ts:130（missionRosterCharacterIds：名单 → 均衡偏好）、packages/task-engine/src/mission-machine.ts:906（nextAutoReassignUnit：名单 → 改道候选）。

**跨车道挂载（cross-lane assign）** — `stratix_task_assign` 把带 `mission_id` 的角色任务派给
编组名单之外的角色：合法（记名判据的直接推论），聚合语义不变 —— 任务 completed 后编组走既有
settle（running → awaiting_review），`done` 仍只认显式 `stratix_mission_complete`。
出处：docs/MISSION-GOVERNANCE.md「units 记名判据与跨车道 assign 语义」小节；
src/stratix-gateway/service/mission-report.ts:482（completed ⇒ settleMission）。

**白占名额（not_dispatched / settled_not_closed）** — 在制占用里「该收 / 该改派」的两档：
确认后从未派出角色任务（名下 0 挂载）、或挂载全部终态但编组没收尾。改派优先（跨车道 assign /
`stratix_mission_withdraw` 撤回重派），cancel / halt 是兜底 —— 逐档建议见 `stratix_mission_ready`
回执 `wip_occupants[].settle.note`（投影层口径见 src/stratix-gateway/mcp/tools/governance.ts 的 occupantAdvice）。
出处：src/core/mission/wip.ts:73（WipOccupancyReason）、src/core/mission/wip.ts:150（occupancyReason）。

---

## 3. 任务域（task）与交付

**结果信封** — 任务终态后的结构化读回：状态、交付工作区（`workspace.headCommit` / `workspace.baseCommit`）、验证结果、`g2` 门禁段等；HTTP 面 `GET /api/tasks/:id/result` 的 `data` 就是它。
出处：docs/TASK-RESULT-ENVELOPE.md:1、docs/TASK-RESULT-ENVELOPE.md:5；docs/UNMERGED-DELIVERY.md:17-18。

**死因信封** — 失败任务的类型化死因回执：结果信封携带 `failureCode` 与一行死因摘要；启动失败时另有一份带完整首行 + stderr 尾部有界摘录的死因信封（限流路径不经过它，文案逐字不变）。
出处：src/app/__tests__/restart-reconciliation-delivery.test.ts:134；src/app/__tests__/cli-transport-spawn-failure-evidence.test.ts:2-5、src/app/__tests__/cli-transport-spawn-failure-evidence.test.ts:166；src/app/services/cli-transport/runtime.ts:762。

**门禁（G1–G5）** — 交付验收门：验收命令（typecheck / lint / test 等）在任务 worktree 内真实执行，全绿才算过；总原则「门禁不挡交付」—— 前置不满足按 `skipped` 放行只记日志，但门禁失败 ⇒ 任务 failed。派单语境的「门禁五条」即验收命令清单。
出处：docs/design/2026-12-12-quota-mission-semantics.md:9、docs/design/2026-12-12-quota-mission-semantics.md:322；docs/SAC-GATES.md:1、docs/SAC-GATES.md:20-21；docs/TASK-RESULT-ENVELOPE.md:26。

**留证** — 失败/死亡时的证据保全：现场保存提交（WIP）、`workspace.diff`、`session.log`、限流失败追加上游原文行与结构化证据（`RateLimitFailureEvidence`）；事后可回放、可审计。
出处：docs/design/2026-12-12-quota-mission-semantics.md:49、docs/design/2026-12-12-quota-mission-semantics.md:53、docs/design/2026-12-12-quota-mission-semantics.md:70；src/app/services/task-service.ts:3697、src/app/services/task-service.ts:5684。

**合同一致性预检** — 派单入口的一道闸：验收命令里 jest（含 `npx jest`）的**位置参数** = 被验证命令显式引用的仓内路径；引用路径必须落在**写范围**（allowedPaths）之内（路径段前缀包含或精确相等），越界即零副作用拒派（不建单、不建工作区、不占角色、不起 CLI）。`allowContractMismatch`（脚本旗标 `--allow-contract-mismatch`）是它的**逃生门**：显式 true 只豁免本预检，放行必须留痕（审计台账 + 回执 `contract_mismatch_exemption` 键），**不豁免 G2**。
出处：src/stratix-gateway/mcp/tools/contract-consistency.ts:239；src/stratix-gateway/mcp/tools/task.ts:1518；scripts/stratix-dispatch.py:1764；docs/MISSION-GOVERNANCE.md:262。

**墙钟超时（wall_clock_timeout）** — 任务级失败码：**合同墙钟预算用完**（合同到期时进程还活着，driver 到点终止）。runtime 文案「墙钟超时，已终止进程（合同 timeout-ms=…，实际存活 …ms）」被任务结算面剥头接任务级前缀「墙钟超时：」，`taskFailureCode` 据前缀判本码；且进运营死因名单（该名单的第 4 个成员：车道拉起失败 / 输出预算耗尽 / 墙钟截断之后；第 5 个成员是**上游限流 `rate_limited`**）。与「CLI 上游调用超时」是两回事：预算用完 ≠ 上游不干活。失败码词表（`TaskTransportErrorCode` 8 码）**零改动**——本码只活在任务结算面，不进 transport 词表。
出处：packages/task-engine/src/result.ts:229、packages/task-engine/src/result.ts:291；packages/task-engine/src/mission-deferral.ts:96（运营死因名单**单一出处**）；src/app/services/task-service.ts:8799-8806；src/app/__tests__/task-failure-three-state.test.ts:1。

**上游限流（rate_limited）** — 任务级失败码：**上游模型端限流 / 配额耗尽**（HTTP 429；计划级配额耗尽时上游带厂商尾码 2056「已达到 Token Plan 用量上限」）。任务失败输出首句「CLI 触发上游限流：」⇒ `taskFailureCode` 据前缀判本码；**归因在「上游容量」，不在「这单做砸了」** ⇒ 进**运营死因名单第四类** ⇒ 角色任务 failed 时**编组相位回 `pending` 可再次重派**（不连坐 `cancelled`；**不自动换车道**，改派决策留父会话）。失败码词表（`TaskTransportErrorCode` 8 码）**零改动**——本码活在 transport 词表与任务结算面两处既有位置。
出处：packages/task-engine/src/result.ts:294、packages/task-engine/src/task-failure-text.ts:65；src/app/services/cli-transport/rate-limit-breaker.ts:55；packages/task-engine/src/mission-deferral.ts:96（**名单单一出处**，@since task_1797882798390_22）；src/core/mission/failed-delivery-disposition.ts:156（src 侧别名）、:366；docs/MISSION-GOVERNANCE.md:679。

**CLI 上游调用超时（call_timeout · marker-field）** — CLI 进程的**上游调用**超时（上游模型不吐 token / 看门狗到点），上游自报形态如「调用超时:120000ms 无输出」。落点仍是 transport 词表的既有成员 `timeout`（legacy 语义收窄为专指这类上游超时），**不改码、不扩词表**；用事件上的结构化标记 `callTimeout: 'call_timeout'`（可选字段，marker 先例 = `adapterCapability`）区分于 driver 墙钟超时。marker-field 而非扩词表的取舍：transport 词表被 chat-service ERROR_LABELS（穷举 Record）与 task-engine 镜像词表（钉死断言）跨层消费，扩成员会编译期传导进改动面之外（R1 教训）。
出处：src/app/services/cli-transport/transport.ts:288、src/app/services/cli-transport/transport.ts:483；src/app/services/cli-transport/adapters/dsh.ts:320、src/app/services/cli-transport/adapters/dsh.ts:373；src/app/__tests__/task-failure-three-state.test.ts:1。

## 3b. 扇出前成本预估与两道闸（task_1797908333930_10 增补）

**扇出前成本预估（fanout cost estimate）** — 派单**受理面**按「缓存命中 / 未命中」两档单价估出这一扇出大约要花多少 token：两档单价缺省 7000 / 98000 token（需求监测第 6 期 §5 实测量级：缓存命中只读回 7k、未命中新写 98k），扇出条数取「派单方显式声明 > 提示词里的显式扇出声明扫描 > 缺省 1」。数字随受理回执回显（`fanout_cost_estimate`），并**落进同一本 usage 账**（预估记录带 `estimate` 键，**不算消耗**）—— 读口 `stratix_usage_list` 的 `estimates` 段据此回答「当时预估 vs 后续实耗」。**不进执行面**（spawn 那侧是 cli-transport 的活）。
出处：src/core/usage/fanout-cost.ts:46、:86、:138；src/core/usage/usage-extract.ts:80；src/stratix-gateway/mcp/tools/fanout-cost-preflight.ts:523、:575；src/stratix-gateway/mcp/tools/task.ts:2186、:3414；src/app/services/usage-reading.ts:336；src/stratix-gateway/mcp/tools/usage.ts:235、:307。

**扇出成本闸（两道 · 受理面）** — ① **80% 预算阈值闸**：本实例近 N 天（缺省 7 天）滚动窗口内累计 token 消耗达预算（缺省 250000000）的 80% ⇒ **零副作用阻断**（不建单、不起 CLI、不动编组相位）并经既有询问通道（副驾事件档案的 `task_question` 包）请示 owner；② **超扇出闸**：单 prompt 扇出的子 agent 数超上限（缺省 5，参照民间方案「超 5 子 agent 询问」）⇒ 同一通道询问 owner。两道闸**可配置、可关**（预算 / 上限传 0 = 关闸）；逃生门 `fanout.allow_overrun=true` 放行但**必须留痕**（warn + 回执 `fanout_gate` 键），且不再重复投递提问。
出处：src/core/usage/fanout-cost.ts:217、:263；src/stratix-gateway/mcp/tools/fanout-cost-preflight.ts:64、:72、:262、:345；src/stratix-gateway/mcp/tools/task.ts:3414。

**累计消耗口径（实例 · 滚动窗口 · token-only）** — 预算闸的读数口径，三句话写死：**实例**（副本）归属（受理面握得住的口径；项目 id 要经 workspaces.json 第二跳，缺维归 `(unknown)`，闸会算不准）+ **近 N 天滚动窗口**（账本按天分文件，窗口只是按同一天键过滤，不新造数据源）+ **token-only**（input + cached + output，不折算金额）。读既有 usage 账本（`host.readUsageLedger`）；读不到（无读口 / 读抛错）⇒ 按「读不到 = 没发生过」放行，真实消耗照样进账、照样查得到。
出处：src/stratix-gateway/mcp/tools/fanout-cost-preflight.ts:216；src/core/usage/fanout-cost.ts:217；src/app/services/usage-reading.ts:336。

---

## 3a. 模型事实域（名义 / 实跑 / 切换事件）　@since task_1797910368377_15

**名义模型（nominal model）** — 任务**请求**的那个模型（角色档案里的 `model`）：请求侧事实。它是「本来打算用谁」，**不等于**实际跑了谁 —— 实跑模型见下条。读不到（角色没绑模型 / 档案缺失）⇒ null（**如实说没有**，绝不拿别的模型冒充实跑）。
出处：src/core/usage/model-switch.ts:60（`ModelSwitchEvent.nominalModel`）；src/app/services/task-service.ts:7289（`nominalModelOfTask`）。

**实跑模型（actual model）** — CLI **自报**的本次实际使用的模型（usage 回执 / 信封顶层那个 `model`）：实跑侧事实。**只搬运上游自报的** —— CLI 没报就没有这一格（面板显示「实跑未回报」），**绝不拿请求的模型冒充**。落点：transport 事件词表上的可选键 `TransportUsageFields.model`（`done` 事件也带上它，看 `done` 的调用方不必逐条翻 message / error）。
出处：src/core/usage/model-switch.ts:60（`ModelSwitchEvent.actualModel`）；src/app/services/cli-transport/transport.ts:342；src/app/services/cli-transport/runtime.ts:1699。

**模型切换事件（model switch event）** — 路由**变了**的那一拍产出的结构化事实（**不可静默**）。四个触发源：`usage_receipt`（回执自报的实跑 ≠ 名义）、`binding_unsupported`（角色绑了模型但这家 CLI 不支持指定模型）、`channel_fallback`（车道预热探针报败、按显式 opt-in 降级放行）、`breaker_reroute`（熔断探活放行）。事件的落点有**两处**且同源：既有会话事件面（`recorder.step(taskId, '模型切换', …)`）+ 模型事实台账。
出处：src/core/usage/model-switch.ts:40（`MODEL_SWITCH_SOURCES`）、:45（`MODEL_SWITCH_SOURCE_LABELS`）、:131（`resolveModelSwitch`）；src/app/services/task-service.ts:7317。

**模型事实（model fact · 台账）** — 一条任务**当前**的模型读数：名义 + 实跑**双字段** + 是否切换过 + 切换次数（切换次数记在计数列，不按事件无界堆行）。合并口径只有一处（`mergeModelFact` / `noteActualModel`，core 纯模型）；落库面是独立表 `task_model_facts`（**一任务一行、覆盖写**；不进 `character_tasks` 的列 —— 那张表的 DDL 与 `StratixDatabase` 镜像同构、加列要连那份一起动）。
出处：src/core/usage/model-switch.ts:159（`ModelFact`）、:199（`mergeModelFact`）；src/app/services/persistence/task-record-dao.ts:762（`TASK_MODEL_FACTS_TABLE`）、:822（`upsertTaskModelFact`）。

**面板同源（panel same-source）** — 面板显示「名义 / 实跑 / 有没有换过」时**只准**用 `modelFactView` 投影读出来的读数（core 的纯函数 `projectModelFact`，无自持状态）⇒ 面板**不许**自持第二份模型状态（否则就会出现「Usage 面板一个模型、Messages 面板另一个模型」的互斥）。台账那一行变了 ⇒ 面板读数随之变（读口不是快照、不是缓存）。
出处：src/core/usage/model-switch.ts:255（`ModelFactView`）、:271（`projectModelFact`）；src/app/services/task-service.ts:3798（`modelFactView` 读口）；src/app/__tests__/model-panel-same-source.test.ts:1。

---

## 4. 工作区与交付血统

**写范围** — 任务合同里允许写入的 repo-relative 路径清单（`allowed`，可派生同目录树 `__tests__` 缺省白名单）与禁止清单（`forbidden`，优先于 allowed）；范围外交接产物只列清单不落盘，收尾快照由机制自动生成。
出处：src/app/services/task-service.ts:1377；scripts/stratix-dispatch.py:9-11、scripts/stratix-dispatch.py:67、scripts/stratix-dispatch.py:200；docs/UNMERGED-DELIVERY.md:3。

**import 贯通面（import 贯通面派生）** — worker 改了 A，A `import` 的 B 也必须跟着改的那一面（签名 / 类型 / 导出面一动，依赖它的文件就得跟着动）。它**枚举不出来**：取决于这一轮实际改了哪些文件与它们之间的 import 关系，派单那一刻不存在这张表 ⇒ 人工白名单漏掉的那条在交付审计就是 `write_scope_violation`（好交付被冤杀）。**合同派生写范围** = 按「改动集 × import 图」现算这张表：种子 = 改动集 ∩ 人工白名单，沿 import 边广度优先（可传递），`forbidden` 压制优先，只开改动集内的面，且**派生目标必须在派单基点就存在于仓里**（凭空造出来的新文件不派生）⇒ **生效写范围 = 人工白名单 ∪ 派生路径**。它**只补白名单**（G2 的裁决函数与 `forbidden` 判定一字不改），派生放行逐条留痕（审计 `derivedScope` 键 + `derived-scope.jsonl` 台账：哪条派生路径 ← 哪个改动文件引出、说明符原文、依据链）。
出处：src/app/services/task-derived-scope.ts（判据：`deriveImportSurfaceScope` / `resolveImportTargetInRepo` / `matchRepoPathCandidate`）；src/app/services/task-derived-scope-node.ts（读仓内 import 图 + 台账落盘）；src/app/services/task-delivery-node.ts（G2 交付审计接线 + `derivedScope` 留痕）；src/app/services/task-workspace-lifecycle-node.ts（收尾暂存范围接线）；docs/MCP-SPEC.md §3.9；docs/MISSION-GOVERNANCE.md「合同派生写范围」小节。

**收尾快照（WIP 快照）** — 任务终态时在托管目录自动执行的 WIP commit 及其证据（`commit.txt` / `workspace.diff` / `session.log`）；只发生在托管目录，主检出不执行 `git add/commit`。
出处：docs/TASK-WORKSPACE-LIFECYCLE.md:21、docs/TASK-WORKSPACE-LIFECYCLE.md:22。

**续 WIP 派单（continueFromTaskId）** — 基点的另一种说法：给出**上一轮任务的任务号**，新任务从该任务**登记处**的 WIP 快照提交起（基点 = 那笔提交，分支名照常 `stratix/<新任务号>`），交付门禁 G2 的有效基点随之变成那笔提交。用途：续 WIP / 返修链免去「手抄上轮 WIP sha → 走 `--base-ref`」那条**绕开登记处防伪造校验**的路（基点由调用方自报 ⇒ 登记处那道闸形同虚设）。基点**只认登记处的 WIP 快照提交**（防伪造基点）：登记处没有可续的 WIP（零改动 / 还没落终态 / 收尾提交是 worker 自己的提交 / 该提交在当前派单根不可达）⇒ 零副作用拒收并指路改用 `workspace.base_ref`。与 `workspace.base_ref` **互斥**（基点只有一个说法）—— 派单入口旗标 `--continue-from-task-id`（m45 · task_1797884560491_8）与 `--base-ref` 同给即在**入口预检**拒收（退出码 2、零 MCP 调用）；给了旗标 ⇒ 请求体里**不出现** `workspace.base_ref` 键，不给 ⇒ 请求体里**不出现** `continueFromTaskId` 键（既有请求形状逐字不变）。续接单的写范围由本单合同自声明，续 WIP 预检（同基压着越界改动那道闸）对续接单整段跳过 —— 那批改动已经**在基点里**了，不是压在上面；G2 的事后审计口径一字不动。
出处：src/stratix-gateway/mcp/tools/task.ts:539（readContinueFromTaskId）、:575（resolveContinueBase）、:2113（schema）、:2282（与 base_ref 互斥）；scripts/stratix-dispatch.py:2551（旗标）、:2686（入口互斥预检）、:2942（请求里不发 base_ref）、:2970（透传 continueFromTaskId）；docs/TASK-WORKSPACE-LIFECYCLE.md:23。

**附加可写仓** — 任务合同里点名的、**任务工作区之外**的那些仓（world 仓 / LPC 素材仓）；沙箱给它们各开一个**可写**洞（bwrap `--bind`），worker 在里面 `git switch -c` / `git commit` 写 `.git/refs` 才不撞只读根。派单入参 `workspace.extra_rw_paths`（广播拼写 `extraRwPaths`）⇒ 落进任务合同 `TaskWorkspaceSpec.extraRwPaths` ⇒ 经 `executionOptionsFor` 进 `SpawnOptions.extraWritableDirs` ⇒ 进沙箱可写清单。口径：缺省**不物化**（不带 ⇒ 沙箱清单逐字不变）；路径必须绝对路径、禁 `..` 段、禁 `.git` 段、禁 `/`、禁落在 `/proc`·`/dev` 之下（非法 ⇒ 派单面零副作用拒收）。它只扩**可写面**，仓里的改动另由「**附加仓改动审计**」留痕（G2 的仓内越界判定仍只管任务工作区）。
出处：packages/task-engine/src/types.ts（`TaskWorkspaceSpec.extraRwPaths`）；src/stratix-gateway/mcp/tools/task.ts（`readExtraRwPaths`）；src/app/services/cli-transport/sandbox-whitelist.ts（`checkExtraWritablePath` / `buildSandboxWhitelist`）；src/app/services/task-service.ts（`executionOptionsFor`）；docs/SAC-SANDBOX.md §2.1。

**附加仓改动审计（extra repo audit）** — 一条任务在**附加可写仓**里到底改了什么的那份留痕：按仓列出**未跟踪 / 已跟踪脏改 / 提交面**三段路径事实与计数，零改动就如实记成零。口径：① **归因靠派单时基线** —— 附加仓是共享检出，派单前就可能带着别人的脏改，所以派单瞬间拍一张基线（HEAD + 脏路径）存到 `task-extra-rw/<任务号>.json`（**不进交付证据目录** —— 那儿的非空文件会被回收器当成「有交付证据」）；交付时拿**当前面 − 基线面**才算这条任务的账；② **提交面必看** —— worker 在附加仓里 `git commit` 过，交付时工作树是干净的 ⇒ 只看 `git status` 会全漏，所以要并上 `git diff --name-only <基线HEAD>..<当前HEAD>` 的提交面路径；③ **写域声明可对齐合同** —— 派单合同可按仓点名「这个仓只许改这些子路径」（`workspace.extra_rw_scope`），审计按声明判在界/越界并记越界项；没声明 ⇒ 该仓按整仓口径判（改动全算在界）；声明里点了**没在 `extra_rw_paths` 里点名**的仓 ⇒ 派单面零副作用拒收；④ **判不了就说判不了** —— 仓不是 git 仓 / git 不可用 / 提交面 `git diff` 失败（基线提交不可达）⇒ 该仓记「不可用」（或判不完整），不猜、不把「看不见」说成「没改」；**派单时没采到基线**（老任务 / 采基线失败）⇒ 改动**无法归属** ⇒ 该仓同样记「不可用」，**既不说零也不说改动**（存量脏账记到本单头上是误伤，说零是撒谎）；⑤ **零改动形状不变** —— 附加仓没改动时，交付回执**不带**这个键、审计留痕记零，探针式零改动任务的交付形状逐字不变；⑥ **计数照实、明细封顶** —— 单仓明细路径上限 200 条（超出打 `truncated`），计数永远是真的。
出处：src/core/dispatch/extra-repo-audit.ts（判据：`auditExtraRepo` / `auditExtraRepos` / `diffExtraRepoChanges` / `normalizeExtraRepoScopeDeclaration`）；src/stratix-gateway/service/extra-repo-audit.ts（跑 git 的一层：`captureExtraRepoBaseline` / `scanExtraRepo` / `createExtraRepoBaselineNode` / `createExtraRepoAuditNode`）；src/stratix-gateway/mcp/tools/task.ts（`readExtraRwScope` 派单面声明校验）；src/stratix-gateway/mcp/tools/pull.ts（`auditExtraReposOnDelivery` 交付回执）；src/stratix-gateway/service/retained-workspace-reclaim.ts（回收判据读留痕）；docs/MISSION-GOVERNANCE.md「附加仓改动审计」小节。

**血统（delivery lineage）** — 一份已完成交付是否已并回基线的判定：`git merge-base --is-ancestor <head> <base>`，head/base 取每条交付**自己的**结果信封 `workspace`（不拿 origin/master 一刀切）；三态 merged / unmerged / unknown，判不了不猜。
出处：docs/UNMERGED-DELIVERY.md:1、docs/UNMERGED-DELIVERY.md:3、docs/UNMERGED-DELIVERY.md:13-19；src/app/services/task-service.ts:2705（`createGitDeliveryLineageProbe`）。

**读口** — 只读的判定/查询面：结果读口（`stratix_task_result`）、未并回交付清单（`stratix_unmerged_deliveries`）等；读口不推进编排、不派新单。
出处：docs/TASK-RESULT-ENVELOPE.md:1、docs/TASK-RESULT-ENVELOPE.md:28；docs/UNMERGED-DELIVERY.md:3、docs/UNMERGED-DELIVERY.md:43。

**写面** — 改状态的入口：HudCommand 写命令或 core manager 窄口端口；「读口不依赖 worktree 存在」「写面一次原子落库」是两条常引用的纪律。
出处：docs/UNMERGED-DELIVERY.md:43（读面拼装）、docs/MCP-SPEC.md:3489（写面窄口）、docs/MCP-SPEC.md:3616。

**交付状态（failed 交付的交付状态维）** — 一次失败**留下了什么**：三态 `formed`（快照已成形：工作区分支长出过提交，`head ≠ base`）/ `none`（零交付：`head == base`）/ `unknown`（判不了：提交指称不可用）。它是编组相位判据的第二维（第一维 = 失败分类码）：零交付 ⇒ 编组回 `pending` 可重派（不连坐 `cancelled`）；快照已成形 ⇒ 编组落 `awaiting_review` 待父会话裁决。
出处：src/core/mission/failed-delivery-disposition.ts:41（类型）、src/core/mission/failed-delivery-disposition.ts:67（`failedDeliveryState`）、src/core/mission/failed-delivery-disposition.ts:142（`failedDeliveryVerdict`）、src/core/mission/failed-delivery-disposition.ts:233（`missionDispositionForFailedTask`）；docs/MISSION-GOVERNANCE.md「failed 交付的编组相位判据（交付状态维度）」小节。

**原生并回（failed 交付）** — 把一次**失败**留下的交付快照并回基线的产品动作：`stratix_delivery_merge` 带 `merge_failed=true` ⇒ 产品自己 `git merge --no-ff` 并记台账（回执 `source=failed_merged`），取代「父会话手工合并 + `rescue=true` 补台账」两步绕路。资格门三道：快照成形 / 门禁证据**不是红的**（g2 或 postMortem 段存在且 status ≠ passed ⇒ 拒；没有门禁段 ⇒ 放行，由父会话这次显式调用裁决）/ 失败码不是门禁红。
出处：src/stratix-gateway/mcp/tools/orchestration.ts:447（`judgeFailedGateEvidence`）、src/stratix-gateway/mcp/tools/orchestration.ts:758（通道分支）；docs/MCP-SPEC.md §2.64。

**报告落盘纪律（边跑边写）** — 派单面与 worker 面的写作纪律：**报告在门禁通过后、快照前落盘（边跑边写）** —— 门禁一过就写第一版报告、提交前把报告落盘、全程边跑边写，不要攒到最后一次写。why：真机 m35 门禁全绿后死在「写交付报告」步，快照已成形但报告还没落盘。
出处：docs/MCP-SPEC.md §2.2（派单面）、docs/MISSION-GOVERNANCE.md「报告落盘口径（边跑边写）」小节。

**基点重叠面（baseline overlap，m12）** — 沙箱只读 `.git` 语义下 worker 替代「合并基线」的**只读记录义务**：开工基点（`git merge-base HEAD <基线>` 的 sha）、与基线的 behind/ahead（`git rev-list --count` 两侧）、重叠面论证（自己改动的文件对照基线上未并回提交的改动文件）——**零重叠或论证充分即交付**；基线落后由父会话 union 合并兜底，是预期路径。worker **不执行** git merge / fetch（沙箱 `.git` 只读、物理不可达，实证 task_1797881328461_13），也不把 merge 失败记成任务失败。
出处：scripts/stratix-dispatch.py:782（`WORKER_MERGE_STEP_GUIDANCE` 标准文案）、scripts/stratix-dispatch.py:809（基线漂移警告判定）、scripts/stratix-dispatch.py:829（警告文案）、docs/MISSION-GOVERNANCE.md「沙箱只读 .git 语义：worker 不做基线合并（m12）」小节。
## 4b. 发版漂移与发版执行面（task_1797886721654_14 增补）

**发版漂移** — 运行中的实例相对集成分支（`origin/master` / `master` **就新者胜**）**落后几个合并**的活事实：运行提交取 `captureRuntimeIdentity()` 的 `commit`（与 `GET /api/health` 的 `health.commit` **同一份**）；计数单位 = 基线**首父链**上并进来的合并提交（master 并了谁）；清单 = 短 sha + subject 摘要，最多 20 条（超出置截断标记，**计数仍是全量真数**）。**只读**：不 fetch（基线是本地已知的 origin/master，不是远端实时状态）、不重启、不改任何 git 引用。**算不出就报算不出**（`internal_error` + `details.reason`），不回「清单为空 + 计数 0」冒充同步。
出处：src/stratix-gateway/service/release-drift-node.ts:34（上限 20）、:46（两条基线引用）、:161（清单解析）、:219（漂移判定）；src/stratix-gateway/mcp/tools/release.ts:34（工具）；src/stratix-gateway/index.ts:1119（接线，runtime_commit 与 health.commit 同源于 runtime-identity.ts:23）；docs/MCP-SPEC.md §2.76。

**发版执行面** — 把运行中的实例切到新提交的动作：`stratix_release_deploy`（重启通道 + health.commit 固定预算核对；核对失败现场保留、绝不自动回滚）。它与**发版漂移**（只读查询面）**分开立、互不越界**：漂移读口**绝不自动触发发版**（读面必须零副作用），发版面也不负责回答「落后几个」。
出处：src/stratix-gateway/mcp/tools/orchestration.ts:856（`releaseDeployTool`）；src/stratix-gateway/service/release-deploy-node.ts:116（`createReleaseDeployNode`）；docs/MCP-SPEC.md §2.65；docs/MISSION-GOVERNANCE.md「发版漂移可观测与发版执行面」小节。

---


## 5. 方案双轨（dualtrack）

**双轨（dualtrack）** — 把**同一份方案需求**同时派给 2–3 个**不同 agentKind**（不同模型族）的角色独立解题，一次原子落库；轨道之间无依赖，同族两条轨道不是双轨。
出处：docs/MCP-SPEC.md:3429、docs/MCP-SPEC.md:3433、docs/MCP-SPEC.md:3437。

**轨道** — 双轨里的一条独立解题线：一条角色子任务 + 唯一 label；brief 自动加轨道标注（`【双轨·<label>】`）与独立解题铁条（禁止读取另一轨道的分支/工作区/结果）。
出处：docs/MCP-SPEC.md:3433、docs/MCP-SPEC.md:3438。

**twin** — 互为对照的轨道子任务 id 对：两条轨道 = 1 对，三条轨道 = 3 对两两配对（每一对都可比对，单列「主副」会把其中一轨降级成陪跑）。
出处：docs/MCP-SPEC.md:3517（返回示例 `twins` 段）及其后说明行。

**轨道执行单** — 双轨派生只物化轨道**子任务**，不自动产生可执行的角色任务；confirm 之后还需经 `scripts/stratix-dispatch.py assign --mission-id <轨道id>` 补派执行单，否则轨道停在 `running` 而无执行体（2026-12-14 真机实测）。
出处：docs/MCP-SPEC.md §2.56「轨道执行单派发」段；scripts/stratix-dispatch.py:8-11。

**合成记录** — 双轨收束的落盘件：`<dataDir>/dualtrack/<mission_id>/synthesis.json`（version 递增）+ `audit.jsonl`（append-only，每行带该稿 sha256）；工具只做确定性的事，**语义合成是模型活**。
出处：docs/MCP-SPEC.md:3541（§2.57 落盘段）、docs/MCP-SPEC.md:4097（v1.56）。

---

## 6. 中世纪小镇与任务投影（task-214）

**中世纪小镇** — 统一世界观名，弃用「夜班工匠港」；完整叙事为「中世纪小镇：与工匠伙伴对话的经营剧」。项目 = 小镇，Mission = 街区，设施 = 工作地点，窗 / 工位 = 角色任务。品类是**实时舞台 × RPG 交互语法**，产品名「指挥台」不变。
出处：reports/design/task-214/concepts/SYNTHESIS.md:7、reports/design/task-214/concepts/SYNTHESIS.md:106。

**依赖投影（dependsOn）** — 角色任务的真实前置任务 id 集；工序链自下而上由它生成，项目类型包不预置顺序。所有上游都存在且 `completed` 才点亮下游工位，缺失不按完成处理。
出处：packages/task-engine/src/types.ts:222、packages/task-engine/src/task-machine.ts:120、src/world/objects/task-building.ts:127。

**驳回（rejected）** — 对待批计划的显式否决，不是任务失败：保持 `awaiting_approval`，写 `rejectedAt` 并发 `task.rejected`，不触发失败结算。
出处：packages/task-engine/src/task-machine.ts:196、src/core/task/manager.ts:806、src/app/services/task-service.ts:5290。

**重提（resubmitted）** — 驳回后提交修订计划的动作；仍保持待批，`resubmissionCount` 递增，并作为独立时间线事件留痕。
出处：packages/task-engine/src/task-machine.ts:200、src/core/task/manager.ts:819、src/app/services/task-service.ts:5300。

**位置即状态** — `unitPoseAt` 的确定性承诺：设施类型 × 任务 `kind` 决定工作落位；running / awaiting 才在设施内，空闲与终态回固定待命位并用 idle 姿态，禁止随机漫游。`worldAt(t)` 对历史使用同一函数。
出处：src/world/objects/task-building.ts:116、src/world/objects/pose-projection.ts:251、reports/design/task-214/concepts/SYNTHESIS.md:120。

**当前状态视图** — 小镇只渲染当前状态；历史进度不在地图堆叠，只能经 `worldAt(t)` 回放或右侧账本查看。
出处：reports/design/task-214/concepts/SYNTHESIS.md:120、src/world/objects/pose-projection.ts:302。

**六项定案的容量与玩法口径** — 超 6 环节走排队工位复用槽位；一窗 = 一工位；35 区每项目各一套；`kind → facility` 允许多对一。集火只消耗角色自身冷却；经验仅作事件计数展示；街道支持回流、分叉与合并。
出处：reports/design/task-214/concepts/SYNTHESIS.md:110、src/world/objects/task-building.ts:116。

---

## 7. 项目域（Project）

> **术语裁定（owner 2026-12-15 21:43）**：概念规范名一律是「**项目（Project）**」。
> 「**实例**（instance / wsp）」是**迁移期的内部兼容别名** —— 对外表面（工具面 / 文档 / 界面 /
> 编排话术）**不出现「实例」**；代码里的 `instanceId` / `wsp_*` 保留为内部兼容层（数据库归属维度
> 与历史数据不改写），读口一律经映射表归到项目 id。

**项目（Project）** — 一个受管单元：仓库检出路径 + 数据目录 + 车道策略 + 类型包 + 默认角色。
一个服务进程可同时管 N 个项目（不再「一项目一进程」）。
出处：src/app/services/project-registry.ts:48、docs/MCP-SPEC.md §2.67（v1.65 新增）。

**项目 id** — 项目的规范标识（小写字母 / 数字 / `_` / `-`，字母或数字开头，1–64 位）；
**同时**是迁移期内部的实例 id（新登记的项目占用新 id）。
出处：src/app/services/project-data-paths.ts:59、src/app/services/project-registry.ts:210。

**旧 id（兼容别名）** — 迁移期的内部兼容别名：`wsp_sandbox`（默认沙盒）→ 项目 `stratix`；
`wsp_demo` 已退役（归 `stratix`、不留独立分域）；其余 `wsp_*` → `stratix`。
映射表是**只读读口**（幂等）：对外表面只报项目 id。
出处：src/app/services/project-data-paths.ts:53、docs/MCP-SPEC.md §2.68（`legacy_id_map` 段）。

**项目注册表** — 项目的登记处：`<dataDir>/project-registry.json`（原子写）+
审计 `<dataDir>/project-registry-audit.jsonl`（append-only）。
出处：src/app/services/project-data-paths.ts:132、src/app/services/project-registry-node.ts:36。

**项目数据根** — `<dataDir>/projects/<projectId>/`：任务工作区与任务产物各占一块分域
（`task-workspaces/` / `task-artifacts/`）。
出处：src/app/services/project-data-paths.ts:112。

**账本分域** — 账本投影按项目分域：`<dataDir>/ledger/projects/<projectId>/tasks/<taskId>.md`。
出处：src/app/services/ledger-projection-service.ts:134。

**派单根** — 任务工作区的**基址**：按**项目注册表**解析（项目登记的检出路径）——
退役「派单根回落进程 cwd」那一步；未登记 / 已归档的项目回落既有口径（实例清单 → 进程 cwd）。
出处：src/stratix-gateway/service/boot.ts:519。

**注册校验** — 项目登记的三条硬校验：检出必须是 git 仓 / 检出路径不与其它项目重叠（按**路径段**比，
不是字符串前缀）/ 项目 id 形状合法；校验不过**零副作用拒收**（注册表与审计一个字都不改）。
出处：src/app/services/project-registry.ts:388、docs/MCP-SPEC.md §2.67。

---

## 7b. 一句话建队（team-builder，M2）

**意图匹配器** — 一句话建队的第一步：把用户的**一句话**归一化后与 §2 四模板的信号词表匹配，
归出「该用哪种队形」；命中两类以上 ⇒ **歧义兜底**，零命中 ⇒ **不硬猜兜底**，空/超长同样结构化拒绝
（四类兜底都带 message + suggestion，绝不替用户猜队形）。
出处：src/app/services/team-intent-matcher.ts:95、docs/AGENT-LOOPS.md §2。

**团队预览** — 建队的**草稿合同**：意图匹配成功后按 §2 队形（1 编排者 + 2 工人 + 1 复核者）与 §3
护栏生成的**纯值预览**（含 plannedCommands 逐字载荷）。**确认前零写**：生成预览不派任何 core 命令，
用户显式 `confirmed: true` 后才按预览逐字执行 `character.create` ×N + `mission.create`。
出处：src/app/services/team-preview-service.ts:84、docs/AGENT-LOOPS.md §2/§3。

**编排者** — 一句话建队队形里的**组织位**：按所选模板拆解目标、派工与汇总；不是第二 driver，
写入面的确认者恒为当前活跃 driver（§3 单 driver）。
出处：src/app/services/team-preview-service.ts:94、docs/AGENT-LOOPS.md §2。

**工人** — 队形里的**执行位**：执行编排者分配的子工作；最小完整队形固定 2 名。
出处：src/app/services/team-preview-service.ts:95。

**复核者** — 队形里的**评估位**：按验收标准复核产出；评估-优化模板下与既有 M1 自循环同位
（返修 ≤ DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS 轮，真实验证作停止条件）。
出处：src/app/services/team-preview-service.ts:96、docs/AGENT-LOOPS.md §3。

**确认建队** — 预览的**唯一写入口**：显式 `confirmed: true` + 活跃 driver 身份核对（预览时快照、
请求 driverId、执行时现读三处一致）+ 名册容量/拟名冲突复核全过后，才按 plannedCommands 逐字派发
`character.create` ×4 与 `mission.create`（新角色单位 id 由 core 同帧投影，形状 `unit_<characterId>`）。
出处：src/app/services/team-preview-service.ts:353、src/core/character/unit-projection.ts:42。

**建队工具面** — 一句话建队在 **MCP 工具面**的入口（`stratix_team_create`，§2.74）：一句人话目标 ⇒
自动选队形模板 ⇒ 批量生成角色 ⇒ 落一条带护栏合同的编组任务并接单开工。队形 / 拟名 / 人设 / 护栏 /
plannedCommands **全部**由既有团队预览服务产出；工具层只做「一句话 → 队形模板」的翻译与宿主适配
（core 总线 ↔ 那三个写面端口）。`confirm` 缺省 false = **零写**（只回计划），true 才落盘。
出处：src/stratix-gateway/mcp/tools/team.ts、docs/MCP-SPEC.md §2.74。

**缺省三件套** — 认不出建队方式时的**默认队形**（一名工人 + 一名复核者 + 一名编排者 = 实现 / 复核 / 副驾）：
句子里没认出模板信号时落它，并在回执里如实标 `template_source = default-trio`（「说了算了」是本仓点名的缺口）。
出处：src/stratix-gateway/mcp/tools/team.ts、docs/AGENT-LOOPS.md §2。

**队形模板** — 建队面可显式指定的队形（`formation` 入参）：四类向导模板（顺序链 / 并行 / 编排者-工人 /
评估-优化）+ 缺省三件套；`auto` = 从目标句里认（认不出落缺省三件套）。出处：src/stratix-gateway/mcp/tools/team.ts。

**行业模板** — 一句话建队向导（M2-M1，`stratix_team_wizard`）里回答「这支队**为谁活、验收看什么**」的**内置模板表**
（先两类：游戏开发队 `game-dev` / 通用工程队 `general-engineering`）。每类带关键词表、行业侧重一句、两名工人的缺省职责、
行业验收口径。与**队形模板**正交：队形回答「怎么分工」、由意图匹配器管，行业模板一个字不碰它。**选法**：按命中的不同关键词个数
比大小，两类不同 ⇒ 多者胜（`template_source = matched`）；零命中或两类打平 ⇒ 落通用工程队（`fallback`）并在回执 `wizard.note`
注明原因 —— 不替用户选，也不装作认出来了。句子里点名的职责照旧优先，没点名才用缺省职责且来路如实标 `模板缺省`。
出处：src/stratix-gateway/mcp/tools/team-wizard.ts、docs/MCP-SPEC.md §2.80。

**向导护栏缺省** — `stratix_team_wizard` 随队带上、**不可覆盖**的三条护栏默认值：最大返修 **3 轮**（§3.2）/ 在制品上限（§3.4）/
真实验证停止条件（§3.1）。数值**只引用既有事实源**（`TEAM_GUARDRAIL_FACTS` → `DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS` /
`DEFAULT_MISSION_WIP_LIMIT`），但由守卫钉成字面量 —— 事实源一改守卫即红，逼一次有意识的裁决（「硬编码」= 调用方改不了，
不是另抄一份数）。要调护栏的调用方走 `stratix_team_bootstrap`（开了覆盖入参）。
出处：src/stratix-gateway/mcp/tools/team-wizard.ts、src/stratix-gateway/mcp/__tests__/team-wizard.test.ts、docs/AGENT-LOOPS.md §3。

**护栏合同** — 一句话建队**随队生成**的那份结构化护栏（在制品上限 / 验收命令 / 写范围）。
每个数值与每条命令都**只引用既有事实源**，不另造数：在制品上限 ← `DEFAULT_MISSION_WIP_LIMIT`（task-engine）；
验收命令 ← core 的本部署缺省门禁表 `CODE_LIGHT_GATES`；禁改红线 ← `DEFAULT_PROTECTED_PATHS`；
**允许写范围刻意为空**（仓内铁律：白名单与验证命令须按任务真实目标与项目实际结构确定，**不得虚构默认白名单**）。
合同有两个投影：**预览回执**的 `guardrails`（屏上看得见）与**编组任务 brief** 里的合同块
（`[team-guardrails-v1] {…}`，随编组落进**世界态** ⇒ 重启后仍读得回；读回口 `GET /api/team-guardrails/:missionId`）。
出处：src/app/services/team-guardrail-contract.ts、src/stratix-gateway/api/routes/team-guardrails.ts、
src/app/services/persistence/atlas-copilot-session-node.ts:110（不得虚构默认白名单）。

---

## 8. 泳道编排域（swimlane）

> 本节词条来自泳道编排视图（PRODUCT-task-cards §5/§7）。实现见 `src/hud/panels/swimlane-catalog.ts`
> （纯投影）、`src/hud/panels/swimlane-timeline.ts`（时序映射）、`src/hud/panels/swimlane.ts`（视图）。

**泳道（swimlane）** — 编排视图里的一条**行**：行归属口径可切（按项目 / 按角色），
一行的全部段共享同一个归属。泳道是**视图**，不是状态转移 —— 打开/收起是 DOM 事件，不走 HudCommand。
出处：src/hud/panels/swimlane-catalog.ts:175（`SwimlaneLane`）、src/hud/panels/swimlane-catalog.ts:272（`laneOf`）、
src/hud/panels/swimlane.ts:43（`SWIMLANE_TOGGLE_EVENT`）。

**时序轴（timeline）** — 编排视图的**列**：列 = **依赖步序**（组内拓扑序），**不是墙钟时间**；
横轴不是时间轴这件事必须写在页面上。同一条依赖链上的段落在同一水平时序轴上左→右排开。
出处：src/hud/panels/swimlane-timeline.ts:81（`resolveSwimlaneTimeline`）、src/hud/panels/swimlane.ts:564（页脚口径）。

**段（segment）** — 编排里的**一步**：一条任务 = 一段（既有契约里 `segments[]` 与 `dependsOn[]`
都以任务 id 串段）。段的事实只从**该段自己**的那份结果信封读；取不到就写「未记录 / 证据未取回」。
出处：src/hud/panels/swimlane-catalog.ts:114（`SwimlaneSegment`）、src/hud/panels/swimlane-catalog.ts:342（`collectInput`）。

**阻断（blocked）** — **编排态**，不是 core 的任务相位：上游失败/取消（或信封自带 `blockedBy`）
导致本段开不了工。它与「本段自己失败」在词表里是两个值，不会混淆。
出处：src/hud/panels/swimlane-catalog.ts:38（`SwimlaneSegmentState`）、src/hud/panels/swimlane-catalog.ts:524（阻断判定）。

**失败（failed）** — 本段**自己**的终态：这条任务没做成。它与「阻断」互斥（同一张卡上只有一个）。
出处：src/hud/panels/swimlane-catalog.ts:210（`swimlaneStateOf`）。

**返修（rework）** — 对**坏掉的那条**再开一轮工：失败段返修**本段**，阻断段返修**上游**
（阻断段自己没坏，它只是开不了工）。泳道只下沉「去返修」的**定位**（跳到任务看板那张卡 +
可复制 id），不下沉发单动作 —— 发单是写面，看板上已有「重派」入口。
出处：src/hud/panels/swimlane-catalog.ts:170（`reworkTaskId` / `reworkSelf`）、
src/hud/panels/swimlane.ts:53（`SWIMLANE_REWORK_EVENT`）。

---

## 9. 测试判据域（负载伪红定性）

> 本节词条来自 2026-12-21 三例同族负载伪红治理（task_1797854254594_12 · mission_1797853634206_10）。
> 判据正文见 [MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）](MISSION-GOVERNANCE.md) —— 那是**权威出处**。

**负载伪红** — 红由**并发进程对共享可变路径的改写**或**机器负载挤压固定时间预算**引起，与被测代码语义无关；
只有「隔离复跑 ×2 全绿」+「共享可变路径未被改写」+「红的是用例断言而非套件级错误」三条硬条件全中才允许这么判。
出处：docs/MISSION-GOVERNANCE.md:1087、docs/MISSION-GOVERNANCE.md:1101。

**隔离复跑** — 把目标套件从「全量并发 + 同检出其它进程」里摘出来，在**独立 worktree**、**无并发改写**的条件下
重跑 ≥2 轮（每轮 = 各套件单跑 + 合跑，jest 并发 ≤2）；可执行口径 = `node scripts/isolate-replay-check.mjs --rounds 2`。
出处：docs/MISSION-GOVERNANCE.md:1109；scripts/lib/isolation-replay-plan.ts:20。

**真红** — 隔离复跑里同样红 ⇒ 被测代码/断言的回归，按常规回归处理；不得拿「隔离复跑绿过」当免责。
出处：docs/MISSION-GOVERNANCE.md:1088、docs/MISSION-GOVERNANCE.md:1125。

**判不了** — 第三态：环境不齐（夹具缺失、检出不可写、共享路径仍被改写）或红的是**套件级错误**
⇒ **既不判伪红也不判真红**，先补环境再复跑，不许当作「绿」放过（与 §2 血统「判不了」同一纪律：判不了也要留痕）。
出处：docs/MISSION-GOVERNANCE.md:1089、docs/MISSION-GOVERNANCE.md:1125。

**共享可变路径** — 「会被同检出内其它进程改写」的路径族（构建产物 / dev 回退物化副本）；
复跑期间被改写 ⇒ 那轮结果**判不了**。本仓清单 = `packages/task-engine/dist`、`src/hud`、`src/world`、`src/electron`。
出处：scripts/lib/isolation-replay-plan.ts:37。

**负载退让** — 让被测路径**按负载伸缩**而不是按固定墙钟：等待预算 = 基准 × 负载系数（封顶 3 倍）；
只放宽等待、**不放宽断言**（等不到照样判红）。
出处：src/app/__tests__/helpers/load-budget.ts:73（resolveLoadBudget）；
src/app/__tests__/battlefield-play-layer.e2e.test.ts:49（e2e 等待基准 20s）；
src/app/__tests__/task-engine-source-resolution.test.ts:64（指纹套件等落定基准 60s）。

**夹具加固** — 改**夹具/等待口径**让套件在并发载荷下仍稳定（等「落定」而不是读中间态、预算随负载伸缩），
**不许**用 skip / 放宽断言 / 删断言来换绿（机器判据：契约测试扫 `.skip` / `.only` / `.todo`）。
出处：src/app/__tests__/load-false-red-isolation-protocol.test.ts:41（skip/only/todo 判据）。

## 10. Worker 内存调度域

**Worker 内存预算** — 调度泵为本机全部 worker 进程树保留的内存上限；与既有池费用预算独立，在签唤醒票前生效，不改任务相位。出处：docs/design/worker-memory-budget-scheduling.md:14-18、docs/design/worker-memory-budget-scheduling.md:20-34。

**内存档** — 按机器有效余量与滞后计数裁决的 `ample` / `constrained` / `paused` 三档；收紧或暂停只延后新唤醒，余量恢复后继续排队匹配。出处：docs/design/worker-memory-budget-scheduling.md:17、docs/design/worker-memory-budget-scheduling.md:118-124。

**空闲收割** — 对无在办工作、无有效认领租约、无未消费唤醒票、无未结算工具调用的常驻 worker 进程树做有审计的受控退出；不是任务取消，活跃任务中止仍走既有受控停止与留证链。出处：docs/design/worker-memory-budget-scheduling.md:150-162。

## 11. 变更

| 版本 | 日期 | 变更 |
|------|------|------|
| v1.14 | 2026-12-28 | 一句话建队向导 M2-M1（task_1798423742012_33 · mission_1798421041674_3）：补 **行业模板** / **向导护栏缺省** 两个词条（§7b）—— 行业（为谁活、验收看什么）与队形（怎么分工）两个正交轴各自单源；未命中或打平落通用工程队并注明；护栏缺省不可覆盖、数值只引用既有事实源并由守卫钉住 |
| v1.13 | 2026-12-22 | 扇出前成本预估与两道闸（task_1797908333930_10 · mission_1797901872889_63）：补 **扇出前成本预估** / **扇出成本闸（两道 · 受理面）** / **累计消耗口径（实例 · 滚动窗口 · token-only）** 三个词条（§3b）—— 预估在受理面定死并落 usage 账（同一事实源）；80% 预算阈值闸与超扇出闸走既有询问通道；闸可配置可关，逃生门放行留痕 |
| v1.12 | 2026-12-22 | 发版漂移与发版执行面（task_1797886721654_14 · task_1797890981150_22 续）：补 **发版漂移** / **发版执行面** 两个词条（§4b）—— 漂移读口与发版写面分开立、互不越界 |
| v1.11 | 2026-12-22 | 续 WIP 派单（task_1797884560491_8 · m45）：补 **续 WIP 派单（continueFromTaskId）** 词条（§4）—— 基点由登记处解析（防伪造），与 `workspace.base_ref` 互斥；派单入口旗标 `--continue-from-task-id` 落地（透传 + 入口互斥预检 + 缺省零键零回归） |
| v1.10 | 2026-12-22 | 运营死因名单**单一出处**（task_1797882798390_22）：第四类 `rate_limited` 收编进**包内**名单（`packages/task-engine/src/mission-deferral.ts` 的 `OPERATIONAL_FAILURE_CODES`，五个成员）⇒ 包内 `missionDeferralDecision` 原生认第四类；src 侧 `OPERATIONAL_FAILURE_CODES_EXTENDED` 降级为**别名**（同一对象），消费面 import 面与留痕文案逐字不变 |
| v1.9 | 2026-12-21 | 运营死因第四类（task_1797879747092_6）：补 **上游限流（rate_limited）** 词条（§3）—— 进运营死因名单，编组相位回 `pending` 可重派，不连坐 `cancelled` |
| v1.8 | 2026-12-21 | Worker 内存调度域（task_1797865388930_53）：补 **Worker 内存预算** / **内存档** / **空闲收割** 三个设计词条（§10） |
| v1.7 | 2026-12-21 | 测试判据域（task_1797854254594_12）：补 **负载伪红** / **隔离复跑** / **真红** / **判不了** / **共享可变路径** / **负载退让** / **夹具加固** 七个词条（§9） |
| v1.6 | 2026-12-21 | 失败语义三态细分（task_1797796927240_3）：补 **墙钟超时（wall_clock_timeout）** / **CLI 上游调用超时（call_timeout · marker-field）** 两个词条（§3）；三态 = 墙钟超时 / CLI 上游调用超时 / 配额限流（rate_limited 口径不动） |
| v1.5 | 2026-12-20 | 一句话建队（M2 · task_1797772802273_4 · R5 片一）：补 **建队工具面** / **缺省三件套** / **队形模板** 三个词条（§7b） |
| v1.4 | 2026-12-17 | 一句话建队（M2 · mission_1797440650507_23）：补意图匹配器 / 团队预览 / 编排者 / 工人 / 复核者 / 确认建队六个词条（§7b） |
| v1.3 | 2026-12-17 | 泳道编排域（swimlane-v3）：补 泳道 / 时序轴 / 段 / 阻断 / 失败 / 返修 六个词条（出处为实现 file:line） |
| v1.2 | 2026-12-15 | 项目域（project-register-r1）：登记「项目（Project）」为规范名，标注「实例（instance / wsp）」为迁移期内部兼容别名（对外表面禁用）；补项目 id / 旧 id 映射 / 项目注册表 / 项目数据根 / 账本分域 / 派单根 / 注册校验七个词条 |
| v1.1 | 2026-12-14 | task-214 六项定案：统一「中世纪小镇」与品类术语，补 dependsOn / rejected / resubmitted / 位置即状态 / 当前状态视图及容量玩法口径 |
| v1.0 | 2026-12-14 | 新建（task_1797197932150_4）：从 src/core/types.ts 文件头、docs/design/2026-12-12-quota-mission-semantics.md、docs/UNMERGED-DELIVERY.md 提炼 27 个词条，每个词条注明出处（file:line） |
