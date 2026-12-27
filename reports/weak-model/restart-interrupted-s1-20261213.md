# 开机对账落账带 restart_interrupted 标记（S1）

- 任务号：`task_1797093090600_11`（真源核对见 §0.2）
- 编组任务：`mission_1796770596231_13` · S1（真源核对见 §0.2）
- 执行角色：验潮（OpenClaw 通道 · 发版后真机验收角色）
- 模型标识：`newapi/MiniMax-M3.1-Flash`
- 分支：`stratix/task_1797093090600_11`
- 起止时刻：以 Stratix 时间戳为准（派单 checkpoint `at=1797093090607`，见 §0.2）
- 轮数：返修轮（world-snapshot checkpoint 原文：「返修：继续派任务 task_1797093090600_11，编组任务回到 running」）
- 一次通过率：待父会话复核

## 0. 开工取证

### 0.1 工作目录与分支

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797093090600_11/worktree
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797093090600_11/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797093090600_11
```

`git -C /home/hotjp/Work/stratix-autopilot worktree list | grep 1797093090600`：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797093090600_11/worktree   6e59bb2b [stratix/task_1797093090600_11]
```

开工基线 commit：`6e59bb2b`（Merge branch 'stratix/task_1797090875678_1'）。本单全部改动只落在该 worktree 内。

### 0.2 任务号真源核对

`/home/hotjp/Work/stratix-autopilot-data/world-snapshot.json`：

- `grep -c -F 'task_1797093090600_11'` → **1**（命中一次）
- `grep -c -F 'mission_1796770596231_13'` → **1**（命中一次）
- 命中点上下文（定宽窗口，`str.find`）：`"checkpoints":[{"at":1797093090607,"note":"返修：继续派任务 task_1797093090600_11，编组任务回到 running"}]`
- 编组任务原文：`"mission_1796770596231_13","title":"worker 跨网关重启存活并续接：先做中断说明与凭证据续接，真存活先探针","phase":"running"`

⇒ 任务号与编组任务号均取自真源，不是从 worktree 目录名反推。

### 0.3 基线漂移核对

开工时 `origin/master` 已从本单基线 `6e59bb2b` 前进到 `ef54326e`：

```
$ git log --oneline 6e59bb2b..origin/master
ef54326e Merge branch 'stratix/task_1797091811197_5' —— 需求门 cancelled 依赖不再放行…
30b05941 fix(gateway): 需求门 cancelled 依赖不再放行——门依赖须 done 才满足（task_1797091811197_5）
```

漂动触及的文件（`git diff --name-only 6e59bb2b..origin/master`）：

```
packages/task-engine/src/mission-machine.ts
packages/task-engine/src/mission-queue.ts
packages/task-engine/tests/mission-gate-dependency.test.ts
reports/weak-model/reqgate-dep-locked-20261213.md
src/stratix-gateway/mcp/__tests__/mission-gate-dependency.test.ts
src/stratix-gateway/mcp/tools/governance.ts
src/stratix-gateway/mcp/tools/mission.ts
```

⇒ **与本单写范围零重叠**（本单写范围：`instance-loader-node.ts`、`packages/task-engine/src/result.ts`、
两个测试文件、reports）。不 rebase、不改基线；合并时以 master 为准即可。

## 1. 改了什么（file:line）

### 1.1 中断原因常量：带上可判前缀

`src/app/services/persistence/instance-loader-node.ts:100`

```ts
export const ORPHAN_TASK_INTERRUPT_REASON = '重启中断：服务重启导致执行中断';
```

改前：`'服务重启导致执行中断'`（无前缀 ⇒ 前缀表匹配不上 ⇒ 落成泛化的 `task_failed`）。

JSDoc 写在 `src/app/services/persistence/instance-loader-node.ts:86-99`，逐条写明「前缀即判据」的对账口径与 why：

- 失败分类码由 `@stratix-rts/task-engine` 的 `taskFailureCode` 从 **output 开头的前缀** 映射 ⇒
  「重启中断：」就是「本次失败是网关重启打断、不是任务本身出错」的唯一判据，供 S2 对账分流。
