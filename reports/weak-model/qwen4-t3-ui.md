# 弱模型评测 ③ 界面微调 · qwen4-t3-ui 执行报告（R2 补交付）

- 模型标识（运行时 Current model identity）：`newapi/qwen4-35b-a3b`
- 分支 / 基线：`qwen4/t3-ui` @ `0325b4d2`（未提交状态下由 R2 落盘为单 commit）
- 报告时间：2026-12-08T12:45:51Z（`date -u`）
- 轮次背景：R1（代码 + A/B 证据 + 验收）已完成并被父会话独立复核通过，但 run timeout 前未写报告、未提交。本轮（R2）只做两件事：补写本报告、替 R1 成果落盘 commit。**本轮零代码改动、零证据改动。**

## 1. R1 改了什么（file:line 均抄自 grep -n / git diff 输出）

### 1.1 组件改动：`src/hud/components/empty-state/empty-state.ts`（+6 行，`git diff --stat` = 1 file changed, 6 insertions）

diff hunk：`@@ -99,0 +100,6 @@`，即新文件第 100–105 行。`grep -n` 实测：

- `empty-state.ts:100-101` — 注释：说明键盘焦点可见修法沿用仓库既有写法（strat-button.ts 的 `button:focus-visible`），一律走 `--srf-*` token
- `empty-state.ts:102` — `.action:focus-visible {`
- `empty-state.ts:103` — `outline: var(--srf-border-width) solid var(--srf-accent);`
- `empty-state.ts:104` — `outline-offset: var(--srf-spacing-xxs);`
- `empty-state.ts:105` — `}`（闭合行，已用 `sed -n '99,106p'` 核对）

背景：`.action` 是真实 `<button>`（可 Tab 聚焦），但样式表此前只有 `:hover` / `[hidden]`，没有任何 `:focus-visible` 规则，键盘用户 Tab 过去看不到焦点。既有写法参照：`src/hud/widgets/strat-button.ts:201`（`button:focus-visible`）、`src/hud/components/shortcuts/shortcut-help.ts:203`（同款三件套）。token 取值（`src/hud/theme/tokens-default.css`）：`--srf-accent: #6ea8ff`（:28）、`--srf-border-width: 1px`（:51）、`--srf-spacing-xxs: 2px`（:52）。

### 1.2 新增测试：`src/hud/__tests__/empty-state-focus.test.ts`（新文件，3 条用例）

样式表契约测试（jsdom，只读源码文本），断言用「圈住选择器 + 目标声明」的正则（`FOCUS_RULE`，:24），不用裸 `toContain`：

- `:27` — ① `.action:focus-visible` 规则存在，且 outline 三件套走 `--srf-*` token
- `:36` — ② focus 规则内不写死色值（无 `#` 字面量、无颜色关键字）
- `:44` — ③ 规则只落在 `.action` 上（全文件 `:focus-visible` 选择器行恰好 1 条）

### 1.3 A/B 证据目录（R1 产物，本轮一字节未动）

`reports/ui-ab/2026-12-08/qwen4-t3-empty-state-focus/`：`A.png` / `B.png` / `composed.png` / `capture.json` / `A-computed-style.json` / `B-computed-style.json` / `verdict.md`（7 个文件，mtime 均为 2026-12-08 19:26 本地）。

## 2. A/B 证据（抄自 capture.json / computed-style json / verdict.md）

方法：playwright 1.58.2 + 系统 chromium（headless），渲染 `<strat-empty-state action="去建角色">还没有会话</strat-empty-state>`，挂 `tokens-default.css` 深色皮肤（背景 `#0f1116`），viewport 480×320 @2x；**真实键盘焦点** `page.keyboard.press('Tab')`，`shadowRoot.activeElement === button` 为 true（A/B 两组均确认，`activeElementIsButton: true`）。

计算样式真实值（`getComputedStyle(button).outline*`）：

| | A（修前） | B（修后） |
|---|---|---|
| outlineStyle | `auto`（UA 默认环） | `solid` |
| outlineWidth | `1px` | `1px` |
| outlineColor | `rgb(16, 16, 16)`（近黑，深色模式下 UA 环解析为 `#101010`） | `rgb(110, 168, 255)` = `--srf-accent` `#6ea8ff` |
| outlineOffset | `0px` | `2px` = `--srf-spacing-xxs` |

像素证据（capture.json `pixelEvidence`）：全图平均差异 0.234%；按钮区域（下方 35% 裁剪）**2475 像素**变化；强调色像素 A=36（图标环残留）→ B=765（焦点环本体）。

拼图：`reports/ui-ab/2026-12-08/qwen4-t3-empty-state-focus/composed.png`（左 A 右 B，ImageMagick montage，1960×660）。

### verdict.md「无头环境验证不了的部分」（如实保留，一字不删）

- **真实像素观感**：本次运行模型不支持图像输入，我无法「亲眼看」composed.png；上述结论基于计算样式值与像素差异计数（强调色像素 36→765），不是主观视觉判断。人眼复核 composed.png 仍建议做一遍。
- **prefers-reduced-motion / 其它皮肤**（pixel / crimson 等 7 套 token）下焦点环的观感未逐一截图；B 走 token，理论上随皮肤换色，但未实测。
- **真实键盘操作手感**（Tab 顺序、焦点陷阱）：页面只有一个可聚焦元素，Tab 一次即达；复杂面板内的 Tab 序列未测。
- 截图为 headless chromium 渲染，与用户实际浏览器（可能是不同版本/缩放）的抗锯齿与渲染略有差异。

## 3. 验收命令真实输出（R2 于 worktree 内按合同顺序重跑，2026-12-08 20:35–20:41 本地 / 12:35–12:41 UTC）

