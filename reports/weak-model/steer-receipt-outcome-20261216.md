# Worker 报告：stratix_task_steer 回执带投递结局（delivered / queued / bounced / null）—— task_1797364262794_1

任务号：task_1797364262794_1（worktree 目录名 / 分支名 / 派单文本一致）
分支：autopilot/steer-receipt-outcome-r1
worker：试锋（dsh 通道）

## 开工现场（派单要求贴的输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797364262794_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/steer-receipt-outcome-r1
```

## 自报：实际使用的模型 / 通道

- 模型：glm-5.3-flash（取自本轮运行时上下文 `STRATIX_DSH_MODEL_ENDPOINT`，非伪造）
- 通道：dsh（DSH 端点经 new-api）
- 角色：试锋（Stratix 基础活 worker，绑定本地模型）

## 0. 交付纪律声明（无 commit）

**快照交付**：全部改动只落盘在工作区，未 commit、未 push / merge、未生成 bundle / HANDOFF。
`git status --porcelain` 恰为下文改动清单的 7 个文件，无其它残留。

## 1. SPEC 定案（落地口径）

- `stratix_task_steer` 受理回执 data 新增**可空**字段 `deliveryOutcome: 'delivered' | 'queued' | 'bounced' | null`：
  - `delivered`：续轮投递 CLI 真接了（吐文本 / 回报会话 id）；
  - `queued`：首投被 busy 指纹拒、进了有界重投等待队列，且回执窗口收口时**最终档没来**
    （排队中途任务被停 / 失败，投递没有最终下文）；
  - `bounced`：重投窗口耗尽、指令退回受理表（回执 data 附 details：退回原因 + 重投指引）；
  - `null`：无结局可报 —— 宿主没接投递结局读口 / 窗口耗尽也没走到任何一档。**不造默认值**。
- 既有回执字段（taskId / mode / at / instructionChars / poll）逐字不动；有 gateway 用例钉字段集。
- service 层 `TaskSteerOutcome` **不加字段**（task-service.test.ts 既有全等断言不受扰）；结局经
  独立读口 `steerDeliveryOutcome(taskId)` 暴露。
- MCP-SPEC.md 只读未改（禁改清单内）；字段语义落在工具 description / 注释与本报告。

### 读口语义（会话内定稿 + 本次实现中收敛的两处修正）

- **非阻塞快照**：读口立即返回，不挂起等待结算（deferred-promise 方案已试过并废弃：读者被
  挂起、工具侧还要另配等待，且 delivered 例首档 queued 先 settle 造成覆盖混乱）。
- **读即消费**：同档结局只报一次。台账条目带 `consumed` 标记（**不是**读完就 delete）——
  探针实锤：delete 版会把 queued 档读掉之后，bounce 的最终档 `settle` 找不到条目、**落空**，
  回执永远停在 queued。现在的规则：读一次置 `consumed`；`queued → delivered/bounced` 覆盖时
  复位（最终档照报）；最终档读完仍留在台账里。
- **中间态可被覆盖**：`settle('queued')` 可被 `delivered / bounced` 改写（queued 只是投递层
  中间态，最终结局以窗口收口为准）；最终档先到定身，不再改写。
- **终态清账只收「结局未定」的**：任务 settle / cancelled 事件 / stopTask 受理路径里，结局已定
  但没人读的条目**照留** —— 回执读者在任务终态**之后**才来问，不能把它的答案提前收走（探针
  实锤：delete 版 delivered 例读口拿到 null）。无人读的旧账由台账上界兜底淘汰。
- **台账上界 128**（性能纪律）：满时先收最老的「已结算没人读」，全是未定的才收最老未定，
  长期进程不积历史。

## 2. 三件事

### 2.1 service 层（src/app/services/task-service.ts，唯一数据面）

- 类型 `SteerDeliveryOutcome = 'delivered' | 'queued' | 'bounced'`（早前已落）。
- 台账机制（~3641 起）：`SteerDeliveryLedgerEntry { outcome, consumed }` + `steerDeliveryOutcomes`
  Map（上界 128）+ `openSteerDeliveryOutcome`（受理登记，同任务旧的按无结局结案）+
  `settleSteerDeliveryOutcome`（queued 可被最终档覆盖、最终档定身、queued→最终档复位 consumed）+
  `dropSteerDeliveryOutcome`（**只清 outcome===null 的**）+ 读口 `steerDeliveryOutcome`。
- 落账五处（`// 投递结局（task_1797364262794_1）` 注释在案）：runSteerRound 的 message /
  session 分支 = delivered，QUEUED step = queued，两处 GIVE_UP step = bounced。done 分支不落
  delivered（silentExit 守卫的失败路径保守保持 null）。
