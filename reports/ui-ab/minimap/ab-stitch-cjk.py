#!/usr/bin/env python3
"""小地图 A/B 拼接（本地版，带 CJK 字形）。

why 自己写一份：`/home/hotjp/Work/stratix-docs/scripts/ab-stitch.py` 用 ImageMagick
默认字体渲染标注，中文会变成空白方块（本轮实测：标签只剩「A ·」和「×4」）。
本脚本只多一件事：标注显式指定 Noto Sans CJK SC。版式（顶部 40px 标注条 + 中间 4px 分隔线）
与上游脚本一致，便于和仓库里其它 A/B 证据横向比较。

用法：ab-stitch-cjk.py LEFT.png RIGHT.png OUT.png "A · 基线" "B · 候选"
"""
import subprocess
import sys

CJK_FONT = "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()


def main() -> int:
    if len(sys.argv) != 6:
        print(__doc__)
        return 2
    left, right, out, left_label, right_label = sys.argv[1:6]
    width = max(int(run("identify", "-format", "%w", p)) for p in (left, right))
    height = max(int(run("identify", "-format", "%h", p)) for p in (left, right))
    run("convert", left, "-resize", f"{width}x", f"/tmp/_ab_left_{width}.png")
    run("convert", right, "-resize", f"{width}x", f"/tmp/_ab_right_{width}.png")
    run(
        "convert", f"/tmp/_ab_left_{width}.png", f"/tmp/_ab_right_{width}.png", "+append", "+repage",
        "-background", "#121418", "-splice", "0x40",
        "-font", CJK_FONT,
        "-fill", "#5a6068", "-draw", f"rectangle {width},0 {width + 3},{height + 40}",
        "-fill", "#e6eaf0", "-pointsize", "18", "-gravity", "NorthWest", "-annotate", "+12+10", left_label,
        "-gravity", "NorthEast", "-annotate", "+12+10", right_label,
        out,
    )
    print(run("identify", "-format", f"{out} %wx%h", out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
