# 父会话真机实测证据 · 角色级模型绑定落库（mission_1796737326195_6）

- 实例：自动驾驶专用服务，master `1363a9c327f4ebcf98b3230a9c189a7f014916f3`（含 #168：S1 `635bc279` + S2 `601396a5`）。两次重启都用 `scripts/stratix-autopilot-restart.sh 1363a9c3…`，重启前确认在途任务 0、53317 无局域网客户端；重启前已用 sqlite backup API 备份库（`stratix-autopilot-data/backups/stratix-pre-v18-20261209-015054.sqlite`，integrity ok，schema_version 最高 17）。
- 取证脚本：`~/.openclaw/workspace/tmp/verify-model-persist.sh read|bind`（查库走 `file:…?mode=ro`，只读；写只经 MCP `stratix_character_edit`）。

## ① 重启前（旧实例 master 1196bb9c，schema v17）
```
## [pre-restart] 2026-12-08T17:45:23Z
schema_version [(0, 1796382362424), (17, 1796382362437)]
characters columns: [..., 'instance_id', 'role_id']   # 没有 model 列
model column: []
character_1796736698917_1 ERR no such column: model
snapshot[character_1796736698917_1]: <no model key>   # 负暄 00:58 重绑过，快照里没有
```

## ② 第一次重启后（新实例，schema 迁移到 v18；这是修复上线后的第一次开机）
```
## [after-restart-1] 2026-12-08T18:14:37Z
health.commit=1363a9c327f4ebcf98b3230a9c189a7f014916f3
schema_version [(0, 1796382362424), (17, 1796382362437), (18, 1796753671326)]
model column: [('model', 'TEXT')]
character_1796736698917_1 [('character_1796736698917_1', '负暄', None)]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```
（负暄在 00:58 被重绑过一次，但那次绑定活在**旧实例**的内存里 —— 这次开机是旧行为的最后一次：绑定没带过来。下面的绑定才是新实例上的。）

## ③ 经 MCP 绑定 / 改绑 / 解绑（负暄 ← newapi/qwen4-35b-a3b；问初 ← newapi/glm-5.4 再解绑）
```
## bind 2026-12-08T18:14:41Z
负暄 bind: {"character_id": "character_1796736698917_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796736698917_1", "name": "负暄", "persona": "你是负暄，Stratix 的基础活 worker（OpenCl
问初 bind: {"character_id": "character_1796696204478_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796696204478_1", "name": "问初", "persona": "角色定位：问初，需求守门人。使命：守住「原始需求」这道门——开
问初 unbind: {"character_id": "character_1796696204478_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796696204478_1", "name": "问初", "persona": "角色定位：问初，需求守门人。使命：守住「原始需求」这道门—
```

绑定后**立刻**查库（同一秒内）
```
## [after-bind] 2026-12-08T18:14:41Z
character_1796736698917_1 [('character_1796736698917_1', '负暄', None)]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```

解绑后**立刻**查库（同一秒内）
```
## [after-unbind] 2026-12-08T18:14:41Z
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', 'newapi/glm-5.4')]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```

静置 3 秒后再查
```
## [after-settle]
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
snapshot[character_1796696204478_1]: <no model key>
```

读数解释：命令返回的同一秒内查库看到的还是旧值，约 1–3 秒后才是新值 —— 这是既有的「写穿落库有约 105ms 以上滞后」（板上 P2 `mission_1796725720792_5`，PR #150 验收遗留），不是本单引入；本单验收的是「绑定 / 解绑最终落库」与「重启后还在」。

## ④ 第二次重启后（同一提交 1363a9c3）
```
## [after-restart-2] 2026-12-08T18:15:26Z
health.commit=1363a9c327f4ebcf98b3230a9c189a7f014916f3
schema tables: ['schema_version']
schema_version [(0, 1796382362424), (17, 1796382362437), (18, 1796753671326)]
characters columns: ['id', 'name', 'kind', 'persona', 'level', 'exp', 'appearance', 'body_type', 'skin_id', 'external_session_id', 'context_enabled', 'created_at', 'updated_at', 'instance_id', 'role_id', 'model']
model column: [('model', 'TEXT')]
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
snapshot[character_1796696204478_1]: <no model key>
```

## ⑤ 重启后派给负暄的探针任务：模型绑定真的随 spawn 生效
```
task task_1796753736884_1 status completed
workspace.path None
branch autopilot/probe-workspace-and-model head None
```
worker 报告原文（`reports/weak-model/probe-workspace-and-model.md`，提交 `50924661`）里「模型标识」一节：
```
## 3. 模型标识

取自本回合运行时上下文的 Current model identity 行：

```
newapi/qwen4-35b-a3b
```

## 说明

- 本单为只读探针：未改任何源码/测试/其它文档，唯一写入是本报告文件。
- 未运行 jest / typecheck（派单注明不需要）。
- 无偏差项。
```

说明：`openclaw` CLI 会改写进程标题（`ps` 与 /proc/<pid>/cmdline 都只剩 `openclaw`），spawn 命令行里的 `--model` 在进程侧读不到；这里的证据是 worker 在**该次运行**的运行时上下文里读到的 Current model identity = `newapi/qwen4-35b-a3b`，而本机 OpenClaw 网关的默认模型是 `newapi/glm-5.4` —— 不带模型覆盖不可能得到这个值。

## ⑥ 补证（父会话，收尾任务 task_1796753967706_6 的报告指出两处真机未验证之后）

**②b 改绑**（已有绑定换成另一个模型，再换回来；每次静置 3 秒后查）：
```
## rebind 2026-12-08T18:30:52Z
负暄 rebind→glm-5.4: ['model']
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/glm-5.4')]
snapshot[character_1796736698917_1]: newapi/glm-5.4
负暄 rebind→qwen4: ['model']
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
```

**③c spawn 真带了模型**（网关侧的独立证据，不靠 worker 自报）：只读查 OpenClaw 网关的会话库 `/home/hotjp/.openclaw/agents/main/agent/openclaw-agent.sqlite` 的 `session_nodes.entry_json`：
```
12-09 02:18:19 | created 02:15:38 | agent:main:explicit:9c11e062-5308-47a3-bcf1-0d2733205609 | models ['qwen4-35b-a3b'] | providers ['newapi']   ← 探针 task_1796753736884_1（02:15:36 开工，负暄）
12-09 02:27:54 | created 02:16:19 | agent:main:explicit:2040f397-1cac-45b7-9544-cc8b2fa110eb | models ['glm-5.4'] | providers ['newapi']          ← 同一时段别的 openclaw 角色（砌墨）
12-09 01:45:36 | created 01:32:15 | agent:main:explicit:074e39a0-2e55-4423-ae0d-87a46e90e0a3 | models ['glm-5.4'] | providers ['newapi']          ← 更早的 openclaw 角色
```
只有绑了模型的那一条会话记录的是 `qwen4-35b-a3b`，其余都是网关默认的 `glm-5.4`。
