# SAC A1 执行报告：任务字段 + `stratix_task_enqueue` + 原子认领

| 项 | 值 |
|---|---|
| 切片 | SAC 批次 1 · A1（收尾）—— 任务字段 + `stratix_task_enqueue` + 原子认领 |
| 执行者 | 接手实现子 agent（第四任；前三任因额度 / 超时中断） |
| worktree | `/home/hotjp/Work/stratix-sac-a1` |
| 分支 | `autopilot/sac-a1-enqueue-claim` |
| 基线 | `origin/master` = `a950f387`（merge-base 同） |
| 交付代码 | `28680ca5`（门禁 1–4 的证据取自它；本报告单独一个提交在其后，只含 Markdown） |
| 日期 | 2026-12-10 |
| 合同 | `…/sac/specs/COMMON.md`、`…/sac/specs/A1-enqueue-claim.md`（设计背景 DESIGN §5.2 / §7 / §9） |

---

## 一、结论

1. A1 已收尾：三件 MCP 工具（入队 / 原子认领 / 续租）、任务字段落盘（schema v19）、core 的原子认领与租约、泵与开机交还都跳过拉取式任务、MCP-SPEC 追加节（v1.26）都在分支上，逐条对上了合同「要做」1–8。
2. 五条门禁在交付代码 `28680ca5` 上全绿：三段 typecheck 通过；eslint 23 个改动源码文件 0 error / 0 warning；定向 jest 32 套 681 例 + 架构对账 5 套 31 例通过；全量 jest 552 套（551 通过、1 skipped）9175 例（9156 通过、19 skipped、0 失败）；`git diff --check origin/master..HEAD` 无输出。
3. 没做的：唤醒票与软预留不落盘、泵还没签发票、worker 的完成 / 失败回报入口、`scope_token`、租约过期后的重排；真机（真实仓库 / Electron）没手动走过，worktree 的建立在测试里是托管器替身（详见第九节）。

---

## 二、提交清单（`origin/master..HEAD`，按先后）

| 提交 | 内容 | 谁做的 |
|---|---|---|
| `fe258938` | 任务字段 + 认领 / 续租 / 过期三个状态机动作 | 前任 |
| `fd3594f1` | 任务字段落盘 —— `character_tasks` 增 `source` / `priority` / `task_meta` 三列（schema v19） | 前任 |
| `1403256d` | 唤醒票 + 认领裁决两个纯模块 | 前任 |
| `eb5690ec` | core 写入面 —— `task.assign` 入队分支 + `claimTask` + 租约续租 / 过期 | 前任 |
| `e100875c` | 执行环认领入口 —— `claimPullTask` + 心跳续租 + 泵跳过 pull 任务 | 前任 |
| `102e10fb` | WIP 快照（父会话保存，**未经门禁**） | 父会话 |
| `a893252a` | 门禁收尾 —— `pull.ts` 失败码类型收窄（TS7053）+ `pull.test` 类型修复 + 工具件数断言 31→34 | 本次 |
| `ef1dd6a5` | 门禁收尾 —— 定向 jest 转绿（`pull.test.ts` 首次跑通）+ `enqueue` 的 `delivery` 子对象补 `description` | 本次 |
| `3faa20b3` | 合同核对 —— MCP 路径补一条「50 并发认领恰好 1 次成功」用例 | 本次 |
| `28680ca5` | MCP-SPEC 追加节 —— §2.26–§2.28 + v1.26 演进行 + 四个认领错误码 | 本次 |
| （本提交） | 本报告 | 本次 |

- 接手时的状态：门禁 1 红（`pull.ts` TS7053、`pull.test.ts` 多处类型错）、工具件数断言 31 对不上实际 34、`pull.test.ts` 19 例红（这个文件此前从没跑过）。
- **接手后（`102e10fb..28680ca5`）只动了 7 个文件**：`src/stratix-gateway/mcp/tools/pull.ts`、`mcp/__tests__/pull.test.ts`、`mcp/server.ts`（只改了三处件数注释）、`mcp/__tests__/registry.test.ts`、`mcp/__tests__/transport.test.ts`、`mcp/__tests__/character-edit.test.ts`、`docs/MCP-SPEC.md`。实现代码（core / app / 落盘）一行没动。
- 没有切分支、没有 push / PR / merge / amend。

---

