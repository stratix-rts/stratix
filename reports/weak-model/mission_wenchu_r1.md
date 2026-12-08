# mission_1796617749310_16 R1 执行报告（需求门账本 + core 关单守门端口）

## 一、执行事实

| 项 | 值 |
|---|---|
| 任务 | 编组任务「角色「问初」：原始需求守门与最终产出对照」（P1）的 **R1** |
| 执行者 | 验潮（openclaw 通道 worker） |
| 实际模型身份 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796692354289_1/worktree` |
| 分支 | `autopilot/mission-wenchu-r1-gate-ledger` |
| 基线 | 开工时 HEAD `6d081188`（Merge pull request #143）= `origin/master`，`git log 6d081188..origin/master` 为空（**无漂移**）；`git diff 6d081188..HEAD --stat` 为空；`git status --short` 为空 |
| 运行时 | `.mise.toml` / `.nvmrc` 钉 `23.11.1`；每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，同一条 env 下实取 `node -v` = `v23.11.1`、`npm -v` = `10.9.2`（未另做 `process.version` 子进程探针） |
| 开工时间（UTC，`date -u` 实取） | `2026-12-08T01:12:45Z` |
| 交表时间（UTC，写报告前最后一次 `date -u` 实取） | `2026-12-08T01:30:53Z` |
| 质量返修轮数 | **0** |
| 一次通过率 | **待父会话复核** |
| 越界（写范围外）改动 | **0 个文件**（`git status --short` 只有写范围内 7 个新文件 + `src/core/mission/manager.ts` + 本报告） |

## 二、落了哪些文件

| 文件 | 行数 | 内容 |
|---|---|---|
| `src/app/services/requirement-gate.ts`（新） | 634 | 纯逻辑：`parseRequirementGateBlock`（188）、澄清单 / 对照单解析（264 / 300）、`decideRequirementGate`（366）、JSONL 序列化 / 解析（413 / 469）、`foldRequirementGateEvents`（498）、`createRequirementGateLedger`（544） |
| `src/app/services/persistence/requirement-gate-node.ts`（新） | 69 | `REQUIREMENT_GATE_FILE_NAME`（23）、`createNodeRequirementGateLedger`（36）：启动时读回（45），读失败抛 `RequirementGateReadError`（51），`appendFileSync(..., flag: 'a')`（62） |
| `src/core/mission/manager.ts`（改，+51） | — | 拒绝码 `requirement-gate-not-passed`（103，带注释）、`completionGuard` 选项（149）、`MissionCompletionGuardResult` / `MissionCompletionGuard`（153 / 158）、私有字段与构造赋值（294 / 303）、`completeMission` 守门（444–463）、`rejectionText` 分支（945） |
| `src/app/__tests__/requirement-gate.test.ts`（新） | 919 | **44 条**（合同 ≥ 22） |
| `src/app/__tests__/persistence/requirement-gate-node.test.ts`（新） | 212 | **6 条**（合同 ≥ 5） |
| `src/core/__tests__/mission-completion-guard.test.ts`（新） | 244 | **7 条**（合同 ≥ 5） |
| `docs/REQUIREMENT-GATE.md`（新） | 172 | 两道门、交付协议字段表与示例、四种未通过状态、机制保证、落地范围、已知边界 |
| `reports/weak-model/mission_wenchu_r1.md`（新） | — | 本报告 |

导出清单按合同逐字落齐；合同之外的导出没有加（码点计数函数保持模块私有）。`packages/task-engine`、`src/core/mission/machine.ts`、MCP 与 service 一个字符未动。

## 三、验收命令（最后一次代码改动之后、按派单顺序的一轮）

动手前先跑过一遍留基线：Jest `8 passed / Tests: 169 passed`，三条 typecheck、ESLint、`git diff --check` 退出码均为 0。

**1. Jest（派单的 8 个路径，`--runInBand`）— 退出码 0**

```
Test Suites: 11 passed, 11 total
Tests:       226 passed, 226 total
```

增量 226 − 169 = **57**，恰好等于新增用例数 44 + 6 + 7（三个新文件都被跑到，既有用例没被吃掉）。

**2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` — 退出码 0 / 0 / 0**

**3. `npx eslint --max-warnings 0` 三个源码文件 — 退出码 0**（无输出；新源码写完时也先单跑过一次，退出码 0）

**4. `git diff --check` — 退出码 0**（未跟踪文件不在它的检查范围，暂存后在提交链里另跑了 `git diff --cached --check`，链断则不会产生提交）

```
node -v  v23.11.1
npm -v  10.9.2
```

