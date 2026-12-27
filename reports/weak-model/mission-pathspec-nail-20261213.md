# 回归钉：收尾快照 pathspec 剪枝

## 开工坐标

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797127035984_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797127035984_4
```

## 钉子与事故对应

事故 `task_1797125670821_4` 的触发点是派生目录 `reports/__tests__` 在盘上与索引均不存在，旧收尾直接把合同规格交给 `git add -A -- <pathspec>`，因未匹配文件而 fatal。热修 `9734128e` 在 `src/app/services/task-workspace-lifecycle-node.ts:937-953` 逐条按“盘上存在或索引有登记”剪枝，并在 `src/app/services/task-workspace-lifecycle-node.ts:954-990` 的重试循环内只对非空 scope 执行 stage。

本单只增加真实 git worktree 集成测试，不改实现：

1. `src/app/__tests__/task-workspace-lifecycle.test.ts:577`：合同同时含改动的 `tracked.txt`、真实存在但零改动的 `.worktreeinclude`、盘上与索引都不存在的 `reports/__tests__`。断言 settle 无错误、`headCommit != baseCommit`、WIP 只含 `tracked.txt`、无 `outOfScopeFiles`；借助既有 index.lock 有界重试路径，断言结算与登记均带 `wipSnapshot: { indexLockRetries: 1, indexLockWaitMs: 500 }`。零改动规格保留在夹具中，覆盖“存在但无改动不报错”边界。
2. `src/app/__tests__/task-workspace-lifecycle.test.ts:626`：合同只含不存在的 `reports/__tests__`，worker 预暂存 `outside-scope.txt`。断言 settle 无错误、`headCommit == baseCommit`，该文件不在 HEAD 或索引中，`outOfScopeFiles` 仅列它，且工作区内容保持 `handoff only\n`；登记与结算一致。

## 验证原始输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797127035984_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

结果：通过（exit 0）。

### 2. `npx jest src/app/__tests__/task-workspace-lifecycle.test.ts --silent`

```text
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (8.753 s)
  ✓ 派单创建固定基点的 worktree，agent cwd 指向它；成功保留 WIP/commit/diff/log，主检出不改 (345 ms)
  ✓ 失败任务先保存 commit/diff/log 再回收；分支和登记仍可查，主检出不改 (278 ms)
  ✓ 两个并行任务同时持有不同 worktree/branch，主检出保持不变 (373 ms)
  ✓ 并行任务声明同一分支时后者如实失败，绝不共用工作区 (219 ms)
  ✓ G2 合规精确文件与目录前缀通过，untracked 和真实验证输出进入持久审计 (320 ms)
  ✓ G2 forbidden 优先于 allowed，越界任务 failed、mission 不 done 且现场审计完整 (283 ms)
  ✓ G2 验证命令写入越界文件后，最终采集仍判定 write_scope_violation (290 ms)
  ✓ G2 真实验证非零退出即 failed，保留输出且绝不采用 worker 自述 (299 ms)
  ✓ G2 审批续段与首轮共用同一交付门 (300 ms)
  ✓ task_249：从登记处恢复同一个 active 租约；恢复后的 settle / reviewDelivery 仍幂等，不新建第二套 worktree (264 ms)
  ✓ 收尾快照只提交 allowedPaths，已暂存的范围外交接产物也保留在工作区并单列 (250 ms)
  ✓ 不存在的派生 allowedPaths 不炸收尾，零改动规格保留且范围内改动形成 WIP (766 ms)
  ✓ allowedPaths 全剪空时不产生 WIP，已暂存范围外文件保留并单列 (243 ms)
  ✓ index.lock 占用时有界重试，锁消失后 WIP 接在 worker 已有提交之后且记录等待 (785 ms)

Test Suites: 1 passed, 1 total
Tests:       14 passed, 14 total
Snapshots:   0 total
Time:        8.908 s
```

结果：通过（exit 0），14/14。

### 3. `npx jest --silent`

原始输出末尾（含本单定向套件与全量汇总）：

```text
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (8.184 s)
  ✓ 派单创建固定基点的 worktree，agent cwd 指向它；成功保留 WIP/commit/diff/log，主检出不改 (552 ms)
  ✓ 失败任务先保存 commit/diff/log 再回收；分支和登记仍可查，主检出不改 (481 ms)
  ✓ 两个并行任务同时持有不同 worktree/branch，主检出保持不变 (749 ms)
  ✓ 并行任务声明同一分支时后者如实失败，绝不共用工作区 (394 ms)
  ✓ G2 合规精确文件与目录前缀通过，untracked 和真实验证输出进入持久审计 (527 ms)
  ✓ G2 forbidden 优先于 allowed，越界任务 failed、mission 不 done 且现场审计完整 (489 ms)
  ✓ G2 验证命令写入越界文件后，最终采集仍判定 write_scope_violation (637 ms)
  ✓ G2 真实验证非零退出即 failed，保留输出且绝不采用 worker 自述 (537 ms)
  ✓ G2 审批续段与首轮共用同一交付门 (485 ms)
  ✓ task_249：从登记处恢复同一个 active 租约；恢复后的 settle / reviewDelivery 仍幂等，不新建第二套 worktree (454 ms)
  ✓ 收尾快照只提交 allowedPaths，已暂存的范围外交接产物也保留在工作区并单列 (439 ms)
  ✓ 不存在的派生 allowedPaths 不炸收尾，零改动规格保留且范围内改动形成 WIP (983 ms)
  ✓ allowedPaths 全剪空时不产生 WIP，已暂存范围外文件保留并单列 (436 ms)
  ✓ index.lock 占用时有界重试，锁消失后 WIP 接在 worker 已有提交之后且记录等待 (992 ms)

Test Suites: 1 skipped, 704 passed, 704 of 705 total
Tests:       19 skipped, 11581 passed, 11600 total
Snapshots:   1 passed, 1 total
Time:        167.478 s
```

结果：通过（exit 0），704 个套件通过、1 个套件跳过；11581 个测试通过、19 个测试跳过。

### 4. `git diff --check`

```text
（无输出）
```

结果：通过（exit 0）。同次工作区状态原始输出：

```text
 M src/app/__tests__/task-workspace-lifecycle.test.ts
?? reports/weak-model/mission-pathspec-nail-20261213.md
```

## 写范围自查

- 实际写入：`src/app/__tests__/task-workspace-lifecycle.test.ts`、`reports/weak-model/mission-pathspec-nail-20261213.md`。
- 未修改：`src/app/services/**`、`src/core/**`、`packages/**`、`src/stratix-gateway/**`、`scripts/**`、`docs/**`、`.long-run-agent/**`。
- 未 push、未开 PR、未 merge；未写主检出；未碰运行实例，未调用 MCP。
- 最终 `git diff --check` 无输出且退出 0；`git status --short --untracked-files=all` 仅列上述两份允许文件，无测试或构建产生的额外可见文件。
