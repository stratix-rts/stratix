# 开机对账分流 S2：证据齐全转 queued 同 session 续接

## 开工定位（R2）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797095693263_26/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797095693263_26
```

角色：衡镜（kimi-code / k3.1-pro）。未 push、未开 PR、未 merge。
R2 按追加指令从只读分支 `stratix/task_1797094150475_15` cherry-pick `06453f89`，落地提交为 `25e46605`；实现与测试语义零变更。

## 实现

### 对账三判据与分流

- 入口仍为 `reconcileOrphanedTasks`：`src/app/services/persistence/instance-loader-node.ts:433`。
- session 证据：`session_id` 非空；缺失时落 `failed`，不进入工作区续接判定。
- 工作区证据：`src/app/services/persistence/instance-loader-node.ts:361`。
  - 任务声明 workspace，或旧派单行经登记处解析出标准 worktree 路径时，必须存在该任务的 `active` 登记条目。
  - 登记路径必须存在，且 `git -C <路径> rev-parse --is-inside-work-tree` 为 `true`。
  - `git -C <路径> rev-parse --abbrev-ref HEAD` 必须与登记分支一致。
  - 无工作区任务不需要租约证据；旧派单行虽未把 workspace 写进 task_meta，标准登记路径仍可证明其工作区归属。
- 现场冲突：以登记处为准，其它 `active` 任务条目占用同一路径或同一分支即失败；不运行外部 `git worktree list`。
- 证据齐全：行转既有 `queued`，清空本轮 output / startedAt / endedAt，保留 `session_id`，写入续接标记并同步账本投影。
- 证据缺失：保持既有 `failed` 与 `restart_interrupted` 分类；`output` 仍逐字以 S1 文案开头（无现场保存时就是原串）。缺口写在 `task_meta.restartEvidenceGap.note`，并有结构化 `missingEvidence`，覆盖 `session 缺` / `工作区登记缺` / `路径或分支不一致` / `分支被占`。
- 现场保存只处理 failed 行；待续行不 rescue、不回收 worktree。
- 对账结果新增 `requeued` / `requeuedTaskIds`，旧 `reconciled` / `taskIds` 继续只表示 failed。审计日志写「转待续 N 条」，任务 id 沿用开机泵口径最多列 20 个：`src/app/services/persistence/instance-loader-node.ts:551`。

### task_meta 键与水合

- 续接标记键：`restartResume`。
- 失败缺口键：`restartEvidenceGap`。
- 键常量：`src/app/services/persistence/instance-loader-node.ts:271`。
- `restartResume` 形状：`{ sessionId, interruptedAt, workspaceLeaseRef? }`；租约引用包含 directory / branch / baseCommit / executionEnvironment。
- DAO 只认识既有 task_meta 字段，因此对账在 upsert 前后合并原 JSON，避免覆盖未知键：`src/app/services/persistence/instance-loader-node.ts:278`、`:305`。
- `read()` 水合时把经验证的 `restartResume` 附到 queued 任务视图，既有 `requeueOnBoot()` 无需另加读口：`src/app/services/persistence/instance-loader-node.ts:332`、`:948`。

### 同 session 续接与租约恢复

- 标记类型与读口：`src/app/services/task-service.ts:351`。
- 主轮只在一处替换硬编码 null：带标记传落库 session，无标记仍逐字传 `null`：`src/app/services/task-service.ts:4889`。
- 带 `workspaceLeaseRef` 的续接轮调用既有 `TaskWorkspaceLifecycle.restore()`，不调用 `prepare()` 新建工作区：`src/app/services/task-service.ts:3977`、`:4736`。
- 恢复失败在 transport spawn 前落 failed，原因包含登记不一致、已回收或恢复异常；验证门禁、工作区块、信封与收尾仍走普通主轮同一套。
- 拉取式回合、审批续段、steer 重启轮及 transport 实现均未改。

## task_164 合同改写

文件头、running 对账说明及 `read()` 内注释已把「绝不重新入队」改为「仅证据齐全重新入队（queued）待续」：`src/app/services/persistence/instance-loader-node.ts:197`、`:217`、`:901`。

保留的另一半铁律是对账零 transport：对账只写库行与 task_meta，实际续接由既有开机泵出队后执行。`task-service.ts` 文件头及 prompt 注释也从「sessionId 恒 null / 无续发」更新为「普通首发 null；仅 restartResume 标记续接」。

## 测试清单

新增 `src/app/__tests__/persistence/task-restart-resume.test.ts`（真实 SQLite + 临时 git worktree）：

1. 三证据齐 ⇒ queued + restartResume + session 保留 + 未知 task_meta 键保留 + 审计日志。
2. 无工作区任务仅凭 session 证据续接。
3. 缺 session ⇒ failed + S1 output + 人话缺口。
4. 缺登记 ⇒ failed + 工作区登记缺。
5. 实际分支不一致 ⇒ failed + 路径或分支不一致。
6. 登记路径不存在 ⇒ failed + 路径或分支不一致。
7. 其它 active 条目占分支 ⇒ failed + 分支被占。
8. 幂等复跑；续接轮再次 running 后重新分流并采用新 session。
9. 旧派单行通过标准登记路径恢复工作区证据。
10. `read()` 把续接标记交给既有开机泵。

扩充 `src/app/__tests__/task-service-boot-requeue.test.ts`：

- 续接 spawn 带落库 sessionId；无标记任务仍为 null（`:429`）。
- 租约恢复成功复用 cwd / 分支块 / executionEnvironment / session，且不 prepare（`:447`）。
- 租约恢复失败零 transport spawn，任务 failed 且原因可读（`:497`）。

## R1 验证结果（捡回前记录）

- `npx jest src/app/__tests__/persistence src/app/__tests__/task-service-boot-requeue.test.ts --silent`
  - 通过：64 suites，543 tests。
- `npm run typecheck`
  - 通过：0 错。
- gateway 旧开机对账回归（只运行，未修改 forbidden 文件）：
  - `npx jest src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts --silent --runInBand`
  - 通过。
- `npx jest --silent`
  - 最终全量：670 suites 通过、1 failed、1 skipped；11147 tests 通过、1 failed、19 skipped。
  - 唯一失败：`src/app/__tests__/delivery-gate-service.test.ts:563`，「超时杀整棵树」中 `process.kill(grandPid, 0)` 在 20 次探测后仍返回存活。
  - 该文件及其实现不在本单改动中；单独 `--runInBand` 复跑同一条仍失败。未修改无关代码或放宽测试，因此不能声明全量门禁 0 失败。

## 改动范围

- `src/app/services/persistence/instance-loader-node.ts`
- `src/app/services/task-service.ts`
- `src/app/__tests__/persistence/task-restart-resume.test.ts`（新增）
- `src/app/__tests__/task-service-boot-requeue.test.ts`
- `reports/weak-model/restart-resume-s2-20261213.md`（本报告）

未改 `src/stratix-gateway`、`src/world`、`src/hud`、`docs`、`packages/task-engine`、`src/app/services/cli-transport`，未改主检出或其它任务工作区。

## R2 门禁重跑记录

- 捡回核对：`git diff --exit-code 06453f89 HEAD -- <实现与测试 4 文件>` 返回 0；cherry-pick 无冲突，未重新实现。
- `npx jest src/app/__tests__/persistence src/app/__tests__/task-service-boot-requeue.test.ts --silent`
  - 通过：64 suites，544 tests，0 failed。
- `npm run typecheck`
  - 通过：0 错；task-engine 构建成功。
- `npm --prefix packages/task-engine run test`
  - 通过：8 suites，113 tests，0 failed。这是本轮采用的引擎独立测试命令，未使用根 Jest 越 roots 跑引擎。
- `npx jest --silent`
  - 未全绿：671 suites 通过、2 failed、1 skipped；11169 tests 通过、2 failed、19 skipped。
  - `tests/stratix-agent/runtime/SessionRuntime.test.ts:872` 的耗时断言首轮失败；与下一条一起隔离 `--runInBand` 复跑后通过，属于首轮时序波动。
  - `src/app/__tests__/delivery-gate-service.test.ts:563` 的「超时杀整棵树」仍失败：`process.kill(grandPid, 0)` 探测后孙进程仍存活；隔离 `--runInBand` 复跑仍失败，与 R1 记录一致。
  - 两个失败文件及其实现均不在本单改动中；未修改无关代码、未放宽门禁，因此 R2 不能声明满足「全量 0 失败」。
- 隔离复跑命令：`npx jest src/app/__tests__/delivery-gate-service.test.ts tests/stratix-agent/runtime/SessionRuntime.test.ts --silent --runInBand`
  - 结果：SessionRuntime 35 tests 全过；delivery-gate-service 仅上述 1 条失败，其余通过。
