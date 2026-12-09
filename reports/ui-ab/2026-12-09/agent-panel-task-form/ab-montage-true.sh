#!/usr/bin/env bash
# 真 A/B 拼图（父会话复核用）：A = origin/master（修前） / B = 候选分支（R1–R6 全部在内），17 个在档角色夹具。
# 输入：ab-run.sh 落下的原图目录（before-* / after-*），两视口。只拼左栏裁图、各接一条 40px 标注条，不改内容。
# 用法：ab-montage-true.sh <原图目录> <输出目录> "<A 侧标注>" "<B 侧标注>"
set -euo pipefail
C="$1"; OUT="$2"; LA="$3"; LB="$4"
mkdir -p "$OUT"
FONT="$(fc-match -f '%{file}' 'Noto Sans CJK SC')"
label() { magick "$1" -strip -gravity north -background '#20242b' -splice 0x40 -fill white -font "$FONT" -pointsize 26 -gravity north -annotate +0+7 "$3" "$2"; }
# 窄屏原图 1280×2172（2x）：行 0 = CSS ≈113（左栏上沿 − 4 裁剪余量）；从原图 y 860 裁到底 = CSS ≈543–1200，小地图与按钮同框。
narrow() { magick "$C/$1-narrow-rail-$3.png" -strip -crop "1280x$(( $(magick identify -format '%h' "$C/$1-narrow-rail-$3.png") - 860 ))+0+860" +repage "$OUT/$1-$3.u.png"; }
for state in form custom; do
  label "$C/before-wide-rail-$state.png" "$OUT/a-wide-$state.p.png" "$LA · 17 个在档角色 · 1440×900 · 同状态"
  label "$C/after-wide-rail-$state.png" "$OUT/b-wide-$state.p.png" "$LB · 17 个在档角色 · 1440×900 · 同状态"
  magick "$OUT/a-wide-$state.p.png" "$OUT/b-wide-$state.p.png" +append "$OUT/ab-true-wide-17chars$([ "$state" = custom ] && echo -custom).png"
  narrow before x "$state"; narrow after x "$state"
  label "$OUT/before-$state.u.png" "$OUT/a-narrow-$state.p.png" "$LA · 17 个在档角色 · 640×1200 · 同状态（裁到视口底）"
  label "$OUT/after-$state.u.png" "$OUT/b-narrow-$state.p.png" "$LB · 17 个在档角色 · 640×1200 · 同状态（裁到视口底）"
  magick "$OUT/a-narrow-$state.p.png" "$OUT/b-narrow-$state.p.png" +append "$OUT/ab-true-narrow-17chars$([ "$state" = custom ] && echo -custom).png"
done
rm -f "$OUT"/*.u.png "$OUT"/a-*.p.png "$OUT"/b-*.p.png
# 仓内只放 256 色版（UI 截图颜色少，体积降到三分之一；与原图逐像素差 < 0.3% RMSE）
for f in "$OUT"/ab-true-*.png; do magick "$f" -strip -colors 256 -define png:compression-level=9 "png8:$f.tmp.png" && mv "$f.tmp.png" "$f"; done
magick identify -format '%f %wx%h %b\n' "$OUT"/ab-true-*.png
