# 父会话真机实测证据 · 限流熔断状态跨服务重启持久化（mission_1796731777735_9）

- 实例：自动驾驶专用服务，master `d91a397cbffe7263f79dda1030f488426cb10783`（含 #172 提交 `88e1f914`）；两次重启都用 `scripts/stratix-autopilot-restart.sh d91a397c…`，重启前在途任务 0。
- 探针：`dispatch-specs/probe-rate-limit.md`（只回一行、不执行命令），派给 claude-code 通道角色验枢（`character_1796573681816_2`）。本机 CC / MiniMax Token Plan 此刻正好到顶（view_image 同报 2056）。

## ① 人为触发一次额度耗尽（探针① `task_1796758151980_1`，03:29:11 派出）
```
03:29:17 probe1=failed   （6 秒内失败；failureCode task_failed）
--- GET /api/rate-limit/channels
```
读数（03:29:17 实测）：claude-code（与 minimax 同组）`status: open`、`cooldownUntil: 1796776154755`（约 5 小时后）、`quotaFailures: 1`、`lastKind: quota_exhausted`、`generation: 1`、`restored: false`。

落盘文件（原子写，`<dataDir>/rate-limit-breaker.json`，03:29 生成，276 字节）：
```json
{
  "version": 1,
  "savedAt": 1796758154755,
  "channels": [
    {
      "key": "claude-code",
      "status": "open",
      "cooldownUntil": 1796776154755,
      "failures": 0,
      "quotaFailures": 1,
      "lastKind": "quota_exhausted",
      "generation": 1
    }
  ]
}
```

## ② 重启服务（同一提交）后
```
--- GET /api/rate-limit/channels
{"key": "claude-code", "kinds": ["claude-code", "minimax"], "status": "open", "cooldownUntil": 1796776154755,
 "remainingMs": 17981988, "failures": 0, "quotaFailures": 1, "lastKind": "quota_exhausted", "generation": 1,
 "restored": true}
--- journalctl --user -u stratix-autopilot.service
[task-service] 限流配额分组：claude-code+minimax（共用熔断）
[task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 17987 秒
```

## ③ 冷却期内再派给同一通道的角色（探针② `task_1796758181995_1`，03:29:41 派出）
```
03:29:48 probe2=failed   （约 2 秒内失败）
claude procs now: 0      （pgrep -fc '^claude'；零 spawn）
[task-service] claude-code 限流熔断，快速失败：「claude-code / minimax」触发上游限流（429），通道熔断中（剩余约 17972 秒）
[task-service] 熔断快速失败 kind=claude-code 分类=quota_exhausted 剩余=17971925ms 任务=task_1796758181995_1
--- GET /api/rate-limit/channels
[('claude-code', 'open', 17966404, True)]   （key, status, remainingMs, restored）
```

## 对照编组任务验收口径

- 熔断开启 → 落盘 → 重启 → 同一通道仍在冷却、派单零 spawn 被拒：**PASS**（①②③）。
- 接口能看出状态是恢复的还是新建的：**PASS**（① `restored: false`，②③ `restored: true`）。
- 冷却过期后自动可派、落盘缺失 / 损坏时降级为全开：**真机未验证**（要等 5 小时冷却到期或人为破坏文件；只有单测钉住，见 worker 报告 `reports/weak-model/mission_rate_limit_breaker_persist.md`）。
- 备注：两条失败探针的结果信封 `output` 为空，失败原因只在服务日志里（`熔断快速失败 …`）—— 读口看不出「是因为熔断被拒」，与板上 P2 `mission_1796618059911_138`（限流失败的结果信封 failureCode 只给 task_failed）是同一类缺口。
