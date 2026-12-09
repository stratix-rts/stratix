#!/usr/bin/env bash
# Agent 面板 A/B · 派任务表单 拼图：左 A 基线 / 右 B 候选，各带一条顶部标注条。只拼 ab-capture.mjs 落下的左栏裁图，不改内容：
#   · 宽屏（1440×900）：整张左栏裁图原样拼（656×1330 + 40px 标注条 = 656×1370 一侧）；
#   · 窄屏（640×1200）：≤700px 版式下左栏占满宽度、比视口还高，裁到表单那一段（原图 y 860–2080，= CSS ≈543–1153）再拼。
#     原图 1280×2172 = 左栏矩形 ∩ 视口：行 0 对应 CSS y ≈ 113（左栏上沿 117.1 − 4 裁剪余量；640×1200 实测），
#     不是 CSS 0 —— R2 注释写的「CSS 430–1040」没扣这个偏移；裁剪框本身没变。
#   · 窄屏 · 17 个在档角色（R3）：另出一张裁到视口底的（原图 y 860–2172，= CSS ≈543–1200）—— 右下角的
#     strat-minimap（640×1200 下 y 1042–1184）要和「派发 / 取消」同框，才看得出盖没盖住。
# 用法：ab-montage.sh <3 候选人原图目录> <17 角色原图目录> <输出目录> "<A 侧标注>" "<B 侧标注>"
#   例：ab-montage.sh /tmp/tf3-cap3 /tmp/tf3-cap17 /tmp/tf3-montage \
#         "A 基线 · R2 a53feded：候选人列表上限 328px，不分宽窄" "B 候选 · R3：窄屏 ≤700px 列表上限压到 210px"
#   R3 只重取窄屏：输出目录放 /tmp，只把两张窄屏拼图拷回仓内；宽屏两张仍是 R2 的（A = origin/master 1363a9c3），
#   宽屏读数与 R2 逐项相同，没重出。
# 前置：ImageMagick（magick）与一套中文字体（Noto Sans CJK）。
set -euo pipefail
C3="$1"
C17="$2"
OUT="$3"
LABEL_A="$4"
LABEL_B="$5"
mkdir -p "$OUT"
FONT="$(fc-match -f '%{file}' 'Noto Sans CJK SC')"
STRIP=40 # 标注条高（原图像素；裁图是 2×，= 20 CSS px）

# label <原图> <落盘> <标注>：顶部接一条标注条，写一行字。
label() {
  magick "$1" -strip -gravity north -background '#20242b' -splice "0x${STRIP}" \
    -fill white -font "$FONT" -pointsize 26 -gravity north -annotate +0+7 "$3" "$2"
}

side() { # side <原图目录> <before|after> <wide|narrow> <落盘> <标注>
  local src="$1/$2-$3-rail-form.png"
  if [ "$3" = "narrow" ]; then
    magick "$src" -strip -crop 1280x1220+0+860 +repage "$4.unsliced.png"
    label "$4.unsliced.png" "$4" "$5"
    rm -f "$4.unsliced.png"
  else
    label "$src" "$4" "$5"
  fi
}
side_narrow_full() { # side_narrow_full <原图目录> <before|after> <落盘> <标注>：窄屏从 CSS ≈543 裁到图底（原图 y 860 到图底，= CSS ≈543–1200）
  local src="$1/$2-narrow-rail-form.png"
  local height=$(( $(magick identify -format '%h' "$src") - 860 ))
  magick "$src" -strip -crop "1280x${height}+0+860" +repage "$3.unsliced.png"
  label "$3.unsliced.png" "$3" "$4"
  rm -f "$3.unsliced.png"
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

side "$C3" before wide "$TMP/a-wide.png" "$LABEL_A · 3 个候选人 · 1440×900 · 点「派任务」后未滚动"
side "$C3" after wide "$TMP/b-wide.png" "$LABEL_B · 3 个候选人 · 1440×900 · 同状态"
magick "$TMP/a-wide.png" "$TMP/b-wide.png" +append "$OUT/ab-wide-form.png"

side "$C17" before wide "$TMP/a17-wide.png" "$LABEL_A · 17 个在档角色（18 张卡）· 1440×900 · 同状态"
side "$C17" after wide "$TMP/b17-wide.png" "$LABEL_B · 17 个在档角色（18 张卡）· 1440×900 · 同状态"
magick "$TMP/a17-wide.png" "$TMP/b17-wide.png" +append "$OUT/ab-wide-form-17chars.png"

side "$C3" before narrow "$TMP/a-narrow.png" "$LABEL_A · 3 个候选人 · 640×1200 · 同状态（裁到表单段）"
side "$C3" after narrow "$TMP/b-narrow.png" "$LABEL_B · 3 个候选人 · 640×1200 · 同状态（裁到表单段）"
magick "$TMP/a-narrow.png" "$TMP/b-narrow.png" +append "$OUT/ab-narrow-form.png"

side_narrow_full "$C17" before "$TMP/a17-narrow.png" "$LABEL_A · 17 个在档角色（18 张卡）· 640×1200 · 同状态（裁到视口底）"
side_narrow_full "$C17" after "$TMP/b17-narrow.png" "$LABEL_B · 17 个在档角色（18 张卡）· 640×1200 · 同状态（裁到视口底）"
magick "$TMP/a17-narrow.png" "$TMP/b17-narrow.png" +append "$OUT/ab-narrow-form-17chars.png"

magick identify -format '%f %wx%h %b\n' "$OUT/ab-wide-form.png" "$OUT/ab-wide-form-17chars.png" "$OUT/ab-narrow-form.png" "$OUT/ab-narrow-form-17chars.png"
