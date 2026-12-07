#!/usr/bin/env python3
"""把 A/B 两版截图左右拼进同一张图，供 agent 横向对比评审。

用法：ab-stitch.py LEFT.png RIGHT.png OUT.png "A · 基线" "B · 候选"
依赖 ImageMagick（convert/identify），两图等宽缩放，顶部 40px 标注条，中间 4px 分隔线。
"""
import subprocess
import sys


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()


def main() -> int:
    if len(sys.argv) != 6:
        print(__doc__)
        return 2
    left, right, out, left_label, right_label = sys.argv[1:6]
    width = max(int(run("identify", "-format", "%w", p)) for p in (left, right))
    height = max(int(run("identify", "-format", "%h", p)) for p in (left, right))
    # 等宽缩放 → 左右拼接 → 加顶部标注条与中间分隔线
    run("convert", left, "-resize", f"{width}x", f"/tmp/_ab_left_{width}.png")
    run("convert", right, "-resize", f"{width}x", f"/tmp/_ab_right_{width}.png")
    # +append 之后虚画布（page）还是单侧宽度：不 +repage 的话 NorthEast 重力按单侧宽度算，
    # 右侧标注会被画回左上角、压在左侧标注上（2026-12-08 MiniMax-M4 看 wave 2b 拼图时点名）。
    run("convert", f"/tmp/_ab_left_{width}.png", f"/tmp/_ab_right_{width}.png", "+append", "+repage",
        "-background", "#121418", "-splice", "0x40",
        "-fill", "#5a6068", "-draw", f"rectangle {width},0 {width + 3},{height + 40}",
        "-fill", "#e6eaf0", "-pointsize", "18", "-gravity", "NorthWest", "-annotate", "+12+10", left_label,
        "-gravity", "NorthEast", "-annotate", "+12+10", right_label,
        out)
    print(run("identify", "-format", f"{out} %wx%h", out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
