# failed 检查点 R2：note 有界化截断

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797115465058_71/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797115465058_71
```

## 截断口径与常量出处

- 唯一上限常量为 `MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS = 300`，定义于 `src/core/mission/machine.ts:8`。
- 上限约束完整检查点 note，而非只约束 `reason`。`src/core/mission/machine.ts:21-24` 用 `Array.from` 按 Unicode code point 计数；不超过 300 码点原文保留，超过时保留开头 299 码点并追加 `…`，最终恰好 300 码点。该口径不会把 emoji 的 UTF-16 surrogate pair 拆成两半。
- 口径依据是 `WorldState.missions` 全量广播的体积硬约束；条数上限不能替代单条长度上限，因此在 core 的失败检查点写入口补齐单条上限。

## 要义提取与选择理由

- `src/core/mission/machine.ts:19` 对 `reason.trim()` 按 LF / CRLF / CR 取首行，空原因仍使用既有占位文案「未提供失败原因」。首行已经携带失败码时（例如 `[cli_error]`）会原样保留；后续全量回报不进入检查点。
- 选择在 core 的 `noteMissionTaskFailure` 内同时完成首行提取与有界截断，而不是在 `src/app/main/main-entry.ts` 另写提要逻辑：组合根无需新增 import 或传参处理，提要及截断只有一个事实源，所有 `noteTaskFailure` 调用方一致受益。
- `src/app/main/main-entry.ts` 保持零改动，仍由 `src/app/main/main-entry.ts:2486` 把 `record.output` 交给 core；全量文本在 core 写检查点前被压缩，不再进入广播状态。
- 实读 `src/app/services/task-service.ts:374-463` 确认：当前 `TaskPersistRecord` **没有** `failureCode` 字段，与任务描述中的字段假设不一致。本改动不虚构该字段，采用 SPEC 允许的「首行」路径；失败码若已在首行则保留。

## diff 映射

- `src/core/mission/machine.ts:7-8`：新增 300 码点上限常量及广播体积依据注释。
- `src/core/mission/machine.ts:19-25`：失败原因取首行；完整 note 按码点截断并追加 `…`；`appendMissionCheckpoint` 只接收有界 note。
- `src/core/__tests__/mission-task-failure.test.ts:1-7`：从 core/mission 统一出口导入上限常量，测试不另抄数值。
- `src/core/__tests__/mission-task-failure.test.ts:62-75`：新增超长多行 output 用例，构造 400 个 emoji 与后续全量回报，断言 store 中检查点 note 为 300 码点、以 `…` 结尾、开头保留 `[cli_error]` 与首行、不包含第二行，且 mission 仍为 running。

## 验证数字

- `npm run typecheck`：通过（task-engine build + `tsc --noEmit`）。
- `npx jest src/core/__tests__ --silent`：**46 suites / 981 tests 全通过**，0 snapshots。
- `npx jest src/app/__tests__/task-service.test.ts --silent`：**1 suite / 216 tests 全通过**，0 snapshots。
- 定向 `npx jest src/core/__tests__/mission-task-failure.test.ts --silent`：**1 suite / 10 tests 全通过**。
- `git diff --check`：通过，无空白错误。
- 不回退覆盖：既有 running 相位守卫、6 种非 running 相位的结构化拒绝与 warn Notice、completed → awaiting_review、显式 cancel、failed 后保持 running 的用例均包含在上述全绿结果中。

## 写范围自查

实际改动仅：

- `src/core/mission/machine.ts`（允许：`src/core/mission/`）
- `src/core/__tests__/mission-task-failure.test.ts`（允许：`src/core/__tests__/`）
- `reports/weak-model/mission-failed-checkpoint-r2-20261213.md`（允许：`reports/weak-model/`）

未改 `src/app/main/main-entry.ts`、`src/app/services/`、`packages/task-engine/`、`src/core/types.ts`、`src/core/character/`、`src/hud/`、`src/world/`、`src/stratix-gateway/` 或 `docs/`；未 push、未开 PR、未 merge，未写主检出或其它 worktree，未触碰运行实例或 MCP。