## 三、改了什么（50 个文件，+7800 / −81；不含本报告）

### 包 `@stratix-rts/task-engine`（改后已 `npm run build:task-engine`，三段 typecheck 也会先各构建一次）

- `packages/task-engine/src/types.ts`：`CharacterTask` 新增 11 个**可选**字段 `source` / `spec` / `labels` / `family` / `difficulty` / `needs` / `risk` / `priority` / `poolHint` / `claim` / `pipeline`；常量 `PULL_TASK_UNASSIGNED_CHARACTER_ID = 'pool:unclaimed'`、`TASK_FAMILIES`、`TASK_DIFFICULTIES`、`TASK_RISKS`、`DEFAULT_CLAIM_LEASE_MS = 15 分钟`。
- `packages/task-engine/src/task-machine.ts`：三个动作 —— `claim`（`queued → running`，同一次迁移写认领记录与 `pipeline.stage = implementing`）、`renewLease`、`expireLease`（相位不变，标 `expiredAt` 并递增 epoch）。`createQueuedTask`（`:77`）对 undefined 字段不落键 ⇒ 派单式任务的形状逐字节不变。
- `packages/task-engine/tests/task-machine.test.ts`：新增 8 例。

### 落盘

- `src/stratix-database/StratixDatabase.ts`：`TARGET_SCHEMA_VERSION` 18 → 19；`character_tasks` 增 `source` / `priority` / `task_meta` 三列（新建表 DDL + `ALTER ADD` 兜底；可空、无 DEFAULT，存量行不迁）。
- `src/app/services/persistence/task-record-dao.ts`：行映射（写三列；读回 `task_meta` JSON；老行 NULL 不带键）+ `ensurePullTaskColumns` 兜底。
- `src/app/services/persistence/instance-loader-node.ts`：`toCharacterTask` 把 `source` 归一（非 `pull` 一律 `push`）、解包 `task_meta`；拉取式任务放行「承接人不在档」的不变量。
- 新增 `src/app/__tests__/persistence/task-pull-fields.test.ts`（13 例：关库重开读回逐键相同、老行读出 `push` 等）。
- **14 个既有 schema 测试的 `user_version` 期望 18 → 19**（都在 `src/app/__tests__/persistence/`：`agent-health-schema-v10` / `character-role-id-and-id-map` / `character-schema-v18` / `character-schema-v9` / `custom-agent-dao` / `exp-schema-v12` / `instance-id-column` / `session-external-refs` / `session-schema-v13` / `task-schema-v6` / `task-schema-v7` / `task-schema-v8` / `task-session-id-column` / `tasks-schema-v17`）。这是版本号变更的直接后果，不是放宽断言；带行尾注释的那几条顺手补了「v19 = `character_tasks` 增三列」。

### core

- 新建 `src/core/task/claim.ts`：`selectPullCandidates` / `pullCandidateExclusion`（`dependency_unmet` / `scope_conflict` / `held_for_other`）/ `isPullTask` / `pullTaskTitle` / 写范围前缀重叠 / 排序（priority P0→P3 缺省 P2 → `createdAt` → id），全是纯函数。
- 新建 `src/core/task/wake-ticket.ts`：内存票台（签发 / 窥视 / 消费 / 回收 / 软预留）；票缺省 10 分钟、一次性，软预留 90 秒，票台上限 512。
- `src/core/task/manager.ts`：`assignTask` 的入队分支 `enqueuePullTask`（承接人 = 占位 `pool:unclaimed`，落进当前副本，发 `task.enqueued`）；`claimTask` 原子认领（一次 `setState`：重读 → 状态机 → 提交前复核 → 同步落库 → 写入；落库抛错整次作废）；`renewTaskLease` / `expireTaskLease`；`TaskClaimOutcome`。
- `src/core/task/index.ts`：导出两个新模块。
- `src/core/types.ts`：`task.assign` 的一组可选字段；再导出新类型与常量；两条事件 `task.enqueued` / `task.claimed`。
- `src/core/runtime.ts`：`task.assign`（`:843` 起）透传新字段（同步直调 manager，无让出点）。
- 新增测试：`claim.test.ts`（24 例）、`manager-claim.test.ts`（24 例）、`wake-ticket.test.ts`（15 例）。

### app 层

