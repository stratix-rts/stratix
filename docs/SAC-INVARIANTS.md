# SAC 不变量（SAC-INVARIANTS）

把 wave-a 各切片依赖、但代码里不自明的**前提**写成文字。每条都标清楚它凭什么成立：文档明文、代码注释、
还是某次裁决。凡靠裁决成立的，连反对意见一起留痕 —— 以后要翻案时不用再考古。

- 来源：REVIEW2 的 A1-1 / A1-2（`reports/sac/REVIEW2-wave-a.md` §1.3），SAC FIX2（`reports/sac/FIX2-wave-a-r1.md`）落笔
- 本文只写事实与口径，不改代码；与代码冲突时以代码为准，并回来改这里

## 1. 拉取式认领的原子性只在单个服务进程内成立

### 1.1 陈述

拉取式任务（A1）的入队、认领、续租、结局，以及作用域令牌（A3）的签发与吊销，原子性只在**一个服务进程的事件循环**内成立：

- 同一进程里并发认领同一条任务，恰好一个成功；
- **两个服务进程共用同一个 dataDir 时，没有任何跨进程互斥**（REVIEW2 A1-1 的判断）—— 两个进程可能各自认领
  同一条任务、各自签一枚作用域令牌。令牌登记表虽然是两个实例共读的文件（每次操作读盘），但「读、判、写回」
  这三步没有跨进程的锁包着。

### 1.2 代码怎么说

- `src/core/task/manager.ts`：「全程同步、无 await —— 同一事件循环里并发认领同一任务恰好一个成功。」
- `src/app/services/task-service.ts`（`claimPullTask`）：「进门到 `manager.claimTask` 提交之间**没有任何 await**（单写者，赢家由引擎裁定）」。
  这里的「单写者」指**进程内的任务状态只有一个写者**，不是「一个数据目录只有一个服务进程」。
- 用例的证明面与之一致：`src/app/__tests__/task-service.test.ts` 与 `src/stratix-gateway/mcp/__tests__/pull.test.ts` 的
  「同一事件循环里 Promise.all 发 50 次 claim:true 认领同一任务 ⇒ 恰好 1 次成功」。50 并发验的是事件循环内的原子性，
  **不覆盖**跨进程。
- 调度泵的 leader 租约（`<dataDir>/dispatch-pump-leader.json`）是跨进程的，但它选的是**一个泵**，不选服务实例，
  也不参与认领。

### 1.3 文档明文：SQLite 只由 service 进程打开写

`docs/DATA-DIR-OWNERSHIP.md` §2「当前归属：路线 (b)」的原句：

> SQLite 继续遵守“只由 service 进程打开写”的边界；本单不新增 SQLite 写入口，也不把 JSON 与 SQLite 互相同步。

同一节的下一句：

> 统一 dataDir 消除了“同机两进程因 cwd 不同而落到两张物理库”的分叉，但不等于建立了跨进程写锁或单一写者。

**这两句的范围要读准**（REVIEW2 §1.3 就是在这里提出异议的）：

- §2 那句说的是「哪类进程可以写 SQLite」（service，而不是 Electron main / gateway），**没有说有几个 service 进程**。
- 同一份文档 §3 路线 (b) 明写：「同目录下仍有多个进程写者……目录一致本身不提供事务、锁或写顺序保证。」
- A3 自己的用例（`src/app/__tests__/task-claim-credential.test.ts`「同一数据目录上的两个服务实例看到同一份登记表」）
  验的是登记表**文件**在两个实例之间共享，不是认领互斥。

所以「同一 dataDir 只有一个服务实例」**不是**由这份文档立下的不变量；它是下面这条裁决。

### 1.4 裁决：跨进程认领不在当前范围（父会话，2026-12-10）

REVIEW2 把 A1-1（认领原子性只在单进程）/ A1-2（50 并发用例证明面窄）列为 major。父会话的裁决：

- **不修代码**。跨进程认领 CAS（文件锁 / SQLite 事务）不在 wave-a 收修范围，是另一个切片的活；
- 本文把「认领原子性是单进程的」这条前提写成文字并引用 §1.3 的原句，作为**已知边界**留档。

**留痕的反对意见**（REVIEW2 §1.3，评审方）：「泵有 leader 租约」推不出「一个数据目录只有一个服务实例」；
同目录多进程恰恰是仓库自己写下的过渡形态；「不受支持的场景」应当由父会话显式裁决，不能由收修单自行认定。

本文的立场与这条反对意见一致：这是一个**被裁决为暂不处理的缺口**，不是一个已被保证的性质。
两条 major 按「已裁决、未修」记，不算修掉。

### 1.5 什么时候必须回来补

只要出现下面任一种情况，§1.4 的裁决就不再成立，要先补互斥再谈别的：

- 产品形态允许同一 dataDir 起两个及以上服务进程（比如两个桌面窗口各起一个 service）；
- 认领路径被挪到 service 以外的进程（gateway / Electron main 直接写认领状态）。

到那时要做的（REVIEW2 §5 第 14 条）：A1 的认领核心加一层跨进程互斥（文件锁，或 SQLite `BEGIN IMMEDIATE` 认领），
并把 A3 的用例改成「两个**进程**看到同一份登记表」。

## 2. 已经写成文字的其它不变量（索引）

| 不变量 | 写在哪 | 由哪次收修立下 |
|--------|--------|----------------|
| 令牌寿命 = 租约寿命 + 5 分钟余量，续租同步续令牌 | `docs/MCP-SPEC.md` v1.32 行 ①、§4.5 | FIX2 · F-02 / F-23 |
| 泵签的唤醒票有效期 = 首个租约 + 10 分钟 | `docs/MCP-SPEC.md` v1.32 行 ② | FIX2 · F-02 / F-23 |
| 报结局必须对上认领 epoch | `docs/MCP-SPEC.md` §2.34–§2.36 | FIX2 · F-04 |
| 阻塞提问不计租约；超过 `questionTimeoutMs`（缺省 4 小时）没人回答按失败收 | `docs/MCP-SPEC.md` §2.36 | FIX2 · F-03 |
| unmatched 不计瞬态门 | `docs/SAC-PUMP.md` §7 | FIX2 · F-22 |
| 调度泵缺省起、`STRATIX_DISPATCH_PUMP` 可关 | `docs/SAC-PUMP.md` §9 | FIX2 · F-06 |
| 调度策略的读与改都要过活跃 driver 判定 | `docs/MCP-SPEC.md` §2.26 / §2.27 | FIX2 · A2-2 |
| 作用域令牌的两种载体（`Authorization: Bearer` 头、工具入参 `scope_token`）走**同一枚凭据实例的同一套校验**；头优先（头里是令牌形状才轮到入参）；无效令牌一律拒、**永不退回无令牌路径** | `docs/MCP-SPEC.md` §4.5、`src/stratix-gateway/mcp/scope-guard.ts`（`resolveMcpPrincipal`） | B05b · F-01 |
| 真 worker 唤醒缺省不起进程；`STRATIX_DISPATCH_WAKE=1` 才由 wake adapter 按 B06a exec 形态拉起（注入的 wake 端口优先于开关）；成功 `task.wake_spawned` / 失败（重试一次后）`task.wake_failed`；票密钥只进 prompt，不进日志与事件 | `docs/SAC-PUMP.md` §5 / §9、`src/app/services/wake-adapter.ts` | B05b · F-07 |
