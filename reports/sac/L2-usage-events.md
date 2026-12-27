# L2 usage 事件：班次 usage 抽取落账 + 汇总读口 —— 交付报告

> 合同：`designs-2026-12-09/sac/specs/L2-usage-events.md`（PLATFORM-DESIGN §6.2 上下文经济域第二步）。
> 分支 `sac/l2-usage-events`（基线 master 头 `21d11f1f`）；工作目录 `stratix-sac-l2` worktree。

## 1. 现场定位（先读后写的结论）

| 现场问题 | 结论 | 证据 |
| --- | --- | --- |
| 班次结果在哪解析 | wake 路径（拉取式 worker）的「班次结果」= `openclaw agent exec --json` 的 **stdout pretty JSON 信封**（缩进 2，每键一行）；wake-adapter 对 stdout 只做逐行有界扫描，会话凭证（E14/E16）已用 `SESSION_ID_LINE_RE` 同法摘取 | `src/app/services/wake-adapter.ts:174`（正则）、`wake-adapter.ts` 文件头注释「transport 带上 usage 后这里换真实头部计量」 |
| 现场信封的 usage 形状 | 顶层 `usage` = `{ input, output, cacheRead, cacheWrite, totalTokens, cost{…} }` 驼峰形；`model` 在信封顶层（`p?.model ?? null`）| 已装 openclaw 2026.12.1 的 dist 核对：`dist/agent-exec-CfhbH_6I.mjs`（信封拼装 `...p?.usage?{usage:p.usage},…model:p?.model??null`）、`dist/agent-core-BP7hO9fI.mjs:88`（usage 零值快照形状）、`dist/agent-runner-run-26xK_SsY.mjs:102`（`promptTotal = cacheRead+cacheWrite+input` ⇒ `input` **不含**缓存命中，与 CC 的 `input_tokens` 口径一致）|
| MCP 完结路径能不能拿 usage | 不能：`stratix_task_complete` 入参只有 summary / commit / 身凭，worker 的 usage 只在 exec 信封里 —— 也不许改 MCP 工具参数语义（合同边界） | `src/stratix-gateway/mcp/tools/pull.ts:1008` 起 |
| 嵌套坑 | 信封 `usage.cost` 子对象的键与 usage 直挂键**同名**（`input/output/cacheRead/cacheWrite` 是美元浮点）⇒ 逐行正则会撞；行级状态机按深度只收 usage 直挂层（depth 2）| `src/core/usage/usage-envelope-scan.ts` 状态机 + 单测「cost 子对象的同名键不混入」 |

## 2. 交付清单

### 交付一：usage 抽取纯模块（core，零 IO）

| 件 | 位置 |
| --- | --- |
| `UsageEvent` 合同面（SPEC 形状 + 补可选 `pool?`，见偏差②） | `src/core/usage/usage-extract.ts:42` |
| `extractUsageFromResult(result, ctx)` —— tolerant 抽取：openclaw 驼峰形与 CC 下划线形都认；必需字段（input/output）缺/负/NaN/字符串数字 ⇒ 整个 null；`cachedTokens` 可选，非法只省略；**只收 cache read 一族**（`cache_creation_*` / `cacheWrite` 是写入，故意不在 `CACHED_KEYS` 表里 —— 不把写入当命中）| `usage-extract.ts:139` |
| `createEnvelopeUsageCapture()` —— exec 信封逐行捕获器（带引号感知的行级状态机：字符串值行不参与深度计数，payload 文本里的裸花括号 / 转义引号不致跑偏；只捕顶层 usage 直挂数字 + 顶层 `model`；压缩 JSON / banner 静默降级，最坏 = 捕不到，不误收数字）| `src/core/usage/usage-envelope-scan.ts:66` |
| 已知边界（明说）：按「每键一行」的 pretty JSON 布局读；上游改单行压缩 JSON ⇒ 静默捕不到（usage 行缺失，不误报）。与既有 `SESSION_ID_LINE_RE` 同一现场假设 | `usage-envelope-scan.ts` 文件头 |

### 交付二：落账 + 读口

| 件 | 位置 |
| --- | --- |
| 落账：`<dataDir>/usage/YYYY-MM-DD.jsonl`（一天一个文件，`appendFileSync` 单次写一行 = 原子行；惰性建目录；**失败只 warn 永不抛**）| `src/app/services/usage-ledger-node.ts:92`（`createUsageLedger`，append 在 `:104` 附近）|
| 聚合纯函数：`summarizeUsage(events, {byModel?, byDay?, byPool?})` → `{count, totalInput, totalCached, totalOutput, cachedRatio, groups}`；`cachedRatio = cached/(input+cached)`，零除 ⇒ 0（不产 NaN）；组间序 model→day→pool、组内键名升序（同输入同输出，快照可断言）| `usage-extract.ts:235`；`cachedRatioOf` 在 `:215` |
| 天键：`usageDayKey(at)` 本地时区 `YYYY-MM-DD` —— 落账文件名与 byDay 聚合共用同一份（不两把尺）| `usage-extract.ts:221` |
| 账行读回：`coerceUsageEvent`（必需字段校验，可选字段非法只丢可选；坏行跳过不抛）| `usage-extract.ts:318` |
| service 薄封装：`createUsageLedger({dataDir, warn})` → `{append, readDay, readAll, summarize}`（读口按天文件读；`readAll` 读全目录，量级=班次数线性可控）| `usage-ledger-node.ts:53` |

