# SAC-GATES：交付门禁（C07）

> 面向读者：接线方 / 后续切片的实现 agent。本文是 C07 的行为契约速查；裁决纯函数在
> `src/core/task/worker-result.ts`（§ 末尾三个 `pipelineAfterGates*`），表与校验在
> `src/core/pipeline/gate-table.ts`，执行编排在 `src/core/pipeline/gate-executor.ts`，
> IO 编排在 `src/app/services/delivery-gate-service.ts`。

## 一、触发点与总流程

pull 任务 worker 显式交付（`stratix_task_complete`）→ `completePullTask` 成功收尾（相位
completed、`pipeline.stage='delivered'`、settle 事件回路落库 + WIP commit）→ **fire-and-forget**
调 `runDeliveryGatePipeline`（task-service.ts 内唯一一处调用，≤10 行）。门禁在 settle 之后跑，
靠轮询登记处等条目挪出 `active`（WIP commit 落盘后才 diff）。

```
守卫（零写）→ 等工作区收尾 → 选门禁清单 → diff 改动清单 → 保护路径扫描
           → 跑命令 → 落证据 → 裁决（放行 / 返修 / 转副驾）
```

**总原则：门禁不挡交付。** 一切前置不满足（非 pull、无 workspace 配置、登记处无条目、
无门禁清单）都按 `skipped` 放行，只记日志；工作区目录消失时写一份诚实降级的 `gates.json`
（`skipped: 'workspace_missing'`）后放行。

## 二、门禁表

配置文件 `<dataDir>/pipeline-config.json`：

```json
{
  "gates": {
    "code-light": [
      { "name": "typecheck", "command": "npm run typecheck", "required": true },
      { "name": "lint", "command": "npx eslint src", "required": true, "weight": 0.5, "timeoutMs": 120000 }
    ],
    "docs-only": []
  },
  "protectedPaths": ["docs/rubric", ".github"]
}
```

- `gates` / `protectedPaths` 都可缺省（缺 gates = 空表，全部 kind 落 delivery 合同验证命令；
  缺 protectedPaths = 缺省保护路径）。
- 校验（`validateGateTableConfig`）：`required` 必须布尔、`weight` 0–1、`timeoutMs` 1ms–30min、
  name/command 非空且有码点上限、同 kind 内 name 不重复；注入 `knownKinds` 词表后 kind 不在
  词表 ⇒ 整份判废。**任何一处不合法 ⇒ 整份降级缺省表 + 一次性告警**（不局部修复）。
- 缺省表（`DEFAULT_GATE_TABLE`）：
  - `code-light`：typecheck ×3 + `eslint-changed`（只 lint 改动文件）+ `jest-arch`
    （`npx jest src/architecture --runInBand`），全 required；
  - `code-full`：code-light + `jest-full`（`npx jest --maxWorkers=4`）。**本切片只定义不跑**，
    留给集成门禁（DESIGN §8.2 G2）；
  - `docs-only`：`diff-whitespace`（`git diff --check <base>..HEAD`）+ `md-links`（node 单行
    脚本查相对链接存在性）。
- 选表顺序：`gatesForKind(task.labels.kind)` → 没表再看 `task.workspace.delivery.
  verificationCommands`（全部转 required，名字 `verification:<序号>`）→ 都没有 = `no_gates` 放行。
- 执行语义：逐条顺序跑、**required 失败不提前退出**（证据要齐）；端口抛错按该条失败记，
  整轮不崩；超时到点 SIGKILL（`exit=null, timedOut=true`）；每条日志尾部 ≤4000 码点
  （按码点切，不坏代理对）。`score`（过了的权重和 / 总权重和）仅记录，不参与裁决。

### 引擎用例已入门禁（task_1797095573995_23）