## 四、施工中红过的（都是测试自己写错，实现未改）

新测试第一次跑：`Test suite failed to run`，2 个 TS 错（把数组当字符串传给 `parseRequirementGateText`；`recordVerdict({...})` 少了一个 `}`）。
第二次跑：3 条断言红 —— ① 用例里拿 `bad` 当「非法 id」，其实它合法（合同的正则允许）；② 断言单条问句超过 500 码点，实际 414（超长的是 20 条拼起来的备注）；③ 断言 fail 项的 `evidence` 不进账本，而合同规定证据要拼进差距文案。
修法：改用例的输入与期望（换成真非法的 id、改成「拼接后超长 ⇒ 截到恰好 500 且是原文前缀」、把标记从 fail 项的 `evidence` 挪开）。没有为了让用例过而改实现，也没有放宽任何对的断言。

## 五、变异抽检（写报告之前做，源码已恢复并比对摘要一致）

| 轮 | 变异 | 结果 |
|---|---|---|
| 1 | 15 处（解析大小写 / 登记冲突 / listOpen / 写失败外抛 / 文字截断 / 孤儿裁定 / gaps 上限 / restatement / 守门三处 / 落盘三处） | 杀死 13，**编译失败 2**（改法让 TS 报「类型无交集」，不算杀死） |
| 2 | 换成类型合法的改法 4 处 + 备注截断 1 处 | 杀死 4，**没改上 1**（缩进对不上，源码原样） |
| 3 | 改正缩进 1 处 + verdictCount 1 处 | 杀死 2 |

合计：类型合法且确实改上的 **19 处全部被杀死，存活 0 处**；每轮前后三个源码文件的 sha256 摘要一致、`git status --short` 一致。脚本合并了 Jest 的 stderr，并以「Tests: N failed」判杀。

## 六、偏差与自裁（合同没写死的地方，留给父会话裁决）

1. **没有结束行的围栏**：合同只说「取最后一个这样的块」。我按 CommonMark 的口径让开到文末的围栏仍算最后一个块（正文多半是残的 ⇒ `malformed`），不退回前一个完整的块 —— 交付被截断时拿旧裁定放行正是这道门要防的事。
2. **守门自己抛异常**：合同没写。按「没放行」处理（fail closed），备注 `守门判定出错：<消息>`，不上抛 —— manager.ts 的铁律是命令里不抛异常，而判定出错的门不能当通过。多了一条用例。
3. **fail 项差距的退化写法**：期望与实际都空时写成 `[<id>] <evidence>`，仍空写 `[<id>] 未写明差距`（保留 `[<id>]` 前缀，便于对回条目）。
4. **id 重生成的序号** = 该项在数组里的位置（1 起）；另外避开了已被占用的 id、重复的显式 id 后到的重生成 —— id 是人回答问题时引用的键，撞了分不清答的是哪条。
5. **条数上限**：除 checklist 外，questions、对照 items、对照单 gaps 数组在解析时也截到 20 条（常量注释写的是「各自的条数上限」）。
6. **空白即 null**：`parentMissionId` / `instanceId` / `taskId` 是空白串时存 null，非空则 trim。
7. **Node 落盘的 options** 多了可选的 `now` / `warn`（照 `gap-ledger-node.ts` 的写法）；`createNodeRequirementGateLedger({ dataDir })` 的调用形状不变。
8. **文件里同 id 的第二条 `register` 事件**不重置现状（第一条算数）；读回时行里多出来的字段不带进内存。
9. **`decideRequirementGate` 收到未知 kind**（需强转才能传进来）⇒ `malformed`。
10. **manager.ts 文件头**多了一段 `@since mission_1796617749310_16 R1` 说明（同一文件、只是注释）。

## 七、未接与卡点（写范围外，未改）

- **缺口账本的码映射还不认识新码**：`src/app/services/gap-ledger-core-bridge.ts:16-21` 的 `VERBATIM_CODES` 没有 `requirement-gate-not-passed`，`:29` 把 `mission.*` 的未知码记成 `illegal_transition`。
  R2 接线时要补一行 `'requirement-gate-not-passed'`；在那之前关单被拒的事实会进缺口账本，但码是错的。
  没改它（不在写范围）。`src/app/__tests__/requirement-gate.test.ts` 里有一条**断言现状**的用例（现在绿，补上那一行后会变红提醒改断言）。
- 合同 E 写的「进缺口账本」因此只在「结构化事实经 `onRejection` 发出」这一层成立，端到端没验（R2 的活）。
- 账本没有任何生产调用方，`completionGuard` 缺省不设：**R1 合并后线上行为与此前完全一致**。