### 挂接点（一个，最小钩子）

- **wake-adapter 班次结算位**：stdout 逐行收集加了第 4 参（usage 捕获器，恒开 —— 计量不随 `STRATIX_SESSION_REUSE`）；`collectStdoutTail` 排干后 `.then(() => settleShiftUsage())` 一处触发，覆盖全部退出路径（窗口内干净退出 / 窗口后正常退出 / 被杀）——信封尾部的 usage 块可能比退出信号晚到毫秒级，排干再抽才不丢尾。抽不出（无信封）⇒ 不上报；上报口抛错只进日志。
  - `src/app/services/wake-adapter.ts:362`（`onShiftUsage` 端口）、`:693`（捕获器）、`:694`（`settleShiftUsage`：round 取 `pipeline.attempts`、pool 取 `plan.worker.pool`、model 信封优先/能力键兜底）、`:746-748`（排干后结算）。
  - **与 E16 RETAINED 相邻的注明**（铁律要求）：`settleShiftUsage` 是**新增的独立结算函数**，与 E16 的 `settleSessionRegistration` / `settleLinkAdvance` 并列，不改它们的任何一行；三者在退出路径上的既有调用次序原样（usage 结算挂在 stdout 排干回调上，不挤占退出回调链）。
- **泵组合根接线**：`src/app/services/dispatch-pump-service.ts:520` —— `onShiftUsage: createUsageLedger({ dataDir, warn }).append`（默认 wake 路径接账；append 内部自吞错误）。

### 交付三：读口 CLI（薄、零模型）

`scripts/stratix-usage.mjs`：
- `list [--date YYYY-MM-DD]`（缺省今天本地日）：一行头 + 每事件一行紧凑 JSON（按 at 升序；打**读回归一后**的键序）；
- `summary [--by model|day] [--date YYYY-MM-DD]`（缺省全量）：一行总计 + 每组一行，`cachedRatio` 固定 4 位小数（float 串会抖，快照没法断言）；
- 全局 `--data-dir`（缺省 `resolveRuntimePaths().dataDir`，与引擎同一份）；退出码 0 / 2（用法错）；聚合复用 core 纯模块（类型剥离直载，不抄第二份逻辑）；源码级断言无网络模块（`tests/stratix-usage-cli.test.ts` 最后一条）。

## 3. 测试（新增 5 套 44 条，全过；未删未 skip 未放宽任何既有断言）

| 套 | 覆盖 |
| --- | --- |
| `src/core/usage/__tests__/usage-extract.test.ts`（18）| openclaw 现场形状 / CC 下划线变体 / 驼峰变体 / 摊平形 / model 兜底链 / 缺失⇒null（含非对象输入）/ 非法值⇒null / cached 非法只省略；聚合总计 / 零除边界 / byModel（占位键 `(` 字典序最先）/ byDay / byPool / 多分组序；天键日界；coerce 正反两面 |
| `src/core/usage/__tests__/usage-envelope-scan.test.ts`（8）| 真机布局全信封 / usage 缺失 / usage=null / 部分键 / **payload 内嵌同名 usage 块不误捕** / 文本里转义引号的 `"model"` 不顶掉顶层 / banner 坏行 / 压缩 JSON 降级 |
| `src/app/__tests__/usage-ledger-node.test.ts`（5）| 原子行落账（一天一文件、按 at 归档、行数断言）/ **append 失败不抛只 warn**（dataDir 被占成文件）/ 坏行跳过 / summarize 复用 + date 过滤 / byPool 占位键 |
| `src/app/__tests__/wake-adapter-usage.test.ts`（5）| 干净退出+信封⇒上报一份（pool/model/round 取现场）/ 无信封不上报 / **上报口抛错只进日志 wake 不受牵连** / `STRATIX_SESSION_REUSE=0` 照采 / 异常退出信封完整照收 |
| `tests/stratix-usage-cli.test.ts`（8）| list 快照 / 缺省今天 0 事件 / summary 总计与 `--by model` `--by day` `--date` 快照 / 用法错 exit 2 / 零 token 红线源码断言 |

