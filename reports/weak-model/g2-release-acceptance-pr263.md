# G2 / PR #263 发版验收

开工时在任务工作区执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的真实输出：

```console
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798814247508_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798814247508_1
```

## 任务信息

- 任务号：`task_1798814247508_1`
- 实际编组号：`mission_1798814235614_1`（PR263 发版验收）
- 验收时间：2027-01-01T22:40:04+08:00
- 验收结论：**通过**

## 健康证据

执行：

```bash
curl -s http://127.0.0.1:7724/health
```

本轮真实响应：

```json
{"status":"ok","timestamp":1798814365496,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"232470fc30a8342fec29841722dff9b40ae19e3a","startedAt":1798814147443,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e","distFingerprint":"134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e"}}}
```

核对结果：

- `commit` 为 `232470fc30a8342fec29841722dff9b40ae19e3a`，与远端 master 目标提交一致。
- `build.taskEngine.fresh=true`，且源码与 dist 指纹一致。
- `services.http="running"`，`services.websocket="running"`。

## 工具数

执行 `scripts/stratix-dispatch.py status --instance wsp_sandbox`，从本轮真实输出的 `可用工具:` 列表逐项计数：

```text
tool_count=109
```

## 本轮测试证据

运行环境：`node --version` 输出 `v23.11.1`。

执行：

```bash
npx jest src/app/services/cli-transport/__tests__/rate-limit-probe.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts --runInBand
```

命令退出码为 `0`。本轮 Jest 原文汇总：

```text
PASS src/app/__tests__/cli-transport-rate-limit.test.ts
PASS src/app/services/cli-transport/__tests__/rate-limit-probe.test.ts
Test Suites: 2 passed, 2 total
Tests:       95 passed, 95 total
Snapshots:   0 total
Time:        4.159 s, estimated 7 s
Ran all test suites matching /src\/app\/services\/cli-transport\/__tests__\/rate-limit-probe.test.ts|src\/app\/__tests__\/cli-transport-rate-limit.test.ts/i.
```

指定用例确实在本轮执行并通过，原文为：

```text
✓ 真实历史重放：前置探针墙钟 timeout 不得继承旧配额失败，仍顺延且零业务 spawn (2 ms)
```

因此本轮结果为 **0 失败、95/95 通过**，未使用历史报告替代本轮结果，未跳过测试或放宽断言。Jest 另输出 worker 未优雅退出而被强制退出的提示；本轮命令仍以退出码 `0` 完成，以上通过汇总与指定用例结果均为本轮真实输出。

## 生产零改动结论

本任务仅新增 `reports/weak-model/g2-release-acceptance-pr263.md`。未修改生产代码、测试或配置，未操作 owner dev 实例，未执行 push、PR 或 merge。
