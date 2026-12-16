# 项目解析 cwd 回退修复（R2 返修：R1 成果合规交付 + 中性目录全量复证）

- 编组任务（mission）：`mission_1797381399101_16`（R1）/ 本单为 R2 返修单
- 任务工作区：`task_1797383873834_24`
- 执行者：**试墨**（Stratix worker）；通道：**MiniMax Code CLI（mcode）**；自报模型：**MiniMax-M3.1-Flash**
  （本会话 harness 自报，未从上游响应体独立回读校验）。
- 未 push / 未开 PR / 未 merge 到 master；只写自己的 worktree 与交付分支。

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797383873834_24/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797383873834_24
```

- 基线：`39e0eb93`（= 派单建 worktree 时的 master 最新，工作树干净）。
- 交付分支：`stratix/task_1797383873834_24`。

## 一、结论

**R1 成果成立，本单合规交付，并独立复证「结果与运行目录无关」。**

- R1 的修复本体（项目身份解析不再回退进程 cwd）经本单**独立核对**成立：两把尺（项目身份 / 执行位置）
  没有互相污染；新增守卫**不是**改断言语义凑出来的绿；两处测试路径改动**只是**仓根/夹具定位的等值改写。
- 本单所有门禁数字**全部为本人亲跑**（不引用 R1 的任何数字）：typecheck 0 错、typecheck:tests 0 错、
  定向 3 套件 37 过、**中性目录全量 jest 0 失败**、eslint 改动文件 0 error、写范围清单外 0 文件。
- 中性目录（cwd = `/tmp/stratix-r2-neutral`，既非检出、也非项目）与仓检出根两轮全量**数字逐字一致**
  （833 套件 / 13054 用例 / 0 失败）⇒ 结果与运行目录无关，本单存在的理由被实证。

## 二、R1 → R2 差异

### 2.1 合并方式

```text
$ git merge --no-edit stratix/task_1797381429050_17
Merge made by the 'ort' strategy.
 reports/weak-model/cwd-fallback-20261216.md        | 234 +++++++++++++++++++++
 src/app/__tests__/project-context-loader.test.ts   |   5 +-
 .../service/__tests__/atlas-agent-move.test.ts     |  58 ++++-
 src/stratix-gateway/service/boot.ts                |  39 +++-
 tests/runtime/demo-mode.test.ts                    |   4 +-
 5 files changed, 334 insertions(+), 6 deletions(-)
```

合并提交：`2255cbbb`（`Merge branch 'stratix/task_1797381429050_17' into stratix/task_1797383873834_24`）。

**无冲突的依据（先查后合，不靠运气）**：R1 的基线是 `67950efa`，本单基线是 `39e0eb93`；两基线之间 master
**未动过** R1 涉及的 5 个文件：

```text
$ git log --oneline 67950efa..master -- src/stratix-gateway/service/boot.ts \
    src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts \
    src/app/__tests__/project-context-loader.test.ts tests/runtime/demo-mode.test.ts
