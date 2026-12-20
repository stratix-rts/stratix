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

## 1. 验收链（六道门 + 发布后核实）

发布启动必须走 `npm run start:verified`（`scripts/start-gateway-verified.mjs`），任一道门红即中止、**绝不起服务**：

| 门 | 内容 | 命令 / 判定口径 | 红了会怎样 |
|----|------|------|-----------|
| ⓪ | **node 版本对账**（`task_1797593206731_1`） | 启动器内置：运行时 `process.version` 必须满足根 `package.json` 的 `engines.node`（当前 `>=23.11.0 <24`，钉定 23.11.x，与 `.nvmrc` / `.mise.toml` 同口径） | 非零退出，不起服务；报错给出期望范围与实际版本，修法指向 `mise exec node@23.11.1 -- …`。版本不对时构建链与后续门的绿不可信 |
| ① | 构建 task-engine（含写 dist 指纹清单） | `npm run build:task-engine` | 非零退出，不起服务 |
| ② | dist stale 检查（清单 / 指纹 / 可读性） | `node packages/task-engine/scripts/write-dist-manifest.mjs --check` | 非零退出，不起服务 |
| ③ | **python 自测** | `node scripts/check-python-selftests.mjs` | 非零退出，不起服务，不发版 |
| ④ | 网关 dist 新鲜度 | 启动器内置：`src/stratix-gateway` ↔ `dist/stratix-gateway` 的 mtime 对账（排除 `*.test.ts` / `*.spec.ts`） | 判 stale 先**自动重编一次**（`npm run build:backend`）并复检；仍 stale 才非零退出、不起服务，报错给手动修法。连续 3 次 stale 拒启后**熔断**：不再自动重编（防 transient 单元重启循环反复 build 烧 CPU），直接拒启并给「手动 `npm run build:backend` 后再 `systemctl --user restart stratix-autopilot`」；任一次门④绿即清零护栏 |
| ⑤ | @stratix 软链族 | 启动器内置：`node_modules/@stratix/<短名>` 必须在位（必需集合从 `packages/*/package.json` 的 `name` 推导；坏软链算缺失） | 非零退出，不起服务；报错逐条给 `ln -sfn` 修法 |

门 ①–⑤ 的语义与命令口径不变；门⓪ 排在最前 —— 版本不对时构建链与后续门的绿不可信
（同一验证套件在 node 24 全绿、23 红的 `fs.rmSync` 软链语义差异即实证）。

门⓪–⑤ 全绿后，启动器才 spawn gateway：**`node dist/stratix-gateway/index.js`**（stdio / 信号透传，argv 原样续接）。
`--gates-only` 只跑门⓪–⑤、跑完不起服务（**不能让红变绿**）。

### 1.1 门⓪ 留痕 / 干跑 / 发版验收对账命令（task_1797593206731_1）

留痕（门⓪ 通过时启动器必打一行，格式钉死）：

```text
[start:verified] node 版本对账： v23.11.1 ✓ engines（>=23.11.0 <24）
```

干跑（只跑门⓪ 就退出，不带后续构建与门禁 —— 越界版本取证用）：

```bash
node scripts/start-gateway-verified.mjs --version-check-only
```

发版验收对账命令与判定（**服务 node ≡ 仓库 engines**；对账服务进程的运行时是否与
仓库钉定口径一致 —— 仓库声明面是唯一真源：`package.json engines` ⇒ `.nvmrc` / `.mise.toml` 必须同版）：

```bash
# ① 仓库钉定口径（唯一真源 = package.json engines）
node -e "console.log(require('./package.json').engines.node)"   # 期望：>=23.11.0 <24
cat .nvmrc .mise.toml                                            # 期望：23.11.1 / node = "23.11.1"

# ② 服务进程实际运行的 node（<pid> = gateway 进程号）
readlink /proc/<pid>/exe     # 期望：…/mise/installs/node/23.11.1/bin/node

# ③ 判定：②的版本（去掉 v 前缀）满足 ①的 engines 范围 ⇒ 对账通过；
#    否则 = 服务 node 漂移 ⇒ **拒启口径**：该 pid 不得作为发版服务的运行时 ——
#    服务必须按修法切回钉定版本重启（mise exec node@23.11.1 -- npm run start:verified），
#    restart 脚本 NODE_BIN 在仓库外，属父会话操作面。
```

对账不符时的拒启口径：`start:verified` 的门⓪ 已经把「运行时 node ∉ engines」变成**拒启**
（exit 1，报错含期望范围与实际版本），所以「不符时拒启」不是人肉判断 —— 任何走发版验收链
的启动在版本漂移时根本起不来；`readlink /proc/<pid>/exe` 对账是给**已在跑的服务**做的
事后核查，发现漂移即按上节修法切回 23.11.1 重启并留档。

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
- 报告（**运行产物**）：缺省 `<STRATIX_DATA_DIR>/artifacts/release-acceptance/python-selftests-<时间戳>.md` + 同名 `.json`
  （`STRATIX_DATA_DIR` 未设或不可写时回退 `os.tmpdir()`，**不落仓库树**；仓内旧路径
  `reports/release-acceptance/` 只作兜底被 `.gitignore` 忽略，见 §5）。
  逐套件记形态 / 命令 / 退出码 / 耗时 / 判定 / 输出尾行。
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

## 5. 手写文档落点约定（git 边界）

验收链往 `reports/release-acceptance/` 落**运行产物**（python 自测报告 md + json），
人写的验收文档也在这一带 —— 两者一度被同一条 `.gitignore` 整目录兜掉，于是**手写文档提交不了**：
事故 `task_1797561107765_5`（worker 写完 `reports/release-acceptance/2026-12-18-deb9fe9f.md` 无法提交 ⇒ idle 判死），
父会话被迫把文档物化到 `reports/capability/`（PR #216）。
2026-12-18 起 `.gitignore` 收窄为「**运行产物忽略 + 手写文档白名单**」（`task_1797563834655_27`）。

