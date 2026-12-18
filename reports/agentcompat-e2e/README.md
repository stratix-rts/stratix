# agentcompat-e2e 汇总索引

> 生成：2026-12-18T21:29:30.059Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读，幂等覆盖）

AGENT-COMPAT §9「真实模型端到端运行、流式事件、错误帧和会话恢复」的第一刀：**不派任何真实任务**，只从既有任务运行底账按通道聚合真机样本。

| 通道 | 底账任务数 | 取样数 | 工件 session.log | 外部会话锚 | 报告 | 主要缺口 |
|---|---|---|---|---|---|---|
| claude-code | 354 | 6 | 223 | 182 | [claude-code.md](claude-code.md) | 见通道报告 |
| codex | 2 | 2 | 2 | 1 | [codex.md](codex.md) | 见通道报告 |
| dsh | 225 | 6 | 59 | 195 | [dsh.md](dsh.md) | 见通道报告 |
| kimi | 162 | 6 | 107 | 128 | [kimi.md](kimi.md) | 见通道报告 |
| minimax | 65 | 6 | 17 | 52 | [minimax.md](minimax.md) | 见通道报告 |
| openclaw | 270 | 6 | 172 | 84 | [openclaw.md](openclaw.md) | 见通道报告 |
| opencode | 0 | 0 | 0 | 0 | [opencode.md](opencode.md) | 无底账样本；无会话锚 |
| qwen | 0 | 0 | 0 | 0 | [qwen.md](qwen.md) | 无底账样本；无会话锚 |

另有 117 条任务的角色 id 在 characters / character_id_map 都解析不出 kind（含池任务 `pool:unclaimed`），**不硬归通道**，不在上表。

## 口径与红线

- 底账：`stratix.db.sqlite`（sqlite `mode=ro` 只读连接）+ `task-artifacts/<任务号>/session.log`（只读文件）。
- 通道归属：`character_tasks.character_id → characters.kind`，旧 id 经 `character_id_map` 镜像；解析不出的一律不归。
- 本刀不派真实任务、不做嵌套派单、不写库、不拉起任何进程；重复执行幂等覆盖同目录。
- 上游 CLI 原始流式事件的真机形状仍以 `reports/agent-compat/task-217-01/`（claude / kimi / mcode / openclaw 探测）与 `src/app/services/cli-transport/adapters/__fixtures__/` 为准；底账侧是 Stratix 归一后的事件镜像，报告里两者分开标注。
- 无样本的通道如实写「无底账样本」，不编造。
