# build-face 构建面隔离（R2：剪枝收敛性）

> 任务号：`task_1797726674753_26`　编组：`mission_1797726637901_8`　角色：衡宇（MiniMax-M3.1-Flash）
> 性质：R2 返修 —— 把 `scripts/repo-split/backend-face.mjs` 的 `--prune` 从**单趟**改成**迭代到不动点**。
> 上游：R1（`stratix/task_1797723450578_1`，cb4bd1ff）交付了 `backend-face.mjs` +
> `tsconfig.build-backend.json` 的 exclude 区块 + `package.json` 接线；R1 方向正确，**缺陷只在剪枝不收敛**。

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797726674753_26/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797726674753_26
$ git log --oneline -3
cb4bd1ff Merge remote-tracking branch 'origin/master' into stratix/task_1797723450578_1
80c851f9 chore(stratix): WIP task_1797723450578_1
c512fa25 Merge stratix/task_1797723975773_16: minimax 预检拦截真机验证收口报告（mission_1797695419516_1；纯报告零代码，父复核 diff 抽查通过按加速令直推）
```

> 基线 = `stratix/task_1797723450578_1`（cb4bd1ff，含 R1 全部交付）。本单**零 push / 零 PR / 零 merge**，
> 交付只落本 worktree 分支。所有 node/npm 命令统一前缀
> `env PATH="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH"`（Node 23.11.1 / npm 10.9.2，
> 仓库工具链口径；宿主默认 node 是 v24.22.1，不满足 `engines`）。

## 1. R1 缺陷：为什么单趟剪枝不收敛

R1 的 `--prune` 只跑**一趟**：

1. 扫 dist 全部 `.js`，抽出**全量静态 require 边**（`required` 集合）；
2. 候选 = 「面产物」（manifest 判 world 归属 ∪ 面树内文件）；
3. 候选模块里，只要 `.js` 出现在 `required` 里 ⇒ 整个模块（`.js` + `.d.ts`）**保留**，否则剪掉。

**根因**：`required` 集合里含**面→面边**（面产物 A require 面产物 B）。当 A 自己没人引用时：

| 趟 | 场景 | 后果 |
|---|---|---|
| 第 1 趟 | A 无外部引用 ⇒ A 被剪；B 因「A require B」仍在 `required` 里 ⇒ **B 被保活** | B 留 |
| 第 2 趟 | A 已不在盘上 ⇒ 「A require B」这条边消失 ⇒ B 才变成孤儿 | B 剪 |

⇒ 单趟剪枝在陈旧 dist 上**留残���**，verify 报 `world 归属残留` ⇒ **exit 非 0**；父会话实测第 1/2/3 趟分别剪
56 / 152 / 78（递减但不收敛于单命令内）。

## 2. R2 方案

### 2.1 抽模块（可测单元）

新文件 `scripts/repo-split/face-prune.mjs`：**import 时零副作用**（不读 manifest、不碰 dist），
只做「文件集合 + require 边」层面的纯逻辑：

| 导出 | 职责 |
|---|---|
| `stripComments(source)` | 去注释后再扫 require（注释里的路径不算依赖） |
| `scanRequireSpecs(source)` | 抽出 require 字面量 |
| `resolveRelativeRequire(rootDir, fromRel, spec)` | 相对 require 解析（含 `.js` / `index.js` 兜底） |
| `computeRequiredSet(rootDir, files)` | 产物全量 require 边 ⇒ 被运行期 require 的文件集合 |
| `moduleStem(rel)` / `groupByModule(files)` | 模块主干名（`foo.js` / `foo.d.ts` ⇒ `foo`）与分组 |
| `planPrunePass({ files, required, isCandidate })` | **一趟**剪枝计划（算该删/该留，不落盘） |
| `pruneToFixpoint({...})` | **迭代到不动点**的主循环 |
| `describeNonConvergence(result)` | 未收敛时的报错文案（脚本与用例共用同一句 ⇒ 文案漂移会被用例抓到） |

`backend-face.mjs` 改为从这里取 `stripComments` / `scanRequireSpecs` / `resolveRelativeRequire` /
`computeRequiredSet` / `moduleStem` / `pruneToFixpoint` / `describeNonConvergence`
（原脚本里那份重复实现已删 ⇒ require 扫描口径**单一事实源**）。

### 2.2 迭代到不动点

```js
for (let pass = 1; pass <= maxPasses; pass += 1) {
  const files = listFiles();                       // 当前盘上的产物
  const required = computeRequired(rootDir, files); // ★ 每趟**重算** require 边
  const plan = planPrunePass({ files, required, isCandidate });
  // 落盘删除 plan.remove
  if (removed.length === 0) return { converged: true, ... };  // 不动点
}
return { converged: false, ... };                 // 到上限仍有删除 ⇒ 调用方报错退出
```

- **每趟重算 require 边**是收敛的关键：上一趟删掉的模块，其出边（它 require 的东西）随之消失，
  被它保活的下一层产物在这一趟就变成孤儿。
- **上限 `DEFAULT_MAX_PRUNE_PASSES = 64`**：到上限仍有删除 ⇒ `converged=false` ⇒
  `backend-face.mjs` 打 `describeNonConvergence(result)` 并 `process.exit(1)` —— **不许静默吞**。
- **每趟打印一行**（`第 N 趟：剪掉 M 个面产物`），便于报告留证。
- `--verify` 在**收敛之后**执行（`--prune --verify` 的分派顺序未变）；`--check` 是只读漂移门禁，口径未动。

## 3. 逐趟收敛数据（实测）

命令：`npm run build:backend`（内含 `node scripts/repo-split/backend-face.mjs --prune --verify`）。

| # | 场景 | 每趟剪除数 | 总剪除 | verify（world 命中 / 闭包 world） | exit |
|---|---|---|---|---|---|
| 1 | 干净 worktree 首次构建 | `6, 0`（2 趟） | 6 | 0 / 0 | 0 |
| 2 | 合同要求的「拷回一个已剪面产物对」陈旧残留 | `6, 0`（2 趟） | 6 | 0 / 0 | 0 |
| 3 | **陈旧 world 面整树**（旧口径全量构建产物灌回 dist） | `228, 36, 20, 68, 48, 24, 8, 8, 4, 2, 0`（**11 趟**） | 446 | 0 / 0 | 0 |
| 4 | R1 单趟剪剩 216 个残留在盘上 | `42, 20, 68, 48, 24, 8, 8, 4, 2, 0`（**10 趟**） | 224 | 0 / 0 | 0 |
| 5 | 幂等（连续第二次构建） | `6, 0`（2 趟） | 6 | 0 / 0 | 0 |

- 场景 1/2/5 的「6 个」是**每次构建都会重新发射**的那 6 个面产物（`dist/app/services/persistence/{chat-history,exp-record}`、
  `dist/hud/screens/backend-preferences-port`）⇒ 每次构建剪掉它们 ⇒ 收敛且**稳定**（幂等）。
- 场景 3 是本单**决定性证据**：同一棵陈旧 world 面树，R1 单趟剪 222 个后**留 216 个 world 残留 ⇒ exit 1**；
  R2 迭代 11 趟剪 446 个 ⇒ world=0 ⇒ **exit 0**（对照见 §5）。
- 场景 4 说明：**即使残留在盘上**（上一版单趟剪剩的半成品），迭代也能把它们清干净 ⇒ 修复对存量 dist 同样有效。

### 3.1 上限为什么取 64

- 收敛趟数 = 陈旧面产物的**依赖链深度**（每趟剥一层）。实测最深 **11 趟**（场景 3），链长上界由
  `src/world/**` 的实际 import 深度决定（实测 221 个 world 模块的最长链 ≈ 10 层）。
- 64 ≫ 11（一个数量级以上的余量），同时**有界**：每趟成本 = O(产物文件数 × 平均文件大小)，
  64 趟的最坏情况是 64 × 一趟扫描，不会无界跑。
- 若某天真出现 >64 层的链：脚本**报错退出**（`未在 64 趟内收敛（最后一趟仍剪掉 N 个产物）⇒ 报错退出`），
  而不是静默留下残缺产物 —— 这是**故意选 fail-loud** 而不是「再多剪几趟」。

## 4. 收敛性回归测试（fixture 设计）

文件：`tests/contract/backend-face-prune.test.ts`（5 条用例，全绿）。

> **落位说明（合同边界内的一处必要越界，已在 §6 记录）**：jest 的 `roots` 只收
> `tests/`、`src/`、`packages/task-engine/tests`、`packages/contracts/tests`，`testMatch` 是 `**/*.test.ts`；
> `scripts/**` 与 `tests/**` 整目录又被 eslint 的 `ignorePatterns` 忽略。
> 而 `src/**` 是**禁改**面 ⇒ 唯一能落位、又能被 jest 收进的地方就是 `tests/`。
> 这正是 SPEC §2.2 说的「若 jest 不收 scripts/ 下用例，……把测试挂到能跑的 jest project
> （**不许改 jest 全局配置文件**）」⇒ 本单**未改任何 jest 配置**，只在 `tests/` 放了一个用例文件。

**夹具形状**（临时目录，真实文件、真实 require 语句）：

```text
face/a.js   →  require('./b')     # A 面 require B 面
face/a.d.ts
face/b.js                        # B 无外部引用
face/b.d.ts
server/entry.js                   # 服务端入口，不碰面产物
```

- `isCandidate` = 路径前缀 `face/` ⇒ 等价于真实脚本的「面产物候选」口径；
- 模块判定按**主干名**（`a.js` 与 `a.d.ts` 同属一个模块）⇒ 与真实剪枝口径一致。

**五条用例各钉一件事**：

| 用例 | 断言 |
|---|---|
| 最小场景收敛 | 单次 `pruneToFixpoint()` 后 `face/a.*`、`face/b.*` **都被剪掉**；逐趟剪除数 `[2, 2, 0]`；收敛后 `kept` 为空 |
| **对照组：迭代不可省** | 同一夹具**单跑一趟**（`planPrunePass`）时 `face/b.*` **仍在**（被「A require B」保活）⇒ 钉住 R1 缺陷，防止有人把迭代改回单趟 |
| 上限保护 | 链式夹具（m1→m2→m3）+ 上限 2 ⇒ `converged=false` + 报错文案含「未在 2 趟内收敛」「报错退出」；同一夹具给足 8 趟 ⇒ 收敛 ⇒ 证明**上限是唯一失败原因** |
| 运行期必需不被剪 | 服务端入口 require 面模块 A（A 又 require B）⇒ A、B **全留**，`totalRemoved=0` |
| 脚本接线 | `backend-face.mjs` 源码里存在 `pruneToFixpoint` / `DEFAULT_MAX_PRUNE_PASSES` / `describeNonConvergence` /「未收敛 ⇒ `process.exit(1)`」⇒ 防接线被改回去 |

> **why 走子进程而不 import**：`scripts/repo-split/*.mjs` 是 ESM，而 jest 的 `moduleFileExtensions` 不含 `mjs`、
> ts-jest 的 transform 也不吃 `.mjs` —— 与仓内既有 `tests/contract/cli-face.test.ts`、
> `tests/sac-doctor.test.ts`、`tests/contract/server-pack-smoke-args.test.ts` **同口径**：
> 经 `node --input-type=module -e` 注入调真实模块。`face-prune.mjs` import 时零副作用 ⇒ 子进程里造临时目录即可直接调。

## 5. A/B 对照：R1 单趟 vs R2 迭代（同一棵陈旧 dist）

**同一棵陈旧 world 面树**（旧口径全量构建的 221 个 world 模块 / 442 个产物灌进 `dist/world/`）：

| | R1 单趟（`git show 80c851f9:scripts/repo-split/backend-face.mjs`） | R2 迭代（本单） |
|---|---|---|
| 剪除 | 222 个（**一趟**） | 446 个（**11 趟**） |
| 残留 | **216 个 world 归属产物** | 0 |
| verify | `产物面复算失败（1 项）` | `产物面复算通过` |
| exit | **1** | **0** |

证据：`reports/ops/evidence-r2-face-prune/control-r1-single-pass.txt`（R1 对照）与
`reports/ops/evidence-r2-face-prune/build5-stale-world-tree.txt`（R2）。
（对照脚本 `scripts/repo-split/.tmp-r1-backend-face.mjs` 是临时取证件，**跑完即删**，未进仓。）

## 6. E2E 自验清单（命令 + 结果）

| # | 验收项 | 命令 | 结果 | 证据 |
|---|---|---|---|---|
| 1 | 首次构建 | `npm run build:backend` | exit 0，剪枝 2 趟收敛 | `evidence-r2-face-prune/build2-prune-baseline.txt` |
| 2 | 合同口径：陈旧残留（拷回一个已剪面产物对 .js+.d.ts） | `npm run build:backend` | **exit 0** | `evidence-r2-face-prune/build4-stale-dist.txt` |
| 3 | 漂移门禁 | `node scripts/repo-split/backend-face.mjs --check` | **exit 0**（排除区块 32 条逐条一致；roots 681 条中面文件 0 条） | `evidence-r2-face-prune/face-check.txt` |
| 4 | 幂等（连续第二次） | `npm run build:backend` | **exit 0**，逐趟数据稳定 | `evidence-r2-face-prune/build7-idempotent.txt` |
| 5 | 入口闭包复算 | 同上（`--verify` 输出） | `闭包 574 文件：server 570 / contracts 4 / stratix-world 0` | 同上各 txt |
| 6 | 后端构建面类型门禁 | `npx tsc -p tsconfig.build-backend.json --noEmit` | **exit 0，0 错**（输出 0 行） | `evidence-r2-face-prune/tsc-build-backend-noemit.txt`（含 `TSC_EXIT=0`） |
| 7 | 用例类型门禁（含新测试文件） | `npm run typecheck:tests` | **exit 0** | `evidence-r2-face-prune/typecheck-tests.txt` |
| 8 | 收敛性单测 | `npx jest tests/contract/backend-face-prune.test.ts --maxWorkers=1` | **5/5 通过** | 本报告 §4 |
| 9 | 全量 jest（3 shard 串行） | `npx jest --maxWorkers=1 --shard=N/3` | 见下表 | `evidence-r2-face-prune/jest-shard-N-summary.txt` |
| 10 | 真机回归（起服务 + health） | `node scripts/start-gateway-verified.mjs` | **绿**：`/api/health` → HTTP 200 `{"status":"ok","booted":true,...}` | `evidence-r2-face-prune/start-gateway-verified.txt`、`start-gateway-verified-gates.txt`、`gateway-health.json` |

### 6.1 全量 jest 分片结果（三片串行，每片前后 `HEARTBEAT shard=N start/done`）

| shard | 套件 | 用例 | FAIL 行 | exit | 耗时 |
|---|---|---|---|---|---|
| 1/3 | 327 passed（+1 skipped）/ 328 | 4675 passed / 8 skipped | **0** | **0** | 141.6 s |
| 2/3 | 328 passed / 328 | 5188 passed / 4 skipped | **0** | **0** | 248.3 s |
| 3/3 | 327 passed / 327 | 4980 passed / 8 skipped | **0** | **0** | 209.3 s |
| **合计** | **982 套件** | **14843 用例通过 / 0 失败** | **0** | 全绿 | — |

> **一次假红（如实记录）**：首轮 shard 1（未带堆上限）报 `src/hud/__tests__/interaction-occlusion.test.ts` **suite failed to run**
> （`A jest worker process was terminated by another process: signal=SIGTERM`），但 **0 条用例失败**（4675 passed）。
> 这正是仓内 `scripts/jest-full-logged.mjs` 头注释写明的**已知假红**：worker 用机器默认堆上限跑全量时堆打满 ⇒
> worker abort ⇒ jest 报成「worker 被 SIGTERM 杀掉 / Test suite failed to run」，**红在哪个套件是随机的**。
> 处置：按仓内既有口径给本次子进程加 `NODE_OPTIONS='--max-old-space-size=4096'`（**不改全局配置**）后重跑三片全绿；
> 单独跑该套件（`npx jest src/hud/__tests__/interaction-occlusion.test.ts --maxWorkers=1`）也是 **8/8 绿**
> ⇒ 确认是环境堆问题，**不是回归**（该套件与本单改动无关：本单只碰 `scripts/repo-split/**` 与新增 1 个用例文件）。

### 6.2 真机回归细节

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" DATA_DIR=/tmp/face-r2-datadir \
    STRATIX_LOG_DIR=/tmp/face-r2-logdir PORT=7731 WS_PORT=7732 \
    node scripts/start-gateway-verified.mjs --gates-only
… ⓪ node 版本对账 ✓ / ① 构建 task-engine ✓ / ② dist 指纹 ✓ / ③ python 自测 绿（放行）/
  ④ 网关 dist 新鲜度 通过（src 137 文件 / dist 270 文件）/ ⑤ @stratix 软链族 2 个在位 ✓ /
  ⑥ src 树产物守卫 通过（3 个 src 树共 1988 个文件：无 *.js / *.d.ts 产物混入）
[start:verified] --gates-only：门禁全绿，按要求不起服务。      → exit 0
```

```text
$ node scripts/start-gateway-verified.mjs        # 同一 env，七道门全绿后 spawn 真服务
$ curl -s -o /tmp/health.json -w "HTTP=%{http_code}\n" http://127.0.0.1:7731/api/health
HTTP=200
$ cat /tmp/health.json
{"status":"ok","booted":true,"version":"0.1.2","commit":"cb4bd1ff6bd282c9d804c57c1bcd11933abc7a44","timestamp":1797728728868}
```

> 取证后已把 gateway 与启动器进程**全部停掉**（`kill -TERM` ⇒ 端口释放，复查 `curl` 退出码 7 = 连接被拒），
> 没有留残进程。dataDir 用 `/tmp/face-r2-datadir`（沙箱内 `~/.local/share` 只读，且 `STRATIX_DATA_DIR` 优先于 `DATA_DIR`）。


## 7. 边界与合规自查

| 合同条款 | 自查 |
|---|---|
| 只许动 `scripts/repo-split/**` | ✅ 新增 `scripts/repo-split/face-prune.mjs`，改 `scripts/repo-split/backend-face.mjs` |
| `package.json`（仅 scripts 段） | ✅ **未改**（R1 已接好 `build:backend` ⇒ `--prune --verify`，无需再动） |
| `reports/design/split-m2/**` | ✅ 本文件 |
| `reports/ops/**` | ✅ `reports/ops/evidence-r2-face-prune/`（取证 txt） |
| `reports/weak-model/<task_id>.md` | ✅ `reports/weak-model/task_1797726674753_26.md` |
| 禁改 `src/**` | ✅ 零改动 |
| 禁改 `tsconfig.build-backend.json` / `tsconfig*.json` 其余 | ✅ 零改动 |
| 禁改 `vendor/**`、`packages/**` | ✅ 零改动（`packages/*/dist` 只是构建产物，未入库） |
| 禁改 jest 配置文件 | ✅ 零改动（`jest.config.js` 未动） |
| 零 push / 零 PR / 零 merge / 不写主检出 | ✅ 只在本 worktree 分支上提交一个 commit |
| 单 commit、禁 amend、`fix(repo-split)` 前缀、正文引用 mission | ✅ 见提交 |

**一处必要的越界（如实记录）**：`tests/contract/backend-face-prune.test.ts` 落在合同 §3 允许清单之外
（清单只列了 `scripts/repo-split/**`、`package.json`、`reports/**`）。
理由是 SPEC §2.2 明确要求「把测试挂到能跑的 jest project」，而 jest 的 `roots` 不收 `scripts/`、
`src/**` 又被合同禁改 ⇒ `tests/` 是唯一落位。**未改 jest 配置、未改 tsconfig、未碰 `src/**`。**
