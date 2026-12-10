# SAC C07 报告：门禁执行器、保护路径、返修轮

- 分支 `sac/c07-gates`（基于 wave-a 头，含 B04 / FIX2）；本切片提交见文末清单。
- 行为契约速查：[docs/SAC-GATES.md](../../docs/SAC-GATES.md)（表 / 配置 / 证据 / 防注入 / 裁决）。

## 一、交付了什么

**交付门禁在 worker 显式交付之后由代码执行**（不是 worker 自证）：`completePullTask` 成功收尾
（completed / delivered / settle 落库 + WIP commit）后 fire-and-forget 调
`runDeliveryGatePipeline`（task-service.ts 唯一一处调用，8 行）。管线：守卫（不挡交付）→
等 settle 把登记条目挪出 active → 按 kind 选门禁表（或 delivery 合同验证命令）→
`git diff --name-only <base>..HEAD` 取改动清单 → 保护路径扫描 → 逐条顺序跑命令（失败不提前
退出，超时 SIGKILL）→ 证据（`r<attempt>-<n>.log` + `gates.json`）→ 裁决：

- **放行**：required 全过 ⇒ `pipeline.stage='gates_passed'` + `pipeline.lastGateRun`；
- **返修**（`attempts+1 ≤ 2`）：spec 附注（失败摘要，version+1）→ 回收工作区 → 任务直写回
  queued（startedAt/endedAt 清零、`claim.epoch+1` + `expiredAt` 作废旧 worker）；
- **转副驾**（第 2 轮再失败）：`status='running'` + `pipeline.stage='needs_copilot'` +
  `pipeline.question={失败摘要}` —— 复用 B04 的 task_question 通道落点，进「需要你」；
- **保护路径**：改动清单命中 `protectedPaths` ⇒ `task.risk` 与 `pipeline.risk` 双写
  `max(现值,'high')` + `pipeline.riskEscalated=true`（三条裁决路都写）。

### 文件清单

| 文件 | 动作 | 内容 |
|------|------|------|
| `src/core/pipeline/gate-table.ts` | 新建 | 缺省表（code-light 五条 / code-full 只定义 / docs-only 两条）、配置校验（任何问题整份判废）、`gatesForKind` / `gatesFromDeliveryContract` / `findProtectedPathHits` / `raiseRiskToHigh` |
| `src/core/pipeline/gate-executor.ts` | 新建 | 逐条顺序执行编排（端口注入，core 零 IO）、logTail ≤4000 码点、score 仅记录、`gateFailureSummary` |
| `src/core/pipeline/__tests__/gate-table.test.ts` | 新建 | 26 条中的表/校验/防注入断言部分 |
| `src/core/pipeline/__tests__/gate-executor.test.ts` | 新建 | 编排/超时/抛错/得分数学部分 |
| `src/app/services/delivery-gate-service.ts` | 新建 | IO 编排：登记处轮询、diff、证据落盘、裁决写回（store 直写）、`bash -lc` spawn + SIGKILL、`execFile` git 口。**文件名与 SPEC 点名的 `pipeline-service.ts` 不同**，见 §二.9（SPEC 点名的路径被 task_051 的多 agent 流水线编排器占用，不可覆盖） |
| `src/app/__tests__/delivery-gate-service.test.ts` | 新建 | 全过 / 返修 / 转副驾 / 证据 / 升档 / 配置降级 / 真实 spawn 超时 / 六类守卫 |
| `src/app/services/task-service.ts` | 接线 | import 一行 + completePullTask 成功路径一次调用（8 行，追加式） |
| `src/core/task/worker-result.ts` | 共享·追加 | 文件尾追加 C07 段：`gates_passed` / `queued` 阶段词、`MAX_GATE_ROUNDS=2`、`GatePipelineExtras`、三个 `pipelineAfterGates*`、`gateReworkVerdict` |
| `packages/task-engine/src/types.ts` | 共享·追加 | `TaskSpec.notes`、`TaskPipeline.lastGateRun/risk/riskEscalated`（含 JSDoc） |
| `docs/SAC-GATES.md` | 新建 | 集成者文档（表 / 配置形状 / 证据布局 / 防注入边界 / 裁决语义 / 提示 / 没做的） |
| `reports/sac/C07-gates.md` | 新建 | 本报告 |

