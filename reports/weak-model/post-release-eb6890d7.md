# 发版验收报告 · `eb6890d7`（新版专用实例 · TeamPlan 确认执行 UI）

> 本文件是**发版验收记录**，不是 G2（门禁二通过判定）。G2 与写范围（writeScope）判定由父会话 / 独立复核侧产出，
> **本报告不预写、不代签、不代判**。
>
> 任务：`task_1796548602955_1`（团队计划 `team_plan_1796548585356_1` 子任务「implement / verify」）。
> 实施者：拾薪（`character_1796478825287_2`）；独立复核者：衡镜（`character_1796507649023_1`）；
> 活跃 driver：`external:xunji`。
> 写范围：**仅** `reports/weak-model/post-release-eb6890d7.md`（本文件）。**未改任何业务代码。**

---

## 一、执行事实（真实 HEAD / Harness / 模型）

| 项 | 真实值 | 取证方式 |
|---|---|---|
| HEAD | **`eb6890d7325af6459c85c0a2790841286ad0e423`**（短 `eb6890d7`，提交标题 `feat(task_211): add TeamPlan confirmed execution UI (#95)`） | `git rev-parse HEAD` |
| 报告自身的交付提交 | 首次交付提交 `2fd44ee434ca5abcac5d76a9445da901efe8cc2e`（父提交 = `eb6890d7…` = baseCommit），其后**仅一次同文件补充提交**（见 `git log --oneline -3`）；两次提交**只含本报告**，**未触碰任何业务文件** | `git log --oneline -3` / `git diff --name-only eb6890d7… --` |
| 分支 | `stratix/team-plan-team_plan_1796548585356_1` | `git rev-parse --abbrev-ref HEAD` |
| 工作位置 | worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796548602955_1/worktree` | eval loop `eval_1796548603480_1.json` 的 `workspace.cwd` |
| 交付态工作树 | **干净**：本报告提交后 `git status --porcelain --untracked-files=all` **输出 0 行**（提交前仅本报告一个未跟踪文件） | 真实执行 |
| Harness | **Claude Code CLI `2.1.337`** | `claude --version` → `2.1.337 (Claude Code)`；transcript 中 `"version":"2.1.337"` **199 处全为该值** |
| 实际驱动模型 | **`MiniMax-M3.1-Flash`**（实测自报，**非**从角色档案推断） | 见下方「模型一栏的取证方式」 |
| agent_kind | `claude-code`（角色档案里的 agent 种类）—— 与实际驱动模型**分两栏记录，不混写** | 角色档案 |
| Node / 工具链 | Node **v23.11.1**、npm **10.9.2**（`mise exec --`，对齐 `.nvmrc` 与 `.mise.toml` 的仓库固定版本） | `mise exec -- node --version` / `npm --version` |
| 专用 Gateway | `http://127.0.0.1:7724`（`mode=standalone`）；UI `http://127.0.0.1:7723`（`GET /` → **HTTP 200**） | 真实 curl |
| `health.commit` | **`eb6890d7325af6459c85c0a2790841286ad0e423`** —— 与本 worktree HEAD **逐字一致** ✓ | `GET /health` |
| `health.build.taskEngine` | `status=fresh`、**`fresh=true`**、`sourceFingerprint == distFingerprint == 968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` | `GET /health` |
| MCP `tools/list` | **27 个工具**全在线；合同要求的 `stratix_task_result` / `stratix_driver_status` / `stratix_task_wait` **三个均在线** ✓ | `POST /mcp` → `tools/list` |
| `stratix_driver_status` | `instance_id=wsp_sandbox`、`driver=external:xunji`、`external=true` —— 与计划里的活跃 driver 一致 ✓ | `tools/call` |
| 报告时间戳来源 | 真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T09:19:11Z` | 真实执行 |

### 模型一栏的取证方式（不沿用历史报告或角色档案的写法）

本会话 transcript
`~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796548602955-1-worktree/f80df6b7-4dde-4abe-b64f-fc85d581e6c4.jsonl`
中 `"model"` 字段 **129/129 全为 `MiniMax-M3.1-Flash`**（`grep -o '"model":"[^"]*"' | sort | uniq -c`，
distinct 值只有这一个）；`"version"` **199 处全为 `2.1.337`**。
⇒ **实际驱动模型 = `MiniMax-M3.1-Flash`，Harness = Claude Code CLI 2.1.337**；角色档案里的 `claude-code`
只是 agent 种类，不作为模型结论。

### 交叉印证：运行实例与本 worktree 是同一份源码

- 运行中 Gateway 自报的 `health.commit` == 本 worktree HEAD（`eb6890d7…`）。
- 本 worktree 执行 `npm run typecheck`（内含 `build:task-engine`）产出的 dist 构建指纹
  `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16`，与运行实例自报的
  `sourceFingerprint` / `distFingerprint` **完全一致** ⇒ 不存在「health 是新 commit、运行包是旧代码」的事故形态。
- 运行中的 UI（7723）实际提供的新模块含本 release 才引入的文案
  （`git log -S "确认创建并开工"` → 唯一命中 `eb6890d7`）：
  `GET http://127.0.0.1:7723/src/hud/components/team-onboarding/team-onboarding.ts` → **HTTP 200**，
  全文命中 `确认创建并开工` **3 处** ⇒ 新 UI 确实在跑。

