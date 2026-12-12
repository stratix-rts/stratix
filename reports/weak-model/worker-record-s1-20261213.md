# WorkerRecord 档案后评估 S1 报告

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797106333341_17/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797106333341_17
```

## 范围与现状

本切片只新增 `src/app/services/worker-record.ts` 的纯函数、纯类型与阈值常量，以及对应单测。模块不做 IO、不落盘、不接事件，不修改 registry 或 `mission_ready` 出口。S2 终态重算钩子、S3 出口、S4 经验加权均未实现。

## 导出面

- 类型：`WorkerRecord`、`WorkerRecordSample`、`WorkerRecordKind`、`WorkerRecordTier`、`WorkerRecordKindStats`、`ComputeWorkerRecordOptions`、`WorkerRecordTierRule`。
- 函数：`computeWorkerRecord(characterId, samples, options?)`、`classifyTaskKind(title, labels?)`。
- 常量：`WORKER_RECORD_WINDOW_LAST_N = 20`、`WORKER_RECORD_MIN_SAMPLES = 5`、`WORKER_RECORD_KINDS`、`WORKER_RECORD_TIER_RULES`、`TASK_KIND_KEYWORDS`。

`WorkerRecordSample` 保留任务信封的 `status` / `failureCode` 作为结构化来源字段；S1 评分直接使用 `firstAttemptPassed` 等已结构化事实，不重新从状态或失败码猜测。

聚合口径：

- 不修改输入数组，按 `endedAt` 倒序只取最近 20 单；`samples` 是截断后的数量。
- `firstPassRate`、分类一次通过率、平均返修轮数和平均持续时间在无分母时均为 0。
- `byKind` 始终包含 bugfix / tests / docs / ui / integration / other 六项。
- `model` 和缺省 `updatedAt` 取窗口最新样本；空窗口均为 `null`。调用方可通过 `options.now` 显式传入聚合时刻，函数自身不读系统时钟。
- 空窗口预置 `stale: true`，非空窗口预置 `false`；是否因时间而过期留给 S2 调用方判定。

## tier 规则表

样本数不足 5 单时直接为 `unproven`；达到 5 单后，按下表从高到低取第一条命中的规则。未达到任何规则时回落 `unproven`。

| tier | firstPassRate 下限 | 最少覆盖类别 | integration 要求 | 越界要求 |
| --- | ---: | ---: | --- | --- |
| advanced | 0.9 | 4 | 必须覆盖 | `outOfScopeCount = 0` |
| standard | 0.8 | 3 | 无 | `outOfScopeCount = 0` |
| simple | 0.8 | 0 | 无 | 允许越界，但越界时最高只能到此档 |

阈值常量的依据是本 SPEC 的**初版口径**：`≥ 0.8` 对应 simple，`≥ 0.9 + 4 类且含 integration` 对应 advanced；standard / simple 的类别门槛为本 SPEC 细化，后续有真实数据再调。`outOfScopeCount > 0 ⇒ 最高 simple` 作为显式封顶规则，因此越界会否决 advanced / standard 上调，但不会把已达一次通过率门槛的样本继续压到 `unproven`。

分类映射只收标题或标签中的明示关键词；标签先于标题检查，英文按完整词匹配，认不出归 `other`，不做模糊推断。映射表集中在 `TASK_KIND_KEYWORDS`。

## 用例钉住的实现点

| 用例 | 钉住的实现点 |
| --- | --- |
| 无样本 | 空窗口为 `unproven` / `stale`，所有率与均值为 0，六类统计齐全，model / updatedAt 为 null |
| 5 单全一次过、零越界、1 类 | 最小样本数含 5；只有一类时为 simple；持续时间平均值与分类统计正确 |
| 恰好 0.8、3 类 | 比较符为 `>=`；standard 门槛为 3 类；返修、超时和各类别通过率分母正确 |
| 恰好 0.9、4 类含 integration | 比较符为 `>=`；advanced 门槛与分类率正确 |
| 4 类不含 integration | advanced 的 integration 硬条件不可省略，只能 standard |
| advanced / standard 候选各有 1 单越界 | 越界计数正确，并封顶 simple |
| 4 单全过 | `samples < 5` 优先于质量与覆盖度，保持 unproven |
| 5 单恰好 4 单一次过、1 类 | 0.8 恰好进入 simple |
| 5 单仅 3 单一次过 | 低于 0.8 不错误上调 |
| 25 个非倒序样本（旧 5 + 新 20） | 按 endedAt 选最近 20，而非取输入前 20；旧样本的越界、超时、模型等不泄漏，输入顺序不变 |
| bugfix / tests / docs / ui / integration / unknown | 五类关键词及 other 兜底；另钉住标签分类和 `prefix` 不误判为 `fix` |
| 显式 now | updatedAt 可由调用方确定，且不改变空样本 stale 预置 |

## 验收命令与退出码

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npx jest src/app/__tests__/worker-record.test.ts --silent` | 0 | 1 suite，20 tests，全过 |
| `npm run typecheck` | 0 | task-engine 构建与 TypeScript 检查通过 |
| `npx jest --silent` | 0 | 690 suites / 11373 tests 通过，1 suite / 19 tests 跳过；Jest 另打印 worker 未优雅退出的清理警告（退出码仍为 0） |
| `npx eslint src/app/services/worker-record.ts` | 0 | 通过（附加检查） |
| `git diff --check` | 0 | 干净 |