- `src/app/services/task-service.ts`：泵四处跳过拉取式任务（`task.queued` / `enqueue` / `pump` / `requeueOnBoot`）；`claimPullTask`（`:2716`）、`heartbeatPullTask`（`:2869`）、`sweepPullLeases` + 巡检定时器（60 秒一趟，`unref`，`stop()` 时清）；拉取式任务离开 `running` 时清认领簿记、收工作区租约（`settlePullTaskTerminal`）；`issueWakeTicket` 服务口（`:4654`）；`persistTaskStrict` 依赖（严格落库口）。
- `src/app/__tests__/task-service.test.ts`：新增 8 个 describe（泵不碰 / `claim:false` / `claim:true` / 同步落库失败 / 候选过滤 / 被抢走与下一条 / 工作区 / 租约）。
- `src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts`：新增 1 例（`:348`）—— 拉取式 `queued` 行装载后不交给旧泵。

### gateway / MCP

- 新建 `src/stratix-gateway/mcp/tools/pull.ts`（780 行）：`stratix_task_enqueue`（排序位 28.4）/ `stratix_task_claim`（28.5）/ `stratix_task_heartbeat`（28.6）。
- 新建 `src/stratix-gateway/mcp/__tests__/pull.test.ts`（49 例）。
- `src/stratix-gateway/index.ts`（`:398` 起）：组合根把 `claimPullTask` / `heartbeatPullTask` 挂到 MCP 宿主上。
- `src/stratix-gateway/service/storage.ts`（+21，严格落库口 `persistTaskStrict`，定义在 `:520`）、`stratix-service.ts`（+4）、`task-execution.ts`（+2）：把严格落库口从存储件贯通到 task-service；`storage.test.ts` 新增 1 例。
- `src/world/dev/main.ts`（+3）：世界调试页把两条新事件并入展示。
- 共享文件见第七节。

### 文档

- `docs/MCP-SPEC.md`（+292 / −3）：状态行 v1.25 → v1.26；目录行；§2.0 错误码映射表 +3 行；新节 §2.26（`:1474`）/ §2.27（`:1584`）/ §2.28（`:1687`）；§3.1 投影表 +3 行；§3.2 +1 条约束；§3.4 写工具清单 +3 件与幂等例外说明；§4.2 域增量与 `enqueue` / `heartbeat` 两个扩展动词登记；§5.5 追加 v1.26 行；附录 A 追加四个错误码与 `details` 的其它来源。动的三行是必须动的（版本号、目录、写工具清单），其余全是追加。
- `docs/COMMAND-PARITY.md` 未动（A1 没有新 `HudCommand`；矩阵由账本生成、不许手改）。

### 接手后对 WIP 的修复（供复核）

实现代码只动了 `pull.ts`，三处，都是类型与给模型看的说明，不改行为：

- `PullClaimInternalCode` + `claimInternalHint(code, claimed)`：修 `CLAIM_INTERNAL_HINTS[outcome.code]` 的 TS7053；`workspace_unavailable` 的 hint 按「认领已提交 / 未提交」给相反的下一步。
- `enqueue` 的 `delivery` 子对象补 `description`（模型只看得到入参说明）。
- claim 描述里讲幂等的那一句改成与实现一致（`identity` 标的是那条认领当时凭的凭据）。

`pull.test.ts` 此前从未跑过（WIP 快照里 47 例，19 例红）。改的都是夹具与和既有口径不符的期望，断言没有放宽，有几处改细了：

- 夹具时钟停在假时间，而 store 的 `pushNotice` 按真实 `Date.now()` 修剪过期 Notice（`src/core/store.ts:310`）⇒ 时钟基准改成每用例取当前时间（否则「core 拒收」的用例永远拿不到 Notice）。
- 期望认领成功的用例没挂 worktree 托管器（MCP 入队的任务必带 `delivery`）⇒ 加 `workspace: true`。
- 失败信封的键序不是契约 ⇒ 断言补 `.sort()`（与 `error-envelope.test.ts:572` 同写法）。
- 容量用例改成逐条断言：40 条收尾后，原有 60 条 `queued` 一条不少、新入队 1 条 ⇒ 61 条 `queued`，终态历史 40 → 39。
- `mission_id` 用例：编组任务先入名册（入队前先验存在性，不在 ⇒ `mission_not_found`）。
- `missionId: null` 的期望 ⇒ 改为「不落键」（runtime 的 `launchMissionId` 既有归一；回执仍是 `mission_id: null`）。
- 「driver 被换掉」用例的逻辑不成立 ⇒ 重写成在 core 守门那一拍真的接管驱动者表。
- 往返落盘用例 ⇒ 显式给 `timeout_ms`（DAO 既有 NULL → 600000 归一）。
- 幂等用例 ⇒ 改为「第二次的回执与第一次逐字相等」（见第五节第 7 条）。
- `claim_conflict` 用例的「下一条」⇒ 给不相交的写范围（原来与在办任务撞车，`next_candidate: null` 是对的）。
- `seedQueued` 夹具补 `driver`。
- 新增 2 例（47 → 49）：任务没声明工作区合同时没有执行环也能认领（`pull.test.ts:1043`）；MCP 路径 50 并发恰好 1 次成功（`:1138`）。