- 受理登记：`steerRequests.set(...)` 后 `openSteerDeliveryOutcome(taskId)`（~7140）。
- 清账三处：settle()（~5510）、task.cancelled 事件、stopTask 受理停止的 running 路径
  （awaiting_approval 与幂等路径不落，设计如此：结局未裁决就停止 = 无话可说）。
- 接口声明 + 返回对象暴露读口（TaskSteerOutcome 本体不加字段）。

### 2.2 gateway（src/stratix-gateway）

- `mcp/types.ts` / `mcp/context.ts` / `index.ts`：读口可选装配，照 `steerTask` 既有模式
  （options 透传 + 闭包 + 两处装配，宿主没接 ⇒ 工具侧不等、回执如实 null）。
- `mcp/tools/task.ts`：回执 data 在 instructionChars 与 poll 之间插 `deliveryOutcome`。
  读口是快照 ⇒ 工具侧**有界轮询**（50ms 一拍，`waitForSteerDeliveryOutcome`）：
  - 等**最终档**（delivered / bounced）先到先收 —— 见到 queued 就收手的话，bounced 的
    退回原因 + 重投指引永远进不了回执；
  - 窗口 `STEER_DELIVERY_OUTCOME_WAIT_MS = 85_000` = 投递重投预算精确 79s
    （1000×(2¹²−1)，queue.ts:42-48）+ 续轮起步时延与余量 —— bounce 结算点 ≈79s+ε，
    与 80s 窗口贴脸竞速会被「晚一拍」吃掉（实测踩过）；
  - 窗口耗尽：见过 queued ⇒ 交还 'queued'（确实进过队列、最终档没来）；没见过任何档 ⇒ null；
  - bounced 时回执 data 附 `details = { code:'delivery-bounced', reason, redeliveryHint }`
    （下一拍再发 stratix_task_steer / 改用 stratix_chat_send）。

### 2.3 测试

- `src/app/__tests__/task-service.test.ts`（steer describe 内追加 4 例，全部假时钟）：
  - delivered：busy 一拒后重投成功 ⇒ 读口 'delivered'、再读 null（读即消费）、calls=3、任务 completed；
  - queued：busy 拒 ⇒ 读 'queued'、QUEUED step 恰一条、再读 null；
  - bounced：42×2s 推进满窗口 ⇒ 读 'bounced'、GIVE_UP step 恰一条、任务仍 running、再读 null、
    已按 already-steering 拒二投；
  - null：没受理 / 受理未裁决 / 续轮无三档证据点直接 done ⇒ 三种都如实 null。
- `src/stratix-gateway/mcp/__tests__/task.test.ts`（S2 describe 内嵌套新 describe，4 例 + 钉）：
  - harness 扩展：`roundScript`（**只接管续轮**：首轮照旧吐「开工了」挂 running；续轮现场由
    脚本全权代言，不再先吐 session —— session 一到就 settle delivered，会把 busy 现场盖掉）+
    `withOutcomeReader`（false ⇒ host 不挂读口）+ 暴露 `taskService`（排队中途叫停要用）；
  - delivered / queued（排队中途 stopTask ⇒ 最终档不来 ⇒ 回执 queued 且无 details）/
    bounced（45×2s 假时钟推满 ⇒ 回执 bounced + details 三件套）+ host 没接读口 ⇒ null；
  - 既有首例补「既有字段逐字不动」钉：`Object.keys(data).sort()` = 原五件 + deliveryOutcome
    （poll 是既有轮询指引），poll 形状逐字。

