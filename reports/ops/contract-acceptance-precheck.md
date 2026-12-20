# 派单前合同↔验收一致性预检 —— 三实证例回归演示

> 任务：task_1797736881270_8（R2 收口：cherry-pick 386f2288 + 补 dist 验证）
> 编组：mission_1797725381009_5
> 角色：试墨（minimax）
> 分支：`stratix/task_1797736881270_8`
> 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797736881270_8/worktree`
> 源码 commit：`1aafa9f1`（cherry-pick 386f2288，零冲突）
> 证据目录：`reports/ops/contract-acceptance-precheck/`

---

## 0. 结论摘要

派单前**合同↔验收一致性预检**（`src/stratix-gateway/mcp/tools/contract-consistency.ts` 的
「合同↔验收一致性预检」一节）已从上一轮的 WIP commit `386f2288` 收口进本分支，
并用**三条历史实证的真实合同面**跑通回归演示。

| 实证 | 历史结局 | 真实越界 | 预检命中 | 漏报 | 多报 |
| --- | --- | --- | --- | --- | --- |
| ① R4 一句话建队向导 `task_1797684978433_28` | failed / write_scope_violation | 15 | **13** | 2 | 0 |
| ② R1 dsh 探测双通道 `task_1797712743974_1` | failed / write_scope_violation | 1 | **1** | 0 | 2 |
| ②续 R2 dsh 探测双通道 `task_1797713924615_4` | passed | 0 | 0 | 0 | 0（零差集） |
| ③ LRA 遗留链下线 `task_1797723473637_3` | failed / write_scope_violation | 4 | **4** | 0 | 10 |

三条纪律全部实测成立：

- **差集为空 ⇒ 零新键零告警** —— 回执**连 `contract_acceptance_consistency` 键都不带**
  （形状与旧版逐字不变）；
- **可配置开关缺省关** —— `autoExtendAllowedPaths` 缺省 `false`，不给就**一个字节都不改合同**；
- **forbidden-path 永不被放宽** —— 落在 `forbiddenPaths` 内的强制触点只报「合同自相矛盾」，
  **既不进建议清单，也不进自动并入清单**（显式 `autoExtendAllowedPaths=true` 也不并）。

---

## 1. 基线与 cherry-pick

### 1.1 开工基线

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797736881270_8/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797736881270_8
$ git log --oneline -1
fa5d7f6b Merge stratix/task_1797732877751_63: 派单基线预检限时参数化…
```

### 1.2 cherry-pick 零冲突

`386f2288` 的父提交**恰好就是**本 worktree 的 HEAD（`fa5d7f6b`）——
上轮 WIP 是在同一条基线上产生的，中间没有别人的提交插队：

```text
$ git rev-parse 386f2288^
fa5d7f6bfef4480fb4a6a073cab55327f23de942
$ git merge-base HEAD 386f2288
fa5d7f6bfef4480fb4a6a073cab55327f23de942
$ git cherry-pick 386f2288
[stratix/task_1797736881270_8 1aafa9f1] chore(stratix): WIP task_1797734010972_71
 5 files changed, 1429 insertions(+), 1 deletion(-)
 create mode 100644 src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts
 create mode 100644 src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts
$ echo $?
0
```

**零冲突、零适配改动**：本轮没有为 cherry-pick 改任何一行实现代码。
（cherry-pick 引入的「适配问题」实测为零；本轮全部工作量落在验证、演示与报告上。）

### 1.3 两个测试文件**不重复**（SPEC 存疑点的结论）

SPEC §1 提示「两测试文件名疑似重复」。逐行比对后确认**不重复**，是两个不同层面的守卫，
本轮**保留两者**并各自写明覆盖面：

| 文件 | 层 | 例数 | 覆盖面 |
| --- | --- | --- | --- |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` | **纯函数层**（零 IO，夹具仓视图） | 18 | 零残留 grep 断言抽取 / 落点词抽取（禁改语境、占位符、仓外路径）/ 三条实证各钉一组 / 零差集零干扰 |
| `src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts` | **受理面**（真跑 `stratix_task_assign`） | 5 | 回执带键与不带键 / 开关缺省关 / 显式 true 并入 / 红线不并 |

两者文件名的词序不同（`task-contract-consistency-acceptance` vs `task-contract-acceptance-consistency`），
但分属**不同目录**（`mcp/tools/__tests__/` vs `mcp/__tests__/`），是「纯函数 vs 受理面」的分工，
不是同一份测试的两个副本。

---

## 2. 三实证例回归演示

### 2.0 演示方法（数据是真的，不是手搓夹具）

演示脚本：`reports/ops/contract-acceptance-precheck/demo-precheck.ts`
（`npx tsx` 直跑，无外部依赖、无网络、无 LLM 调用）。

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsx \
  reports/ops/contract-acceptance-precheck/demo-precheck.ts
```