**master 上原本绿的既有断言，改动只有两类**：schema 版本字面量 18 → 19（14 个文件）、工具件数 31 → 34（`character-edit.test.ts` 的 `registry.size` 与标题；`registry.test.ts` / `transport.test.ts` 的顺序清单各加三件）。

---

## 四、合同核对（「要做」1–8 与验收重点）

| # | 合同要求 | 状态 | 落点与证据 |
|---|---|---|---|
| 1 | 任务字段 | ✅ | `packages/task-engine/src/types.ts`；`pool_hint` 线上 snake_case、任务字段 `poolHint` |
| 2 | `stratix_task_enqueue`（副驾用，鉴权同 `task_assign`） | ✅ | `pull.ts`；`pull.test.ts:466`（入队：全量入参往返、只给必填项、入参不合规零副作用、边界、词表、鉴权、`mission_id`、容量）/ `:828`（命令没人接管 / core 拒收时不谎报成功）/ `:887`（往返落盘，真实 sql.js 库） |
| 3 | 泵不跑 pull 任务；`requeueOnBoot` 不把 pull 任务交给旧泵 | ✅ | `task-service.test.ts:3606`（入队发 `task.enqueued` 而不是 `task.queued`，不 spawn、`queueLength = 0`；同 describe 的 `:3634` 是 `requeueOnBoot` 的服务层用例）；`boot-requeue-on-boot.test.ts:348`（装载后不交给旧泵） |
| 4 | `claim:true` 一步完成；读-判-写之间不许有让出点 | ✅ | `task-service.ts:2716` 进门到 `:2839` `claimTask` 返回全程同步；唯一 await 在提交之后（`:2676`，备 worktree）。让出点分析见第五节第 4 条 |
| 4a | 同一事件循环里 50 次 `claim:true` 恰好 1 次成功 | ✅ | 服务层 `task-service.test.ts:3727`；MCP 路径 `pull.test.ts:1138`（其余 49 次 `no_claimable_task`，落库快照里 `running` 只 1 条，worktree 只备 1 个） |
| 4b | 同步落库失败 ⇒ 回执失败且任务仍是 `queued` | ✅ | `task-service.test.ts:3857`（`persist_failed`：无认领记录、不发 `task.claimed`、票不消费）；MCP 路径 `pull.test.ts:1427`（`internal_error`，任务仍在队列里） |
| 4c | 同一票幂等；同一 worker 已有在办时回那条 | ✅ | `task-service.test.ts:3754`（同票并发 50 次同一份结果、`task.claimed` 只发一条）、`:3775`（带不带票都一样，服务层用 `toBe(first)` 钉死同一对象）；MCP 路径 `pull.test.ts:1100` |
| 4d | `no_claimable_task` 与 `claim_conflict` 两种回执 | ✅ | `pull.test.ts:1312` / `:1326`（池空 `no_candidates` / 全被排除 `all_excluded`）、`:1194`（`claim_conflict` + 去向 + 下一条候选）、`:1226`（`task_not_claimable`）；服务层「被抢走与下一条候选」`task-service.test.ts:4008` |
| 5 | 唤醒票 `issueWakeTicket` | ✅ | `src/core/task/wake-ticket.ts`；`wake-ticket.test.ts` 15 例。内存表、不落盘 |
| 6 | 软预留 | ✅ | `claim.ts` 的 `held_for_other`（90 秒）；`task-service.test.ts:3975` |
| 7 | 心跳 / 租约 | ✅ | `task-service.test.ts:4162`；`pull.test.ts:1533` / `:1557` / `:1581` / `:1592` |
| 8 | MCP 登记；四个错误码；副驾白名单；MCP-SPEC | ✅ | `server.ts:110` 起登记、`envelope.ts` 的 `MCP_ERROR_CATALOG` +4 码；白名单由 `pull.test.ts:1631` / `:1637` 钉死（`enqueue` 给副驾，`claim` / `heartbeat` 不给，调它们 = 协议级未知工具）；MCP-SPEC §2.26–§2.28 |

