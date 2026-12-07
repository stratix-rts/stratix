# task_224 执行报告（S2b · OpenClaw 通道 · 验潮）

**任务**：task_224 · S2b —— 顶栏品牌位双态（战场态「/ 返回全局」⇄ 总览态「/ 返回战场」）+ 视图态读屏播报。端口契约在 HUD、实现在组合根，HUD 不直接依赖 core/bus。

**结论一句话**：合同 A–F 全部落地（7 个源码文件 + 3 个测试文件 + 本报告，一个 commit）；四条验收命令在终态代码上按顺序真实跑完**全绿**（Jest 11 套 / 204 条、三段 typecheck `error TS` 0 / 0 / 0、ESLint 0 行、`git diff --check` 无输出）。**有 1 处与合同字面不一致、需要父会话过目**：端口的世界事件订阅**不随退订摘掉**（合同 B 写的是「退订闭包要同时退掉世界事件订阅」）—— 按字面做会让主屏不在场（设置屏 / 角色屏开着）期间的翻转永久丢失，回到主屏后品牌位停在旧态。原因、证据、撤回成本见第三节 #1。其余自裁都在第四节。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量里**没有**任何模型标识（`printenv` 的键名里没有含 model 的）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796660034590_3/worktree` |
| 分支 | `autopilot/mission-224-s2b-brand-dual-state-r2`（Stratix 已建，未 `checkout -b`） |
| 基线 HEAD（开工时） | `0ebe9554`（= `origin/master`；S2a 的 `camera.viewmode` / `camera.exit-overview` 已在其中） |
| 开工时间（UTC） | `2026-12-07T16:14:01Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测，第一条命令） |
| 本报告写定时间（UTC） | `2026-12-07T16:44:31Z`（同上；四条验收命令与加跑都跑完、暂存并做完提交前复核之后、`git commit` 之前） |
| 工具链 | 全部命令经 `mise exec --` 跑在仓库钉住的 **Node 23.11.1** 上（`.nvmrc` / `.mise.toml`）。shell 默认的 `node` 是 OpenClaw 自带的 v24.22.1，**没有**用它跑任何一条验收命令 |
| 开发期自修 | **0 次**。产品代码没有为过测试改过一次；三个测试文件首跑即绿（16:32:14Z – 16:32:20Z，`3 passed / 82 passed`） |
| 施工期间的 Stratix WIP 提交 | **没有**：暂存之后 `git log --oneline -1` 仍是 `0ebe9554`（见文末「提交前复核」） |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有合同内 10 个 `.ts`（7 改 3 新）+ 本报告 1 个新增） |
| 既有断言改动 | **0 条**。`main-screen.test.ts` 的 diff 是 `+300 −0` |
| `src/hud/__tests__/main-screen-world-sync-status.test.ts`、`src/app/__tests__/v34-main-entry-buttons.test.ts` | 一字未动（合同说「默认不动」）；两条都照常全绿 |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…` files=9，与 S2a 报告一致） |
| `src/core/**`、`src/world/**`、`src/stratix-gateway/**`、依赖与 lockfile | 一字未动 |

**worktree 的选择（如实说明）**：合同给的查找命令 `git worktree list | grep autopilot/mission-224-s2b-brand-dual-state` 现在**匹配两条** —— 上一轮（R2 说明里点名的 `task_1796654371268_17`，22:39 建，分支名不带后缀）的 worktree 还在，本轮派单时（00:13:55）又新建了 `task_1796660034590_3`（分支带 `-r2`）。本轮在后者里干活（`stat` 的创建时间与「执行中」任务的派单时间 12-08 00:13 对得上；两者 HEAD 都是 `0ebe9554`、都干净）。上一轮的 worktree **没有碰**。

改动统计（`git diff --numstat`；三个新文件是未跟踪文件，行数另列）：

```
 src/app/main/main-entry.ts               |  12 +（+12 −0）
 src/hud/screens/main-screen-controls.ts  |  73 +-（+68 −5）
 src/hud/screens/main-screen-layout.ts    |   4 +-（+3 −1）
 src/hud/screens/main-screen-style.ts     |  18 +（+18 −0）
 src/hud/screens/main-screen-view.ts      |  78 +-（+77 −1）
 src/hud/screens/main-screen.ts           |  18 +-（+16 −2）
 src/hud/__tests__/main-screen.test.ts    | 300 +（+300 −0，1150 → 1450 行）
新增：src/app/main/camera-view-port.ts            （90 行）
新增：src/app/__tests__/camera-view-port.test.ts  （305 行）
新增：src/app/__tests__/camera-view-wiring.test.ts（51 行）
新增：reports/weak-model/task_224_s2b.md（本报告）
```

5 处删行的去向：`controls −5` = 品牌位那一段的 5 行原地改写（import 1 行、`syncReturnAtlas` 3 行、`onReturnAtlasClick` 1 行）；`layout −1` = 品牌位开标签换成两行；`view −1` / `main-screen −2` = 三条 import / 再导出行各并入新名字。`style` 是纯追加。

---

## 二、合同 A–F 逐条「做了什么」（行号为终树行号）

### 登记处清单（逐项打勾）

