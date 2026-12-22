#!/usr/bin/env python3
"""薄包装：把派单调用转交给**唯一**的调度真源脚本（不再复制业务实现）。

背景（task_245）
  历史上存在两份 `scripts/stratix-dispatch.py` 副本：主仓一份、`stratix-docs` 固定入口一份。
  副本之间会漂移 —— 实测旧副本的 `result --wait` 忽略等待、help 缺 `--idle-timeout-ms` /
  `--max-output-events`，于是"看起来在等终态"其实立刻返回。
  本包装**不实现任何派单/等待/预算逻辑**，只负责：找到真源 → 原样执行真源 → 保留退出码。

真源路径解析顺序
  1. 环境变量 `STRATIX_DISPATCH_SOURCE`（便于测试与迁移）；
  2. 缺省常量 `DEFAULT_SOURCE_PATH`（自动驾驶专用检出）。
  解析不到 / 不是普通文件 / 真源抛异常 ⇒ 明确报错并非零退出；
  **绝不静默回退到任何旧副本**（回退 = 漂移复发）。

行为保持
  - 参数原样透传：`sys.argv[1:]` 不做任何改写；
    `sys.argv[0]` 替换为真源路径（使 argparse 的 `prog` 与直接调用真源一致）。
  - stdout / stderr 原样保留：真源直接写同一对文件描述符，包装自身不追加噪声。
  - 退出码原样保留：
      真源 `sys.exit(n)`      ⇒ 本包装退出 n；
      真源抛未捕获异常        ⇒ 打印 traceback 到 stderr，退出 1；
      真源缺失 / 不是普通文件 ⇒ 退出 2。

用法
  STRATIX_DISPATCH_SOURCE=/path/to/stratix-dispatch.py \
    python3 scripts/stratix-dispatch-wrapper.py result --task-id task_xxx --wait
"""
import os
import runpy
import sys
import traceback

# 缺省真源：自动驾驶专用检出里的那一份（唯一执行真相）。
DEFAULT_SOURCE_PATH = "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py"
# 真源覆盖入口：测试与迁移用。
SOURCE_ENV_VAR = "STRATIX_DISPATCH_SOURCE"

# 真源缺失 / 路径不是普通文件（配置类错误）。
EXIT_SOURCE_UNAVAILABLE = 2
# 真源运行期抛出未捕获异常。
EXIT_SOURCE_ERROR = 1


def resolve_source() -> str:
    """解析真源路径：环境变量优先，缺省固定为自动驾驶专用检出。"""
    return os.environ.get(SOURCE_ENV_VAR) or DEFAULT_SOURCE_PATH


def main() -> int:
    source = resolve_source()
    if not os.path.isfile(source):
        print(f"找不到调度真源: {source}（由 {SOURCE_ENV_VAR} 或缺省路径解析得到）",
              file=sys.stderr)
        print("拒绝回退到任何旧副本 —— 请确认真源已检出后再调用。", file=sys.stderr)
        return EXIT_SOURCE_UNAVAILABLE

    saved_argv = list(sys.argv)
    # argv[1:] 原样透传；argv[0] 指向真源（argparse 的 prog 与直接调用真源一致）。
    sys.argv = [source, *saved_argv[1:]]
    try:
        runpy.run_path(source, run_name="__main__")
    except SystemExit as exit_signal:
        code = exit_signal.code
        if code is None:
            return 0
        if isinstance(code, int):
            return code
        # sys.exit("字符串") 之类的非整数退出码：打印到 stderr，不吞错。
        print(code, file=sys.stderr)
        return EXIT_SOURCE_ERROR
    except Exception:
        traceback.print_exc()
        return EXIT_SOURCE_ERROR
    finally:
        sys.argv = saved_argv
    return 0


if __name__ == "__main__":
    sys.exit(main())