MCP-SPEC 里抄的 `inputSchema` 与 `description` 用一次性脚本跟 `pull.ts` 的真定义比对过：三件工具逐键 / 逐行一致，声明的错误码在附录 A 与小节错误表里都有行（脚本 `/tmp/sac-a1-gates/spec-schema-check.ts`、日志 `spec-schema-check.log`，不进仓库）。

---

## 五、与 SPEC 的偏差与取舍

1. **`characterId` 用占位值** `pool:unclaimed`，认领时可选改写（`claimTask` 收 `characterId?`；A1 的 MCP 入口不带 ⇒ 认领后仍是占位）。理由：`characterId` 是很多读口的必填键（守门、队列、落盘 NOT NULL 列、实例装载），放宽成可选要动的读口多；占位值让旧读口逐字不动。对读口的影响：`stratix_task_status` 的 `character` 段对拉取式任务回 `id = pool:unclaimed`、`name = null`；实例装载对拉取式任务放行「承接人不在档」；泵四处跳过。
2. **不新增 core 命令**：复用 `task.assign` + `source: 'pull'`（`src/core/types.ts` / `runtime.ts` 只加透传字段）。`COMMAND-PARITY.md` 不涉及。
3. **合同写的 `task-record.ts` 在仓库里不存在**：行映射实际落在 `task-record-dao.ts` 与 `instance-loader-node.ts`。
4. **认领不经命令总线**：走 `McpHost.claimPullTask` 直达 app 层。让出点：`claimPullTask`（`src/app/services/task-service.ts:2716`）进门到 `manager.claimTask` 返回（`:2812–2839`）没有任何 await；唯一的 await 在提交之后的 `finishPullClaim`（`:2676`）。MCP handler 是 async，但调 `host.claimPullTask` 之前全是同步读取，`await` 的是已经算完的结果。入队（`task.assign`）在 runtime 里同步（`src/core/runtime.ts:843` 起）。
5. **`no_claimable_task.reason` 没有「容量满」**：合同列了「无候选 / 全被互斥 / 容量满」，实现取值是 `no_candidates` / `all_excluded`（逐条原因在 `details.excluded`：`dependency_unmet` / `scope_conflict` / `held_for_other`）。容量沿用既有在办上限 `MAX_TASKS=100`（`src/core/types.ts:122`）与 `task_capacity_exceeded`（入队时拒），池策略归后续切片。
6. **回执比合同多几个字段**：合同列 `{ task_id, workspace{path, branch, baseCommit}, spec, delivery, verification_commands, scope_token: null, claim_epoch }`，实现另带 `identity` / `worker_id` / `lease_until`（合同正文别处要求了 identity 与租约）与 `poll` / `heartbeat` 两个下一步指针。
7. **`identity` 标的是那条认领当时凭的凭据**：同一 worker 已有在办时回的是同一份回执 ⇒ 没带票来也可能拿到 `identity: 'wake_ticket'`。合同里「没有票时回执标 `driver-fallback`」说的是首次认领。WIP 里两份测试对这个语义互相冲突，按「直接回那条」保留实现，MCP 层断言改成整份回执相等，并在工具描述与 MCP-SPEC §2.27 里写明。
8. **`claim_conflict` 只在带票时出现**（票面的任务被别人领走或占住）；不带票来晚了的回 `no_claimable_task`。
9. **服务的失败码七个，MCP 只透出四个**：`workspace_unavailable` / `persist_failed` / `invalid_request` 并进 `internal_error`（附录 A 规定工具只能用总表里的码；`workspace_unavailable` 的 hint 按「认领已提交 / 未提交」分开说）。
10. **字段形状**：`claim` 多一个 `expiredAt?`；`spec` 带 `author?` / `assumptions?`（MCP 入队不给，`spec = { text: "# <title>\n\n" + prompt, version: 1 }`）。
11. **MCP 入队必填 `title` / `prompt` / `kind` / `delivery`**，`base_ref` 缺省 `origin/master`；交付合同的键是 camelCase（与 `task_assign` 顶层的 `allowedPaths` 等同名，只是收进了 `delivery` 子对象）。
12. **提交后备不出 worktree**：认领已落地、回不去 `queued`（状态机没有「退认领」），任务如实 `failed`、票不退 —— 与派单式同一处置（`task-service.ts:2662` 起的注释与实现）。

