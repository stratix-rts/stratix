# Atlas 下线 S7 —— 删除 Atlas 页与死引用（mission_1796687228840_16 / S7）执行报告

先把状态画清楚：页面删了、三样东西搬了家、死引用扫描守在门口。

## 执行事实

- 任务：`mission_1796687228840_16` 的 **S7**（通道 worker：砌墨）。
- 时间（实跑 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）：2026-12-08T00:43:26Z
- 模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）。
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（`.mise.toml` / `.nvmrc` 均钉 23.11.1；每条命令前置
  `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）。
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796690163888_13/worktree`，
  分支 `autopilot/mission-atlas-s7-remove`，施工前 HEAD = `e6d82a50`（= `autopilot/mission-atlas-s6-final`）；
  `git log --oneline -8` 可见 S6-1 `a14a6006` / S6-2a `39aed76e` / S6-2b `3f6585c7`；开工时 `git status --short` 为空。
- 基线漂移：`origin/master` = `6d081188`，merge-base = `8368f739`，其后 2 个提交（`6d081188`、`db54fdae`）
  只新增 `reports/weak-model/mission_context_release.md` 与 `reports/weak-model/mission_gap_ledger_release.md`，
  与写范围无重叠。只读试合并 `git merge-tree --write-tree --name-only origin/master HEAD` exit 0、
  无冲突文件（tree `6ab9a4ab`）。未 rebase、未改基线。
- 轮数：首轮；返修轮数 = 0。一次通过率：待父会话复核。
- 写范围外改动文件数 = 0。

## 落盘

`git apply --check <补丁>`：**exit 0，输出为空（0 字节）**。`git apply <补丁>`：exit 0，输出为空。
落盘后 `git status --short`（与合同逐项一致）：

```
 M docs/DEPRECATION-atlas.md
 M docs/README.md
 M scripts/demo-mode-m0-acceptance.ts
 M src/app/__tests__/project-drawer-wiring.test.ts
 M src/app/main/main-entry.ts
 M src/app/services/atlas-gateway-port.ts
 D src/hud/__tests__/atlas-screen.test.ts
 M src/hud/__tests__/project-drawer.test.ts
 M src/hud/panels/command-panel.ts
 M src/hud/panels/project-drawer-catalog.ts
 M src/hud/panels/project-drawer.ts
 D src/hud/screens/atlas-catalog.ts
 D src/hud/screens/atlas-screen.ts
?? src/app/__tests__/atlas-screen-removed.test.ts
?? src/hud/lib/atlas-focus-event.ts
?? src/hud/panels/atlas-catalog.ts
```

文件清单（15 个，+226 / −1652，`git apply --stat` 与合同一致）：

- 删除：`src/hud/screens/atlas-screen.ts`（862 行）、`src/hud/__tests__/atlas-screen.test.ts`（723 行）。
- 改名：`src/hud/screens/atlas-catalog.ts` → `src/hud/panels/atlas-catalog.ts`。
- 新增：`src/hud/lib/atlas-focus-event.ts`、`src/app/__tests__/atlas-screen-removed.test.ts`。
- 修改：`scripts/demo-mode-m0-acceptance.ts`、`src/app/main/main-entry.ts`、`src/app/services/atlas-gateway-port.ts`、
  `src/hud/panels/command-panel.ts`、`src/hud/panels/project-drawer.ts`、`src/hud/panels/project-drawer-catalog.ts`、
  `src/hud/__tests__/project-drawer.test.ts`、`src/app/__tests__/project-drawer-wiring.test.ts`、
  `docs/DEPRECATION-atlas.md`、`docs/README.md`。

反向核对：三处变异全部还原后 `git apply --check -R <补丁>` exit 0 ⇒ 工作区恰好等于补丁后状态。

## 验收（最后一轮，2026-12-08T00:40:05Z – 00:41:37Z，全部在变异还原之后，按合同顺序）

1. `npx jest <六个路径> --runInBand` ⇒ **exit 0**；`Test Suites: 9 passed, 9 total`；`Tests: 155 passed, 155 total`；
   `Snapshots: 0 total`；`Time: 15.107 s`。
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` ⇒ 整链 **exit 0**；三个脚本都实际跑到
   （日志里 `typecheck` / `typecheck:app` / `typecheck:tests` 三段头齐全），`error TS` 0 行。
3. `npx eslint --max-warnings 0 <七个文件>` ⇒ **exit 0**，输出 0 字节。
4. `git diff --check` ⇒ **exit 0**，无输出。

基线对照：落盘前同一条 jest exit 0，`8 passed` 套 / `149` 条；新测试文件还不存在时 Jest 没有报
`No tests found`（多路径模式，其余模式命中套件）。落盘后 `9` 套 `155` 条，增量 6 = 死引用扫描 3 条 +
抽屉用例 18（1 条）+ 接线 2 条（用 `test(` 写的）。

## 变异抽检（3 处，3 处全部被杀）

每处：`cp` 备份 → `perl -0pi` 改 → `diff -q` 确认已改上 → 跑第 1 条验收 → `cp` 还原 → `cmp` 一致（exit 0）。

- ① `src/hud/panels/project-drawer.ts:586` 守门改成 `if (card.currentTaskId && !card.currentTaskId) {`
  ⇒ jest exit 1，`Tests: 1 failed, 154 passed, 155 total`，红的正是
  `18 进入 ⇒ 另发 ATLAS_FOCUS_EVENT（…）；没有当前任务的项目不发；当前项目行不发`。**杀死**。
- ② `src/app/main/main-entry.ts:938` 改成 `hudSide.addEventListener(ATLAS_FOCUS_EVENT, onAtlasFocus);`
  ⇒ jest exit 1，`1 failed, 154 passed`，红的是接线用例
  `镜头推进监听挂在抽屉元素上（原 Atlas 卡片双击事件，task_226 / S7）；收尾时摘掉`。**杀死**。
- ③ `src/hud/panels/command-panel.ts:111` 注释改回 `照 atlas-screen 的 _copilotInteraction`
  ⇒ jest exit 1，`1 failed, 154 passed`，红的是
  `src（非测试源码）与 scripts 里没有 Atlas 页的死引用`。**杀死**。
  （合同写「任一处」；原文在该文件有 2 处——111、1917 行——只改了 111 行那一处。）

## 剩余引用扫描（补充证据）

`grep -rnE "atlas-screen'|screens/atlas-catalog" src scripts --include=*.ts`，排除写范围内两个带否定断言的测试文件：**0 行**。
（无命中）

## 偏差与自裁

- **无**。补丁之外没有改任何东西；未 push、未开 PR、未 merge / rebase / amend；未改依赖与 lockfile。
- 施工中的红灯只有三次变异运行（各 exit 1，均为预期，已还原）。另：对账新增用例数的第一条 grep 正则写错报错，
  换写法重数后对上（6 条），不涉及交付物。

## 提交前检查

- 只暂存写范围 16 个路径（补丁 15 + 本报告），`git diff --cached --check` 在暂存后执行。