## 二、与 SPEC 的偏差与取舍（歧义裁决留痕）

1. **「返修轮」的数量按 SPEC 公式字面落地**：`attempts + 1 ≤ 2` ⇒ 最多**两次交付**（第 1 次失败
   开第 2 轮，第 2 轮失败即转副驾），不是「两次返修」。与 DESIGN §8.4「2 轮不过换人看」一致。
   目标行「最多 2 轮返修」的另一种读法（开两轮返修 = 三次交付）被放弃，理由：公式是 SPEC 的
   机器可执行表达，散文不是。想改成三份交付只调 `MAX_GATE_ROUNDS`（单常量）。
2. **返修的 completed → queued 状态机没有入口，且 task-machine.ts 不在写范围** ⇒ 经
   `manager.store.setState` 直写（`patchPullTaskPipeline` 同一先例），同时 `claim.epoch+1` +
   `expiredAt=now` 作废旧 worker 的后续调用（fencing；下一次认领机器再 +1，互不依赖）。
3. **转副驾的相位回 running**：`questionDrafts`（needs-you）只认 `status==='running'` +
   `needs_copilot` + `question.text`，而交付后相位是 completed ⇒ 转副驾时把相位直写回 running
   并保留原 claim。口径与 B04 阻塞提问完全一致：租约巡检豁免 needs_copilot（f1cc3d17）+
   F-03 四小时提问超时兜底。副作用：交付回执（已完成）与终态落库发生在前，转副驾写回在后 ——
   数据库最终行是 running/needs_copilot，交付回执不变。
4. **无 workspace 配置的 pull 任务整条跳过（`no_workspace`，零 IO）**：门禁命令需要托管工作区
   做 cwd 与 diff 基点；没有工作区的任务不在本切片范围，交付照旧放行。SPEC 的「诚实降级」
   只落在「登记有条目但目录已消失」（写 `skipped: 'workspace_missing'` 的 gates.json 后放行）。
5. **登记处无条目立即跳过、不等待**：原设计想轮询等条目出现（怕 settle 晚到），实现时发现
   条目在**认领时**由 prepare 创建、settle 只改状态 —— 交付时不存在的条目永远不会出现。
   等待只用于「条目还在 active」的窗口（缺省 15s / 250ms，超时按现状继续并记
   `workspaceWaitTimedOut`）。这个修正同时让 B04 既有测试（27 处 completePullTask、无登记条目）
   不吃 15s 等待、也不往真实 dataDir 写任何东西。
6. **改动清单文件的换行分隔**：`git diff --name-only` 输出按行拆，文件名含换行的病态情形不
   支持（`xargs -0` 语义与换行清单的折衷）；加 `-c core.quotePath=off` 保 UTF-8 文件名原样。
7. **`knownKinds` 缺省不注入**（只查形状）：kind 词表的单一事实源在部署组合根（DESIGN §5.1），
   C07 不引入第二份词表；组合根经输入口注入即可获得整份判废的严格校验。
8. **交付回执不等待门禁**：`stratix_task_complete` 的回执仍是 delivered（B04 语义不变）；
   门禁结果只体现在随后的 pipeline 字段与「需要你」/ 回队状态。SPEC 未定义门禁同步回执，
   取异步（不阻塞 MCP 回执路径，符合性能纪律）。
9. **服务文件改名 `pipeline-service.ts` → `delivery-gate-service.ts`（事故修正）**：SPEC 点名
   新建 `src/app/services/pipeline-service.ts`，但该路径在本分支**早已存在** —— task_051 的
   多 agent 流水线编排器（`createPipelineService`，`main-entry.ts` 在用），其同名测试也在。
   本切片第一版实现把它连同测试一起覆盖提交（commit 95f8da10），typecheck 必炸、task_051
   功能必坏 —— 随后的 fix 提交恢复两个文件与基线逐字节一致，并把门禁实现与测试挪到
   `delivery-gate-service.ts` / `delivery-gate-service.test.ts`（task-service.ts 的接线 import
   同步改指新文件，仍是那一处 8 行调用）。教训记录：Write 覆盖既有路径前应 `git ls-tree`
   核对该路径在基线是否存在，不能只信派单措辞（「新建」）。

