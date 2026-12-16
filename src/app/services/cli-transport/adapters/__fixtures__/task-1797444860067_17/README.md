# task-1797444860067_17 fixtures（Agent 兼容基线第一刀）

任务号 task_1797444860067_17（AGENT-COMPAT §8 P0-2：fixture 驱动的契约测试）。

| 文件 | 出处 | 用途 |
| --- | --- | --- |
| `claude-code-2.1.348-exec-turn.jsonl` | 按 2.1.348 既有实测形状（`claude-stream-json-2.1.337-glm-5.3-flash.jsonl` 的事件合同）逐字对齐的 2.1.348 合成样例 | claude 版本契约：system/init（带 claude_code_version）→ assistant 文本 → result 信封 |
| `codex-0.178.0-exec-turn.jsonl` | 按 codex 0.178.0 rollout v2 合同逐字对齐的合成样例 | codex 版本契约：thread.started → item.started → item.completed（agent_message）→ item.completed（command_execution）→ turn.completed |
| `codex-0.178.0-legacy-msg.jsonl` | 旧 `msg.*` 信封合同（codex 双代兼容的旧一代） | 旧代样例：session_configured → agent_message → exec_command_end |
| `opencode-2.5.1-run-events.jsonl` | 按 opencode 2.5.1 两家族事件信封合同逐字对齐的合成样例 | opencode 版本契约：扁平 `sessionID` + 错误信封 + SDK `properties.part` 载荷 |
| `kimi-2.10.1-stream-json.jsonl` | 按 2.9.0 实测 stream-json 合同（`kimi-stream-json-2.9.0.jsonl`）逐字对齐的 2.10.1 样例 | kimi 当前声明版本的版本契约：meta(version/session.resume_hint) → assistant 正文 |
| `minimax-mcode-0.8.3-exec-turn.jsonl` | 按 mcode 0.8.3 exec dist 取证信封合同（真机事故 task_1797038335850_21）逐字对齐的样例 | minimax 版本契约：session.started → item.completed(agent_message) → turn.completed |
| `minimax-mcode-0.8.3-exec-quota-stderr.txt` | task_260 真机事故文案形状（与 `task-217-01/mcode-exec-nocredentials-0.8.3.txt` 同前缀合同） | minimax stderr 契约：`mcode exec failed:` 配额文案 → error{rate_limited} |
| `openclaw-2026.12.1-agent-result.json` | 2026.10.25 gateway 真机信封（task_055 实测，openclaw 2026.4.2 形状；本仓内嵌样例首次 lift 成仓内 fixture） | openclaw 整篇 JSON 信封契约：result.payloads[].text + result.meta.agentMeta.sessionId |
