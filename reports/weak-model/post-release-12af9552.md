# 发布后验收：12af9552

- 验收角色：衡镜（`character_1796507649023_1`）
- 当前 CharacterTask：`task_1796520496566_1`（验收时为既有 `running`，不是新建任务）
- 目标实例：`wsp_sandbox`
- 总结：**健康检查、MCP、指定 Jest、TeamPlan 草稿 API 通过；UI 空建档路径 failed。** 扫描步在存在可导入 agent 时禁止 0 勾选继续，故未进入后续四步和 UI TeamPlan 预览；未用建档或伪造事件绕过。

## 1. 运行版本与 MCP

实际请求 `GET http://127.0.0.1:7724/health`，HTTP 200，断言通过：

- `commit` 精确等于 `12af955293f50ba4192b2c684a3f616e54f4a650`。
- `build.taskEngine.fresh=true`，`sourceFingerprint` 与 `distFingerprint` 均为 `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16`。
- 本任务 worktree 的 `git rev-parse HEAD` 也为同一 commit。

实际对 `POST http://127.0.0.1:7724/mcp` 发送 JSON-RPC `tools/list`，HTTP 200；确认下列工具在线：

- `stratix_task_result`
- `stratix_driver_status`
- `stratix_task_wait`

另以只读 `tools/call` 查询 `stratix_driver_status`，`wsp_sandbox` 的活跃 driver 为 `external:xunji`。

## 2. 指定 Jest（真实执行）

```bash
npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/hud/__tests__/team-onboarding.test.ts src/app/__tests__/team-plan-client.test.ts src/app/__tests__/onboarding-host.test.ts --runInBand
```

结果：**4/4 suites passed，62/62 tests passed，0 snapshots，4.626 s**。关键通过项包括：

- `上游给的 retryAfterMs 比本地退避短：直接采纳（不许擅自拉长）`：250ms 直接采用，见 `src/app/__tests__/cli-transport-rate-limit.test.ts:360`。
- `half-open 未结算前严格单路：越过冷却上限也不放第二路`，见 `src/app/__tests__/cli-transport-rate-limit.test.ts:277`。
- `正常预览：生产 UI × client 渲染 API 的分工、DAG、guardrails 与 stopContract，全程零 core 副作用`，见 `src/hud/__tests__/team-onboarding.test.ts:146`。

这里执行的是测试内结构化限流事件，没有制造真实 429，也没有额外消耗模型额度。

## 3. TeamPlan 草稿 API（真实执行）

向 `POST http://127.0.0.1:7724/api/team-plans` 提交：

```json
{
  "goal": "发版验收：首启 TeamPlan 预览与严格熔断",
  "instanceId": "wsp_sandbox",
  "leadCharacterId": "character_1796507649023_1",
  "verificationCommands": [
    "npm run typecheck",
    "npm run typecheck:app",
    "npm run typecheck:tests"
  ]
}
```

POST HTTP 200，得到 `planId=team_plan_1796520661635_1`；随后 `GET /api/team-plans/team_plan_1796520661635_1` HTTP 200，读回与创建响应逐字段一致。断言全部通过：

- `status=draft`，目标与三向 typecheck 命令完全一致。
- lead 为衡镜 / `character_1796507649023_1`，单位为 `unit_character_1796507649023_1`。
- 7 个 `creationSteps` 全部 `executed=false`；`parentMission.missionId=null`。
- 只生成草稿，没有执行创建、拆解、确认或 evaluation start。

完整请求、HTTP 状态、响应和断言见 `reports/shots/post-release-12af9552/api-team-plan.json`。三条 typecheck 是草稿的真实验证合同，本步骤没有把它们冒充为已执行结果。

## 4. Playwright UI：空建档路径 failed

实际采集命令：

```bash
node reports/shots/post-release-12af9552/capture-ui.mjs
```

采集脚本使用 `@playwright/test` 和 `/usr/bin/chromium`，页面为 `http://127.0.0.1:7723`；通过 init script 注入 `window.electronAPI.env.STRATIX_ONBOARDING_FORCE='1'`，读回值为 `1`。脚本以退出码 2 如实标记验收失败，原始记录见 `reports/shots/post-release-12af9552/ui-capture.json`。

真实观察：

1. 强制首启向导成功挂载，扫描完成（13/13），其中 7 个可建档 agent 默认勾选。
2. 逐个取消全部 7 个勾选，页面显示 `勾选导入 0 / 7`，组件 `selectedKinds=[]`。
3. 穿透 `strat-button` Shadow DOM 真实点击“下一步”；仍停留 `scan`，出现错误：`至少勾选一个要导入的 agent（或点「跳过引导」结束）`。
4. 因为无法安全走完五步空建档，未进入 TeamPlan UI，未产生 UI 预览 POST；没有创建角色凑数，也没有注入 `onboarding-complete` 伪造完成。

真实截图（已核对 PNG 尺寸和内容）：

- `reports/shots/post-release-12af9552/onboarding-empty-selection-blocked-1440x900.png`
- `reports/shots/post-release-12af9552/onboarding-empty-selection-blocked-640x900.png`

### 无副作用事实与未覆盖项

API 前至 UI 尝试后的 MCP 快照对比：角色 ID 集合不变（7 → 7）、Mission ID 集合不变（0 → 0）、CharacterTask ID 集合不变（66 → 66）。66 条包含本任务这条既有 running CharacterTask，不能写成历史任务数为 0。

浏览器仅发出 WebSocket `hello`，未观测到 core command；POST Character 为 0、POST Mission 为 0、UI POST TeamPlan 为 0。页面只有既有任务看板的 GET `/api/tasks`，无 page error。

因此可以确认整个 API 草稿与失败 UI 尝试没有新增角色、Mission 或 CharacterTask；**但“UI 预览前后不变、预览阶段零额外 core dispatch”未到达执行点，不宣称通过。** 单元测试中的零 core 副作用结论仅归属于上述已通过的 Jest 用例。

## 5. 父会话最终核对项

本报告不预写本任务 G2 已通过。父会话应在本任务结束后：

1. 调用 `stratix_task_result(task_id='task_1796520496566_1')`，读取真实 G2、verification 与 writeScope 审计。
2. 核对本任务交付只涉及：
   - `reports/weak-model/post-release-12af9552.md`
   - `reports/shots/post-release-12af9552/`
3. 核对普通提交 message 含 `post-release 12af9552`，且 `git diff --check` 通过。
4. 将 UI 空建档阻塞保留为 failed 结论，不把 API/Jest 通过扩大解释为 UI 全链路通过。

全程未改产品代码，未 push/PR/merge/rebase/amend，未重启或停止 Gateway/UI，未创建/删除角色或 Mission，未读写 owner dev 数据。