| 东西 | 落点 | 入 git？ |
|------|------|---------|
| 人写的验收文档（结论 / 清单 / 复盘） | `reports/capability/<日期>-<topic>.md`（首选）**或** `reports/release-acceptance/<日期>-<topic>.md` | ✅ 入 git |
| 运行产物（python 自测报告 md + json 等） | 缺省 `<STRATIX_DATA_DIR>/artifacts/release-acceptance/`；仓内只作兜底 | ❌ 不入 git |

判定规则只有一条：**是不是「人写的」**。

- 人写的结论 / 清单 / 复盘 ⇒ `reports/capability/`（首选）或 `reports/release-acceptance/*.md`（`.gitignore` 白名单放行）。
- 脚本吐出来的产物 ⇒ 一律不入 git：落数据目录（`STRATIX_DATA_DIR`）；
  实在要落仓内（排障取证）只放 `.json` / 其它非 md 产物 —— 被整目录忽略兜住。

**与写范围门的关系**：派单 `allowedPaths` 必须包含手写文档的**实际落点**
（落 `reports/release-acceptance/` 就得含该根），否则 G2 判 `write_scope_violation`；
运行产物落数据目录、不在仓内，不进写范围审计。

**`.gitignore` 形态要点（别改回整目录忽略）**：目录级忽略（`reports/release-acceptance/`）会**压制目录内部的取反规则**
（git 语义：父目录被排除时，其内的文件无法重新包含）⇒ 必须写
`reports/release-acceptance/*` + `!reports/release-acceptance/*.md`。
两条边界：白名单只覆盖目录的**直接子级**（`reports/release-acceptance/sub/x.md` 不放行）；
运行产物 md（`python-selftests-*`）被单独点名**仍忽略** ——
`scripts/tests/test_stratix_artifact_sink.py` 钉住这条（`git check-ignore` 退出码 0）。

## 6. jest 全量门禁与缓存纪律（@since task_1797799314065_22 / R2 task_1797804664236_3）

**纪律一句话：验收/合并的终裁只认 `scripts/jest-full-logged.mjs` 的冷缓存全量跑；shard 抽验不可替代全量。**

### 6.1 为什么

2026-12-20「观察态+心跳」合并后，`breaker-assign-precheck.test.ts` 带套件级编译错
（TS2322 对不上新类型）却在 shard 复跑里被暖缓存当成绿的（ts-jest 变换缓存命中 ⇒ 不重编 ⇒
诊断不重跑 ⇒ 假绿）。全量 jest 曾是唯一抓到它的防线——但那条防线自己若在暖缓存下跑，
同样可能被骗过。可复现实验与机制源码取证见
`reports/design/ts-jest-cache-false-green-task_1797799314065_22.md`。

ts-jest 29.4.6 的变换缓存键掺了「直接依赖 + 一层嵌套依赖」的 mtime，但仍有源码可证的洞：

1. **≥2 跳依赖不失效**：依赖图只展开到直接 import 的再下一层；类型定义藏在第 2 跳以外时，
   其变更不进缓存键 ⇒ 缓存命中、编译错不暴露。
2. **解析失败的 import 被静默排除**：tsconfig 解析不了的模块名（如 jest moduleNameMapper 里的
   `pixelfx` 别名）不进依赖列表 ⇒ 其变更永不失效缓存。
3. **tsconfig 文件内容不在缓存键里**：改 `tsconfig.test.json` 的 compilerOptions 本身不使既有缓存键失效。

⇒「暖缓存下任何跑法都必暴露编译错」这个保证**不成立**。

### 6.2 修法：验收跑前统一冷缓存（已落地）

`scripts/jest-full-logged.mjs` 默认给每次跑注入**全新** `--cacheDirectory`
（`<TMPDIR>/jest-gate-cold-<时间戳>-<pid>`，跑完即删）⇒ 变换缓存不可能命中 ⇒ 套件编译错必重编必暴露。
不用字面 `jest --clearCache`：那会清掉**全机共享**的暖缓存（本机 TMPDIR 下已积 20GB），
拖慢所有其它跑法的下一跑，是不可逆的共享状态破坏；全新目录等效冷且零破坏。
代价是全量门禁每跑多付一次全仓重编（实测数字见同一份设计报告 §4）。

### 6.3 使用口径

- **验收 / 合并终裁**：`node scripts/jest-full-logged.mjs`（默认冷缓存）。退出码原样透传 jest。
- **调试 / 迭代**：`--no-clear-cache` 逃生口（沿用共享缓存，快）——脚本会在 stderr 打 ⚠，
  **验收门禁不得用此档**。
- 调用方显式给了 `--cacheDirectory` 时脚本尊重之（冷/暖由调用方保证），验收路径不要这么绕。
- **绕过脚本即绕过保证**：裸 `npx jest` 没有冷缓存纪律，不得当验收跑。
- 增量快门 `scripts/jest-changed-since.mjs` 定位是「提前拦截层、不替代全量」，不背冷缓存纪律。

### 6.4 相关落点

- 实现：`scripts/jest-full-logged.mjs`（文件头「冷缓存门禁」注释含 why）。
- 回归：`tests/jest-full-logged.test.ts`（退出码透传 / 日志落盘 / 摘要 / ignorePatterns / 堆上限契约）。
- 设计报告与实验证据：`reports/design/ts-jest-cache-false-green-task_1797799314065_22.md`。
