# post-release-bfe27bc2 —— 最新 master 发版后真实验证（拾薪 · 实跑验收）

- **任务 id**：`task_1796514910202_1`
- **角色**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **被验证 commit**：`bfe27bc2be6397d047e39569119fed4401f3f2e9`（`Merge pull request #81 from stratix-rts/autopilot/task-239-02-02-focus-r3`）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796514910202_1/worktree`（分支 `autopilot/post-release-bfe27bc2-verify`）
- **本单性质**：**不改业务代码**。只写本报告 + `reports/ui-ab/2026-12-06/post-release-bfe27bc2/` 下的真实浏览器证据。
- **禁止项遵守**：未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写其他 worktree；未写 `.long-run-agent/`；未启停 owner dev 或专用服务；未对任何外部进程发信号；Playwright 只关闭了本脚本自己创建的 browser / context。

---

## 0. Harness / 模型（transcript + env 实证）

| 项 | 值 | 证据 |
|---|---|---|
| Harness | **Claude Code CLI 2.1.337** | `claude --version` → `2.1.337 (Claude Code)`；`CLAUDE_CODE_EXECPATH=/home/hotjp/.local/share/mise/installs/claude/2.1.337/claude` |
| 入口 | `CLAUDE_CODE_ENTRYPOINT=sdk-cli` | env |
| **本会话实际模型** | **`MiniMax-M3.1-Flash`** | ① env `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`；② 本会话 transcript `~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796514910202-1-worktree/b157b407-aaab-48b9-b5e4-37ce69159a28.jsonl` 中 `"model":"MiniMax-M3.1-Flash"` 共 **149** 处，无其它模型值 |
| API 端点 | `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic` | env |
| Session | `CLAUDE_CODE_SESSION_ID=b157b407-aaab-48b9-b5e4-37ce69159a28` | env |
| `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL` / `CLAUDE_CODE_SUBAGENT_MODEL` | `glm-5.3-flash` | env —— 这些是**子代理 / 其它模型档位的兜底映射**，**不是本会话实际使用的模型**；本会话顶层模型是 `MiniMax-M3.1-Flash`（见上） |
| 运行隔离 | 本 worker 自身跑在 `bwrap --unshare-pid ...` 里（`/proc/1` = bwrap 监督进程） | `ps` |

---

## 1. 基线核对（合同第 1 条）

```
$ git rev-parse HEAD
bfe27bc2be6397d047e39569119fed4401f3f2e9
$ git log -1 --oneline
bfe27bc2 Merge pull request #81 from stratix-rts/autopilot/task-239-02-02-focus-r3
```

| PR | 合同点名物 | 实证 |
|---|---|---|
| #80 | `KILL_ESCALATION_DELAY_MS` | `src/app/services/cli-transport/runtime.ts:57` → `export const KILL_ESCALATION_DELAY_MS = 2000;`；`:185` 处实际用于 KILL 兜底计时；`src/app/services/cli-transport/index.ts:113` 对外导出 |
| #81 | `world-focus-navigation.ts` | `src/app/services/world-focus-navigation.ts`（6999 B，存在） |
| #81 | `rts-focus-search.ts` | `src/hud/components/rts-focus-search/rts-focus-search.ts`（13116 B，存在） |

---

## 2. 真实跑过的命令与测试数（合同第 2 条）

| # | 命令 | 真实结果 |
|---|---|---|
| 1 | `npx jest --runInBand src/app/__tests__/task-process-cleanup.test.ts src/app/services/__tests__/world-focus-navigation.test.ts src/app/__tests__/rts-focus-search.test.ts` | **Test Suites: 3 passed, 3 total / Tests: 34 passed, 34 total / 0 failed / 0 skipped**，exit 0（12.5s） |
| 2 | `npx jest --runInBand --verbose <上面 3 个 suite> + src/hud/components/rts-focus-search/rts-focus-search.test.ts` | **Test Suites: 4 passed, 4 total / Tests: 42 passed, 42 total / 0 failed / 0 skipped**，exit 0（11.1s） |
| 3 | `git diff --check` | **exit 0**（无空白错误）；`git diff bfe27bc2 --stat -- src/ packages/ scripts/ e2e-tests/` **为空**（本单未改任何产品代码）；工作树新增项只有合同允许的 2 个路径 |
| 4 | `node reports/ui-ab/2026-12-06/post-release-bfe27bc2/capture.mjs` | 真实 UI 实跑，exit 0（输出见 §4） |
| 5 | `bwrap --version` | `bubblewrap 0.13.1`（本机 `/usr/bin/bwrap` 存在） |

### 2.1 G2 三个 suite 的逐条测试（verbose 实录，**无一 skip**）

**进程回收** `src/app/__tests__/task-process-cleanup.test.ts` —— **9 passed / 0 skipped**，其中 **6 条是真机 bwrap 集成测**（本机有 bwrap，**整块未被 skip**）：

```
✓ 正常 exit 0：CLI 退出后 detached 后代被回收（标记消失 + 端口连不上）      (68 ms)
✓ 非零 exit：同样把 detached 后代收掉（不留监听端口）                      (67 ms)
✓ AbortSignal 取消：detached 后代被回收（不留监听端口）                    (51 ms)
✓ wall-clock 超时：detached 后代被回收（不留监听端口）                    (1009 ms)
✓ 并行两任务 + owner dev 替身：只回收目标任务，另外两个毫发无损            (105 ms)
✓ 结构性事实：ns 内原 CLI 不是 PID 1（init 是 bwrap 监督进程），且 ns inode ≠ 宿主 ns (17 ms)
✓ 取消后边界仍不退出：有界 KILL 兜底被触发，流以 error{aborted} 收尾        (2004 ms)
✓ 超时路径同样有 KILL 兜底（错误码仍是 timeout）                            (2065 ms)
✓ 正常完成：一个信号都不发（finally 里不无差别杀别的进程）                  (2264 ms)
```

**统一焦点** `src/app/services/__tests__/world-focus-navigation.test.ts` —— **19 passed / 0 skipped**（含「跨项目 Agent 严格等待真实 activeInstanceId、project.changed 与新场景一拍」「进入超时拒绝且零焦点、零悬挂定时器」「连续导航作废旧等待，迟到 project.changed 不聚焦旧目标」等）。

**真实搜索** `src/app/__tests__/rts-focus-search.test.ts` —— **6 passed / 0 skipped**（含「真实组件跨项目 Agent 严格按 project.enter → activeInstanceId/project.changed → unit.focus」「主屏重绘不重复订阅：一次 Enter 只导航一次，Esc 仍由搜索结果栈顶消费」）；另加同名的**组件层** suite `src/hud/components/rts-focus-search/rts-focus-search.test.ts` **8 passed / 0 skipped**。

> **结论：真 bwrap 用例全部真实执行、全部通过，没有一条被 skip。**

---

## 3. 真实专用 UI 实跑（第 3 条）

- 访问的是**真实专用 UI**：`http://127.0.0.1:7723/`（后端 `http://127.0.0.1:7724/`），本机 **Chromium `/usr/bin/chromium`** 由 Playwright 驱动。
- **未做**：没有 mock 任何接口；**没有**向 `window.__srfApp` 注入项目 / Agent / 任务；**没有**改 WorldState —— 脚本对 `window.__srfApp` 的唯一使用是 `snapshot()` **只读**。
- 等待真实 `units` / `projectInstances` 出现后才开始操作：`waitForFunction(() => s.units.length > 0 && s.projectInstances.length > 0)`。
- 7723 / 7724 在本 worker 到达前**已在监听**（`ss -ltnp`），本单**没有启停**任何服务。

