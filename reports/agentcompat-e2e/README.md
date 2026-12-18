# agentcompat-e2e 汇总索引

> 生成：2026-12-18T22:36:40.867Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读，幂等覆盖）

AGENT-COMPAT §9「真实模型端到端运行、流式事件、错误帧和会话恢复」的第一刀：**不派任何真实任务**，只从既有任务运行底账按通道聚合真机样本。

| 通道 | 底账任务数 | 取样数 | 工件 session.log | 外部会话锚 | 报告 | 主要缺口 |
|---|---|---|---|---|---|---|
| claude-code | 395 | 6 | 260 | 186 | [claude-code.md](claude-code.md) | 见通道报告 |
| codex | 2 | 2 | 2 | 1 | [codex.md](codex.md) | 见通道报告 |
| dsh | 227 | 6 | 60 | 196 | [dsh.md](dsh.md) | 见通道报告 |
| kimi | 224 | 6 | 168 | 128 | [kimi.md](kimi.md) | 见通道报告 |
| minimax | 65 | 6 | 17 | 52 | [minimax.md](minimax.md) | 见通道报告 |
| openclaw | 272 | 6 | 173 | 84 | [openclaw.md](openclaw.md) | 见通道报告 |
| opencode | 0 | 0 | 0 | 0 | [opencode.md](opencode.md) | 无底账样本；无会话锚 |
| qwen | 0 | 0 | 0 | 0 | [qwen.md](qwen.md) | 无底账样本；无会话锚 |

逐 id 归道考据（含每个历史角色 id 的证据链）：[attribution-census.md](attribution-census.md)。

另有 16 条任务的角色 id 在 `characters` / `character_id_map` / 别名表三处都解析不出 kind，**不硬归通道**，不在上表：`char_task_198_live`、`pool:unclaimed`（逐条理由见 attribution-census.md §四）。

## 口径与红线

- 底账：`stratix.db.sqlite`（sqlite `mode=ro` 只读连接）+ `task-artifacts/<任务号>/session.log`（只读文件）。
- 通道归属（解析顺序）：`character_tasks.character_id → characters.kind` → `character_id_map`（旧 id 镜像）→ **`LEGACY_CHARACTER_ALIASES` 别名表**（历史角色 id 的考据兜底，本刀新增，共 13 条，每条在脚本内带证据引用注释）→ **不归**。
- 别名表的存在与条数如实写明：见上一行与 `attribution-census.md` §三；每条别名的证据文件都能在考据报告里指到。
- 解析不出的 id 一律不归（宁缺勿编），进 legacy-unresolved 桶如实计数。
- 本刀不派真实任务、不做嵌套派单、不写库、不拉起任何进程；重复执行幂等覆盖同目录。
- 上游 CLI 原始流式事件的真机形状仍以 `reports/agent-compat/task-217-01/`（claude / kimi / mcode / openclaw 探测）与 `src/app/services/cli-transport/adapters/__fixtures__/` 为准；底账侧是 Stratix 归一后的事件镜像，报告里两者分开标注。
- 无样本的通道如实写「无底账样本」，不编造。
