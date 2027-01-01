# Eval 未知成本预算本地实现 · R3 交付报告（task_1798839132218_28 · 砌墨）

开工现场（报告开头实证）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798839132218_28/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798839132218_28
```

基点 `7110bf7a`（干净 worktree，开工时 `git status` 无改动）。

## 三轮历史与模型自报

- **R1** `task_1798834373854_18`：CC 前置探针 60 秒超时，零代码。
- **R2** `task_1798837217207_24`：照野（GLM）provision 300 秒零产出，零代码。
- **R3（本单）**：砌墨从干净基点按定稿 SPEC 一次做完，不再更换执行池、不扩大需求、不续空 worktree。
- 模型自报：本 worker 运行时模型标识为 **kimi/k3.1-pro**（派单票面写「砌墨（本地千问）」，与运行时标识不一致，按实作如实记录）。本轮 single-pass 完成实现 + 测试 + 变异验证；中途两次测试红均为
  新用例自身接线问题（漏 `instanceId` 导致 `activeDriver` 取不到副驾；merge_confirmation
  点本就不接受 continue），修正的是**测试用例**，源码语义未为此放宽或改动。

先把状态画清楚。

## 设计结论（逐条保住）

1. **agent 缺省不填 costUnits=0**：`eval-optimize-agent.ts` 的 `usage()` 删掉硬编码
   `costUnits: 0`。transport 没有同口径成本读数（`costUsd` 是美元口径，本单不引入
   美元/价格/新费用中心）⇒ 缺省即 unknown，`costUnits` 键不存在。
2. **显式已知 0 与 undefined 分开**：`usageOf` 返回 `costUnits: number | null`，
   `undefined`/`null` → null（unknown）；显式 `0` 是合法已知零值，照常累计，不被
   `??` 吞成 unknown；非法值（非 number/非有限/负数）照旧抛错。
3. **unknown 一旦置位不消失**：`charge` 把 `budget.costUnitsUnknown: true` 持久化；
   后续已知累计、重启对账、checkpoint、返修、abort 全路径都不清除该标志
   （持久化 store 宽松校验，旧记录无此键读作已知，不迁移数据）。
4. **无 max 只记录，有 max 阻断**：`assertBudget` 与 `charge` 在 `maxCostUnits !== null`
   且 `costUnitsUnknown === true` 时抛 `BudgetError` → 既有 `budget_exceeded` 路径；
   无 max 时只记标志不阻断，循环照常走完。
5. **implementation 与 review 首次未知都进预算人工路径**：implementation 首次 unknown
   在 charge 当场阻断；review 首次 unknown 同样在 charge 当场阻断，review 的 pass
   裁决**绕不到** merge_confirmation（钉子：review-unknown+max 用例断言
   `reason !== 'merge_confirmation'`）。
6. **additionalCostUnits 洗不白**：`applyDriverDecision` 对有 max 且 unknown 的
   continue/rework 明确拒绝（「成本预算不可证明……追加 additionalCostUnits 不能让
   未知变已知」），即使给了 `additionalCostUnits: 100` 也拒；abort 不受影响。
7. **旧记录无标志行为不变**：`costUnitsUnknown` 是可选键，旧持久记录没此键按已知
   （false）处理；task_250 全部既有用例断言逐字未改仍然全绿（仅按新语义把两处
   测试桩的 usage 显式补成已知 `costUnits: 0`——那是测试装置适配「缺省=unknown」
   的新事实，不是放宽断言）。
8. **两处文案显示 unknown(known=N)**：新增 `costUnitsBudgetText` helper，
   run() 的 BudgetError 文案与 reconcileRunning 的重启对账文案共用；unknown 时显示
   `costUnits=unknown(known=<usedCostUnits>)`（已知值同读，禁止只显示 0），
   已知时保持现有数字文案。重启对账的 `budgetExhausted` 判定同时纳入
   「有 max 且 unknown」，与运行时同一口径。

## 实现取舍

- **不新增第二份账**：unknown 是 `EvalOptimizeBudget` 上的一个可选持久事实，
  与 `usedCostUnits` 同读；`usedCostUnits` 类型不变、不迁移旧数据。
- **标志键集纪律**：已知且从未未知时 `costUnitsUnknown` 键**不存在**（不是写 false），
  旧回执键集逐字不变（钉子：known-only 用例断言 `not.toHaveProperty`）。
- **阻断点选在 charge 而不是只选 assertBudget**：assertBudget 在阶段边界拦，但
  review 的 pass 裁决若等下一个阶段边界才会被拦——中间就可能绕进
  merge_confirmation。charge 在记账当场拦，把「review 首次未知」也堵死。
  assertBudget/对账里的同名检查是纵深防御（三处同口径）。
- **reconcile 不猜**：重启对账只读持久标志，有 max + unknown 走既有
  budget_exceeded 待副驾路径；无 max 走既有 restart_interrupted，标志原样保留。

## 测试与变异证据

- 新增用例：agent 文件 1 条（不再编造 costUnits=0）+ loop 文件 7 条
  （无 max 不阻断/续作不受影响、implementation 首次 unknown 阻断 + 洗不白 + abort、
  review 首次 unknown 阻断不绕 merge_confirmation、混合 known+unknown 只累计 known、
  显式已知 0/已知正数键不出现、非法值照旧抛错、重启对账三态）。
- 既有用例适配：agent 文件 6 处预期去掉 `costUnits: 0`（agent 不再编造 0 的直接
  后果，键集断言同步改为 `['outputEvents']`）；loop 文件 task_250 两处测试桩
  usage 显式补 `costUnits: 0`（已知零值合法）。**所有既有断言语义未改**。
- 变异 1（去掉 charge 的 unknown 置位）：4 条钉子红
  （无 max / impl-unknown+max / review-unknown+max / 混合 known+unknown），测试红非编译红。
- 变异 2（去掉 charge/assertBudget/reconcile 三处硬门检查）：3 条钉子红
  （impl-unknown+max / review-unknown+max / 重启对账），测试红非编译红。
- 两次变异后均恢复原文件并 `diff -q` 校验一致。
- 两文件 Jest：**2/2 套件、56/56 测试通过，0 失败**（父会话合并后复跑，11.457s，退出码 0）。
- typecheck / typecheck:tests：EXIT=0 / EXIT=0。
- 全量 Jest 套件：**959 套件通过 + 1 跳过（960 总数）；13,520 测试通过 + 16 跳过（13,536 总数）；0 失败**；645.284s，退出码 0（父会话合并后复跑）。

## 偏差与遗留

- 无写范围外改动：`git status` 仅合同内 4 个源码/测试文件 + 本报告。
- 未引入美元/价格/新费用中心，未改 TransportUsage，未迁移旧数据。
- MCP/HTTP 面（`src/stratix-gateway/mcp/tools/eval.ts`、`api/routes/tasks.ts`）
  只读数值键、不受可选新键影响，按合同只读未动；若后续要在 MCP 面暴露
  `costUnitsUnknown`，属新合同范围。

## 父会话救援与最终复核

- R3 worker 完成实现但未提交报告，G2 以 `untracked_not_committed` 拒收；现场保存随后把 5 文件全部收进 WIP `a806e0e812254d973776e6a0911d640717af5c6c`。
- G2 定向与双 typecheck 全绿；全量首轮 architecture 套件被 SIGTERM，自动重跑 exit 0。父会话逐行审查生产 diff 后，以 `68c58075` 手工 no-ff 并回 WIP；未放宽任何测试或写范围。
- 合并后父会话独立复跑：定向 2 套件 56 例、双 typecheck、全量 959 套件 / 13520 例均 0 失败，`git diff --check` 通过。
- 一次通过率：未通过（R1/R2 执行体零产出，R3 未提交交付）；最终由父会话救援复核通过。
