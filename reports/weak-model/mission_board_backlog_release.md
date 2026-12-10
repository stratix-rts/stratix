# 发版验证（mission_1796649463041_3 · 任务看板「待办（编组任务）」区 · master b101bcfe）
- 专用实例 /health 的 commit 已由父会话核对为 b101bcfe（task-engine fresh）；K1–K6（默认折叠的待办区 + 与四列分层 + 确认 / 撤掉 / 展开全部 + 列标题单行化 + 被阻断行禁用态）都在线上（PR #135）。
- 真机证据（父会话在 7723 上用全新浏览器上下文实测，17 项全过、0 页面错误）：默认态待办区折叠（open=false）、标题行计数 = 线上快照的 55 条 pending + draft、四列上方有「角色任务」标题；点标题行展开后首行优先级 = 待办最高优先级、行按 P0→P3 不降序、「展开全部（55）」在滚动盒下方的底栏、横向零溢出；点「展开全部」后行数 = 计数；可收起再展开；探针只读、绝不点「确认」「撤掉」（stratix-autopilot-data/release-verification/post-release-b101bcfe-live-backlog/live-probe-backlog-k4.json）。
- 强模型看图（MiniMax-M4 七批）：第一轮判不合并 ⇒ 两轮返修（K4 默认折叠 / K5 列标题单行化 / K6 禁用态）⇒ 最终批：被阻断行通过、空态通过、点开态可改（非阻塞）、阻塞无；默认态在 K5 批已判通过。
- 实现与评审：reports/weak-model/mission_board_backlog_k1.md、k2.md、k3.md、k4.md、k5.md、k6.md；reports/ui-ab/2026-12-08/mission-board-backlog/verdict.md
