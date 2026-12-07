#!/bin/bash
# mission_1796649463041_3 K4（待办区默认折叠 + 分层 + 被阻断行行级标识）A/B 拼图：
#   A = master 91d6e94d（vite 7741，游离检出 stratix-ab-board-backlog-base）、B = autopilot/mission-board-backlog-final + K4（vite 7742）。
# 同一份数据：夹具 7761（ab-backlog-fixture.mjs）。截图先跑 ab-capture-backlog-k4.mjs（OUT=<capture 目录>）。
# 用法：ab-stitch-backlog-k4.sh <capture 目录>
set -e
S="python3 /home/hotjp/Work/stratix-docs/scripts/ab-stitch.py"
C="$1"; cd "$C"
A="A · master 91d6e94d"
Bc="B · 候选（默认折叠）"
Bo="B · 候选（点开待办区后）"
$S a-master-real-full-1400x900.png b-candidate-real-full-1400x900.png AB-k4-real-full-1400x900.png "$A · 1400×900 真实数据" "$Bc · 1400×900"
$S a-master-real-top-x2.png b-candidate-real-top-closed-x2.png AB-k4-real-top-x2.png "$A · 板顶 2x" "$Bc · 板顶 2x"
$S a-master-real-top-x2.png b-candidate-real-top-open-x2.png AB-k4-real-top-open-x2.png "$A · 板顶 2x" "$Bo · 板顶 2x"
$S b-candidate-real-backlog-open-x2.png b-candidate-edge-backlog-open-x2.png B-k4-real-vs-edge-open-x2.png "$Bo · 待办区 2x（真实数据）" "$Bo · 待办区 2x（压测：草稿 / 被阻断 / 长标题）"
$S a-master-real-full-640x1200.png b-candidate-real-full-640x1200.png AB-k4-real-full-640x1200.png "$A · 640×1200" "$Bc · 640×1200"
$S a-master-real-full-1400x900.png b-candidate-real-full-1400x900-opened.png AB-k4-real-open-full-1400x900.png "$A · 1400×900" "$Bo · 1400×900"
$S a-master-real-full-640x1200.png b-candidate-real-full-640x1200-opened.png AB-k4-real-open-full-640x1200.png "$A · 640×1200" "$Bo · 640×1200"
$S a-master-empty-full-1400x900.png b-candidate-empty-full-1400x900.png AB-k4-empty-full-1400x900.png "$A · 空态 1400×900" "$Bc · 空态 1400×900（待办 0）"
$S a-master-real-top-x2.png b-candidate-empty-top-closed-x2.png AB-k4-empty-top-x2.png "$A · 板顶 2x" "$Bc · 空态板顶 2x（待办 0）"
