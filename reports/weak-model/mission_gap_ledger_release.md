# 发版验证（mission_1796653799589_22 · 缺口账本 · master 8368f739）
- 专用实例 /health 的 commit 已由父会话核对为 8368f739（task-engine fresh）；三片都在线上：K1 存储（PR #139，<dataDir>/gap-ledger.jsonl 只追加）、K2 MCP 拒绝口 + 副驾摘要 gap_ledger 段（PR #140）、K3 界面命令拒绝口（PR #141：core 的 mission / task 管理器每条拒绝路径上报结构化事实，组合根映射成账本码记 surface = hud）。
- 真机证据（父会话在 7724 上经 world-sync 命令面实测，11 项全过；探针 stratix-autopilot-data/release-verification/ws-live-hud-rejection.mjs，证据 post-release-8368f739-hud-rejections/live-hud-rejection.json）：不存在的编组任务点确认 ⇒ hud|mission.confirm|mission_not_found|mission_id；对 running 的编组任务点确认 ⇒ hud|mission.confirm|illegal-transition|mission_id；给不在档的角色派任务 ⇒ hud|task.assign|unknown_character|character_id —— 三条都写进账本并在 stratix_copilot_status 的 Top N 读回。
- 脱敏与零副作用：样例只带目标 id（mission_id / character_id），指令正文不进账本；事件带拒绝发生时的活跃实例 wsp_sandbox；被拒的确认不改编组任务相位（仍 running），被拒的派单没有建出任务。
- 代码质量：全量 jest 514 套（513 过 / 1 跳过）8400 条（8381 过 / 19 跳过）0 失败；typecheck 三过；组合根接线有专门用例（createStratixService / bootStratixService 两跳，变异 M9 / M10 都被杀）；聚合用例写死 at 后连跑 15 次 0 红。
- 账本上线第一天抓到的真缺口：unknown_tool stratix_mission_assign（agent 在找一个不存在的工具，归对等缺口伞单 mission_1796679285548_11）。
- 实现与评审：reports/weak-model/mission_gap_ledger_k1.md、mission_gap_ledger_k2.md、mission_gap_ledger_k3.md、mission_gap_ledger_k3_r3.md；设计与复盘节奏 docs/GAP-LEDGER.md。