三条实证的合同面（`allowedPaths` / `forbiddenPaths` / `verificationCommands`）与
**真实越界清单**（`writeScope.violations`）逐字取自真实任务产物：

```text
/home/hotjp/Work/stratix-autopilot-data/task-artifacts/<taskId>/delivery.json
```

抽取结果固化在 `reports/ops/contract-acceptance-precheck/contracts.json`（仓内留档，可复跑）。

仓视图是**git 背书**的，且**钉在该任务派单时的 baseCommit**（历史仓状态）——
生产受理路径用的是当前工作树（`task.ts` 的 `createContractAcceptanceRepoView`），
演示脚本多一个 rev 参数只为把三条实证复现到它们各自的历史仓状态。

> **数据出处的一处如实说明**：交付要求文本（任务指令原文）**未全量留档**
> （`session.log` 只存了截断的 `summary`），故 `requirementTexts` 取上轮单测夹具
> 按历史指令重建的相关片段。合同面、验收命令、真实越界清单三项则是**逐字机器可核**的。

---

### 2.1 实证① R4 一句话建队向导（`task_1797684978433_28`）

```text
  task=task_1797684978433_28  mission=mission_1797679815521_32
  仓视图 rev=9f3e3e89（该任务的 baseCommit（派单时的仓状态））
  历史结局：status=failed  failureCode=write_scope_violation
  仓视图规模：7455 个被跟踪文件

  ── ① 预检差集（uncovered）───────────────────────────────
    · reports/live/2026-12-19-team-wizard-r4
        成因=declared_path  证据=…真机证据目录：reports/live/2026-12-19-team-wizard-r4/…
    · src/stratix-gateway/api/routes/team-guardrails.ts
        成因=route_mount  证据=路由挂载点 /api/team-guardrails

  ── ⑤ SPEC 点名路径的覆盖裁决 ─────────────────────────────
    · reports/live/2026-12-19-team-wizard-r4
        未被覆盖，已被预检点名（建议清单命中）
    · reports/ui-ab/2026-12-19-team-wizard-r4
        已被 allowedPaths「reports/ui-ab」覆盖 ⇒ 已在合同内，**不需要**补（不报、不建议）

  ── ⑥ 与 G2 真实越界清单的逐条比对 ────────────────────────
    真实越界 15 条 —— 预检命中 13 / 漏报 2
      ✓ 命中：reports/live/2026-12-19-team-wizard-r4/README.md
      ✓ 命中：…（12 条 reports/live/… 全部命中）
      ✓ 命中：src/stratix-gateway/api/routes/team-guardrails.ts
      ✗ 漏报：src/stratix-gateway/api/routes/__tests__/team-guardrails.test.ts
      ✗ 漏报：src/stratix-gateway/api/routes/__tests__/team-previews.test.ts
    多报：0 条
```

**读法**：

- 事故本体是 `reports/live/2026-12-19-team-wizard-r4/`（12 个文件）+ 新路由文件
  `api/routes/team-guardrails.ts`（+ 它带来的 2 个新测试文件）= G2 判定的 15 条越界。
  预检在**派单那一刻**就把 13 条点名了（12 个 live 文件由目录形态一条覆盖 + 路由文件一条）。
- **漏报的 2 条是「新建的测试文件」** —— 它们在派单时的 baseCommit 里**根本不存在**。
  预检的连带面（import 闭包 / 测试影响面）只对**已存在**的种子展开
  （`contract-consistency.ts` 的 `if (!existingFiles.has(touchPoint.path)) continue;`），
  对「将要新建的文件」**判不了**（静态预检的固有上限，不是实现缺陷）。
- `reports/ui-ab/**` **正确地不被报**：真实合同的 `allowedPaths` 本来就有 `reports/ui-ab`，
  G2 也没把它算越界（真实越界清单里没有 ui-ab 的 9 个文件）。
  把已在合同内的路径再「建议补一遍」是噪声，本预检不做。

---

### 2.2 实证② dsh 探测双通道 —— R1 事故与 R2 返修（`mission_1797713884137_13`）

**R1（`task_1797712743974_1`，failed / write_scope_violation，真实越界 1 条）**：