| 合同 | 登记处 | 位置（终树） | ✓ |
|---|---|---|---|
| A1 | `CameraViewFacts`（`projectCount` / `activeCount` / `currentProjectName`） | `src/hud/screens/main-screen-view.ts:82–89` | ✅ |
| A2 | `CameraViewEvent`（`mode` + `facts`） | 同上 `:92–95` | ✅ |
| A3 | `CameraViewPort`（同步 `mode` + `subscribe` 注册即推） | 同上 `:107–112` | ✅ |
| A4 | `ReturnAtlasCopy` + `returnAtlasCopy(mode)` | 同上 `:115–122`、`:135–137`（词表 `:125–128`） | ✅ |
| A5 | `cameraViewAnnouncement(mode, facts)` | 同上 `:143–149` | ✅ |
| A6 | `MainScreenOptions.cameraView?: CameraViewPort \| null` | `src/hud/screens/main-screen.ts:236` | ✅ |
| A7 | 传给 `mountMainScreenControls`（`cameraView: options.cameraView ?? null`） | 同上 `:352` | ✅ |
| A8 | 照 `WorldSyncStatusPort` 的写法再导出新类型 | 同上 `:86–92` | ✅ |
| B1 | 端口实现 `CameraViewPortDeps` / `createCameraViewPort` | 新文件 `src/app/main/camera-view-port.ts:27–90` | ✅（1 处自裁，见第三节 #1） |
| B2 | 组合根第 1 处：`const cameraView = createCameraViewPort({ onWorldEvent, getState, overviewItems })` | `src/app/main/main-entry.ts:735–741`（紧跟 `stopProjectOverviewClick`，`:729–733`） | ✅ |
| B3 | 组合根第 2 处：`createMainScreen` 选项里单独一行 `cameraView,` | 同上 `:1028`（紧跟 `worldSync: worldSyncStatus,`） | ✅ |
| B4 | `createCameraViewPort` 的 import，按文件既有顺序（sibling 组字母序，排在 `./custom-agents-bridge` 之前） | 同上 `:369–371` | ✅ |
| C1 | 品牌位 button：`data-return-state="battlefield" aria-pressed="false" aria-label="返回全局总览" title="返回全局总览"` | `src/hud/screens/main-screen-layout.ts:35–37` | ✅ |
| C2 | 视觉隐藏的播报区（`</header>` 之前，顶栏最后一个子元素） | 同上 `:86` | ✅ |
| C3 | `.hud-brand[data-return-state='overview'] { color: var(--srf-accent); }` + 标签 `color: inherit` | `src/hud/screens/main-screen-style.ts:108–112` | ✅ |
| C4 | `.hud-sr-only`（标准视觉隐藏九条声明，只用字面尺寸，无新 token） | 同上 `:113–125` | ✅ |
| D1 | `MainScreenControlsOptions.cameraView?` | `src/hud/screens/main-screen-controls.ts:59` | ✅ |
| D2 | `let viewMode = 'battlefield'` + `applyViewMode(mode)`（五处照写） | 同上 `:248`、`:262–272` | ✅ |
| D3 | `disabled` / `hidden` 仍只由 `activeInstanceId` 决定；不在项目内时 `data-return-state` 置回 `'battlefield'` | 同上 `:249–260`（`returnStateOf` `:251`） | ✅ |
| D4 | 点击：不在项目内不派；总览态派 `camera.exit-overview`，否则 `camera.overview`；绝不派 `project.exit` | 同上 `:273–277` | ✅ |
| D5 | 播报：`announce.textContent = cameraViewAnnouncement(...)`，文案没变不写 | 同上 `:287–293` | ✅ |
| D6 | 订阅端口（没有端口 ⇒ 与现状一致） | 同上 `:294–302` | ✅ |
| D7 | `unmount` 退订端口闭包（照 `unsubscribeWorldSync?.()`） | 同上 `:601` | ✅ |
| E | 测试：新 2 个文件 + `main-screen.test.ts` 只追加 1 个 `describe` | 见第五节 | ✅ |
| F | 报告 | 本文件。时间全部取自真实 `date -u` | ✅ |

### 端口怎么工作（`camera-view-port.ts`，供评审对照）

- `factsNow(state)`（`:43–50`）：三个数**每次现算** —— `projectCount = state.projectInstances?.length ?? 0`；`activeCount = overviewItems(state).filter((item) => item.active === true).length`（严格等于 `true` 才算，`null` / `false` 都不算）；`currentProjectName = overviewItems(state).find((item) => item.current)?.projectName ?? null`。
- `push()`（`:52–56`）：没有订阅者直接返回（子屏期间 HUD 不在，不在世界态上白跑一遍总览项）；有订阅者才在这一刻调 `deps.getState()` 算 facts，推给所有在册订阅者。
- `listen()`（`:65–74`）：幂等，只接**一条**世界事件监听、所有订阅者共用；只认 `event.type === 'camera.viewmode'`，其余直接返回；初值 `mode = 'battlefield'`。
- `subscribe(handler)`（`:78–88`）：登记 → **先推当前值**（注册即有初值）→ 再 `listen()`；两步同步执行，中间插不进事件。返回的闭包只把订阅者摘掉。

---

## 三、需要父会话过目的一处自裁（与合同字面不一致）

### #1 端口的世界事件订阅**不随退订摘掉**

