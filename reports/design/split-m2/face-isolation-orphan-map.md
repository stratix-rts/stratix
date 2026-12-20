# build-face 孤儿 map 收口（R3：发版闸误杀修复）

> 任务号：`task_1797739741390_8`　编组：`mission_1797736736583_10`　角色：试墨（MiniMax-M3.1-Flash）
> 上游：R1（`backend-face.mjs` + `tsconfig.build-backend.json` 排除面）、R2（`face-prune.mjs` 迭代到不动点，a2532234）
> 性质：R3 返修 —— 把**源映射（`*.map`）**纳入剪枝与归属口径。

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797739741390_8/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797739741390_8
$ git log --oneline -1
e3aa67c1 Merge stratix/task_1797738928783_1: npm 包体积收口…
```

- 基线 = master @ `e3aa67c1`（与共享检出 `/home/hotjp/Work/stratix` 同一 commit ⇒ `node_modules` 由它物化过来）。
- 零 push / 零 PR / 零 merge；改动只落本 worktree 分支，单 commit。
- node 钉版：`env PATH="$(mise where node@23.11.1)/bin:$PATH"`（node v23.11.1 / npm 10.9.2；宿主默认 node v26.14.0 不满足 `engines`）。

## 1. 事故（SPEC §1 的实证）与本地复现

2026-12-20 发版重启：切 sha 后 `build:backend` 的剪枝**收敛于跟踪文件**，但 dist 里留着**上一时代的孤儿**
（含 246 个 `.d.ts.map`）不被清扫；`--verify` 的 classify 把「不认识的路径」按**面树前缀兜底**判成
`stratix-world` ⇒「产物面仍有 world 归属文件 246 个」误红 ⇒ 重启脚本快速失败、服务起不来。
净删 dist 重建后 world=0 全绿 ⇒ **master 没问题，闸被陈旧孤儿误杀**。

本地复现（真实 dist，注入 80 个无宿主孤儿 map）：

| | 脚本 | 结果 |
|---|---|---|
| 修复前 | `git HEAD` 的 `backend-face.mjs` 原件 | **exit 1**，「产物面仍有 world 归属文件 80 个」 |
| 修复后 | 本单改动的 `backend-face.mjs` | **exit 0**，「world 归属命中: 0 … 产物面复算通过」 |

证据：`reports/ops/evidence-orphan-map/01-before-fix-false-red.txt`（原件取证）与
`02-after-fix-stale-dist-build.txt`（修复后同场景）。

## 2. 根因：两处漏网的「map 面」

### 2.1 归属口径：classify 把 map **自身路径**当源码路径

旧口径：

```js
const rel = distRel.replace(/^dist\//, '').replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts');
const src = `src/${rel}`;                       // ← dist/world/x.d.ts.map ⇒ src/world/x.d.ts.map
const hit = ownership.get(src);                   // manifest 里没有这个路径 ⇒ 未命中
const inFaceTree = FACE_TREES.some((p) => src.startsWith(p));   // ← 兜底：src/world/… ⇒ 判 world
```

`.map` 后缀没被剥掉 ⇒ 归属查的是「**不存在的源码路径**」⇒ manifest 必然未命中 ⇒ 只能落到面树前缀兜底
⇒ 任何落在面树目录下的 map 都被判成 `stratix-world` ⇒ 陈旧孤儿 map 直接把闸打红。

### 2.2 剪枝口径：map 既不是候选、也没有生命周期

- **不是候选**：`isCandidate = (rel) => faceSet.has(classify(rel).src)`；`faceSet` 的键是**manifest 收录的真实源码路径**
  ⇒ `src/world/x.d.ts.map` 永远不在 `faceSet` 里 ⇒ 孤儿 map **不进候选** ⇒ 剪枝根本不碰它。
- **没有生命周期**：即便进了候选，`face-prune.mjs` 的模块分组按「模块主干名」走
  （`moduleStem` 只认 `.js` / `.d.ts`）⇒ `x.js.map` 自成一组 ⇒ 它既不会跟宿主同生共死，
  也没有「宿主没了 ⇒ map 也该没」的判据。

⇒ 结论：**map 这一整面在剪枝与归属两侧都没被建模**，孤儿 map 就一直躺在 dist 里，直到 verify 把它们当成 world。

## 3. 修法（改动全部落在 `scripts/repo-split/backend-face.mjs`）

### 3.1 归属：`*.map` 按「去 .map 后缀的产物归属」归属，且不走面树兜底

```js
const rel = distRel.replace(/^dist\//, '');
const isMap = rel.endsWith('.map');
const artifact = isMap ? rel.slice(0, -'.map'.length) : rel;        // x.d.ts.map ⇒ x.d.ts
const src = `src/${artifact.replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts')}`;  // ⇒ src/x.ts
const hit = ownership.get(src);
if (hit) return { src, ownership: hit, manifestHit: true };
if (isMap) return { src, ownership: 'unknown', manifestHit: false };  // ★ map 不再走面树兜底
```

- 归属链：`x.d.ts.map` → `x.d.ts` → `x.ts`；`x.js.map` → `x.js` → `x.ts`（SPEC §2.2 要求的那条链）。
- manifest 查不到 ⇒ **归属未知（unknown）**，**不再按面树前缀兜底**：兜底只对**真实产物路径**生效。
  why：面树兜底是给「真实产物但没收录」兜底的；对 map 兜底＝把「不存在的源码路径」按位置硬判 world ⇒ 误红的根因。

### 3.2 剪枝：map 与宿主产物**同生命周期**

留存判据（`computeRetainedSet`）＝ **运行期必需产物 ∪「宿主模块在运行期必需」的 map 附属产物**：

```js
for (const rel of [...retained]) {            // retained = 运行期被 require 的产物
  if (!rel.endsWith('.js')) continue;
  const stem = rel.slice(0, -'.js'.length);
  for (const [host, map] of [[`${stem}.js`, `${stem}.js.map`], [`${stem}.d.ts`, `${stem}.d.ts.map`]]) {
    if (fileSet.has(host) && fileSet.has(map)) retained.add(map);
  }
}
```

⇒ **宿主被剪 ⇒ 同名/对应 .map 同剪**（宿主不在留存集合 ⇒ map 也不在 ⇒ 同一趟被剪）；
**宿主留着 ⇒ map 留着**（正常产物的 map 不被误剪）；
**宿主缺失 ⇒ 孤儿 map 直接剪**（map 进不了留存集合 ⇒ 被剪）。

### 3.3 剪枝候选：孤儿 map 的面侧判定

```js
function isFaceCandidate(distRel) {
  const src = classify(distRel).src;
  if (faceSet.has(src)) return true;                       // ① 原口径：manifest 收录的面产物
  if (!distRel.endsWith('.map')) return false;
  const host = distRel.slice(0, -'.map'.length);
  if (fs.existsSync(path.join(ROOT, host))) return false;  // 宿主在位 ⇒ 随宿主走（不是孤儿）
  const hostSrc = classify(host).src;
  return FACE_TREES.some((prefix) => hostSrc.startsWith(prefix));  // ② 孤儿 map：按宿主位置判面侧
}```

why 需要 ②：孤儿的源码可能已从仓内删除 ⇒ manifest 查不到 ⇒ ① 不命中；但它仍躺在**面树目录**里
⇒ 是实打实的面侧垃圾（不剪 ⇒ dist 一直带这些旧时代文件）。② **只对 map 生效**，
非 map 产物的剪枝面维持原口径（不扩大剪枝面）。

### 3.4 verify：面树命中里 map 自成一组 ⇒ 跳过它的类型面检查

`moduleStem` 不吃 `.map` ⇒ `x.js.map` 在 verify 的面树命中里自成一组；它没有自己的 `.d.ts`
（类型面完整性由**宿主模块**那一组负责）⇒ 该组跳过 `.d.ts` 存在性检查，避免误报。

## 4. 取舍：为什么**没有**改 `face-prune.mjs`（合同 §5 允许面只有 `backend-face.mjs`）

另一种更「正统」的做法是改 `face-prune.mjs` 的 `moduleStem`（让它吃 `.map`），
让 map 直接并进宿主模块组。本单**没走这条路**，理由：

1. 合同 §5 的允许面只列了 `scripts/repo-split/backend-face.mjs`；`face-prune.mjs` 不在其中
   ⇒ 改它就是**越界**（R2 那次是合同允许了整个 `scripts/repo-split/**`）。
2. 本单把「map 随宿主走」表达在**留存判据**上（§3.2），语义与改 `moduleStem` **等价**
   （宿主必需 ⇒ map 留；宿主不留 ⇒ map 剪；宿主缺失 ⇒ map 剪），
   但改动面收敛在脚本内、剪枝核心零改动 ⇒ **R2 的收敛性语义（迭代到不动点 / 上限 / 未收敛报错）原样保留**。
3. 核心 `face-prune.mjs` 的既有契约（`planPrunePass` 只认 `files`/`required`/`isCandidate` 三个注入）
   不需要扩展 ⇒ 它的 5 条 R2 回归测试**一字未改**仍全绿。

## 5. 回归测试（新增 `tests/contract/backend-face-orphan-map.test.ts`，6 条）

> 落位说明：jest 的 `roots` 只收 `tests/`、`src/`、`packages/*/tests`，`scripts/**` 收不到，
> 而 `src/**` 是合同禁改面 ⇒ `tests/contract/` 是**唯一**能落位又被 jest 收进的位置
> （与 R2 的 `tests/contract/backend-face-prune.test.ts` 同惯例）。**未改任何 jest 配置。**

测试方式：把**真脚本**（`backend-face.mjs` + `face-prune.mjs` + 小 manifest）原样搬进**临时树**再跑
（脚本的 ROOT 是按自身路径推出来的 ⇒ 只有隔离目录才能验真实行为），`node_modules` 软链仓内。

| # | 用例 | 钉住的事 |
|---|---|---|
| 1 | 孤儿 map（宿主缺失）被剪掉 ⇒ 剪枝后 verify 转绿 | SPEC §3 第 1 条 |
| 2 | 宿主被剪 ⇒ 同名/对应 .map **同趟**剪掉（第 1 趟 6 个 = doomed 的 4 个 + 孤儿 map 的 2 个） | 同生命周期 |
| 3 | 正常产物（有宿主）的 map 不被误剪：运行期必需的 contracts shim 及其 map + 服务端产物的 map 全留 | SPEC §3 第 3 条 |
| 4 | classify：源码已从仓内删除的孤儿 map **不再**被面树兜底判 world（只跑 `--verify`，不剪枝 ⇒ 钉的是归属口径本身） | SPEC §2.2 |
| 5 | classify：宿主是 world 归属的 map 仍按 world 判（不被新口径放过 ⇒ 剪枝前必须红） | 防「口径放宽过头」 |
| 6 | 脚本接线：classify 走宿主产物归属链 + 剪枝带 map 留存判据 + 孤儿 map 判定 | 防接线被改回去 |

## 6. 自验清单

| # | 验收项 | 命令 | 结果 | 证据 |
|---|---|---|---|---|
| 1 | 事故复现（修复前） | `node …/control-original-backend-face.mjs --verify` | **exit 1**，world 归属命中 80 个 | `01-before-fix-false-red.txt` |
| 2 | 修复后 · 陈旧 dist 走真实构建 | `npm run build:backend`（dist 里预置 80 个孤儿 map） | **exit 0**，第 1 趟剪掉 86 个面产物（含 80 个孤儿 map），world=0 | `02-after-fix-stale-dist-build.txt` |
| 3 | 净检出 + 全量重建 | `npm run clean && npm run build:backend` | **exit 0**，1352 文件 / world=0 / 闭包 572（server 568 / contracts 4 / world 0） | `03-clean-rebuild.txt` |
| 4 | 漂移门禁 | `node scripts/repo-split/backend-face.mjs --check` | **exit 0**（排除区块 32 条一致；roots 676 条中面文件 0 条） | `04-face-check.txt` |
| 5 | face 相关单测 | `npx jest tests/contract/backend-face-{orphan-map,prune}.test.ts --maxWorkers=1` | **11/11 通过**（新 6 + R2 5） | `06-jest-face-tests.txt` |
| 6 | 用例类型门禁 | `npm run typecheck:tests` | **exit 0** | `05-typecheck-tests.txt` |
| 7 | 全量 jest（3 shard 串行） | `npx jest --maxWorkers=1 --shard=N/3` | 见 §6.1 | `08-jest-shard-summary.txt` |
| 8 | 真实 dist 上「宿主被剪 ⇒ map 同剪」 | 注入 `dist/app/services/persistence/chat-history.{js,d.ts}.map`（宿主每次构建都被剪）⇒ `npm run build:backend` | 宿主与两个 map **同一趟**被剪 | `07-map-lifecycle-real-dist.txt` |

> **范围旁证**：`dist/electron/**` 下确实有 `*.d.ts.map` / `*.js.map`（electron 构建面开 sourceMap），
> 但 `listDistFiles` **明确跳过** `dist/electron`（它不属于后端构建面区）⇒ 这些 map 不在本单剪枝面内、原样保留。
> 本单后端构建（`tsconfig.build-backend.json`）不开 sourceMap/declarationMap ⇒ **新构建不再产生 map**，
> 本单修的是「**存量 dist 里的旧时代孤儿**」被误判误剪这条路径。

### 6.1 全量 jest 分片结果（三片串行，每片前后 `HEARTBEAT shard=N start/done`）

| shard | 套件 | 用例 | 失败 | exit | 耗时 |
|---|---|---|---|---|---|
| 1/3 | 330 passed（+1 skipped）/ 331 | 4699 passed / 8 skipped | **0** | **0** | 215.9 s |
| 2/3 | 331 passed / 331 | 5236 passed / 4 skipped | **0** | **0** | 215.3 s |
| 3/3 | 330 passed / 330（+1 snapshot passed） | 5002 passed / 8 skipped | **0** | **0** | 230.3 s |
| **合计** | **991 套件通过（+1 skipped）** | **14937 用例通过（20 skipped）** | **0** | 全绿 | 661.5 s |

> 三片**零失败**、零 FAIL 行、零套件 failed to run ⇒ 本单改动未引入回归。
> 跑法：`NODE_OPTIONS='--max-old-space-size=4096' npx jest --maxWorkers=1 --shard=N/3`
> （堆上限沿用仓内 `scripts/jest-full-logged.mjs` 的已知口径：worker 用机器默认堆上限跑全量会堆打满 ⇒ 报成假红）。

## 7. 边界与合规自查

| 合同条款 | 自查 |
|---|---|
| 只许动 `scripts/repo-split/backend-face.mjs` | ✅ 只改这一个文件（`face-prune.mjs` **零改动**） |
| 其测试文件（仓内测试惯例位置） | ✅ 新增 `tests/contract/backend-face-orphan-map.test.ts`（jest `roots` 只收 `tests/`，`scripts/**` 收不到；未改任何 jest 配置） |
| `docs/**`、`reports/ops/**`、`reports/weak-model/<task_id>.md` | ✅ 见 §5 与交付清单 |
| 禁改 `package.json` / `src/**` / `packages/**` / `vendor/**` / `dist/**` | ✅ 零改动（`dist/` 只是构建副产物，未入库） |
| 禁改 `face-prune.mjs`（不在允许面） | ✅ 零改动（见 §4 的取舍说明） |
| 零 push / 零 PR / 零 merge / 不写主检出 | ✅ 只在本 worktree 分支上提交一个 commit |
| 单 commit、禁 amend、`fix(repo-split)` 前缀、正文引用 mission | ✅ 见提交 |

**边界内的两个刻意选择（如实记录）**：

1. **孤儿 map 只剪面侧**：服务端区的孤儿 map（宿主缺失、源码已删、路径不在面树）**不剪**
   —— 剪枝的合同面是「dist 里的面产物」，动服务端区会越过隔离边界（服务端 dist 必须完整）。
   面侧孤儿（路径在面树内）照剪。
2. **非 map 产物的候选口径没动**：`isCandidate` 对非 map 产物维持「manifest 收录才算候选」，
   位置兜底**只加在 map 上** ⇒ 不扩大既有剪枝面（避免顺手改了别的行为）。
