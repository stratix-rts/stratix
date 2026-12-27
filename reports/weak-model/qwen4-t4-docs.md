# 弱模型评测 ④ 文档更新 · 执行报告

- **模型标识**（运行时上下文 Current model identity）：`newapi/qwen4-35b-a3b`
- **完成时间**：2026-12-08T12:20:47Z（`date -u +"%Y-%m-%dT%H:%M:%SZ"`）
- **分支**：`qwen4/t4-docs`，基线 `0325b4d2`（开工时 `origin/master` 已漂移至 `7174b163`，见「偏差」①）
- **运行时**：node `v23.11.1`（`env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v` 作证，未用 `mise exec --`）

## 一、改动清单（只有一处）

### 改动 1：`docs/rubric/agent_task_115_skin_system.md` 第 66–68 行（原 66–67 行）

**纪律结论原样保留**（「皮肤不进 WorldState」），只换**依据**。

**原文**（改前，`grep -n` 命中第 66 行）：

```
1. **皮肤不进 WorldState**：皮肤是**每客户端本地**的展示偏好 —— `core/types.ts` 的 SettingsView
   注早已冻结这条。core 只「接地」命令，不落状态；token 也在本机 DOM 上，core 无从插手。
```

问题：`SettingsView` 已被 task_130 从契约删除，读者去 `core/types.ts` 找不到该符号。

**现状实证**（父会话结论经本轮独立复核，全部来自 `grep -n` 真实输出）：

- `git grep -n 'SettingsView' origin/master -- src/core/types.ts` → 仅 3 处命中，全在注释里：
  - `origin/master:src/core/types.ts:525`：`//   v3.5 曾在契约里留过 SettingsView { soundEnabled, notificationsEnabled } +`
  - `origin/master:src/core/types.ts:535`：`//   ⇒ 处置：**删**（SettingsView / BooleanPreferenceKey / DEFAULT_SETTINGS /`
  - `origin/master:src/core/types.ts:576`：` *     已**删除**（含 SettingsView / BooleanPreferenceKey / DEFAULT_SETTINGS /`
- `git log --oneline -S 'export interface SettingsView' origin/master -- src/core/types.ts` → `85a6ed75 v3.7(130): 音效单键收敛+契约死字段处置`（即 task_130 的删除提交，在 origin/master 上）。
- 当前口径的真实落点（`src/core/types.ts`，`grep -n` 抄录）：
  - `521:// 用户偏好（@since v3.7，task_130 —— 契约里的偏好视图已删，偏好全部走 localStorage）`
  - `534://   ⇒ 契约里留着它们只会误导后来者「以为偏好走总线」—— 死字段比没有字段更坏。`
  - `537://   偏好的唯一真相源现在在**本机持久层**（localStorage），键名冻结在各处的常量里：`
  - `540://   ★ 皮肤（theme.set）同样不在契约里：它是每客户端本地的展示偏好，由 hud bridge 消费。`

**改后文本**（改后 `grep -n` 命中 66/67/68 行）：

```
1. **皮肤不进 WorldState**：皮肤是**每客户端本地**的展示偏好 —— task_130 已把契约里的偏好视图整块删除（注释原话：死字段比没有字段更坏），
   `src/core/types.ts` 的「用户偏好」注冻结了口径：偏好的唯一真相源在本机持久层
   （localStorage），键名冻结在 core 常量里，皮肤（theme.set）同样不进契约。core 只 「接地」命令，不落状态；token 也在本机 DOM 上，core 无从插手。
```

每条依据的落点：task_130 删除决定 → `src/core/types.ts:521,534-536`（提交 `85a6ed75`）；唯一真相源在本机持久层 → `src/core/types.ts:537`；键名冻结在 core 常量 → `src/core/types.ts:537-539`（三个 KEY 常量：`STRATIX_CONTEXT_TOGGLE_KEY`:549、`STRATIX_NAMETAGS_TOGGLE_KEY`:559、`STRATIX_NOTIFICATIONS_TOGGLE_KEY`:580）；皮肤不进契约 → `src/core/types.ts:540`。未编造任何代码里没有的东西。

## 二、准确性核对结论：**无其它过期引用**

逐条核对文档内全部可能过期的符号/文件/口径：

| 文档提及 | 位置 | 现状 | 结论 |
|---|---|---|---|
| `SettingsView` | 原 66 行 | 已删（仅存注释） | **已修**（改动 1） |
| `settings-screen` / `settings-screen.ts` / `settings-screen.test.ts` | 15、30、36、71 行 | `src/hud/screens/settings-screen.ts` 仍存在（`test -f` OK） | 存活，指 HUD 文件而非已删契约符号 |
| `WorldState`（「不写 WorldState」「皮肤不进 WorldState」） | 58、66 行 | `WorldState` 是存活类型；纪律 66 行保留 | 存活（验收禁的是 `WorldState.settings`，非 `WorldState`） |
| `theme.set`（9 处） | 全文 | `src/core/runtime.ts:963` 仍有 `case 'theme.set':` 接地 | 存活 |
| `SKIN_STORAGE_KEY` / `stratix.skin` | 69-70、数据流图 | `src/core/theme/skin-registry.ts:120: export const SKIN_STORAGE_KEY = 'stratix.skin';` | 存活 |
| 改动清单 8 个 src 文件 | 22-40 行 | `test -f` 全部 OK（skin-registry / runtime / types / theme-controller / bus-adapter / main-screen / settings-screen / main-entry） | 存活 |
| `localStorage['stratix.skin']` 记忆口径 | 数据流图、验证节 | 与 `skin-registry.ts:120` 及 types.ts:540 口径一致 | 存活 |