| | 内容 |
|---|---|
| **合同怎么写** | B：「`subscribe(handler)`：注册后立刻推一次当前值…，再经 `deps.onWorldEvent` 订阅」「返回的退订闭包要**同时退掉世界事件订阅**」；组合根小节：「端口不需要单独的 stop：退订闭包由 HUD 的 `unmount` 持有（HUD 退订 ⇒ 世界事件订阅一起退）」。 |
| **本轮取值** | 第一个订阅者到来时接上**一条**世界事件监听，之后**不摘**；退订闭包只摘订阅者本身。监听随页面销毁回收。 |
| **为什么** | 主屏布局每次进出子屏都是「`unmountMain()` → `controls.unmount()` → 退订」再「重建 → `mountMainScreenControls()` → 再订阅」（`main-screen.ts:317–321`、`:413–414`、`:437–439`）。中间那段（设置屏 / 角色屏开着时）画布**照样可能翻转**：<br>① ESC —— 场景的键盘挂钩挂在 window 上（`BattlefieldScene.ts:620`；`src/world/input-focus.ts` 头注释），归属裁决只认「仪式 / 输入焦点」两项（`keyboard-priority.ts:24–48`），HUD 这边关弹窗的 ESC 监听不拦传播（`src/hud/layers/occlusion.ts:259–264`）⇒ 在设置屏里按 ESC 关屏，场景会同时在两态间翻转；<br>② 进副本仪式收尾的 `cameraHome` 显示项目标记；③ 自动导演取景隐藏标记。<br>视图态**没有同步读口**（真相只在 `camera.viewmode` 事件里，S2a 报告第二节）。监听摘掉再接 ⇒ 这段里的翻转永久丢失 ⇒ 回到主屏时端口注册推的是旧态，品牌位停在错的文案上，直到下一次翻转才对上；而用户照着错文案点下去（画布已在总览、按钮却写「返回全局」）是「点了没反应」。<br>①②③ 是**读代码的推断，没有在真机上复现**（见第七节）。 |
| **证据** | 变异检查 m7：把端口改成合同字面的做法（最后一个订阅者退订时摘监听、再订阅时重接），端口单测 `2 failed / 11 passed` —— 红的正是两条「翻转不丢」用例；合同 E.1 的四条（#1 #2 #3 #4）在字面做法下**也全绿**，也就是说合同自带的用例区分不出这两种做法。 |
| **代价** | `main-entry.ts` 的 pagehide 清理表里没有它（合同只许动两处，加不进去）。监听只有一条；HUD 全退订后收到 `camera.viewmode` 只更新 `mode`、不算 facts、不推送。页面销毁即回收。 |
| **撤回成本** | `camera-view-port.ts` 的 `subscribe` 退订闭包里加 3 行（最后一个订阅者退订时停监听）+ 删端口单测 2 条（`camera-view-port.test.ts:277`、`:293`）。 |
| **若要「pagehide 也退干净」** | 在 `main-entry.ts` 的 pagehide 清理表里加一行 `cameraView.stop()` 之类 —— 那是合同外的**第 3 处**改动，我没有做，请父会话裁决（端口现在没有暴露 stop）。 |

---

## 四、自行裁决 / 与合同字面不一致（其余各条，请父会话过目）

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 2 | **`main-screen-view.ts` 改了 1 行既有 import** | A：「只追加」 | 第 4 行 `import type { CharacterTask }` → `import type { CameraViewMode, CharacterTask }`（+1 个类型名，diff 里体现为 `−1 +1`） | ESLint 配置继承 `plugin:import/recommended`，`import/no-duplicates` 在其中（warn；门禁 `--max-warnings 0` ⇒ 等于 error）。另起一行写第二条 `import type … from '../../core/types'` 必红。纯类型 import，编译期擦除 | 还原成两行（需同时关掉该规则） |
| 3 | **「注册推不播报」的判据** | D.4：「收到端口事件时 `announce.textContent = …`（文案没变就不写）」；D.5：「端口注册时会立刻推一次当前值 —— 初值就是 battlefield，文案不变，不播报」 | 端口**注册时同步推来的那一次**（`subscribe()` 调用期间到达的那一次）只对账、不播报，**不论它的值是 battlefield 还是 overview**；其余事件按 D.4 字面（文案没变不写） | D.4 与 D.5 在注册推上互相打架：播报区初值是空串，注册推的文案是「已返回 … 战场」，按 D.4「文案变了」要写 ⇒ 开屏 / 每次布局重建都会播报一句「已返回 X 战场」。合同 E.2.3 的端口替身不自动推，第一次手动推就得出文案 —— 所以「首推一律静默」也不行。取「注册推静默」两头都满足。后果：子屏期间翻了、回主屏时品牌位如实显示新态，但**不播报**（那是「当前值」不是「翻转」） | 控制器 `:294–302` 改成只按文案去重；同时「注册推」「布局重建」两条用例要改 |
| 4 | **没有活动副本、但端口说 overview 时的 aria** | D.2：`applyViewMode` 五处照写；只说「`inProject` 为 false 时把 `data-return-state` 置回 `'battlefield'`」 | 按字面：`aria-pressed="true"`、`title` / `aria-label`「返回战场」、标签文字「 / 返回战场」（隐藏），`data-return-state` 仍是 `battlefield`（不亮强调色），按钮 disabled、点了不派 | 按钮不可点，但读屏听得到「返回战场，已按下」—— 如实说「此刻在总览」。另一种做法（全部回落战场态文案）会在画布确实处于总览时对读屏说「未按下」，那是说谎。已用断言钉住（`main-screen.test.ts:1310` 起） | 改 `applyViewMode` + 改那 4 条断言 |
| 5 | **播报区挂在顶栏内** | 合同 C：「在 `</header>` 之前（顶栏内最后一个子元素）」。设计稿 §3.2 写的是「挂 `.hud-root`，顶栏之后，同 world-sync 状态条挂载位」 | 按合同 C：顶栏内最后一个子元素 | 合同与设计稿不一致，按合同做并在此如实说明。顶栏是 `position: absolute` 的 flex 容器，播报区自己绝对定位 ⇒ 不参与 flex 排版，窄屏顶栏换行也不占位 | 挪到 `rootEl.insertBefore(…, topbarEl.nextSibling)`（world-sync 状态条的挂法） |
| 6 | **`data-return-state` 的取值** | 合同：`battlefield`。设计稿 §1.2 写的是 `battle` | `battlefield`（与 `CameraViewMode` 同词） | 按合同 | 改布局 + 控制器 + 用例共若干处 |
| 7 | **`returnAtlasCopy` / `cameraViewAnnouncement` 对「不该出现」的输入的回落** | 未规定 | 未知 `mode` ⇒ 战场态文案（与点击分支同口径：非 overview 一律派 `camera.overview`）；`currentProjectName` 为空串 ⇒ 「已返回战场」（不出现「已返回  战场」） | 照 `worldSyncStatusText` 的先例：未知态不崩、按最保守的一态说，不编名字 | 删两处 `??` / 真值判断 |
| 8 | **没有活动副本时翻转照样播报** | 未规定 | 端口事件到了就播（空态注册表若场景翻转会听到「已进入全局总览，共 0 个项目，0 个活跃」） | 播报说的是画布的事实，与有没有活动副本无关；合同没有给「空态静音」的口径，我不自己加 | `announceView` 里加一条 `inProject` 守卫 |
| 9 | **测试比合同清单多** | E：端口 4 条、主屏 5 条、接线 1 条 | 端口 **13** 条、主屏 **10** 条、接线 **3** 条 | 多出来的每一条都对应一处实现决定：注册推静默（#3）、无活动副本的 aria（#4）、布局重建后仍如实（#1）、翻转不丢（#1）、播报区不占元素位 / 样式契约 / 纯函数。变异检查里每一条多出来的用例都抓到过一处变异（见第六节） | 删到合同清单为止 |
| 10 | **测试文件的新 import 另起行追加** | 「只追加」 | `main-screen.test.ts` 第 39–43 行新增 5 行 import，既有 import 行一字未动（diff `+300 −0`） | 同 S2a 报告第三节 #6 的口径：按字面「只追加」执行 | 合并进既有 import 行 |
| 11 | **`main-screen.ts` 再导出的新类型是三个** | 「把 `CameraViewPort` 等**新类型**照 `WorldSyncStatusPort` 的写法再导出」 | `CameraViewEvent` / `CameraViewFacts` / `CameraViewPort` 三个类型（`:86–92`）。`ReturnAtlasCopy` 没再导出 | 「等新类型」按「端口一族」理解：事件 + facts + 端口。`ReturnAtlasCopy` 是纯函数的返回形状，用它的测试直接从 `main-screen-view` 进 | 再补一个名字 |

