# W8 · 真机门禁例行化（真机四项冒烟 + --full 档）交付报告

> 日期：2026-12-11　分支：`sac/w8-smoke-full`（不切分支不 push 不 merge）　合同：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/W8-smoke-full.md`

## 结论

**完成。** R3-09 的真机四项实测（reports/sac/R3-09-real-machine.md）例行化为 `scripts/sac-smoke-full.mjs`：tools/list 工具面 → 入队测试任务 → claim（driver-fallback）签发断言 → complete 带令牌交付 + 评审工件清理，四项任一红或清理红即退出码 1；`sac-release.mjs` 新增 `--full` 档接线，真机四项红 ⇒ 冒烟红 / 发版失败走既有自动回滚。测试 68 条全绿（smoke-full 28 + release 接线 40）。**真机验收两轮：首轮红抓出两个真问题（complete 缺 driver、在办清场用错 cancel），修复后重跑 4/4 绿 + 清理干净。** 五条门禁真实跑全绿（全量 jest 10741 通过 / 19 skip，1 个已知计时偶发重跑绿）。

## 交付了什么

### 1. `scripts/sac-smoke-full.mjs`（合同交付 1）

零依赖（只用 node 内置模块），不握手直接 tools/call（与 sac-doctor 同款，真机端点实证可用）。纯函数全部 export 供用例直测，编排 `main()` 只在直接执行时跑。

- **a. 工具面**：`tools/list` 计数 ≥ 40 且 worker 四拍（enqueue/claim/heartbeat/complete）+ goal 三工具全部在线；门槛值与 `scripts/sac-doctor.mjs` 第 5 项同源（注释互指，改一处必改另一处）。
- **b. 入队**：轻量 docs 测试任务（P0、echo 验收命令），prompt 里写明「这不是真实工作、会被冒烟脚本秒认领秒交付」——万一是真人/真 agent 抢先认领，指导它立即 `stratix_task_fail` 归还。
- **c. 认领 + 签发断言**：先 `claim:false` 看池首（安全阀，见偏差 §3），再 `claim:true` 真认领；断言回执 identity=driver-fallback、task_id 对上、scope_token 是 st_ 前缀凭据、claim_epoch ≥ 1、隔离 worktree 三件（path/branch/baseCommit）齐且分支名带任务 id、租约在未来。
- **d. 交付 + 清理**：`stratix_task_complete` 带 driver + worker_id + claim_epoch + scope_token（身份五件），断言 completed/delivered；随后轮询 task_list 找交付派生的评审任务（goalTitle 指纹「评审：对任务 <id>」，30s 窗口 2.5s 步长）→ 取消 → 状态回读。
- **清场纪律**：回执说了不算，状态读口说了算（取消后必回读）；报告落 `reports/sac/runs/smoke-full-<ts>.md`（`--out` 可指），退出码 0/1/2（绿/红/用法错）。
- 参数：`--mcp-url` / `--driver` / `--worker-id` / `--out` / `--timeout-ms` / `--review-wait-ms` / `-h`；环境变量 `STRATIX_MCP_URL` / `SAC_SMOKE_FULL_TIMEOUT`。

### 2. `sac-release.mjs` 接线 `--full`（合同交付 2）

- `smoke --full`：轻量三项冒烟绿之后子进程跑 sac-smoke-full（环境原样继承，`STRATIX_MCP_URL` 直达端点）；红 ⇒ 冒烟退出码 1。轻量红 ⇒ 四项门禁整体跳过（服务不可用时没有可测的端点），报告如实注明「跳过」。
- `release --full`：轻量冒烟绿后跑四项，红 ⇒ 发版失败走既有自动回滚（回滚救场永远是轻量档，不受 --full 影响）；绿 ⇒ verdict 带「含真机四项」。
- 报告渲染：`--full` 档在冒烟门禁节后插「真机四项冒烟（--full）」一节（判定 / 子进程退出码与耗时 / sac-smoke-full 自己的报告路径 / 输出尾部代码块），后续节号顺延；**无 `--full` 时报告逐字节不变**（动态节号实现，既有用例原样通过）。
- 配置：`SAC_RELEASE_SMOKE_FULL_SCRIPT` / `SAC_RELEASE_SMOKE_FULL_TIMEOUT`（缺省同目录 sac-smoke-full.mjs / 300s）；`parseSmokeFullOutput` 从子进程 stdout 抓「报告已写到」行给发版报告指路。

### 3. 测试（合同交付 3）

| 文件 | 覆盖 |
|------|------|
| `tests/sac-smoke-full.test.ts`（28 条） | 纯函数 ×6（buildEnqueue/Claim/Complete/CancelArgs 逐字段、judgeToolSurface、judgeClaimReceipt、judgeCompleteReceipt、findReviewTask、judgeCleanup、judgeOverall、renderReport、maskToken）+ 编排 ×12：绿色路径四步请求形状逐字段核对（10 个请求的完整序列与入参）、工具面红、连接拒绝、池首安全阀、竞态误领 fail 归还、签发断言红 fail 受控停止、交付红、评审取消失败清理红、`--driver`/`--worker-id` 覆盖、评审在第 2 页翻页、用法错 rc 2 |
| `tests/sac-release.test.ts`（+12 条 = 40） | `parseSmokeFullOutput` 纯函数 ×2 + `--full` 接线编排 ×5：smoke --full 绿（独立子进程 mock MCP 端点喂真 sac-smoke-full.mjs，报告节号 / 指路行 / stdout 尾部全断言）、smoke --full 红（死端口）、smoke --full 轻量红跳过（marker 文件证明冒烟子进程根本没跑）、release --full 红 ⇒ 自动回滚、release --full 绿 |

接线测试的 mock 策略：sac-release 内部 spawnSync 会饿死 jest 同进程 http mock（E13 教训），绿路径用**独立子进程 mock MCP server**（异步 spawn、打印 PORT= 行、全绿四拍夹具）；红/跳过/回滚路径用**替身探针脚本**（打印「报告已写到 …」+ 指定退出码 / 触碰 marker 证明跑没跑）。

## 与 SPEC 的偏差与取舍

1. **「allowedPaths 空」落地为独占 scratch 前缀**：入队校验拒绝空 `delivery.allowedPaths`（invalid_arguments：必须非空数组），合同字面不可行。取独占前缀 `docs/sac-smoke-full-scratch` 等价实现「不占真实写面、零真实文件」的意图；FOOTNOTES 里写明。
2. **complete/fail 显式带 driver（真机首轮抓出的真问题）**：schema 缺省用「当前 MCP 端点身份」作 driver；活机由巡检（external:xunji）编排时，complete 不带 driver ⇒ `driver_not_active`。claim 带了 driver 而 complete 没带（R3-09 当时端点身份恰好就是活跃 driver，没暴露）。修复：buildCompleteArgs 加 driver，与 claim 同一份身份。
3. **在办清场走 `stratix_task_fail` 而非 cancel（真机首轮抓出的真问题）**：`stratix_task_cancel` 只认 queued（在办任务没有执行现场 ⇒ `task_not_cancellable`）。认领后的受控停止（签发断言红 / 交付被拒）改为 fail 原路报败（reason_code=other + 身份五件 + 终态回读）；排队残余（peek 失败 / claim 被拒 / 池首安全阀）仍走 cancel。
4. **合同外安全设计**（四项都要碰真池子，防误伤是底线）：
   - **池首安全阀**：认领前 `claim:false` 看池首，池首不是冒烟任务就拒绝认领（绝不消费真实任务），取消自己的测试任务并报红，提示「请在池子空闲时再跑 --full」；
   - **竞态误领归还**：peek 与 claim 之间被抢 ⇒ 立即对误领任务 `stratix_task_fail` 原路归还（reason=other，注明未做任何工作），冒烟作废报红；
   - **评审工件跑完即清**：complete 触发引擎 fire-and-forget 派生 kind=review 评审任务（R3-09 实测 ~18s 入池），脚本轮询到即取消；窗口内没出现不算红、如实注明（可能被容量/幂等扫描拒了）；
   - **误领/冒烟 prompt 自防**：prompt 写明误领处置指导，真人抢领也能照做。
5. **隔离 worktree 不删**：认领建出的引擎托管工作区归引擎交付门禁管（交付后按既有 retain/归档语义收尾），脚本不删，FOOTNOTES 注明。
6. **评审任务轮询窗口 30s**：R3-09 实测 ~18s 入池，留余量；可 `--review-wait-ms` 调。

## 真机验收（活机 `http://127.0.0.1:7724/mcp`，两轮全程留档）

