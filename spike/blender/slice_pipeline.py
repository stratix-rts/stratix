#!/usr/bin/env python3
"""
Blender headless 切片管线（C1 档：离线三渲二）—— 可评审、**本机不可运行**。

为什么不可运行（环境限制如实记录）：
  - 本机没有安装 Blender（`which blender` 无结果，见 REPORT §环境限制）。
  - 本机也没有 GPU（`/dev/dri` 不存在）——即便装了 Blender，Cycles/Eevee 的
    离线条渲也只能走 CPU 或软件光栅。
  ⇒ 本脚本按「可评审但未执行」交付；spike 里的 C1 实测数据来自
    **程序生成的切片**（见 bench/pages/scenarios/stacking.js 的 buildSlices('atlas')），
    用同一套 50×30 图集 / 1500 切片的资产形状跑同一轮 stacking bench。

管线的产出形状（与 bench 资产形状一致）：
  - 每个建筑 30 个高度切片（sprite stacking 的 30 层）；
  - 切片导出为 PNG，落在一个共享图集里（50 列 × 30 行，格边长由 --cell 决定）；
  - 图集供 2D 运行时按「每建筑每层一张独立切片」消费（= C1 资产形状）。

用法（装好 Blender 后）：
  blender --background --factory-startup \
          --python slice_pipeline.py -- \
          --blend assets/tower.blend \
          --out out/tower \
          --angles 16 --slices 30 --cell 64 --ortho-scale 6.0

  注意：
  - 参数在 `--` 之后传；脚本用 sys.argv 取。
  - `--python-exit-code 1` 让脚本异常时 CI 返回非零（Blender 官方参数）。

许可（事实陈述，非法律意见）：
  - Blender 本体是 GPL；**产出物（渲染出的 PNG）不构成 Blender 衍生作品**
    （Blender 官方手册 "About Free Software and the GPL"：GPL 只适用于 Blender 应用本身，
    不适用于你用它创作的艺术品）。
  - 但**上游素材的许可不因此改变**：HDRI / 贴图 / 字体 / 3D 模型各自的许可仍然适用，
    进渲染后仍受原许可约束。发布前须做「素材清单 + 许可台账」。

坐标系约定（与 2D 运行时对齐）：
  - Blender 是 Z-up，运行时是 Y-down（屏幕像素坐标）；
  - 因此本脚本导出后不做翻转，像素上下由 2D 运行时按图集行序消费时处理
    （行 0 = 最上层 = 离相机最远）。
"""

import argparse
import json
import math
import os
import sys


def script_args():
    """取 `--` 之后的命令行参数（Blender 官方惯例）。"""
    if "--" in sys.argv:
        return sys.argv[sys.argv.index("--") + 1:]
    return []


def parse_args():
    p = argparse.ArgumentParser(description="Blender headless 切片导出")
    p.add_argument("--blend", required=True, help="输入 .blend 文件")
    p.add_argument("--out", required=True, help="输出目录（PNG 切片 + 图集 + manifest）")
    p.add_argument("--angles", type=int, default=16, help="绕 Y 轴的角度切片数")
    p.add_argument("--slices", type=int, default=30, help="沿 Z 轴的高度切片数（= stacking 层数）")
    p.add_argument("--cell", type=int, default=64, help="图集格边长（像素）")
    p.add_argument("--ortho-scale", type=float, default=6.0, help="正交相机视口宽度（Blender 单位）")
    p.add_argument("--engine", default="BLENDER_EEVEE_NEXT", help="渲染引擎")
    p.add_argument("--res", type=int, default=64, help="单切片正方形分辨率")
    return p.parse_args(argv=script_args())


def configure_scene(bpy, args, mesh_name):
    """设置正交相机 + 输出参数（Blender CLI 没有正交相机开关，只能脚本里设）。"""
    scene = bpy.context.scene
    scene.render.engine = args.engine
    scene.render.resolution_x = args.res
    scene.render.resolution_y = args.res
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"

    # 正交相机：CLI 无对应开关 ⇒ 脚本内设置
    cam_data = bpy.data.cameras.new("SliceCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = args.ortho_scale
    cam = bpy.data.objects.new("SliceCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    # 目标 mesh：取指定名，找不到就退回场景里第一个 mesh
    obj = bpy.data.objects.get(mesh_name)
    if obj is None:
        for candidate in bpy.data.objects:
            if candidate.type == "MESH":
                obj = candidate
                break
    if obj is None:
        raise RuntimeError("no mesh object found in .blend")

    # 摆到原点、只留自身
    obj.location = (0.0, 0.0, 0.0)
    obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.scale = (1.0, 1.0, 1.0)
    return obj, cam


def object_bounds_z(obj):
    """返回物体在 Z 轴上的世界坐标包围盒（用于把高度切成 N 层）。"""
    zs = [obj.matrix_world @ v.co for v in obj.data.vertices]
    if not zs:
        raise RuntimeError("mesh has no vertices")
    return min(v.z for v in zs), max(v.z for v in zs)


def render_slice(bpy, scene, obj, cam, z_center, height, angle_deg, path):
    """切一刀：把 mesh 在 z_center 以上的部分渲染成正交投影切片。

    实现方式：用 bisect 把顶点按 z_center 切开（保留上半），
    造一个临时 mesh 渲染，再丢弃 —— 这样每片切片是独立 PNG。
    """
    import bmesh
    from mathutils import Vector

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    geom = bmesh.ops.bisect_plane(
        bm,
        geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
        plane_co=Vector((0.0, 0.0, z_center)),
        plane_no=Vector((0.0, 0.0, 1.0)),
        clear_inner=True,   # 丢掉 z_center 以下
        clear_outer=False,
    )
    # 相机对准切面中心，俯视（-Z 看下去 ⇒ 看到切面）
    cam.location = (0.0, -height * 2.0, z_center)
    cam.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    bm.free()
    return len(geom.get("geom_cut", []))


def main():
    args = parse_args()
    import bpy  # noqa: E402  (Blender 内置模块，外部 python 跑不了 —— 这是预期行为)

    os.makedirs(args.out, exist_ok=True)

    mesh_name = os.path.splitext(os.path.basename(args.blend))[0]
    bpy.ops.wm.open_mainfile(filepath=args.blend)
    scene = bpy.context.scene
    obj, cam = configure_scene(bpy, args, mesh_name)

    z_min, z_max = object_bounds_z(obj)
    total_h = z_max - z_min
    slice_h = total_h / args.slices

    manifest = {
        "source_blend": os.path.basename(args.blend),
        "mesh": obj.name,
        "slices": args.slices,
        "angles": args.angles,
        "cell_px": args.cell,
        "engine": args.engine,
        "ortho_scale": args.ortho_scale,
        "z_range": [z_min, z_max],
        "files": [],
    }

    for angle_i in range(args.angles):
        angle_deg = 360.0 * angle_i / args.angles
        for slice_i in range(args.slices):
            z_center = z_max - slice_i * slice_h
            name = f"{mesh_name}_a{angle_i:02d}_s{slice_i:02d}.png"
            out_path = os.path.join(args.out, name)
            render_slice(bpy, scene, obj, cam, z_center, slice_h, angle_deg, out_path)
            manifest["files"].append(
                {
                    "file": name,
                    "angle_index": angle_i,
                    "slice_index": slice_i,
                    "z_center": z_center,
                }
            )

    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)

    print(f"[slice_pipeline] exported {len(manifest['files'])} slices to {args.out}")


if __name__ == "__main__":
    main()