另有两点**不算偏差、如实说明**：

- **`.hud-brand[data-return-state='overview'] .hud-return-label { color: inherit; }` 写了**（合同说标签本就继承颜色、可省）。`.hud-return-label` 全仓没有自己的 color 规则，当前确实是继承的；写上是为了把「总览态下标签跟强调色走」钉成显式规则，日后有人给标签单独配色也不会把它留在灰色。
- **既有用例 `RTS 画布返回全局接线`、`项目选择只发一次 project.enter；返回全局仍只发 camera.overview`、`A1 品牌标识：顶栏左仍在…`、`体检 · 顶栏 7 元素位` 第 1 条「品牌：项目外不可点…」一字未动、照常全绿**：它们描述的是没有端口时的战场态行为（本合同不改变）。注意品牌位 `title` 从「返回全局地图」变成了合同 C 的「返回全局总览」，没有任何既有用例钉着旧文案：改之前在 `src`、`scripts`、`e2e`、`tests` 的 `.ts` / `.js` / `.mjs` 里 `grep` 过 `返回全局地图`，只有布局文件自己那一处；改完后全仓（不含 `node_modules` / `dist` / `.git` / `reports`）已无命中。

---

## 五、新用例清单（26 条新用例；既有用例零改动）

### `src/app/__tests__/camera-view-port.test.ts`（新文件，`@jest-environment node`，13 条）

| # | 行 | 用例 | 断言要点 |
|---|---|---|---|
| P1 | `:97` | `subscribe` 注册后立刻推一次 `{ mode: "battlefield", facts }`，facts 三个数与假数据一致（合同 E.1 ①） | 恰好 1 次；`facts` 精确等于 `{ projectCount: 3, activeCount: 2, currentProjectName: '默认沙盒' }`（`active: null` / `false` 都不计入活跃）；`port.mode` 同步读口为 `battlefield` |
| P2 | `:125` | 没有当前副本 ⇒ `currentProjectName` 为 null；没有副本清单 ⇒ `projectCount` 为 0 | `{ projectCount: 0, activeCount: 0, currentProjectName: null }` |
| P3 | `:137` | 没人订阅时不在总线上挂监听；第一个订阅者到来才接，且只接一条 | 假 `onWorldEvent` 登记的处理器数：建端口后 0 → 第一个订阅者后 1 → 三个订阅者后仍是 1 |
| P4 | `:155` | `camera.viewmode` ⇒ 两个订阅者各收到恰好一次 overview，facts 是那一刻 `getState()` 的现算值（合同 E.1 ②） | 订阅后改世界态再发事件 ⇒ 推出去的 facts 是改后的值（`projectCount: 5`）；再翻回去同样各一次 |
| P5 | `:195` | facts 是「那一刻」的：事件之后世界态再变，已推出去的 facts 不跟着变 | 已推事件里的 facts 仍是事件到达那一刻的值 |
| P6 | `:212–234` | 别的事件类型被忽略（合同 E.1 ③；`test.each` 4 条） | `camera.moved` / `camera.overview` / `camera.exit-overview` / `project.click` ⇒ 订阅者不再收到推送、`mode` 不变、连 `overviewItems` 都没被调（不算 facts） |
| P7 | `:238` | 退订闭包调用后：手动调用世界处理器不再推给已退订的订阅者；另一个订阅者照常收到（合同 E.1 ④） | 已退订者停在注册那 1 次；另一个 2 → 3 次；退订幂等 |
| P8 | `:261` | 订阅者在回调里退订自己：不抛错，之后的推送不再到达 | 收到的态序列恰为 `[battlefield, overview]` |
| P9 | `:277` | 所有订阅者都退订后（HUD 不在场）的翻转照样记下：重新订阅时注册推的就是最新态（**第三节 #1**） | 退订后发 overview ⇒ `port.mode === 'overview'`；新订阅者第一次收到的就是 overview |
| P10 | `:293` | 没有订阅者时到达的 `camera.viewmode` 只记态、不算 facts | `overviewItems` 调用次数不变 |

