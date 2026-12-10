#!/usr/bin/env bash
# task_267 真机 A/B 拼图：左 A（合并前 master 98636d88）| 8px 分隔条 | 右 B（合并重启后 master 58a00815）。
# 同一组镜头同名配对；顶部各加一条 30px 标题条说明左右各是哪一版。只做拼接，不改像素。
set -euo pipefail
cd "$(dirname "$0")"
OUT_DIR="${1:-.}"
mkdir -p "$OUT_DIR"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

header() { # width text file
  magick -size "${1}x30" xc:'#1f2733' -font /usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc -pointsize 17 -fill '#e8eef7' -gravity west -annotate +10+4 "$2" "$3"
}

stitch() { # name a.png b.png labelA labelB
  local name="$1" a="$2" b="$3" la="$4" lb="$5"
  local wa wb ha hb h
  wa=$(magick identify -format %w "$a"); wb=$(magick identify -format %w "$b")
  ha=$(magick identify -format %h "$a"); hb=$(magick identify -format %h "$b")
  h=$(( ha > hb ? ha : hb ))
  header "$wa" "$la" "$TMP/ha.png"
  header "$wb" "$lb" "$TMP/hb.png"
  magick "$TMP/ha.png" -size 8x30 xc:'#f0a030' "$TMP/hb.png" +append "$TMP/head.png"
  magick "$a" -background '#0f131a' -gravity north -extent "${wa}x${h}" "$TMP/ga.png"
  magick "$b" -background '#0f131a' -gravity north -extent "${wb}x${h}" "$TMP/gb.png"
  magick "$TMP/ga.png" -size 8x${h} xc:'#f0a030' "$TMP/gb.png" +append "$TMP/body.png"
  magick "$TMP/head.png" "$TMP/body.png" -depth 8 -append "$OUT_DIR/$name.png"
  magick identify -format "%f %wx%h\n" "$OUT_DIR/$name.png"
}

A="A · master 98636d88 · 改动前"
B="B · master 58a00815 · 改动后"
stitch AB-1-default-slot-1440x900      a-board-default-slot-1440x900.png            b-board-default-slot-1440x900.png            "$A · 默认态" "$B · 默认态"
stitch AB-2-completed-open-slot-1440x900 a-board-completed-open-slot-1440x900.png    b-board-completed-open-slot-1440x900.png    "$A · 已完成展开" "$B · 已完成展开"
stitch AB-3-completed-open-slot-1440x2000 a-board-completed-open-slot-1440x2000.png  b-board-completed-open-slot-1440x2000.png  "$A · 已完成+历史展开" "$B · 已完成+历史展开"
stitch AB-4-old-card-detail-slot-1440x900 a-board-detail-old-completed-slot-1440x900.png b-board-detail-old-completed-slot-1440x900.png "$A · 旧卡 task_1796382571303_1 详情" "$B · 同一张卡"
stitch AB-5-old-card-detail-card        a-board-detail-old-completed-card-1440x900.png b-board-detail-old-completed-card-1440x900.png "$A · 卡片本体" "$B · 卡片本体"
stitch AB-6-failed-open-slot-1440x900   a-board-failed-open-slot-1440x900.png         b-board-failed-open-slot-1440x900.png         "$A · 异常阻断展开" "$B · 异常阻断展开"