### 3.1 真实 snapshot（只读，采集于 2026-12-05T23:59:58Z）

| 项 | 真实值 |
|---|---|
| unit 数量 | **7** |
| unit 名称 | 拾薪、执矩、观澜、衡宇、砚青、织云、**衡镜** |
| projectInstances 数量 | **1** |
| projectInstances 标题 | **默认沙盒**（`instanceId=wsp_sandbox`，`projectId=spx_sandbox`，`archived=false`） |
| projects 数量 | **0**（真实世界里没有 project 记录，只有 projectInstance） |
| tasks 数量 | **63** |
| activeInstanceId | **wsp_sandbox** |

### 3.2 1440×900 —— 顶栏统一焦点搜索

| 检查项 | 真实读数 |
|---|---|
| 顶栏 placeholder | **`搜索项目 / Agent / 任务`**（`aria-label` 同值），`input.closest('.hud-topbar')` = true，顶栏存在 |
| 可见性 | `visible=true`，rect `{x:832.64, y:6.09, w:280, h:26.80}`，`display=inline-block`、`visibility=visible`、`opacity=1` |
| **聚焦空查询**（真实 `page.click` 输入框） | `aria-expanded=true`、popover 未隐藏；**结果 1 条**：<br>kind=**项目**，label=**默认沙盒**，meta=`当前项目实例 · 活跃 是 · 在办 1 · 异常 无 · 目录正常 · 可进入` → **结果包含真实默认项目实例** ✅ |
| **输入真实角色名「衡镜」**（在真实 `snapshot().unitNames` 中命中） | **结果 2 条，全部是真实匹配**：<br>① kind=**Agent**，label=**衡镜**，meta=`默认沙盒 · 角色 衡镜 · kimi · idle`<br>② kind=**任务**，label=`# 最新 master bfe27bc2 发版后真实验证任务（不改业务代码）…`（就是本单正在跑的那条真实任务，正文里含「衡镜」三字）<br>→ 无任何伪造 / 占位条目 ✅ |
| **选择该 Agent**（真实点击 `[data-role="focus-search-option"][data-index="0"]`） | `aria-expanded=false` + popover `hidden=true` → **搜索关闭** ✅ |
| activeInstanceId 选择前 → 选择后 | **`wsp_sandbox` → `wsp_sandbox`（未变）** ✅ |
| pageerror | **0**（`pageErrors: []`） |
| 页面 console error | 1 条：`Failed to load resource: the server responded with a status of 404 (Not Found)`（无对应 response 记录，属浏览器侧的资源 404，**不是 JS 运行时异常**；pageerror 计数为 0） |

