# 发版验证（mission_1796653799590_25 · 项目级上下文文件 context.md · master 15dfe199）
- 专用实例 /health 的 commit 已由父会话核对为 15dfe199（task-engine fresh）；C1（context.md 存储 + MCP 三件工具 stratix_context_get / append / compact + 错误码 context_capacity_exceeded，PR #138）在线上，工具面 31 件。
- 真机证据（父会话在 7724 上经 /mcp 实测，12 项全过）：stratix_context_get 读回全文与长度（新实例 exists=false / remaining=2000）；stratix_context_append 追加一行后读回 length=133、line_count=1；空行与非法来源标记各被拒 invalid_arguments；追加后再读全文不超上限、剩余码点自洽。
- 缺口账本（同一发版，PR #139 / #140）顺带实测：副驾摘要 gap_ledger=available；三种被拒的 MCP 调用（mission_not_found / illegal_transition / 未知工具 -32602）全部入账并在 Top N 读回，样例只带白名单字段，被拒的 confirm 零副作用。
- 重启后仍在：单测覆盖（同一个 dataDir 换一份 store 实例读回同样内容）；下一次换版重启后父会话再读一次核对。
- 实现与评审：reports/weak-model/mission_context_c1.md；规范 docs/MCP-SPEC.md §2.23–§2.25；探针 stratix-autopilot-data/release-verification/mcp-live-context-ledger.py，证据 post-release-15dfe199-context-ledger/live-mcp.json。
