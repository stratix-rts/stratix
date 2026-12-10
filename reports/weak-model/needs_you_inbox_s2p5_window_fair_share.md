# 「需要你」收件箱 S2.5：窗口按类别保底 —— worker 报告

- 任务号：`task_1796780416387_8`（取自派单信封【任务工作区】段，与 worktree 目录名一致；数据目录 `world-snapshot.json` 里 `grep -c -F 'task_1796780416387_8'` = 0，**没能在快照里二次核实**）
- 编组：`mission_1796779051391_1`（`world-snapshot.json` 里的标题是「「需要你」收件箱窗口按类别保底：积压 74 条待确认编组时，新进的批准 / 提问被挤出前 20 条」）
- 角色：筑衡（OpenClaw 通道）；第 1 轮；一次通过率：待父会话复核
- 自报模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）
- 耗时：**不自报起止时间，以 Stratix 时间戳为准**。只留命令实际打印的时钟读数供对照：全量 jest 前 `uptime` 打印 09:50:27，合并树复验最后一步 `date -u` 打印 `2026-12-09T01:57:24Z`。

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796780416387_8/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/needs-you-inbox-s2p5-window-fair-share
```

- 开工时 `origin/master` = `9e78b730` = HEAD，`git status --short` 为空。
- 名字占用复核：`git grep -n "NEEDS_YOU_MAX_ITEMS\|NEEDS_YOU_WINDOW_BY_KIND" origin/master -- src` 退出码 1（零命中）。
- **施工期间 master 前进了**：收尾时 `origin/master` = `71d3e88a`（PR #187，S3a HTTP 读口 `task_1796779191256_3`）。它改到本单写范围内的两个文件：`src/stratix-gateway/mcp/tools/governance.ts`（加 `readNeedsYou` 等，没碰 description 那一句）、`src/stratix-gateway/mcp/__tests__/governance.test.ts`（改一行 import、文件尾加一组用例）。没碰 `docs/MCP-SPEC.md`（master 抬头仍是 v1.24，v1.25 没被占用）与 core。按规矩不 rebase、不改基线；试合并与合并树复验见 §5。

## 1. 改动文件

| 文件 | 行 | 改了什么 |
|---|---|---|
| `src/core/needs-you/needs-you-summary.ts` | `:72-78` | `NeedsYouSummary.items` 的 JSDoc：写清按类别保底、总上限、不回填，以及为什么不是直接截前 20 条 |
| 同上 | `:80` | `counts` 的 JSDoc：「截断前…不是 items 里的 20 条」→「取舍前…窗口里的那几条」 |
| 同上 | `:172` | `export const NEEDS_YOU_MAX_ITEMS = 20;`（顶替原来的私有 `MAX_ITEMS`） |
| 同上 | `:174-190` | `export const NEEDS_YOU_WINDOW_BY_KIND`（`Object.freeze`；三类取 `NEEDS_YOU_MAX_ITEMS`，`mission_confirm: 8`、`atlas_block: 4`） |
| 同上 | `:415-440` | 新增模块内私有函数 `pickWindow(sorted)`：逐条取，总数 < 20 且该类未超上限才取，不回填 |
| 同上 | `:465-467` | `buildNeedsYouSummary` 的 JSDoc 两条规则改成新口径 |
| 同上 | `:509` | `items: pickWindow(items)`（原 `items.slice(0, MAX_ITEMS)`）。`counts` 与 `oldestWaitingMs` 的算法一字未动 |
| `src/stratix-gateway/mcp/tools/governance.ts` | `:454` | description 里那一句改成「窗口最多 20 条，其中编组待确认最多 8 条、地图段最多 4 条（积压的编组不把批准 / 提问挤出窗口），counts 按全量」；没引入任何 `stratix_*` 工具名 |
| `docs/MCP-SPEC.md` | `:3` | 抬头 `Spec v1.24` → `Spec v1.25` |
| 同上 | `:1728` | §5.5 表格最上面新增 v1.25 行（变更列：规则 + 真机起因；兼容性列：形状不变、不新增错误码与状态机、⚠️ 行为变更、报告路径）。旧行一字未动：对 `9e78b730` 的 diff 是删 1 行（旧抬头）、加 2 行（新抬头 + 新行） |
| `src/core/__tests__/needs-you-summary.test.ts` | `:13-14` | import 两个常量 |
| 同上 | `:286`、`:291-298` | 第 4 组既有用例按合同改（见 §2） |
| 同上 | `:309-418` | 新开 4b 组，5 条用例（见 §2） |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | `:662`、`:673` | 既有用例改名 + 断言 20 → 8（见 §2） |
| 同上 | `:678-707` | 新增「积压下批准仍可见」 |
| `reports/weak-model/needs_you_inbox_s2p5_window_fair_share.md` | 新建 | 本报告 |

写范围外的文件一个没动（`git status --short` 只有上表 6 个文件）。`src/core/needs-you/index.ts` 是 `export *`，新常量不用改它就能从出口取到（4b 组第 1 条钉住）。

## 2. 用例清单

**既有两条（按合同改）：**

1. `needs-you-summary.test.ts` 第 4 组 `:291`：原名「items 截到 20 条，且是等得最久的 20 条」→「items 是等得最久的 8 条编组 + 3 条任务，共 11 条（编组超出类上限的 17 条不占窗口）」。断言：`toHaveLength(11)`、`idsOf[0]` = `mission_confirm:m-24`、`idsOf[7]` = `mission_confirm:m-17`、`slice(8)` = `t-1 / t-2 / t-3`。夹具上方注释 `:286` 同步改（原文写「被 20 条上限截掉」）。该组另两条（counts `:300`、oldestWaitingMs `:304`）没动。
   手算复核：m-NN 等待 (NN+1) 秒，降序 = m-24 … m-00；编组取前 8 条（m-24 … m-17），后 17 条超类上限跳过；3 条未知时长的任务殿后、按 id 字典序 ⇒ 共 11 条。
2. `governance.test.ts:662`：原名「25 条 pending 编组 ⇒ items 截到 20 条，counts 按全量」→「…⇒ items 只取 8 条（编组待确认的类上限），counts 按全量」；`:673` 断言 `toHaveLength(20)` → `toHaveLength(8)`。另两行断言没动。

**新增 6 条**（合同列了 5 条，多出的 1 条见 §6 偏差 2）：

3. core `:329`「74 条编组积压 + 1 条待批准任务 + 1 条需求门 ⇒ 窗口 10 条…」：`createdAt` 递增的 74 条编组（m-01 等 74 分钟 … m-74 等 1 分钟）+ 一道等了 30 秒的需求门 + 1 条 `ageUnknown` 的任务 ⇒ id 列表 = `m-01 … m-08`、需求门、任务；`counts` = `{ mission_confirm: 74, requirement_gate: 1, task_approval: 1, 其余 0 }`；`oldestWaitingMs` = 74 分钟。
4. core `:366`「10 条 Atlas 段 ⇒ 窗口里只有等得最久的 4 条」：`seg-01 … seg-04`，`counts.atlas_block` = 10。
5. core `:381`「不回填：30 条编组、别的类没有 ⇒ 窗口 8 条（不是 20）」。
6. core `:394`「总上限仍在：3 条编组 + 25 条自循环（都带 since）⇒ 窗口 20 条，不是 28」：3 条编组 + 等得最久的 17 条自循环；`counts` 仍是全量。
7. governance `:678`「积压下批准仍可见…」：25 条 pending 编组 + 1 条 `awaiting_approval` 任务 ⇒ `mission_confirm` 恰 8 条、items 含 `task_approval:task-approval` 且共 9 条、那条任务排最后并 `ageUnknown: true`、`counts` 全量。

## 3. 变异抽检（写报告之前做的，两处）

做法：`cp` 备份到 `/tmp/ny25_core.bak` → python 精确字符串替换（断言恰好命中 1 处）→ `diff` 对一眼改动行 → 只跑 core 用例文件 → `cp` 还原 → `cmp`。

| 变异 | 改动行 | 结果 |
|---|---|---|
| 把 `mission_confirm` 的上限改回 20（`mission_confirm: 8,` → `mission_confirm: NEEDS_YOU_MAX_ITEMS,`） | `188c188` | **杀死**：`Tests: 4 failed, 61 passed, 65 total`，红的是第 3 条（合同要求）、第 5 条、改后的第 4 组用例、常量用例 |
| 把「不回填」改成回填（删掉类上限那一行 `if (taken[item.kind] >= NEEDS_YOU_WINDOW_BY_KIND[item.kind]) continue;`，只要总数不到 20 就取） | `435d434` | **杀死**：`Tests: 4 failed, 61 passed, 65 total`，红的是第 5 条（合同要求）、第 3 条、第 4 条、改后的第 4 组用例 |

还原：两次 `cmp` 都无输出；sha256 备份与源文件同为 `1cee2294ae5df346703cfbc81bf9d17c2eac5ba65ca0270a79c8ddf0534082c2`。两处都杀死，没有存活。

## 4. 验收（最后一次代码改动之后，在任务 worktree 上按派单顺序跑的一轮）

| # | 命令 | 基线（改动前） | 改后 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 退出码 0 | 退出码 0，`error TS` 0 条 |
| 2 | `npx jest <四个路径> --runInBand` | 退出码 0；`Test Suites: 8 passed, 8 total`；`Tests: 112 passed, 112 total` | 退出码 0；`Test Suites: 8 passed, 8 total`；**`Tests: 118 passed, 118 total`** |
| 3 | `npx eslint src/core/needs-you/needs-you-summary.ts src/stratix-gateway/mcp/tools/governance.ts --max-warnings 0` | 没跑基线 | 退出码 0，无输出 |
| 4 | `npx jest --maxWorkers=4`（跑前 `nproc` = 20，`uptime` 负载 0.98 / 1.66 / 2.31，没和别的重命令并行） | 没跑基线 | 退出码 0；`Test Suites: 1 skipped, 540 passed, 540 of 541 total`；`Tests: 19 skipped, 8854 passed, 8873 total`；`Time: 66.271 s` |
| 5 | `git diff --check` | — | 退出码 0，无输出 |

- 增量对账：命令 2 的 `Tests:` 112 → 118，**+6** = 新增 6 条（core 5 + governance 1），没有既有用例被吃掉。
- 命令 5 之后（报告写完、提交之前）在暂存区上再查一次 `git diff --cached --check`，结果见交付消息。
- 合同要求的**提交后** `git diff --check origin/master..HEAD`：报告在提交里，写不进提交后的结果，**见交付消息**。

## 5. 与漂移后的 master 试合并 + 合并树复验

- 只读试合并：把当前改动经临时索引写成树（不动工作区、索引、引用），`git merge-tree --write-tree --name-only origin/master <临时提交>` ⇒ **退出码 0，无冲突**，合并树 `28357174fa10ff141f60e0efc3ac1a01111c992e`。
- 合并树 `git archive` 到 `/tmp/ny25_mt`、`ln -s` 主检出的 `node_modules`，同一条钉住的运行时复验：

| 命令 | 合并树上的结果 |
|---|---|
| 1 typecheck ×3 | 退出码 0，`error TS` 0 条 |
| 2 四个路径 jest | 退出码 1：`Test Suites: 1 failed, 7 passed, 8 total`；`Tests: 4 failed, 115 passed, 119 total` —— 红的 4 条全在 `src/architecture/__tests__/repo-ignore-rules.test.ts`（见下） |
| 3 eslint | 退出码 0 |
| 4 全量 jest | 退出码 1：`Test Suites: 2 failed, 1 skipped, 539 passed, 541 of 542 total`；`Tests: 5 failed, 19 skipped, 8860 passed, 8884 total` |

- 这 2 个红套件是**环境原因，不是合并结果**：两个套件都真跑 `git`（`git check-ignore`、`git rev-parse`），而 `git archive` 导出的目录不是 git 仓库 —— 报错是 `致命错误：不是 Git 仓库`、`check-ignore` 退出码 128。红的套件是 `repo-ignore-rules.test.ts`（4 条）与 `tests/asset-pipeline/lpc-assets-pipeline.test.ts`（1 条「缓存目录非空且不是 git 仓库…」，脚本在走到这个分支之前就死在「不是 Git 仓库」上）。
- 对照：在 `/tmp/ny25_mt` 里 `git init` 并提交一次后只重跑这两个套件 ⇒ 退出码 0，`Test Suites: 2 passed, 2 total`，`Tests: 7 skipped, 12 passed, 19 total`。
- 结论：合并树 = 无冲突；除这两个依赖 git 仓库的套件外 539 个套件全绿，这两个补上 `.git` 后也绿。master 新带进来的 `api/routes/__tests__/needs-you.test.ts` 里没有依赖 20 条截断的断言（`grep` 零命中），全量跑也过了。
- 没在合并树上重跑「全量 542 个套件一次性全绿」的那一遍（只重跑了红的那两个），这一条留给父会话合并后确认。

## 6. 一段真实输出（第 3 条用例的输入）

把 `needs-you-summary.ts` 单文件 `tsc` 到 `/tmp/ny25_probe`，用同一份输入（`NOW = 1_700_000_000_000`）调 `buildNeedsYouSummary`，`node` 直接打印：

```
NEEDS_YOU_MAX_ITEMS = 20
NEEDS_YOU_WINDOW_BY_KIND = {"task_approval":20,"requirement_gate":20,"eval_loop":20,"mission_confirm":8,"atlas_block":4}
items.length = 10
items ids = ["mission_confirm:m-01","mission_confirm:m-02","mission_confirm:m-03","mission_confirm:m-04","mission_confirm:m-05","mission_confirm:m-06","mission_confirm:m-07","mission_confirm:m-08","requirement_gate:m-gated:requirement-clarify","task_approval:t-new"]
counts = {"task_approval":1,"mission_confirm":74,"requirement_gate":1,"eval_loop":0,"atlas_block":0}
oldestWaitingMs = 4440000 generatedAt = 1700000000000
```

## 7. 偏差（原条款 → 做法 → 理由，请父会话裁决）

1. **governance 既有用例名**：合同引作「…counts 仍按全量」；文件原文是「…counts 按全量」（没有「仍」）。按合同的意思改，没去补那个「仍」字。
2. **多加 1 条用例**（core 4b 组第 1 条，`:317`）：合同没列。它钉「两个常量从 `../needs-you` 出口取得到、值与合同一致、表是冻结的」。理由：我在 MCP-SPEC v1.25 行里写了「常量自 `src/core/needs-you` 出口导出」，没有用例的话这句话没人守；增量因此是 +6 而不是 +5。
3. **新增 core 用例新开「4b」组**（`:309-418`）而不是塞进第 4 组：后面的组名带编号（5 … 13），塞进第 4 组要改组名「截断与计数」，往后重编号更动得多。
4. **`pickWindow` 没导出**：合同只要求导出两个常量，取舍函数保持模块内私有。
5. **多改了 `counts` 的 JSDoc**（`:80`）：合同只点了 `items` 的 JSDoc；原句「不是 items 里的 20 条」在新规则下不再是事实，改成「窗口里的那几条」。同一个接口的注释，没有动逻辑。
6. **第 3 条用例的需求门给了已知 `since`**（等 30 秒，比每条编组都短）：合同没说这道门有没有时间戳。两种取法都满足「第 9 条是 requirement_gate」；取已知是为了复刻真机里「新进的门等得短」这个起因。文件头的「时间口径」没动。
7. **第 4 组另两条用例名没动**：合同写「不动」。其中 counts 那条的名字里还留着「不是截断后的 20 条」这个旧数字（断言本身是对的），要改请另行派单。

## 8. 已知限制

- **上限 8 / 4 是父会话按 74 条积压定的，没有量过别的积压规模**；换一个积压分布（比如自循环也积压上百条）时 `eval_loop` 没有类上限，仍可能占掉 20 个名额里的大部分。要调只改 `NEEDS_YOU_WINDOW_BY_KIND` 一处。
- **HUD 组件还不存在，界面上看不到**；本单只有 core 单测与 MCP 工具的集成用例作证，没有做过任何视觉验证。
- **没碰运行中的专用实例**，真机读数（`6bf50086` 上那 74 条）修后没有复测；合并发版后需要父会话真机再读一次 `needs_you`。
- `atlas_segments` 一路在本进程恒为 `not_available`（v1.24 已写明），`atlas_block: 4` 这个上限只有 core 单测走过，真机上目前到不了。
- 编组积压超过 8 条时，窗口里只看得到最久的 8 条，其余只能从 `counts` 知道总数 —— 这是合同要的行为（不回填），写在这里免得被当成丢数据。
- 全量 jest 没留基线（合同只要求第 1、2 条留基线）；合并树上「542 个套件一次全绿」的那一遍没重跑，见 §5。
