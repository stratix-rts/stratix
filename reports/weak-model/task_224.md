# task_224 执行报告（S1 · OpenClaw 通道 · 验潮）

**任务**：task_224 · S1 —— 首屏落 RTS 画布：启动时没有「上次项目」就进默认沙盒（回落链补全）。纯逻辑，不做界面。

**结论一句话**：回落链（上次项目 → 默认沙盒 → 不进）落在 `world-navigation-preferences.ts` 一个文件里，两条可进入判定共用一个 `isEnterable`；合同 8 条用例 + 1 条补充用例全部落地；四条验收命令真实跑完全绿；一个 commit。**有 4 处自行裁决**（第三节），请父会话过目。真机首屏没有看过（第五节）。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量里**没有**任何模型标识（`printenv \| grep -i model` 为空）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796647969066_6/worktree` |
| 分支 | `autopilot/mission-224-s1-boot-fallback`（Stratix 已建，未 `checkout -b`） |
| 基线 HEAD（开工时） | `3a8f4bb3`（Merge pull request #128 from stratix-rts/autopilot/task-222-copilot-toolbar-final） |
| 开工时间（UTC） | `2026-12-07T12:52:59Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测） |
| 本报告写定时间（UTC） | `2026-12-07T13:05:35Z`（同上；终态复跑之前） |
| 质量返修轮数 | 0 |
| 施工期间的 Stratix WIP 提交 | 没有（`git log --oneline -1` 始终是 `3a8f4bb3`） |
| 越界（写范围外）改动文件数 | **0**（`git status --porcelain` 只有合同内 2 个改动文件 + 本报告 1 个新增） |
| 既有断言改动 | **0 条**。`world-navigation-preferences.test.ts` 的 diff 是 `+148 −0`（`git diff --numstat`），删行数为 0；后三个 onboarding 测试文件一字未动 |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`，与 task_222 R5 报告一致） |
| 界面文件（`src/hud/**`、`src/world/**`、`src/core/**`、`main-entry.ts`、`onboarding-*.ts`） | 一字未动 |

改动统计：

```
 src/app/__tests__/world-navigation-preferences.test.ts | 148 +++（只追加，160 → 308 行）
 src/app/services/world-navigation-preferences.ts        |  60 +-（+53 −7，85 → 131 行）
新增：reports/weak-model/task_224.md（本报告）
```

---

## 二、合同 A–D 逐条「做了什么」（行号为终树行号）

### A. 回落链 ✅（`src/app/services/world-navigation-preferences.ts`）

1. **import（1–7 行）**：原来的纯类型 import 改成值 import，多引入 `DEFAULT_INSTANCE_ID`（从 `../../core/types`，即 core/types.ts 1333 行从 `@stratix-rts/task-engine` 的再导出）与 `type ProjectInstanceView`。写法照邻居 `atlas-instance-service.ts` / `atlas-copilot-service.ts` 的多行式。
2. **`isEnterable(instance)`（70–74 行，模块内函数，不导出）**：实例存在、未归档（`archived === true` 或 `status === 'archived'` 都算）、目录没丢（`missing === true` 或 `status === 'missing'` 都算）⇒ true。条件与原「上次项目」那两行逐字同义（原来写成 `!instance || archived…return` + `missing…return` 两句），只是搬进了一个函数。
3. **`resolveStartupTarget(instances, storage)`（86–98 行，模块内函数，不导出）**：按顺序只取第一个可进入的 ——
   - ① `readLastProjectId(storage)` 有值且 `instances` 里同 id 的实例 `isEnterable` ⇒ 返回它；
   - ② `instances` 里存在 `instanceId === DEFAULT_INSTANCE_ID` 且 `isEnterable` ⇒ 返回 `DEFAULT_INSTANCE_ID`；
   - ③ 否则返回 `null`。
   两步**都调同一个 `isEnterable`**，没有第二份条件。
4. **`observeState` 启动分支（121–124 行）**：原来 7 行内联逻辑（读上次项目 + 两句否决 + 派单）换成 2 行 —— `const target = resolveStartupTarget(instances, storage); if (target !== null) options.dispatch({ type: 'project.enter', instanceId: target });`。**派单点只有一个** ⇒ 结构上保证「至多一条命令」。
5. **没动的部分（逐条核过）**：`record`（104–108 行）与「看到 activeId 就记」的那句（116 行）原样；`startupResolved = true`（119 行）与 `if (activeId != null) return;`（120 行）原样 ⇒ **启动仍只裁决一次**，后续回到 `activeInstanceId: null` 的广播不会再自动进入；`projectChanged` 原样；没有新增存储键、没改 key 名；没有在回落链里另写 `record`（沙盒进入后的广播里 `activeId` 等于它，由 116 行照常记）。

### B. 其它一概不动 ✅

`main-entry.ts`（接线在 1058–1062 行，只读未改）、`onboarding-trigger.ts` / `onboarding-host.ts`、`src/core/**`、`src/hud/**`、`src/world/**`、`packages/task-engine/**`、依赖与 lockfile 全部未动。没有做 URL 深链。没有发现必须改别的文件的情况。

### C. 测试 ✅（`src/app/__tests__/world-navigation-preferences.test.ts`，只许追加）

追加位置：13–15 行两条新 import（`DEFAULT_INSTANCE_ID` / `DetectedAgent` / `shouldStartOnboarding` / `OnboardingTriggerInput`；既有 import 一字未动，所以是新增两条而不是改写原 import）；170–308 行 `describe('task_224 S1：启动回落链')`。夹具 `MemoryStorage` / `instance()` / `state()` 复用文件里既有的；describe 内另有三个小夹具：`sandbox(patch)`（默认沙盒视图，形状照 `persistence/default-sandbox.ts` 的 `createDefaultSandboxInstanceView`）、`lobby(instances)`（清单已到 + `activeInstanceId: null` 的快照）、`boot(instances, storage)`（建焦点记忆 + 第一次收到清单）。

新用例清单（9 条 = 合同 8 条 + 1 条补充）：

| # | 行 | 用例 | 断言要点 |
|---|---|---|---|
| 1 | 189 | 没有上次项目、默认沙盒已注册且可进入 ⇒ 恰好派一条 `project.enter(默认沙盒)` | 先来一次 `projectInstances` 未定义的快照 ⇒ 不派；清单到达 ⇒ `toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }])` |
| 2 | 201 | 没有上次项目、`instances` 里没有默认沙盒 ⇒ 不派任何命令 | 两个别的副本 / 空清单 / id 相近（`${DEFAULT_INSTANCE_ID}_x`、大写）都不派 |
| 3 | 208 | 默认沙盒已归档 ⇒ 不派；目录丢失 ⇒ 不派 | `archived: true`、`status: 'archived'`、`missing: true`、`status: 'missing'` 四种循环；清单里另放一个可进入的 `wsp_alpha` 也不许顶替 |
| 4 | 220 | 有有效的上次项目 ⇒ 进上次项目，**不**进默认沙盒 | 只一条命令、目标是 `wsp_alpha`；另钉「上次项目就是默认沙盒」也只派一条 |
| 5 | 232 | 上次项目已归档 / 目录丢失 / 不在清单里 ⇒ 退到默认沙盒 | 五种循环（`archived` / `status: 'archived'` / `missing` / `status: 'missing'` / 不在清单），每种都恰好一条、目标是 `DEFAULT_INSTANCE_ID` |
| 6 | 247 | 启动裁决只发生一次 | 进沙盒之后再来 4 次 `activeInstanceId: null` 广播 + 1 次「别的副本处于活动」广播 ⇒ 命令数组不变 |
| 7 | 261 | 启动时 `activeInstanceId` 已非空 ⇒ 不派命令 | 沙盒在场也不派；之后回到大厅态也不补派 |
| 8 | 281 | 首启向导判定与自动进入互不影响 | 同一次首启两侧：世界态侧 `boot([sandbox()])` 派了进沙盒；`shouldStartOnboarding({ characters: [], detectedAgents: [已装 agent], force: false })` 为 `true`。`DetectedAgent` 夹具字段照 `onboarding-trigger.test.ts` 的 `detected()` 写法（`kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null`）。另有一枚**编译期钉**（见裁决 3） |
| 补 | 295 | 默认沙盒是「真的进去之后」才写进上次项目（走既有 `record` 路径） | 派命令那一刻 `readLastProjectId` 为 null；收到 `activeInstanceId = 默认沙盒` 的广播后为 `DEFAULT_INSTANCE_ID`；用同一份 storage 再启动一次 ⇒ 仍只派一条进沙盒 |

既有 8 条（15 个用例，含 `test.each` 7 行）**一条未改**，改动后照常全绿（见第四节）。

### D. 报告 ✅

本文件。时间全部取自真实 `date -u`，没有编造。

---

## 三、自行裁决 / 与合同字面不一致（请父会话逐条过目）

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **多了一个模块内函数 `resolveStartupTarget`** | 合同只点名抽 `isEnterable(instance)`，回落两步写在 `observeState` 里 | 两步裁决 + 「取第一个可进入的」放进 `resolveStartupTarget`（86–98 行），`observeState` 里只剩「拿到 target 就派、拿不到就不派」（123–124 行） | 派单点只剩一个，「至多一条命令」是结构上保证的，不靠两步各自 `return` 的写法纪律；纯函数也更好读 | 把 86–98 行内联回 `observeState`（约 10 行），行为不变 |
| 2 | **多钉 1 条用例（「补」，295 行）** | 合同列 8 条 | 9 条 | 合同口径写明「照常 `record(DEFAULT_INSTANCE_ID)` 写进上次项目（走既有 `record` 路径…不要在这里另写）」—— 8 条里没有一条钉它，补一条把「派命令那一刻不写、进去之后才写、下次启动仍只派一条」钉成事实 | 删一个 `test` |
| 3 | **用例 8 多一枚编译期钉** | 「用 `shouldStartOnboarding({...})` 断言为 `true`（该函数的入参里根本没有活动副本这一项）」 | 运行时断言照合同；另加 `Extract<keyof OnboardingTriggerInput, 'activeInstanceId' \| 'activeId' \| 'instanceId' \| 'projectInstances'> extends never ? true : false`（测试文件 271–279 行，`expect` 在 290 行） | 「入参里根本没有活动副本这一项」是类型层面的事实，运行时断言钉不住它；将来有人往 `OnboardingTriggerInput` 里加活动副本字段，这一行会让 `typecheck:tests` 直接红 | 删 2 行类型 / 常量 + 1 行 `expect` |
| 4 | **`isEnterable` 没有拿给 `record` 路径共用** | 「判定可进入的条件抽成一个小函数，上一步与这一步共用，不要复制两份」 | 只给回落链两步共用；`record` 路径（116 行）保持它原来那句（只排除归档，不看目录） | 合同说的是「上一步与这一步」；`record` 记的是「已经身处其中」，原条件就比「可进入」宽。若强行共用，会改变「活动副本但目录丢失时仍然记录」这个既有行为，属于合同之外的语义变更 | 若父会话要共用：116 行改成 `isEnterable(active)`，一行；需同时确认既有用例不受影响 |

另有两点**不算偏差、如实说明**：

- 沙盒夹具带了 `sandbox: true` / `projectId: 'spx_sandbox'` / `title: '默认沙盒'`（照真实视图的形状），但实现**只认 `instanceId === DEFAULT_INSTANCE_ID`**，不看 `sandbox` 标记 —— 用例 2 钉了精确相等。
- `activeInstanceId` 为 `undefined` 的快照与 `null` 同义（都是「大厅」）—— 这是既有写法 `activeId != null` 的原语义，本单没动。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**，CPU 密集命令串行，每条单独取退出码（重定向到日志文件后再 `echo $?`，不经管道吞掉）。

### 改动前的基线（12:55:42Z – 12:55:51Z，动代码之前）

```
npx jest <合同第 1 条同一串> --runInBand
退出码 0 · Test Suites: 7 passed, 7 total · Tests: 117 passed, 117 total · Time: 8.264 s
```

### 反证（合同清单之外，不计入门禁；证明新用例不是空转）

- **把源码临时换回 HEAD 版本**，跑新测试文件：退出码 1，`Tests: 5 failed, 19 passed` —— 红的是 1 / 5 / 6 / 8 /「补」（真正改变行为的 5 条）；绿的是 2 / 3 / 4 / 7（钉「不许派」「上次项目优先」的回归护栏，新旧代码本就该一样绿）+ 既有 15 条。换回后 `cmp` 逐字节一致，`numstat` 回到 `53 7`。
- **变异检查**：只删掉 `isEnterable` 里 `missing` 那一句再跑：退出码 1，`Tests: 3 failed, 21 passed` —— 红的是**既有**的「未知、归档或缺失 id 不派单」（第 1 步）+ 新用例 3、5（第 2 步）⇒ 两步确实共用同一份条件，不是各抄一份。还原后 `cmp` 逐字节一致。
- 这两步没有单独取时间戳（发生在基线 12:55:51Z 与验收 1 的 13:02:24Z 之间）。

### 1) 受影响 + 架构铁律 Jest（13:02:24Z – 13:02:31Z）

```
npx jest src/app/__tests__/world-navigation-preferences.test.ts src/app/__tests__/onboarding-trigger.test.ts src/app/__tests__/onboarding-host.test.ts src/app/__tests__/onboarding-tour-launch.test.ts src/architecture --runInBand
退出码 0
Test Suites: 7 passed, 7 total
Tests:       126 passed, 126 total
Snapshots:   0 total
Time:        6.84 s
```

分套：`world-navigation-preferences` 24（既有 15 + 新 9）· `onboarding-tour-launch` 52 · `architecture-laws` 14 · `onboarding-host` 20 · `task-engine-boundary` 3 · `onboarding-trigger` 9 · `lint-waivers` 4。基线 117 → 126，+9 即本单 9 条。日志里 warning / deprecation 计数 0。

### 2) 三段 typecheck（13:02:48Z – 13:03:27Z）

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
typecheck 退出码 0 · typecheck:app 退出码 0 · typecheck:tests 退出码 0
```

三份日志里 `error TS` 计数 `0 / 0 / 0`。每段内部先跑 `build:task-engine`，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

（与 task_222 R5 报告一致 ⇒ `packages/task-engine/**` 源码确实没动；`dist/` 不进 `git status`。）

> 过程说明：这一条的 exec 调用在工具的默认让出时限处先返回了一个仍在运行的句柄（前两段已出退出码），我**没有结束回合**，在回合内用 `process poll` 等到第三段出退出码、进程退出（`Process exited with code 0`）之后才继续下一条。

### 3) ESLint（只列源码文件；13:03:43Z）

```
npx eslint --max-warnings 0 src/app/services/world-navigation-preferences.ts
退出码 0，输出 0 行
```

### 4) 空白 / 冲突检查（13:03:43Z – 13:03:47Z）

```
git diff --check  → 退出码 0（无输出）
```

（本报告是未跟踪的新文件，`git diff --check` 不覆盖，另用 `git diff --no-index --check /dev/null reports/weak-model/task_224.md` 单独查过 —— 结果记在终态复跑里。）

### 写范围核对（第一遍验收时）

```
git status --porcelain
 M src/app/__tests__/world-navigation-preferences.test.ts
 M src/app/services/world-navigation-preferences.ts
（+ 本报告 reports/weak-model/task_224.md）
```

⇒ 越界文件数 **0**。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；`node_modules` 符号链接未动；未改 `packages/task-engine/**`；未改任何界面文件；**未跑全量 Jest**（父会话负责）。

---

## 五、未验证项（如实列出）

1. **真机首屏没有看过。** 本单是纯逻辑单，四条验收命令都是单测与静态检查。「清空 localStorage 后启动 ⇒ 首屏真的落在 RTS 画布（默认沙盒）」这句话，我只有单测层面的证据，没有在真实应用里看到。
2. **真机的启动时序没有验证。** `main-entry.ts:1062` 在组合根建好焦点记忆后立刻 `observeState(worldStore.getState())`：若那一刻 `projectInstances` 已定义且 `activeInstanceId` 为空，回落就在这一刻裁决；若尚未定义，就等清单到达的那次广播。两种时序逻辑都被单测覆盖（用例 1 的两段），但真机实际走的是哪一种、service 侧会不会在同一窗口里另行恢复一个活动副本（那样会走「启动时已非空 ⇒ 不派」），本单没有验证。只读追到的证据链：默认沙盒由 `src/app/services/persistence/default-sandbox.ts` 的 `publishProjectInstances` 发布进 `WorldState.projectInstances`，清单**恒含沙盒且排最前**（渲染层调用点 `src/app/services/atlas-instance-service.ts:67`，service 侧 `src/stratix-gateway/service/boot.ts:675`）；`project.enter(DEFAULT_INSTANCE_ID)` 是 core 支持的路径（`src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts:95`「boot：project.enter(DEFAULT_INSTANCE_ID) 能进 ⇒ 存量数据可达」、`restart-recovery-enter.test.ts:177`「重启 → 进默认沙盒」）—— 这两套本单**没有重跑**，只是读了用例名。
3. **进入失败时的表现。** core 对 `project.enter` 的拒绝是广播 `project.enter.failed`、`activeInstanceId` 保持不变（`src/core/runtime.ts:895–900` 的注释）。因为「启动只裁决一次」，失败后不会重试、也不会再退到别的落点 —— 用户停在空态。这是合同口径（只裁决一次）的直接后果；要不要「失败后再试 / 给提示」属于后续切片，本单没做。
4. **向导「可见」没有在真机验证。** 只钉了判定函数的入参不含活动副本（运行时断言 + 编译期钉）。向导挂在独立的 `onboarding-host` 容器（`main-entry.ts:586` / `1605`），「进了沙盒之后向导在界面上仍然压在最上层」这句话本单没有证据。
5. **首启向导建出来的角色归属 —— 一个没有追完的观察，不算结论。** 我只读到三处：① `src/core/runtime.ts:805–815` 的 `character.create` 处理不传 `instanceId`；② 没带 `instanceId` 的角色在落档时按 `?? DEFAULT_INSTANCE_ID` 归默认沙盒（`src/app/services/persistence/character-record.ts:192`）；③ `main-entry.ts:1618–1621` 的注释说「归属由向导屏算好带出来（它才知道当前副本）」。S1 改变的是首启时 `activeInstanceId` 从空变成默认沙盒；从 ① ② 看两条路都落在默认沙盒，但 ③ 那条路我没有追完整条链，也没有真机验证。请父会话在真机验收时顺手看一眼首启建的角色的归属。
6. 全量 Jest 没跑（合同规定父会话负责）。

---

## 终态复跑（本节之前的内容写定后、提交前，最终树含本报告；真实 `date -u`）

合同四条在最终树上按顺序又跑了一遍，全部在回合内等到退出码才跑下一条：

| 命令 | 结果 |
|---|---|
| 1) 受影响 + 架构铁律 Jest | 退出码 0 · `Test Suites: 7 passed, 7 total` · `Tests: 126 passed, 126 total` · `Snapshots: 0 total` · `Time: 5.714 s`（13:09:21Z – 13:09:27Z） |
| 2) `typecheck` / `typecheck:app` / `typecheck:tests` | 退出码 0 / 0 / 0（13:09:42Z – 13:10:18Z）；`error TS` 计数 0 / 0 / 0；fingerprint 三次都是 `96c09f5c…` files=9 |
| 3) `npx eslint --max-warnings 0 src/app/services/world-navigation-preferences.ts` | 退出码 0，输出 0 行（13:10:29Z） |
| 4) `git diff --check` | 退出码 0，无输出（13:10:29Z – 13:10:33Z） |

本报告是未跟踪文件，第 4 条不覆盖它：另查过行尾空白 `grep -cE '[[:space:]]+$'` = 0 行（13:09:21Z）；暂存后再用 `git diff --cached --check` 把三个合同文件一起查，结果见提交说明。

自第一遍验收（13:02:24Z）以来只动过本报告这一份 markdown，两个 `.ts` 文件没有再改。

（终态复跑小节写定于 2026-12-07T13:10:41Z。报告写在提交之前，写不进自己的 commit hash；提交清单以 `git log --oneline -2` 与 `git status --short` 为准。）