> unit.focus 的**精确命令顺序**由 `world-focus-navigation.test.ts` / `rts-focus-search.test.ts` 覆盖；本单**不编造命令轨迹**。

### 3.3 640×900 —— 「返回全局」后的窄屏全景

| 检查项 | 真实读数 |
|---|---|
| 「返回全局」按钮 | 既有按钮 `[data-role="return-atlas"]` 存在，`disabled=false`，`title=返回全局地图`，可见标签文本 `/ 返回全局`（`[data-role="return-atlas-label"]` 的 `hidden=false`） |
| 点击前 | `document.documentElement.getAttribute('data-rts-overview')` = **`"false"`**；`.hud-rail-left` 计算样式 `display=flex` |
| 点击后 `data-rts-overview` | **`"true"`** ✅（等待 `=== 'true'` 达成） |
| **左工作栏计算样式** | `.hud-rail-left` → **`display: none`** ✅（`visibility: visible` 但元素被 `display:none` 移出布局；rect 归零 `0×0`） |
| **真实项目标记画布仍可见** | `<canvas>` 存在，rect `{x:0, y:0, w:640, h:900}`，`display=block`、`visibility=visible`、`opacity=1` ✅；截图像素统计：采样 576000 px，**bright 6912 / colored 7012 / 39 个不同色桶** —— 画布不是空白。截图里能直接看到真实的 **`默认沙盒` 项目标记框**（项目概览层）与真实单位精灵（执矩 / 拾薪 / 衡宇 / 观澜 / 织云 / 衡镜） |
| **搜索顶栏保留** | `.hud-topbar` 存在；`[data-role="focus-search-input"]` 存在、`placeholder` 仍为 `搜索项目 / Agent / 任务`、`visible=true`、且仍在 `.hud-topbar` 内 ✅ |
| activeInstanceId | 仍为 `wsp_sandbox`（未退出项目，符合「返回全局只回全景、不退出副本」的既有语义） |

---

## 4. 真实证据文件

| 文件 | 内容 |
|---|---|
| `reports/ui-ab/2026-12-06/post-release-bfe27bc2/live-search.png` | 1440×900 真实截图：顶栏搜索框输入「衡镜」+ 下拉里 2 条真实匹配（Agent 衡镜 / 本单真实任务），画布上是真实的 7 个单位 |
| `reports/ui-ab/2026-12-06/post-release-bfe27bc2/live-overview-narrow.png` | 640×900 真实截图：点击「返回全局」后，左工作栏消失，真实 `默认沙盒` 项目标记画布仍在，顶栏（含搜索框）保留 |
| `reports/ui-ab/2026-12-06/post-release-bfe27bc2/live-narrow-before-overview.png` | 640×900 点击「返回全局」**之前**的对照截图（左工作栏 `display:flex`） |
| `reports/ui-ab/2026-12-06/post-release-bfe27bc2/capture.json` | 机器可读全量读数：真实 URL、viewport、backendHealth、unit/projectInstance/project/task 计数与名称、搜索前后、overview 属性、leftRail display、canvas rect、像素统计、pageerror / consoleError |
| `reports/ui-ab/2026-12-06/post-release-bfe27bc2/capture.mjs` | **实际使用**的捕获脚本（未事后美化；含全部真实读数采集逻辑） |

