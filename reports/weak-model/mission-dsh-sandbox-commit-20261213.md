# dsh 通道提交能力：仅快照交付 + 收尾快照抗 index.lock + 快照只收写范围

> 任务：task_1797120228943_1 / mission_1796644593353_1  
> 角色：衡镜（kimi-code / k3.1-pro）  
> 日期：2026-12-13

## 0. 开工位置（实际输出）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797120228943_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797120228943_1
$ git status --short
```

初始 `git status --short` 无输出，工作区干净。

## 1. dsh 写边界证据与结论

### 历史事故

- `reports/weak-model/task_222.md:625-630` 记录 task_1796643317933_14：共享 git 目录在 dsh worker 沙箱内只读，`git commit` 在 `.git/worktrees/worktree280/index.lock` 被 EROFS 拒绝；worker 随后用临时 GIT_DIR + alternates 造提交并留下 bundle/HANDOFF。
- `reports/weak-model/2026-12-07.md:21,31` 将这次失败归因为 dsh 沙箱不能 commit 与收尾 WIP 抢锁，而非三个代码文件实现失败。

### 当前代码事实

- `src/app/services/cli-transport/adapters/dsh.ts:370-417` 的适配器配置面只负责 runner、`--profile`、模型 `--patch`、session 与环境变量；它不能扩大外层 bwrap 的挂载边界。DSH_HOME / patch 叠层不能作为共享 gitdir 写权限的可靠开关。
- 事故之后落地的共享层 `src/app/services/cli-transport/sandbox-whitelist.ts:150-170` 已把工作区 gitdir 和公共 gitdir 加入可写白名单；`src/app/services/cli-transport/pid-namespace-command.ts:193-221` 负责解析这两个目录。
- `reports/weak-model/sandbox-ro-whitelist-20261213.md:93-110` 记录共享 bwrap 层的 `git commit` 成功用例；`reports/weak-model/2026-12-13.md:21` 另有父会话沙箱探针。它们证明共享层已经修补，不等于本任务完成了专用 dsh 编码任务复验。

### 本单采用的合同

不伪称「dsh 在当前共享 bwrap 下永远没有写 gitdir 的技术可能」，也不把共享层证据冒充专用 dsh 真机证据。当前交付策略保守定为 **dsh 仅快照交付**：

- 通道能力清单在 `src/app/services/cli-transport/manifest.ts:73,86-92` 增加 `canCommit` 与 `deliveryMode`；dsh 在 `src/app/services/cli-transport/manifest.ts:387-401` 明示 `canCommit=false`、`deliveryMode=snapshot-only`，note 同时保留历史阻塞与共享层已修补的事实。
- 派单工作区块在 `src/app/services/task-service.ts:1347-1356` 对仅快照通道追加禁令：不 `git commit`，不生成 bundle/HANDOFF/临时 GIT_DIR，只改文件并交给 Stratix 收尾快照。
- 首发、pull 回合和审批续段重讲分别在 `src/app/services/task-service.ts:3736-3740,4895-4899,5169-5173` 按 `kind === 'dsh'` 接上该提示；其它通道缺省输出不变。
- 没有在 `dsh.ts` 伪造一个无法管控外层 bwrap 的「修复」。专用实例真跑一条 dsh 编码任务留证据，按 SPEC 留给父会话合并换版后补做，**本单待补**。

## 2. 三处实现 diff 映射

### A. 收尾快照抗 index.lock

- `src/app/services/task-workspace-lifecycle-node.ts:85-86`：最多 5 次执行（首次 + 至多 4 次重试），退避 500/1000/1500/2000ms，累计等待上限 5000ms，处在约 10s 的有界窗口内。
- `src/app/services/task-workspace-lifecycle-node.ts:108-120`：只识别 `index.lock` 占用错误，不把任意 git 失败都拿来重试。
- `src/app/services/task-workspace-lifecycle-node.ts:937-970`：reset/add/commit 整段参与有界重试；锁消失即继续，耗尽才抛到既有 catch 转保留。
- `src/app/services/task-workspace-lifecycle.ts:36-43,51-53` 与 `src/app/services/task-workspace-lifecycle-node.ts:998-999,1015-1016`：`wipSnapshot.indexLockRetries` / `indexLockWaitMs` 同写登记项和 `TaskWorkspaceSettlement`；未重试时字段缺省，干净路径不增加字段。

### B. 自动 WIP 只收 allowedPaths

- `src/app/services/task-service.ts:3438-3445,4236-4244`：普通任务、失败收尾和 pull 终态都把 `task.workspace.delivery.allowedPaths` 原样交给 settle；这就是 prepare 登记并供 G2 `reviewDelivery` 使用的同一份合同。
- `src/app/services/task-workspace-lifecycle.ts:29-34`：`TaskWorkspaceSettleInput.allowedPaths` 为可选；无合同调用保持旧的 `git add -A` 行为。
- `src/app/services/task-workspace-lifecycle-node.ts:923-935`：变更采集与 G2 同样使用 `--no-renames`、NUL 分隔和 node_modules 软链过滤，再调用同一个 `auditTaskWriteScope` 做 allowedPaths 归一与前缀判定。
- `src/app/services/task-workspace-lifecycle-node.ts:938-945`：有合同时先 `git reset --` 清掉 worker 已暂存的范围外文件，再 `git add -A -- <allowedPaths...>`；范围外文件保留在工作区，不进自动 WIP。worker 已有提交不改写，新 WIP 接在其后。
- `src/app/services/task-workspace-lifecycle-node.ts:998,1015`：非空范围外清单写入登记和结算；它只是交接可见性记录，不新增一个越界失败码。
- `src/app/services/task-result-node.ts:58-61,379-383`：结果信封在 `changes` 旁单列 `outOfScopeFiles`，从持久登记读回；无范围外文件时字段缺省。

G2 审计口径未改：worker 在 reviewDelivery 前造成的真实越界仍按既有规则判 `write_scope_violation`，forbidden 优先语义不变。本单的「范围外不算越界违规」指 settle 不因单列交接清单再制造一种新失败。

### C. dsh 通道能力清单与派单钉子

见 §1。类型、静态能力行和实际派单提示三处均已接线，测试同时钉住 manifest 值与真实 service 生成的 prompt。

## 3. 用例证据

- `src/app/__tests__/task-workspace-lifecycle.test.ts:537-575`：真实 git worktree；范围内 `tracked.txt` 入 WIP，预先 stage 的 `task_222_r4_HANDOFF.md` 被移出暂存区、不进提交、仍保留在盘上；结算与登记都带 `outOfScopeFiles`。
- `src/app/__tests__/task-workspace-lifecycle.test.ts:577-621`：真实创建 gitdir 的 `index.lock`，观察到第一次锁冲突后删锁；收尾成功，`wipSnapshot={indexLockRetries:1,indexLockWaitMs:500}`，HEAD 是 WIP，`HEAD^` 正是 worker 的 `worker implementation` 提交。
- `src/app/__tests__/task-result-envelope.test.ts:137-174`：G2 后落一个范围外交接文件，settle 不报错，重建结果服务后信封仍有 `outOfScopeFiles=['handoff-only.md']`。
- `src/app/__tests__/task-service.test.ts:2485-2518`：dsh 角色真实走 service 派单，prompt 含仅快照禁令且不含「必须 git commit」；fake settle 收到的 `allowedPaths` 与任务合同是同一数组引用。
- `src/app/__tests__/cli-transport-manifest.test.ts:116-143,488-503`：七家能力形状一致，dsh 明示 `blocked/false` 与 `snapshot-only`，所有证据引用仍通过存在性检查。
- `src/app/__tests__/task-service.test.ts:5883-5988`：既有收尾证据完整性钉子保持绿，包括耦合扫追加记录不补足缺失合同命令的反向用例。
- `src/app/__tests__/team-plan-execution.test.ts`：仅更新 settle 入参的严格相等预期以包含同源 `allowedPaths`；evaluation 状态机、G2 失败语义和收尾次数断言未放宽。

过程透明记录：首轮定向测试曾暴露 node_modules 软链误报与一条旧严格断言；第一次全量 `src/app` 又暴露 TeamPlan 的五条同类严格断言。均已按上述同源采集/新输入合同修正，最终原始结果见 §4。

## 4. 验证输出

### 定向套件

```text
$ npx jest src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-result-envelope.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/cli-transport-manifest.test.ts --silent --runInBand
Test Suites: 4 passed, 4 total
Tests:       283 passed, 283 total
Snapshots:   0 total
Time:        10.847 s, estimated 15 s
```

### 1. npm run typecheck

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797120228943_1/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

退出码 0。构建产物仍被 ignore，最终 `git status --short` 没有 `packages/**` 条目。

### 2. npx jest src/app --silent

最终完整命令原始结尾：

```text
Test Suites: 226 passed, 226 total
Tests:       3001 passed, 3001 total
Snapshots:   0 total
Time:        50.161 s, estimated 66 s
```

退出码 0。

### 3. git diff --check

```text
$ git diff --check
```

退出码 0，无输出。

## 5. 写范围自查

最终源码/测试 diff 只包含：

```text
src/app/services/cli-transport/manifest.ts
src/app/services/task-workspace-lifecycle.ts
src/app/services/task-workspace-lifecycle-node.ts
src/app/services/task-result-node.ts
src/app/services/task-service.ts
src/app/__tests__/cli-transport-manifest.test.ts
src/app/__tests__/task-result-envelope.test.ts
src/app/__tests__/task-service.test.ts
src/app/__tests__/task-workspace-lifecycle.test.ts
src/app/__tests__/team-plan-execution.test.ts
reports/weak-model/mission-dsh-sandbox-commit-20261213.md
```

- `src/app/services/cli-transport/adapters/dsh.ts` 读完确认无需也无法在其配置面可靠扩大外层沙箱，故零 diff。
- `src/stratix-gateway/**`、`scripts/**`、`src/core/**`、`packages/**`、`src/hud/**`、`src/world/**`、`docs/**`、`.long-run-agent/**` 零 diff。
- 未改 packages/task-engine 状态机；typecheck 只生成既有 ignore 的 dist。
- 未 push、未开 PR、未 merge；未写主检出或其它 worktree；未碰运行实例，未调用 MCP。
- 专用 dsh 编码任务真机证据：待父会话合并换版后补做。
