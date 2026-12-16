# 发版验收清单（Release Acceptance）

> 落地：`task_1797440603134_10` · mission_1797439465255_11 · 2026-12-17。
> 脚本：`scripts/start-gateway-verified.mjs`（发布必走的入口）+ `scripts/check-python-selftests.mjs`（python 自测门禁）。

## 0. 为什么要加 python 自测这一道

事故（实证 master `282ac09a`）：

```bash
$ python3 -m unittest tests.test_stratix_dispatch
...
FAILED (failures=4, errors=6)
```

派单入口 `scripts/stratix-dispatch.py` 的自测在 master 上**是红的**，而当时的发版验收链
只有 typecheck + jest —— **python 自测从不进验收链**，红着也能发版、发出去才发现派单面已坏。

本单把仓内全部 python 自测套件并进发版验收链：**任一 python 自测红 ⇒ 验收链非零退出 ⇒ 不起服务 ⇒ 挡发版。**

## 1. 验收链（四步 + 发布后核实）

发布启动必须走 `npm run start:verified`（`scripts/start-gateway-verified.mjs`），任一步红即中止、**绝不起服务**：

| 步 | 内容 | 命令 | 红了会怎样 |
|----|------|------|-----------|
| ① | 构建 task-engine（含写 dist 指纹清单） | `npm run build:task-engine` | 非零退出，不起服务 |
| ② | dist stale 检查（清单 / 指纹 / 可读性） | `node packages/task-engine/scripts/write-dist-manifest.mjs --check` | 非零退出，不起服务 |
| ③ | **python 自测（本单新增）** | `node scripts/check-python-selftests.mjs` | 非零退出，不起服务，不发版 |
| ④ | 启动 gateway | `tsx src/stratix-gateway/index.ts` | —— |

发布后还有一道**核实门**（`npm run verify:post-release`，见 [POST-RELEASE-VERIFICATION.md](POST-RELEASE-VERIFICATION.md)）：
它只核实同一台正在运行的 gateway 与其已完成任务（commit 一致 / 构建证据 fresh / 工具在线 / 任务终态 / G2 与写范围 passed）。

## 2. python 自测门禁（第 ③ 步）

### 2.1 收编范围

| 目录 | 收编内容 |
|------|---------|
| `scripts/tests/` | `*.py` 全部（`test_stratix_dispatch.py` / `_character` / `_wrapper` / `_write_scope` / `_mem`） |
| `scripts/__tests__/` | `*.py` 全部（如 `test_stratix_dispatch_scope_precheck.py`） |

`.mjs` 不收（那是 jest / node 的地盘）。

### 2.2 两种形态都跑

| 形态 | 命令 | 适用 |
|------|------|------|
| 直跑 | `python3 scripts/tests/test_x.py` | 全部套件（unittest 自带 `main()` 或自写 runner 都行） |
| 模块 | `python3 -m unittest scripts.tests.test_x` | 仅 `unittest.TestCase` 型套件 |

自写 runner 的套件（`test_stratix_dispatch_write_scope.py`、`test_stratix_dispatch_scope_precheck.py`）
没有 `unittest.TestCase`，跑模块形态会得到 `NO TESTS RAN` —— 脚本把这种形态记为**「不适用」**
（报告里可见，不是悄悄跳过），不因此判红。

### 2.3 判定与产物

- 任一**适用**形态退出码非零 / 超时 ⇒ 整体**红** ⇒ 退出码 `1` ⇒ 验收链挡发版。
- 一条套件都没发现 ⇒ 也判红（「无处可验」不是「验过了」）。
- 报告：`reports/release-acceptance/python-selftests-<时间戳>.md` + 同名 `.json`
  （逐套件记形态 / 命令 / 退出码 / 耗时 / 判定 / 输出尾行）。
- 单套件超时缺省 180 秒（`SAC_PY_SELFTEST_TIMEOUT` 或 `--timeout-sec` 可调）；
  解释器可用 `SAC_PY_SELFTEST_PYTHON` / `--python` 覆盖（守卫用例即用 stub 解释器跑）。

### 2.4 单独跑（排障 / 人工自检）

```bash
npm run verify:python-selftests                      # 跑本仓全部 python 自测
node scripts/check-python-selftests.mjs --repo <被测树> --out <报告.md> --json <报告.json>
```

## 3. 落地顺序的硬约束（发布前必读）

**master 上的 python 自测必须先绿，本单才可合入。**

- 合并本单那一刻起，`npm run start:verified` 会真的跑第 ③ 步 —— master 上 python 自测若红，
  **生产服务起不来**（这是本单的意图：红自测不该发版），但会同时把线上服务拖下水。
- 实证状态：`282ac09a` 上 `scripts/tests/test_stratix_dispatch.py` 是 4 failures + 6 errors，
  在途修复为 `task_1797439388320_5`（改 `scripts/stratix-dispatch.py` 与
  `scripts/tests/test_stratix_dispatch.py`）。**该修复落地并进 master 后，本单再合。**
- 回滚路径同样受影响：`sac-release.mjs rollback` 会重启部署检出（走 `start:verified`）——
  旧 tag 若 python 自测红则回滚也起不来。发版前先确认目标 tag 的 python 自测是绿的。

## 4. 相关文档

- [POST-RELEASE-VERIFICATION.md](POST-RELEASE-VERIFICATION.md) —— 发布后核实门 + 构建指纹门禁
- [SAC-RELEASE.md](SAC-RELEASE.md) —— 发版 / 冒烟 / 回滚流程
