#!/usr/bin/env python3
"""任务看板筛选 chips · A/B 拼接（2026-12-17 · mission_1797448002675_3）

why 自己写一份：ImageMagick 默认字体渲染中文会变成空白方块；本脚本显式指定
Noto Sans CJK SC。版式（顶部 40px 标注条 + 中间 4px 分隔线）与仓库里其它 A/B 证据一致。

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
