# 聚合门收敛语义：cancelled 子单视为已结算 + supersededBy 回挂（task_1797652285353_5）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797652285353_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797652285353_5
```

## 0. 真实落点（git status --porcelain，未 commit —— 快照交付纪律）

- `packages/task-engine/src/decomposition.ts` —— 收敛判据 `convergeParentChildMissionPhase` + `evaluateParentMissionCompletion` 重写（本单主战场）
- `packages/task-engine/src/types.ts` —— `MissionView.supersededBy`
- `packages/task-engine/tests/decomposition.test.ts` —— 包级守卫（35 用例）
- `packages/task-engine/README.md` —— 聚合门示例注释同步新口径
- `src/core/mission/machine.ts` —— 裁决版降级为「台账兜底层」
- `src/core/mission/manager.ts` —— 口径注释 @since 下沉回包（两处）
- `src/core/mission/__tests__/mission-settlement-ruling.test.ts` —— 四象限 + 回挂链钉子
- `src/core/__tests__/mission-aggregation-settled.test.ts` —— Pin A 翻转 + 同源 + 真 manager 回挂
- `src/stratix-gateway/mcp/tools/mission.ts` —— 读回面换裁决版 + `cancelled_child_ids` + `superseded_by` 投影
- `src/stratix-gateway/mcp/__tests__/mission.test.ts` —— 读回断言 + 回挂读回用例
- `docs/MISSION-GOVERNANCE.md` —— 新小节「聚合门收敛语义」

禁改区（`src/app/**`、`src/hud/**`、`src/core/needs-you/**`、`scripts/repo-split/**`）零触碰。

## 1. 取舍（已定并如实执行）

1. **分层**：包函数 `evaluateParentMissionCompletion` 保持「证据口径」但语义升级 ——
   `cancelled`（无回挂）不再挡门，显式单列 `cancelledChildIds`；带回挂的沿替代单链收敛。
   语义出处 = LRA manager.ts:51 注释「cancelled 算已结算」；判据单源 `convergeParentChildMissionPhase`。
2. **core 降级为台账兜底层**：`machine.ts` 裁决版吃包函数结论，只剩 missing 的台账补查 +
   cancelled 结算吸收，透传 `cancelledChildIds`；「missing 不当 done」铁律原样保留（fail closed）。
3. **读回面与关单同源**：gateway aggregation 从证据口径换吃裁决版
   `evaluateParentMissionCompletionWithSettlementRuling`，修掉「读回说挡门、关单却放行」死角；
   序列化加 `cancelled_child_ids`，children 投影加 `superseded_by`（缺省即无键）。
4. **回挂链纪律**：沿 `supersededBy` 最多 `MAX_SUPERSEDED_CHAIN_DEPTH=5` 跳；链尾 done ⇒ 收敛；
   断链 / 悬空 / 替代单在办 ⇒ 挡门并点名最深下一跳；无回挂的 cancelled ⇒ 已结算单列。
5. **写侧命令面不开**：runtime 的 `superseded_by` 入参 / MCP 回挂命令**另立一单**，本单读侧先行
   —— 回挂标注由读侧消费面直接吃 `MissionView.supersededBy`（测试经 store 注入模拟，如实记）。

## 2. 条款对照（不违背既有治理条款）

- **取消审计链口径（task_1797480260230_14）**：链上留痕逻辑未动；`cancelledChildIds` 反而给审计
  多开了一个显式读口（cancelled 不再隐身于 incomplete 列表）。
- **收尾台账（task_1797631872009_1）**：台账只服务「名册外」的 child，词表 done/cancelled 不变；
  本单语义下沉后 core 裁决版仍保留台账兜底这一层，四象限测试逐字未动断言语义。
- **双轨口径（task_1797194520324_7）**：双轨门结论不变（cancelled 放行）；变化是包函数与裁决版
  结论**一致**了，分岔点只剩台账兜底 —— 本单把它钉死在 aggregation-settled 测试里。
- **挤出 / fail closed 家族**：missing 仍挡门、读口抛错仍挡门、在办仍挡门，全部有断言在场。

## 3. 实施要点（含调试过程中定位并修掉的两个 bug）

- **Bug A（无回挂 cancelled 被误判断链）**：`convergeParentChildMissionPhase` 循环首轮对
  `supersededBy === undefined` 的 cancelled 走了「断链 ⇒ blocked」分支。修法：进链前显式区分
  「从未有链（无回挂 ⇒ `{ kind: 'cancelled', childId }`）」与「链中断（depth > 0 ⇒ blocked）」。
- **Bug B（回挂替代单被点两次名）**：legacy 分支里替代单既是链点名结果又是父的子单条目，
  `incompleteChildIds` 出现重复 id。修法：两个输出列表按插入序去重（`Set` 保序）。
- 其余按既定分层落码：machine.ts 两处 return 补透传、gateway 读回面换函数 + 两个投影字段、
  README / 治理文档同步。

## 4. 测试清单（全部 `--maxWorkers=1` 串行）

- 包级：`packages/task-engine/tests/decomposition.test.ts` 35 用例 —— 旧「cancelled × 2 挡门」
  断言翻转为「结算单列」；新增链收敛 / 断链 / 悬空 fail closed / 替代单在办点名 / 去重用例。
- core：`mission-settlement-ruling.test.ts` 四象限 + 终态在场分账 + 回挂两例；
  `mission-aggregation-settled.test.ts` Pin A 翻转（证据如实分账、结论一致放行）+
  「读回与关单同源」改钉 + 真 manager 回挂关单 / 拒关点名替代单两例；
  `mission-settlement-ledger.test.ts` 未动、全绿（记账链路零波及）。
- gateway：`mcp/__tests__/mission.test.ts` 71 用例 —— aggregation 完整列出用例改分账断言
  （running/missing 进 `incomplete_child_ids`、cancelled 进 `cancelled_child_ids`）；
  全 done / 无子任务两处 ok 断言补 `cancelled_child_ids: []`；新增回挂读回用例
  （superseded_by 投影 + 链收敛放行）。

## 5. 验证结果（串行实跑留档）

```
$ npm run -s typecheck:app
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=437d3f2a... files=21
EXIT=0

$ npx jest packages/task-engine/tests/decomposition.test.ts --config packages/task-engine/jest.config.cjs --maxWorkers=1
Test Suites: 1 passed, 1 total          Tests: 35 passed, 35 total

$ npx jest src/core/__tests__/mission-aggregation-settled.test.ts src/core/mission/__tests__/mission-settlement-ruling.test.ts src/core/mission/__tests__/mission-settlement-ledger.test.ts --maxWorkers=1
Test Suites: 3 passed, 3 total          Tests: 24 passed, 24 total

$ npx jest src/stratix-gateway/mcp/__tests__/mission.test.ts --maxWorkers=1
Test Suites: 1 passed, 1 total          Tests: 71 passed, 71 total
```

（mise WARN read-only filesystem 为本工作区已知无害噪音；exit code 均为 0。）

## 6. 遗留（如实记，不粉饰）

1. **写侧命令面另立一单**：runtime `superseded_by` 入参 / MCP 回挂命令未开；当前回挂标注只能
   由读侧消费面注入（测试经 store.setState 模拟）。生产真要挂链，需补命令面 + 审计留痕。
2. 替代单与父任务无 decomposition 记录绑定（替代单是平级新单）—— 链收敛只认 `supersededBy`
   指针，不认名册归属；这是「R2 返修立新单」纪律下的有意取舍，回挂链深度上限 5 跳兜住环与误挂。
3. gateway `mission-cancel-audit` 侧链路未新增断言（取消审计链语义未动，existing 套件全绿）。
