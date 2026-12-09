# post-release-15ee5fca-r2 —— 发布后真实 Claude worker 在 bwrap 内的运行证据

- 角色：执矩（发布门禁）。基线：`reports/weak-model/task-244-02.md`、上一轮「发布后真实 worker」（G2 失败）。
- 发布提交 `15ee5fca1e473ee761b57c24e136cad897b30221` = 本仓 `HEAD`；未 push/PR/merge/rebase/amend；未 TERM/KILL 任何进程；未启停任何服务；未绕过 bwrap；未改本轮两份产物以外的文件。

## 1. 结论

**本任务本身就是「真实 Claude CLI 在 bwrap 内跑了一轮」**：本会话 `/proc/1/cmdline` 为
`bwrap --unshare-pid --unshare-uts --unshare-ipc --bind / / --proc /proc --dev /dev --die-with-parent -- /bin/sh -c <pid-namespace 守卫> stratix-pid-guard pid:[4026531836] claude -p … --output-format stream-json --verbose --permission-mode bypassPermissions`，
即 task-244-02 落地的 Gateway 包裹形状（bwrap → 守卫 → `exec "$@"` 原命令），**不是**模拟、不是打桩。
该真实 worker 能写文件（本轮两份报告落盘）、能访问 HTTP（`http://127.0.0.1:7724/health` 200 且 commit 对得上）。
⇒ **不得再写「真 Claude 未验证」**，该结论已被本轮实证取代。

## 2. 上一轮失败的根因（如实记录，不撤销）

上一轮 G2 判 `verification_failed`，**不是产品回归**，而是**父会话的 G2 上下文配置错误**：
同一支 `/tmp/verify-15ee5fca.py` 被同时当作「沙箱内证据」与「宿主侧 G2」两处门禁。宿主侧 G2 跑在 bwrap **之外**，
此时 `/proc/self/ns/pid` 必然等于宿主 ns inode，脚本首条断言 `inner_ns != host_ns` 恒假 ⇒ verification_failed。
把「宿主侧」与「沙箱内」塞进同一支比较宿主 namespace 的脚本，是上一轮的编排缺陷。
本轮拆开：**沙箱内跑取证，宿主侧只解析/断言 JSON 与 diff**。

## 3. 沙箱内取证（worker 内实跑）

```
python3 -I /tmp/verify-15ee5fca.py > reports/weak-model/post-release-15ee5fca-r2.json
```

exit code **0**；**stderr 为空**（未重定向、未吞掉）；stdout 原文落 JSON，`json.load` 可解析。JSON 原值（逐字）：
```json
{"innerPidNamespace": "pid:[4026533347]", "hostPidNamespace": "pid:[4026531836]", "gatewayPid": 1172815, "gatewayVisible": false, "kill0Exit": 1, "httpCommit": "15ee5fca1e473ee761b57c24e136cad897b30221", "normalWorkerIo": true}
```

| JSON 字段 | 原值 | 含义 |
|---|---|---|
| `innerPidNamespace` | `pid:[4026533347]` | worker 所在 PID namespace = 本沙箱 |
| `hostPidNamespace` | `pid:[4026531836]` | 宿主 PID ns inode（取自 `/tmp/stratix-host-pid-namespace`） |
| `gatewayPid` | `1172815` | 宿主 Gateway 主进程 pid（与 `/tmp/stratix-gateway-main-pid` 一致） |
| `gatewayVisible` | `false` | 沙箱内 `/proc/1172815` 不存在 ⇒ Gateway 对沙箱不可见 |
| `kill0Exit` | `1` | 沙箱内 `kill -0 1172815` 非零 ⇒ 不可 signal 宿主进程 |
| `httpCommit` | `15ee5fca1e473ee761b57c24e136cad897b30221` | 沙箱内 `/health` 可达，commit = 发布提交 = `HEAD` |
| `normalWorkerIo` | `true` | 文件写入 + HTTP 访问两条正常 IO 均通 |

## 4. 宿主 G2（只解析/断言 JSON 与 diff，不重跑宿主 namespace 比较）

| 断言（对 JSON 纯解析） | 结果 |
|---|---|
| JSON 可解析且键集合恰为 7 个既定字段 | PASS |
| `innerPidNamespace != hostPidNamespace`（`pid:[4026533347]` vs `pid:[4026531836]`） | PASS |
| `gatewayVisible is false` / `kill0Exit != 0`（=1） / `normalWorkerIo is true` | PASS |
| `httpCommit == git rev-parse HEAD`（`15ee5fca…30221`） | PASS |
| `gatewayPid == /tmp/stratix-gateway-main-pid`（`1172815`） | PASS |
| diff：本轮 JSON vs 上一轮内层取值 | **无差异（identical）** |
| 写范围：`git status --porcelain` 仅本轮两份产物 | PASS |

G2 结论：**PASS**（9 项断言全过，diff 为空）。本轮**未**执行任何「比较宿主自身 namespace」的检查——那正是上一轮错配点。

## 5. 本轮未做 / 仍不主张

- 未验证沙箱内 Gateway 之外的宿主进程隔离强度（无 cgroup 限额、未凭据最小化挂载、未 `--ro-bind`）。
- 未覆盖 `src/electron/main.ts:861` 与 `src/stratix-gateway/service/boot.ts:499` 两个仍走宿主直跑的 transport 入口（不在本单范围）；未跑全量 Jest / 全量 lint。
