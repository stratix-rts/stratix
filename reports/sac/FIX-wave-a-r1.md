# FIX wave-a r1 —— 跨模型评审 blocker / major 收修报告

> 状态：**裁决 1–7 全部落代码并提交；五条门禁全绿；major 没有全清**（14 条里修了 10 条，2 条在本基线已不成立，2 条未修 —— 见 §0 / §4）。
> 分支 `sac/fix-wave-a-r1`（基线 `sac/wave-a` @ `f6b4b974`，已含 B04 / B05）。工作清单：`reports/sac/REVIEW-wave-a.md`（36 条 = 2 blocker + 14 major + 20 minor）。
> 现场与铁律：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/COMMON.md`。
> 模型：实现者 glm-5.4；收修者是 Claude Code worker，会话 harness 自报模型 **`glm-5.4`**（环境变量 `ANTHROPIC_MODEL`）。派单写的是「另一族」，与会话自报不一致 —— 如实记下，**本单不声称跨模型复核**。

## 0. 结论（三句话）

1. 2 条 blocker（A3-1 / A3-2）全修；14 条 major 修了 10 条（A0-1 / A0-2 / A0-3 / A0-5 / A2-3 / A2-4 / A2-6 / B06a-1 / B06a-7 / INT-1），A2-1 与 A2-5 在本基线已不成立（B05 已并入，本单没为它们改代码），A1-1 / A1-2（跨实例的认领原子性）**未修**。
2. 五条门禁全绿：typecheck ×3 exit 0（0 个 `error TS`）；eslint 19 个改动的源码文件 0 error；`src/architecture` 31 passed；全量 jest 9873 passed / 0 failed / 19 skipped；`diff --check` 干净。
3. 20 条 minor 一条没动，列在 §5；要父会话接着拍板的三件：A1-1（同一数据目录两个实例能同时认领一条任务）、令牌与租约不同寿（心跳续租不续令牌，长任务的 worker 到期后带令牌会被拒）、A2-5 的字面出入（B05 的池唤醒间隔没有取自策略）。

## 1. 评审对象与基线的差异（先说清）

评审针对的是 B04 / B05 合并**之前**的 wave-a（`6ef455d4`，基线 `a950f387`）；本单的基线已经并入 B04 / B05。因此个别 finding 在本基线上已经不成立或口径变了：

- **A2-1「策略没有任何消费者」已过期**：B05 的匹配泵读策略 —— `src/core/dispatch/match.ts:301`（`respectPoolHint`）、`:404`（`claimGraceMs`）、`src/core/dispatch/pump.ts:1011`（`unmatchedTimeoutMs`）、`src/app/services/dispatch-pump-service.ts:49`（import `DispatchPolicy`）；评审说「没有任何读者」的 `pool_hint` 现在也有了（`match.ts:113` / `:300`）。
- **A2-5「两份合同互相打架」已被 B05 改口径**：池唤醒间隔没有进 A2 的策略，而是泵的可调项 `tuning.poolWakeIntervalMs`（`src/core/dispatch/pump.ts:107-110` 写明原因；缺省 = 节拍的九成，`dispatch-pump-service.ts:298-299`）。这是全局一个数，不是「每个池一个、取自策略」—— 与 B05 SPEC 第 4 条的字面仍有出入，见 §4。
- **A1-2** 引用的用例在本基线上标题已写明范围：`src/app/__tests__/task-service.test.ts:3737`「**同一事件循环里** Promise.all 发 50 次 claim:true …」。评审说的缺口实质就是 A1-1。
- 本单动过的共享文件与 B04 / B05 撞到的地方：错误码目录（见 §2「订正」）。

## 2. blocker 与 major 逐条去向

| # | 评审编号 | 等级 | 去向 | 提交 |
|---|---|---|---|---|
| 1 | A3-2 令牌前缀判定大小写敏感 | blocker | **已修** | `46cffe5d` |
| 2 | A3-1 作用域令牌没有签发点 | blocker | **已修** | `c169f6df`（lint 订正 `25a54c31`） |
| 3 | A0-1 入队不查词表 | major | **已修** | `224de823` |
| 4 | A0-2 引用计数口没接线 | major | **已修** | `224de823` |
| 5 | A0-3 副驾端点缺件 | major | **已修** | `224de823` |
| 6 | A0-5 inputSchema 与实现不一致 | major | **已修** | `1afdb05c` |
| 7 | A2-3 池名两套规范 | major | **已修** | `f0eba85c` |
| 8 | A2-4 「池」两套归属语义 | major | **已修** | `f0eba85c` |
| 9 | A2-6 档位判定两份实现 | major | **已修** | `f0eba85c` |
| 10 | INT-1 五条切片之间零接线 | major | **已修**（汇总项；随 #2 #3 #4 #5 落） | `c169f6df` + `224de823` |
| 11 | B06a-1 deny 清单与 S00 不一致 | major | **已修**（19 → 42 项） | `d3911b35` |
| 12 | B06a-7 `--config-override` 替换语义没写明 | major | **已修**（注释与报告写明，不改行为） | `d3911b35` |
| 13 | A2-1 策略没有消费者 | major | **本基线已不成立**（B05 已消费；未改代码） | — |
| 14 | A2-5 池唤醒间隔字段 | major | **本基线已由 B05 改口径**（未改代码；字面出入待裁决） | — |
| 15 | A1-1 认领原子性只在单进程 | major | **未修**（见 §4） | — |
| 16 | A1-2 50 并发用例证明面窄 | major | **未修**（与 A1-1 是同一件事；见 §4） | — |

### A3-2（blocker，已修，`46cffe5d`）

- 修了什么：`src/stratix-gateway/mcp/scope-guard.ts` 的 `scopeTokenFromAuthorization` 末尾改走 `hasScopeTokenPrefix`（`slice(0, 3).toLowerCase() === 'st_'`，现 `scope-guard.ts:83`），返回的仍是凭据原文。前缀语义不变（`st_` 开头才算作用域令牌），只是比较改大小写不敏感。
- 为什么够：凭据口的形状校验只认小写 `st_` ⇒ `ST_…` 到校验口判 `malformed` 被拒，不再退回 legacy 全权。
- 用例（提交当时的数字）：`scope-guard.test.ts` +4（纯函数层 / 在期 / 过期 / 已吊销的改写令牌都回 `malformed` / 协议层一例 / HTTP 层一例）。**修前这 4 条全红（4 failed / 44 passed），修后 48 passed。**

### A3-1（blocker，已修，`c169f6df`）

- 修了什么：`TaskServiceDeps` 新增可选端口 `taskClaimCredentials`（只取签发口）；`finishPullClaim` 在隔离工作区备好之后、回执之前调 `issuePullClaimScopeToken`（`task-service.ts:2841-2853`），绑定 任务 / worker / epoch，`ttlMs` = 这次认领的租约时长（`leaseUntil - claimedAt`）；回执 `scope_token` 从恒 `null` 改为令牌明文。组合根（`index.ts`）把凭据服务的创建点前移到 `bootStratixService` 之前并传入，经 `boot.ts` → `task-execution.ts` 转发到 `createTaskService`；公共端点与副驾端点仍共用同一个实例。
- 不签发的情形：票无效 / 没有可领任务 / 认领提交失败 / 租约已过期 / 隔离工作区备不出来 / 端口没接。
- 签发失败：任务 `failed`，回 `workspace_unavailable` + `claimed: true`（与「工作区备不出来」同一处置，不凭空造新码）。
- 同一票幂等重入：靠 A1 既有的在途回执缓存（`pullClaimOutcomes` / `pullTicketOutcomes`，同一个 Promise）回同一份回执 ⇒ 同一枚令牌。**凭据服务未改**（见 §3 ①）。
- 用例：`pull.test.ts` +4、`task-service.test.ts` +4。定向三份 291 passed（提交当时）。
- 这条只接了「签发」这一半；令牌能不能真的约束 worker 还差后面几环，见 §8 第 1 / 2 条。
- `25a54c31`：这条提交在 `boot.ts` 里把 `task-claim-credential` 的 type import 放错了次序（eslint `import/order`），只挪了一行。

### A0-1 / A0-2 / INT-1（major，已修，`224de823`）

- 修了什么：新增 `src/stratix-gateway/service/label-ports.ts`（两个端口的生产实现）——`createLabelValidator(labelStore)`：每次读盘问词表（不缓存，词表改了立即生效）；`createLabelReferenceCounter({ store, capabilityStore })`：数世界态里的任务单（`kind:<labels.kind>` / requires / excludes）与能力登记表里 labels 含它的记录。组合根 `index.ts` 把这两个闭包挂到 `mcpHost` 与 `copilotMcpHost`。
- 生效的行为：`stratix_task_enqueue` 的 kind / requires / excludes 不在词表 ⇒ `unknown_label`（带 `details.unknown`；`tools/pull.ts:122`；形状不对仍是 `invalid_arguments`）；`stratix_label_define` 的 remove 对仍有引用的标签拒（`invalid_arguments` + `details { label, tasks, profiles }`）。
- 用例：`service/__tests__/label-ports.test.ts`（新，9 条）+ `mcp/__tests__/pull.test.ts` 改 3 条既有词表用例并新增跨切片入队用例。定向十份 238 passed（提交当时）。
- 取舍见 §3 ②。

### A0-3（major，已修，`224de823`）

- 修了什么：副驾白名单补五件 —— `stratix_dispatch_policy_get` / `_set`、`stratix_label_define`、`stratix_capability_get`、`stratix_worker_profile_set`（`mcp/copilot.ts`，次序 = 注册表排序位 29.1–29.5）；副驾 host 挂上调度策略服务、能力登记表、词表存储。`stratix_capability_eval` 没进白名单（裁决没点；`copilot.ts:55` 的注释写明）。
- 用例：`pull.test.ts`（词表）与 `mcp/__tests__/pool-semantics.test.ts`（策略 × 画像，见下）各有一条走副驾端点。
- 副作用请父会话知悉：副驾端点现在能带 `confirm` 改调度策略，而策略工具本身不鉴权（minor A2-2，见 §5）。

### A2-3 / A2-4 / A2-6（major，已修，`f0eba85c`；`unknown_pool` 的目录位置由 `1afdb05c` 订正）

- 修了什么：
  - **池的唯一权威是 A2 策略 `pools` 的键名**：`core/capability/patch.ts` 的 `applyCapabilityPatch` 新增可选判据 `isKnownPool`，`patch.pool` 给了非 null 的值却对不上 ⇒ 新拒绝码 `unknown_pool`（带出那个池名）。MCP 工具 `stratix_worker_profile_set` 把判据接上（从 `host.dispatchPolicy.get().policy.pools` 造），回新码 `unknown_pool`（`details.pool`；在错误码目录里排在 `capability_not_found` 之后，`mcp/envelope.ts:158`）。
  - **池名规范**：`validate.ts:57-59` 新增 `DISPATCH_POLICY_POOL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/` 与 `DISPATCH_POLICY_POOL_NAME_MAX_LENGTH = 40`，只加在 `pools` 的键上；类别名 / 保留类别名仍是宽规范。
  - **档位判定只剩一份实现**：`DEFAULT_TIER_FLOOR` 由 `COMPETENCE_TIERS.filter((tier) => tierCovers(tier, difficulty))` 生成（`core/dispatch-policy/defaults.ts:27-41`），取值与原表逐项相同。
- 用例：`validate.test.ts` +2、`defaults.test.ts` +1、`patch.test` +4、`mcp/__tests__/capability.test.ts` +6、新文件 `mcp/__tests__/pool-semantics.test.ts`（5 条跨切片：策略定义池 × 画像写 pool、池名只有一种写法、策略改了立即生效、副驾端点同一条规则、缺省 tierFloor × `tierCovers` × B05 匹配泵）。定向 19 份 369 passed；`src/architecture` 5 份 31 passed（提交当时）。
- 取舍见 §3 ③。

### A0-5（major，已修，`1afdb05c`）

- 修了什么（按「显式接受 null」这一支，以实现为准：实现本就收 null、描述也写明「null = 这个族回到 unknown」）：`stratix_worker_profile_set` 的 `competence.code / docs / ui / analysis` 的 `enum` 补上 `null`（`mcp/tools/capability.ts:355-358`）；`JsonSchemaProperty.enum` 的类型放宽为 `readonly (string | null)[]`；schema 门的 `enum` 不再对 `null` 跳过（enum 含 `null` 才收，与客户端侧校验器同一口径），错误文案把 `null` 列为合法取值。
- 用例：`tool-contract.test.ts` 新增契约自洽检查（全工具面递归：type 含 `null` ⇔ enum 含 `null`）；`validation.test.ts` +1（enum 含 null 才收 null）；`capability.test.ts` 既有断言改为含 null，并 +2（四个族的 null 过门回到 unknown / 词表外档位的文案列出 null）。`src/stratix-gateway/mcp` 全目录 29 份 653 passed（提交当时）。
- 对外行为不变：工具面里「type 含 null 且带 enum」的字段只有这四个，它们本就收 null。

### 订正：`unknown_pool` 在错误码目录里的位置（`f0eba85c` 带进的一个回归，`1afdb05c` 修掉）

- `f0eba85c` 把 `unknown_pool` 放在 `internal_error` 的紧前一位，结果 B04 的 `pull-result.test.ts`「持有校验两码排在 internal_error 之前」红了（那条用例按相对位置钉住 `task_not_held` / `claim_epoch_mismatch` 紧挨 `internal_error`）；当时的定向集没含这份文件。
- `1afdb05c` 把它挪到 `capability_not_found` 之后（与 A0 的 `unknown_label` / `capability_not_found` 相邻），B04 的用例一字未改、恢复为绿。现次序：`… → unknown_label → capability_not_found → unknown_pool → … → task_not_held → claim_epoch_mismatch → internal_error → task_scope_violation`。
- 教训：动错误码目录后要跑整个 `src/stratix-gateway/mcp`，不能只跑自己那份定向集。

### B06a-1（major，已修，`d3911b35`）

- 修了什么：`OPENCLAW_EXEC_DENIED_TOOLS`（`src/app/services/cli-transport/adapters/openclaw.ts:274`）从 19 项补到 42 项 —— 前 19 项（合同顺序）一字未动，23 项追加在后面，展开后禁掉 27 件工具。逐项清单与展开结果见 `reports/sac/B06a-openclaw-exec.md` §11.1。禁完后 worker 还拿得到 14 件（文件 5 + `exec` + 模态生成 4 + 技能只读 3 + `decision_evaluate`）。
- 名字的来源：对着**本机在跑的** openclaw v2026.12.1 的工具表（只读探针：只 import 上游的纯函数 `resolveCoreToolProfilePolicy("coding")` 与组表，没起任何 openclaw 进程、没读用户配置）—— `coding` 档 58 件，禁完合同 19 项余 41 件，与评审数字一致。
- 用例：`cli-transport-openclaw-exec.test.ts` 的完整清单断言改为 42 项逐项对照；新增一条把「41 → 14」钉住（41 件的上游快照在测试里，新加的每一项都得是真名字，禁完剩下的必须恰是那 14 件）。63 passed（提交当时）。
- **与裁决字面的出入**：裁决写「对照 S00 §3 的工具面，补齐到与 S00 一致」。S00 证据 §6 实施清单第 2 条 + 第 3 条给出的正是合同那 19 项 —— 实现与 S00 **本来就一致**，评审 B06a-1 指的是这 19 项**不够**（`coding` 档之上还开着密钥 / 发布 / 出网 / 跨会话）。按「把 major 修掉」的目标，取评审点名的那批补齐（评审「建议」里的七件全在，另加同类 16 项）；取舍见 §3 ④。

### B06a-7（major，已修，`d3911b35`）

- 修了什么（不改行为）：`OPENCLAW_EXEC_DENIED_TOOLS` 与 `openclawExecConfigOverride` 的注释改准 —— `--config-override` 的数组是**替换**语义，这份 `tools.deny` 会顶掉上游用户配置里全局的那一份，所以**清单必须整份给出**（要多禁一件就加进这个常量，不要写在部署侧的全局 deny 里）。`reports/sac/B06a-openclaw-exec.md` 新增 §11.2 写明同一件事，并订正 §9 第 4 条的口径。

## 3. 与裁决的偏差与取舍

① 裁决 2 括号里写「凭据服务按 taskId + epoch 幂等」。实现上**没有改凭据服务**：它落盘只存 sha256、A3 SPEC 明写「明文只返回一次」，服务级缓存明文会违背该条。「同一票回同一令牌」由 A1 既有的在途回执缓存保证（同一张票重放拿到的是同一个 Promise）。括号那句按「同 taskId + epoch 重复签发不改变授权范围、不互相吊销」理解，现有实现已满足。

② 裁决 3 只点了 `index.ts`。

- 为了让接线可测、不在组合根里堆逻辑，新增了小模块 `service/label-ports.ts`（新文件，不动既有文件）。
- 引用计数把**任何相位**的任务单都算上（含历史任务与 excludes）—— 移除一个还被任务单引用的标签会让那张任务单的筛选条件永久失效；世界态任务列表有上限，被挤掉的旧任务不计。
- `stratix_capability_eval` 没进副驾白名单（裁决没点）。

③ 裁决 4（池语义）：

- 池名规范只加在 `pools` 的键上；引用池的地方（priority / reserve / weights / budgets）靠「池必须存在」兜住写法差异（引用处写 `Local` ⇒ 报「引用了不存在的池」）。
- A0 一侧的形状预检（`POOL_PATTERN`、`MAX_POOL_LENGTH` = 64、schema `maxLength`）**没有收紧** —— 收紧要么在 core/capability 里再写一份池名规则，要么让 capability 依赖 dispatch-policy（成环）。于是不合规范的池名分两条路被拒，都不会落盘：① 过得了 A0 形状、却在策略里定义不出来的写法（下划线、点、数字开头）⇒ `unknown_pool`；② 大写开头在 A0 的形状预检就按 `invalid_arguments` 拒（既有行为，没走到核对策略那一步）。
- 宿主没挂 `dispatchPolicy` 端口而 patch 带非 null 的 pool ⇒ `internal_error`（fail-closed，不落盘；生产 `index.ts` 两个 host 都挂了）。判据惰性求值：形状错先报 `invalid_arguments`。`pool: null` 是清除，不用核对。
- 池被移出策略后，**已经标了它的旧记录不会被改写**（校验只管写入那一刻）；这类记录在 B05 泵里怎么处理不在本单范围（见 §8 第 3 条）。
- 跟着改的数字：顶格策略文件实测从 2,046,348 字节降到 1,940,364 字节（池名短了），`dispatch-policy-service.test.ts` 的窗口从 (200 万, 210 万) 改为 (190 万, 200 万)，窗口变窄不是放宽。

④ 裁决 6（deny 清单）：

- 补的范围比评审「建议」那一句多。评审的建议是补 `secrets` / `github_publish` / `web_fetch` / `web_search` / `bundle-mcp` / `sessions_create` / `conversations_turn` 七件；它同一行还列了 `x_search`、`memory_get` / `memory_search`、`sessions` / `session_project` / `session_status`、`code_execution`、`ask_user` / `suggest_task` / `create_goal` / `progress_card` / `skill_workshop` 是「要害」。我把这些类别里**同一意图**的一并补了（`github_identity_status`、`conversations_list`、`presence`、`agents_wait`、`personal_instructions`、`dismiss_task`、`update_goal` / `get_goal`），理由是 S00 §2 的三条意图本就是「不许发消息 / 起子会话」「跨会话不可见」「不加载共享技能」，只禁一半等于没禁。
- **出网检索（`group:web`）也禁了** —— 这是唯一一处有能力代价的取舍：worker 查不了线上资料。评审把它列在要害里；要放开，从清单里删那一行即可（单测的 41 → 14 快照要同步改）。
- `decision_evaluate`、`skills_read` / `skills_search` / `skill_library` 留着：前一个是推理辅助，后三个在 `skills = []` 下读不到东西。
- 没做：把上游全局 deny 读出来与清单合并（见 B06a 报告 §11.2）；真机测工具面。

## 4. 未修的 major 与理由

### A1-1 / A1-2：认领的原子性只在单进程内成立 —— 未修

- 问题（评审原话的要点）：任务状态在进程内存里，SQLite 只是快照；同一个 dataDir 上起两个实例，各持一份内存副本，**可以同时认领同一条 pull 任务**（两边都以为自己拿到了）；唤醒票也是内存表，跨实例不认。50 并发用例验证的是「单次认领内部不被打断」，不覆盖跨实例。
- 为什么本单不修：
  - 要做就得给认领加跨进程互斥（SQLite 的条件更新，或数据目录上的文件锁），改的是 A1 的认领核心（`claimPullTask` / `manager.claimTask` 的同步段）与开机加载路径，不在裁决清单里，也超出 A1 SPEC 的验收范围（SPEC 只要求同一事件循环里 50 次）。
  - 「同一数据目录多实例」是不是要支持的场景，本身需要父会话先定（A3 的凭据登记表按这个场景设计并有用例；A1 没有）。定下来再改，比在这里先塞一把锁稳。
- 与本单的相互作用（请一并考虑）：A3-1 接线后，两个实例各自认领成功会**各签一枚令牌**（worker / epoch 可能不同）；登记表共享在同一 dataDir，两枚都有效到各自的租约到期。令牌只把调用限定在「这一条任务」上，所以不放大权限；但「两边都以为自己在干活」这件事没有变。
- A1-2 单独看没有可改的：用例标题在本基线已写明「同一事件循环里」（`task-service.test.ts:3737`），证明面如实；缺的是 A1-1。

### A2-1：策略没有消费者 —— 本基线已不成立（未改代码）

B05 已并入并消费策略（证据见 §1）。评审的**另注没有处理**：与「宽限」有关的三个数仍各说各话 —— A2 `claimGraceMs` 缺省 60 秒、DESIGN §9.4「软预留」的 90 秒、A1 的租约 `DEFAULT_CLAIM_LEASE_MS` = 15 分钟（`packages/task-engine/src/types.ts:215`）。三者谁管谁，要在接泵的文档里一次说清（列进 §5）。

### A2-5：池唤醒间隔字段 —— 本基线已由 B05 改口径（未改代码）

B05 没有往 A2 的策略里加字段（A2 的池结构是封闭的 `{ modelFamilies, concurrency }`），而是把唤醒间隔做成泵的可调项 `poolWakeIntervalMs`（全局一个数）。评审要的「开工前裁决：A2 补字段，还是 B05 改口径」在实现上已经走了后一支。**剩下的是字面出入**：B05 SPEC 第 4 条写的是「每个池的唤醒间隔 … 来自策略」，现状是「全局一个数、来自泵的可调项」。要不要给 A2 的池补一个可选的唤醒间隔字段，属于 B05 分支的口径问题（按派单「B04 / B05 分支自己的问题不归本单」），请父会话裁决；本单没有为此改 A2 的 schema。

## 5. 留给下一批

### 5.1 评审标 minor 的 20 条（本单一条没动）

| 编号 | 要点 | 本单之后的状态 |
|---|---|---|
| A3-3 | legacy = 全权且是缺省；不带令牌的调用不受约束（不是网络边界） | 未变。A3-1 接线后这句更要紧：worker 不带令牌就是全权 |
| A3-4 | 白名单里四件工具尚不存在；`claim:true` 在白名单外 | 未变。链路是「不带令牌认领 ⇒ 回执带令牌 ⇒ 后续带令牌」，设计上的先后次序 |
| A3-5 | 白名单按工具名判定，建议把「任务键名」也钉住 | 未变 |
| A3-7 | A3 没有随代码提交报告；MCP-SPEC v1.26 行指向不存在的文件 | 未变（本单不替 A3 补写报告） |
| A1-3 | 心跳不校验持有者 | 未变；与 §8 第 1 条相关 |
| A1-4 | 标签两处存法不同（kind 裸名 / requires 全限定） | 未变 |
| A1-5 | 合同写 `pool_hint`，实现是 `poolHint` | 未变 |
| A0-6 | 坏词表文件降级成「起始词表」而不是「空」 | 未变 |
| A0-7 | 登记表一条记录坏 ⇒ 整张表清零 | 未变 |
| A0-8 | 「合法标签」两套定义，入队侧更宽 | **口径收窄了一半**：入队现在要过词表（`unknown_label`），入队侧更宽的形状预检只剩预筛作用；两套定义都还在 |
| A2-2 | 策略工具没有鉴权，要产品拍板 | **面变大了**：按裁决 3，副驾端点现在也能带 confirm 改策略 |
| A2-7 | JSON 重复键让「池名唯一」无法执行 | 未变 |
| A2-8 | MCP-SPEC 给 diff path 举的例子（带下标）与实现不一致 | 未变 |
| A2-9 | `onlyFor` / `reserveFor` 不查词表 | 未变 |
| B06a-8 | 合同 19 项里有 5 项在 `coding` 档工具表里不存在（惰性） | 未变（这 5 项原样保留；合同层问题） |
| B06a-9 | exec 形态不支持续接，带 `sessionId` 的派单会硬失败 | 未变 |
| B06a-3 | argv 与 SPEC 不一致但实现是对的（合同纠正） | 未变 |
| B06a-5 | 真机门禁从未在本机跑过 | 未变 |
| INT-4 | MCP-SPEC §3.1「写工具 → 落点」表缺 A0 两件写工具 | 未变 |
| INT-5 | A0 报告里的排序位与节号过期 | 未变 |

### 5.2 本单带出来、需要有人接的

- A1-1（跨实例认领）与「多实例是否是支持的场景」—— 父会话裁决。
- 令牌与租约不同寿（§8 第 1 条）。
- A2-5 的字面出入与 A2-1 的另注（三个「宽限」数）。
- A2-2：两个端点都能无鉴权改策略。

## 6. 五条门禁

命令都经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行跑，`npm` / `npx` 前加 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`。**五条门禁在 `f7e36f45` 上整套复跑过一遍（09:32–09:34），下面贴的是这次复跑的输出**；此后只有本报告的这一处文字改动。`f7e36f45` 与 `25a54c31` 之间只差两个报告文件（`fbca69ae`、`f7e36f45`），代码逐字节相同；上一轮（`25a54c31`，09:19–09:24）五条同样全绿。jest 不读 `reports/sac/*.md`：`src/` 与 `packages/` 下只有 `openclaw.ts:68` 的一行注释提到它；`scripts/sac-openclaw-exec-gate.sh` 也提到，那是真机门禁脚本，不在 jest 里。