- **根 jest 已收编引擎用例**：根 `jest.config.js` 的 `roots` 追加 `packages/task-engine/tests`，
  且根配置把 `@stratix-rts/task-engine` 映射到**源码位**（`packages/task-engine/src/index.ts`，不是 dist）。
  ⇒ `jest-full` 门禁（`npx jest --maxWorkers=4`）与任何「全量 `npx jest`」的交付命令**自动覆盖引擎用例**；
  根 `npx jest --listTests` 由 673 → 682（引擎 9 个文件）。
- **派单合同的显式命令（推荐口径）**：交付合同的 `verificationCommands` 固定含一条
  `npm --prefix packages/task-engine run test`（引擎自带 runner：`jest --config jest.config.cjs`）。
  引擎包无自有 `node_modules`，靠 npm run-script 的祖先目录 PATH 走法兜到根 `node_modules/.bin`；
  任务 worktree 里 `node_modules` 是指向源检出的软链（`prepareWorktreeIgnoredFiles`）⇒ 这条命令在 worktree 内可跑。
- **不动门禁表**：引擎用例是**并入**既有门禁，不是新增第 6 条门禁 —— 门禁表的 name/条数被既有用例钉住
  （`src/core/pipeline/__tests__/gate-table.test.ts`、`src/app/__tests__/delivery-gate-service.test.ts`），
  改表就要改既有用例断言（越界）。

## 三、防注入边界（重要）

**命令字符串只来自两处：`pipeline-config.json` 与 `task.workspace.delivery.verificationCommands`。**
worker 可控的文本一律不进命令行：

| 数据 | 交给命令的方式 |
|------|----------------|
| 改动文件清单 | 执行器写进 `<gates 目录>/changed-files-r<attempt>-<run>.txt`（换行分隔），命令经 `SAC_CHANGED_FILES_FILE` 环境变量拿路径，`tr "\n" "\0" \| xargs -0 -r` 切 argv —— 文件名不经 shell 展开 |
| 基点提交号 | `SAC_BASE_COMMIT` 环境变量（来自登记处，非 worker 输入） |
| 任务 id | `SAC_TASK_ID` 环境变量 |

缺省 eslint 门禁的命令因此是
`tr "\n" "\0" < "$SAC_CHANGED_FILES_FILE" | xargs -0 -r npx eslint`。
给配置表新增门禁时沿用同一口径：**吃环境变量，不吃插值**。

## 四、证据

目录 `<dataDir>/task-artifacts/<taskId>/gates/`（taskId 过 `[A-Za-z0-9_-]+` 校验才落盘）：

- `r<attempt>-<n>.log`：每条门禁一个（attempt = `pipeline.attempts`，n = 同轮序号）；
  正文 = 元信息头（gate/command/required/exit/timed_out/duration_ms）+ 全量封顶输出（1MB）。
- `changed-files-r<attempt>-<n>.txt`：改动清单（`git -c core.quotePath=off diff --name-only
  <baseCommit>..HEAD`，路径过 `normalizeRepoRelativePath`，不合法行跳过并记日志）。
- `gates.json`：汇总（version/taskId/attempt/run/kind/gateSource/workspace/baseCommit/
  changedFiles/protectedPathHits/env/passed/score/gates[]/logFiles[]），tmp+rename 原子写。
- `pipeline.lastGateRun` = `gates.json` 的绝对路径。

## 五、裁决与返修语义

| 结果 | 条件 | 动作 |
|------|------|------|
| 放行 | required 全过 | `pipeline.stage='gates_passed'` + `lastGateRun`；落库一次 |
| 返修 | 有 required 失败 且 `attempts + 1 ≤ MAX_GATE_ROUNDS(=2)` | 见下 |
| 转副驾 | 有 required 失败 且轮次用尽 | 见下 |
| 升档 | 改动清单命中 `protectedPaths`（前缀全等或子路径） | `task.risk` 与 `pipeline.risk` 双写 `max(现值,'high')` + `pipeline.riskEscalated=true`（放行 / 返修 / 转副驾三条路都写） |

**返修**（第 1 轮失败时）：

1. `spec.notes` 追加一条门禁失败摘要（门禁名 + logTail 首行，≤600 码点），`spec.version+1`；
   无 spec 的任务按 prompt 造 `{text: prompt, version: 1}`；
