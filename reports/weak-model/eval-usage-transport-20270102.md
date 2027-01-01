# Eval 真实用量透传：R1/R2 执行报告

- 任务号：`task_1798829690038_10`（真源：`<dataDir>/task-workspaces/registry.json` `tasks[]` 核实，非目录名推断）
- mission：`mission_1798829600131_17`；R1：`task_1798827839442_4` / `mission_1798827750982_5`
- 分支：`stratix/task_1798829690038_10`；baseCommit：`df0107c79639e83e0a9fae21dc75c6e168b5dd76`（= R1 WIP 提交，经 `--continue-from-task-id task_1798827839442_4` 继承）
- 原 SPEC 基点：`30334bd80d20c90124fb43bdea3506d628d8b619`（`origin/master`）；本轮实测 `origin/master` 仍为 `30334bd8`，**零漂移**，未 rebase、未改基线
- 运行时：node v23.11.1（`.mise.toml` `node = "23.11.1"` 钉住，每条命令前缀 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）、npm 10.9.2
- 模型自报：`newapi/qwen4-35b-a3b`（运行时上下文 Current model identity；R2 按派单用本地千问池，R1 为 MiniMax）
- 轮数：R2 返修续作 1 轮（R1 被 MiniMax 2056 上游限流打断，非实现门禁失败）
- 一次通过率：待父会话复核
- 耗时：以 Stratix 时间戳为准（不自报起止时刻）

## 1. WIP 继承核验（R2 必做 1）

**旧 worker 真死确认**（复活轮纪律）：

- 上轮验尸件 `task-artifacts/task_1798827839442_4/session.log`：死亡来源链 `quota_death`（`reason=rate_limited`，上游原文「已达到 Token Plan 用量上限……(2056)」），随后 `failed` 事件落盘；`output_tail` 显示死前正在重跑全量套件。
- 本 worktree 开工时刻（02:55）之后零文件变动（`find -newermt` 为空，剔除 node_modules/.git/dist 后无命中）⇒ 无并发写者。
- 上轮 `uncommitted.diff` 为空 ⇒ WIP 提交即上轮全部改动。
- 残留进程核查 0 命中。

**继承完整性（字节级）**：`git diff 30334bd8..HEAD` 与上轮验尸件 `workspace.diff` sha256 相同：

```
4993d7dd1e9212dbb6c03df36434cd4deb38127bf4f03eeecc8ef301c9c7c6a7
```

⇒ WIP 提交逐字包含上轮全部改动，无需 apply、无冲突。

**WIP 复核结论：合格实现逐字保留，本轮零代码改动**。4 文件 +410/-3，与合同逐条对上：

| 合同条款 | 实现落点（grep -n 实抄） |
| --- | --- |
| 1. `EvalOptimizeUsage` 增可选 `inputTokens/outputTokens/totalTokens/model`，保留 `outputEvents/costUnits` | `src/app/services/eval-optimize-loop.ts:83-85,92` |
| 2. `AgentRunResult['usage']` 复用 loop 契约；message/error/done 记「最后见到」的 usage 与非空 model | `eval-optimize-agent.ts:179`（复用类型）、`:469`（`noteUsage`） |
| 3. 成功与 `AgentRunError` 所携 usage 都含已见读数；error 先采集再抛错 | `:469` 采集在分支之前；`:505,507,512` 三条抛错路径均求值 `usage()`（`:480`） |
| 4. 无 usage ⇒ 三 token 键全不存在；无 model ⇒ model 键不存在；不写 0/空串/outputEvents 顶替 | `:152`（`tokenReadoutOf` 整组校验，半个读数整组按没报）、`:480-489`（键缺席式展开） |
| 5. 不改 cli-transport / task-service / UsageEvent / HTTP API，无费用字段 | diff 仅及写范围 4 文件，`costUnits: 0` 行为原样保留 |

测试面：新增 8 例（`eval-optimize-agent.test.ts:716,761,801,838,863,894` 共 6 例 + `eval-optimize-loop.test.ts:1536,1577` 共 2 例），覆盖合同必做测试五项（成功透传、review/repair-only、error 与非零退出、缺席不写 0、最后见到口径），全部落在合同点名的两个既有测试文件内，未新建测试文件。