（P6 的 `test.each` 展开是 4 条，所以 13 = 3 + 2 + 4 + 4。）

### `src/app/__tests__/camera-view-wiring.test.ts`（新文件，`@jest-environment node`，3 条）

| # | 行 | 用例 | 断言要点 |
|---|---|---|---|
| W1 | `:27` | 端口建在组合根：`core/bus` 的 `onWorldEvent` + `worldStore` 读口 + `world` 的 `projectOverviewItems` | 源码含 `import { createCameraViewPort } from './camera-view-port';`、`createCameraViewPort({`；`onWorldEvent,`、`getState: () => worldStore.getState()`、`overviewItems: (state) => projectOverviewItems(state)` 三条都钉在 `createCameraViewPort({ … })` 那一块里（不是全文任意位置） |
| W2 | `:37` | 端口经 `createMainScreen` 的 `cameraView` 选项喂给主屏：单独一行 `cameraView,`（合同 E） | 在 `createMainScreen(adapter, { … })` 选项块里匹配 `/^ {4}cameraView,\r?$/m`；同块含 `worldSync: worldSyncStatus,` |
| W3 | `:45` | 顺序：端口先建、后交给主屏 | `createCameraViewPort` 的位置 < `createMainScreen` 的位置 |

### `src/hud/__tests__/main-screen.test.ts`（只追加 `describe('顶栏品牌位双态（task_224 / S2b）')`，`:1167–1450`，10 条）

端口替身是最小手写对象：`mode` + `subscribe` 把 handler 存起来，测试里手动推（合同 E 的口径）；演「开屏 / 布局重建」的两条用例把 `pushOnSubscribe` 打开，照真实端口「订阅时同步推当前值」。

| # | 行 | 用例 | 断言要点 |
|---|---|---|---|
| H1 | `:1215` | 没有端口（现状回归）（合同 E.2 ①） | 项目内 `data-return-state === 'battlefield'`、`aria-pressed === 'false'`、`aria-label` / `title === '返回全局总览'`、标签 ` / 返回全局`；点一下命令恰为 `[{ type: 'camera.overview' }]`；播报区空 |
| H2 | `:1233` | 推 overview ⇒ 变「返回战场」…；再推 battlefield ⇒ 回到战场态（合同 E.2 ②） | 标签 ` / 返回战场`、`data-return-state === 'overview'`、`aria-pressed === 'true'`、`title === '返回战场'`；点一下命令恰为 `[{ type: 'camera.exit-overview' }]`、没有 `project.exit`、`activeInstanceId` 不变；翻回去后文案 / aria / 点击全部回到 H1 的值 |
| H3 | `:1263` | 播报区（合同 E.2 ③） | `role === 'status'`、`aria-live === 'polite'`；未翻转时空；overview ⇒ `'已进入全局总览，共 3 个项目，1 个活跃'`；battlefield + `默认沙盒` ⇒ `'已返回 默认沙盒 战场'`；`currentProjectName: null` ⇒ `'已返回战场'`；数字跟 facts 走（12 / 4）；同一条文案连推三次 setter 只被调 1 次（在节点上给 `textContent` 的 setter 打桩计数） |
| H4 | `:1310` | 没有活动副本时即便端口说 overview（合同 E.2 ④ + 第四节 #4） | `disabled === true`、标签 `hidden`、`data-return-state === 'battlefield'`、点击不派；`aria-pressed === 'true'`、`title` / `aria-label === '返回战场'`；之后进入副本 ⇒ 入口出现并如实显示总览态，点一下派 `camera.exit-overview` |
| H5 | `:1339` | `unmount` 后再推端口事件不抛错（合同 E.2 ⑤） | 卸载后端口替身里的订阅者数 1 → 0；再推 overview / battlefield 不抛 |
| H6 | `:1349` | 端口注册时立刻推 battlefield（真实端口口径）：文案不变、不播报（第四节 #3） | 标签 ` / 返回全局`、`aria-pressed === 'false'`、播报区空；之后真翻转才播报 |
| H7 | `:1363` | 进出子屏（主屏布局重建）后，品牌位仍如实反映端口当前态 | 开屏即总览 ⇒ 新品牌位一上来就是「返回战场」且不播报；去设置屏后订阅者数 0；不在场期间翻到 battlefield；回主屏 ⇒ `data-return-state === 'battlefield'`、` / 返回全局`、`aria-pressed === 'false'`、仍不播报；之后的真翻转写进**新建的**播报区 |
| H8 | `:1394` | 播报区不是顶栏元素位 | 没有 `data-topbar-item`；是顶栏的最后一个子元素；`[data-topbar-item]` 清点仍逐位等于 `TOPBAR_ITEM_ROLES` |
| H9 | `:1407` | 样式契约 | `MAIN_SCREEN_STYLE` 含强调色规则两条；`.hud-sr-only` 规则体含九条声明；jsdom 计算样式 `position === 'absolute'` |
| H10 | `:1436` | 纯函数：`returnAtlasCopy` / `cameraViewAnnouncement` 两态文案 | 四个返回值精确相等；空串名字 ⇒ `'已返回战场'` |

计数：新 `test` / `it` 共 **26 条**（端口 13 + 接线 3 + 主屏 10）。合同点名的每一条都在表里：E.1 ①–④ = P1 / P4 / P6 / P7；E.2 ①–⑤ = H1 / H2 / H3 / H4 / H5；接线 = W1 / W2。

---

## 六、验证命令的真实输出摘要

按合同顺序**真实执行**，每条单独取退出码（重定向到日志文件后再 `echo $?`，不经管道吞掉）。时间全部是 `date -u` 实测。日志在 `/tmp/task_224_s2b_logs/`（不在 worktree 内）。

