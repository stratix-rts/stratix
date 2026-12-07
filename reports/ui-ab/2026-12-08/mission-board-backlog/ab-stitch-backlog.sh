#!/bin/bash
# mission_1796649463041_3（任务看板「待办（编组任务）」区）A/B 拼图：
#   A = master 91d6e94d（vite 7741，游离检出 stratix-ab-board-backlog-base）、B = autopilot/mission-board-backlog-final（vite 7742）。
# 同一份数据：夹具 7761（ab-backlog-fixture.mjs，模板 = 专用实例 7724 的一份只读快照；场景 real / empty / edge）。
# 用法：ab-stitch-backlog.sh <capture 目录>（先 SIDES=a-master:7741,b-candidate:7742 SCENARIOS=real,empty,edge OUT=<目录> node ab-capture-backlog.mjs）
set -e
S="python3 /home/hotjp/Work/stratix-docs/scripts/ab-stitch.py"
C="$1"; cd "$C"
A="A · master 91d6e94d"; B="B · 看板待办区"
for lens in real-full-1400x900 real-full-640x1200 edge-full-1400x900 edge-full-640x1200 empty-full-1400x900; do
  $S a-master-$lens.png b-candidate-$lens.png AB-$lens.png "$A · $lens" "$B · $lens"
done
$S a-master-real-slot-1400x2000.png b-candidate-real-slot-1400x2000.png AB-slot-real-1400x2000.png "$A · 看板槽位（真实数据）" "$B · 看板槽位（待办区默认态）"
$S a-master-empty-slot-1400x2000.png b-candidate-empty-slot-1400x2000.png AB-slot-empty-1400x2000.png "$A · 空态" "$B · 空态（待办 0）"
$S a-master-real-board-x2.png b-candidate-real-backlog-x2.png AB-backlog-x2.png "$A · 整板 2x" "$B · 待办区 2x（真实数据）"
$S b-candidate-real-backlog-x2.png b-candidate-edge-backlog-x2.png B-backlog-real-vs-edge-x2.png "B · 真实数据 2x" "B · 压测 2x（草稿 / 被阻断 / 长标题）"