- 前缀唯一且不与既有前缀表冲突（逐条比对见 §2.3）。
- 不新增相位词：`restart_interrupted` 是**失败分类码**，任务相位仍是既有 `failed`。
- 前缀在头部 ⇒ 现场保存把 notice 追加在末尾后，头部前缀不被破坏。

两处写入点（值随常量走，未改结构）：

- `src/app/services/persistence/instance-loader-node.ts:287` —— ①同步段：`output: ORPHAN_TASK_INTERRUPT_REASON`（无 await，先落终态）。
- `src/app/services/persistence/instance-loader-node.ts:318` —— ②异步段：`output: appendTaskArtifactNotice(ORPHAN_TASK_INTERRUPT_REASON, …)`。

### 1.2 前缀表：新增失败分类码

`packages/task-engine/src/result.ts:145`（前缀表 `prefixes`；函数体 `:124`；注释 `:141-144`）

```ts
    // 「重启中断：」前缀 = 开机对账把 running 行落成 failed 时的中断原因（@since task_1797093090600_11 · S1）。
    // why 挨着「已中断」放：两者都是「人话可辨的中断码」——「已中断」= 人工停止（既有 aborted 口径不动），
    //   「重启中断」= 网关重启打断（新增分类码）；相邻放便于对照，且顺序**不影响**判定
    //   （匹配锚定串首 + 两个前缀互不为前缀）。
    ['重启中断', 'restart_interrupted'],
    ['已中断', 'aborted'],
```

同时给 `taskFailureCode` 补了 JSDoc（`packages/task-engine/src/result.ts:115-123`），写明「前缀即判据」的机制与「顺序安全」的理由。

### 1.3 中断时刻与信封字段：读口现成，零改动

- 对账已写 `endedAt`：①同步段与②异步段落库时都带 `endedAt`（`instance-loader-node.ts` 的 `finalized`）。
- 库行 → 记录：`src/app/services/persistence/task-record-dao.ts:1018`
  `endedAt: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at)`。
- 结果信封：`src/app/services/task-result-node.ts:353` `failureCode: taskFailureCode(task)`；
  `src/app/services/task-result-node.ts:389` `endedAt: task.endedAt ?? null`。

⇒ **failureCode 与 endedAt 本来就一起带出，本单零改动**，只新增一条测试把这个行为钉住（§3.2 测试 5）。

## 2. 前缀选取理由（为什么是「重启中断：」，为什么顺序安全）

### 2.1 为什么加前缀

`taskFailureCode`（`packages/task-engine/src/result.ts:124`）靠 **output 开头的人话前缀** 映射分类码，
匹配不上 ⇒ 泛化的 `task_failed`。改前对账写的是 `'服务重启导致执行中断'`，前缀表里没有它 ⇒
「重启中断」与「其它失败」在下游不可区分。加前缀是本单唯一的改造手段，且不动任何相位词。

### 2.2 为什么选「重启中断」这四个字

| 候选 | 判定 |
| --- | --- |
| `重启中断` | ✅ 采纳。人话可读；与「重启」这一事件强绑定；与既有前缀无一互为前缀 |
| `服务重启导致执行中断` | ❌ 太长；像一句原因不像「一类」；且它不是前缀、判据不成立 |
| `重启导致执行中断` | ❌ 语义偏「原因」不像「分类」；下游读码时不如「重启中断」直观 |
| `已重启中断` / `网关重启中断` | ❌ 「已重启」易被读成「已经重启过」；「网关」前缀与既有 `CLI …` 前缀风格不一致 |

### 2.3 前缀唯一性（与既有前缀表逐条比对）

既有前缀：`写范围越界`、`交付验证失败`、`交付证据不完整`、`空闲超时`、`输出预算耗尽`、`CLI 拉起失败`、
`执行超时`、`CLI 异常退出`、`CLI 报错`、`已中断`。

- 逐条比对：**没有任何一个既有前缀与「重启中断」互为前缀**（`已中断` 首字是「已」，`重启中断` 首字是「重」）。
- 匹配锚定在串首（`output.startsWith(`${label}：`)`）⇒ 新串 `'重启中断：服务重启导致执行中断'`
  不会被任何既有前缀抢走，也不会抢走别的串的判定。