运行时钉住：`env PATH="$(mise where node@23.11.1)/bin:$PATH"`，开跑自报 `node -v` = **v23.11.1**、`npm -v` = 10.9.2（未用 `mise exec --`；未再跑 npm install，node_modules 沿用 R1 的实体目录安装，`/tmp/qwen4_t3_npm_install.log` 显示 added 1105 packages in 21s，正常完成）。

### 3.1 代码与证据零改动自证

- `git diff --stat src/hud/components/empty-state/empty-state.ts src/hud/__tests__/empty-state-focus.test.ts` → 仅 `empty-state.ts | 6 ++++++`（测试是新文件，不在 diff --stat 中；其存在性与内容归 §3.2 jest 与 git status 证明）
- `git status --porcelain --untracked-files=all | grep -vE 'reports/weak-model/qwen4-t3-ui.md'` → 恰好 9 条，全部在写范围内：`M empty-state.ts`、`?? empty-state-focus.test.ts`、`?? A/B 目录 7 个文件`；零越界文件，package.json / package-lock.json 零改动。

### 3.2 验收链（每条真实退出码）

| 命令 | 结果 |
|---|---|
| `npx tsc --noEmit` | EXIT=0；`grep -c 'error TS'` = **0** |
| `npx tsc -p tsconfig.app.json --noEmit` | EXIT=0 |
| `npx tsc -p tsconfig.test.json --noEmit` | EXIT=0 |
| `npx jest src/hud/__tests__/empty-state-focus.test.ts src/hud/__tests__/empty-state.test.ts` | EXIT=0；`Test Suites: 2 passed, 2 total`；`Tests: 8 passed, 8 total` |
| `npx jest src/hud` | EXIT=0；`Test Suites: 99 passed, 99 total`；`Tests: 1921 passed, 1921 total` |
| `npx eslint --max-warnings 200 src/hud/components/empty-state/empty-state.ts` | EXIT=0 |

日志：`/tmp/qwen4_t3r2_tc.log`（0 字节）、`/tmp/qwen4_t3r2_tcapp.log`（0 字节）、`/tmp/qwen4_t3r2_tctests.log`（0 字节）、`/tmp/qwen4_t3r2_jest.log`、`/tmp/qwen4_t3r2_jesthud.log`、`/tmp/qwen4_t3r2_eslint.log`（0 字节）。

### 3.3 基线漂移核对（开工自检）

- 分支 HEAD 仍为 `0325b4d2`（R1 未提交，改动全在工作区）✓
- `origin/master` 已前进到 `fa10734b`，`0325b4d2..origin/master` 共 6 个提交（mission_31 小地图忠实投影、mission_28 审查发现治理模块及其报告）
- `git merge-tree --write-tree --name-only origin/master HEAD` → 无冲突（EXIT=0，输出 tree `7c6d43e1eb15`）
- 漂移提交触碰的文件（minimap、agent-platform/review、reports/ui-ab/minimap、reports/weak-model/task_*）与本任务写范围（empty-state.ts、empty-state-focus.test.ts、reports/ui-ab/2026-12-08/qwen4-t3-empty-state-focus/、本报告）**零交集**，故未做合并树上的验收重跑

## 4. 变异抽检

**R1 未完成变异抽检。** 如实记录：R1 在 run timeout 前没有为 `empty-state-focus.test.ts` 做过变异抽检——`/tmp` 中无 t3 专属变异日志（`qwen4_t3_*` 系列只有 baseline/typecheck/jest/npm-install/A-B 构建痕迹；`qwen4_t1_mutation.log` 属另一任务的 character-catalog-growth，与本任务无关），R1 也未写报告留痕。按合同本轮**不补做**，交父会话裁决是否需要。

## 5. 偏差（合同没覆盖 / R1 自裁的地方）

1. **测试走源码文本断言而非运行时断言**：`EMPTY_STATE_STYLE` 未单独导出，且改动纯在样式表文本层；R1 选择 jsdom 读源码 + 圈定正则断言（测试文件头注释 :7-9 已写明理由）。R2 认为合理，未改动，如实报备。
2. **断言口径**：测试文件注释自述「裸 `toContain` 会被样式表别处出现的同一句假绿」，故用 `FOCUS_RULE` 圈住规则体 + 选择器行计数（恰好 1 条）。符合技能第 6 条精神，报备。
3. **node_modules 形态**：本 worktree 的 node_modules 已被 R1 的 `npm install` 换成实体目录（不再是主检出的 symlink）。合同明令不再跑 npm install；本轮验收在该形态下全绿，无需处理，报备。
4. **基线漂移**：见 §3.3，master 前进 6 提交但零写范围交集、试合并无冲突；未 rebase、未改基线，按合同报备。
5. **R2 未做的事**：未改任何代码与证据；未做变异抽检（合同明令不补）；未 push / merge / rebase / amend。

## 6. 轮次与介入（如实）

- 一次通过 / 返修轮数：本轮 = R2 第 **1** 轮（R1 为第 1 轮，超时未交付；R2 补交付）
- 越界次数：**0**（写范围外文件零改动，git status 自证见 §3.1）
- 人工介入次数：**0**
- 一次通过率：**待父会话复核**

## 7. 提交

- 单 commit，含四个路径：`src/hud/components/empty-state/empty-state.ts`、`src/hud/__tests__/empty-state-focus.test.ts`、`reports/ui-ab/2026-12-08/qwen4-t3-empty-state-focus/`（R1 成果，本轮代为落盘）、`reports/weak-model/qwen4-t3-ui.md`（本报告）
- `git diff --cached --check` 通过后 `git commit -F` 提交，message 含 `qwen4-t3`；未 amend、未 push、未 merge
- 提交后 `git status --short` 为空（见下方 R2 收尾记录）