`capture.json` 中 `backendHealth` 为本次实时读到的 `/health`（**非沿用旧报告**）：

```json
{"status":"ok","mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},
 "commit":"bfe27bc2be6397d047e39569119fed4401f3f2e9",
 "build":{"taskEngine":{"status":"fresh","fresh":true,"sourceFingerprint":"968c7dd…","distFingerprint":"968c7dd…",
 "detail":"dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"}}}
```

> 按合同，**health commit / task-engine fresh 与 MCP 工具在线由父会话核实**；上表只是本 worker 顺带实测的读数，不作为该三项的验收依据。

---

## 5. 两条 UI 实操结论

1. **统一焦点搜索（1440×900）：可用且正确。** 顶栏 placeholder `搜索项目 / Agent / 任务` 可见；空查询只列**真实项目实例**（`默认沙盒`）；输入真实角色名「衡镜」后结果**只含真实匹配**（Agent `衡镜` + 本单真实任务，2 条，无伪造项）；点击该 Agent 后**搜索关闭**、**activeInstanceId 保持 `wsp_sandbox` 不变**、**pageerror = 0**。
2. **窄屏全景（640×900）：符合预期。** 点击**既有**「返回全局」按钮后 `data-rts-overview === 'true'`，**左工作栏计算样式 `display: none`**，**真实 `默认沙盒` 项目标记画布仍在（640×900，非空白）**，**顶栏连同搜索框保留**。

---

## 6. 未做项 / 边界（如实记录）

| 项 | 说明 |
|---|---|
| 未改任何产品代码 | `git diff bfe27bc2 --stat -- src/ packages/ scripts/ e2e-tests/` 为空；本 worktree 只新增本报告与 `reports/ui-ab/2026-12-06/post-release-bfe27bc2/` 下的证据 |
| 未跑全量 Jest | 按合同与性能纪律，只跑合同点名的 3 个 suite（另加 1 个同名组件 suite）；未跑全量 `jest`，未并行跑多个 CPU 密集型任务（`--runInBand`） |
| 未跑 typecheck / lint / build | 本单零产品代码改动，无可检对象 |
| 未启停 owner dev / 专用服务 | 7723 / 7724 在本 worker 到达前已在监听；全程只做只读请求与浏览器交互 |
| 未对外部进程发信号 | 没有 `pkill` / `kill` / `fuser -k`；Playwright 只关闭了脚本自己创建的 browser / context |
| 未 push / PR / merge / rebase / amend | 只在本地分支提交证据 |
| 未验证 MCP 工具在线 | 合同明确由父会话核实；本单未测 `/mcp` |
| 未记录 unit.focus 命令轨迹 | 合同要求不编造；精确顺序由 Jest 覆盖 |
| 唯一 console error | 一条资源 404（`Failed to load resource … 404`），已如实记录在 `capture.json` 的 `consoleErrors`；`pageErrors` 为空数组，pageerror 计数为 0 |

---

## 7. 结果信封

- **任务 id**：`task_1796514910202_1`
- **报告路径**：`reports/weak-model/post-release-bfe27bc2.md`
- **证据路径**：`reports/ui-ab/2026-12-06/post-release-bfe27bc2/`（`live-search.png`、`live-overview-narrow.png`、`live-narrow-before-overview.png`、`capture.json`、`capture.mjs`）
- **测试结果**：G2 三 suite → **3 suites / 34 tests passed / 0 failed / 0 skipped**；加组件 suite → **4 suites / 42 tests passed / 0 failed / 0 skipped**；真 bwrap 6 条集成测**全部真实执行未 skip**；`git diff --check` exit 0
- **UI 结论 1**：顶栏统一焦点搜索在真实专用 UI 上**可用**（真实默认项目实例 + 真实角色匹配 + 选择后搜索关闭 / activeInstanceId 不变 / pageerror=0）
- **UI 结论 2**：640×900 点「返回全局」后 **`data-rts-overview='true'` + 左工作栏 `display:none` + 真实项目标记画布仍可见 + 顶栏搜索保留**