- `includes` 兜底分支（`未绑定 CLI agent` / `CLI 未安装` / …）在前缀循环**之后** ⇒ 新码优先，不受影响。

### 2.4 顺序为什么安全

表内判定是「按序遍历，首个 `startsWith` 命中即返回」。顺序**只在某个前缀是另一个前缀的前缀时**才有歧义。
本单新增的 `重启中断` 与表内任一标签都互不为前缀 ⇒ 放在 `['已中断','aborted']` **之前或之后都判出同一个码**。
本单选择放在 `['已中断','aborted']` **之前**（`result.ts:145` vs `:146`），理由是让「人工停止 ⇒ aborted」与
「重启中断 ⇒ restart_interrupted」两类人话可辨的中断码在表里相邻，便于对照与后续维护。
**判定结果与该次序无关** —— 已由测试钉住（§3.1 顺序无歧义断言）并由变异 M3 反证（§5）。

### 2.5 人工停止口径不动

人工停止（`src/app/services/task-service.ts:5144` 附近，既有口径）写的是 `已中断：…` ⇒ 仍是 `aborted`。
本单**没有碰** `task-service.ts` 的任何一行；`src/app/__tests__/task-service.test.ts:2896`、
`src/app/__tests__/task-service.test.ts:2964`、`src/app/__tests__/task-stop-real-process.test.ts:239`、
`src/app/__tests__/task-stop-real-process.test.ts:258` 的既有断言全部保持绿（见 §4 全量结果）。

## 3. 测试清单

### 3.1 `packages/task-engine/tests/result.test.ts`（新增 1 个用例，`:88`）

`keeps failure code and non-failure semantics stable` 之后新增
`maps the reconcile interrupt prefix to restart_interrupted and keeps the aborted pin`：

- `'重启中断：服务重启导致执行中断'` ⇒ `restart_interrupted`
- 追加现场 notice 后（`'重启中断：…\n工作区 … 有 2 处未提交改动…'`）⇒ 仍 `restart_interrupted`
- `'已中断：任务已被受控停止（调用被取消，已终止进程）'` ⇒ 仍 `aborted`
- 顺序无歧义钉子：`'重启中断：x'` ⇒ `restart_interrupted`；`'已中断：x'` ⇒ `aborted`

### 3.2 `src/app/__tests__/persistence/restart-interrupted-failure-code.test.ts`（新建，5 个用例）

| # | 行号 | 用例 | 钉住的行为 |
| --- | --- | --- | --- |
| 1 | `:67` | 对账把 running 行落 failed：分类码 = restart_interrupted，中断时刻非空且早于对账完成时刻 | 相位仍是 `failed`（不新增状态词）；output 以 `重启中断：` 开头；`taskFailureCode` ⇒ `restart_interrupted`；`endedAt` 非空且 < 对账完成时刻 |
| 2 | `:87` | 现场保存把 notice 追加在末尾：前缀仍在头部 ⇒ 分类码仍是 restart_interrupted | `appendTaskArtifactNotice` 只在尾部加行 ⇒ 头部前缀不被破坏 ⇒ 分类码不变 |
| 3 | `:112` | 幂等复跑不再改写终态：output 与 endedAt 都保持对账落下的那一版 | 复跑 `reconciled=0`；`output`/`endedAt` 与首跑逐字相同（既有幂等断言保持绿） |
| 4 | `:130` | 防回归钉子：人工停止的「已中断：」仍是 aborted，不被重启中断的前缀抢走 | `已中断：` ⇒ `aborted`；对账不碰终态行 |
| 5 | `:148` | 结果信封把 failureCode 与 endedAt 一起带出（读口现成 ⇒ 零改动，只钉住行为） | `service.get()` 返回 `{ status:'failed', failureCode:'restart_interrupted', endedAt: RECONCILED_AT }` |