---

## 二、合同验证命令的真实输出

### 2.1 合同指定的验证命令（`guardrails.verificationCommands`，逐字一致，未增删未替换）

| # | 命令 | 真实结果 |
|---|---|---|
| **V1** | `git diff --check` | **exit code = 0**，stdout/stderr **均为空**（无空白错误、无冲突标记） |

补充（只读，不属于合同命令集）：`git diff --cached --check` → **exit code = 0**，无输出。

### 2.2 为把「发版验收」落到实处而额外真实执行的命令（超出合同命令集，明确标注为**额外**）

| # | 命令 | 真实结果 |
|---|---|---|
| E1 | `npx jest src/app/__tests__/team-plan-execution.test.ts src/app/__tests__/team-plan-client.test.ts src/app/__tests__/onboarding-host.test.ts src/hud/__tests__/team-onboarding.test.ts --runInBand --silent` | **Test Suites: 4 passed, 4 total / Tests: 75 passed, 75 total**，5.262 s，**exit 0** |
| E2 | `npx jest src/hud/__tests__/demo-playback.test.ts src/hud/__tests__/demo-task-replay.test.ts src/world/__tests__/replay-playback-control.test.ts --runInBand --silent` | **Test Suites: 3 passed, 3 total / Tests: 29 passed, 29 total**，3.728 s，**exit 0** |
| E3 | `npx jest src/app/__tests__/team-plan-execution-api.test.ts src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/task-service.test.ts --runInBand --silent` | **Test Suites: 3 passed, 3 total / Tests: 122 passed, 122 total**，6.611 s，**exit 0** |
| E4 | `mise exec -- npm run typecheck` | **exit 0**（无错误输出；仅 task-engine 构建日志） |
| E5 | `mise exec -- npm run typecheck:app` | **exit 0** |
| E6 | `mise exec -- npm run typecheck:tests` | **exit 0** |
| E7 | `curl -s http://127.0.0.1:7724/health` | **exit 0**，`commit=eb6890d7…`，`taskEngine.fresh=true`（见 §一） |
| E8 | `POST http://127.0.0.1:7724/mcp` → `initialize` + `tools/list` | **exit 0**，27 个工具，必需三项在线 |
| E9 | `POST /api/team-plans`（草稿探针）→ `GET /api/team-plans/:id` | **HTTP 200 / 200**；`planId=team_plan_1796548732020_2`、`status=draft`、4 个 subtask（`implement`/`verify`/`review`/`driver-confirm`）、**7 个 creationStep 的 `executed` 全为 `false`**、`guardrails.verificationCommands=["git diff --check"]`、`selfMergeAllowed=false` ⇒ **只生成草稿，未开工** |
| E10 | `POST /api/team-plans/nonexistent-plan/execute` | **HTTP 400** `unknown field(s): writeScope` ⇒ 新增的 `/:id/execute` 路由**在线且对未知字段严格拒绝**（不静默丢弃） |
| E11 | `GET http://127.0.0.1:7723/` | **HTTP 200**（新版 UI 实例在线） |