| 轮 | 结果 | 记录 |
|----|------|------|
| 首轮 | ❌ 3/4（a/b/c 绿，d 红） | `reports/sac/runs/smoke-full-w8-accept.md`：complete 被拒 `driver_not_active`（external:mcp ≠ 活跃 external:xunji）—— 偏差 §2；受控停止 cancel 被拒 `task_not_cancellable` —— 偏差 §3 |
| 首轮清场 | 手工收尾 | 滞留任务 `task_1796998807560_1`（running）经重新 claim 拿新凭据 → `stratix_task_fail`（reason=other，注明未做任何工作）→ 回读 failed 终态；池子回空 |
| 重跑 | ✅ **4/4 绿 + 清理干净**，退出码 0 | `reports/sac/runs/smoke-full-w8-accept2.md`：49 工具；task_1796998933016_4 认领签发全 ✓（token st_SOA…BxP4、epoch 1、worktree 已建）→ completed/delivered；评审任务 task_1796998935147_7 真出现并被取消（派生链路首次全链实证） |

## 门禁（真实跑，cpu-lock 串行，Node 23.11.1）

| # | 门禁 | 结果 |
|---|------|------|
| 1 | `npm run typecheck` | ✅ exit 0 |
| 2 | `npm run typecheck:app` | ✅ exit 0 |
| 3 | `npm run typecheck:tests` | ✅ exit 0 |
| 4 | `npx eslint scripts/sac-smoke-full.mjs scripts/sac-release.mjs` + 定向 jest | eslint：**scripts/ 整目录在 ignorePatterns 里，两个文件被忽略空转，0 errors**（如实记录，与 memory「ESLint 验收命令别列测试文件」同源纪律）；定向 jest `tests/sac-smoke-full.test.ts + tests/sac-release.test.ts + src/architecture --maxWorkers=1` ✅ 99/99 |
| 5 | 全量 `npx jest --maxWorkers=4` + `git diff --check origin/master..HEAD` | jest ✅ **10741 通过 / 19 skip / 1 失败**——失败为 SessionRuntime 计时偶发（memory 已知毫秒精度问题，与本切片无关的存量用例），单独重跑 72/72 绿；diff --check ✅ 无空白错误 |

