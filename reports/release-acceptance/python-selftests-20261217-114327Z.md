# python 自测（发版验收链步骤）· 2026-12-17T11:43:27.711Z

- 判定：**绿**
- 被测树：`/tmp/stratix-artifact-sink-s9g708eu/tree`
- 解释器：`python3`，单套件超时 180s
- 形态：2 个适用（直跑 1 · 模块 1），0 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：0

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_ok.py | 直跑 | 0 | 67 | 绿 | `python3 scripts/tests/test_ok.py` |
| 2 | scripts/tests/test_ok.py | 模块 | 0 | 86 | 绿 | `python3 -m unittest scripts.tests.test_ok` |

## 失败明细

无：全部适用形态绿。

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
