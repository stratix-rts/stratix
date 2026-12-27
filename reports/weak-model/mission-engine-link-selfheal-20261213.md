```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797132328587_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797132328587_1
```

# 引擎软链自愈：prepare 纠正共享 @stratix-rts/task-engine 链

- 任务：task_1797132328587_1 / mission_1797132275851_1
- 执行角色：衡镜（kimi-code / k3.1-pro）
- 日期：2026-12-13
- 结果：共享链自愈与守卫钉已实现；最终 typecheck、全量 jest、`git diff --check` 全绿。

## 事故链复盘

以下事故时间与运行表现来自任务给定的事故记录；源码路径为本任务检出中的对应链路，未把事故记录冒充为本轮重新制造的线上事故。

1. 事故时 `prepareWorktreeIgnoredFiles` 将 `worktree/node_modules` 整链到 `sourceRoot/node_modules`（事故时 `src/app/services/task-workspace-lifecycle-node.ts:161-166`），因此 worktree 内 npm 操作面对的是共享依赖目录。
2. 根包以本地文件依赖声明引擎：`package.json:100` 为 `"@stratix-rts/task-engine": "file:packages/task-engine"`；`package-lock.json:3397-3399` 将 `node_modules/@stratix-rts/task-engine` 记为指向 `packages/task-engine` 的 link。事故记录中的 worker npm 操作把这条共享链重写到了 `task_1797121255183_7` 的 worktree 引擎副本。
3. 服务运行时继续经共享 `sourceRoot/node_modules/@stratix-rts/task-engine` 解析，因而读到旧副本，出现 `(0, import_task_engine.taskResultTiming) is not a function`；只重建当前检出 dist 或换版重启无法纠正这条链。
4. worktree 内引擎分支语义来自另一条相对链，不经过共享链：`src/app/services/task-workspace-lifecycle-node.ts:206-210` 保持 `worktree/src/node_modules/@stratix-rts/task-engine -> ../../../packages/task-engine`。
5. 配置核对：`packages/task-engine/package.json` 实际没有 `workspaces` 字段；本轮依据真实根包 `file:` 依赖与 lockfile 的 link 记录理解重写链路，没有虚构 workspaces 配置。

## 实现映射

- `src/app/services/task-workspace-lifecycle-node.ts:159-188`：新增 `ensureSharedTaskEngineLink`。
  - 每次 prepare 检查 `sourceRoot/node_modules/@stratix-rts/task-engine` 的 `realpath` 与目标类型。
  - 解析目标的路径段包含 `task-workspaces`，或目标不是目录时，判定需要纠正。
  - `ENOENT`（缺失/ dangling link）、`ENOTDIR`、`ELOOP` 等缺失或损坏形态进入纠正；其他 I/O 错误如实抛出。
  - 纠正为 `realpath(sourceRoot/packages/task-engine)` 的目录软链，并在替换后通过现有 logger 写入旧目标与新目标。
  - 正常指向 sourceRoot 引擎的有效链直接返回，不删除、不重写、不记纠正日志。
  - 对没有 `sourceRoot/packages/task-engine` 的轻量/非 Stratix 仓库保留旧行为：不凭空创建共享引擎链或 `node_modules`。
- `src/app/services/task-workspace-lifecycle-node.ts:191-213`：在原有根级依赖整链与 `.worktreeinclude` 复制前执行共享链检查；既有 worktree 内相对引擎链逻辑未改。
- `src/app/services/task-workspace-lifecycle-node.ts:799`：prepare 主流程把既有 `options.logger` 接入自愈日志。
- `src/app/__tests__/task-workspace-lifecycle.test.ts:45-64`：真实 git worktree 夹具补充受版本控制的 `packages/task-engine/package.json`，与真实源仓库形状一致。

## 用例证据

新增用例均通过真实 `createNodeTaskWorkspaceLifecycle(...).prepare(...)`，不是只测抽离的辅助函数：

- `src/app/__tests__/task-workspace-lifecycle.test.ts:191-234` 的参数化三场景：
  - `task-workspace`：共享链先毒化到 `task_1797121255183_7` worktree，prepare 后 `realpath` 回到 sourceRoot 引擎，路径段不再含 `task-workspaces`，且恰好写一条纠正日志。
  - `broken`：共享链为 dangling symlink，prepare 后同样恢复并记录日志。
  - `missing`：共享链不存在，prepare 后创建正确链并记录日志。
  - 三场景都断言 worktree 内链的 `readlink` 仍为 `../../../packages/task-engine`，`realpath` 指向本 worktree 引擎。