> 说明：本单**新建**独立测试文件，不改既有共享测试文件（`src/app/__tests__/sandbox-ro.test.ts` 更是完全没碰），
> 以免与并行任务撞车。既有 `src/app/__tests__/persistence/task-orphan-reconcile.test.ts` 断言的是
> `ORPHAN_TASK_INTERRUPT_REASON` **常量本身** ⇒ 常量值变了它照样全绿（已实测，见 §4）。

## 4. 门禁结果（全部在钉住运行时 node 23.11.1 下跑）

运行时钉法：`.mise.toml` / `.nvmrc` 钉 `node = "23.11.1"`，`package.json` 的 `engines` 是
`node >=23.11.0 <24`。所有命令前缀 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，
并用 `NODE_OPTIONS="-r /tmp/nodever_probe.cjs"` 探针证明**子进程**也跑在钉住版本上（8 个进程自报 `version=v23.11.1`）。
日志：`/tmp/task_1797093090600_11_1..7.log`（每条都带 `EXIT=` 行）。

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 目标单测（app 侧） | `npx jest --silent src/app/__tests__/persistence/restart-interrupted-failure-code.test.ts src/app/__tests__/persistence/task-orphan-reconcile.test.ts` | ✅ 2 suites / **11 tests** 全绿，EXIT=0 |
| task-engine 包单测 | `npm --prefix packages/task-engine test --silent` | ✅ 7 suites / **104 tests** 全绿，EXIT=0 |
| task-engine 包 typecheck（src/esm/tests 三份） | `npm --prefix packages/task-engine run typecheck` | ✅ 0 错，EXIT=0 |
| task-engine 构建（宿主软链读 dist） | `npm --prefix packages/task-engine run build` | ✅ 成功，fingerprint `7e59f4c2…`；`dist/cjs/result.js` 与 `dist/esm/result.js` 均含 `restart_interrupted` |
| 主工程 typecheck | `npm run typecheck` | ✅ 0 错，EXIT=0 |
| 测试工程 typecheck | `npx tsc -p tsconfig.test.json --noEmit` | ✅ 0 错，EXIT=0 |
| **全量单测** | `npx jest --silent` | ✅ **669 suites passed, 1 skipped, 0 failed；11129 passed / 19 skipped / 11148 total**，EXIT=0 |
| 变异还原后复跑 | 同「目标单测」+ task-engine `tests/result.test.ts` | ✅ 11 + 11 全绿，EXIT=0（两次） |