## 2. 预检与环境（R2 必做 2 之前置）

- 运行时钉住作证：`node -v` → `v23.11.1`；`npm -v` → `10.9.2`（同一条 `env PATH=…` 前缀下打印）。
- 干净检出无同步产物 ⇒ 先 `npm run -s sync:dev-fallback`（带 `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`）备齐环境：EXIT=0，镜像 461 份副本进 `.dev-fallback/`，物化 `src/hud`、`src/world` 软链；`packages/task-engine` 为本 worktree 真目录（build 安全）。
- 类型解析指向本 worktree：`npm run typecheck` 内含 `build:task-engine`，dist 清单落在本 worktree 路径（`…/task_1798829690038_10/worktree/packages/task-engine/dist/build-manifest.json`，见日志 `/tmp/task_1798829690038_10_4_typecheck.log`）。

## 3. 验收命令实测（合同顺序，逐条前台跑完）

1. **定向两套件**（合同命令原样）：`Test Suites: 2 passed, 2 total`；`Tests: 48 passed, 48 total`；`EXIT=0`（日志 `/tmp/task_1798829690038_10_3_targeted.log`）。与 R1 自报「48 例全绿（8 新增）」一致。
2. **`npm run typecheck`**：`EXIT=0`（日志 `/tmp/task_1798829690038_10_4_typecheck.log`）。
3. **`npm run typecheck:tests`**：`EXIT=0`（日志 `/tmp/task_1798829690038_10_5_typecheck_tests.log`）。
4. **全量 `npx jest --runInBand`**：`Test Suites: 1 skipped, 959 passed, 959 of 960 total`；`Tests: 17 skipped, 13504 passed, 13521 total`；`Snapshots: 1 passed, 1 total`；`Time: 789.147 s`；`EXIT=0`（日志 `/tmp/task_1798829690038_10_10_full.log`）。**套件级 0 失败**，详见第 5 节。

以上 1–3 为继承 WIP 上的**首跑即绿**，无任何返修；按 R2 必做 2「没有失败不得为改进风格扩大 diff」，本轮对 4 个 WIP 文件**零改动**。

## 4. 变异抽检（R2 必做 3）

对象：`src/app/services/eval-optimize-agent.ts`（备份 `/tmp/task_1798829690038_10_agent.bak`）。共 4 处变异，其中 2 处编译红**不算杀死**（如实记录），2 处类型合法变异**均被杀死**：

| # | 改法 | 结果 |
| --- | --- | --- |
| M1 | `noteUsage` 函数首插 `if (event) return;`（整体停用采集） | 编译红（TS2339：后续 `event` 被窄化为 `never`）⇒ 不算杀死，弃用 |
| M2 | `:471` usage 采集条件 `!==` 反转为 `===`（采集恒不生效） | **杀死**：5 条断言红（实现者/复核者透传、坏输出 detail.usage 与修复轮、error+非零退出、只给 usage 不给 model、最后见到口径）⇒「不采集 event.usage」被测试钉死 |
| M3 | model 守卫追加 `&& false` | 编译红（TS2339：`&& false` 破坏联合类型窄化）⇒ 不算杀死，弃用 |
| M4 | `:472` 记录语句改 `void event.model;`（model 不记录，守卫窄化保留） | **杀死**：4 条断言红（所有断言 model 键存在的用例）⇒「不采集 event.model」被测试钉死 |

- M2 日志 `/tmp/task_1798829690038_10_7_mutation2.log`（`Tests: 5 failed, 43 passed, 48 total`，EXIT=1）；M4 日志 `/tmp/task_1798829690038_10_9_mutation4.log`（`Tests: 4 failed, 15 passed, 19 total`，EXIT=1）。
- **恢复核对**：每次变异后 `cmp` 备份一致；最终 `git status --short` 与变异前快照零差异（STATUS-SAME-FINAL），HEAD 仍 `df0107c7`，工作区干净。
- 结论：满足「至少一处『不采集 event.usage/model』会被测试杀死」——usage 侧与 model 侧各被一处有效变异杀死。

## 5. 全量套件与 SIGTERM 调查（R2 必做 4/5）