2. 回收工作区：`worktree remove --force` → `worktree prune` → `branch -D` → `fs.rm` 兜底 →
   登记条目改 `recycled`（retained 的目录与分支会撞下一次 prepare 的 `worktree add -b`）；
   每步容忍失败只记日志，不绑架裁决；
3. 任务直写回 queued：`status='queued'`、`startedAt/endedAt=null`、`pipeline.stage='queued'`
   + `lastError=失败摘要`、**`claim.epoch+1` + `expiredAt=now`**（作废旧 worker 的后续调用；
   下一次认领状态机再 +1，互不依赖）。

why 直写：状态机没有 completed → queued 入口，且 task-machine 不在 C07 写范围 —— 经
`manager.store.setState` 直写，与 `patchPullTaskPipeline` 同一先例。

**转副驾**（`MAX_GATE_ROUNDS=2`，即第 2 轮交付再失败时）：

- `status` 拉回 `running` + `pipeline.stage='needs_copilot'` + `pipeline.question={text: 失败
  摘要(≤2000 码点), askedAt}` —— 正好是 B04 阻塞提问的落点（running + needs_copilot +
  question.text）：进「需要你」的 task_question 类别（`buildNeedsYouSummary` 可验）、租约巡检
  豁免、F-03 四小时提问超时兜底。认领记录不动。
- 想改成「两次返修」：只调 `MAX_GATE_ROUNDS`（worker-result.ts）。

## 六、给集成者的提示

1. **electron 显式 dataDir 例外**：`runDeliveryGatePipeline` 的 `dataDir` 缺省经
   `resolveRuntimePaths()` 解析（STRATIX_DATA_DIR / XDG），与 gateway boot 同源；electron
   传显式 dataDir 的调用方若与运行时不同源，要在接线处显式传同一个 dataDir，否则证据与
   配置会落到另一棵目录树。
2. **落库口形状**：task-service 传 `persistTask: (snapshot) => persist(taskEventToRecord(snapshot))`
   —— 记录形状的单一事实源是 task-service 的 `taskEventToRecord`，不要在管线里另造一份。
3. **配置词表**：组合根若掌握 kind 词表（DESIGN §5.1），经 `knownKinds` 注入，配置表里出现
   词表外的 kind 会整份降级；不注入则只查形状。
4. **code-full 仍未接线**：缺省表里定义了但没有任何 kind 映到它；集成门禁（G2）接入时在
   `pipeline-config.json` 里把相应 kind 映到 `code-full` 即可，服务端零改动。
5. **无 workspace 的 pull 任务**（`task.workspace` 缺省）不进门禁：这是本切片的边界 —— 门禁
   命令需要托管工作区做 cwd 与 diff 基点；这类任务交付照旧放行，零 IO。
6. **登记无条目立即 skipped**（`no_workspace_entry`）：登记条目在认领时由 prepare 创建，settle
   只改状态 —— 交付时条目不存在就不会晚到，不做无谓等待。只有「条目还在 active」（settle 还在
   路上 / 服务重启没走 settle）才轮询等，缺省窗口 15s、250ms 一拍，超时按现状继续并记
   `workspaceWaitTimedOut`。fire-and-forget 路径上这只拖后台 promise，不阻塞回执。

## 七、本切片没做（不要误以为已有）

- `code-full` 的全量 jest 门禁只在缺省表里**定义**，没有 kind 会让它跑；
- 门禁只在**交付后**跑 —— 认领前 / 交付前没有门禁（DESIGN §8.2 G1 的范围就到交付后）；
- needs_copilot 条目还没有人工「批准 / 放弃」的处置通道（复用 B04 的 task_question 通道，
  处置沿用它现有的交互）；
- 证据没有上传 / 清理策略（目录会随任务增长；性能纪律：单文件 1MB 输出封顶、
  gates.json 只进 4000 码点尾部，但**条目数无上限**，需要时由后续切片加保留期）。
