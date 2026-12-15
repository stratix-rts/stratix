# 派单脚本 wait/result 键名驼峰修复 · 交付报告

任务号：task_1797368994516_1（SPEC：mission_1797368886086_1，警觉 P2）
执行者：试锋（Lv.8 · dsh 通道）

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797368994516_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797368994516_1
```

独立 worktree，未 push / 未开 PR / 未 merge / 未 commit（快照交付，遵守通道纪律）。

## 自报模型与通道（WEAK-MODEL-EVAL 口径）

- 实际模型名：**glm-5.3-flash**
- 通道：**dsh**（端点经 new-api）

## 是否收到过 steer 指令

**收到过，共 1 条**：来自 `external:xunji` 的追加指令，要求交付报告自报实际模型名与通道
（WEAK-MODEL-EVAL 口径）并写明是否收到过 steer；该条无改向内容，与本单原 SPEC 兼容，
已照办。除此之外未收到其它 steer。

## 改动清单（3 文件 · 9 处 · 9 insertions / 9 deletions）

### 1. `scripts/stratix-dispatch.py`（5 处 snake_case 键 → 驼峰）

| 位置 | 工具/段 | 改动 |
|---|---|---|
| ~1030 | `wait_until_terminal` → `stratix_task_wait` 请求键 | `task_id` → `taskId` |
| ~1073 | `run_result`（非 wait 路径）→ `stratix_task_result` 请求键 | `task_id` → `taskId` |
| ~1092 | `run_result` 超时回执 payload 键 | `task_id` → `taskId` |
| ~1106 | `run_result`（wait 路径终态后）→ `stratix_task_result` 请求键 | `task_id` → `taskId` |
| ~1397 | `assign --wait` 尾段 → `stratix_task_result` 请求键 | `task_id` → `taskId` |

说明：SPEC 点名的「约 1073 行」一处实为同字面键在两处（1073/1106）+ assign --wait 尾段（1397）
共三处 `stratix_task_result` 调用；超时回执 payload（1092）按 SPEC 单列。合计与运行侧野生补丁的
`task_id` 类改动一一对应（见下方边界节）。纯键名替换，逻辑零改动。

### 2. `src/stratix-gateway/mcp/tools/task.ts`（只改 stratix_task_steer 文案字符串，2 处）

- `STEER_ARGUMENT_CONTRACT`：`必填 task_id、by` → `必填 taskId、by`（这段经 `spec.argumentContract`
  透传进 invalid_arguments 的 hint，**不经方言层改写**——hint 与 schema 自相矛盾的机制根源就在这）。
- tools/list `description` 第 2 行：`必填 task_id、by` → `必填 taskId、by`。

未动任何逻辑、schema 定义、校验行为（`required: ['task_id', 'by']` 等内部键原样保留——
方言层 `camelizeNode` 在注册时把它们转成对外的 `taskId` 广播，实现内部读法不变）。

**方言层传播链备注（读码发现，如实记录）**：`description` 在对外广播时本就会被
`src/stratix-gateway/mcp/dialect.ts` 的 `rewriteDescriptionTokens` 自动把词表内的 `task_id`
改写成 `taskId`；因此本单文案修复**不改变 tools/list 对外广播的字节**，修的是内部裸 spec
与 invalid_arguments hint（hint 拼接发生在 schema 门 `assertToolInputMatchesSchema`，
该门包在 `withDialect` 外层，错误文案不再过方言改写）的自相矛盾。

### 3. `src/stratix-gateway/mcp/__tests__/task.test.ts`（2 处断言字面同步 · 范围申报）

铁条原文是「只许改上述两个文件」，但 SPEC 门禁同时要求「受影响的 gateway 测试套件全绿」。
`__tests__/task.test.ts` 有两处对源串的**逐字断言**（`toContain('必填 task_id、by')`，
行 3109 / 3143），改文案必挂。处置：断言字面与源串同步改为 `必填 taskId、by`——
不删、不 skip、不放宽（仍是 `toContain`，钉力等强），是文案变更的最小必要伴随改动。
除此未动任何测试。

## 未搬的野生补丁部分（越权内容，如实申报）

运行侧检出 `/home/hotjp/Work/stratix-autopilot` 的未提交补丁与 master 全量 diff 共 **11 处**，
其中 5 处是本单的 `task_id` 类；**另外 6 处属 assign 主链键名漂移，超出本单授权（铁条：不改
assign 主链行为），一律未搬**：

- 1272 `mission_id` → `missionId`（assign 回执键）
- 1330 `workspace` 内 `base_ref` → `baseRef`
- 1350 `timeout_ms` → `timeoutMs`
- 1355 `idle_timeout_ms` → `idleTimeoutMs`
- 1357 `max_output_events` → `maxOutputEvents`
- 1365 `mission_id` → `missionId`（请求键）

读码旁证：方言层 `translate` 递归转译嵌套对象（workspace 等），assign 主链现状能走通
（近期任务均经它派成）；但 1350 `timeout_ms` 直发顶层、且 schema 广播为 `timeoutMs` 的组合
疑似同类漂移。**本单不扩面自修，仅在此如实登记**，建议后续单独立单核处。

## 门禁证据（命令与输出原文）

### ① py_compile 零错

```
$ PYTHONPYCACHEPREFIX=/tmp/pycache-stratix python3 -m py_compile scripts/stratix-dispatch.py && echo "py_compile OK 零错"
py_compile OK 零错
```

### ② result 子命令真跑（读回真实 completed 任务）

```
$ python3 scripts/stratix-dispatch.py result --task-id task_1797364262794_1
```

- stdout（首 8 行原文）：

```json
{
  "taskId": "task_1797364262794_1",
  "characterId": "character_1796624114448_2",
  "instanceId": "wsp_sandbox",
  "driver": "external:xunji",
  "status": "completed",
  "prompt": "# steer回执带投递结局\n\n# SPEC: steer-receipt-outcome（steer 回执带投递结局 + 事件对齐）\n…",
  "pipeline": {
    …
```

- stderr（原文）：

```
# MCP: http://127.0.0.1:7724/mcp
goal_title: steer回执带投递结局
```

- 退出码：`EXIT=0`。
- 证据定位：回信 JSON 第 2 行 `"taskId": "task_1797364262794_1"`、第 6 行 `"status": "completed"`
  ——脚本自动探测到当前 MCP 端口 7724，结构化结果读回成功，`status=completed` 可见。
  驼峰请求键 `taskId` 被运行服务正常受理，无 invalid_arguments。

### ③ gateway 测试套件全绿（因改了 task.ts 文案，门禁触发）

```
$ npx jest src/stratix-gateway/mcp/__tests__ --maxWorkers=1 --silent
Test Suites: 58 passed, 58 total
Tests:       1011 passed, 1011 total
Snapshots:   0 total
Time:        19.707 s
===EXIT=0===
```

（`--maxWorkers=1` 遵守本机 CPU 纪律；含 argumentContract 三场景逐字断言、
description 同口径断言在内的 steer 相关用例全过。）

### ④ --wait 全路径

按 SPEC 由父会话在合并后用下一单真跑验证，不在本 worker 门禁内（避免自派单递归）。

## 服务端坑检查

真跑未发现服务端新坑：驼峰键被运行服务（127.0.0.1:7724）正常受理并返回完整结构化结果，
「真跑发现坑即停手」条款未触发。