```text
  ── ① 预检差集（uncovered）───────────────────────────────
    · src/app/services/cli-transport/adapters/dsh.ts
        成因=declared_path  证据=…runtime dsh.ts:141 已认本机 PATH 有 dsh 并留快路径…
    · scripts/dsh-endpoint-smoke.ts
        成因=import_closure  证据=引用 src/app/services/cli-transport/adapters/dsh
    · scripts/repo-split/manifest.json
        成因=import_closure  证据=引用 src/app/services/cli-transport/adapters/dsh

  ── ② 红线冲突（forbidden_conflicts）──────────────────────
    · src/app/services/cli-transport/adapters/dsh.ts  ⇒ 合同自相矛盾；**永不放宽**，不进建议清单

  ── ③ 补合同建议（suggested_allowed_paths）──────────────────
    · scripts/dsh-endpoint-smoke.ts
    · scripts/repo-split/manifest.json

  ── ⑥ 与 G2 真实越界清单的逐条比对 ────────────────────────
    真实越界 1 条 —— 预检命中 1 / 漏报 0
      ✓ 命中：src/app/services/cli-transport/adapters/dsh.ts
    多报（预检更保守，实际未越界）：2 条
```

**这是本预检最有价值的一例**：R1 的合同**自相矛盾** —— 需求点名要改 `dsh.ts`，
合同却把它列进 `forbiddenPaths`。预检把它判成**红线冲突**（合同自相矛盾），
**不放宽红线、也不并进 `allowedPaths`**，只把矛盾**点名**给派单方裁决。

**R2（`task_1797713924615_4`，passed，真实越界 0 条）** —— 合同补列 `dsh.ts` 后的对照：

```text
  ── ① 预检差集（uncovered）───────────────────────────────
    （空 ⇒ 零新键零告警）
  ── ⑤ SPEC 点名路径的覆盖裁决 ─────────────────────────────
    · src/app/services/cli-transport/adapters/dsh.ts
        已被 allowedPaths「src/app/services/cli-transport/adapters/dsh.ts」覆盖
        ⇒ 已在合同内，**不需要**补（不报、不建议）
  ── ⑥ 与 G2 真实越界清单的逐条比对 ────────────────────────
    真实越界 0 条 —— 预检命中 0 / 漏报 0
    多报：0 条
```

R2 的合同补列了 `dsh.ts`、清空了 `forbiddenPaths` ⇒ 预检**零差集、零告警**，
回执**连键都不带**（形状与旧版逐字不变）。这正是「差集为空 ⇒ 零新键零告警」的实证。

---

### 2.3 实证③ LRA 遗留链下线（`task_1797723473637_3`）

```text
  task=task_1797723473637_3  mission=mission_1797693619888_90
  仓视图 rev=c29e7313（该任务的 baseCommit（派单时的仓状态））
  历史结局：status=failed  failureCode=write_scope_violation
  仓视图规模：7603 个被跟踪文件

  ── ⑤ SPEC 点名路径的覆盖裁决 ─────────────────────────────
    · src/stratix-gateway/api/routes/lra.ts
        未被覆盖，已被预检点名（建议清单命中）
    · tests/contract/rest-face.test.ts
        未被覆盖，已被预检点名（建议清单命中）
    · tests/stratix-gateway/AgentOrchestrationService.test.ts
        未被覆盖，已被预检点名（建议清单命中）
    · scripts/dead-code-scan.ts
        未被覆盖，已被预检点名（建议清单命中）

  ── ⑥ 与 G2 真实越界清单的逐条比对 ────────────────────────
    真实越界 4 条 —— 预检命中 4 / 漏报 0
      ✓ 命中：scripts/dead-code-scan.ts
      ✓ 命中：src/stratix-gateway/api/routes/lra.ts
      ✓ 命中：tests/contract/rest-face.test.ts
      ✓ 命中：tests/stratix-gateway/AgentOrchestrationService.test.ts
    多报（预检更保守，实际未越界）：10 条
```

**SPEC 点名的 4 个文件全部命中，零漏报。**

触发链是真实的：验收命令 `bash -c '! git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src'`
里的**零残留断言**（`! git grep`）被 `parseGrepResidueCommands` 认出 ⇒ 命中面里的文件「必须改」；
再经路由挂载连带面（`/api/lra` ⇒ `api/routes/lra.ts`）与 import 闭包展开出测试与台账文件。

**多报 10 条**（预检更保守、实际没越界）——如实记录：

- `scripts/repo-split/manifest.json`、`tsconfig.electron.json` 等：确实命中零残留字面量，
  预检按「命中即必须动」判（保守方向：多提醒，不漏判）；