### 改动前的基线（16:17:30Z – 16:17:45Z，动代码之前；合同第 1 条里当时已存在的 7 个目标）

```
npx jest <合同第 1 条去掉两个尚未创建的新文件> --runInBand
退出码 0 · Test Suites: 9 passed, 9 total · Tests: 178 passed, 178 total · Time: 14.23 s
```

### 1) 受影响 + 架构铁律 Jest —— **全绿**（终态：16:36:33Z – 16:36:47Z）

```
npx jest src/app/__tests__/camera-view-port.test.ts src/app/__tests__/camera-view-wiring.test.ts src/hud/__tests__/main-screen.test.ts src/hud/__tests__/click-health.test.ts src/hud/__tests__/v34-feature-matrix.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts src/app/__tests__/rts-focus-search.test.ts src/app/__tests__/v34-main-entry-buttons.test.ts src/architecture --runInBand
退出码 0
PASS src/hud/__tests__/main-screen.test.ts (5.901 s)
PASS src/app/__tests__/camera-view-port.test.ts
PASS src/app/__tests__/camera-view-wiring.test.ts
PASS src/architecture/__tests__/architecture-laws.test.ts
PASS src/hud/__tests__/click-health.test.ts
PASS src/hud/__tests__/v34-feature-matrix.test.ts
PASS src/app/__tests__/rts-focus-search.test.ts
PASS src/hud/__tests__/main-screen-world-sync-status.test.ts
PASS src/architecture/__tests__/task-engine-boundary.test.ts
PASS src/app/__tests__/v34-main-entry-buttons.test.ts
PASS src/architecture/__tests__/lint-waivers.test.ts
Test Suites: 11 passed, 11 total
Tests:       204 passed, 204 total
Snapshots:   0 total
Time:        13.327 s, estimated 17 s
```

- 基线 178 → 204，**+26 即本单 26 条新用例**（9 套 → 11 套）。
- 分套：`main-screen` 56 → 66（+10）· `camera-view-port` 13（新）· `camera-view-wiring` 3（新）· 其余 6 套用例数与基线逐套相同（`click-health` 40、`v34-feature-matrix` 32、`main-screen-world-sync-status` 14、`rts-focus-search` 6、`v34-main-entry-buttons` 9、架构铁律三套 14 / 3 / 4）。
- 架构铁律三套照常全绿：HUD 新增的 `CameraViewFacts` / `CameraViewEvent` / `CameraViewPort` / `ReturnAtlasCopy` / `returnAtlasCopy` / `cameraViewAnnouncement` 与 app 层的 `CameraViewPortDeps` / `createCameraViewPort` 都没有与 `src/core/**` 的契约名重名；HUD 侧只是把 `CameraViewMode` 并进两条既有的 `import type … from '../../core/types'`（`main-screen-view.ts:4`、`main-screen-controls.ts:6`），没有新增 import 语句，没有碰 world。
- 日志里有既存的 jsdom `Could not parse CSS stylesheet` 噪音（基线跑里同样有 134 处），不是失败。
- 过程记录：这一条此前还跑过一遍（16:33:09Z – 16:33:22Z，同样 `11 passed / 204 passed`）。那一遍之后只动过两处非逻辑：`main-screen-view.ts:130–134` 的注释措辞、用例 H4 补的 4 条断言；产品代码的逻辑一行没变。

