# OpenClaw 通道透传模型绑定 R2 · 执行报告（task_1796735607037_12）

> 砌墨（openclaw）· 先把状态画清楚：上一轮红的就是这 2 条，本轮只改这 2 条 → 验收全绿。

## 1. 自报

- 模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）。
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`（未用 `mise exec --`），与 `.mise.toml` / `.nvmrc` 的 `23.11.1` 一致。
- worktree（`pwd` 实取）：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796735607037_12/worktree`；分支 `autopilot/mission-openclaw-model-passthrough-r2`；开工时 HEAD = 基线 `0e6a1030`，`git status --short` 为空。
- 基线漂移：`origin/master` = `1ad05e4c`，`0e6a1030..origin/master` 共 5 个提交（#157 的合并、发版验收报告、日报 §11），改动全在 `reports/ui-ab/…` 与 `reports/weak-model/…` 下别的文件，**未碰本单写范围**（`git diff --stat 0e6a1030...origin/master -- <写范围 3 文件>` 为空）；`git merge-tree --write-tree --name-only origin/master HEAD` exit 0、无冲突。未 rebase、未改基线。
- 轮数：本单首轮（上一轮 `task_1796734683673_6` 的返修）。一次通过率：待父会话复核。
- 耗时：以 Stratix 时间戳为准，本报告不自写起止。

## 2. 改了哪两条用例（只动这两处；实现、其它用例、其它断言未动）

| # | 文件:行（改后，取自 `grep -n`） | 改前 | 改后 |
|---|---|---|---|
| 1 | `src/app/__tests__/cli-transport-adapters.test.ts:671-672` | 用例 `openclaw / dsh / custom：**不映射** model（argv 里一个模型旗标都不带）`（基线在 `:671`），断言 `not.toContain('--model')` + `toEqual(['agent','--message','回复 pong','--json'])` | **按合同废止**：整条删除，原位留两行注释 —— openclaw 已改为映射 `--model`，见下方 openclaw 映射用例（同文件 `:674`，上一轮新增）；dsh / custom 的「不映射」覆盖在 `src/app/__tests__/cli-transport-dsh.test.ts:69` 与 `src/app/__tests__/cli-transport-custom.test.ts:133`，不受影响 |
| 2 | `src/app/__tests__/cli-transport.test.ts:95`（标题）、`:100-103`（断言） | 用例 `openclaw：该 adapter 不映射 model ⇒ 绑了模型真 argv 里也没有模型旗标`，断言 `not.toContain('--model')` / `not.toContain('-m')` | **按合同翻转**：标题改为 `openclaw：该 adapter 映射 model ⇒ 绑了模型真 argv 里带 --model <model>（--message 之前）`；断言改为 `--model` 恰好 1 个、下一个元素是 `'glm-5.4'`、位置在 `--message` 之前。夹具三行逐字未动 |

`git diff --stat`（不含报告）：`2 files changed, 7 insertions(+), 10 deletions(-)`。没有放宽断言、没有 skip、没有删别的既有断言。

## 3. 验收（最后一次代码改动之后，按派单顺序各跑一遍）

改前基线（HEAD = `0e6a1030`，只重跑了两个用例文件）：`npx jest <两文件> --runInBand` **exit 1**，`Tests: 2 failed, 71 passed, 73 total`，红的正是上表 2 条。

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` / `typecheck:app` / `typecheck:tests` | 0 / 0 / 0 | 三份日志各 13 行，无 TS 报错 |
| `npx jest <派单 6 个文件> --runInBand` | **0** | `Test Suites: 6 passed, 6 total`；`Tests: 254 passed, 254 total` |
| `npx jest src/architecture --runInBand` | **0** | `Test Suites: 4 passed, 4 total`；`Tests: 27 passed, 27 total` |
| `npx jest --maxWorkers=4` | **0** | `Test Suites: 1 skipped, 528 passed, 528 of 529 total`；`Tests: 19 skipped, 8577 passed, 8596 total`；`Time: 70.036 s` |
| `git diff --check` | **0** | 无输出 |

- 全量 jest 前 `nproc` = 20、load average 4.21，未与别的重命令并行；日志 `/tmp/ocm2_16_full.log`，失败标记 0 条（`grep "✕"` 命中 2 行，都是带 ✕ 字样的**通过**用例标题）。
- 用例数对账：上一轮交付态全量 `2 failed, 19 skipped, 8576 passed, 8597 total` → 本轮 `19 skipped, 8577 passed, 8596 total`。总数 −1（用例 1 废止），通过数 +1（8576 + 2 条转绿 − 1 条废止 = 8577），对得上。定向 6 文件：上一轮暂存补丁态 254 → 本轮 254，一致。

## 4. 变异抽检（证明翻转后的用例 2 咬得住实现）

- M1：`src/app/services/cli-transport/adapters/openclaw.ts:149` 的 `if (model)` 改成 `if (false && model)` → 套件 `Test suite failed to run`、`Tests: 0 total`，是编译失败，**不算杀死**。
- M2：同一行改成 `if (model && model.length > 1e9)`（类型合法，分支走到但不加旗标）→ 两文件 jest **exit 1**，`Tests: 2 failed, 70 passed, 72 total`，红的是 `openclaw：该 adapter 映射 model ⇒ …`（本轮翻转的用例 2）与 `openclaw：带 model 时在 --message 前追加 --model；不带 model 不加旗标`（上一轮新增）。**杀死 1 处，存活 0 处。**
- 两次变异后均 `cp` 备份还原：`cmp` exit 0，改前改后 sha256 同为 `09c57a094bc2639bd1603dac04db398730f366e6210b0d89a1599d7027b0356c`；还原后 `git status --short` 只有 2 个测试文件。第 3 节验收全部在还原之后跑。

## 5. 偏差（原条款 → 做法 → 理由，留父会话裁决）

1. **实现文件被临时改坏过两次（变异抽检）** → 写范围禁改实现文件；做法是备份 → 改坏 → 跑 → 还原并比对 sha256，交付 diff 不含它。理由：worker 技能第 6 条要求新断言做变异抽检，翻转后的用例 2 等价于新断言。若父会话认为 G1 下连临时变异也不许，这一条算越界，请裁决。
2. **`npm run typecheck && … && …** → 三条拆开各跑各记退出码。理由：整条 `&&` 链只给一个退出码；三条都是 0，链式跑法结果相同。
3. **改前基线** → 只重跑了两个用例文件的定向 jest；全量基线引用上一轮报告第 0 节 A 的数字（同一基线 `0e6a1030`），没有自己再跑一遍全量。理由：12 分钟预算。
4. 合同片段里的 `// …夹具照旧…` 是占位说明，没有照抄进文件；夹具三行逐字未动（见 diff）。

## 6. 已知限制与未验证项

- 用例 2 走的是 `createFakeProcessFactory` 替身：只证明 adapter 造出的 argv 形状，**不证明真实 `openclaw` CLI 接受这个位置的 `--model`**。真 CLI 实跑（上一轮报告第 0 节 B，FAIL 未跑成）本轮没做，仍待父会话裁决。
- 没有在合并树（`origin/master` + 本分支）上跑验收：master 没碰写范围文件、只读试合并无冲突，按技能口径不触发。
- 暂存后的 `git diff --cached --check` 在提交链里跑，非 0 则链在提交之前停住 —— 本提交存在即说明它为 0。
- 报告写完之后不再改代码；提交后发现的错按合同不 amend。