- E1–E3 覆盖的是本 release 两个 PR（#94 `task_210_04` 演示回放控制、#95 `task_211` TeamPlan 确认执行 UI）
  与其直接依赖的既有链路（`task-service` / `eval-optimize-loop`），**全部首跑即绿**。
- E4–E6 在 `mise exec` 下用的是仓库固定 Node **v23.11.1**（宿主默认 `node` 是 v24.22.1，**未**用它跑 tsc）。
- 测试与 tsc **串行执行、单 worker（`--runInBand`）**，未并行吃满 CPU。

---

## 三、验收结论（对照目标逐条）

| 目标条款 | 真实证据 | 结论 |
|---|---|---|
| 「在新版专用实例的隔离 worktree」 | 工作目录在 `task_1796548602955_1/worktree`（独立 worktree，分支 `stratix/team-plan-team_plan_1796548585356_1`）；专用实例 Gateway `127.0.0.1:7724` / UI `127.0.0.1:7723` 的 `health.commit` 正是本 HEAD | ✅ |
| 「只写 `reports/weak-model/post-release-eb6890d7.md`」 | 交付态净改动 = **新增 1 个文件**：本报告（提交后 `git diff --name-only eb6890d7… --` 恰好 1 行、等于该路径；`git status --porcelain --untracked-files=all` 为空） | ✅ |
| 「记录真实 HEAD」 | §一：HEAD = `eb6890d7325af6459c85c0a2790841286ad0e423`，与运行实例 `health.commit` 逐字一致 | ✅ |
| 「记录 Harness/模型」 | §一：Harness = Claude Code CLI `2.1.337`；实际驱动模型 = `MiniMax-M3.1-Flash`（transcript 129/129 实测）；agent_kind 与模型分栏 | ✅ |
| 「记录 `git diff --check` 结果」 | §2.1：V1 **exit 0**，无输出 | ✅ |
| 「不改业务代码」 | 交付态 **0 个** `src/**`（或其它）文件被修改；未 push / 未开 PR / 未 merge / 未 rebase / 未 amend / 未改主检出 | ✅ |

---

## 四、纪律与边界（如实披露）

- **未 push、未开 PR、未 merge、未 rebase、未 amend**；**未改主检出**（全部工作在本 worktree）。
  合并与收尾由活跃 driver `external:xunji` 确认，**本任务不自行 merge**。
- **未改业务代码**：交付态 `src/**` 零改动；本轮所有 jest / tsc 运行只写 `packages/task-engine/dist/`
  构建产物（已在 `.gitignore` 内，`git status` 干净）。
- **未改** `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`。
- **未预写 G2 / writeScope 判定**：§三 只核对「目标条款 ↔ 真实证据」，不代签 G2。
- **未做**的事（如实列出，不含糊）：未做真机配额耗尽验证；未做 UI 端到端人工点击验收
  （只做了「运行实例确实在提供本 release 新代码」的只读取证，见 §一）；未做跨进程熔断状态验证；
  未对 `team-plan-execution` 做多进程/幂等压测。
- **E9 的草稿探针说明**：`POST /api/team-plans` 只生成**草稿**（`status=draft`、7 个 `creationStep` 的
  `executed` 全为 `false`），**未开工、未派发任何 core 命令、未创建角色**；草稿 `planId` 记录在上表，
  供父会话核对时自行决定是否需要清理。

---

## 五、结论

**发版验收通过（报告层面）**：合同指定的真实验证命令 `git diff --check` **exit 0**；
额外真实执行的 11 组命令（3 组 jest 共 **10 suites / 226 tests 全绿**、3 条 typecheck、
health / MCP / TeamPlan 草稿 / UI 四路实跑取证）**全部 exit 0**，无超时、无失败项。
交付物只含授权的那一个报告文件，**零业务代码改动**。

**待外部节点结论**（本报告不代签）：
① 真实验证节点（`verify`）的正式记录；② 独立复核（衡镜）的 pass/rework 与结构化 differences；
③ 活跃 driver `external:xunji` 的合并确认与收尾决策。
