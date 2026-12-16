#!/usr/bin/env python3
"""A/B 截图拼接（画布利用率版 · @since task_1797438685619_1）。

与仓内原版（reports/ui-ab/2026-12-16-swimlane/ab-stitch.py）的差别 —— 原版把两图
**按宽度**对齐后从顶部贴齐，高度不齐的那张下面就空一大片 ⇒ 画布利用率低。
本版做三件事：

  ① **裁掉纯色边**（trim）：面板截图四周往往是一大片同色背景，裁掉后内容占比翻倍；
  ② **按高度对齐**（等高缩放 + 垂直居中）：两张图高度一致 ⇒ 没有半截空白；
  ③ **紧凑排版**：分隔线 4px、标题条只留必要高度、每侧再补 12px 边距。

用法：
    ab-stitch.py LEFT.png RIGHT.png OUT.png "A - baseline" "B - candidate" [--vertical] [--crop L,R,T,B]

--vertical：左右改上下（适合竖长的面板截图竖排对比）。
--crop L,R,T,B：拼接前先把两张图裁到同一块区域（像素坐标，右/下为开区间）——
    整页截图里大半是空战场，裁到「面板那一列」再拼 ⇒ 画布里全是可比的东西。

why 标签用英文：PIL 默认点阵字体没有中文字形（写中文会渲染成方块），
中文解释放在 verdict.md 里。
"""
from __future__ import annotations

import sys
from PIL import Image, ImageDraw

HEADER = 28          # 标题条高度
GAP = 4              # 两侧分隔线宽度
PAD = 12             # 每侧留白
BG = (18, 20, 24)
SEP = (90, 96, 104)
FG = (230, 234, 240)


def trim_uniform(img: Image.Image, tol: int = 6) -> Image.Image:
    """裁掉四周「几乎等于角落色」的外框（面板截图外面往往是一大片背景）。"""
    rgb = img.convert("RGB")
    w, h = rgb.size
    px = rgb.load()
    corner = px[0, 0]

    def near(c) -> bool:
        return all(abs(c[i] - corner[i]) <= tol for i in range(3))

    top = 0
    while top < h and all(near(px[x, top]) for x in range(0, w, max(1, w // 200))):
        top += 1
    bottom = h - 1
    while bottom > top and all(near(px[x, bottom]) for x in range(0, w, max(1, w // 200))):
        bottom -= 1
    left = 0
    while left < w and all(near(px[left, y]) for y in range(0, h, max(1, h // 200))):
        left += 1
    right = w - 1
    while right > left and all(near(px[right, y]) for y in range(0, h, max(1, h // 200))):
        right -= 1
    if top >= bottom or left >= right:
        return rgb
    return rgb.crop((left, top, right + 1, bottom + 1))


def fit_height(img: Image.Image, height: int) -> Image.Image:
    if img.height == height:
        return img
    return img.resize((max(1, round(img.width * height / img.height)), height), Image.LANCZOS)


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    vertical = "--vertical" in sys.argv[1:]
    crop = None
    for arg in sys.argv[1:]:
        if arg.startswith("--crop"):
            _, _, spec = arg.partition("=")
            values = [int(v) for v in (spec or "0,0,0,0").split(",")]
            if len(values) != 4:
                print(__doc__)
                return 2
            crop = tuple(values)
    if len(args) != 5:
        print(__doc__)
        return 2
    left_path, right_path, out_path, left_label, right_label = args

    left = trim_uniform(Image.open(left_path))
    right = trim_uniform(Image.open(right_path))

    if crop is not None:
        l, r, t, b = crop
        left = left.crop((l, t, min(r, left.width), min(b, left.height)))
        right = right.crop((l, t, min(r, right.width), min(b, right.height)))

    if vertical:
        # 上下排：按宽度对齐。
        width = max(left.width, right.width)
        left = left.resize((width, max(1, round(left.height * width / left.width))), Image.LANCZOS)
        right = right.resize((width, max(1, round(right.height * width / right.width))), Image.LANCZOS)
        body_h = left.height + GAP + right.height
        canvas = Image.new("RGB", (width + PAD * 2, HEADER + body_h + PAD * 2), BG)
        draw = ImageDraw.Draw(canvas)
        canvas.paste(left, (PAD, HEADER + PAD))
        canvas.paste(right, (PAD, HEADER + PAD + left.height + GAP))
        draw.rectangle([0, HEADER + PAD + left.height, width + PAD * 2, HEADER + PAD + left.height + GAP - 1], fill=SEP)
        draw.text((PAD, 8), left_label, fill=FG)
        draw.text((PAD, HEADER + PAD + left.height + GAP + 6), right_label, fill=FG)
    else:
        # 左右排：按高度对齐（两张一样高 ⇒ 没有半截空白）。
        height = max(left.height, right.height)
        left = fit_height(left, height)
        right = fit_height(right, height)
        body_w = left.width + GAP + right.width
        canvas = Image.new("RGB", (body_w + PAD * 2, height + HEADER + PAD * 2), BG)
        draw = ImageDraw.Draw(canvas)
        top = HEADER + PAD
        canvas.paste(left, (PAD, top))
        canvas.paste(right, (PAD + left.width + GAP, top))
        draw.rectangle([PAD + left.width, 0, PAD + left.width + GAP - 1, canvas.height], fill=SEP)
        draw.text((PAD, 8), left_label, fill=FG)
        draw.text((PAD + left.width + GAP, 8), right_label, fill=FG)

    canvas.save(out_path)
    print(f"{out_path} {canvas.width}x{canvas.height}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