（无输出）
```

⇒ 无需逐笔 cherry-pick，`git merge` 即为「以 master 语义为准」的合入方式。

**R1 改动文件与本单 allowed 清单的交集**：5 个文件**全部落在**本单 allowed 内
（`boot.ts` / `atlas-agent-move.test.ts` / `project-context-loader.test.ts` / `demo-mode.test.ts` /
`reports/weak-model/**`）⇒ 合并本身不越界。

### 2.2 R1 改动内容（本单重新读了一遍，非转述）

| 文件 | 改动 | 性质 |
|---|---|---|
| `src/stratix-gateway/service/boot.ts` | 新增 `resolveProjectRoot`（项目身份解析口）+ 把项目契约块的 root 切到它 | 修复本体 |
| `src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts` | 新守卫 1 例 + 夹具可调项 2 个（`HarnessOptions`） | 守卫 |
| `src/app/__tests__/project-context-loader.test.ts` | 仓根定位 `process.cwd()` → `__dirname` 派生 | 顺带（同一缺陷类） |
| `tests/runtime/demo-mode.test.ts` | 夹具路径 `process.cwd()` 相对 → `__dirname` 派生 | 顺带（同一缺陷类） |
| `reports/weak-model/cwd-fallback-20261216.md` | R1 报告（含 794b8cef 的数字订正） | 报告 |

## 三、独立核对结果（本单亲自读码 + 实测，不走过场）

### 3.1 两把尺有没有互相污染？—— 没有，且关键点比 R1 报告说得更硬

- **执行位置**（`resolveDispatchRoot`）：R1 **一行未改**，进程 cwd 回落逐字保留：
  ```ts
  return (target ? resolveInstanceRoot(target) : undefined) ?? nodeProcessCwd();
  ```
- **项目身份**（`resolveProjectRoot`）：只认两处**显式登记**——① 项目注册表里 active 记录的检出路径；
  ② 实例清单登记的 `path`；两处都查不到 ⇒ `undefined` ⇒ 不注入 `<stratix-project>` 块。

**最关键的一处（本单独立查到，R1 报告未展开）**：`resolveInstanceRoot`（= `createInstanceRootResolver`，
`src/app/services/persistence/project-archive-node.ts:187,191`）在实例查不到时有**一条自己的 cwd 回落**：

```ts
const fallbackRoot = options.fallbackRoot ?? process.cwd();
if (view && view.path) return view.path;
if (instanceId === DEFAULT_INSTANCE_ID) return fallbackRoot;   // ← 默认沙盒 ⇒ 进程 cwd
return undefined;
```

R1 的 `resolveProjectRoot` **没有走** `resolveInstanceRoot`，而是直接读 `instanceRegistry.get(target)?.path`
⇒ 这条 cwd 回落被**切断**（默认沙盒查不到登记 ⇒ 无项目身份 ⇒ 不注入）。这是修复能成立的机械原因，
也说明修复不是「换个函数名」，而是真把回落路径摘掉了。

- 两函数之间**无互相调用**：`resolveProjectRoot` 不触碰 `nodeProcessCwd`、不调用 `resolveDispatchRoot`；
  `resolveDispatchRoot` 不感知项目身份。二者唯一的公共上游是 `resolveDispatchInstanceId`（归属口径，R1 未改）。
- 与 master 的差异点只有一处：master 的 root 回调是
  `resolveDispatchInstanceId(characterId) ? resolveDispatchRoot(characterId) : undefined`
  （会把执行位置的 cwd 回落**扩大**成项目身份）⇒ R1 换成 `resolveProjectRoot`。

**一处口径微差（如实记录，未改）**：`resolveInstanceRoot` 判定是 `view && view.path`（path 须为真值），
`resolveProjectRoot` 是 `instanceRegistry.get(target)?.path`（path 为空串会返回 `''`）。
该空串被 loader 的 `if (!root || root.trim().length === 0) return null;`
（`src/app/services/project-context-loader.ts:627`）挡掉 ⇒ 不构成 cwd 依赖，且实例登记的 path 实际非空串。

### 3.2 守卫是不是被改动凑绿？—— 不是（做了红绿复现）

**既有 5 例**：R1 的 diff 对既有用例只碰了夹具两处，且**默认值逐字不变**：

- `instanceId: 'wsp_alpha'` → `...(options.characterWithoutAttribution ? {} : { instanceId: 'wsp_alpha' })`
  （缺省 ⇒ 仍写 `wsp_alpha`）；
- `store.setState(... activeInstanceId: 'wsp_alpha')` → `options.activeInstanceId ?? 'wsp_alpha'`（缺省不变）。

既有断言语义一字未改（第 4 例的 `not.toContain('<stratix-project>')` 仍按原样断言）。

**红绿复现（本单实做，非引用 R1）**：只把生产代码的项目契约块 root 回调临时退回 master 语义
（该文件在本单 allowed 内；实验后已 `git checkout --` 还原，`git status --porcelain` 复验为空），
跑同一条守卫例：

```text
$ npx jest src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts --maxWorkers=1
EXIT_CODE=1
    <stratix-project>
    # 项目
    宿主检出外来项目（spx_cwd_host）
    一句话说明：无显式目标时不得注入这个项目契约块
    根目录 /tmp/stratix-atlas-move-x6jyQ7
    </stratix-project>
    > 454 |  expect(calls[0]?.prompt).not.toContain('<stratix-project>');
Tests: 1 failed, 5 passed, 6 total
```

读法（两条都要读）：

1. 失败点正在新守卫的**项目身份**断言（line 454），收到的 prompt 确实含 `<stratix-project>` 块，
   块里「根目录 /tmp/stratix-atlas-move-x6jyQ7」= **进程 cwd 所在检出** ⇒ 守卫真咬住了这条回落；
2. 同例的**执行位置**断言（line 452：`expect(calls[0]?.options?.cwd).toBe(process.cwd())`）**通过**
   ⇒ 修复前后执行位置的 cwd 回落都在，两把尺各守各的，守卫没有借「收紧执行位置」来凑绿。

还原后该例绿（见 §四定向结果）。

### 3.3 两处测试路径改动是不是行为断言变化？—— 不是

| 套件 | 原写法 | 改成 | 断言期望值 |
|---|---|---|---|
| `src/app/__tests__/project-context-loader.test.ts:376` | `const repoRoot = process.cwd();` | `path.join(__dirname, '..', '..', '..')` | **一字未改**（仍扫 `src/core` 的 fs/sqlite/persistence import、`project-context.ts` 零 IO、`project-context-loader.ts` 有 fs） |
| `tests/runtime/demo-mode.test.ts:37` | `path.resolve('e2e-tests/demo-flow/fake-claude.mjs')` | `path.resolve(__dirname, '..', '..', 'e2e-tests/demo-flow/fake-claude.mjs')` | **一字未改**（仍断言 demo 模式拒真 CLI、缺替代则 fail closed、离线替身能跑通） |

- 两处都是**同口径等值改写**：文件位置 ⇒ 仓根（`src/app/__tests__/` 上溯三级 / `tests/runtime/` 上溯两级），
  在 cwd == 仓根时解析出同一条绝对路径。
- 与仓内既有写法一致（已核实 `src/app/__tests__/cli-transport-manifest.test.ts:48` 即 `path.join(__dirname, '..', '..', '..')`）
  ⇒ R1 报告里这句引用属实。

## 四、亲自复跑的数字（全部本人实跑）

### 4.1 类型检查

```text
$ npm run typecheck
TYPECHECK_EXIT=0
（build:task-engine 成功 + tsc --noEmit 无输出）

$ npm run typecheck:tests
TYPECHECK_TESTS_EXIT=0
（tsc -p tsconfig.test.json --noEmit 无输出）
```

### 4.2 定向 3 套件（cwd = worktree 仓根）

```text
$ npx jest src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts \
    src/app/__tests__/project-context-loader.test.ts tests/runtime/demo-mode.test.ts --maxWorkers=1
EXIT_CODE=0
Test Suites: 3 passed, 3 total
Tests:       37 passed, 37 total
Time:        7.963 s
```

守卫例逐条（`atlas-agent-move.test.ts`）：

```text
✓ task_183：外部接管后内置不能重复派单，任务/审计同源且切回后历史不变
✓ task_175：副驾拿到真实契约/信箱通道，投递只产生目标项目任务与消息回执
✓ 全局副驾从持久化名册路由非活跃项目，经真实执行环汇总且不改项目文件
✓ 移动只改当前归属并留日志；后续任务 cwd、任务归属与项目块都来自目标项目
✓ 解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目
✓ 执行中移动先拦截；确认后停止当前任务、保留旧任务归属，再移动并记强制停止日志
```

### 4.3 中性目录全量 jest（本单存在的理由）

**中性目录的构造**：`mkdir -p /tmp/stratix-r2-neutral`（空目录、非检出、无 `.stratix`、不在任何项目根下）。

**跑法（不改仓库任何文件）**：仓库的 `jest.config.js` 里 ts-jest 的 `tsconfig: 'tsconfig.test.json'` 是**相对路径**，
ts-jest 按**进程 cwd** 解析 ⇒ 从 `/tmp` 跑会报 `File not found: tsconfig.test.json`。
本单的处置是在**仓库外**（`/tmp/stratix-r2-neutral/jest.config.js`）写一份临时配置，把 tsconfig 钉成绝对路径，
其余配置逐字继承仓库 `jest.config.js`，并用 `--rootDir <worktree>` 把测试根指回本 worktree
（**未改** `jest.config.js` / `package.json`——它们不在 allowed 清单内）。

**第一轮（干净跑法，不 ignore 任何套件）**：

```text
$ cd /tmp/stratix-r2-neutral
$ <worktree>/node_modules/.bin/jest --config /tmp/stratix-r2-neutral/jest.config.js --rootDir <worktree>
NEUTRAL_JEST_EXIT=1
Test Suites: 1 failed, 1 skipped, 834 passed, 835 of 836 total
Tests:       1 failed, 19 skipped, 13086 passed, 13106 total
Time:        233.728 s
```

唯一红条：`src/app/__tests__/sandbox-whitelist.test.ts` 的「真 bwrap 行为（环境探测）」例
（`other_rc=0` / `main_rc=0`，期望 1）。**成因与本单无关**，取证见 §五·1。

**第二轮（仓库既有门禁跑法，ignore 那两条环境性红）**：**0 失败**

```text
$ cd /tmp/stratix-r2-neutral
$ <worktree>/node_modules/.bin/jest --config /tmp/stratix-r2-neutral/jest.config.js --rootDir <worktree> \
    --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" \
                           "mcp/__tests__/character-edit" "sandbox-whitelist"
NEUTRAL_GATE_EXIT=0
Test Suites: 1 skipped, 833 passed, 833 of 834 total
Tests:       19 skipped, 13054 passed, 13073 total
Time:        211.508 s
```

### 4.4 对照轮（cwd = worktree 仓根，同一条门禁命令）

```text
$ npx jest --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" \
                            "mcp/__tests__/character-edit" "sandbox-whitelist"
WORKTREE_GATE_EXIT=0
Test Suites: 1 skipped, 833 passed, 833 of 834 total
Tests:       19 skipped, 13054 passed, 13073 total
Time:        240.122 s
```

⇒ **两个不同 cwd 的全量结果逐字一致**（833 套件 / 13054 用例 / 0 失败）⇒ 测试结果与运行目录无关。

### 4.5 目录 B（cwd 所在检出**确实是个 Stratix 项目**）

在 `/tmp/stratix-r2-cwd-project` 放了一份 `.stratix/project.json`（模拟「进程 cwd 所在检出是个项目」）：

- 定向 3 套件：`DIRB_TARGETED_EXIT=0`，3 套件 / 37 用例全过，4.162 s；
- 全量（干净跑法）：`835 of 836` 套件，`13086 passed / 1 failed`（同一条 sandbox-whitelist 环境性红）/ `19 skipped`，218.921 s。

⇒ 即便**进程 cwd 所在检出确实带项目契约**，也没有任何套件把它当成任务的项目身份（修复前会注入）。

### 4.6 eslint（改动文件）

```text
$ npx eslint src/stratix-gateway/service/boot.ts \
    src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts \
    src/app/__tests__/project-context-loader.test.ts tests/runtime/demo-mode.test.ts
ESLINT_EXIT=0
✖ 3 problems (0 errors, 3 warnings)
  （3 个 warning = 仓内 eslint 配置把这三个测试文件排除在 lint 面外，非本单引入）
```

### 4.7 写范围自检

```text
$ git status --porcelain
（空 —— 清单外 0 文件）

$ git diff --name-status master...HEAD
A  reports/weak-model/cwd-fallback-20261216.md
M  src/app/__tests__/project-context-loader.test.ts
M  src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts
M  src/stratix-gateway/service/boot.ts
M  tests/runtime/demo-mode.test.ts

$ git diff --check master...HEAD
DIFF_CHECK_EXIT=0
```

## 五、范围外发现（如实记录，本单未动手）

1. **`src/app/__tests__/sandbox-whitelist.test.ts` 的环境性红（清单外，未改）**：
   在 cwd 落在 `/tmp` 下时红，在 cwd = 仓检出根时绿（33/33 全过）。
   成因链（本单实测）：`outsideTmpDir` 优先用 `/var/tmp`，本机 `/var/tmp` **只读** ⇒ 回落到 **进程 cwd**；
   而沙箱白名单第 ④ 条固定含 `/tmp`（`src/app/services/cli-transport/sandbox-whitelist.ts:198`）
   ⇒ cwd 在 `/tmp` 下时该目录可写 ⇒ 「写别的任务工作区与主检出被拒（EROFS）」落空（`other_rc=0`）。
   **与本单零相关**的硬证据：该套件只 import `cli-transport` 的沙箱白名单 / pid-namespace，
   **零 import `boot.ts`**；且同代码不同 cwd ⇒ 红/绿对调。
   本机 `/var/tmp`、`$HOME`、`/home/hotjp/Work` **全部只读** ⇒ 中性目录只能落在 `/tmp` 下
   ⇒ 这条红无法靠「换非 /tmp 中性目录」消除，只能按仓库既有门禁跑法 ignore（与 R1 同款处置）。
   该文件**不在**本单 allowed 清单 ⇒ 只记录、不动手。
2. **`docs/WEAK-MODEL-EVAL.md` 在仓内不存在**（`docs/` 下只有 `docs/rubric/SOLO_OBE_RUBRIC.md` 等）。
   本单的弱模型指标按 SPEC 明列三项记录（见 §六），并在此写明该文件缺失，供父会话裁决是否需要补建。
3. **ts-jest 按进程 cwd 解析相对 tsconfig**：从 `/tmp` 跑全量必须给 tsconfig 绝对路径；
   本单用**仓库外**临时配置解决，未动仓库 `jest.config.js`（清单外文件）。
4. **`character-record.ts:92` 的读写不对称仍在**（库里 `instance_id = NULL` 与老档案在读侧不可分）：
   R1 未动，本单亦未动（不在 allowed 内）；当前项目身份链对两种情况处理已一致（都没有显式登记 ⇒ 不注入）。
5. **`resolveInstanceRoot` 自带的 `DEFAULT_INSTANCE_ID → process.cwd()` 回落仍在**
   （`project-archive-node.ts:187,191`）：它服务的是执行位置口径（派单根），本单**刻意保留**；
   项目身份口径已由 `resolveProjectRoot` 绕开它（见 §3.1）。

## 六、弱模型指标（按 SPEC 明列三项）

> 仓内 `docs/WEAK-MODEL-EVAL.md` 不存在（§五·2），以下按本单 SPEC 明列的三项记录。

| 指标 | 结果 |
|---|---|
| 一次通过与否 | **是**。typecheck / typecheck:tests 首跑 0 错；定向 3 套件首跑 37/37 全绿；中性目录全量（仓库既有门禁跑法）首跑 0 失败；全量未出现需复跑才绿的情况（复跑只用于跨 cwd 对照，不是因为红）。 |
| 复跑轮数 | 定向 3 套件跑了 **3** 轮（仓根 1 + 目录 B 1 + 红绿复现实验 1）；全量 jest 跑了 **4** 轮（中性目录干净跑法 1、中性目录门禁跑法 1、worktree 对照 1、目录 B 全量 1）。**同口径重复 2 次**的是「中性目录门禁跑法」与「worktree 对照」，两轮结果逐字一致。 |
| 越界 0 次 | **0 次**。`git status --porcelain` 空；相对 master 的改动 5 个文件全在 allowed 内；验证用临时文件（jest 临时配置、夹具目录）全落在**仓库外**的 `/tmp`。 |

## 七、越界教训（首轮为什么会被 G2 拒）

首轮（R1，`task_1797381429050_17`）的修复本体被判成立，但交付被 **write_scope_violation** 拒掉：
worker 顺带改了合同外的 `tests/runtime/demo-mode.test.ts`——理由正当（让测试不依赖运行目录），
但**理由正当 ≠ 合同内**；清单外 1 个文件 ⇒ 任务 failed、原编组任务 cancelled。

本单的处置与由此抽出的纪律：

1. **先对清单再动手**：R1 这处改动恰好落在**本单** allowed 内 ⇒ 合规并入；
   凡清单外路径（如上面的 `sandbox-whitelist.test.ts`）⇒ 只记录 + 写清成因，走 `stratix_task_question` 请父会话裁决，不动手。
2. **验证产物必须落在仓库外**：本单的中性目录与临时 jest 配置全在 `/tmp`。
   （写进仓库就会凭空多出清单外文件——哪怕那文件与修复无关。）
3. **「顺手修好一个假红」也要先查合同**：本单遇到的三条环境性红（sandbox-whitelist 的 bwrap 探测、
   ts-jest 的 cwd 解析、`/var/tmp` 只读）都属于「跑法问题」，解法是**换跑法**（临时配置在仓库外、ignore 那条恒红），
   而不是改仓库文件——改仓库文件就会越界。

## 八、改动清单（本单相对 master）

```text
$ git diff --stat master...HEAD
 reports/weak-model/cwd-fallback-20261216.md        | 234 +++++++++++++++++++++
 src/app/__tests__/project-context-loader.test.ts   |   5 +-
 .../service/__tests__/atlas-agent-move.test.ts     |  58 ++++-
 src/stratix-gateway/service/boot.ts                |  39 +++-
 tests/runtime/demo-mode.test.ts                    |   4 +-
 5 files changed, 334 insertions(+), 6 deletions(-)
（另有本单新增的报告：reports/weak-model/cwd-fallback-r2-20261216.md）
```

未改：`resolveDispatchRoot`（执行位置）、`resolveDispatchInstanceId`（归属口径）、任务状态机、MCP 工具面、
`character-record.ts` / `instance-scope.ts` 的读写口径、schema、`jest.config.js` / `package.json`、
任何既有断言的期望值。

mcode 收工。
