# CLI transport cached token：R1–R4 交付与父复核报告

- 编组：`mission_1798833551798_29`（R3 WIP 收割）；R4 续作：`mission_1798837190554_37`
- 生产/测试 WIP：`task_1798833566736_16`，提交 `0df6a29a6abd531117e92d4ae41c8757a6426001`
- 验证续作：`task_1798837213140_22`
- 合并：`81c44cf6494ac4346f27c4e0c30518c21a1d9046`
- 最终模型：R3/R4 均自报 `newapi/qwen4-35b-a3b`（本地砌墨）；R1 为 dsh，R2 为 GLM/CC
- 一次通过率：未通过（R1/R2 通道失败，R3 墙钟，R4 零新增提交）；父会话最终复核通过

## 失败链与真实产出

1. R1 `task_1798827845003_6`：dsh 前置探针 1310 周/月配额上限，零代码。
2. R2 `task_1798833403631_13`：GLM/CC 前置探针 60 秒墙钟超时，零代码。
3. R3 `task_1798833566736_16`：本地砌墨一小时墙钟超时，留下 6 文件 WIP（生产 3、测试 3），`git diff --check` 通过。
4. R4 `task_1798837213140_22`：续同一 WIP，worker 可见输出报告定向 339/339、双 typecheck 绿、两处有效变异均被杀死；未新增提交，最终按 `zero_change` 失败。该失败不代表 WIP 为空，也不代表测试红。

## 实现复核

父会话逐行审查 `0df6a29a`：

- `TransportUsage.cached?` 只表示缓存命中；缺席时键不存在，不把“没报”写成 0。
- OpenClaw `parseOpenclawExecUsage` 只读 `usage.cacheRead`；非法 cached 不拖丢合法 input/output/total；`cacheWrite` 不参与。
- runtime 既有 `seenUsage` 引用透传，无需改动。
- `task-service.reportRoundUsage` 仅在 `usage.cached !== undefined` 时写 `UsageEvent.cachedTokens`。

改动范围严格为合同的 6 个生产/测试文件，无 eval、费用层或 core 聚合改动。

## R4 门禁证据

审计：`task-artifacts/task_1798837213140_22/delivery.json`。

- 定向：3 套件、339 用例全绿，exit 0。
- `npm run typecheck`：exit 0。
- `npm run typecheck:tests`：exit 0。
- 全量首轮：architecture 套件 worker 被 SIGTERM，不能算绿；G2 自动重跑全量 exit 0（593910ms）。
- worker 自报变异：task-service 去掉 cached 条件展开 → 1 用例红；adapter 把 cacheRead 改成 cacheWrite → 4 用例红；均已恢复。

R4 的 `zero_change` 是相对续作基点 `0df6a29a` 没有新 diff；实际交付是 R3 WIP，故父会话按 `failed_merged` 窄门收割 R3，而未把 R4 当成空交付放行。

## 合并后父会话独立复核

合并点 `81c44cf6`，Node `v23.11.1`：

- 定向：3 套件、339 用例全绿，exit 0（`/tmp/cached-parent-targeted.log`）。
- 双 typecheck：均 exit 0（`/tmp/cached-parent-typecheck*.log`）。
- 全量：959 套件通过、1 跳过；13512 用例通过、16 跳过、0 失败；1 snapshot 通过；661.352s，exit 0（`/tmp/cached-parent-full.log`）。
- `git diff --check` 与写范围检查通过。

结论：cached token 已从 OpenClaw exec 信封贯通 message/error/done，再落入拉取式任务 usage 账本；缺省与 cacheWrite 均不会伪造缓存命中。
