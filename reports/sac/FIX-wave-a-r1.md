# FIX wave-a r1 —— 跨模型评审 blocker / major 收修报告

> 状态：**进行中**（本文件随每条裁决提交增量更新；最后一节的「门禁」只在实际跑过后才写结果）。
> 分支 `sac/fix-wave-a-r1`（基线 `sac/wave-a` @ `f6b4b974`，已含 B04 / B05）。收修者：Claude（worker 模型 glm-5.4）；实现者 glm-5.4。
> 工作清单：`reports/sac/REVIEW-wave-a.md`（36 条）。现场与铁律：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/COMMON.md`。

## 0. 结论（三句话）

（收尾时填）

## 1. 评审对象与基线的差异（先说清）

评审针对的是 B04 / B05 合并**之前**的 wave-a（`6ef455d4`）；本单的基线已经并入 B04 / B05。因此个别 finding 在本基线上已经不成立或口径变了，逐条见 §2。

## 2. blocker 与 major 逐条去向

| # | 评审编号 | 等级 | 去向 | 提交 |
|---|---|---|---|---|
| 1 | A3-2 令牌前缀判定大小写敏感 | blocker | **已修** | `46cffe5d` |
| 2 | A3-1 作用域令牌没有签发点 | blocker | **已修** | `c169f6df` |
| 3 | A0-1 / A0-2 / INT-1 词表校验口与引用计数没接线 | major | **已修** | `224de823` |
| 4 | A0-3 副驾端点缺件 | major | **已修** | `224de823` |
| 5 | A2-1 策略没有消费者 | major | 待核 | — |
| 6 | A2-3 / A2-4 / A2-6 池名两套规范 / 档位两份实现 | major | **已修** | （提交号见 §2 该条） |
| 7 | A0-5 inputSchema 与实现不一致 | major | **已修** | （提交号见 §2 该条） |
| 8 | B06a-1 deny 清单与 S00 不一致 | major | 进行中 | — |
| 9 | B06a-7 `--config-override` 替换语义没写明 | major | 进行中 | — |
| 10 | A1-1 / A1-2 认领原子性只在单进程 | major | 未修（见 §4） | — |
| 11 | A2-5 池唤醒间隔字段 | major | 未修（见 §4） | — |

### A3-2（blocker，已修，`46cffe5d`）

- 修了什么：`scope-guard.ts` 的 `scopeTokenFromAuthorization` 末尾改走 `hasScopeTokenPrefix`（`slice(0, 3).toLowerCase() === 'st_'`），返回的仍是凭据原文。前缀语义不变（`st_` 开头才算作用域令牌），只是比较改大小写不敏感。
- 为什么够：凭据口的形状校验只认小写 `st_` ⇒ `ST_…` 到校验口判 `malformed` 被拒，不再退回 legacy 全权。
- 用例：`scope-guard.test.ts` +4（纯函数层 / 在期 / 过期 / 已吊销的改写令牌都回 `malformed` / 协议层一例 / HTTP 层一例）。**修前这 4 条全红（4 failed / 44 passed），修后 48 passed。**

### A3-1（blocker，已修，`c169f6df`）

- 修了什么：`TaskServiceDeps` 新增可选端口 `taskClaimCredentials`（只取签发口）；`finishPullClaim` 在隔离工作区备好之后、回执之前调 `issueTaskClaimCredential({ taskId, workerId, characterId, epoch, ttlMs })`，`ttlMs` = 这次认领的租约时长（`leaseUntil - claimedAt`）；回执 `scope_token` 从恒 `null` 改为令牌明文。组合根（`index.ts`）把凭据服务的创建点前移到 `bootStratixService` 之前并传入，经 `boot.ts` → `task-execution.ts` 转发到 `createTaskService`；公共端点与副驾端点仍共用同一个实例。
- 不签发的情形：票无效 / 没有可领任务 / 认领提交失败 / 租约已过期 / 隔离工作区备不出来 / 端口没接。
- 签发失败：任务 `failed`，回 `workspace_unavailable` + `claimed: true`（与「工作区备不出来」同一处置，不凭空造新码）。
- 同一票幂等重入：靠 A1 既有的在途回执缓存（`pullClaimOutcomes` / `pullTicketOutcomes`，同一个 Promise）回同一份回执 ⇒ 同一枚令牌。**凭据服务未改**（见 §3 取舍①）。
- 用例：`pull.test.ts` +4、`task-service.test.ts` +4（清单见提交说明）。定向三份 291 passed。

### A0-1 / A0-2 / INT-1（major，已修，`224de823`）

- 修了什么：新增 `src/stratix-gateway/service/label-ports.ts`（两个端口的生产实现）——`createLabelValidator(labelStore)`：每次读盘问词表（不缓存，词表改了立即生效）；`createLabelReferenceCounter({ store, capabilityStore })`：数世界态里的任务单（`kind:<labels.kind>` / requires / excludes）与能力登记表里 labels 含它的记录。组合根 `index.ts` 把这两个闭包挂到 `mcpHost` 与 `copilotMcpHost`。
- 生效的行为：`stratix_task_enqueue` 的 kind / requires / excludes 不在词表 ⇒ `unknown_label`（带 `details.unknown`；形状不对仍是 `invalid_arguments`）；`stratix_label_define` 的 remove 对仍有引用的标签拒（`invalid_arguments` + `details { label, tasks, profiles }`）。
- 用例：`service/__tests__/label-ports.test.ts`（新，9 条）+ `mcp/__tests__/pull.test.ts` 改 3 条既有词表用例并新增跨切片入队用例。定向十份 238 passed。
- 取舍见 §3 ②。

### A2-3 / A2-4 / A2-6（major，已修，提交号见本单下一条提交）

- 修了什么：
  - **池的唯一权威是 A2 策略 `pools` 的键名**：`core/capability/patch.ts` 的 `applyCapabilityPatch` 新增可选判据 `isKnownPool`，`patch.pool` 给了非 null 的值却对不上 ⇒ 新拒绝码 `unknown_pool`（带出那个池名）。MCP 工具 `stratix_worker_profile_set` 把判据接上（从 `host.dispatchPolicy.get().policy.pools` 造），回新码 `unknown_pool`（`details.pool`；排在 `internal_error` 之前）。
  - **池名规范**：`validate.ts` 新增 `DISPATCH_POLICY_POOL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/` 与 `DISPATCH_POLICY_POOL_NAME_MAX_LENGTH = 40`，只加在 `pools` 的键上；类别名 / 保留类别名仍是宽规范。
  - **档位判定只剩一份实现**：`DEFAULT_TIER_FLOOR` 由 `COMPETENCE_TIERS.filter((tier) => tierCovers(tier, difficulty))` 生成，取值与原表逐项相同。
- 用例：`validate.test.ts` +2、`defaults.test.ts` +1、`patch.test` +4、`mcp/__tests__/capability.test.ts` +6、新文件 `mcp/__tests__/pool-semantics.test.ts`（5 条跨切片：策略定义池 × 画像写 pool、池名只有一种写法、策略改了立即生效、副驾端点同一条规则、缺省 tierFloor × `tierCovers` × B05 匹配泵）。定向 19 份 369 passed；`src/architecture` 5 份 31 passed。

### A0-5（major，已修，提交号见本单下一条提交）

- 修了什么（按「显式接受 null」这一支，以实现为准：实现本就收 null、描述也写明「null = 这个族回到 unknown」）：`stratix_worker_profile_set` 的 `competence.code / docs / ui / analysis` 的 `enum` 补上 `null`；`JsonSchemaProperty.enum` 的类型放宽为 `readonly (string | null)[]`；schema 门的 `enum` 不再对 `null` 跳过（enum 含 `null` 才收，与客户端侧校验器同一口径），错误文案把 `null` 列为合法取值。
- 用例：`tool-contract.test.ts` 新增契约自洽检查（全工具面递归：type 含 `null` ⇔ enum 含 `null`）；`validation.test.ts` +1（enum 含 null 才收 null）；`capability.test.ts` 既有断言改为含 null，并 +2（四个族的 null 过门回到 unknown / 词表外档位的文案列出 null）。`src/stratix-gateway/mcp` 全目录 29 份 653 passed。
- 对外行为不变：工具面里「type 含 null 且带 enum」的字段只有这四个，它们本就收 null。

### 订正：`unknown_pool` 在错误码目录里的位置

- 提交 `f0eba85c` 把 `unknown_pool` 放在 `internal_error` 的紧前一位，结果 B04 的 `pull-result.test.ts`「持有校验两码排在 internal_error 之前」红了（那条用例按相对位置钉住 `task_not_held` / `claim_epoch_mismatch` 紧挨 `internal_error`）；当时的定向集没含这份文件，全量 jest 才会暴露。**下一条提交把它挪到 `capability_not_found` 之后**（与 A0 的 `unknown_label` / `capability_not_found` 相邻；`internal_error` 之前、`task_scope_violation` 仍是末位这两条约束不变），B04 的用例一字未改、恢复为绿。这是 `f0eba85c` 的一个回归，已在本单内修掉。

## 3. 与裁决的偏差与取舍

② 裁决 3 只点了 `index.ts`。为了让接线可测、不在组合根里堆逻辑，新增了小模块 `service/label-ports.ts`（新文件，不动既有文件）。引用计数把**任何相位**的任务单都算上（含历史任务与 excludes）—— 移除一个还被任务单引用的标签会让那张任务单的筛选条件永久失效；世界态任务列表有上限，被挤掉的旧任务不计。`stratix_capability_eval` 没进副驾白名单（裁决没点）。

③ 裁决 4（池语义）：
- 池名规范只加在 `pools` 的键上；引用池的地方（priority / reserve / weights / budgets）靠「池必须存在」兜住写法差异（引用处写 `Local` ⇒ 报「引用了不存在的池」）。
- A0 一侧的形状预检（`POOL_PATTERN`、`MAX_POOL_LENGTH` = 64、schema `maxLength`）**没有收紧** —— 收紧要么在 core/capability 里再写一份池名规则，要么让 capability 依赖 dispatch-policy（成环）。于是不合规范的池名分两条路被拒，都不会落盘：① 过得了 A0 形状、却在策略里定义不出来的写法（下划线、点、数字开头）⇒ `unknown_pool`；② 大写开头在 A0 的形状预检就按 `invalid_arguments` 拒（既有行为，没走到核对策略那一步）。
- 宿主没挂 `dispatchPolicy` 端口而 patch 带非 null 的 pool ⇒ `internal_error`（fail-closed，不落盘；生产 `index.ts` 两个 host 都挂了）。判据惰性求值：形状错先报 `invalid_arguments`。`pool: null` 是清除，不用核对。
- 池被移出策略后，**已经标了它的旧记录不会被改写**（校验只管写入那一刻）；这类记录在 B05 泵里怎么处理不在本单范围（给集成者的提示，见 §5）。
- 跟着改的数字：顶格策略文件实测从 2,046,348 字节降到 1,940,364 字节（池名短了），`dispatch-policy-service.test.ts` 的窗口从 (200 万, 210 万) 改为 (190 万, 200 万)，窗口变窄不是放宽。

① 裁决 2 括号里写「凭据服务按 taskId + epoch 幂等」。实现上**没有改凭据服务**：它落盘只存 sha256、A3 SPEC 明写「明文只返回一次」，服务级缓存明文会违背该条。「同一票回同一令牌」由 A1 既有的在途回执缓存保证（同一张票重放拿到的是同一个 Promise）。括号那句按「同 taskId + epoch 重复签发不改变授权范围、不互相吊销」理解，现有实现已满足。

## 4. 未修的 major 与理由

（收尾时填）

## 5. 留给下一批

（收尾时填）

## 6. 五条门禁

（收尾时填）
