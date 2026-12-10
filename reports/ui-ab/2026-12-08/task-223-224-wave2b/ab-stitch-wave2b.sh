#!/bin/bash
# wave 2b A/B 拼图：A = master 0ebe9554（7731，wave 2 之前的基线）、B = autopilot/m4-wave2b-final（7733）。
# 用法：ab-stitch-wave2b.sh <capture 目录>（先用 ab-probe-marker / ab-capture-marker / ab-probe-badge 三个探针产出到同一目录）
set -e
S="python3 /home/hotjp/Work/stratix-docs/scripts/ab-stitch.py"
T=/tmp/ab-m4w2; mkdir -p "$T"; C="$1"; cd "$C"
A="A · master 0ebe9554"; B="B · wave 2"
for lens in overview-few-1440x900 overview-many-1440x900 overview-few-640x1200 overview-many-640x1200; do
  $S a-master-$lens.png b-candidate-$lens.png AB-$lens.png "$A · $lens" "$B · $lens"
done
magick "a-master-battlefield-1440x900@2x.png" -resize 1440x900 "$T/bf-a.png"; magick "b-candidate-battlefield-1440x900@2x.png" -resize 1440x900 "$T/bf-b.png"
$S "$T/bf-a.png" "$T/bf-b.png" AB-battlefield-1440x900.png "$A · 战场态" "$B · 战场态"
# 顶栏右段（2x 原图裁 1000x96+1880+0）与左上品牌位（3x）
magick "a-master-battlefield-1440x900@2x.png" -crop 1000x96+1880+0 +repage -filter point -resize 150% "$T/cap-a.png"
magick "b-candidate-battlefield-1440x900@2x.png" -crop 1000x96+1880+0 +repage -filter point -resize 150% "$T/cap-b.png"
$S "$T/cap-a.png" "$T/cap-b.png" AB-capsule-battlefield-x3.png "$A · 顶栏右侧" "$B · 顶栏右侧（只留会话）"
magick a-master-overview-few-1440x900.png -crop 420x44+0+0 +repage -filter point -resize 300% "$T/brand-a.png"
magick b-candidate-overview-few-1440x900.png -crop 420x44+0+0 +repage -filter point -resize 300% "$T/brand-b.png"
$S "$T/brand-a.png" "$T/brand-b.png" AB-brand-overview-x3.png "$A · 总览态顶栏左上" "$B · 总览态顶栏左上"
# 项目标记近景（few：400x560+520+180；many：400x680+520+110）
magick a-master-overview-few-1440x900.png -crop 400x560+520+180 +repage -filter point -resize 200% "$T/mk-a.png"
magick b-candidate-overview-few-1440x900.png -crop 400x560+520+180 +repage -filter point -resize 200% "$T/mk-b.png"
$S "$T/mk-a.png" "$T/mk-b.png" AB-marker-cards-x2.png "$A · 项目标记（3 个项目）" "$B · 项目标记 2.0"
magick a-master-overview-many-1440x900.png -crop 400x680+520+110 +repage -filter point -resize 200% "$T/mkm-a.png"
magick b-candidate-overview-many-1440x900.png -crop 400x680+520+110 +repage -filter point -resize 200% "$T/mkm-b.png"
$S "$T/mkm-a.png" "$T/mkm-b.png" AB-marker-cards-many-x2.png "$A · 7 个项目" "$B · 7 个项目（轻量形态）"
# 单位徽标近景（×3 镜头裁片再放大 2 倍；群像 1.5 倍）
for i in 0 1 2; do
  b=$(ls b-candidate-badge-$i-*-zoom3.png)
  magick "a-master-badge-$i-none-zoom3.png" -filter point -resize 200% "$T/badge-a-$i.png"; magick "$b" -filter point -resize 200% "$T/badge-b-$i.png"
  $S "$T/badge-a-$i.png" "$T/badge-b-$i.png" "AB-badge-$i-x6.png" "$A · 无徽标" "$B · 待办徽标（R3）"
done
magick a-master-badge-group-zoom3.png -filter point -resize 150% "$T/grp-a.png"; magick b-candidate-badge-group-zoom3.png -filter point -resize 150% "$T/grp-b.png"
$S "$T/grp-a.png" "$T/grp-b.png" AB-badge-group-x6.png "$A · 四个单位" "$B · 四个单位（R3）"