## 4. 门禁真实输出（cpu-lock 串行；每条前 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，node -v = v23.11.1）

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `npm run typecheck`（另加 `typecheck:app` / `typecheck:tests`）| **exit 0 ×3** |
| 2 | `npx eslint src/core/usage/usage-extract.ts src/core/usage/usage-envelope-scan.ts src/app/services/usage-ledger-node.ts src/app/services/wake-adapter.ts src/app/services/dispatch-pump-service.ts` | **exit 0**；JSON 证据 `/tmp/l2-usage-eslint.json` = 5 文件 **0 messages**（首跑红 1 条 import/order（`wake-adapter.ts:52`），交换两行修复；tests/、scripts/、`__tests__/` 在 ignorePatterns 内，故不在 lint 清单）|
| 3 | `npx jest src/core/usage src/app/__tests__/usage-ledger-node.test.ts src/app/__tests__/wake-adapter-usage.test.ts tests/stratix-usage-cli.test.ts --runInBand` | **exit 0**，`Tests: 44 passed, 44 total`（4.0s）|
| 4 | `npm run test:arch` | **exit 0**，`Tests: 31 passed, 31 total`（6.7s）—— LAW-2 core 零 IO / LAW-5 契约单一事实源对新增件零违规 |
| 5 | `npx jest --maxWorkers=4`（全量）| **exit 0**，`Test Suites: 1 skipped, 611 passed`；`Tests: 19 skipped, 10421 passed, 0 failed`（74.3s）|
| 6 | `git diff --check` | **exit 0** |

**LAW-5 预检**：21 个新导出名全仓 `grep -w` 扫描，3 个外部命中（`UsageEvent` / `UsageSummary` / `UsageSummaryOptions`）均为 import 引用（`wake-adapter.ts:52`、`usage-ledger-node.ts:28-30`），无第二处独立定义（转发不算漂移，与 L1 报告同口径）。

**worktree 依赖基建**（非本切片内容，报告注明）：worktree 无 node_modules，按既有惯例 `cp -al` 主检出硬链接复制 + `@stratix-rts/task-engine` 软链重指本检出 + `npm run build:task-engine` 重建（dist 指纹 `57a5f036…`）。

## 5. 偏差与取舍（对照 SPEC 逐条）

1. **抽取器的 ctx 扩了两个可选字段**：SPEC 签名 `ctx: { taskId, round, at }`，实际为 `{ taskId, round, at, model?, pool? }`。why：`model` SPEC 写「从班次结果/**配置**读」——配置侧（能力键里的模型）只能从挂接点传进来；`pool` 是 SPEC 聚合读口 `byPool?` 的数据来源，事件上没有池就没法按池聚。两处都可选，SPEC 合同面（返回的 `UsageEvent` 形状）不受影响。
2. **`UsageEvent` 补了可选 `pool?`**：同上，byPool 需要；旧账目行没有该字段照读（coerce tolerant）。
3. **CLI `summary` 加了 `--date` 过滤**：SPEC 只写 `summary [--by model|day]`；全量读是缺省（对账要全量），date 过滤是零成本的子集口，未改任何既有语义。
4. **CLI `list` 缺省 = 今天**（而不是全量）：让缺省读有界（性能纪律：数据不无界）；要全量走 `summary`（聚合输出天然有界）。
5. **cachedTokens 只收 cache read 一族**：`cache_creation_input_tokens` / `cacheWrite` 是缓存**写入**，不进 `cachedTokens`（E14 命中率不能把写入算成命中）；SPEC 未点名这一区分，此处按 E14 语义取窄。
6. **挂接点在 wake-adapter 结算位而不是 task-result**：SPEC 提示「wake-adapter / task-result 一带」；`task-result.ts` 是前端信封类型（无 usage）、MCP complete 入参无 usage（见 §1 表）——usage 唯一存在的位置是 exec stdout 信封，挂接点落在一个挂接就覆盖全部退出路径的结算位。
7. **usage 计量恒开**（不随 `STRATIX_SESSION_REUSE` 开关）：上下文经济域的采集独立于会话决策开关；开关 off 的快照合同（argv 逐字节）不受影响 —— usage 走 stdout 行扫描旁路，不碰 spawn 形态（全量 jest 含既有 off-快照用例全过）。

## 6. 边界遵守

- 未改任何 MCP 工具参数与注册表（无 registry.size 断言牵连）；
- 未碰 `core/goal` / `core/link` / `core/ledger` 文件域（usage 目录独立 `<dataDir>/usage/`）；
- 未删 / 未 skip / 未放宽任何既有测试；改动文件仅 `wake-adapter.ts`（端口+挂接）、`dispatch-pump-service.ts`（一行接线）；
- 零 token 红线：CLI 无模型调用（源码级断言钉住）；落账失败只 warn（单测钉住）。
