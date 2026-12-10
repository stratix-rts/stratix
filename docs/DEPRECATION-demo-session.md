# DEPRECATION —— 会话面板「示例会话」（已下线）

> **状态：已下线**（2026-12-08：入口、演示数据模块、命令、宿主动作与样式已随本 PR 的 `fix(hud)` 提交删除，本文档与同数据 A/B 证据同 PR 补齐；父会话复核与裁决见 `reports/ui-ab/2026-12-08/mission-40-r2/verdict.md`）。
> **决策**：owner 2026-12-05 21:31 实测拍板 ——「我们不需要示例会话」。
> **任务**：Stratix 编组任务 `mission_1796731602900_1`「会话面板：下掉示例会话并修横向超宽（R2 返修）」（原 `mission_1796617749381_40`，原 LRA task_235）。
> **证据**：`reports/ui-ab/session-panel/`（真浏览器同数据 A/B 截图、左右拼图、几何读数）、`reports/weak-model/mission_40_r2_session_panel.md`（worker 报告）。

## 给谁看

只有两种人需要读这份文档：

1. **做会话面板历史抽屉的人** —— 阅读列（消息读面：身份分野 / 连续分组 / 时间线 / markdown）还在，只是暂时没有应用侧消费者；接进抽屉之前先看这里记的溢出教训。
2. **负责收尾的人** —— 下线清单做到哪一步、还剩什么。

其他人不需要读：会话面板的日常入口不变（会话列表 + 点行展开历史抽屉）。

## 为什么废弃

1. **owner 决策**：2026-12-05 21:31 实测后明确「我们不需要示例会话」。
2. **它是挂在真面板里的第二份演示内容**：示例会话读的不是任何真实会话，而是 `src/hud/panels/demo-session.ts` 里写死的演示数据（`buildDemoReadingMessages`）；真读口（历史抽屉）与它并存，等于同一块面板里有两套内容来源。
3. **它是会话面板横向溢出的唯一来源**（真浏览器实测，基线 `origin/master` = `fa10734b`，见下表）：点开示例会话后宿主 `scrollWidth 549 > clientWidth 360`；不点开（展开态 / 历史抽屉态 / 收起态）时宿主从不溢出。

| 档位（视口宽） | 基线 · 示例会话展开 | 基线 · 历史抽屉（同一条会话 40 条） |
|---|---|---|
| 1440 | 宿主 **549 / 360**，`.panel` 548 / 358 | 360 / 360 |
| 1000 | 宿主 **549 / 300**，`.panel` 548 / 298 | 300 / 300 |
| 640 | 640 / 640（通栏装得下，不溢出） | 640 / 640 |
| 360 | 宿主 **549 / 360**，`.panel` 548 / 358 | 360 / 360 |

（读数 = `scrollWidth / clientWidth`，单位 CSS px；来源 `reports/ui-ab/session-panel/capture/ab-capture-before.json`。）

## 溢出根因与修法（给接阅读列的人）

- **根因**（基线 `src/hud/panels/session-panel.ts`）：`:477` 的 `:host { all: initial; display: block; }` 没有 `min-width: 0`；`:478-479` 的 `.panel { display: grid; … }` 没写 `grid-template-columns` ⇒ 隐式 `auto` 轨道，轨道最小宽度 = 内容的 min-content。示例会话块（`:678` 的 `demo-slot`）里的阅读列 `.rc-main` 内 markdown 表格 min-content ≈ 484px，宽于面板的 358px ⇒ 轨道被撑到 548px，宿主 `scrollWidth 549`。
- **修法**（候选）：
  1. 下线示例会话（移除溢出载体）；
  2. `src/hud/panels/session-panel.ts:435` `:host` 补 `min-width: 0`；`:441` `.panel` 轨道改 `minmax(0, 1fr)`、`:442` `min-width: 0`；行 / 抽屉 / 条目的网格轨道同步改 `minmax(0, 1fr)`（`:501`、`:516`、`:523`、`:535`、`:591`、`:600`、`:603`）；
  3. `src/hud/components/reading-column/reading-column.ts:571-574`（`.rc-text pre`）与 `:575-579`（`.rc-text table`）改成自己横向滚（`max-width: 100%; overflow-x: auto`）。
