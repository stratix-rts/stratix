# python 派单自测并入发版验收链（task_1797440603134_10 · mission_1797439465255_11）

> 执行员：织云（CC）。交付形态：**快照交付**（不 commit / 不 push / 不写主检出）。
> 开工基线：`origin/master` = 150b8a79；工作树 HEAD = 9e36f83e。

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797440603134_10/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797440603134_10
```

## 1. 事故依据（不是转述，是本机实测）

权威依据（master `282ac09a` 现场）：`python3 -m unittest tests.test_stratix_dispatch` → **4 failures + 6 errors**。
本单独立复现（当前树，未改任何 python 文件）：

```
$ PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p "test_*.py"
Ran 70 tests in 34.011s
FAILED (failures=4, errors=6)
```

红的 **10 例全在 `scripts/tests/test_stratix_dispatch.py`**；其余套件（character / wrapper / write_scope / mem /
`scripts/__tests__/test_stratix_dispatch_scope_precheck.py`）在本树上全绿。

当时的发版门禁（`scripts/sac-merge-train.mjs` 的 `DEFAULT_GATES`）只有
`build:task-engine → typecheck ×3 → 全量 jest` —— **python 自测从不进验收链，红着也能发版**。

## 2. 落点选择（为什么落在 `start:verified`）

两个候选，都读过：

| 候选 | 优点 | 为何不选 |
|------|------|---------|
| `scripts/sac-merge-train.mjs` 的 `DEFAULT_GATES`（合并/发版门禁序列） | 就是「typecheck+jest」那串门禁本体 | 加一道门必须同步改 `tests/sac-merge-train.test.ts` 的 `gateEnv`（否则新门禁会在用例的临时仓里真跑 python），而本单**只许写** `scripts/ src/ docs/ reports/ package.json`，且**禁改既有守卫断言** ⇒ 合同堵死这条路 |
| `scripts/start-gateway-verified.mjs`（发布必走入口） | 生产 systemd 单元就跑它；红 ⇒ 非零退出 ⇒ 不起服务 ⇒ 发版被挡；**不需改任何既有守卫** | —— |

**选定后者**：`npm run start:verified` 是发布必走的唯一入口
（`docs/POST-RELEASE-VERIFICATION.md` §1 明写「启动必须走带构建指纹核实的入口」），在其序列里加第 ③ 步
「python 自测」，红 ⇒ 进程非零退出 ⇒ **服务根本不起** ⇒ `sac-release` 的冒烟门禁自然红 ⇒ 发版失败并走自动回滚。

「没接 sac-merge-train / CI」是**合同所迫**（见上表），不是遗漏：合并列车侧要加同一道门，
需要一并改 `tests/sac-merge-train.test.ts`（不在本单可写范围），留给有权改该守卫的后续单。

## 3. 交付物

| 文件 | 改动 | 作用 |
|------|------|------|
| `scripts/check-python-selftests.mjs` | 新增（~380 行，零第三方依赖，只用 node 内置模块） | python 自测门禁本体：收编套件、跑两种形态、判红绿、写可读报告 |
| `scripts/start-gateway-verified.mjs` | 改 | 启动序列新增第 ③ 步「python 自测」（红 ⇒ 非零退出 ⇒ 不起服务）；另加 `--gates-only`（只跑门禁不起服务，供发版前自检 / 取证演练） |
| `package.json` | 改 | 新增 `verify:python-selftests` 入口 |
| `src/architecture/__tests__/release-acceptance-python-selftest.test.ts` | 新增 | 守卫 5 例（结构 / 入口 / 红挡 / 绿放 / 两种形态与 `__tests__` 收编） |
| `docs/RELEASE-ACCEPTANCE.md` | 新增 | **发版验收清单**（四步表 + python 自测门禁语义 + 合并顺序硬约束） |
| `docs/POST-RELEASE-VERIFICATION.md` | 改 | 「使用顺序」补第 ③ 步；新增「python 自测门禁」一节 |
| `docs/SAC-RELEASE.md` | 改 | 新增 §3.1：python 自测门禁在冒烟门禁上游，含回滚路径的注意事项 |
| `reports/release-acceptance/*` | 新增 | 五次演练的 md + json 报告（见 §6） |

**禁改文件已守住**：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch.py` 本单**一字未动**
（在途 `task_1797439388320_5` 正在改它们）；`cli-transport` / LRA / 既有守卫断言未动。

## 4. 验收链现状（`npm run start:verified`）

| 步 | 内容 | 红了会怎样 |
|----|------|-----------|
| ① | `npm run build:task-engine` | 非零退出，不起服务 |
| ② | `write-dist-manifest --check`（dist stale 检查） | 非零退出，不起服务 |
| ③ | **python 自测（本单新增）** | 非零退出，不起服务，**不得发版** |
| ④ | 启动 gateway | —— |

`--gates-only`：只跑 ①②③、**不 spawn 服务**（发版前自检 / 取证演练用）。它不能让红变绿 ——
三道门照样跑、照样非零退出。

## 5. python 自测门禁语义

- **收编范围**：`scripts/tests/*.py` 与 `scripts/__tests__/*.py`（按 `*.py` 收，`.mjs` 不收）。
- **两种形态都跑**：直跑 `python3 <套件文件>` + 模块 `python3 -m unittest <点号模块名>`。
  自写 runner 的套件（`test_stratix_dispatch_write_scope.py`、`test_stratix_dispatch_scope_precheck.py`）
  没有 `unittest.TestCase`，跑模块形态会得到 `NO TESTS RAN` —— 记为**「不适用」**（报告里可见，不静默跳过）。
- **判定**：任一适用形态退出码非零 / 超时 ⇒ 整体红 ⇒ **退出码 1** ⇒ 挡发版；
  一条套件都没发现 ⇒ 也判红（「无处可验」≠「验过了」）。
- **报告**：`reports/release-acceptance/python-selftests-<时间戳>.md` + 同名 `.json`
  （逐套件记形态 / 命令 / 退出码 / 耗时 / 判定 / 输出尾行）。
- **参数**：`--repo / --out / --json / --timeout-sec / --python / --jobs`；
  环境变量 `SAC_PY_SELFTEST_PYTHON / SAC_PY_SELFTEST_TIMEOUT / SAC_PY_SELFTEST_JOBS`。
- **并发**：默认 4（这些套件是「等」出来的，不是烧 CPU 的：单套件 CPU ≈ 1s，墙钟 ≈ 27s）；
  并发把门的墙钟从 ≈ 72s 压到 ≈ 28s（systemd 启动窗口 considerations，见 §8）。

## 6. 取证（五次演练，红能挡 / 绿放行）

| # | 场景 | 命令 | 退出码 | 结论 | 证据 |
|---|------|------|--------|------|------|
| 01 | **真实 master 状态**（当前树，4F+6E 存量红） | `node scripts/check-python-selftests.mjs --repo .` | **1（红）** | 存量红当场把门判红；红的是 `test_stratix_dispatch.py` 的直跑 + 模块两形态，其余 8 个形态绿（含 `scope_precheck`） | `reports/release-acceptance/python-selftests-01-master-state.md` |
| 02 | **绿演练树**（`545f6312`，python 自测全绿） | `node scripts/check-python-selftests.mjs --repo tmp/green-tree` | **0（绿）** | 全绿 ⇒ 放行（该树 9 个适用形态全绿） | `reports/release-acceptance/python-selftests-02-green-drill.md` |
| 03 | **本单自己的新临时文件注入红例**（演练后已删除） | 同上（注入 `test_injected_red_drill.py`） | **1（红）** | 注入的红例两种形态都红 ⇒ 门当场变红 | `reports/release-acceptance/python-selftests-03-injected-red-drill.md` |
| 04 | **验收链级红**（真实发布入口） | `node scripts/start-gateway-verified.mjs` | **1（红）** | ①② 绿 → ③ 红 → 进程非零退出，**gateway 从未 spawn**；stderr：`[start:verified] ③ python 自测 失败（exit=1）：python 自测红，不得起服务，不得发版，中止。` | `reports/release-acceptance/python-selftests-04-chain-red-drill.md` + `chain-red-start-verified.log` |
| 05 | **验收链级绿**（绿演练树 + `--gates-only`） | `node scripts/start-gateway-verified.mjs --gates-only` | **0（绿）** | ①②③ 全绿 ⇒ 放行（`--gates-only` 不 spawn 服务） | `reports/release-acceptance/python-selftests-05-chain-green-drill.md` + `chain-green-start-verified.log` |

演练 02/03/05 的绿树是 `git clone --shared` + sparse checkout 出的 `545f6312`
（`545f6312` 是本单实测**全套件绿**的提交；`144e17a1` 及其后 3 例红，故往前找）。
演练 03 的注入文件**已按合同删除**（留证在 03 报告里）；演练树与探针目录建在 `tmp/`（gitignore），演练后已清理。

### 演练 04 的日志尾（原件）

```
[start:verified] ② dist stale 检查：… --check
[task-engine dist] status=fresh fresh=true source=b8aed1b2… dist=b8aed1b2…
[start:verified] ③ python 自测：… /scripts/check-python-selftests.mjs
[python-selftest] 直跑 scripts/tests/test_stratix_dispatch.py ⇒ 红（exit=1，27163ms）
[python-selftest] 模块 scripts/tests/test_stratix_dispatch.py ⇒ 红（exit=1，26657ms）
[python-selftest] 判定：红（挡发版）
[start:verified] ③ python 自测 失败（exit=1）：python 自测红，不得起服务，不得发版，中止。
CHAIN_RED_EXIT=1
```

## 7. 门禁

| 门禁 | 命令 | 结果 |
|------|------|------|
| 守卫用例 | `npx jest src/architecture/__tests__/release-acceptance-python-selftest.test.ts --maxWorkers=1` | **5/5 通过**（结构守卫 / 入口守卫 / 红挡 / 绿放 / 两种形态与 `__tests__` 收编） |
| typecheck | `npm run typecheck` | **退出码 0** |
| typecheck:app | `npm run typecheck:app` | **退出码 0** |
| typecheck:tests | `npm run typecheck:tests` | **退出码 0**（含本单新增的守卫用例文件） |
| jest（改动面 + 全量） | `npx jest src/architecture --maxWorkers=2` | **7 套件 / 52 例全绿** |
| jest（全量） | `npx jest tests --maxWorkers=2` | **870 套件通过 / 1 套件跳过 / 13415 例通过 / 19 例跳过 / 0 失败**（260.8s） |
| eslint | `npx eslint src/architecture/__tests__/release-acceptance-python-selftest.test.ts` | 0 error / 1 warning「File ignored because of a matching ignore pattern」—— 仓内 `__tests__/` 与 `scripts/` 在 `ignorePatterns` 里，属既有惯例（本单改动文件不在 eslint 覆盖面内） |

全量 jest 一次跑通（13415 例）说明本单没有碰坏任何既有用例：只新增 1 个套件 + 3 个脚本/配置改动。


## 8. 风险与遗留（如实留痕，不藏）

1. **合并顺序是硬约束**：本单落地后 `npm run start:verified` 会真的跑第 ③ 步 —— master 上 python 自测若红，
   **生产服务起不来**。当前 master（`282ac09a` 一线）就是红的（4F+6E），在途修复是
   `task_1797439388320_5`（改 `scripts/stratix-dispatch.py` 与 `scripts/tests/test_stratix_dispatch.py`）。
   ⇒ **该修复先落地进 master，本单再合**；否则等于把线上服务一起拖下水。已在
   `docs/RELEASE-ACCEPTANCE.md` §3 写死这条。
2. **回滚路径同受影响**：`sac-release.mjs rollback` 会重启部署检出（走 `start:verified`）——
   目标 tag 的 python 自测若红，回滚也起不来。已写进 `docs/SAC-RELEASE.md` §3.1。
3. **启动时长**：第 ③ 步墙钟 ≈ 28s（并发 4；串行 ≈ 72s）。systemd transient 单元的
   `TimeoutStartSec` 需 ≥ 现有启动耗时 + 30s，否则服务会被 systemd 判超时。已在文档标注。
4. **合并列车侧未接**：见 §2 —— 合同（禁改既有守卫断言 + tests/ 不可写）所迫，非遗漏。
5. **CI 侧未接**：`.github/workflows/ci.yml` 不在本单可写范围（只许写 scripts/src/docs/reports/package.json），
   未动。
6. **未做的**：`--jobs` 的极限压测、真机（systemd 单元）实跑发版；本单只做了工作树内的入口级实跑（演练 04/05）。

## 9. 边界自查

- 只写了：`scripts/check-python-selftests.mjs`（新）、`scripts/start-gateway-verified.mjs`（改）、
  `package.json`（改）、`src/architecture/__tests__/release-acceptance-python-selftest.test.ts`（新）、
  `docs/RELEASE-ACCEPTANCE.md`（新）、`docs/POST-RELEASE-VERIFICATION.md`（改）、`docs/SAC-RELEASE.md`（改）、
  `reports/release-acceptance/**`（新）。全部落在允许范围内。
- 未改：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch.py`（在途冲突合同）、
  既有守卫断言、`cli-transport`、LRA、`.github/**`。
- 未 commit / 未 push / 未写主检出。
