# task_224 执行报告（S2c · OpenClaw 通道 · 验潮）

**任务**：task_224 · S2c —— 读屏播报配对：冷启动阶段不播「已进入全局总览 / 已返回 … 战场」。只动 `main-screen-controls.ts` 的读屏播报那一段 + `main-screen.test.ts` 里追加一个 `describe` + 本报告。

**结论一句话**：合同 A / B / C 全部落地（2 个文件 + 本报告，一个 commit）；四条验收命令在终态代码上按顺序真实跑完**全绿**（Jest 7 套 / 169 条、三段 typecheck 退出码 0、ESLint 0 行、`git diff --check` 无输出）；两个文件的 diff 都是**纯追加**（`+30 −0`、`+160 −0`），既有断言改动 0 条。**与合同字面不一致、需要父会话过目的有 3 处**，都在第六节：① 对账行加在订阅回调里（既有三行一字未动，只插入 1 行）；② 新用例 7 条而不是合同点名的 5 条；③ 用例 5 比合同字面更严（故意换项目名）。另有 1 条合同没规定的边界（第六节 #5：项目内播过「进总览」之后项目退出，再来的 battlefield 仍会播）。**真机没有看过**，见第七节。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量里**没有**任何模型标识（`printenv` 的键名里没有含 model 的）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796664655664_12/worktree`（`node_modules` 是指向主检出的符号链接，未动） |
| 分支 | `autopilot/mission-224-s2c-announce-pairing`（Stratix 已建，未 `checkout -b`） |
| 基线 HEAD（开工时） | `bd66bd14`（= S2b 的分支顶提交，`git log --oneline -1` 与合同一致） |
| 开工时间（UTC） | `2026-12-07T17:31:02Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测，第一条命令） |
| 本报告写定时间（UTC） | `2026-12-07T17:42:29Z`（同上；第一次起草于 17:39:31Z，之后按实测改了 6 处行号 / 措辞，这是最后一次改动之前取的时间。四条验收命令与变异检查都已跑完、两个代码文件已暂存，`git commit` 之前） |
| 工具链 | 全部命令经 `mise exec --` 跑在仓库钉住的 **Node 23.11.1** 上（`.nvmrc` / `.mise.toml`）。shell 默认的 `node` 是 OpenClaw 自带的 v24.22.1，**没有**用它跑任何一条验收命令 |
| 开发期自修 | **1 处手误，验收前自己抓到并修掉**：`announceView` 的闭合 `};` 缩进被我写成 1 个空格（原为 6 个），这让一行既有代码出现在 diff 的删除侧；修回后 diff 回到纯追加。产品逻辑没有为过测试改过 |
| 施工期间的 Stratix WIP 提交 | **没有**：暂存之后 `git log --oneline -1` 仍是 `bd66bd14`，`git log bd66bd14..HEAD` 为 0 条 |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有合同内 2 个 `.ts` + 本报告 1 个新增） |
| 既有断言改动 | **0 条**。`main-screen.test.ts` 的 diff 是 `+160 −0` |
| `src/hud/screens/main-screen-view.ts` | 一字未动（合同：纯函数本单不改） |
| `packages/task-engine/**`、`src/core/**`、`src/world/**`、`src/stratix-gateway/**`、`src/app/**`、依赖与 lockfile | 一字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…` files=9，与 S2b 报告一致）。`src/world` 只读过，用于核对合同描述的机制（见第二节末） |

改动统计（`git diff --numstat`）：

```
 src/hud/screens/main-screen-controls.ts |  30 +（+30 −0，615 → 645 行）
 src/hud/__tests__/main-screen.test.ts    | 160 +（+160 −0，1450 → 1610 行）
新增：reports/weak-model/task_224_s2c.md（本报告）
```

---

## 二、改了什么（行号为终树行号）

### A. 播报配对规则 —— `src/hud/screens/main-screen-controls.ts`（只动读屏播报那一段）

5 个 hunk 全部落在原 285–298 行之间，即 S2b 的读屏播报段（原 287 `const viewAnnounce` 到原 299 订阅回调里的 `announceView(event)`）之内。品牌位双态（现 `:238–278`）与退订（现 `:631` `unsubscribeCameraView?.()`）**不在任何 hunk 里**。

| 合同 | 登记处 | 位置（终树） | ✓ |
|---|---|---|---|
| A.4 | why 注释：配对规则 + 冷启动时间线（+661ms overview / +950ms battlefield） | `:286–298` | ✅ |
| A.1 | `let overviewAnnounced = false;`（闭包内布尔量，带一行 JSDoc） | `:301–302` | ✅ |
| A.2 | `announceView` 的配对规则 | `:303–320` | ✅ |
| A.2 前置 | 「文案没变就不写」保留在最前（既有行，一字未动） | `:304–306` | ✅ |
| A.2 overview | 只有此刻在项目内才写；写完 `overviewAnnounced = true`；不在项目内 ⇒ 不写、不改标志 | `:307–313`（守卫 `:309`，置位 `:311`） | ✅ |
| A.2 battlefield | 只有 `overviewAnnounced === true` 才写；写完置回 `false` | `:314–319`（守卫 `:317`，复位 `:319`） | ✅ |
| A.3 | 注册推不播报，但对账 `overviewAnnounced = event.mode === 'overview'` | `:326–328` | ✅（1 处需要过目，见第六节 #1） |
| A.4 | 品牌位双态、点击、订阅、退订 | `:238–278`、`:321–325`、`:329–332`、`:631` | ✅ 既有行一字未动 |

`announceView` 现在的形状（既有 4 行原样保留在 `:304–306` 与 `:318`、`:320`）：

```ts
const announceView = (event: CameraViewEvent): void => {
  if (!viewAnnounce) return;
  const text = cameraViewAnnouncement(event.mode, event.facts);
  if (viewAnnounce.textContent === text) return;
  if (event.mode === 'overview') {
    if (!inProject(adapter.latest)) return;
    viewAnnounce.textContent = text;
    overviewAnnounced = true;
    return;
  }
  if (!overviewAnnounced) return;
  viewAnnounce.textContent = text;
  overviewAnnounced = false;
};
```

非 `overview` 一律按战场态说 —— 与 `cameraViewAnnouncement`（非 overview 一律说「已返回」）和点击分支（非 overview 一律派 `camera.overview`）同口径。

### 播报决策表（实现口径；每格都有用例钉着）

「文案没变就不写」在最前：文案与播报区现有文案相同 ⇒ 不写、标志不变，不看下表。

| 触发 | 此刻在项目内 | 标志（事前） | 写播报区？ | 标志（事后） | 钉住的用例 |
|---|---|---|---|---|---|
| 端口注册推（开屏 / 每次主屏布局重建），值为 X | 任意 | 任意 | **不写** | `X === 'overview'` | S2c #4、#6、#7；S2b H6、H7 |
| overview | 否 | 任意 | **不写** | 不变 | S2c #1 |
| overview | 是 | 任意 | 「已进入全局总览，共 N 个项目，M 个活跃」 | `true` | S2c #2、#5；S2b H3 |
| battlefield | 任意 | `false` | **不写** | `false` | S2c #1、#3、#5、#6 |
| battlefield | 任意 | `true` | 「已返回 <项目名> 战场」 | `false` | S2c #2、#4、#5、#7 |
| 没有端口 | — | — | 永不播报 | — | S2b H1 |

合同给的冷启动时间线对照：+661ms overview 到达时没有活动副本 ⇒ 命中第 2 行，不写、标志仍 `false`；+950ms battlefield ⇒ 命中第 4 行，不写。两句都不播。

### 合同描述的机制（只读核对，未改 `src/world`）

读的是 `src/world/scenes/BattlefieldScene.ts` 与 `src/world/objects/project-overview-layer.ts`，只为确认合同说的「项目标记层初值可见、随后被取景闸门收起」在代码里对得上：

- 视图态 = 项目标记层此刻可不可见（`BattlefieldScene.ts:761–766` `emitCameraViewMode`）；`lastViewMode` 初值 `'battlefield'`（`:375`）。
- 标记层 `shown` 初值 `true`（`project-overview-layer.ts:40`）⇒ 第一次对账必广播一次 `overview`。
- 标记层收起的唯一写口 `setProjectOverviewVisible`（`BattlefieldScene.ts:751–753`）⇒ 广播 `battlefield`。

与合同一致。我没有再往下追「第一次对账」与「进副本」的先后（那是第七节第 2 条未验证项的来源）。

### B. 测试 —— `src/hud/__tests__/main-screen.test.ts`（只追加）

1 个 hunk：`@@ -1449,0 +1450,160 @@` —— 插在 S2b 的 `describe` 最后一条用例之后、它的闭合 `});` 之前（现 `:1610`）。新增一段分界注释（`:1451–1458`）和 `describe('读屏播报配对（task_224 / S2c）')`（`:1460–1609`）。没有新增 import：`fakeCameraView` / `announceOf` / `brandOf` / `labelOf` 是外层 S2b `describe` 里的闭包，直接沿用。

---

## 三、新用例清单（7 条；既有用例零改动）

`src/hud/__tests__/main-screen.test.ts` › `顶栏品牌位双态（task_224 / S2b）` › `读屏播报配对（task_224 / S2c）`。合同点名的 5 条是 #1–#5；#6、#7 是多加的，理由见第六节 #2。

| # | 行 | 用例 | 对应合同 | 断言要点 |
|---|---|---|---|---|
| 1 | `:1478` | 冷启动：没有活动副本时的 overview、随后进副本的 battlefield —— 两次自动翻转都不播 | B.1 | `activeInstanceId: null` 挂载；推 overview ⇒ 播报区 `''`、品牌位 `disabled`；`h.emit` 进项目后推 battlefield ⇒ 仍 `''`，setter 被写 **0 次**；品牌位「 / 返回全局」、`data-return-state` `battlefield`、可点 |
| 2 | `:1502` | 正常一对：项目内进总览播报、回战场播报；连推两次回战场不重复写 | B.2 | overview ⇒ `'已进入全局总览，共 3 个项目，1 个活跃'`（写 1 次）；battlefield ⇒ `'已返回 默认沙盒 战场'`（写 2 次）；再推 battlefield ⇒ 文案不变、仍 2 次 |
| 3 | `:1525` | 没播过就回：项目内、没推过 overview 直接推 battlefield ⇒ 不播 | B.3 | 播报区 `''`；品牌位照常「 / 返回全局」 |
| 4 | `:1535` | 重装对账：注册推是 overview ⇒ 不播报，但把「返回战场」armed | B.4 | `fakeCameraView('overview', { pushOnSubscribe: true })` ⇒ 播报区 `''`、品牌位「 / 返回战场」；推 battlefield ⇒ `'已返回 默认沙盒 战场'` |
| 5 | `:1546` | 配对会复位：回了战场之后没再进总览 ⇒ 再推 battlefield 不播；再进总览 ⇒ 重新 armed | B.5 | 走完一对后推 `battlefield { currentProjectName: '另一个项目' }` ⇒ 文案仍是 `'已返回 默认沙盒 战场'`（没播）；推 overview（7 / 2）⇒ 播；推 battlefield ⇒ 播 |
| 6 | `:1570` | 对账不虚 arm：注册推是 battlefield ⇒ 之后直接推 battlefield 仍不播 | —（多加） | `fakeCameraView('battlefield', { pushOnSubscribe: true })`；推 battlefield ⇒ `''`；之后真进了总览再回才播 |
| 7 | `:1584` | 走子屏往返（主屏拆掉重装）：重装那一刻在总览态 ⇒ 之后的「返回战场」能播 | A.3 括号里的场景（多加） | 主屏进总览（已播）→ 去设置屏（播报区没了、订阅者 0）→ 回主屏（注册推不播、播报区 `''`、品牌位「 / 返回战场」）→ 推 battlefield ⇒ `'已返回 默认沙盒 战场'` |

辅助函数 `countTextContentWrites(node)`（`:1465`）：给节点的 `textContent` setter 打桩计数，照 S2b「播报区」用例的手法，只是收成一个函数。「没播」在 #1、#2 里表现为**写次数不涨**，而不只是文案碰巧没变。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**，每条单独取退出码（重定向到日志文件后再 `echo $?`，不经管道吞掉）。时间全部是 `date -u` 实测。日志在 `/tmp/task_224_s2c_logs/`（不在 worktree 内）。

### 改动前的基线（17:32:22Z – 17:32:36Z，动代码之前；合同第 1 条原样）

```
退出码 0 · Test Suites: 7 passed, 7 total · Tests: 162 passed, 162 total · Time: 13.734 s
```

### 1) 受影响 + 架构铁律 Jest —— **全绿**（终态：17:37:34Z – 17:37:47Z）

```
npx jest src/hud/__tests__/main-screen.test.ts src/hud/__tests__/click-health.test.ts src/hud/__tests__/v34-feature-matrix.test.ts src/app/__tests__/camera-view-wiring.test.ts src/architecture --runInBand
退出码 0
PASS src/hud/__tests__/main-screen.test.ts (5.944 s)
PASS src/architecture/__tests__/architecture-laws.test.ts
PASS src/hud/__tests__/click-health.test.ts
PASS src/hud/__tests__/v34-feature-matrix.test.ts
PASS src/architecture/__tests__/task-engine-boundary.test.ts
PASS src/architecture/__tests__/lint-waivers.test.ts
PASS src/app/__tests__/camera-view-wiring.test.ts
Test Suites: 7 passed, 7 total
Tests:       169 passed, 169 total
Snapshots:   0 total
Time:        12.709 s, estimated 16 s
```

- 基线 162 → 169，**+7 即本单 7 条新用例**（套数不变）。主屏单套是 73 条：17:35:26Z – 17:35:33Z 的单跑与六次变异跑的日志都是 `73 total`，终态那一遍包含在上面这条里。S2b 报告第五节记的主屏是 66 条，66 + 7 = 73 对得上。
- 架构铁律三套照常全绿。

### 2) 三段 typecheck（17:37:51Z – 17:38:22Z）

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
链整体退出码 0（&& 短路语义 ⇒ 三段都是 0）
```

三段 `tsc` 都**没有任何输出**（`error TS` 0 / 0 / 0）。每段内部先跑 `build:task-engine`，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

### 3) ESLint（只列源码文件；17:38:31Z – 17:38:35Z）

```
npx eslint --max-warnings 0 src/hud/screens/main-screen-controls.ts
退出码 0，输出 0 行
```

### 4) 空白 / 冲突检查（17:38:35Z）

```
git diff --check  → 退出码 0（无输出）
```

两个改动文件另查过行尾空白（`grep -cE '[[:space:]]+$'`）= 0 / 0。

### 这四条跑的期间树没有变

两个 `.ts` 的 sha256 在四条命令之前（`10-SHA256.before`）与全部跑完之后逐个一致（`sha256sum -c` 两个「成功」）；HEAD 仍是 `bd66bd14`。

```
896df2685eb27291509f02d0f5a63637e27a1df6c3c408027b0f7faaaf342f64  src/hud/screens/main-screen-controls.ts
2e6e3c9091e2ea2e72f732505b563b602dcb7028a6fa16894a1a59a778287bf7  src/hud/__tests__/main-screen.test.ts
```

### 写范围核对

```
git status --short
 M src/hud/__tests__/main-screen.test.ts
 M src/hud/screens/main-screen-controls.ts
（+ 本报告 reports/weak-model/task_224_s2c.md）
```

⇒ 越界文件数 **0**。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；未改 `packages/task-engine/**`、`src/core/**`、`src/world/**`、`src/stratix-gateway/**`、`src/app/**`；**未跑全量 Jest**（合同规定父会话负责）。

---

## 五、变异检查（合同之外；证明新用例真的钉住了规则）

「全绿」可能只是因为用例没有判别力，所以把配对规则逐处改坏再跑主屏测试。每处改完立即还原，还原后 sha256 与定稿一致（全部 `True`）。日志在 `/tmp/task_224_s2c_logs/mut/`。

| 变异 | 结果（`npx jest src/hud/__tests__/main-screen.test.ts --runInBand`） | 红的用例 |
|---|---|---|
| m1：overview 不看 `inProject`（删「只有此刻在项目内」守卫） | 退出码 1，`1 failed / 72 passed` | S2c #1 |
| m2：battlefield 不看配对标志（删守卫） | 退出码 1，`4 failed` | S2c #1、#3、#5、#6 |
| m3：注册推不对账（删对账行） | 退出码 1，`2 failed` | S2c #4、#7 |
| m4：回战场播完不复位（删 `overviewAnnounced = false`） | 退出码 1，`1 failed` | S2c #5 |
| m5：进总览播完不 arm（删 `overviewAnnounced = true`） | 退出码 1，`4 failed` | S2b H3、S2c #2、#5、#6 |
| m6：对账恒 armed（`overviewAnnounced = true`，不看注册推的值） | 退出码 1，`1 failed` | S2c #6 |

时间：17:35:53Z – 17:36:39Z（六处连续跑，每处约 7 秒）。

两个发现（都影响第六节的自裁）：

- **m4 只有 #5 抓到**，而且靠的是 #5 里故意换了项目名。按合同字面「再直接推一次 battlefield 不播」写的话，文案没变，会被「文案没变就不写」挡下 —— 变异 m4 下那条用例**照样绿**，复位逻辑等于没测。
- **m6 只有 #6 抓到**。合同点名的 5 条在 m6 下全绿，区分不出「对账看注册推的值」和「对账恒 armed」。

变异全部跑完之后只动过源文件的两行**注释**（措辞），逻辑一行没变 —— 把这两行换回旧措辞再算 sha256，与变异前的定稿 `b6976c6a…` 逐位一致。四条正式验收是在那之后跑的。

---

## 六、偏差与自裁（请父会话过目）

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **对账行加在订阅回调里** | A.3 要求注册推对账；A.4 同时写「订阅、退订的既有逻辑一个字符都不要动」 | 回调里既有三行一字未动，只在 `applyViewMode(event.mode);` 与 `if (!registrationPush) announceView(event);` 之间**插入** 1 行对账（`:328`）+ 2 行注释。源文件 diff `+30 −0` | 注册推送只能在 `subscribe()` 同步调用、`registering` 仍为 `true` 的那个窗口里识别，`registering` 是这个回调的局部量 —— 没有别的位置能拿到「这一次是注册推」。A.3 与 A.4 在这里只能这样两全：既有字符不动，只插入 | 把对账挪进 `announceView`（要多传一个参数，就得改 `announceView(event)` 那一行既有调用） |
| 2 | **新用例 7 条，合同点名 5 条** | B：「只追加一个 `describe`」，列了 1–5 | 追加同一个 `describe`，里面 7 条：合同 #1–#5 原样覆盖，另加 #6「对账不虚 arm」、#7「走子屏往返」 | #6：变异 m6 只有它抓得到，合同 5 条都抓不到。#7：合同 A.3 括号里点名的场景就是「主屏在子屏期间被拆掉重装」，合同 B.4 只用「直接挂载」模拟它，#7 真走了一遍去设置屏再回来（退订 → 重订阅），并钉住回主屏那一刻不播、之后的翻转才播 | 删掉 `:1570–1583` 与 `:1584–1609` 两段 |
| 3 | **用例 5 比合同字面更严** | B.5：「再直接推一次 `battlefield` 不播」 | 那一次推带了一个不同的项目名（`currentProjectName: '另一个项目'`），文案本会变 | 见第五节：不换名的话，没播是「文案没变就不写」顺手挡的，测不到配对标志复位（m4 证明）。换名之后「没播」只可能是复位在起作用 | 把那一行的 facts 去掉（同时这条用例就失去对 m4 的判别力） |
| 4 | **「文案没变就不写」在配对判断之前，标志不更新** | A.2：明文「保留在最前」 | 按字面。文案没变就 `return`，不碰 `overviewAnnounced` | 按合同。当前所有路径下，标志为 `true` 时 battlefield 的文案（「已返回 …」）必与播报区现有文案不同（「已进入 …」或空串），所以不会出现标志卡在 `true` 上不复位。这是读代码得出的，没有专门用例 | 把标志更新挪到去重判断之前（要改既有的那一行 `return`） |
| 5 | **项目外来的 overview ⇒ 不写、不改标志**；**battlefield 分支不看在不在项目内** | A.2 字面 | 按字面，两处都没有自己加守卫 | 合同没给的口径我不自己加（S2b 报告第四节 #8 同一口径）。后果是一条合同没提到的边界：项目内播过「进总览」（标志 `true`）→ 项目退出（`activeInstanceId` 变空）→ 来一次 battlefield ⇒ **仍会播**「已返回 … 战场」（facts 那一刻现算，项目已退出时多半是「已返回战场」）。项目退出时世界层是否真的会发 `camera.viewmode`，我没有验证 | `announceView` 的战场分支加一条 `inProject` 守卫 + 补一条用例 |
| 6 | **验收命令经 `mise exec --`** | 合同只给了命令，没规定 node 版本 | 每条命令原样，外面套 `mise exec --`，跑在仓库钉住的 Node 23.11.1 上 | shell 默认的 node 是 OpenClaw 自带的 v24.22.1，不是仓库钉的版本；S2b 报告同一做法。命令本身一字未改 | 去掉前缀直接跑 |
| 7 | **typecheck 三段各自包一层 `mise exec --`** | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | `mise exec -- npm run typecheck && mise exec -- npm run typecheck:app && mise exec -- npm run typecheck:tests` | 同上；仍是 `&&` 链，短路语义与合同命令一致，链退出码 0 ⇒ 三段皆 0 | 同 #6 |

不算偏差、如实说明的两点：

- **既有 10 条 S2b 用例一条没改、照常全绿**。动手前逐条对着新规则推过一遍：它们都是「项目内、先 overview 后 battlefield」的顺序（H3 中间换了 facts 再各推一次，同样成对）；H4 是「项目外推 overview」但不断言播报；H6 / H7 的注册推一个 battlefield 一个 overview，都不播报。配对规则不改变它们的任何期望值，与合同 B 的说法一致。
- **注释里的探针只写了文件名** `ab-probe-brand-timeline.mjs`，没写全路径 —— 该探针在集成分支上，本 worktree 里没有，写全路径会是一个在本分支上指不到东西的引用。

---

## 七、未验证项（如实列出）

1. **真机没有看过。** 本单的全部证据是单测与静态检查。冷启动时间线在用例 #1 里是**按合同给的描述建模**的（+661ms 时 `activeInstanceId` 为空），不是我自己抓的。真实浏览器里那两个时刻播报区是否真的不再被写，请父会话用同一个探针复验。
2. **「开屏时已有活动副本」那条路径没有验证。** 如果 localStorage 记住了上次的副本、且第一次 `overview` 广播到达时 `activeInstanceId` 已经有值，合同 A.2 的规则会播「已进入全局总览，共 N 个项目，M 个活跃」（随后 battlefield 也会播，因为标志已是 `true`）。我只读确认了「首次对账必发 overview」这个机制（第二节末），没有追它和「进副本」的先后。合同给的时间线是「+661ms 时品牌位 disabled」，说明父会话测的那次启动不属于这种情况；别的启动路径我不知道。
3. **读屏的实际朗读行为没有听过。** `role="status"` + `aria-live="polite"` 的 live region 在连续两次写入、或写入与布局重建挨得很近时到底读出什么，只有真机 + 读屏软件能回答。
4. **全量 Jest 没跑**（合同规定父会话负责）。像素 / 视觉评审没做（本单没有可见改动）。
5. **术语表里的「战场态 / 总览态 / 品牌位 / 端口 / 组合根」** 在 `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md` 里目前只有「返回全局 = 缩小」一句对得上（S2b 报告第七节第 8 条已提）。该文件在另一个仓库，本单无权改。

---

## 提交前复核（暂存两个代码文件之后、`git commit` 之前；真实 `date -u`：2026-12-07T17:39:31Z）

| 复核项 | 结果 |
|---|---|
| 代码自正式验收以来有没有变 | 两个 `.ts` 的 sha256 与第四节四条命令开跑之前逐个一致（`sha256sum -c` 两个「成功」） |
| 相对基线是纯追加吗 | 源文件对开工时的副本：新增 30 行、缺失 0 行；测试文件与变异检查前的定稿逐字节一致（`cmp` 无输出） |
| HEAD 有没有被动过 | `git log --oneline -1` 仍是 `bd66bd14`；`git log bd66bd14..HEAD` 0 条（没有 `chore(stratix): WIP …`）；分支 `autopilot/mission-224-s2c-announce-pairing` |
| 暂存清单（代码部分） | 恰好 2 个文件：`main-screen.test.ts`（`160 0`）、`main-screen-controls.ts`（`30 0`）；没有别的文件 |
| `git diff --cached --check` | 退出码 0（无输出）—— 两个 `.ts`；本报告写入后连同报告一起再查一遍（结果以提交后的工作区为准） |

（报告写在提交之前，写不进自己的 commit hash；提交清单以 `git log --oneline -2` 与 `git status --short` 为准。）