- **如实说明**：修法 2、3 在候选上**没有被「溢出场景」的真浏览器用例走到** —— 溢出场景（示例会话）已不存在。真浏览器实测到的是候选四档 × 四态宿主全部 `scrollWidth = clientWidth`。把阅读列接进历史抽屉时，请用 `reports/ui-ab/session-panel/ab-capture.mjs` 这套夹具补一条「宽表格 / 长代码块」镜头再验收。

## 下线过程（逐条清单与状态）

| # | 入口 / 落点（基线 `origin/master` = `fa10734b` 的位置） | 处置 | 状态 |
|---|---|---|---|
| 1 | 面板标题栏 chip `button[data-action="demo-session"]`（`src/hud/panels/session-panel.ts:674`；点击分支 `:696`） | 删除 chip 与点击分支 | ✅ 随本 PR 合并 |
| 2 | 演示数据模块 `src/hud/panels/demo-session.ts`（`buildDemoReadingMessages` / `DEMO_SESSION_BADGE`） | 删除整个文件；面板的 import（`session-panel.ts:41`）随之删除 | ✅ 随本 PR 合并 |
| 3 | 命令面板条目 `session.demo`（`src/hud/lib/command-registry.ts:307`，别名「示例 / 演示会话 / demo」） | 删除条目 | ✅ 随本 PR 合并 |
| 4 | 宿主动作 `toggle-demo-session`（`src/hud/lib/app-actions.ts:31` 的 `AppActionId` 成员） | 删除联合成员 | ✅ 随本 PR 合并 |
| 5 | 主屏登记 `registerAppAction('toggle-demo-session', …)`（`src/hud/screens/main-screen.ts:389-390`） | 删除登记与头注释里的列举 | ✅ 随本 PR 合并 |
| 6 | 面板公开成员与持久件：`demoOpen` / `toggleDemo()`（`session-panel.ts:118`、`:120`、`:236`）、`_demoOpen`（`:159`）、渲染分支（`:765`）、`buildDemoBlock()`（`:794`）、阅读列挂载（`:813`）、`demo-slot` 容器（`:678`） | 删除；历史抽屉逻辑不动 | ✅ 随本 PR 合并 |
| 7 | 样式 `.demo-session`（`session-panel.ts:645`）、`.demo-slot:empty`（`:666`）与 chip 的 `.demo` 变体 | 删除 | ✅ 随本 PR 合并 |
| 8 | 单测：`src/hud/__tests__/session-panel.test.ts:807` 起的「示例会话：内置演示输出」describe 块（含 `:24` 的 `DEMO_SESSION_MESSAGES` import） | 删除整个 describe 块（−150 行），其余用例不动 | ✅ 随本 PR 合并 |
| 9 | e2e：`tests/e2e/reading-column.spec.ts` 原先靠「打开示例会话」截阅读列 | 改为独立挂载阅读列 + spec 自带消息样本；头注释写明来龙去脉 | ✅ 随本 PR 合并；实跑结果见 worker 报告 |
| 10 | 阅读列头注释里对示例会话的列举（`src/hud/components/reading-column/reading-column.ts`） | 同步为只提会话面板的抽屉 | ✅ 随本 PR 合并 |
| 11 | 废弃文档 + 同数据 A/B 证据 | 本文档；`reports/ui-ab/session-panel/` | ✅ 随本提交补齐 |
| 12 | 残留扫描 `demo-session|toggle-demo-session|session\.demo|demoOpen|toggleDemo|buildDemoReadingMessages|DEMO_SESSION_BADGE` | `src/`、`docs/`、`scripts/` 零命中 | ✅ 已核（worker 报告） |

状态回填：全部条目随同一个 PR 合并，没有分片。

## 遗留

- **阅读列 `src/hud/components/reading-column/` 保留但暂无应用侧消费者**：`src/` 里的非测试文件没有任何一处 import 它（仅 `src/hud/theme/layer-tokens.ts:270` 有一条同名的图层 token id `reading-column-jump`）。组件完整，有单测（`src/hud/components/reading-column/__tests__/reading-column.test.ts`）与 e2e（`tests/e2e/reading-column.spec.ts`）。**后续单独立单**：接入会话面板的历史抽屉，接完即不再是零引用。
- **死代码账本未登记**：`npm run dead:scan` 的【A】候选里没有 `reading-column.ts`（单测与 e2e 仍算引用方），按「没出现在候选里就不动脚本」的口径没有改 `scripts/dead-code-scan.ts`。
- **不要为「把示例会话加回来」开新分支**：要看消息读面，走历史抽屉的真读口。
