# m6 墙钟续期 R6：重写测试钉（R5 空心弃用）+ GOVERNANCE + 战报

- 任务：`task_1798234624998_9`（mission_6 · 墙钟续期 R6 · 重写测试钉 + GOVERNANCE + 战报）
- 执行者：**试墨**（MiniMax Code CLI 通道 / minimax）；未 push / 未开 PR / 未 merge
- 通道：mcode（真实验收角色：只按派单文本在隔离 worktree 内干活，如实记录）

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798234624998_9/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798234624998_9
$ git rev-parse HEAD
a89a8bdf606e495b303899d306074b51d532e1b0
```

- 基座：`stratix/r6-base-m6` = master `b5de047d` + R1 实现快照 cherry-pick `a89a8bdf`（HEAD）。
- R1 快照改动面（`git show --stat a89a8bdf`）：**仅** `src/app/services/task-service.ts`，+300 / −23
  ⇒ 实现、文档、战报、测试钉**一律没跟过来**（R1 worker 的配套没落盘）。

## 一、结论

**R5 的测试钉是空心货，已弃用；R6 重写了一套真跑得起来的钉子，并把口径落到治理文档与本战报。**

三件配套齐了：

1. **测试钉**（`src/app/__tests__/task-service-wall-clock-renewal.test.ts`，432 行 / 4 例）——
   活跃续期、真 idle 照杀、上限护栏、补授权联动零变化，四条口径逐条钉死；
2. **治理段**（`docs/MISSION-GOVERNANCE.md` +27 行；墙钟续期小节 27 行含标题与空行 ≤ 40）——
   两类续期的量源、活跃判据、两道护栏、审计行形状、写范围零变化；
3. **战报**（本文件）—— R1 → R2 → R5 → R6 的链路与自验数字，无占位符遗留。

**实现零改动**：`src/app/services/**` 一字未动（实现采信）。R6 只补验收配套。

## 二、事故链路（R1 → R2 → R5 → R6）

| 轮次 | 发生了什么 | 留下的东西 |
|---|---|---|
| **R1** | 真机事故「**idle 240s 白死**」：worker 一直在出声（38 步活跃输出），墙钟仍按合同 `timeout-ms` 到点照杀 —— 死因链 `idle=a + wall=f`（看门狗武装了但从未到点，墙钟把它杀了）。 | 续期**实现**（`task-service.ts` +300/−23：活性锚三处埋点、三轮换清零、巡检活跃续期分支、台账剪枝、审计附注 only-active）。实现随 `a89a8bdf` 进本基座。 |
| **R2** | 改走 steer 续作 ⇒ 出现「**续作幻影**」：`execution_body_lost` —— worker 进程早没了，续轮只是幻影，收尾拿不到交付。 | 方向证伪：续期必须落在**同一轮在飞 worker**上，不能靠 steer 另起一轮。 |
| **R5** | 续期实现已在树上，但**测试钉是空心货**：在 worker 自己的树上 ts 编译就不过（12+ 错——`renewTaskTimeoutAfterPathAuthorization` 导出不存在、`createTaskService` deps 形状臆造、`async spawn()` 里用 `yield`、`StateUpdater`/`startedAt` 类型错）；worker 死于墙钟前，**从未跑过 verify** ⇒ 验收配套等于零。 | 仓内**零痕迹**：本树全文检索 `task_1798232266176_1` → 0 命中（R5 的钉子从未落盘）。**已弃用，不照抄。** |
| **R6（本单）** | 补齐验收三件套：真跑的测试钉 + 治理段 + 战报。 | 本文件 + 上面两份落点。 |

### 快照采信声明

- 基座 HEAD `a89a8bdf` 的 `src/app/services/task-service.ts` **实现采信、零改动**：
  本单没改、也不需要改那 323 行；只补**验收配套**。
- 采信依据（逐条读源码核对，非凭派单文本转述）：
  - 续期量口径：`ACTIVE_TIMEOUT_RENEWAL_STEP_MS = MAX_TASK_TIMEOUT_EXTENSION_MS = 3600000`（固定 60min，
    不按剩余工作量猜）；总次数上限 `MAX_ACTIVE_TIMEOUT_RENEWALS = 3`（额外墙钟硬上限 180min）；
    提前量 `ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS = 4` 拍（到点之后续期救不回已被杀的进程 ⇒ 必须赶在到点前落地）。
  - 活跃判据：`isRunOutputActive` = 本轮 `lastOutputAt !== null` 且 `now - lastOutputAt < 空闲判定窗口`
    （任务值 > 车道值 > 服务级值 > 缺省 180s）；**本轮没出过声 ⇒ 判不活跃**（没有活性证据，不凭空乐观）。
  - 续期路径：只走既有 `extendTaskTimeout`（同一拍绝对到期时刻 + 审计 + 在飞轮次重排）⇒ 与墙钟/兜底巡检
    同一把尺，不另起计时器。
  - 审计附注：`addedMs` / `renewalCount` / `renewalKind` **只有活跃续期这一路**上传 ⇒
    补授权联动那一行的形状逐字不变（既有审计行零影响）。

## 三、读源笔记（每读完一个文件一行，防「照抄派单文本」）

1. `docs/rubric/SOLO_OBE_RUBRIC.md` —— 量表：D1-D6 技术文档（阈值 3.5）、C1-C6 代码（阈值 4.0）。
2. `docs/PERFORMANCE_GUIDELINES.md` —— 硬约束：Jest `maxWorkers` 本地 2、`testTimeout: 15000` 不许调大、
   定时器/监听器必须清理、无界结构是 bug。
3. `src/app/services/task-timeout-renewal-port.ts` —— 端口契约 `(request) => Promise<Outcome>`；
   登记处按 store 索引的 WeakMap；**续期量口径不在这里**（在 app 层 task-service）。
4. `src/app/services/task-service.ts`（12269 行，分段读）—— 常量 3539-3565 / 活性锚 5262 / 埋点 7826-7840 /
   判据 7844-7879 / 续期分支 7895-7957 / 巡检 7960-8000 / `extendTaskTimeout` 11722-11840 /
   补授权联动 11860-11930 / 端口自登记 11930。
5. `src/app/services/__tests__/task-timeout-renewal.test.ts`（既有夹具）—— `createTaskService({getState,
   taskManager, createTransport, logger, onTaskTimeoutExtend})` + 真 store/manager + 假进程 transport。
6. `src/stratix-gateway/service/__tests__/task-path-authorization-timeout-renewal.test.ts` ——
   `timeoutRenewal.status = 'extended'` 是**网关补授权审计行**的形状（app 层审计面是 `onTaskTimeoutExtend`）。
7. `src/app/services/cli-transport/transport.ts` + `runtime.ts` —— `TransportEvent` 词表；
   `error{timeout}` 的文案以「墙钟超时，」起头（任务结算面据此改落「墙钟超时：」前缀）。
8. `src/app/__tests__/task-service.test.ts` / `task-service-lane.test.ts` / `task-service-boot-requeue.test.ts` ——
   app 侧夹具手法：打桩 transport + `{ [Symbol.asyncIterator]: () => run }`（**同步 AsyncIterable**，不是 async+yield）。
9. `src/app/services/__tests__/task-timeout-settlement.test.ts` —— 既有超时收尸夹具（巡检周期折算注入的先例）。
10. `src/core/types.ts` / `packages/task-engine/src/types.ts` —— `CharacterTask`（`startedAt: number | null`、
    `timeoutMs?`、`idleTimeoutMs?`、`workspace?`）与 `TaskDeliveryContract` 的真形状。

## 四、测试钉清单（`src/app/__tests__/task-service-wall-clock-renewal.test.ts`，4 例）

手法：真 `createTaskService` deps（getState / taskManager / createTransport）+ 真 store + 真 task manager；
transport 用**同步 AsyncIterable** 打桩（不 spawn 真进程、不用 async+yield）：外部随时喂事件＝模拟输出活动，
一条不喂＝模拟真挂死；轮次被 abort 时按真实 runtime 口径吐 `error{timeout}`（文案带「墙钟超时，」前缀）。
巡检周期注入 80ms（真机 5s 等比折算）把「到点前续期 / 到点收尸」压进 jest 预算。

| 例 | 钉住的口径 | 关键断言 |
|---|---|---|
| ① 活跃 worker | 到期前自动续期一次 + 审计行出现（extended 形状） | 审计行 `who=internal:timeout-reaper`、`addedMs=3600000`、`renewalCount=1`、`renewalKind='active'`；`newDeadlineAt-oldDeadlineAt=3600000`；合同账 `timeoutMs` 累加 60min；**旧到期时刻还没到**（续期赶在到点前落地）；任务仍在 running、零 abort |
| ② 真 idle | 全程无输出 ⇒ 照杀不续 | 审计行 **0 条**、`timeoutMs` 分毫未动、轮次真被 abort、失败文案前缀「墙钟超时：」 |
| ③ 护栏 | 单次幅度固定 + 总上限 3 次 + 超额拒绝 | 3 次续期的 `addedMs` 恒 3600000、`renewalCount` 恒 1/2/3；账目 = 初值 + 3×60min；**第 4 次**：零新增审计、账目不动、到点照旧收尸 |
| ④ 补授权联动零变化 | 无补授权时不续、续期不改写范围、补授权行形状不变 | 活跃续期那一路只有 `renewalKind='active'` 的行（走补授权口的话行形状不带该键 ⇒ 反证没走）；`workspace`（含 `delivery.allowedPaths`）续期前后 `toEqual`；显式走一次补授权联动续期 ⇒ 那一行 `addedMs/renewalCount/renewalKind` **均 undefined**（既有形状逐字不变） |

③ 的一处手法说明（诚实交代，不藏）：第 2/3 次续期真实要等一小时，测试把**墙钟锚点**折起来
（`startedAt = now + 合同预算 − 当前 timeoutMs`）⇒ 下一次到期时刻仍在「现在起一个合同预算」处，
**账目一分不压**（`timeoutMs` 仍是 1200 → 3601200 → 7201200 → 10801200 的真实累加）。
折叠只动锚点，不动被钉的口径。

## 五、自验数字（本单亲跑，串行 `maxWorkers=1`）

| 门禁 | 命令 | 结果 |
|---|---|---|
| ① 主 typecheck | `npm run typecheck` | ✅ 0 错（exit 0；含 task-engine 双 tsconfig 构建） |
| ② 测试钉 | `npx jest src/app/__tests__/task-service-wall-clock-renewal.test.ts --maxWorkers=1` | ✅ 1 套件 / **4 过 / 0 失败**（终跑：①897ms ②1211ms ③4026ms ④895ms；全程 ≈10s，单例均远低于 jest 的 15000ms 上限） |

### 红→绿证据（断言是承重的，不是空跑）

红证据在**隔离副本**里做（`/tmp` 下的仓副本 + 共享 `node_modules` 软链），**交付树与共享检出零改动**：

| 突变 | 突变内容 | 结果 |
|---|---|---|
| **A：恒不续期** | `activeRenewalLeadMs` 置 −1 ⇒ 提前量窗口永不打开 | **3 红 1 绿**：①✕ ③✕ ④✕、②✓（负向用例本就该绿） |
| **B：摘掉 idle 闸** | `isRunOutputActive` 的闸短路 ⇒ 真 idle 也照续 | **1 红 3 绿**：②✕（真 idle 被续了）、①③④✓ |
| 未突变（绿基线） | 同副本不改动 | 4 过 0 红 |

⇒ ①③④ 承「有续期」这侧，② 承「没续期」这侧：两侧都被真实钉住。
副本已清理（`fs.rmSync` ⇒ `existsSync=false`），交付树只余三处落点。

## 六、写范围与口径自检

- **改动仅三处**（`git status --short` 复核）：
  - `src/app/__tests__/task-service-wall-clock-renewal.test.ts`（新增，432 行）
  - `docs/MISSION-GOVERNANCE.md`（+27 / −0；新小节 27 行含标题与空行 ≤ 40 行上限）
  - `reports/weak-model/m6-wall-clock-renewal-r6-20261226.md`（本文件）
- **零越界**：`src/app/services/**` 一字未动（实现采信）；未 push / 未 PR / 未 merge；
  未跑 `npm ci` / `npm install`（共享检出零写入；隔离副本只做 `tar` 拷贝 + 软链 + 突变，事后已删）。
- **零占位符**：口径、量源、护栏、审计行形状、自验数字全部落实（全文无占位标记、无空项）。
- **防静默**：读源 10 个文件逐个记笔记（见 §三）；本单无提问回路阻塞点（合同写范围够用：三个落点全在核准域内）。

---

转圈收尾。mcode 收工。
