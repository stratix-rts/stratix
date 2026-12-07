#!/bin/bash
# wave-2 A/B 拼图：A = master（7731）、B = 候选（7732）。整屏镜头 + 顶栏品牌位裁片（放大）+ 单位徽标裁片。
set -e
S="python3 /home/hotjp/Work/stratix-docs/scripts/ab-stitch.py"
C="$1"; cd "$C"
for lens in overview-few-1440x900 overview-many-1440x900; do
  $S a-master-$lens.png b-candidate-$lens.png AB-$lens.png "A · master 0ebe9554 · $lens" "B · 候选 · $lens"
done
$S a-master-overview-few-640x1200.png b-candidate-overview-few-640x1200.png AB-overview-few-640x1200.png "A · master · 总览 640" "B · 候选 · 总览 640"
# 战场态整屏（@2x 原图 2880×1800）先缩到 1440×900 再拼
convert "a-master-battlefield-1440x900@2x.png"  -resize 1440x900 /tmp/ab-m4w2/bf-a.png
convert "b-candidate-battlefield-1440x900@2x.png" -resize 1440x900 /tmp/ab-m4w2/bf-b.png
$S /tmp/ab-m4w2/bf-a.png /tmp/ab-m4w2/bf-b.png AB-battlefield-1440x900.png "A · master · 战场态（单位有待办）" "B · 候选 · 战场态（单位有待办）"
# 顶栏品牌位：总览态（点过一次品牌位之后的那一帧）与战场态，裁左上角放大 3 倍
convert a-master-overview-few-1440x900.png    -crop 420x44+0+0 +repage -filter point -resize 300% /tmp/ab-m4w2/brand-a-ov.png
convert b-candidate-overview-few-1440x900.png -crop 420x44+0+0 +repage -filter point -resize 300% /tmp/ab-m4w2/brand-b-ov.png
$S /tmp/ab-m4w2/brand-a-ov.png /tmp/ab-m4w2/brand-b-ov.png AB-brand-overview-x3.png "A · master · 总览态顶栏左上" "B · 候选 · 总览态顶栏左上（返回战场）"
convert "a-master-battlefield-1440x900@2x.png"    -crop 840x88+0+0 +repage -filter point -resize 150% /tmp/ab-m4w2/brand-a-bf.png
convert "b-candidate-battlefield-1440x900@2x.png" -crop 840x88+0+0 +repage -filter point -resize 150% /tmp/ab-m4w2/brand-b-bf.png
$S /tmp/ab-m4w2/brand-a-bf.png /tmp/ab-m4w2/brand-b-bf.png AB-brand-battlefield-x3.png "A · master · 战场态顶栏左上" "B · 候选 · 战场态顶栏左上（返回全局）"
convert a-master-overview-few-640x1200.png    -crop 400x60+0+0 +repage -filter point -resize 300% /tmp/ab-m4w2/brand-a-n.png
convert b-candidate-overview-few-640x1200.png -crop 400x60+0+0 +repage -filter point -resize 300% /tmp/ab-m4w2/brand-b-n.png
$S /tmp/ab-m4w2/brand-a-n.png /tmp/ab-m4w2/brand-b-n.png AB-brand-overview-640-x3.png "A · master · 640 总览态顶栏" "B · 候选 · 640 总览态顶栏"
# 单位徽标 ×3 镜头裁片（同一单位、同一镜头）
for i in 0 1 2; do
  a=$(ls a-master-badge-$i-none-zoom3.png); b=$(ls b-candidate-badge-$i-*-zoom3.png)
  convert "$a" -filter point -resize 200% /tmp/ab-m4w2/badge-a-$i.png; convert "$b" -filter point -resize 200% /tmp/ab-m4w2/badge-b-$i.png
  $S /tmp/ab-m4w2/badge-a-$i.png /tmp/ab-m4w2/badge-b-$i.png AB-badge-$i-x6.png "A · master · 无徽标" "B · 候选 · 单位右下待办徽标"
done
convert a-master-badge-group-zoom3.png    -filter point -resize 150% /tmp/ab-m4w2/grp-a.png
convert b-candidate-badge-group-zoom3.png -filter point -resize 150% /tmp/ab-m4w2/grp-b.png
$S /tmp/ab-m4w2/grp-a.png /tmp/ab-m4w2/grp-b.png AB-badge-group-x6.png "A · master · 四个单位（无徽标）" "B · 候选 · 四个单位（3 个有排队，1 个没有）"
