# task_224 执行报告（S2a · R2 返修 · OpenClaw 通道 · 验潮）

**任务**：task_224 · S2a 返修（R2）。只做两件事：① `project-overview-wiring.test.ts` 的 6 条源码接线断言改认唯一写口 `setProjectOverviewVisible`，并追加 1 条「写口落到层的 `setVisible`」；② 补全 3 处陈旧注释。不碰任何生产逻辑。

**结论一句话**：验收通过。合同四条验收命令按顺序真实运行全绿（Jest 16 套 / 177 条全过，上一轮红的那条已绿；三段 typecheck 0 错；eslint 0 输出；`git diff --check` 干净）。改动 = 3 个文件、+10 −9 行，其中生产行为改动 0 行（两个源码文件合计只动 3 行注释）。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796653382769_10/worktree` |
| 分支 | `autopilot/mission-224-s2a-camera-viewmode-r2` |
| 基线（开工时 `git log --oneline -3`） | 最上面一条 `ba64cdd6 feat(task_224): S2a …`，与合同一致；`git status --short` 为空 |
| 模型标识 | `newapi/glm-5.4`（来源：OpenClaw runtime context 的 Current model identity；shell 环境变量里读不到 —— `env` 里名字含 MODEL 的变量 0 个） |
| 开工时间（真实 `date -u`） | `2026-12-07T14:23:09Z` |
| 最后一遍门禁结束 | `2026-12-07T14:27:09Z`（见第三节）；本报告写在这之后、提交之前 |
| 没做的事 | 不 push、不开 PR、不 merge、不 rebase、不 amend；没跑全量 Jest（合同规定由父会话负责）；**真机 / 浏览器没有看**（第五节第 1 点） |

---

## 二、改了什么（行号为终树行号）

### A. `src/world/__tests__/project-overview-wiring.test.ts`（+7 −6）

用例「顶栏与 ESC 的公共全景路径显示标记；细节镜头路径隐藏」（31–39 行）：只把期望子串里的 `this.projectOverviewLayer.setVisible(` 换成 `this.setProjectOverviewVisible(`，true / false 各保持原值。38 行是追加的那一条。

| 行 | 方法签名 | 改后的期望子串 |
|---|---|---|
| 32 | `private cameraHome(durationMs: number): void {` | `this.setProjectOverviewVisible(true)` |
| 33 | `private cameraHomeNow(): void {` | `this.setProjectOverviewVisible(true)` |
| 34 | `private tweenCameraTo(` | `this.setProjectOverviewVisible(false)` |
| 35 | `syncCameraCenter(x: number, y: number): void {` | `this.setProjectOverviewVisible(false)` |
| 36 | `private applyPanDelta(dx: number, dy: number): void {` | `this.setProjectOverviewVisible(false)` |
| 37 | `private frameFirstTaskRegion(` | `this.setProjectOverviewVisible(false)` |
| 38（追加） | `private setProjectOverviewVisible(visible: boolean): void {` | `this.projectOverviewLayer.setVisible(visible)` |

该文件其余一字未动：另外 3 条用例不在 diff 里；特别是 43 行那条正则断言 `not.toMatch(/this\.view|camera|tween|overviewPose/)` 原样。追加的那条没有配注释行（写范围是「只动点名的断言与追加的那一条」）。

### B. 陈旧注释（+3 −3，纯注释）

| 文件:行 | 改动 |
|---|---|
| `src/app/services/remote-store/remote-store.ts:32` | `…：unit.position / camera.overview）与上行白名单` → 枚举里加 ` / camera.exit-overview` |
| `src/app/services/remote-store/remote-store.ts:373` | `（unit.position / camera.overview）→ 喂回本地 core 总线` → 枚举里加 ` / camera.exit-overview` |
| `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:228` | ``（`unit.position` / `camera.overview`）广播给`` → 枚举里加 `` / `camera.exit-overview` `` |

枚举对着真实白名单核对过：`src/stratix-gateway/api/websocket/world-sync/protocol.ts` 的 `PUSHABLE_WORLD_EVENT_TYPES` 恰好是 `unit.position` / `camera.overview` / `camera.exit-overview` 三项。定位用的是 `grep -n "camera.overview" <文件>`，命中就是这 3 行。

### 这组断言不是空转的证据（只读脚本，放 `/tmp`，逐字复制测试里的 `method()`）

- 6 个方法体：对新子串成立 **6/6**，对旧子串成立 **0/6**。
- 写口方法体（`BattlefieldScene.ts:751`）含 `this.projectOverviewLayer.setVisible(visible)` ✅。
- 场景里 `this.setProjectOverviewVisible(true|false);` 调用点 9 处（上一轮 8 处替换 + `syncCameraExitOverview` 1 处，本轮未动）；`projectOverviewLayer.setVisible(` 全文件 1 处（752 行，写口内）。

---

## 三、验证命令的真实输出摘要（全部真实运行；时间取自真实 `date -u`）

### 改动前的基线（`2026-12-07T14:23:52Z` – `14:23:54Z`，动文件之前）

`npx jest src/world/__tests__/project-overview-wiring.test.ts --runInBand` → **退出码 1**，`Tests: 1 failed, 3 passed, 4 total`。红的正是 32 行：期望 `this.projectOverviewLayer.setVisible(true)`，实际方法体里是 `this.setProjectOverviewVisible(true);`。

### 合同四条 · 严格按顺序的一遍（以这一遍为准；`14:26:29Z` – `14:27:09Z`，`.ts` 定稿的树上，一次 shell 调用里顺序执行）

| # | 命令 | 退出码 | 摘要 | 起止（UTC） |
|---|---|---|---|---|
| 1 | `npx jest src/core/__tests__/camera-overview-runtime.test.ts src/world/__tests__/camera-overview.test.ts src/world/__tests__/project-overview-wiring.test.ts src/world/scenes src/stratix-gateway/api/websocket/world-sync src/app/services/remote-store src/architecture --runInBand` | **0** | `Test Suites: 16 passed, 16 total` · `Tests: 177 passed, 177 total` · `Snapshots: 0 total` · `Time: 6.561 s, estimated 10 s`；PASS 16 / FAIL 0；wiring 套件 4/4 ✓（含上一轮红的那条） | 14:26:29Z – 14:26:36Z |
| 2 | `npm run typecheck` | **0** | `error TS` 0 行 | 14:26:36Z – 14:26:43Z |
| 2 | `npm run typecheck:app` | **0** | `error TS` 0 行 | 14:26:43Z – 14:26:54Z |
| 2 | `npm run typecheck:tests` | **0** | `error TS` 0 行；task-engine dist fingerprint `96c09f5c…` files=9（与上一轮报告里的相同） | 14:26:54Z – 14:27:06Z |
| 3 | `npx eslint --max-warnings 0 src/app/services/remote-store/remote-store.ts src/stratix-gateway/api/websocket/world-sync/endpoint.ts` | **0** | 输出 0 行 | 14:27:06Z – 14:27:09Z |
| 4 | `git diff --check` | **0** | 无输出 | 14:27:09Z |

### 更早的一遍（同一份 `.ts` 改动；`14:24:40Z` – `14:25:54Z`）

结果与上表一致：Jest 退出码 0（`16 passed` / `177 passed`，`Time: 9.751 s`，14:24:40Z – 14:24:51Z）；三段 typecheck 0 / 0 / 0（14:25:10Z – 14:25:39Z）；eslint 退出码 0、0 行（14:25:51Z – 14:25:54Z）；`git diff --check` 退出码 0（14:25:51Z）。**这一遍的第 3、4 条是放在同一个工具调用里并行发出的**，不算严格「按顺序」—— 所以上面才再跑一遍严格顺序的。两遍之间没有再改任何文件（中间只有只读命令）。

三个 `.ts` 文件在严格顺序那遍之后的 sha256（提交前会再比对一次）：

```
c1c35008379304939e29cc716c32fea512cb2076a59e2cd1c32c1589688ca16b  src/world/__tests__/project-overview-wiring.test.ts
416783a59903ab264087dcb19a568d56b35ac251825897da4c9e4b1c67fa7109  src/app/services/remote-store/remote-store.ts
b3113530d6b9eb579bd2768a34f272676ca75349f151d57ad21d35d6008464f6  src/stratix-gateway/api/websocket/world-sync/endpoint.ts
```

---

## 四、写范围核对

- 门禁跑完后 `git status --short` 只有 3 行：`remote-store.ts`、`endpoint.ts`、`project-overview-wiring.test.ts`；进 commit 的是这 3 个 + 本报告。
- `git diff --numstat`：`2 2` / `1 1` / `7 6` ⇒ 合计 +10 −9。源码文件（非测试）只动 3 行，全是注释行。
- 禁区零 diff（`git diff --quiet` 通过）：`packages/task-engine/**`、`src/hud/**`、`src/world/objects/**`、`src/world/camera/**`；`src/world/scenes/BattlefieldScene.ts` 也没有 diff。
- 依赖与 lockfile 零改动（`package.json` / `package-lock.json` / `packages/task-engine/package.json` 都不在 status 里）。
- `reports/weak-model/task_224_s2a.md` 未改（不在 status 里）。
- 没有出现 `chore(stratix): WIP` 提交：门禁跑完后 `git log --oneline -1` 仍是 `ba64cdd6`，git dir 里没有 `index.lock`。

---

## 五、如实说明 / 未验证项

1. **真机没有看。** 本轮没有生产行为改动（源码只动 3 行注释），界面上没有可看的变化；没有起 dev server、没有跑 `npm run build`、没有开浏览器。合同四条里也不含这些。
2. **追加断言的落点是我定的**：合同只写「在该用例里追加一条」，我放在第 6 条之后、`});` 之前（38 行）。
3. **Jest 日志里有 25 行 `console.warn`**，全部来自 remote-store 测试经缺省 logger 打的 `[remote-store] …`（`remote-store.ts:212`）。与本轮改动无关（该文件只改了 2 行注释），不是失败。
4. **行宽**：`endpoint.ts:228` 由 73 字符变成 98 字符，成为该文件最长的一行（原最长 95）；`remote-store.ts` 两行是 107 / 103 字符（该文件原有最长 126）；测试 38 行 139 字符。本仓 ESLint 配置里没有 `max-len` / prettier 规则（在 `.eslintrc.cjs` / `tsconfig.eslint.json` / `package.json` 里 grep `max-len|prettier|printWidth` 无命中），eslint 0 输出。没有折行是为了让 diff 严格是「三处各一行」。要折行说一声，撤回成本 = 每处多改一行。
5. **全量 Jest 没跑**（合同：父会话负责）。
6. 本报告写在提交之前，写不进自己的 commit hash；提交以 `git log --oneline -2` 与 `git status --short` 为准。