---

## 六、五条门禁的输出（在交付代码 `28680ca5` 上跑；全部经 `cpu-lock` 串行，`node v23.11.1`）

原始日志在 `/tmp/sac-a1-gates/`（`final-gate123.log` 989 行、`eslint-final.json`、`final-gate4.log` 99873 行）。下面贴的是日志原样的头尾，省略处用「…（略）…」标出。

### 门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

`final-gate123.log` 第 1–3 行与第 31–43 行（`tsc` 成功时无输出）：

```
[cpu-lock] 开始：bash /tmp/sac-a1-gates/final-gates-123.sh
node v23.11.1
HEAD 28680ca5
…（略：typecheck 与 typecheck:app 两段，同样各先构建一次 task-engine，清单行逐字相同）…
> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-a1/packages/task-engine/dist/build-manifest.json fingerprint=2693895daba52892b78b9b9a3f6dc3fb23a924fb613d8e8eb7d19fe4eefb64e5 files=9
GATE1_TYPECHECK_OK
```

### 门禁 2 · `npx eslint --max-warnings 0 --format json --output-file … <23 个改动的非测试源码文件>`

eslint 干净时没有 stdout，证据从 JSON 输出数（第一行是日志第 44 行，第二行是对 `eslint-final.json` 的汇总）：

```
GATE2_ESLINT_OK
{"files":23,"errorCount":0,"fatalErrorCount":0,"warningCount":0,"messages":0,"suppressed":0}
```

文件清单 = `git diff --name-only origin/master..HEAD -- '*.ts'` 去掉 `__tests__` 与 `*.test.ts`，与 `/tmp/sac-a1-gates/eslint-files.txt` 逐项核对一致：

```
packages/task-engine/src/task-machine.ts
packages/task-engine/src/types.ts
src/app/services/persistence/instance-loader-node.ts
src/app/services/persistence/task-record-dao.ts
src/app/services/task-service.ts
src/core/runtime.ts
src/core/task/claim.ts
src/core/task/index.ts
src/core/task/manager.ts
src/core/task/wake-ticket.ts
src/core/types.ts
src/stratix-database/StratixDatabase.ts
src/stratix-gateway/index.ts
src/stratix-gateway/mcp/context.ts
src/stratix-gateway/mcp/copilot.ts
src/stratix-gateway/mcp/envelope.ts
src/stratix-gateway/mcp/server.ts
src/stratix-gateway/mcp/tools/pull.ts
src/stratix-gateway/mcp/types.ts
src/stratix-gateway/service/storage.ts
src/stratix-gateway/service/stratix-service.ts
src/stratix-gateway/service/task-execution.ts
src/world/dev/main.ts
```

### 门禁 3 · 定向 jest + 架构对账

`final-gate123.log` 第 928–933 行与第 983–989 行：

```
Test Suites: 32 passed, 32 total
Tests:       681 passed, 681 total
Snapshots:   0 total
Time:        7.614 s, estimated 11 s
Ran all test suites matching /src\/app\/__tests__\/task-service.test.ts|src\/core\/task|src\/stratix-gateway\/mcp|src\/architecture/i.
GATE3A_TARGETED_JEST_OK
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.517 s, estimated 6 s
Ran all test suites matching /src\/architecture/i.
GATE3B_ARCH_JEST_OK
[cpu-lock] 结束 exit=0：bash /tmp/sac-a1-gates/final-gates-123.sh
```

### 门禁 4 · 全量 `npx jest --maxWorkers=4`

`final-gate4.log` 第 1–2 行与第 99864–99873 行：

