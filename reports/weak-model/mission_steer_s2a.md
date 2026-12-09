# steer · S2a 实现报告 · steerTask 端口核心（mission_1796770596115_10 · task_1796802961267_4）

- **模型标识**：newapi/qwen4-35b-a3b（取自运行时上下文 Current model identity）
- **运行时**：`node -v` = v23.11.1（`mise where node@23.11.1` 钉住，每条命令前置 `env PATH=...`，未用 `mise exec --`）
- **工作目录**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796802961267_4/worktree`
- **分支**：`autopilot/mission-steer-s2a`（开工时 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 输出如上）
- **基线**：开工时 HEAD = `0bebb43e` = `origin/master`，`git log origin/master..HEAD` 为空、`git status --short` 为空 ⇒ 无漂移，补丁直接落在基线上。

## 补丁套用

`git apply --check` 两个补丁**一次通过**（退出码 0，无输出）；`git apply` 成功，纯新增：

```
src/app/services/task-service.ts      | 253 insertions(+)
src/app/__tests__/task-service.test.ts | 178 insertions(+)
```

## 验收（补丁套用后，钉 Node 23.11.1 前台跑完）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 零错 |
| `npx eslint --max-warnings 0 src/app/services/task-service.ts` | 0 | 零告警 |
| jest 验收套（task-service / task-stop-real-process / persistence / mcp task / architecture，`--runInBand`） | 0 | `Test Suites: 59 passed, 59 total`；`Tests: 636 passed, 636 total` |
| `npx jest src/app/__tests__/task-service.test.ts --runInBand`（单跑） | 0 | `Test Suites: 1 passed, 1 total`；`Tests: 129 passed, 129 total` |
| `git diff --check` | 0 | 无输出 |

与父会话数字对账：task-service.test.ts **129 条全过** ✓；验收套 **59 套 / 636 条全过** ✓。
基线对照（补丁前同一验收套）：59 套 / **630** 条全过 —— 增量 6 恰好等于新增用例数，既有用例一条没被吃掉。

## 变异抽检（新用例咬合力，3 处全杀）

每处：`cp` 备份 → 精确字符串替换（脚本断言恰好命中 1 处）→ `diff -q` 确认改上 → 跑 task-service.test.ts 应变红 → 恢复 → `cmp` 确认字节一致。三处改坏点与红掉的用例一一对应：

1. `takeSteerRequest` 里停止优先判断 `stopRequestOf(taskId) || assignmentHolds.has(characterId)` 改成恒 false ⇒ **1 failed**：「停止优先：先受理追加指令再受理停止 ⇒ 按停止收尾、不续轮…」✓ 杀死
2. `buildSteerRestartBlock` 尾部截断 `slice(-LEN)` 改成 `slice(0, LEN)`（取头部）⇒ **1 failed**：「restart 模式的半成品尾部超过 2000 字 ⇒ 只带最后 2000 字」✓ 杀死
3. 模式选择 `taskSessionIds.has(taskId) ? 'resume' : 'restart'` 对调 ⇒ **5 failed**：resume / restart / 停止优先 / 续轮里再追加 / 尾部截断 五条齐红 ✓ 杀死

三处均 `RESTORED_OK`（cmp 字节一致），恢复后 `git diff --stat` 回到 253+178 纯新增。

## 锚点行号（提交后口径，`grep -n` 于 src/app/services/task-service.ts）

```
2194:  const takeSteerRequest = (
3179:    const runSteerRound = async (steer: SteerRequest, partialOutput: string): Promise<'settled'> => {
3736:  const steerTask = async (taskId: string, rawInstruction: string, rawBy: string): Promise<TaskSteerOutcome> => {
1854:  steerTask(taskId: string, instruction: string, by: string): Promise<TaskSteerOutcome>;
1511:  readonly onTaskSteer?: (entry: TaskSteerAuditEntry) => void;
```

## 偏差 / 拿不准的

无。补丁一次 `--check` 通过、一次套用成功；未手改任何补丁内容；验收全绿一次通过（施工中途无红）。写范围外文件零改动（`git status --short` 仅上述两文件 + 本报告）。
