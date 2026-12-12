# referenceFiles S2 R2 返修报告

开工环境：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797113812784_59/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797113812784_59
```

## 根因

`TaskResultEnvelope.referenceFiles` 被定义为必填字段，与旧信封 JSON 没有该字段的事实及缺省口径冲突，导致 8 个未声明该字段的测试夹具在 ts-jest 编译阶段失败。

## 手段与理由

采用信封字段可选化，不修改任何测试夹具。`src/app/services/task-result.ts:31-32` 将 `referenceFiles` 改为 `readonly referenceFiles?: readonly string[]`，并把注释对齐为「缺省 = 字段落地前记录，消费时按空数组处理」。

可选化后全量 `npm run typecheck` 通过，没有暴露新的 `envelope.referenceFiles` 直读错误，因此没有增加消费侧 `?? []`。唯一信封组装点 `src/app/services/task-result-node.ts` 无需修改，8 个夹具也没有残留编译错误，断言全部未动。相比给 8 个夹具逐项补 `referenceFiles: []`，单点可选化既恢复旧数据与旧夹具兼容，也保持改动最小。

## Diff 映射

- `src/app/services/task-result.ts:31`：注释明确旧记录缺省与消费时空数组口径。
- `src/app/services/task-result.ts:32`：`TaskResultEnvelope.referenceFiles` 从必填改为可选。
- `reports/weak-model/reference-files-s2-r2-20261213.md:1`：本返修报告。

未修改 `TaskResultG2.referenceFiles`、SpawnOptions 透传链、transport、minimax `--file`、task-service 透传、unsupported_kind 拒收、registry 或审计投影。

## 验证结果

8 个原红套件恢复绿：

| 套件 | 通过断言数 |
| --- | ---: |
| `src/hud/__tests__/task-board.test.ts` | 43 |
| `src/hud/__tests__/current-task-projection.test.ts` | 22 |
| `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | 4 |
| `src/app/__tests__/eval-optimize-api.test.ts` | 4 |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | 26 |
| `src/app/__tests__/worker-record-service.test.ts` | 9 |
| `src/app/__tests__/demo-task-port.test.ts` | 3 |
| `src/app/__tests__/task-board-client.test.ts` | 4 |
| **合计** | **115** |

实际执行结果：

- 8 套件验收命令：`Test Suites: 8 passed, 8 total`，`Tests: 115 passed, 115 total`，`Snapshots: 0 total`。
- `npm run typecheck`：通过，包括 task-engine 构建与 `tsc --noEmit`。
- 回归命令 `npx jest src/app/__tests__/task-result-envelope.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts --silent`：`Test Suites: 2 passed, 2 total`，`Tests: 104 passed, 104 total`，`Snapshots: 0 total`。
- `git diff --check`：通过，无空白错误。

## 写范围自查

实际代码改动仅为允许范围内的 `src/app/services/task-result.ts`；另新增允许范围内的 `reports/weak-model/reference-files-s2-r2-20261213.md`。8 个夹具文件、`src/app/services/task-result-node.ts` 及全部禁改路径均无改动。未 push、未开 PR、未 merge，未写主检出或其他 worktree，未碰运行实例、未调用 MCP。