typecheck 的类型解析已指向本 worktree 的 dist（`npx tsc -p tsconfig.json --noEmit --listFiles | grep task-engine/dist`）：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797093090600_11/worktree/packages/task-engine/dist/cjs/result.d.ts
…（其余 8 个 .d.ts 同属本 worktree）
```

## 5. 变异抽检（确认新测试真的咬得住）

脚本 `/tmp/mutation_check.py`（精确字符串替换、断言恰好命中 1 处、改完打 diff 核对、`cmp` 还原），
日志 `/tmp/task_1797093090600_11_6.log`。

| 编号 | 变异 | 结果 | 变红的用例 |
| --- | --- | --- | --- |
| M1 | `packages/task-engine/src/result.ts`：`['重启中断','restart_interrupted']` ⇒ `['重启中断','task_failed']` | **KILLED** | app 侧测试 1/2/5 + `maps the reconcile interrupt prefix…` |
| M2 | `src/app/services/persistence/instance-loader-node.ts`：常量去掉 `重启中断：` 前缀 | **KILLED** | app 侧测试 1/2/5 |
| M3 | `packages/task-engine/src/result.ts`：删掉 `['已中断','aborted']` | **KILLED** | app 侧测试 4 + `maps the reconcile interrupt prefix…` |

**杀死 3 处，存活 0 处。** 每条变异还原后 `cmp` 逐字节一致；跑完 `git status --short` 与开跑前**完全一致**。
M3 额外证明：人工停止的 `aborted` 口径既有前缀真的被本单新前缀表条目覆盖到，且新条目没有顶掉它。

## 6. 环境说明（附给集成方）

1. **运行时**：本单第一轮验收跑在默认 node v24.22.1 上，**不符合**仓库钉住的 `>=23.11.0 <24` ⇒ 已按
   `.mise.toml`（node 23.11.1）**全部重跑**，本报告 §4 只抄重跑那一轮的输出。
2. **@stratix-rts/task-engine 软链外指（环境错，非代码错）**：
   - 本 worktree 的 `node_modules` 是指向共享目录 `/home/hotjp/Work/stratix-autopilot/node_modules` 的软链；
     共享目录里的 `node_modules/@stratix-rts/task-engine` **当前指向另一个任务的工作区**
     （观测期间先后指向 `task_1797091796106_3`、后指向 `task_1797091811197_5`）⇒ 宿主 `import '@stratix-rts/task-engine'`
     与 `tsc --noEmit` 的 `.d.ts` 解析会读到**别人的 dist**。
   - 修法（worktree 局部、gitignore 已覆盖、不影响并行任务）：
     `mkdir -p src/node_modules/@stratix && ln -sfn ../../../packages/task-engine src/node_modules/@stratix-rts/task-engine`
     ⇒ `--listFiles` 已确认 typecheck 解析到本 worktree 的 dist（§4）。
   - **测试本来就不受影响**：根 `jest.config.js` 的 `moduleNameMapper` 把 `^@stratix-rts/task-engine$` 映射到
     `<rootDir>/packages/task-engine/src/index.ts`（本 worktree **源码**），task-engine 自己的 `jest.config.cjs`
     同样映射到 `<rootDir>/src/index.ts`。
   - 类型面未变（只是在既有 `readonly [string, string][]` 里加了一条字面量）⇒ 软链指错也不会产生「typecheck 报符号缺失」。
   - **合并后主检出需要重建 dist**（`npm --prefix packages/task-engine run build`）。
3. **master 漂移**：见 §0.3，与本单写范围零重叠。

## 7. 偏差与遗留

| # | 事项 | 说明 |
| --- | --- | --- |
| 1 | 首次验收跑在错误 node 版本 | 默认 node v24.22.1 不满足 `engines`；已在 node 23.11.1 下全部重跑，报告只抄重跑结果（§6.1） |
| 2 | 建了 `src/node_modules/@stratix-rts/task-engine` 软链 | 修环境错（软链外指），文件在 gitignore 内、不进提交；合并后主检出需重建 dist（§6.2） |
| 3 | **`src/stratix-gateway/service/boot.ts:965` 注释文案已过时** | 该注释仍写「output = 服务重启导致执行中断」，与新前缀文案不一致。boot.ts 在本单 forbidden 内 ⇒ **未改**，建议另开一单同步注释 |
| 4 | `src/core/runtime.ts:504` | 注释里出现同一串旧文案，但讲的是演示快照复用，与本单语义无关 ⇒ 未动 |
| 5 | 既有报告 `reports/weak-model/release-6fe06ba3-verify-queued-requeue.md:157,329` 记录的是旧 output 文本 | 历史记录，不回改 |
| 6 | 合同未点名的字段已现成 | §1.3 的 failureCode + endedAt 信封字段读口现成 ⇒ **零改动**，只加测试钉住（合同允许「读口现成则零改动」） |

## 8. 边界自检

- **allowed 内改动**（`git diff --stat`）：
  - `packages/task-engine/src/result.ts`（+14：1 条前缀 + JSDoc）
  - `packages/task-engine/tests/result.test.ts`（+20：1 个用例）
  - `src/app/services/persistence/instance-loader-node.ts`（+13/-1：常量 + JSDoc）
  - `src/app/__tests__/persistence/restart-interrupted-failure-code.test.ts`（新建，5 个用例）
  - `reports/weak-model/restart-interrupted-s1-20261213.md`（本报告）
- **forbidden 未碰**：`src/stratix-gateway`、`src/app/services/cli-transport`、`src/app/services/persistence` 其它文件、
  `src/hud`、`src/world`、`docs`、主检出、其它任务工作区。
- **并行文件未碰**：`src/app/__tests__/sandbox-ro.test.ts`。
- 未 push、未开 PR、未 merge；未改人工停止的 `aborted` 口径；未新增任务相位词；门禁未放宽。
