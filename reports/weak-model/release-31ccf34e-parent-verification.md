# 31ccf34e 父会话最终真机复核

- 服务健康：`GET /health` commit=`31ccf34ee6479c6d7836e28848e1ea25cd72e0e0`，`taskEngine.fresh=true`，HTTP/WS/SQLite 均 running/initialized。
- 真实任务：`task_1798857980308_1`（OpenClaw gateway / qwen），completed，报告=`release-31ccf34e-direct-usage-smoke.md`。
- 当日 JSONL 同任务新增非 estimate 事件：`inputTokens=129024`、`cachedTokens=214457`、`outputTokens=10783`、`model=qwen4-35b-a3b`。
- `stratix_usage_list`：`total.count=1`、`total_input=129024`、`total_cached=214457`、`total_output=10783`；该任务 `actual_found=true`、`actual_total_tokens=354264`（129024+214457+10783）。
- 历史对照：`task_1798855849887_4` 仍 `actual_found=false`，没有回填或伪造历史实耗。
- 跨副本验收：`stratix_task_discard_delivery(instanceId=wsp_world)` 成功只清理 `task_1798592692124_13` 的 30 个 stranded 残留，回执 `discard_scope=stranded_untracked`、`head_verdict=merged`；world 与 sandbox 的未并回清单均归零，未切换 UI 活跃副本。

本轮合并的实现与父验：

- PR #264 eval_confirm 未知成本回执：定向 14 例，全量 960 套 / 13525 例。
- PR #265 stranded 残留清理：定向 38 例，全量 960 套 / 13530 例。
- PR #266 usage 断点调查：纯报告，离线复现与 357 例基线。
- PR #267 gateway/pull 四段修复：定向 410+5 例，全量 960 套 / 13540 例。
- PR #268 跨副本 discard：定向 120 例，全量 960 套 / 13547 例。
- PR #269 gateway 发版记录：纯报告；真机发现直接派单后续断点并继续修复。
- PR #270 直接派单 terminal 实耗：定向 298+120 例，全量 960 套 / 13553 例。

各代码单均由父会话在 Node 23.11.1 下复核双 typecheck 与全量 Jest 0 失败；worker 所报 gateway、组合根、跨副本与直接首发变异均有被测试杀死的证据。
