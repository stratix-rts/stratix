# 轮询风暴修复收尾审计（2026-12-14）

## 开工坐标与 carry 实录

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797256687875_44/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797256687875_44
```

- 开工时 `git status --short` 为空。
- carry 锚点：`97b1e8ce carry(polling-storm): task_1797165754807_6 WIP（404即停+退避+渲染收窄+session-panel e2e）`，提交时间 2026-12-14 21:58:44 +0800。
- 7 个指定文件均从旧工作区只读复制，未写旧工作区。
- **基线差异实录**：当前基线 `4287d188` 已包含 `6e08b773 fix: seed session polling failure handling (task_1797165754807_6)`，且 e2e 三件套已被跟踪。因此复制后实际只有 `src/hud/panels/session-panel.ts` 与 `src/hud/__tests__/session-panel.test.ts` 为 M，并非任务快照预估的 4 M + 3 ??；其余 5 个文件与当前基线逐字节相同。

## 定案口径

1. **404 即停**：会话历史轮询收到 404 后，永久停止该会话轮询，不重试、不静默重启。
2. **指数退避**：失败重试间隔从 1s 指数增长，60s 封顶。
3. **渲染收窄**：`src/hud/panels/session-panel.ts` 只重渲染受影响子树，不做整面板重建。

## 逐文件审计

### `src/app/services/session-history/session-history.ts`

- `SESSION_HISTORY_INITIAL_BACKOFF_MS = 1_000`、`SESSION_HISTORY_MAX_BACKOFF_MS = 60_000`；`sessionHistoryBackoffMs()` 按 `1s * 2^(n-1)` 计算并以 60s 封顶。**实现点 ↔ 定案② ↔ 符合**。
- `loadSessionEvents` 对 HTTP 404 写入该 `sessionId` 的 `unavailable` 状态，后续请求在 fetch 前直接拒绝；该错误进入 `catch` 后也直接抛出，不转为普通失败重试。**实现点 ↔ 定案① ↔ 符合**。
- 面板对 `code === 'unavailable'` 不显示重试钮，读取口自身也没有定时器或静默重建逻辑，构成完整的 404 停止链路。**实现点 ↔ 定案① ↔ 符合**。
- 普通 HTTP/读取失败按会话记录连续失败次数与 `retryAt`，退避窗口内不发 fetch；成功会清除失败状态。连续失败达到可配置上限（默认 8 次）后熔断为 unavailable，这是既有 WIP 的额外保护，不改变 1s～60s 退避曲线。**实现点 ↔ 定案② ↔ 符合**。

### `src/app/__tests__/session-history.test.ts`

- 「404 → 会话标记 unavailable，之后不再发请求」连续调用两次并断言 fetch 仅 1 次。**测试点 ↔ 定案① ↔ 符合**。
- 「连续失败按 1s → 2s 退避」使用注入时钟验证退避期间无额外请求；「退避曲线指数增长到 60s 封顶」覆盖 1、2、4、8、16、32、60、60、60 秒；另有成功清零状态测试。**测试点 ↔ 定案② ↔ 符合**。
- carry 时此文件与当前基线相同，无需修正。

### `src/hud/panels/session-panel.ts`

- carry 版已有 filters / rows / drawer 三个独立 slot 与签名判断，历史读取结束只更新 drawer slot。**实现点 ↔ 定案③ ↔ 符合**。
- **偏差（需修正）**：旧文件基于旧基线，原样 carry 会删除后续已经合入的 ReadingColumn 阅读列、窄屏折叠与退订、抽屉层级、折叠按钮可访问性、翻页时保留已读内容等能力；这些删除与轮询修复无关。
- **修正**：从 carry 的父提交 `4287d188` 恢复本文件。恢复版仍保留三项修复：三 slot 分区、rows/drawer 签名、只有签名变化才替换对应子树；同时保留后续功能，不让旧 WIP 回退当前视觉与交互能力。**修正后 ↔ 定案③ ↔ 符合**。

### `src/hud/__tests__/session-panel.test.ts`

- 当前基线测试包含「unavailable → 不再提供会重复打 404 的重试钮」以及「200 条真实量级会话下，fetch 落地只替换抽屉，列表与筛选 DOM 保持不动」。**测试点 ↔ 定案①③ ↔ 符合**。
- **偏差（需修正）**：carry 版把阅读列窗口化下的数据完整性断言改回「DOM 恰好 50/100 条」，与当前 ReadingColumn 渲染事实不符，属于为适配旧实现改测试语义。
- **修正**：从 `4287d188` 恢复本文件，保留窗口化断言和渲染收窄回归测试；未删测试、未弱化定案语义。**修正后 ↔ 定案①③ ↔ 符合**。

### `tests/e2e/playwright.session-panel.config.ts`

- 仅匹配 `session-panel.spec.ts`，单 worker、无重试；webServer 使用独立 Vite 配置，`reuseExistingServer: false`，输出目录在系统临时目录。**用途/隔离 ↔ 渲染收窄真实浏览器回归 ↔ 符合**。
- 基址为 `http://127.0.0.1:7828`，Chromium 可用 `SESSION_PANEL_CHROMIUM` 覆盖，默认 `/usr/bin/chromium`。**配置隔离 ↔ 不碰 dev 实例 ↔ 符合**。

### `tests/e2e/vite.session-panel.config.ts`

- 独立端口 `7828`、`strictPort: true`、`host: 127.0.0.1`，并清空代理；缓存目录在系统临时目录。**配置隔离 ↔ 不碰 dev 实例、不依赖后端 ↔ 符合**。

### `tests/e2e/session-panel.spec.ts`

- 构造 200 条会话，重复 12 轮「展开 → 历史 Promise 落地 → 收起」，断言 filters 与 rows 的 DOM 节点身份不变、历史状态与正文完成更新，并采集每轮落地耗时（阈值 50ms）。**测试点 ↔ 定案③ ↔ 符合**。
- 测试通过 Playwright route 提供独立 HTML，不连接 dev 后端；用途是真实浏览器性能/节点保持回归，不是像素截图或视觉评审。**配置用途 ↔ 隔离要求 ↔ 符合**。
- 配置加载实测：`npx playwright test --config tests/e2e/playwright.session-panel.config.ts --list` 退出码 0，枚举到 1 个文件中的 1 条用例（`SESSION_PANEL_E2E_LIST_EXIT=0`）；此步未启动 WebServer 或浏览器。

## 修正结果

仅修正 carry 引入的两处跨基线回退：恢复 `src/hud/panels/session-panel.ts` 与 `src/hud/__tests__/session-panel.test.ts` 到当前基线版本。三项 owner 定案的实现与测试原本已在当前基线中，故不需要另写一套重复实现。

## 门禁证据

### 1. TypeScript 类型检查

```text
命令：npm run typecheck
退出码：0
结果：task-engine 构建成功，tsc --noEmit 0 错；TYPECHECK_EXIT=0。
```

### 2. 定向 Jest

```text
命令：npx jest src/app/__tests__/session-history.test.ts src/hud/__tests__/session-panel.test.ts --silent --maxWorkers=1
退出码：0
计数：Test Suites 2 passed / 2 total；Tests 72 passed / 72 total；Snapshots 0。
结果：TARGETED_JEST_EXIT=0，一次通过。
```

### 3. 全量 Jest

待执行后补齐；不在未运行前预写通过结论。