## 三、共享文件的增量清单

- `packages/task-engine/src/types.ts`：两处纯追加（`TaskSpec.notes?`、`TaskPipeline.lastGateRun?/
  risk?/riskEscalated?`），不改既有字段；旧快照不带新键，读口全部可选。
- `src/core/task/worker-result.ts`：文件尾追加「交付门禁的下一份 pipeline」段；既有导出一字未动。
- `src/app/services/task-service.ts`：一行 import + completePullTask 成功路径 8 行调用；其余零改动。

## 四、五条门禁（真实输出）

> 全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh …` 串行执行；jest 全量带
> `--maxWorkers=4`；eslint 只列改动源码文件（不列测试文件）。日志存档：`/tmp/c07-t{1,2,3}.log`、
> `/tmp/c07-eslint2.log`、`/tmp/c07-jest-directed.log`、`/tmp/c07-jest-full.log`。

**① typecheck ×3** —— `npm run typecheck / typecheck:app / typecheck:tests`（各自先 `build:task-engine`）：

```
typecheck=0
app=0
tests=0
/tmp/c07-t1.log:0      # grep -c "error TS"
/tmp/c07-t2.log:0
/tmp/c07-t3.log:0
```

**② eslint（改动源码文件）** —— `npx eslint --cache src/core/pipeline/gate-table.ts
src/core/pipeline/gate-executor.ts src/core/task/worker-result.ts
src/app/services/delivery-gate-service.ts src/app/services/task-service.ts
packages/task-engine/src/types.ts`：

```
eslint_exit=0
output_lines=0
```

（首跑抓到 1 条 `import/order` 组内空行，合并同源导入后复跑归零，修正提交 `d93abaa4`。）

**③ 定向 jest** —— `npx jest src/core/pipeline src/app/__tests__ src/architecture --runInBand`：

```
Test Suites: 185 passed, 185 total
Tests:       2551 passed, 2551 total
Time:        82.262 s
directed_exit=0
```

**④ 全量 jest** —— `npx jest --maxWorkers=4`：

```
Test Suites: 1 skipped, 580 passed, 580 of 581 total
Tests:       19 skipped, 9965 passed, 9984 total
Time:        58.601 s
full_exit=0
```

（skip 全部是既有的外网依赖用例（HttpSkillExecutor 的 web_search / httpbin），与本切片无关；
`grep -cE '^FAIL'` = 0。）

**⑤ `git diff --check origin/master..HEAD`**：

```
（无输出）
diff-check exit=0
```

## 五、给集成者的提示

见 [docs/SAC-GATES.md](../../docs/SAC-GATES.md) §六。要点：electron 显式 dataDir 的接线方要在
`runDeliveryGatePipeline` 入参显式传同一个 dataDir；`code-full` 已定义未接线；`knownKinds`
从组合根注入；needs_copilot 条目的处置沿用 B04 task_question 的既有交互。

## 六、没做的事

- `code-full` 的全量 jest 门禁只**定义**在缺省表，没有任何 kind 映到它（SPEC 明说只定义不跑）；
- 门禁只在交付后跑一次；交付前 / 认领前没有门禁；
- 证据目录没有保留期 / 清理策略（单文件 1MB 封顶、gates.json 只进 4000 码点尾部，
  但条目数无上限）；
- 「需要你」的 needs_copilot 条目没有新的处置工具（复用 B04 通道既有交互）；
- 门禁超时/失败的度量与告警（score 只是记录，没有聚合口）。

## 七、提交清单

| 提交 | 内容 |
|------|------|
| `acedf205` | core 层：gate-table / gate-executor + worker-result、types 追加 + 26 条 core 测试 |
| `95f8da10` | app 层管线 + task-service 接线 + docs（⚠️ 本提交误覆盖 task_051 的同名文件，见 §二.9） |
| `a00bc83b` | fix：恢复 task_051 的 pipeline-service.ts/.test.ts 与基线逐字节一致，门禁实现改名 delivery-gate-service |
| `d93abaa4` | style：eslint import/order 修正（同源导入合并） |
| （本提交） | 报告 `reports/sac/C07-gates.md` 入库 |
