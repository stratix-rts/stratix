# 发版后真实验收（master 19caefab）

## 环境

- worktree 路径（`pwd`）：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796580986174_1/worktree
```

- 分支（`git rev-parse --abbrev-ref HEAD`）：

```
autopilot/post-release-19caefab-cc
```

- 真实时间（`date -u +"%Y-%m-%dT%H:%M:%SZ"`）：

```
2026-12-06T18:16:34Z
```

## 1. 健康检查

命令：`curl -s http://127.0.0.1:7724/health`

真实输出原文：

```json
{"status":"ok","timestamp":1796580990023,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"19caefab91225d309be649c33ffe2d3a437fedc0","startedAt":1796580894168,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","distFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"}}}
```

核对：`commit` 为 `19caefab91225d309be649c33ffe2d3a437fedc0`（前缀 `19caefab`），`build.taskEngine.status` 为 `fresh`。

## 2. 源码取证

### `git log --oneline -3`

```
19caefab Merge pull request #102 from stratix-rts/autopilot/task-255-orphan-queued-final
15a26056 Merge pull request #101 from stratix-rts/autopilot/task-210-03-04-idle-final
ad0e2e5b docs(task_255): 父会话复核记录（一次通过、全量 jest 证据）
```

### `grep -n -E 'UNIT_SHEET_ROWS|UNIT_IDLE_CYCLE|UNIT_IDLE_ADVANCE_EVERY' src/world/objects/unit-sprite-sheet.ts`

```
42:export const UNIT_IDLE_CYCLE: readonly number[] = Object.freeze([
50:export const UNIT_IDLE_COLUMNS = Math.max(...UNIT_IDLE_CYCLE) + 1;
66:export const UNIT_SHEET_ROWS = UNIT_BAND_WALK_ROWS + UNIT_BAND_IDLE_ROWS;
76:export const UNIT_IDLE_ADVANCE_EVERY = 8;
126:  return unitBandRowCount(bandHeight) >= UNIT_SHEET_ROWS;
130: * idle 拍子前进一拍（纯函数：拍子 +1 后对 UNIT_IDLE_ADVANCE_EVERY 取模）。
132: * @param tick 当前拍子（0..UNIT_IDLE_ADVANCE_EVERY-1）。
135:  return (tick + 1) % UNIT_IDLE_ADVANCE_EVERY;
```

### `grep -n -E 'ORPHAN_QUEUED_NO_CHARACTER_REASON|export function reconcileOrphanQueuedTasks' src/app/services/persistence/instance-loader-node.ts`

```
273:export const ORPHAN_QUEUED_NO_CHARACTER_REASON = '排队任务对账：角色已不存在，任务未派发即作废';
327:export function reconcileOrphanQueuedTasks(
352:      output = `${ORPHAN_QUEUED_NO_CHARACTER_REASON}（角色 ${task.characterId}）`;
```

### `grep -n -E 'STRATIX_RATE_LIMIT_QUOTA_GROUPS' src/app/services/task-service.ts`

```
759:export const STRATIX_RATE_LIMIT_QUOTA_GROUPS_ENV = 'STRATIX_RATE_LIMIT_QUOTA_GROUPS';
777:    quotaGroups: parseRateLimitQuotaGroups(env?.STRATIX_RATE_LIMIT_QUOTA_GROUPS, AGENT_KINDS),
1352:   *   保证单测确定）；没给才读环境变量 STRATIX_RATE_LIMIT_QUOTA_GROUPS。
```

## 3. 结论（6 行以内）

1. 健康检查正常：`commit` = `19caefab91225d309be649c33ffe2d3a437fedc0`，`taskEngine.status` = `fresh`，dist 与源码指纹一致。
2. 空闲行改动**存在**：`unit-sprite-sheet.ts` 含 `UNIT_IDLE_CYCLE`、`UNIT_SHEET_ROWS`、`UNIT_IDLE_ADVANCE_EVERY`（=8）及拍子前进纯函数。
3. 开机孤儿排队对账**存在**：`instance-loader-node.ts` 含 `ORPHAN_QUEUED_NO_CHARACTER_REASON` 与导出的 `reconcileOrphanQueuedTasks`。
4. 熔断配额分组**存在**：`task-service.ts` 含 `STRATIX_RATE_LIMIT_QUOTA_GROUPS` 环境变量读取与 `quotaGroups` 解析。
5. `git log --oneline -3` 顶端为 `19caefab`，与健康检查返回的 commit 一致。
6. 结论：三处改动在发布版本源码中均确实存在，本通道验收通过。