```
[cpu-lock] 开始：bash -c cd /home/hotjp/Work/stratix-sac-a1 && export PATH="$(mise where node@23.11.1)/bin:$PATH" && echo "HEAD $(git rev-parse --short HEAD) node $(node -v)" && npx jest --maxWorkers=4
HEAD 28680ca5 node v23.11.1
…（略：552 套的逐套输出）…
PASS src/app/__tests__/persistence/atlas-copilot-audit-node.test.ts
  Atlas 副驾 JSONL 审计
    ✓ 只追加自己的审计文件，重启读取仍保留调度记录并限制窗口 (1 ms)

Test Suites: 1 skipped, 551 passed, 551 of 552 total
Tests:       19 skipped, 9156 passed, 9175 total
Snapshots:   0 total
Time:        61.957 s
Ran all test suites.
[cpu-lock] 结束 exit=0：bash -c cd /home/hotjp/Work/stratix-sac-a1 && export PATH="$(mise where node@23.11.1)/bin:$PATH" && echo "HEAD $(git rev-parse --short HEAD) node $(node -v)" && npx jest --maxWorkers=4
```

0 失败；19 skipped 与基线一致。

### 门禁 5 · `git -C /home/hotjp/Work/stratix-sac-a1 diff --check origin/master..HEAD`

在 `28680ca5` 上跑：无输出，`exit=0`。本报告提交前用 `git diff --check --cached` 对报告自身做了同一项检查（报告只含 Markdown，不影响门禁 1–4）。

---

## 七、动过的共享文件（全部追加式最小增量）

| 文件 | 增量（`origin/master..28680ca5`） | 合并时注意 |
|---|---|---|
| `packages/task-engine/src/types.ts` | +103 / −0：`CharacterTask` +11 个可选字段、5 个常量、8 个类型 | 别的切片给 `CharacterTask` 加字段会在这里相遇；都是可选字段，两边都留即可 |
| `src/stratix-gateway/mcp/server.ts` | +7 / −3：导入并登记三件工具（`:110` 起）；三处注释「二十七件」→「三十四件」（master 上那几处注释本来就落后于实际的 31 件） | 件数注释与登记清单 |
| `src/stratix-gateway/mcp/envelope.ts` | +20 / −0：`MCP_ERROR_CATALOG` +4 码（`no_claimable_task` / `claim_conflict` / `wake_ticket_invalid` / `task_not_claimable`） | 追加在 `internal_error` 之前 |
| `src/stratix-gateway/mcp/types.ts` | +41 / −1：`McpErrorCode` +4；`McpHost` 端口 `claimPullTask` / `heartbeatPullTask` / `labelValidator` | 端口都是可选的 |
| `src/stratix-gateway/mcp/context.ts` | +20 / −1：透传上述三个端口到宿主 | |
| `docs/MCP-SPEC.md` | +292 / −3（第三节「文档」） | 版本号与节号会与并行切片撞号 |
| `src/stratix-gateway/mcp/__tests__/registry.test.ts` | +4 / −1：标题「三十四件」；顺序清单尾部 +3 件 | |
| `src/stratix-gateway/mcp/__tests__/transport.test.ts` | +4 / −1：注释「三十四件工具」；顺序清单尾部 +3 件 | |
| `src/stratix-gateway/mcp/__tests__/tool-contract.test.ts` | **未动** | |

不在共享清单里、但被 A1 改动的既有文件（都是必要连带）：`src/stratix-gateway/mcp/copilot.ts`（白名单 +1）、`src/stratix-gateway/mcp/__tests__/character-edit.test.ts`（`registry.size` 31 → 34 与标题）、14 个 schema 测试（版本字面量）、`src/stratix-database/StratixDatabase.ts`（DDL 18 → 19）、`src/core/types.ts` / `runtime.ts` / `task/index.ts`、`src/stratix-gateway/index.ts` / `service/*`、`src/world/dev/main.ts`。

没碰的：`src/core/labels/**`、`src/core/capability/**`、`src/core/dispatch-policy/**`、scope guard 与凭据文件、`label-store.ts`、`capability-store.ts`、`docs/rubric/*`、`docs/COMMAND-PARITY.md`，以及 `/home/hotjp/Work/stratix` 与 `/home/hotjp/Work/stratix-autopilot` 两个检出。

---

## 八、给集成者的提示

