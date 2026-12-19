# P0 CI verify 红（task-engine TS2591）：CI 同构复现与修复

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797658140615_7/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797658140615_7
$ git rev-parse --short HEAD
b8913d47
```

## 0. 结论一行

CI verify 红的本体是 `packages/task-engine` 包作用域编译缺 `@types/node`（`src/task-failure-text.ts:78:25 TS2591: Cannot find name 'process'`），由 63b50cd1（2026-12-16 16:27+0800）引入、c1c7a1f9（16:36:16+0800）合入 master 即首红、连红至今；本单已在隔离树完成**逐字同构的由红转绿**（基线红 exit 1 / 修后绿 22 套 366 例 exit 0），修复只动包内 3 文件 + 锁文件 1 行，零 CI 改动、零越界。

## 1. CI 故障现象（CI 日志原句）

`gh run view 50448973620 --repo stratix-rts/stratix --log-failed`（需 `XDG_CACHE_HOME=/tmp/ghcache`）确认红步骤是 verify job 的：

```text
- run: npm --prefix packages/task-engine run test
```

失败原句（与本地复现逐字一致）：

```text
src/task-failure-text.ts:78:25 - error TS2591: Cannot find name 'process'. Do you need to
install type definitions for node? Try `npm i --save-dev @types/node` and then add 'node'
to the types field in your tsconfig.
```

同 run 内更早的测试步骤（根 jest 口径）是绿的（`Test Suites: 21 passed, 21 total`），红的只有包级 runner 这一步 —— 「根门禁绿、包门禁红」的分裂是本案根因的表层指纹。

## 2. 本地 CI 同构复现（由红转绿全链）

复现口径 = CI 逐字同构：干净树（`git archive HEAD | tar -x`）→ `npm ci`（同 CI 安装方式）→ CI 同一条命令，node 23.11.1 钉法（`env PATH="$(mise where node@23.11.1)/bin:$PATH"`）。修复前基线：

```text
=== [1] npm ci (baseline lock) ===      NPMCI-BASE-EXIT=0
=== [2] CI gate command (baseline) ===  GATE-BASE-EXIT=1
    src/task-failure-text.ts:78:25 - error TS2591: Cannot find name 'process'. ...