### 2) 三段 typecheck（16:36:52Z – 16:37:23Z）

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
typecheck 退出码 0（16:36:52Z – 16:37:00Z）
typecheck:app 退出码 0（– 16:37:11Z）
typecheck:tests 退出码 0（– 16:37:23Z）
```

三份日志里 `error TS` 计数 `0 / 0 / 0`。每段内部先跑 `build:task-engine`，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

（与 S2a 报告一致 ⇒ `packages/task-engine/**` 源码确实没动；`dist/` 不进 `git status`。）

> 过程说明：合同第 1 条的第一遍、加跑受影响面这两条命令在工具的默认让出时限处先返回了仍在运行的句柄；我**没有结束回合**，在回合内用 `process poll` 等到退出码、进程退出之后才继续下一条。

### 3) ESLint（只列 7 个源码文件；16:37:31Z – 16:37:38Z）

```
npx eslint --max-warnings 0 src/hud/screens/main-screen-view.ts src/hud/screens/main-screen-layout.ts src/hud/screens/main-screen-style.ts src/hud/screens/main-screen-controls.ts src/hud/screens/main-screen.ts src/app/main/camera-view-port.ts src/app/main/main-entry.ts
退出码 0，输出 0 行
```

### 4) 空白 / 冲突检查（16:37:38Z）

```
git diff --check  → 退出码 0（无输出）
```

`git diff --check` 不覆盖未跟踪文件，另查过三个新 `.ts` 的行尾空白（`grep -cE '[[:space:]]+$'`）= 0 / 0 / 0；本报告暂存后连同 10 个 `.ts` 一起用 `git diff --cached --check` 复查（结果见文末「提交前复核」）。

### 终态这四条跑的期间树没有变

10 个 `.ts`（7 个改动 + 3 个新增）的 sha256 在四条命令之前与全部跑完之后逐个一致（`cmp` 两份清单无差异）；HEAD 仍是 `0ebe9554`。

### 状态机三态对照表（实现口径；每格都有用例钉着）

品牌位：

| 态 | 进入条件 | 标签文字（`return-atlas-label`） | `data-return-state` / 颜色 | `aria-pressed` | `title` / `aria-label` | `disabled` | 点击派出 | 钉住的用例 |
|---|---|---|---|---|---|---|---|---|
| **无活动副本**（端口没接 / 说 battlefield） | `activeInstanceId` 为空 | 「 / 返回全局」（隐藏） | `battlefield` / 弱化色 | `false` | 返回全局总览 | 是 | 不派 | 既有 `RTS 画布返回全局接线` 第 2 条 + `体检 · 顶栏 7 元素位` 第 1 条（钉 disabled 与点击）；aria 三格出自静态标记，没有单独用例 |
| **无活动副本** + 端口说 overview | 同上，端口推来 overview | 「 / 返回战场」（隐藏） | `battlefield` / 弱化色（不亮强调色） | `true` | 返回战场 | 是 | 不派 | H4 |
| **战场态** | 在项目内，`mode = battlefield` | 「 / 返回全局」 | `battlefield` / 弱化色 | `false` | 返回全局总览 | 否 | `camera.overview` | H1、H2 后半 |
| **总览态** | 在项目内，`mode = overview` | 「 / 返回战场」 | `overview` / `--srf-accent` | `true` | 返回战场 | 否 | `camera.exit-overview` | H2 前半、H4 后半 |

任何一态都**不派 `project.exit`**（H2 显式断言）。没有端口时只有第 1、3 两行会出现。

读屏播报（`[data-role="view-announce"]`，`role="status"` + `aria-live="polite"`，视觉隐藏）：

| 触发 | 播报区文案 | 钉住的用例 |
|---|---|---|
| 端口注册推（开屏 / 每次主屏布局重建），值是 battlefield 或 overview | **不写**（保持空） | H6、H7 |
| 翻到 overview | `已进入全局总览，共 ${projectCount} 个项目，${activeCount} 个活跃` | H3 |
| 翻到 battlefield，有当前副本 | `已返回 ${currentProjectName} 战场` | H3 |
| 翻到 battlefield，没有当前副本 | `已返回战场` | H3 |
| 同一条文案重复到达 | 不写 | H3 |
| 没有端口 | 永不播报 | H1 |

### 写范围核对

```
git status --short
 M src/app/main/main-entry.ts
 M src/hud/__tests__/main-screen.test.ts
 M src/hud/screens/main-screen-controls.ts
 M src/hud/screens/main-screen-layout.ts
 M src/hud/screens/main-screen-style.ts
 M src/hud/screens/main-screen-view.ts
 M src/hud/screens/main-screen.ts
?? src/app/__tests__/camera-view-port.test.ts
?? src/app/__tests__/camera-view-wiring.test.ts
?? src/app/main/camera-view-port.ts
（+ 本报告 reports/weak-model/task_224_s2b.md）
```

⇒ 越界文件数 **0**。`main-entry.ts` 的 diff 只有三处（import `:369–371`、端口 `:735–741`、选项 `:1028`，`+12 −0`）。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；`node_modules` 符号链接未动；未改 `packages/task-engine/**`、`src/core/**`、`src/world/**`、`src/stratix-gateway/**`；**未跑全量 Jest**（父会话负责）。

### 合同清单之外（不计入门禁，供参考）

- **加跑受影响面**（16:37:49Z – 16:39:26Z；`src/hud` 全目录 + `src/app` 全目录 + `src/architecture`，单进程；**不是全量**）：

  ```
  npx jest src/hud src/app src/architecture --runInBand
  退出码 0 · Test Suites: 255 passed, 255 total
  Tests:       3840 passed, 3840 total · Time: 96.095 s
  ```

  选这三片是因为：所有会挂主屏的用例都在 `src/hud`；`src/app` 里有十几条用例读 `main-entry.ts` 的**源码文本**钉接线（`world-navigation-preferences`、`v34-main-entry-buttons`、`pipeline-stamp-wiring`、`character-creation-entry` 等），我对 `main-entry.ts` 的三处改动都可能碰到它们。

- **变异检查**（A 组 16:33:41Z – 16:34:13Z，B 组 16:34:32Z – 16:35:09Z；每处改完立即还原，sha256 与变异前逐个一致）。变异之后我只动过两处**非逻辑**：`main-screen-view.ts:130–134` 的注释措辞，以及给用例 H4 补了 4 条断言（`aria-pressed` / `title` / `aria-label` / 标签文字）—— 产品代码的逻辑一行没变。

  | 变异 | 命令 | 结果 |
  |---|---|---|
  | m1：点击恒派 `camera.overview` | `npx jest src/hud/__tests__/main-screen.test.ts --runInBand` | 退出码 1，`2 failed / 64 passed` —— H2、H4 |
  | m2：注册推也播报 | 同上 | 退出码 1，`2 failed` —— H6、H7 |
  | m3：去掉「文案没变不写」 | 同上 | 退出码 1，`1 failed` —— H3 |
  | m4：`syncReturnAtlas` 不写 `data-return-state` | 同上 | 退出码 1，`3 failed` —— H2、H4、H7 |
  | m5：`applyViewMode` 不对账 `data-return-state` | 同上 | 退出码 1，`1 failed` —— H2 |
  | m6：端口收到 viewmode 不更新 `mode` | `npx jest src/app/__tests__/camera-view-port.test.ts --runInBand` | 退出码 1，`5 failed / 8 passed` —— P4、P7、P8、P9、P10 |
  | m6b：端口不筛事件类型 | 同上 | 退出码 1，`4 failed` —— P6 的四条 |
  | m7：端口改成合同字面的「退订即摘监听」 | 同上 | 退出码 1，`2 failed / 11 passed` —— P9、P10（**第三节 #1 的证据**） |
  | m8：布局里品牌位去掉 `aria-pressed` | 主屏测试 | 退出码 1，`1 failed` —— H1 |
  | m9：去掉总览态强调色规则 | 主屏测试 | 退出码 1，`1 failed` —— H9 |
  | m10：组合根不把端口喂给主屏 | `npx jest src/app/__tests__/camera-view-wiring.test.ts --runInBand` | 退出码 1，`1 failed / 2 passed` —— W2 |
  | m11：总览态词表把 `aria-pressed` 写反 | 主屏测试 | 退出码 1，`2 failed` —— H2、H10 |
  | m12：主屏不把 `cameraView` 透传给控制器 | 主屏测试 | 退出码 1，`6 failed / 60 passed` —— H2、H3、H4、H5、H6、H7 |

---

## 七、未验证项（如实列出）

1. **真机没有看过。** 本单全部证据是单测与静态检查。总览态强调色是否真的显眼、播报区是否真的不可见、窄屏下有没有被挤动，由父会话在真实浏览器里做 A/B 截图并交强视觉模型评审（合同已这样安排）。
2. **端口在真实组合根里没有跑过。** `main-entry.ts` 不在 jest 里启动，组合根那三处只有源码文本证据（W1–W3）+ 端口自己的单测（P1–P10）。「世界层发 `camera.viewmode` ⇒ 品牌位真的换文案」这条端到端链路我没有实跑。
3. **「子屏期间画布会翻转」是读代码的推断**（第三节 #1 的 ①②③），没有在真机上复现。若父会话复现后发现并不成立，#1 的理由只剩「不丢事件」这一层保险，撤回成本很低（表里已给）。
4. **开机的真实稳态没有验证。** S2a 报告第七节第 2 条提醒过：首屏不一定是 battlefield（标记层 `shown` 初值为 `true`，要等第一次对账才广播）。本单的控制器初值按合同写死 `battlefield`，注册推若是 overview 会如实显示「返回战场」且不播报（H7 钉着）。若开屏期间场景先广播 overview 再广播 battlefield，读屏会连着播两句「已进入全局总览…」「已返回 … 战场」—— 这是画布真实发生的事，但观感如何我没有验证。
5. **背靠背两条视图态时的播报**（S2a 报告第七节第 3 条）：同一调用栈里先 battlefield 后 overview，播报区会被连写两次，读屏最终读出什么没有验证。本单落地后品牌位在总览态派的是 `camera.exit-overview`，「已在总览态再点返回全局」那条路不再从品牌位发出；但 `cameraHome` 里「先补间、后显示标记」的既有顺序没动，别处若触发仍会出现。
6. **场景停播期间端口保留最后一态。** 端口只认事件：若 BattlefieldScene 被停掉 / 换成大厅场景而没有广播，`mode` 会停在最后一次收到的值，直到下一个场景发出 `camera.viewmode`。S2a 的场景在 `syncProjectOverview` 里会对账广播，所以我判断这个窗口很短；没有验证。
7. **`pagehide` 时端口的世界事件监听不会被摘**（第三节 #1 的代价）。页面销毁即回收；没有在真实应用里看过 `pagehide` 之后还有没有事件到达（即便到达，端口在零订阅者时直接返回）。
8. **统一语言术语表未补。** `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md` 在另一个仓库，本单无权改；且派单里列为术语的「战场态 / 总览态 / 品牌位」在这张表里目前查不到（只有「返回全局 = 缩小」一句）。请父会话或 owner 处理。
9. 全量 Jest 没跑（合同规定父会话负责）。像素 / 视觉评审没做（同上）。

---

## 终态复跑（合同四条在代码定稿的树上按顺序跑的这一遍；真实 `date -u`）

| 命令 | 结果 |
|---|---|
| 1) 受影响 + 架构铁律 Jest | **退出码 0** · `Test Suites: 11 passed, 11 total` · `Tests: 204 passed, 204 total` · `Snapshots: 0 total` · `Time: 13.327 s`（16:36:33Z – 16:36:47Z） |
| 2) `typecheck` / `typecheck:app` / `typecheck:tests` | 退出码 0 / 0 / 0（16:36:52Z – 16:37:23Z）；`error TS` 计数 0 / 0 / 0；fingerprint 三次都是 `96c09f5c…` files=9 |
| 3) `npx eslint --max-warnings 0 <7 个源码文件>` | 退出码 0，输出 0 行（16:37:31Z – 16:37:38Z） |
| 4) `git diff --check` | 退出码 0，无输出（16:37:38Z） |

第六节记的就是这一遍的输出。自这一遍以来只新增了本报告这一份 markdown，10 个 `.ts` 没有再改（提交前用 sha256 逐个复核）。

**交付状态如实说**：合同四条全绿；A–F 全部落地；与合同字面不一致的地方一共 11 条，都列在第三、四节，其中第 1 条改了合同的一句「要」，请父会话先看它。

（报告写在提交之前，写不进自己的 commit hash；提交清单以 `git log --oneline -2` 与 `git status --short` 为准。）

---

## 提交前复核（暂存之后、`git commit` 之前；真实 `date -u`）

| 复核项 | 结果 |
|---|---|
| 代码自正式验收以来有没有变 | 10 个 `.ts` 的 sha256 与第六节四条命令开跑之前逐个一致（`cmp` 两份清单无差异）—— 16:44:05Z |
| HEAD 有没有被动过 | `git log --oneline -1` 仍是 `0ebe9554`；施工期间没有出现 `chore(stratix): WIP …` 提交；分支 `autopilot/mission-224-s2b-brand-dual-state-r2` |
| 暂存清单 | 恰好 11 个文件（7 个改动 + 3 个新增 `.ts` + 本报告），与上面「写范围核对」一节逐个对上；没有别的文件 |
| `git diff --cached --check` | 退出码 0（无输出）—— 11 个文件连同本报告一起查过；本节写入后报告再改一次，暂存后会再查一遍（结果以提交后的工作区为准） |
| 暂存统计（本节写入前） | `11 files changed, 1297 insertions(+), 9 deletions(-)`；本节写入后只有本报告的行数会变，10 个 `.ts` 的数字不变 |
