# dsh 本地 runner idle/timeout 修复 R2 返修报告（task_1797375845100_10 · 续 8b52b244）

- 角色：试锋（dsh 通道）
- 日期：2026-12-16
- 上一轮：task_1797371362163_5（mission_1797369519833_5），WIP commit **8b52b244**

## 一、开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797375845100_10/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797375845100_10
```

## 二、上一轮失败原因：硬超时打断，非 idle 挂死

上一轮 session.log（`task-artifacts/task_1797371362163_5/session.log`）逐条核对：

- 07:09:26 task_started → 之后 **39 条连续「输出活动」step**（累计 21 字 → 4751 字，每 1–3 分钟一条，
  最后一条 07:46:55），worker **全程活跃、无任何静默挂死迹象**；
- 07:56:28（恰为开工后 3600s 整点）一次性落「死亡来源链」与 failed：
  `{"exit":143,…,"cat":"idle_timeout","timers":"idle=a;wall=a;reason=aborted"}`，
  reason 文案「已中断：硬超时到点仍未结算，兜底巡检强制收尾」。

结论：3600s 硬超时兜底巡检抢在 runtime 自己的 wall-clock timer 之前送达 abort，把超时事故
伪装成「已中断」，并强制收尾——worker 是被打断的，不是挂死的。被打断的那一刻 worker 正在
写守卫测试文件（output_tail 可见「现在写守卫测试文件…重写完整测试文件」），因此 **8b52b244
里的守卫测试文件带着语法损伤落了 commit，从未跑过一次 jest**——这正是本轮返修的主要工作量。

## 三、cherry-pick 说明

- 本 worktree 的 git 元数据在共享对象库（只读），`git cherry-pick 8b52b244` 因
  `index.lock 只读文件系统` 失败（无法写 worktree index）；
- 等价落地：`git show 8b52b244 --format="" > patch && git apply patch`，`--check` 预检一次通过，
  三个文件逐字节取得 8b52b244 的树内容（测试文件与 blob `diff` 为空），**修复语义零漂移**；
- 按快照交付约定未 commit，改动全部停在工作区。

## 四、根因定位摘要（从 8b52b244 diff + 上一轮 session.log 提炼）

1. **结算通路无界悬死**（runtime.ts）：killTree → exit 事件的通路有界（TERM→2s KILL），
   但主循环两处无界 await 这条通路（stdout 退出裁决 race / `await processExit`）。
   exit 若不 settle（探针已证「监听器晚注册会错过 exit 事件」），终局 error 永不产出 ⇒
   任务永久 running，正是「idle/硬超时双失效」的形态。
   修复：`PROCESS_EXIT_SETTLE_GRACE_MS = 4000` 结算宽限——terminate 时武装（killTree 统一
   武装点、进程已退出早退零影响），到点补 KILL、按 143（SIGTERM 惯例码）强制结算，
   `forceSettleCode` 与 processExit race 放行三处 await；正常路径毫秒级 settle 清掉宽限定时器，
   行为逐字不变。
2. **死亡取证二次卡死**（runtime.ts）：`collectDeathEvidence` 无界 await exitDetail，
   同形态下终局在取证处再卡死。修复：`DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS = 1000` 有界等待，
   到点按「句柄没带退出细节」既有回落（不编造）。
3. **硬超时分类被改写**（runtime.ts，对应上一轮 failed 文案）：deadline 已过才送达的 abort
   只是 wall-clock 的执行者（timer 因事件循环拥堵没抢到首拍），此前按 aborted 分类把超时
   伪装成人为取消（真实事故 1797343931564_13）。修复：abort 送达时 deadline 已过 ⇒
   改按首因 `timeout` 收尾；deadline 未到的取消照旧 aborted。
4. **steer 续轮观测缺口**（task-service.ts）：续轮是**新 spawn** ⇒ idle / wall-clock 按轮
   重新武装（新表，不跨轮续接）；补「执行开始（追加指令续轮 mode=…）」换轮留痕；
   审批续段补 `onIdleCheck` 看门狗裁决回执（口径与首轮一致：只报事实，裁决归传输层）。

## 五、返修内容（本轮新增改动）

- **守卫测试修复**（`src/app/services/cli-transport/__tests__/runtime-exit-settle.test.ts`，
  以 8b52b244 blob 为基，只修语法损伤与不可实现的断言，不删不 skip 不放宽）：
  - 语法损伤 4 处：`root Alive` / `async ()exiting` / `async ()<` /
    `ChildProcessActivityProcessProbe`（均为上一轮被打断时写坏的字面 token）；
  - import 修正：`signalNameForExitCode` 实际定义在 `../death-evidence`（8b52b244 从
    `../runtime` import，文件里根本不存在该导出——被 parse 错误掩盖）；
  - 类型修正：假工厂的流形状补齐本地类型（勿动共享 helper 的 `PushableStream` 契约）；
    删掉对 factory 入参断言 `idleTimeoutMs`（该值是 spawn 合同，不经 factory 入参；
    dsh prepare 透传已由 born-silent 用例行为性钉死）；
  - 确定性修正：neverExit 形态下 2s KILL 升级定时器**不撤**（exit 不 settle），
    4s 宽限 KILL 是第二把 ⇒ kill 序列确定性为 `[SIGTERM, SIGKILL, SIGKILL]`（原断言漏一把）；
    死亡取证 1s 上界与假时钟同源，advance 必须覆盖（原稿 15s jest 超时的根因）；
    fake 的 `settle()` 补 stdio EOF（复刻真实退出，stderrPump 不再悬挂）；
  - 用例 1 改题意：exit **迟到 settle**（宽限被取消、无第三次 KILL、终局照出），
    用例 2 保持 exit 永不 settle 的双 KILL 形态。
- **守卫 ③ 补缺**（`src/app/__tests__/task-service.test.ts` +1 用例）：8b52b244 声称的五块
  守卫里「换新进程写事件」实测无人覆盖（全库检索「执行开始」仅首轮有断言）⇒ 新增
  「续轮换新进程：重 spawn 后按轮重走（执行开始留痕 + 同 session 续一轮）」：
  断言 steer 后 `h.calls` 恰 2 次（新 spawn）、sessionEvents 里「执行开始」step 恰 2 条、
  续轮 detail 含「追加指令续轮」与 `mode=resume`、终态 completed 不落 failed。
  ④⑤（结算宽限/取证 + 续轮看门狗回执）在既有用例中已覆盖，实跑全绿。
- **文档口径段**（`docs/MISSION-GOVERNANCE.md`）：增补「steer 后续轮的 idle 计时口径」——
  如实按实现落笔：续轮换新进程 ⇒ **换表重走**（idle / wall-clock 随本轮 spawn 重新武装），
  输出只重置**本轮**的静默窗、无跨轮记账；审批续段看门狗回执补齐；换轮以连续两条
  「执行开始」留痕。

## 六、验证原始输出

1. `npm run typecheck`：**0 错**（build:task-engine + tsc --noEmit 通过，
   task-engine dist 清单 fingerprint=2fac8425… files=17）。
   另补 `npx tsc --noEmit -p tsconfig.test.json`：0 错（上一轮只跑项目 tsconfig，
   `__tests__` 不在 include 里，测试文件的语法损伤因此漏网）。
2. SPEC 门禁命令
   `npx jest src/app/services/__tests__/runtime-exit-settle.test.ts src/app/services --maxWorkers=1`：
   ```
   Test Suites: 24 passed, 24 total
   Tests:       193 passed, 193 total
   ```
   （模式说明：守卫文件实际在 `cli-transport/__tests__/`，SPEC 写的 `services/__tests__/`
   前缀匹配不到；随后的 `src/app/services` 仍命中全部服务套件含守卫，门禁语义达成。）
3. `src/app/__tests__/task-service.test.ts`（含新守卫 ③）：**238 passed / 0 failed**。
4. 单套复跑 `runtime-exit-settle.test.ts`：8/8 passed（born-silent idle 判死 / 迟到 settle
   宽限取消 / exit 永不 settle 双 KILL 强制结算 / 取证 1s 回落 / 迟到 abort 改判 timeout /
   未到点取消照旧 aborted / 既有窗口 / signalNameForExitCode 反查）。

## 七、门禁对照

| 门禁 | 结果 |
|------|------|
| `npm run typecheck` 0 错 | ✅ |
| runtime-exit-settle + task-service + cli-transport 套件全绿 | ✅（24 套 193 例 + task-service 238 例） |
| ① dsh runner 零输出 idle 到点判死 | ✅ born-silent 用例 |
| ② timeout_ms 到点强制终态 | ✅ 迟到 abort 改判 timeout 用例 |
| ③ 换新进程写事件 | ✅ 本轮补（steer 续轮 spawn + 执行开始 step） |
| ④ 结算宽限 / 取证有界（上轮声称五块中实测已覆盖者） | ✅ |
| ⑤ steer 续轮看门狗回执 | ✅ 既有用例 ⑤ 实跑绿 |

## 八、边界自检

- 实现语义以 8b52b244 为准，runtime.ts / task-service.ts **零改动**（与 blob 逐字节一致）；
- 改动范围：上轮三文件中的测试文件（修复）+ task-service.test.ts（守卫 ③）+
  docs/MISSION-GOVERNANCE.md + 本报告；无派单合同语义改动（idle/timeout 对外键名与默认值未动）；
- 独立 worktree，未 push / 未 merge / 未写主检出；`.scratch-idle/` 为本轮日志草稿，
  不进交付；未 commit（快照交付约定）。

## 九、模型与通道自报

- 模型：**glm-5.3-flash**
- 通道：**dsh**（DSH 通道，端点经 new-api）

## 十、steer 指令

本任务从派单到完成**未收到过任何 steer 指令**（0 次）。