## 已知尾巴

- **A1** 心跳没有专测：四拍里的 heartbeat 在 a 项只做「在线」断言，30s 内的冒烟任务不需要续租（认领→交付全程秒级）；租约过期的重认领路径归引擎测试管，本脚本不覆盖。
- **A2** `--full` 档的耗时未压：真机全链（认领建 worktree + 交付过门禁）约 12s，release --full 的 300s 子进程超时够用；若未来交付门禁变慢，调 `SAC_RELEASE_SMOKE_FULL_TIMEOUT`。
- **A3** sac-doctor 第 5 项与本脚本 a 项是同一份合同值但两处常量（doctor 顶层 import src 的 .ts 模块不能被本脚本 import），注释互指防漂移；后续若加工具，两处要一起改。
- **A4** 首轮验收的失败报告（smoke-full-w8-accept.md）保留在 runs/ 留档 —— 它本身就是「门禁真实可失败」的证据。

## 提交清单

| 提交 | 内容 |
|------|------|
| `feat(sac): W8 真机四项冒烟脚本 sac-smoke-full —— 四拍链路例行化 + 池首安全阀 + 评审清理` | scripts/sac-smoke-full.mjs + tests/sac-smoke-full.test.ts |
| `feat(sac): sac-release 接线 --full 档 —— 真机四项红即发版失败走自动回滚` | scripts/sac-release.mjs + tests/sac-release.test.ts |
| `docs(sac): W8 报告 —— 交付清单 / 六条偏差取舍 / 真机验收两轮 / 五条门禁证据` | reports/sac/W8-smoke-full.md |
