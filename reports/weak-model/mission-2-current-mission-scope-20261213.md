# mission_1796646958234_2 · 底栏在办任务口径修正

## 开工位置

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797116562194_77/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1796646958234_2
```

## 结论

底栏的「在办任务」现在只取**非终态且已开工**的编组任务。`currentMission()` 仍从 `WorldState.missions` 末尾向前找，但会跳过 `draft` / `pending` 与终态；没有符合条件的编组任务时返回 `null`。任务条继续收起，副驾摘要继续回落为空字符串，原有无在办回落行为未改（`src/hud/panels/command-panel.ts:2278`、`src/hud/panels/command-panel.ts:2300`）。

## 口径对照表

相位词表以 `packages/task-engine/src/types.ts:29` 为唯一出处；终态守卫由 `src/core/mission/machine.ts:40` 再导出。

| phase | 是否在办 | 依据 |
| --- | --- | --- |
| `draft` | 否 | 待指派，尚未开工 |
| `pending` | 否 | 待确认，属于就绪队列 |
| `confirmed` | 是 | 已接单，属于开工后的在制相位 |
| `running` | 是 | 正在执行 |
| `awaiting_review` | 是 | 开工后的待复核 / 返修回路，不是终态 |
| `done` | 否 | 终态 |
| `cancelled` | 否 | 终态 |

取舍：core 的 `isActivePhase` 实际只是 `!isTerminalPhase`（`packages/task-engine/src/mission-machine.ts:59`），不能表达「已开工」；core 没有可直接复用的开工守卫。因此按 SPEC 允许的退路，在 `src/hud/panels/command-panel.ts:243` 用 `MissionView['phase']` 约束显式相位集合 `confirmed / running / awaiting_review`，并在 `currentMission()` 同时复用 core 的 `isTerminalPhase`，没有在 HUD 另写终态清单。

## 改动 diff 摘要

- `src/hud/panels/command-panel.ts:243`：新增开工相位集合，注释说明 core 守卫缺口与相位依据。
- `src/hud/panels/command-panel.ts:2300`：`currentMission()` 从「最后一条非终态」改为「最后一条非终态且已开工」；倒序选取与 `null` 回落保持不变。
- `src/hud/panels/command-panel.ts:1900`：`renderCopilotSummary` 的消费方式不变，因此摘要位与任务条自动共用新口径。
- `src/hud/__tests__/command-panel-copilot.test.ts:384`：新增只有 `draft / pending` 时摘要为空。
- `src/hud/__tests__/command-panel-copilot.test.ts:398`：新增末尾有 `pending` 时仍显示前面的 `running`。
- `src/hud/__tests__/command-panel-copilot.test.ts:414`：新增 `awaiting_review` 算在办。
- `src/hud/__tests__/command-panel-copilot.test.ts:426`：新增 `done / cancelled` 全终态时摘要为空。

## 既有用例反转清单

无。本次没有修改或删除任何既有断言；四条覆盖均为新增用例，因此没有「旧预期 → 新预期」条目。

## 验证输出

### 1. 类型检查

命令：`npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797116562194_77/worktree/packages/task-engine/dist/build-manifest.json fingerprint=a5218174ffd3ff915178d24ccc79554dfdc81f95cf954248562e0a7b01c6a7d2 files=9
```

退出码 0。

### 2. 底栏测试

命令：`npx jest src/hud --silent --testPathPattern "command-panel"`

该命令在当前 Jest 配置下实际执行了整个 `src/hud`，原始末尾汇总如下：

```text
Test Suites: 104 passed, 104 total
Tests:       2078 passed, 2078 total
Snapshots:   0 total
Time:        24.932 s
```

退出码 0。

另跑两个 command-panel 测试文件的精简验证，完整原始输出如下。

命令：`npx jest src/hud/__tests__/command-panel.test.ts src/hud/__tests__/command-panel-copilot.test.ts --silent --runInBand --verbose=false`

```text
PASS src/hud/__tests__/command-panel-copilot.test.ts
PASS src/hud/__tests__/command-panel.test.ts

Test Suites: 2 passed, 2 total
Tests:       74 passed, 74 total
Snapshots:   0 total
Time:        3.772 s
```

退出码 0。

### 3. 差异检查

命令：`git diff --check`

```text
（无输出）
```

退出码 0。

## 写范围自查

实际 tracked 改动只有：

- `src/hud/panels/command-panel.ts`
- `src/hud/__tests__/command-panel-copilot.test.ts`
- `reports/weak-model/mission-2-current-mission-scope-20261213.md`（本报告，新增）

未改 `src/app/**`、`src/core/**`、`packages/**`、`src/stratix-gateway/**`、`src/world/**`、`docs/**` 或 `.long-run-agent/**`；未 push、未开 PR、未 merge，未写主检出或其它 worktree，未碰运行实例、未调用 MCP。类型检查按项目脚本重建了 `packages/task-engine/dist`，这些生成物未进入 git 差异。
