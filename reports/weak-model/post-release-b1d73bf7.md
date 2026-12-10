# 发版后真机验收 · master b1d73bf7 · 经调度真源 --title 派单

## 1. 身份与通道

| 项 | 值 |
|---|---|
| 角色名 | 拾薪 |
| 通道 | claude-code |
| 自身模型标识 | MiniMax-M3.1-Flash |

模型标识来源：运行环境 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`（本次会话运行时透出的模型名）。

## 2. 真实命令取值（原样贴出）

### `git rev-parse HEAD`

```
b1d73bf7a9a7eefdf4c577c86d488c00b4e5191a
```

### `git log --oneline -1`

```
b1d73bf7 Merge pull request #116 from stratix-rts/autopilot/task-254-01-character-model-final
```

### `git log --oneline --merges -8`

```
b1d73bf7 Merge pull request #116 from stratix-rts/autopilot/task-254-01-character-model-final
288d4a80 Merge pull request #115 from stratix-rts/autopilot/task-275-evidence-redaction-final
b3f32bb3 Merge pull request #114 from stratix-rts/autopilot/task-272-prompt-length-ruler-final
39d65573 Merge pull request #113 from stratix-rts/autopilot/task-212-01-onboarding-preference-backend-final
756addc6 Merge pull request #112 from stratix-rts/autopilot/task-271-title-fallout-final
23740e38 Merge pull request #111 from stratix-rts/autopilot/task-268-breaker-stale-429-final
8e190396 Merge pull request #110 from stratix-rts/autopilot/task-269-dispatch-title-final
cccbea36 Merge pull request #109 from stratix-rts/autopilot/task-193-health-monitor-final
```

（#111–#116 六个合并提交均可见。）

### `date -u +"%Y-%m-%dT%H:%M:%SZ"`

```
2026-12-06T23:06:02Z
```

## 3. 三处新能力的只读核对（grep 输出）

### `grep -n "export function resolveCharacterModelBinding" src/core/character/profile.ts`

```
179:export function resolveCharacterModelBinding(
```

### `grep -n "router.get('/onboarding'" src/stratix-gateway/api/routes/preferences.ts`

```
80:  router.get('/onboarding', (_req: Request, res: Response): void => {
```

### `grep -n "codePointLength" src/core/task/manager.ts | head -3`

```
270:    if (codePointLength(prompt) > MAX_TASK_PROMPT_LEN) {
504:function codePointLength(text: string): number {
```

三处均命中：新能力（角色级模型绑定、onboarding 偏好后端、prompt 码点长度尺子）确实存在于 `b1d73bf7` 的代码中。

## 4. 结论

本任务是经调度真源 `stratix-dispatch.py assign --title` 派出的，标题由父会话在结果信封的 `goalTitle` 与任务看板里读回；我不需要自己去读信封。
