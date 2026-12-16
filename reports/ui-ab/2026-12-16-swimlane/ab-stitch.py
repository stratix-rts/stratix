#!/usr/bin/env python3
"""把 A/B 两版截图左右拼进同一张图，供 agent 横向对比评审。

用法：ab-stitch.py LEFT.png RIGHT.png OUT.png "A · 基线" "B · 候选"
两图等宽缩放（取较大宽度），顶部 40px 标注条，中间 4px 分隔线。
"""
import sys
from PIL import Image, ImageDraw

def main() -> int:
    if len(sys.argv) != 6:
        print(__doc__)
        return 2
    left_path, right_path, out_path, left_label, right_label = sys.argv[1:6]
    left, right = Image.open(left_path).convert("RGB"), Image.open(right_path).convert("RGB")
    width = max(left.width, right.width)

    def fit(img: Image.Image) -> Image.Image:
        if img.width == width:
            return img
        return img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)

    left, right = fit(left), fit(right)
    header, gap = 40, 4
    height = max(left.height, right.height)
    canvas = Image.new("RGB", (width * 2 + gap, height + header), (18, 20, 24))
    canvas.paste(left, (0, header))
    canvas.paste(right, (width + gap, header))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([width, 0, width + gap, height + header], fill=(90, 96, 104))
    draw.text((12, 12), left_label, fill=(230, 234, 240))
    draw.text((width + gap + 12, 12), right_label, fill=(230, 234, 240))
    canvas.save(out_path)
    print(f"{out_path} {canvas.width}x{canvas.height}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