- `docs/**` 与 `reports/design/**` 共 5 条：`route_mount` 规则对**挂载点字面量**做 grep 时
  **没有套 `isProsePath` 过滤**（`grep_residue` 规则套了）⇒ 散文文档也被点名。
  这是本轮观察到的**一处可改进点**（噪声方向，不影响「不漏判」），本轮**未改实现**
  （最小变更原则 + 不在本单的验收口径内），记此备查。

---

### 2.4 开关与红线三条纪律的受理面实证

`src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts`（5 例，真跑
`stratix_task_assign`）逐条钉住：

| 用例 | 断言 |
| --- | --- |
| 差集为空 ⇒ 零干扰 | 回执**连 `contract_acceptance_consistency` 键都不带** |
| 差集非空 ⇒ 警告 + 建议 | **不拦派单**；回执带键，`findings` / `suggested_allowed_paths` / `forbidden_conflicts` / `warning` 齐备 |
| ★ 开关缺省关 | 不给 `autoExtendAllowedPaths` ⇒ **合同一个字节都不动** |
| 显式 `autoExtendAllowedPaths=true` | 强制触点**并进**合同的 `allowedPaths`，回执记 `auto_extended` + 并入清单 |
| ★ forbidden 永不被放宽 | 红线里的强制触点只报矛盾，**even 显式 true 也不并** |

---

## 3. 回归测试与自验实录

所有重命令均以 `HEARTBEAT <step> start/done` 包裹，Node 钉版 `v23.11.1`。