**R1 现场**（验尸件 `output_tail` 自述）：全量第一轮 13486 passed / 18 skipped，但一个 architecture 套件的 jest worker 被外部 SIGTERM（非断言失败）；该套件隔离单跑 17/17 绿（exit 0）；第二轮全量尚未完成即被 2056 限流打断。

**R2 实测**（本轮全量重跑，合同命令原样，日志 `/tmp/task_1798829690038_10_10_full.log`）：

```
Test Suites: 1 skipped, 959 passed, 959 of 960 total
Tests:       17 skipped, 13504 passed, 13521 total
Snapshots:   1 passed, 1 total
Time:        789.147 s
EXIT=0
```

- **套件级 0 失败**：日志中 `^FAIL` 0 行；含 "FAIL" 字样的 5 处匹配全部是测试名内嵌字符串（FAIL 套件提取类元测试用例），非真实失败。1 个 skipped 套件与 17 个 skipped 用例为声明性跳过，非失败。
- **SIGTERM 未复现**：R1 被外部 SIGTERM 的 architecture 套件本轮在全量内直接通过（`PASS src/architecture/__tests__/architecture-laws.test.ts (5.969 s)`，日志 26310 行；architecture 目录其余套件亦全 PASS）。`dmesg` 尾部无 OOM/kill 记录。判定：R1 的 SIGTERM 是那次被限流打断的运行中的外部/偶发事件，非代码缺陷；本轮全量 exit 0 为权威绿。
- **与 R1 数字对照**：R1 第一轮自报 13486 passed / 18 skipped（该轮未完成即被打断）；本轮 13504 passed / 17 skipped / 13521 total。passed 数与 R1 的 passed+skipped（13486+18=13504）恰合，差异归因于 R1 首轮被 SIGTERM 打断时计数不完整；以本轮 exit 0 的完整数字为准。
- 全量跑完后工作区核对：`git status --short` 仅本报告一个未跟踪文件，无 jest 副作用。

## 6. 偏差

1. **类型解析预检口径**：技能预检的裸 `npx tsc -p tsconfig.json --noEmit --listFiles` 在干净检出上报 TS6059 rootDir 红（`@stratix-rts/task-engine` 经根 tsconfig paths 映射到源码）。按 `typecheck-gate.md` C 节第 2 条：裸 tsc 走根 tsconfig 在任何检出都非零（master 同样红），不是可达门禁；类型门禁只认 `npm run typecheck`（`tsconfig.native.typecheck.json` + tsgo），实测 EXIT=0。未为预检改任何配置。
2. **裸 `npx jest` 不触发 pretest 同步钩子**：合同验收命令是裸 `npx jest`，干净检出直接跑会成片红（环境缺口，非代码缺陷）。按 `typecheck-gate.md` C 节第 4 条先以 `npm run -s sync:dev-fallback` 备齐环境，再**原样**跑合同命令；合同命令零改写、零追加参数。
3. **变异 M1/M3 编译红不算杀死**：换类型合法改法（M2/M4）重跑并杀死，未为凑红改实现或用例。
4. R1 自报数字核对：定向 48 例与本轮实测一致；全量 13486/18 为被打断轮的不完整计数，本轮完整数字 13504/17/13521（exit 0）为准，对照分析见第 5 节；R1 的 architecture 套件隔离 17/17 绿本轮未单独复跑（全量内该套件已 PASS，且合同验收只认全量口径）。

## 7. 交付与纪律

- 交付 commit：仅新增本报告（4 个 WIP 文件已在上轮 WIP 提交 `df0107c7` 中继承，本轮零代码改动故无东西可再暂存）。单 commit，未 amend、未 push、未开 PR、未 merge、未写主检出。
- 写范围核对：分支上相对基点 `30334bd8` 的全部改动路径 = 4 个 WIP 文件 + 本报告，逐条在合同 `allowedPaths` 内；无范围外文件。
- 交付方式：推式任务（派单 + 通道执行环），worker 工具集没有 `stratix_task_complete/_fail/_question` 结局面（网关 MCP 工具未接 worker 侧），**未调用**任何结局工具；交付 = 本回合可见回复 + 退出码 0。
- 收尾：工作区干净、无残留进程、变异备份仅存 `/tmp`（不进交付）。