**① typecheck ×3**（09:34，exit 0；`grep -c 'error TS'` = 0。每个脚本之间还有 task-engine 的 build 输出，`[cpu-lock]` 行里的完整 PATH 省略）：

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
[cpu-lock] 结束 exit=0 … typecheck
> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
[cpu-lock] 结束 exit=0 … typecheck:app
> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit
[cpu-lock] 结束 exit=0 … typecheck:tests
```

**② eslint**（只列 `f6b4b974..HEAD` 改动的 19 个源码文件，不含测试与报告；`--cache --format json --output-file`）：

```
npx eslint <19 个文件> --cache --format json --output-file /tmp/sac-fix-r1/eslint-gate.final.json
exit=0
files 19 errors 0 warnings 0
```

文件清单由 `git diff --name-only --diff-filter=AM f6b4b974..HEAD -- 'src/**/*.ts'` 去掉测试得到，共 19 个。第一次跑（`d3911b35` 上）有 1 个 error：`src/stratix-gateway/service/boot.ts:150 import/order`（来自 `c169f6df`），`25a54c31` 修掉后复跑如上。

**③ 定向 jest 与 architecture**（`src/architecture --runInBand`，exit 0）：

```
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.802 s
```

各条裁决的定向集与当时的 passed 数写在 §2 各条里；全量（④）覆盖了它们。

**④ 全量 jest**（`npx jest --maxWorkers=4`，09:33，exit 0）：

```
Test Suites: 1 skipped, 577 passed, 577 of 578 total
Tests:       19 skipped, 9873 passed, 9892 total
Snapshots:   0 total
Time:        40.187 s, estimated 63 s
```

上一轮（`25a54c31`）同样是 0 失败：9873 passed / 19 skipped，耗时 69.742 s。

**⑤ `git -C /home/hotjp/Work/stratix-sac-fix diff --check origin/master..HEAD`**（`origin/master` = `a950f387`）：

```
第一次（25a54c31）：
reports/sac/B06a-openclaw-exec.md:305: new blank line at EOF.
exit=2
fbca69ae 删掉那个空行之后：无输出，exit=0
f7e36f45 上复跑：无输出，exit=0
```

## 7. 改了什么（文件清单）与动过的共享文件

| 提交 | 内容 | 文件 |
|---|---|---|
| `46cffe5d` | A3-2 | `mcp/scope-guard.ts`、`mcp/__tests__/scope-guard.test.ts` |
| `c169f6df` | A3-1 | `app/services/task-service.ts`、`stratix-gateway/index.ts`、`service/boot.ts`、`service/task-execution.ts`、`mcp/tools/pull.ts`、`docs/MCP-SPEC.md`、`mcp/__tests__/pull.test.ts`、`app/__tests__/task-service.test.ts` |
| `224de823` | A0-1 / A0-2 / A0-3 / INT-1 | 新增 `service/label-ports.ts`、`service/__tests__/label-ports.test.ts`；`index.ts`、`mcp/context.ts`、`mcp/copilot.ts`、`mcp/tools/pull.ts`、`mcp/types.ts`、`mcp/__tests__/pull.test.ts`、`docs/MCP-SPEC.md` |
| `f0eba85c` | A2-3 / A2-4 / A2-6 | `core/dispatch-policy/validate.ts`、`defaults.ts`、`core/capability/patch.ts`、`app/services/dispatch-policy-service.ts`（注释）、`mcp/tools/capability.ts`、`mcp/tools/dispatch-policy.ts`、`mcp/types.ts`、`mcp/envelope.ts`；测试 `validate.test.ts`、`defaults.test.ts`、`patch.test.ts`、`capability.test.ts`、`dispatch-policy-service.test.ts`、新增 `mcp/__tests__/pool-semantics.test.ts`；`docs/MCP-SPEC.md` |
| `1afdb05c` | A0-5 + `unknown_pool` 位置订正 | `mcp/tools/capability.ts`、`mcp/types.ts`、`mcp/validation.ts`、`mcp/envelope.ts`；测试 `tool-contract.test.ts`、`validation.test.ts`、`capability.test.ts`；`docs/MCP-SPEC.md` |
| `d3911b35` | B06a-1 / B06a-7 | `app/services/cli-transport/adapters/openclaw.ts`、`app/__tests__/cli-transport-openclaw-exec.test.ts`、`reports/sac/B06a-openclaw-exec.md` |
| `25a54c31` | lint 订正 | `service/boot.ts`（挪一行 import） |
| `fbca69ae` | 门禁⑤订正 | `reports/sac/B06a-openclaw-exec.md`（删文件末尾空行） |
| `f7e36f45` | 本报告收尾 | `reports/sac/FIX-wave-a-r1.md` |

（路径省略了 `src/` 前缀。）

**动过的共享文件**（都是追加式或局部改）：

- `docs/MCP-SPEC.md`：演进表新增 v1.31 一行（行内 ①–⑦ 七条，`MCP-SPEC.md:2693`）；§2.27（策略：池名规则）、§2.30（画像：`unknown_pool`、`competence.*` 的 enum 含 null）、§2.0 映射表、附录 A（错误码）各有对应条目。
- `src/stratix-gateway/mcp/types.ts` / `envelope.ts` / `validation.ts` / `context.ts` / `copilot.ts`：错误码目录加 `unknown_pool`（在 `capability_not_found` 之后）；`JsonSchemaProperty.enum` 类型放宽；schema 门 enum 对 null 生效；host 的两个词表端口注释；副驾白名单 +5。
- `src/stratix-gateway/index.ts` / `service/boot.ts` / `service/task-execution.ts`：组合根接线（词表两个端口、副驾 host 的三个 store、凭据服务创建点前移并转发）。
- `src/app/services/task-service.ts`：`TaskServiceDeps.taskClaimCredentials` 可选端口与 `issuePullClaimScopeToken`。
- `src/core/capability/patch.ts`：`applyCapabilityPatch` 的可选判据 `isKnownPool` 与 `unknown_pool` 失败分支。
- `src/core/dispatch-policy/defaults.ts` / `validate.ts`：`DEFAULT_TIER_FLOOR` 改为生成；池名规则常量。
- `reports/sac/B06a-openclaw-exec.md`：新增 §11.1 / §11.2。

## 8. 给集成者的提示

1. **令牌与租约不同寿。** 令牌有效期 = 认领那一刻的租约时长（`task-service.ts:2851`，缺省 15 分钟）；`heartbeatPullTask` 续租但**不续令牌**（`task-service.ts:3080`），也没有换新令牌的路径。任务跑过首个租约期后，带着令牌的 worker 会得 `token_expired`。`revokeTaskClaimCredential` 仍没有生产调用点（任务离开 running 时不吊销，令牌靠自然过期）。
2. **令牌只到「调用 `stratix_task_claim` 的那一方」手里。** 没有任何 transport / exec 适配器把它交给 worker 进程（全仓 grep 无消费者）。要真约束 worker，后续切片得把令牌接进 worker 的 MCP client；在那之前不带令牌的调用仍是 legacy 全权（minor A3-3）。
3. **标了「已不在策略里」的池的旧画像记录不会被改写**；B05 泵遇到这类记录怎么处理不在本单范围。A0 一侧的池形状预检也没收紧（§3 ③）。
4. **副驾端点现在能改调度策略**（裁决 3 的直接结果），而策略工具本身不鉴权（minor A2-2）。
5. **exec 的 deny 清单是整份替换**：上游用户配置里的全局 `tools.deny` 在 exec 形态下不生效，要多禁一件就加进 `OPENCLAW_EXEC_DENIED_TOOLS`。要放开出网检索，删 `'group:web'` 一行并同步改测试快照。
6. `stratix_capability_eval` 不在副驾白名单。
7. **错误码目录别再插错位**：新码不要放在 `task_not_held` / `claim_epoch_mismatch` 与 `internal_error` 之间（B04 的用例按相对位置钉住）；`task_scope_violation` 必须是末位。
8. 同一数据目录起两个实例时的认领竞争（A1-1）没有解决。

## 9. 没做的事

- A1-1 / A1-2 未修；A2-1 的另注、A2-5 的字面出入没有处理（§4）。
- 20 条 minor 一条没动（§5.1）。
- 没跑真机门禁（B06a 的合同规定交父会话跑；`docs/AGENT-MATRIX.md` 那一行写着未经真机实测）。deny 清单的 42 个名字只对着上游工具表核过，没在真机 exec 里看实际工具面。
- 没起任何 openclaw agent 进程；没读用户配置。
- 没跑 `npm run build`（五条门禁不含它，本单也没动构建配置）。
- 没改 `docs/AGENT-MATRIX.md`、`docs/rubric/` 与各切片的 SPEC。
- `reports/sac/REVIEW-wave-a.md` 是父会话放在工作区里的未跟踪文件，本单没有 `git add` 它。