文档中没有 `BooleanPreferenceKey` / `DEFAULT_SETTINGS` / `WorldState.settings` / `settings.set` 的其它命中（改前全量 `grep -n` 只命中 66 行一处）。

## 三、验收命令真实输出

以下为本轮（最后一次内容改动之后、提交之前）按合同顺序的真实运行输出。其中 `git diff 0325b4d2..HEAD` 三条在提交前用等价的工作区差分 `git diff 0325b4d2` 运行（本分支只有这一个提交，工作区内容 == 提交后 HEAD 内容，两者输出逐字节相同；提交后又用合同原文的 `0325b4d2..HEAD` 形式复核过一遍，结果一致，见父会话回执）。

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
--- 1. 文档里不得再有指向已删除符号的引用 ---
$ grep -nE 'SettingsView|BooleanPreferenceKey|DEFAULT_SETTINGS|WorldState\.settings|settings\.set' docs/rubric/agent_task_115_skin_system.md
（零输出）
stale-ref-grep EXIT=1 (期望 1 = 零命中)  ✓
--- 2. 纪律本身必须还在 ---
$ grep -n '皮肤不进 WorldState' docs/rubric/agent_task_115_skin_system.md
66:1. **皮肤不进 WorldState**：皮肤是**每客户端本地**的展示偏好 —— task_130 已把契约里的偏好视图整块删除（注释原话：死字段比没有字段更坏），
discipline-grep EXIT=0 (期望 0 = 命中)  ✓
--- 3. 文档行数变化（只许小改） ---
$ git diff 0325b4d2 --stat -- docs/rubric/agent_task_115_skin_system.md
 docs/rubric/agent_task_115_skin_system.md | 5 +++--
 1 file changed, 3 insertions(+), 2 deletions(-)
--- 4. 其它 docs/src 零改动 ---
$ git diff 0325b4d2 --name-only | grep -vE 'docs/rubric/agent_task_115_skin_system.md|reports/weak-model/qwen4-t4-docs.md'
（零输出）
SCOPE_OK (无越界文件)  ✓
--- 5. 代码零改动 ---
$ git diff 0325b4d2 --name-only -- src/ | head
（零输出）
(上面为空 = src 零改动)  ✓
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc --noEmit
typecheck EXIT=0 (期望 0)  ✓（日志 /tmp/qwen4_t4_typecheck.log 为 0 行）
```

注：typecheck 在**环境修复前**曾红过一次（EXIT=2，76 行错误），原因是基线环境缺陷而非本任务改动，详见「偏差」②；修复后重跑为上面的 EXIT=0。

## 四、偏差（合同没覆盖、我自裁的地方）

1. **基线漂移**：开工时 `git rev-parse --short origin/master` = `7174b163`，比派单基线 `0325b4d2` 多 3 个提交（`73460e3c` 审查发现治理模块、`8517b990` 其报告、`7174b163` 合并）。`git log --oneline 0325b4d2..origin/master -- docs/rubric/agent_task_115_skin_system.md src/core/types.ts` 零命中，`git diff --name-only 0325b4d2..origin/master` 的 13 个文件均不在写范围 → 无合并冲突风险，未做合并树试跑、未 rebase、未改基线。
2. **环境修复（typecheck 前置）**：worktree 的 `node_modules` 是指向主检出 `/home/hotjp/Work/stratix/node_modules` 的符号链接（19:02 由上游建好），其中缺 `@stratix-rts/task-engine`（`package.json:100` 的 `file:packages/task-engine` 工作区依赖，package-lock.json:3397 本应有该条目），且 `packages/task-engine/dist` 未构建 → `npx tsc --noEmit` 红 76 行（TS2307 找不到模块 + 级联的 TS7006/TS2366）。修复动作（均落在 gitignore 区域，`git status` 全程干净，未碰任何被跟踪文件）：
   - `npx tsc -p packages/task-engine/tsconfig.json` 构建出 `packages/task-engine/dist/cjs/index.d.ts`（`dist/` 在 .gitignore:8）；
   - 把 `node_modules/@stratix-rts/task-engine` 符号链接改指向本 worktree 的 `packages/task-engine` 绝对路径（先建的相对链接 `../../packages/task-engine` 因 node_modules 共享而悬空——主检出没有 `packages/` 目录）。
   - 修复后 typecheck EXIT=0，证明那 76 行错误（含 4 处 TS2366）全是级联，master 代码本身类型干净。该链接在主检出侧是惰性的（主检出 HEAD `5466e828` 的 src 不 import 该包）；worktree 退役时若嫌其悬空可删。
3. **git diff 命令形式**：合同验收用 `0325b4d2..HEAD`，但报告必须进同一个提交，存在先有报告还是先有 HEAD 的鸡生蛋问题。提交前用工作区差分 `git diff 0325b4d2`（内容等价）跑并如实抄录；提交后按合同原文形式复核，输出一致。
4. **行数**：纪律段由 2 行（66-67）变 3 行（66-68），`+3/-2`，属「小改」；未动其它章节、表格、代码块、章节编号。

## 五、轮数与诚实声明

- **一次通过 / 返修轮数**：交付内容一次通过（返修轮数 0）；一次通过率**待父会话复核**。施工中途 typecheck 红过一次，归因为环境缺陷（偏差②），修复环境后全绿，不构成对交付物的返修。
- **越界次数**：0（未改任何写范围外的被跟踪文件；环境修复仅涉及 gitignore 的 `node_modules/` 与 `dist/` 区域）。
- **人工介入次数**：0。
- 未 push、未 merge、未 rebase、未 amend、未动 master。