## 3. 门禁实测（全部在最终代码上）

```
$ npm run typecheck
TYPECHECK_EXIT=0

$ npx jest src/app/services --silent
Test Suites: 23 passed, 23 total
Tests:       185 passed, 185 total

$ npx jest src/stratix-gateway --silent
Test Suites: 129 passed, 129 total
Tests:       1706 passed, 1706 total

$ npx jest src/app/__tests__/task-service.test.ts --silent
Tests:       237 passed, 237 total        # 含投递结局 4 新例
```

- Node 全程走 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；jest 顺序跑、未与 tsc 并行。
- 「Jest did not exit one second after」警告为既有现象（其它套件同有），非本次引入。

## 4. 改动清单（allowed 边界内）

| 文件 | 变更 |
| --- | --- |
| `src/app/services/task-service.ts` | 台账机制 + 五处落账 + 三处清账 + 受理登记 + 读口（唯一行为改动点） |
| `src/stratix-gateway/mcp/types.ts` | McpHost 可选读口声明 |
| `src/stratix-gateway/mcp/context.ts` | options 透传读口 |
| `src/stratix-gateway/index.ts` | 读口闭包 + 两处装配 |
| `src/stratix-gateway/mcp/tools/task.ts` | 回执 deliveryOutcome 字段 + 有界轮询 + bounced details |
| `src/app/__tests__/task-service.test.ts` | steer describe 追加 4 例 |
| `src/stratix-gateway/mcp/__tests__/task.test.ts` | harness 扩展 + 新 describe 4 例 + 既有字段钉 |

`src/app/services/task-delivery-queue.ts` **只读未改**；未触碰 src/core、src/hud、src/world、
packages、docs；未 commit / push。

## 5. 设计取舍与教训（会话内实证，供后续通道参考）

1. **中间态别先收口**：session 事件先到就 settle delivered（最终档定身），busy 的 queued 盖不动
   —— 回执口径因此改为「等最终档」，queued 档语义收窄为「窗口收口时最终档没来」。
2. **读即消费 ≠ 读完就删**：delete 版让 bounce 的最终档 settle 落空（条目已被读者删掉）。
   `consumed` 标记两全：同档只报一次，条目还在，最终档照落。
3. **窗口要盖过别人的预算**：回执 80s 与投递 79s 预算贴脸，bounce 结算点 ≈79s+ε 晚一拍就丢。
   85s = 预算 + 起步时延 + 余量。
4. **终态清账不能连已定的收走**：回执读者总在任务完成后才轮询；终态只清「结局未定」，
   已结算未读的交给台账上界淘汰。
5. workdir 大小写写错（`/home/hotjp/work/...`）会 `spawn bwrap ENOENT`；apply_patch 多 hunk
   必须按文件行序升序且上下文逐字 —— 本次多次靠 python 断言式替换兜底。

## 6. 遗留与建议（不扩范围，如实记录）

- 回执有界等待最长挂 85s（只在 delivered/bounced 快速到达时提前返回）；若后续嫌慢，可给
  工具入参加 `wait_outcome: false` 一类显式跳过（需另立 SPEC，本次未做）。
- gateway「host 没接读口」的用例只钉了 null 直返路径；真实组合根（index.ts 装配）由
  createCoreMcpHost 组装断言 describe 兜底，未再重复钉。
- bounced 之后指令躺在受理表等下一拍重驱，与 R4 既有取舍一致（不造第二个无界时钟）。

---
收到过 steer 指令（两条，external:xunji：①报告文件名固定为 steer-receipt-outcome-20261216.md；②自报实际使用的模型 / 通道）。