### 3.1 依赖自备（SPEC 明令的前置）

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
$ ls -la node_modules
lrwxrwxrwx node_modules -> /home/hotjp/Work/stratix-autopilot/node_modules
$ node -e "require.resolve('jest/package.json')"
/home/hotjp/Work/stratix-autopilot/node_modules/jest/package.json
```

本 worktree 的 `node_modules` 已是**指向完整安装的符号链接**（`require.resolve` 实测可解析），
故未执行 SPEC 的 `cp -a --reflink=auto`（避免无谓的整目录拷贝）。

### 3.2 备齐 packages dist（R2 上轮实证：缺 dist 必挂 TS2307）

```text
HEARTBEAT build-packages start
$ npm run build:task-engine
[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json files=29
$ npm run build:contracts
（packages/contracts/dist: cjs esm）
HEARTBEAT build-packages done
$ git status --short
（空 —— dist/ 命中根 .gitignore 的 `dist/` 规则，不污染工作树）
```

### 3.3 受影响套件（SPEC §4 原命令）

```text
HEARTBEAT jest-targeted start
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest --silent \
    --testPathPattern "task-baseline-preflight|task-contract-consistency|task-deliverable-scope|mcp/__tests__/task"
Test Suites: 12 passed, 12 total
Tests:       352 passed, 352 total
Snapshots:   0 total
Time:        14.204 s
JEST_EXIT=0
HEARTBEAT jest-targeted done
```

**0 失败**。其中本单新增的两个文件单独复跑：**2 suites / 23 tests 全通过**
（纯函数层 18 例 + 受理面 5 例），`JEST_EXIT=0`。

### 3.4 全树后端类型检查（SPEC §4 原命令）

```text
HEARTBEAT tsc-backend start
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc -p tsconfig.build-backend.json --noEmit
（无输出）
TSC_EXIT=0
HEARTBEAT tsc-backend done
```

**0 错**。并用 `--listFiles` 核对过 `contract-consistency.ts` **确在**该编译程序内
（不是被 exclude 掉的空跑）。

补充自验（规格外，本轮自加）：

- `npm run typecheck:tests`（**6GB heap**，仓内脚本自带该参数）⇒ `TC_TESTS_EXIT=0`，
  证明**新增的两个测试文件**也受类型门禁管着。
  （注：`npx tsc -p tsconfig.test.json --noEmit` 不带 heap 参数会 OOM ——
  仓内脚本正是为此设了 `--max-old-space-size=6144`。）
- `npx eslint` 只跑本单改动的 4 个文件：`contract-consistency.ts` **零告警**；
  `task.ts` 报 20 条 `import/order` —— 逐条比对确认**这 20 条在基线 `fa5d7f6b` 上逐字相同**
  （同样的 20 条、同样的行号），**cherry-pick 引入 0 条新 lint 错误**；
  基线本身的这 20 条是存量问题，本轮**不越界修**。

---

## 4. 与 SPEC 口径的两处出入（如实记录，未擅自改实现）

### 4.1 SPEC §2.3 的「R2：adapters/dsh.ts 应被补进」与事实相反

SPEC §1 写的是「R1 合同漏列 `adapters/dsh.ts`（还把它列进了 `forbiddenPaths`）⇒ 合同自相矛盾；
**R2 才补列**」；但 §2.3 又写「mission_1797713884137_13 **R2**：adapters/dsh.ts 应被补进」。

查真实任务产物 `task-artifacts/task_1797713924615_4/delivery.json`（= R2）：

```text
allowedPaths:  …, "src/app/services/cli-transport/adapters/dsh.ts", …   ← 已补列
forbiddenPaths: []                                                        ← 已清空
violations:     []                                                         ← 零越界
status:         passed
```

即 **R2 的合同里 `dsh.ts` 已经在 `allowedPaths` 内** ⇒ 它**不该**再被「补进建议」。
本轮的处理：**R1 / R2 两个子例都跑**（§2.2）—— R1 演示「自相矛盾 ⇒ 只点名不放宽红线」，
R2 演示「已补列 ⇒ 零差集零告警」。两条正是这条纪律的正反面。

### 4.2 SPEC §2.3 的「reports/live/** + reports/ui-ab/** 应被补进」把两条混在一句里

真实合同的 `allowedPaths` **本来就有 `reports/ui-ab`**（见 §2.1 的真实 `delivery.json`），
G2 的真实越界清单里也**没有** ui-ab 的 9 个文件 —— ui-ab 那一组当时**没有越界**。
所以「两个都要补进建议」在事实上不成立；正确口径是：

- `reports/live/2026-12-19-team-wizard-r4` ⇒ **要补**（预检照此点名）；
- `reports/ui-ab/2026-12-19-team-wizard-r4` ⇒ **已在合同内，不补**（预检照此不报）。

两处出入都已用**真实产物**核实，不是推断。实现侧按「不冤杀、不漏判」的口径保持原样，**未改**。

---

## 5. 已知边界（本轮观察到的，未改实现）

1. **新建文件的连带面判不了**：实证①漏报的 2 条是派单时**还不存在**的新测试文件。
   连带面只对已存在的种子展开 —— 静态预检的固有上限。
2. **`route_mount` 规则没套散文过滤**：`grep_residue` 套了 `isProsePath`（`docs/**`、`reports/**` 不判），
   `route_mount` 对挂载点字面量 grep 时**没套** ⇒ 实证③多报 10 条里有 5 条是 `docs/**` 与
   `reports/design/**` 的散文。噪声方向，不影响「不漏判」。
3. **命中面按全仓扫**：零残留断言的判定面**不按命令里的 pathspec 收窄**（实证③的命令写的是 `-- src`，
   但真正逼 worker 改的还有 `scripts/dead-code-scan.ts` 与 `tests/**`）。路径只在证据里如实带出。
4. **判不了就零误伤**：不在 git 仓 / git 不可用 / 超时 ⇒ 空仓视图 ⇒ 只判文本面（交付要求点名的落点）。
5. **本预检只判文本面 + 仓视图，不改门禁语义**：G2 交付审计（`auditTaskWriteScope`）的事后裁决一字未动；
   本预检**只警告不拦派单**。

---

## 6. 交付物索引

| 路径 | 内容 |
| --- | --- |
| `src/stratix-gateway/mcp/tools/contract-consistency.ts` | 预检判据本体（「合同↔验收一致性预检」一节，pure 判定层） |
| `src/stratix-gateway/mcp/tools/task.ts` | 受理面接线（仓视图注入、开关、回执留痕） |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` | 纯函数层守卫（18 例） |
| `src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts` | 受理面守卫（5 例） |
| `docs/MCP-SPEC.md` | v1.83 口径注记 + `autoExtendAllowedPaths` 入参 + 回执键 |
| `reports/ops/contract-acceptance-precheck.md` | 本报告 |
| `reports/ops/contract-acceptance-precheck/contracts.json` | 三条实证的**真实合同面**固化留档 |
| `reports/ops/contract-acceptance-precheck/demo-precheck.ts` | 演示脚本（`npx tsx` 直跑） |
| `reports/ops/contract-acceptance-precheck/demo-output.txt` | 演示实录（232 行） |
| `reports/ops/contract-acceptance-precheck/jest-targeted.txt` | §3.3 自验实录 |
| `reports/ops/contract-acceptance-precheck/tsc-build-backend.txt` | §3.4 自验实录 |
| `reports/weak-model/task_1797736881270_8.md` | 自报（实际模型 / 与上轮差异 / 越界次数） |