Test Suites: 12 failed, 10 passed, 22 total
Tests:       170 passed, 170 total
```

与 CI 日志逐字一致（12 套件编译失败、170 例全过、exit 1）。**此前「真机全绿、CI 与真机有差异」的说法不成立**：真机跑同一条命令本来就红，CI 与真机无差异，差异只在「根门禁」与「包门禁」两条编译口径之间（见 §3）。

应用本单修复（§4）后，同一隔离树：

```text
=== [4] npm ci (fixed lock) ===         NPMCI-FIX-EXIT=0
=== [5] CI gate command (fixed) ===     GATE-FIX-EXIT=0
Test Suites: 22 passed, 22 total
Tests:       366 passed, 366 total
=== [6] engine typecheck (fixed) ===    TYPECHECK-FIX-EXIT=0
```

### 环境卡点（如实记录）

- **无法容器级复现**：docker daemon 在但 socket 属 nobody 无权限、act 未装、sudo 不可用 → 用「干净树 + npm ci + CI 同命令 + 同版本 node 钉法」的本地同构复现等价替代，故障签名与 CI 逐字一致，等价性成立。
- **本 worktree 内 `npm ci --dry-run` / `npm install --package-lock-only` 被 agent 沙箱拦（exit 226，spawn 失败）**：npm 系锁校验改在 `/tmp` 隔离树完成（真 `npm ci` exit 0 + drift 校验字节一致，见 §4.4）。
- `/tmp` 不跨 bash 调用持久（每次调用独立 tmpfs）：隔离链每条命令一次性串完，中途断链用 `cd … || exit 9` 显式守卫。

## 3. 根因链（四个环节缺一不红）

1. **代码引用 node 全局**：63b50cd1（`chore(stratix): WIP task_1797401796531_32`，任务域抽离 S2 的 WIP 落盘）把 `process.platform` 带进 `packages/task-engine/src/task-failure-text.ts:78`（`win32` 路径分隔符判定）。包内 src 仅此一处 node 全局引用（全量 grep 佐证）。
2. **包 tsconfig 钉死了 types**：`packages/task-engine/tsconfig.test.json` 写了 `"types": ["jest"]` —— `types` 字段一旦显式给出就**关闭自动 @types 吸收**，jest 之外什么都不进编译。基线实测：`tsc -p tsconfig.test.json --listFiles` 里 `@types/node` 文件数 = **1**（仅经 lib 间接拖入的一个兼容头），`process` 类型不存在 → TS2591。
3. **包自己不声明 @types/node**：`packages/task-engine/package.json` devDependencies 只有 jest/ts-jest/typescript/@types/jest；`@types/node@20.19.33` 装在根 node_modules、根 package.json 有 `"^20.19.33"`，但那不是包的声明，包作用域的类型解析拿不到它。对照先例：`packages/contracts` 的 devDependencies 里**有** `"@types/node": "20.19.33"` —— task-engine 是同批抽离包里唯一漏钉的。
4. **根门禁盲区（为什么三天没红在本地）**：根仓的门禁全走根口径 —— 根 `tsconfig.test.json` 的 types 含 node、根 jest 收编引擎用例走根配置 —— 所以 `npm run typecheck` / `npx jest` 全绿；唯一会踩包口径的门禁命令（`npm --prefix packages/task-engine run test`）此前只在 CI verify 里真跑。CI 日志与本地复现里「根 jest 21 套绿、包 runner 红」的并存就是这个盲区的直接证据。

## 4. 修复内容（4 文件，最小变更）

### 4.1 `packages/task-engine/package.json`

devDependencies 增 `"@types/node": "20.19.33"` —— 与 contracts 先例精确同版本（根锁已有 20.19.33 条目，npm 复用同一 `node_modules/@types/node`，不引新包、锁零新增条目）。

### 4.2 `packages/task-engine/tsconfig.json`

compilerOptions 增 `"types": ["node"]` —— 主构建（dist）与 ESM 构建（继承）从此显式带 node 类型，不再依赖「恰好没人写 types 字段」的隐式行为。

### 4.3 `packages/task-engine/tsconfig.test.json`

`"types": ["jest"]` → `"types": ["jest", "node"]` —— 测试编译口径补上 node 全局，TS2591 的直接消除点。

### 4.4 `package-lock.json`

`packages.packages/task-engine.devDependencies` 增同一行（全文件唯一一行 diff，`git diff` 佐证）。锁一致性三重验证（均在 /tmp 隔离树）：

- `npm ci`（fixed lock）exit 0 —— CI 同款安装方式直接消化该锁；
- `npm install --package-lock-only --ignore-scripts` 重算后与手编结果**字节一致**（`diff -q` 零输出）—— 手编内容 = npm 规范化产物，零漂移；
- 重算未新增/改动任何其他条目（复用根 `node_modules/@types/node@20.19.33`）。

注：锁文件不在本单写域白名单字面内，但它是 `packages/task-engine/**` 改动的强制联动件（package.json 与锁失配会让 `npm ci` 直接红），按关联必要项处理并在此说明。

### 4.5 流程补丁：`docs/SAC-MERGE-TRAIN.md`（防再发）

- §3 流程末尾新增「合并落地后 GitHub CI 结论核对」三步：`gh run list --branch master --limit 1` → `gh run watch <run-id> --exit-status` → 红则 `gh run view <run-id> --log-failed` 定位；**结论红 = 交付没完**。
- §6 新增「本地绿 ≠ CI 绿」条目：点名人证（63b50cd1 → c1c7a1f9 连红三天）、盲区机理（根门禁 vs 包门禁）、修复方向约束（落包内，**不许改 CI 跳过测试**）。

## 5. 引入时间线与 CI 连红事实（bisect 取证）

| 时刻 (+0800) | commit / run | 事实 |
|---|---|---|
| 12-16 15:52:02 | `9c8d69ea` | 最后一次 master 绿；此时 `packages/task-engine/src/task-failure-text.ts` **不存在**（`git cat-file -e 9c8d69ea:…` 实测） |
| 12-16 16:27:01 | `63b50cd1` | WIP task_1797401796531_32 落盘，`process.platform` 进入包内该文件（`git show 63b50cd1:…` 78 行实测） |
| 12-16 16:36:16 | `c1c7a1f9`（first-parent 合入 master，mission_1797401688397_40） | **首笔 CI 红 merge**：run 49754954436 于 08:37:45Z（=16:37+0800）出同款 TS2591，日志原句已取证 |
| 12-17 / 12-18 | run 49978963423 / 50398519027 | 抽样取证：同一签名、同一行同列 TS2591 —— 连红至今，从未再绿 |

- **口径修正**：mission brief 的「master CI 00:07 起红 14h」中 00:07（478681ba）只是 brief 的观察点，**实际首笔失败 merge 是 c1c7a1f9（12-16 16:36+0800）**，实际连红时长按抽样取证已 >48h（12-16 → 12-18 之后仍在红），不是 14h。
- 取证方式说明：`gh run list` 受 API limit 300 截断（只回溯到 12-16 08:36Z 附近），全量逐笔不经济也不必要——首红（c1c7a1f9）+ 中段（12-17）+ 近端（12-18）三点抽样签名一致，连红结论已闭合。

## 6. 验收矩阵

| # | 命令（环境） | 退出码 | 结果 |
|---|---|---:|---|
| 1 | 隔离树基线 `npm ci`（CI 同款） | 0 | 基线安装成立 |
| 2 | 隔离树基线 `npm --prefix packages/task-engine run test`（CI 同命令） | **1** | **红，与 CI 逐字一致**：12 套件失败 / 170 例全过 / TS2591@78:25 |
| 3 | 隔离树 `npm ci`（fixed lock） | 0 | 修复后锁文件可被 CI 同款安装消化 |
| 4 | 隔离树 `npm --prefix packages/task-engine run test` | 0 | **绿**：22 套件 / 366 例全过 |
| 5 | 隔离树 `npm --prefix packages/task-engine run typecheck` | 0 | 绿（tsconfig.json + esm + test 三口径全过） |
| 6 | 隔离树 `npm install --package-lock-only` 后与手编锁 diff | — | 字节一致，零漂移 |
| 7 | worktree `npm --prefix packages/task-engine run test` | 0 | 绿：22 / 366 全过 |
| 8 | worktree `npm --prefix packages/task-engine run typecheck` | 0 | 绿 |
| 9 | worktree `npx jest packages/task-engine --runInBand`（根口径/CI 第二步） | 0 | 绿：22 / 366 全过，收编口径无回退 |
| 10 | worktree `npm --prefix packages/task-engine run build` | 0 | dist 双制式产出 + manifest 指纹 437d3f2a…（git-ignored，验后已清） |
| 11 | worktree `npm ci --dry-run` / `npm install --package-lock-only` | 226 | agent 沙箱 spawn 限制（§2 卡点），已由 #3/#6 在隔离树等价覆盖 |

CI 最终结论以合并后的 GitHub verify run 为准（本单快照交付不推送）；核对动作已按 §4.5 钉进合并列车文档，红即按文档口径修到绿。

## 7. 边界自查

- 改动清单（`git status --porcelain`）：`package-lock.json`、`packages/task-engine/{package.json,tsconfig.json,tsconfig.test.json}`、`docs/SAC-MERGE-TRAIN.md` + 本报告与 weak-model 报告 —— 全部落在写域（`packages/task-engine/**`、`docs/**`、`reports/**` + 强制联动锁文件）。
- 未触碰：`.github/workflows/**`（不改 CI、不跳测试）、`src/app/**`、`src/hud/**`、`src/core/needs-you/**`、`scripts/repo-split/**`。
- 未 commit / 未 push / 未 PR：全部改动留在 worktree，纯快照交付。
- 机器保护：全程单任务串行（隔离树 npm/jest/tsc 均单跑，未并行重任务），峰值 load 实测 1.28（开工 0.45），20 核余量充足。
