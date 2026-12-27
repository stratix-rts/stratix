# stratix_task_steer 组合根接线 R4 报告（mission_1797017875280_20，接续 c2afd540）

## 开工现场

- 角色：砌墨（openclaw 通道）；本次运行模型标识：`newapi/qwen4-35b-a3b`（如实自报）
- `node -v`：`v23.11.1`（仓库钉版，每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797017905759_22/worktree`
- 分支：`autopilot/steer-wiring-r2-r4`（HEAD 起点 = WIP `c2afd540`）

## 基线核对结论：四样齐全

`grep -n "steerTask" src/stratix-gateway/index.ts src/stratix-gateway/mcp/context.ts` 逐条对上 §1：

1. `src/stratix-gateway/index.ts:500-501` —— `steerTask` 闭包（照 stopTask 同款，`service.taskService` 在才有，缺省不挂键）。
2. `src/stratix-gateway/index.ts:597` 与 `:634` —— 两处 host options（公共 `/mcp` 与副驾 `/mcp/copilot`）均为 `...(steerTask ? { steerTask } : {})`。
3. `src/stratix-gateway/mcp/context.ts:37` import `TaskSteerOutcome`（既有导出）；`:85` `CoreMcpHostOptions.steerTask?` 字段（签名 `(taskId, instruction, by) => Promise<TaskSteerOutcome>`，types.ts:460 同款）；`:301` 条件挂载 `...(options.steerTask ? { steerTask: options.steerTask } : {})`。
4. `src/stratix-gateway/mcp/__tests__/task.test.ts:2671` —— 「宿主没有执行环」用例的报错文案断言 `expect(error.message).toContain('执行环')` 已在。

无需补齐，WIP 内容与本单 §1 描述一致。

## 组装断言：补了什么

S3 既有 steer 用例组（task.test.ts:2366 起）核对：running→ok（resume / restart 两档）、`task_not_found`（不存在 / 不在当前副本）、`driver_not_active`、`invalid_arguments` 各档、awaiting_approval→`task_not_steerable`、终态→`task_not_steerable`、无执行环→`internal_error`（含「执行环」文案）、副驾白名单装配 —— 均已覆盖，未重写、未重复建组。

缺的正是**组装断言**。先 grep 了 `stopTask` 怎么被断言：全仓没有显式的 `'stopTask' in host` 组装断言（stopTask 只出现在夹具注入与「无执行环」行为断言里）；最近的既有口径是 task.test.ts:2099 `expect('findCharacterRecord' in host).toBe(false)`。照同款写法在文件尾（task.test.ts:2698-2723）新增一个 describe，两条用例：

- options 给了 `steerTask` ⇒ `createCoreMcpHost` 产出的 host `'steerTask' in host === true`，且 `host.steerTask` 就是同一个函数引用（防"挂了个壳"）。
- options 没给 ⇒ `'steerTask' in host === false`（工具据此如实报 internal_error，与 2656 行行为断言一头一尾钉住）。

why：工具层「本进程没有任务执行环」的拒因全靠这个键的有无；组装不钉住，组合根接线可以悄悄回退 —— 发版 4dd58214 真机一律回 internal_error 就是这个症状。

## 验收（自跑结果）

| 命令 | 退出码 | 备注 |
| --- | --- | --- |
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 0 个 error TS（/tmp/steer-r4_6.log）；首轮 18 个错误系环境问题，见偏差② |
| `npx eslint --max-warnings 0 src/stratix-gateway/index.ts src/stratix-gateway/mcp/context.ts` | 0 | 照单全跑含 task.test.ts 的口径见偏差① |
| `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts --runInBand` | 0 | `Test Suites: 2 passed, 2 total`；`Tests: 97 passed, 97 total`（/tmp/steer-r4_9.log）；tool-contract 无 steer 相关冲突 |
| `git diff --check` | 0 | 无空白错误 |

## git diff --stat 8bdc1724..HEAD

实际输出（基线 8bdc1724 在 WIP c2afd540 之前，故含 WIP 四样主体）：

```
 reports/weak-model/mission_steer_wiring_r4.md | 61 +
 src/stratix-gateway/index.ts                  |  18 +
 src/stratix-gateway/mcp/__tests__/task.test.ts |  27 +
 src/stratix-gateway/mcp/context.ts            |  14 +
 4 files changed, 120 insertions(+)
```

其中 `index.ts`（+18）与 `context.ts`（+14）是 WIP c2afd540 已有主体（基线核对齐全、本单未动）；本单 R4 新增 = `task.test.ts` +27（组装断言两条用例）与本报告。

## 偏差 / 拿不准的

1. **eslint 对测试文件的既有口径**：照单原样跑（含 task.test.ts）退出码 1，唯一一条是 `File ignored because of a matching ignore pattern` —— 仓库 `.eslintrc.cjs` 的 `ignorePatterns` 含 `**/__tests__/**`，且 `tsconfig.eslint.json` 不含测试文件（`--no-ignore` 强跑会报 parser project 错误），即测试文件按仓库设计不在 eslint 射程内，非本单引入。替代验证：两个源码文件 `--max-warnings 0` 通过（exit 0）。本单未动 eslint 配置。
2. **环境修复（未碰运行实例任何文件）**：本 worktree 的 `node_modules` 原是指向 `/home/hotjp/Work/stratix-autopilot/node_modules`（运行中专用实例检出，钉在发版 4dd58214）的符号链接，`@stratix-rts/task-engine` 随之 real-path 解析到运行实例的 packages，其 dist 陈旧（无 `MISSION_PHASES` / `awaiting_review`），导致首轮 typecheck 报 18 个错 —— 全部落在本单写范围外的文件（`src/core/mission/manager.ts`、`src/hud/panels/*`、`mcp/tools/mission.ts` 等），基线即有、与本单改动无关（本单只追加了 task.test.ts 的测试）。按近期两个 worktree 的先例（task_1797010370308_16、task_1797012403728_24 均为真实 node_modules 目录），在本 worktree 内 `npm install --offline`（纯 npm 缓存，6s / 1105 包，未联网）；`node_modules` 被 gitignore，`git status` 保持干净；修复后 typecheck 三连全绿。运行实例的代码与 dist 一字未动。
3. 拿不准的：无。

—— 砌墨 🫡 先把状态画清楚。