1. **schema 版本号要串行**：本分支 `TARGET_SCHEMA_VERSION` 18 → 19，另有 14 个测试里的字面量 `18` 改成 `19`。别的切片如果也升版本，合并后要串成 19 / 20…，并把字面量改成当时的当前目标版本。三列的兜底（`ALTER ADD`，可空无 DEFAULT）可以重复执行。
2. **MCP-SPEC 的号是本分支单方面取的**：v1.26、§2.26–§2.28、排序位 28.4–28.6（`tools/list` 第 32–34 位）。并行切片加工具 / 升版本时要整体重编号；代码注释里也写着节号（`server.ts:110` 起、`registry.test.ts:97` 起 = §2.26–§2.28；`mcp/types.ts:216` = §2.27）。重排后可以用 `/tmp/sac-a1-gates/spec-schema-check.ts`（经 cpu-lock、`npx tsx`）再核一遍规范与代码一致。
3. **工具件数**：默认工具面 34 件（master 31）。合并后按实际重算 `character-edit.test.ts` 的 `registry.size` 与两份顺序清单。eslint 验收别把 `__tests__/` 列进去（ignorePatterns 会把它们判死）。
4. **两条新事件 `task.enqueued` / `task.claimed`**：消费者只有 task-service（前者落快照，后者无事可做——快照在提交前已同步落库）。三段 typecheck 通过，没有漏接的穷举 switch。
5. **`persistTaskStrict` 是新端口**：存储件已接（`src/stratix-gateway/service/storage.ts:520`），组合根已贯通。没接的宿主退回「尽力落一次」—— 生产路径务必保证接了，否则「同步落库失败不回执」会退化。
6. **认领要求执行环**：MCP 入队的任务必带 `delivery`（⇒ 声明了工作区合同）⇒ 认领需要项目根 + worktree 托管器；缺件回 `internal_error` 且认领不提交（任务仍在池里，`pull.test.ts:1413`）。没挂 `McpHost.claimPullTask` 的宿主（如 stdio）同样回 `internal_error`（`pull.test.ts:1404` / `:1616`）。
7. **`identity` 语义**（第五节第 7 条）别按「本次调用带没带票」去读。
8. **占位承接人** `pool:unclaimed`：按角色聚合的读口（任务看板、`stratix_task_status` 的 `character` 段、按角色的队列长度）会看到它。
9. **常量一览**（后续切片可调）：票 10 分钟、软预留 90 秒、租约 15 分钟、巡检 60 秒、票台上限 512、票面 hints 至多 8 个、入队的 `needs` / `requires` / `excludes` / `pool_hint` 各至多 32 项（`pull.ts:74`）。
10. **两套时钟**：租约到没到期由任务域的时钟裁决；票 / 软预留 / 候选等待时长读 task-service 的时钟（`pullNow()`）。测试里还要注意 store 的 `pushNotice` 用的是真实 `Date.now()`。

---

## 九、没做的事

- **唤醒票与软预留不落盘**：票台在内存，进程重启即清空；票是凭据，落盘牵涉加密与回收，后置。
- **泵还没签发票**：`issueWakeTicket` 有函数（`wake-ticket.ts:139`）、有服务口（`task-service.ts:4654`）、有 15 例单测，但没有生产调用方（泵在后续切片接）。在那之前 worker 都走「自报 `worker_id`」这条路，`claim_conflict` 在真机上不会出现。
- **worker 的完成 / 失败回报入口**（显式 complete / fail）不在本切片；拉取式任务 `failed` / `cancelled` 时只落快照、清认领簿记、收工作区，回流 / exp / 会话记账没接。
- **`scope_token` 恒 `null`**（代码注释写的是由另一切片的 `issueTaskClaimCredential` 接，`task-service.ts:1898`）；`stratix_task_heartbeat` 不校验调用方身份。
- **租约过期只标认领记录**：相位不变、不重排、不收进程。
- **标签词表**：只查形状；`host.labelValidator` 端口已留、组合根未接（词表由另一切片提供）。
- **`pool_hint` / `family` / `difficulty` / `risk` / `needs` 只落字段**，匹配与池策略未实现；`no_claimable_task.reason` 没有「容量满」。
- **撤回入队**：`stratix_task_cancel` 对 `queued` 拉取式任务没有专门用例（代码路径走既有的排队取消分支，状态机 `cancel` 只认 `queued`），MCP-SPEC 没作承诺。
- **真机没验**：worktree 的建立在测试里走托管器替身，没在真实仓库 / Electron 上手动走一遍三件工具。
- `docs/COMMAND-PARITY.md`、`docs/rubric/` 未动。