- `src/app/__tests__/task-workspace-lifecycle.test.ts:236-267`：正常共享链的原始 `readlink` 在 prepare 后不变，无纠正日志；根级 `node_modules` 整链行为不变。

定向原始输出：

```text
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (9.083 s)
  ✓ 派单创建固定基点的 worktree，agent cwd 指向它；成功保留 WIP/commit/diff/log，主检出不改 (348 ms)
  ✓ prepare 自愈共享引擎链（task-workspace），且 worktree 内仍读本地引擎 (100 ms)
  ✓ prepare 自愈共享引擎链（broken），且 worktree 内仍读本地引擎 (92 ms)
  ✓ prepare 自愈共享引擎链（missing），且 worktree 内仍读本地引擎 (105 ms)
  ✓ 共享引擎链正常时 prepare 不重写也不记纠正日志 (103 ms)
  ✓ 失败任务先保存 commit/diff/log 再回收；分支和登记仍可查，主检出不改 (265 ms)
  ✓ 两个并行任务同时持有不同 worktree/branch，主检出保持不变 (360 ms)
  ✓ 并行任务声明同一分支时后者如实失败，绝不共用工作区 (220 ms)
  ✓ G2 合规精确文件与目录前缀通过，untracked 和真实验证输出进入持久审计 (324 ms)
  ✓ G2 forbidden 优先于 allowed，越界任务 failed、mission 不 done 且现场审计完整 (271 ms)
  ✓ G2 验证命令写入越界文件后，最终采集仍判定 write_scope_violation (252 ms)
  ✓ G2 真实验证非零退出即 failed，保留输出且绝不采用 worker 自述 (293 ms)
  ✓ G2 审批续段与首轮共用同一交付门 (285 ms)
  ✓ task_249：从登记处恢复同一个 active 租约；恢复后的 settle / reviewDelivery 仍幂等，不新建第二套 worktree (258 ms)
  ✓ 收尾快照只提交 allowedPaths，已暂存的范围外交接产物也保留在工作区并单列 (255 ms)
  ✓ 不存在的派生 allowedPaths 不炸收尾，零改动规格保留且范围内改动形成 WIP (803 ms)
  ✓ allowedPaths 全剪空时不产生 WIP，已暂存范围外文件保留并单列 (235 ms)
  ✓ index.lock 占用时有界重试，锁消失后 WIP 接在 worker 已有提交之后且记录等待 (789 ms)

Test Suites: 1 passed, 1 total
Tests:       18 passed, 18 total
Snapshots:   0 total
Time:        9.232 s
```

## 验证输出

所有命令均在上述任务 worktree 内亲跑。

### 1. `npm run typecheck`

最终原始输出，退出码 0：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797132328587_1/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

### 2. `npx jest --silent`（全量）

最终原始尾部摘要，退出码 0；完整控制台输出约 1.1 MB，未在报告中伪作节选为全文：

```text
Test Suites: 1 skipped, 706 passed, 706 of 707 total
Tests:       19 skipped, 11603 passed, 11622 total
Snapshots:   1 passed, 1 total
Time:        131.908 s, estimated 188 s
```

过程记录：首轮全量曾出现 9 套件 / 32 用例失败，共同原因是新检查对没有 `sourceRoot/packages/task-engine` 的既有轻量夹具也尝试建链。增加“源引擎包缺席时保持旧行为”的兼容条件后，首轮失败的 9 个套件原样复跑全部通过：

```text
Test Suites: 9 passed, 9 total
Tests:       64 passed, 64 total
Snapshots:   0 total
Time:        15.176 s
```

随后重新执行上述最终全量命令，得到 706 passed / 0 failed；没有删测、跳测或伪造输出。

### 3. `git diff --check`

```text
（无输出，退出码 0）
```

## 写范围自查

最终交付仅包含合同允许的三个路径：

```text
 M src/app/__tests__/task-workspace-lifecycle.test.ts
 M src/app/services/task-workspace-lifecycle-node.ts
?? reports/weak-model/mission-engine-link-selfheal-20261213.md
```

- 未修改 `packages/**`；typecheck 按要求生成引擎 dist 后，`git status --short` 未显示该目录有交付改动。
- 未修改主检出，未触碰运行实例，未调用 MCP。
- 未 push、未开 PR、未 merge。
