# 战报：task_1798702136223_1 · dev-fallback 补齐 World 根级 Babylon 依赖，恢复 server 类型基线

## 开工自检

```
$ node /home/hotjp/Work/stratix-autopilot/bin/stratix.js version --json
{"cliVersion":"0.1.5","face":"ops","offline":true}   EXIT=0
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798702136223_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798702136223_1
```

server 基线 `58ff2e66`（autopilot-master）· World `41685b19` · 交付仓 = 本 worktree，未碰主检出 / World 主检出。

## 一句话结论

红基线是**三层**叠出来的，只补一层都绿不了：

1. **物化集合**没覆盖 World **根级** Babylon 面（`adapters/babylon/*`、`spike/babylon-poc/*.json`）；
2. **根级缓存布局**把 `.dev-fallback/{adapters,spike}` 做成**整目录软链** ⇒ World 同名子目录无处可放（连带撞穿透守卫，一份都物化不出来）；
3. **TS 按文本路径解析** World 副本里的相对 import ⇒ 只在缓存里放一份**不够**，主仓根还得有「并列位」。

三层一起修后，`npm run typecheck` 从 **12 行错 → 0 错**。

## 旧基线（红）原文摘要

```
$ STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run typecheck
[sync-dev-fallback] pretypecheck=sync:dev-fallback 成功，编译 12 行错：
src/world/dev/babylon-3d-dev-main.ts(37,8): error TS2307: Cannot find module '../../../adapters/babylon/index' or its corresponding type declarations.
src/world/dev/babylon-3d-dev-main.ts(532,34): error TS7006: Parameter 't' implicitly has an 'any' type.
src/world/dev/babylon-3d-dev-main.ts(646,32): error TS7006: Parameter 't' implicitly has an 'any' type.
src/world/perf/knob-order.ts(1,23): error TS2307: Cannot find module '../../../spike/babylon-poc/knobs.json' or its corresponding type declarations.
src/world/perf/knob-order.ts(2,24): error TS2307: Cannot find module '../../../spike/babylon-poc/src/quality-presets.json' or its corresponding type declarations.
src/world/scenes/babylon/adaptive-quality-host.ts(2,23): error TS2307: Cannot find module '../../../../spike/babylon-poc/knobs.json' or its corresponding type declarations.
src/world/scenes/babylon/projection.ts(1,40): error TS2307: Cannot find module '../../../../adapters/babylon/gem-palette' or its corresponding type declarations.
src/world/scenes/babylon/quality.ts(1,24): error TS2307: Cannot find module '../../../../spike/babylon-poc/src/quality-presets.json' or its corresponding type declarations.
src/world/scenes/babylon/town-scene.ts(2,55): error TS2307: Cannot find module '../../../../adapters/babylon/scene-runtime' or its corresponding type declarations.
src/world/scenes/babylon/workstation-camera.ts(1,55): error TS2307: Cannot find module '../../../../adapters/babylon/scene-runtime' or its corresponding type declarations.
src/world/scenes/babylon/workstation-scene.ts(2,55): error TS2307: Cannot find module '../../../../adapters/babylon/scene-runtime' or its corresponding type declarations.
src/world/scenes/babylon/zoom.ts(1,55): error TS2307: Cannot find module '../../../../adapters/babylon/scene-runtime' or its corresponding type declarations.
```

**口径说明（与派单面差 1 条，如实记）**：派单面记的是「11 错」，本单在同一基线上实测 **12 行错 = 10 条 TS2307（缺模块，5 个不同模块、10 个 import 站点）+ 2 条 TS7006（伴生 implicit any）**。差额出在「隐式 any」那两条是否单列；下文一律以本单实测原文为准。

## 根因（逐层取证）

### ① 物化集合缺 World 根级那批文件

`scripts/sync-dev-fallback.mjs` 的 `WORLD_DIRS`（`src/{electron,hud,world,spike,app}`）、`WORLD_EXTRA_FILES`、`WORLD_EXTRA_DIRS` 三张白名单里**没有任何根级路径** ⇒ World 的 `adapters/babylon`、`spike/babylon-poc` 从来没进过物化集合。

### ② 根级缓存布局：整目录软链把 World 同名子目录挡在门外

`CACHE_ROOT_ANCHORS = ['spike','vendor','assets','adapters']` 全部落成**整目录软链**（`.dev-fallback/adapters -> ../adapters`）⇒ 缓存里 `adapters` 这个名字**就是主仓自己的 `adapters/`**，World 的 `adapters/babylon` 放不进去；就算硬塞，`writesThroughSymlink` 穿透守卫会把它整条拒掉（实测日志：「跳过 …：缓存落点穿透锚点软链」）。

### ③ 关键取证：TS 按**文本路径**解析，不按 realpath

这一层是本单真正的坑，**SPEC 的「缓存里放一份就够」设想在这里不成立**：

```
$ npx tsgo -p tsconfig.native.typecheck.json --noEmit --traceResolution
======== Resolving module '../../../adapters/babylon/index' from
   '<worktree>/src/world/dev/babylon-3d-dev-main.ts'. ========
Loading module as file / folder, candidate module location
   '<worktree>/adapters/babylon/index', target file types: TypeScript, JavaScript, Declaration, JSON.
Directory '<worktree>/adapters/babylon' does not exist, skipping all lookups in it.
======== Module name '../../../adapters/babylon/index' was not resolved. ========
```

- 候选位置逐字是 **`<仓根>/adapters/babylon/...`**（不是 `<仓根>/.dev-fallback/adapters/babylon/...`）；
- 换成真 `tsc` 5.9.3 同款结论（`<worktree>/spike/babylon-poc/knobs.json` 同样只探仓根）；
- 机理：World 副本经 `src/world -> ../.dev-fallback/src/world` 目录软链进 TS 工程，**TS 不把「经软链到达的包含文件」realpath 化再解相对路径** ⇒ `..` 是**文本**回退，落点是**主仓根**。

⇒ 结论：World 根级内容必须能在**主仓根这一层**解析到。缓存是「副本库」，**不等于**「解析位置」。

## 修法（`scripts/sync-dev-fallback.mjs`）

### ① 物化集合：新增根级最小闭包白名单

```js
const WORLD_ROOT_ITEM_FILES = [
  'adapters/babylon/index.ts',
  'adapters/babylon/gem-palette.ts',
  'adapters/babylon/scene-runtime.ts',
  'spike/babylon-poc/knobs.json',
  'spike/babylon-poc/src/quality-presets.json',
];
```

按 **import 闭包**逐条核对，不是整包搬：

- `adapters/babylon/index.ts` 只 re-export 另外两份；那两份**零 import**（纯结构化类型声明，引擎由调用方注入）⇒ 闭包 = 3 份 `.ts`。`README.md` / `DamagedHelmet.glb` / bench 结果 / 公共素材**一律不搬**；
- `spike/babylon-poc/knobs.json`（被 `src/world/perf/knob-order.ts` + `src/world/scenes/babylon/adaptive-quality-host.ts` import）与 `spike/babylon-poc/src/quality-presets.json`（被 `src/world/scenes/babylon/quality.ts` import）都是**纯数据**、无引用 ⇒ 闭包 = 2 份 JSON。POC 的 `public/` / `results/` / `scripts/` **不搬**。

### ② 根级缓存布局：真实缓存目录 + 子项级反向锚点

`CACHE_ROOT_ANCHORS` 从数组改成**带形态**的映射：

| 根 | 形态 | 理由 |
|---|---|---|
| `vendor` / `assets` | `whole-dir`（整目录软链，**保持原样**） | 未受影响的根锚点 |
| `spike` / `adapters` | `item-anchored`（**真实目录 + 子项级软链**） | World 同名子目录要有地方放 |

`ensureItemAnchoredRoot()` 的行为：

- 旧形态（整目录软链）⇒ **只删软链本体**换成真实目录（主仓活树一个字节不动）；
- 主仓自有子项逐个软链回主仓活树：`.dev-fallback/adapters/phaser -> ../../adapters/phaser`、`.dev-fallback/spike/bench -> ../../spike/bench`、`.dev-fallback/spike/vendor -> ../../spike/vendor` …（含 `spike/.gitignore`、`spike/package.json` 等根级**文件**子项）；
- 主仓已有同名子项 ⇒ **主仓优先**：上一轮物化进来的 World 副本让位，改成锚点。

### ③ 主仓根并列位软链（解析位置补齐）

物化完成后，在主仓根建**指回缓存**的软链：

```
adapters/babylon    -> ../.dev-fallback/adapters/babylon
spike/babylon-poc   -> ../.dev-fallback/spike/babylon-poc
```

- 为什么用软链不用实体副本：实体副本会在主仓活树里长出**未跟踪实体文件**（旧机制的老坑：WIP 快照误收 286 份）；软链只有**一条未跟踪条目**，实体字节仍只有缓存那一份（单一事实源，清理面收敛在缓存内）；
- 主仓根级已有**自有**同名子项 ⇒ World 那份**不物化**、并列位软链**不建**（主仓优先，不覆盖主仓自有文件）；
- World 那份被撤 ⇒ 缓存整棵清掉、并列位软链**回收**。

### ④ 清理守卫加固：不得顺软链删主仓文件

旧形态下 `.dev-fallback/spike` 是整目录软链 ⇒ 清理循环 `listFiles(cacheRoot/'spike/vendor/ply2d/package')` 会**顺着软链枚举主仓活树**，把主仓未跟踪文件当残留删掉。现在清理前加**穿透守卫**（`writesThroughSymlink`）⇒ 只清缓存里的非 wanted 残留，不碰主仓。

## 双仓夹具（`src/app/__tests__/sync-dev-fallback-root.test.ts`，6 钉全绿）

临时双仓（server 有自有 `adapters/phaser` / `spike/bench` / `spike/vendor/ply2d`；World 有 `adapters/babylon` / `spike/babylon-poc`，且**故意**也有同名 `adapters/phaser` / `spike/bench`），**真跑脚本本体**（脚本按自身位置推仓根 ⇒ 复制到哪就是哪）：

| 钉 | 断言 | 结果 |
|---|---|---|
| ① | 两边子项**同时可解析**：server 自有子项逐链回主仓活树（realpath 相等）、World 物化子项落并列路径（缓存里是实体文件、字节逐字等于 World）、主仓根并列位软链 realpath 指向缓存 | ✅ |
| ② | **主仓自有文件字节不变**：主仓 `adapters/phaser/SpriteStack.js` / `spike/bench/run-bench.mjs` 前后逐字一致；缓存里那份解析到的是**主仓自己**那份；World 同名内容**没被搬进**（全树文本扫不到 `world-owned-phaser` / `world-only-bench`） | ✅ |
| ③ | **重复运行不漂移**：两次跑完 `materializationDigest` / `fileCount` / `rootItemLinks` 一致，缓存树快照（路径 + 形态 + 软链目标 + 实体字节 sha256）逐项一致，`git status --porcelain` 一致 | ✅ |
| ④ | **删除 World 旧物化后缓存可清理且不碰主仓**：World 侧真删 `adapters/babylon` 并提交 ⇒ 再跑 ⇒ 缓存里那份消失、并列位软链被回收、主仓自有文件字节不变；World 还在的 `spike/babylon-poc` 照旧在位 | ✅ |
| ⑤ | **缓存清理不顺软链删主仓文件**：主仓 `spike/vendor/ply2d/package/dist/untracked-in-server.js`（未跟踪）连跑两次仍在 | ✅ |
| ⑥ | **同名冲突主仓优先**：主仓根级已有自有 `adapters/babylon/` ⇒ World 那份**不物化**、**不建**并列位软链、清单里不含 World 那几份，主仓那份字节不变 | ✅ |

## 验收证据

### 主验收：合同命令原样跑，0 错

```
$ STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run typecheck
> stratix@0.1.5 pretypecheck
> npm run sync:dev-fallback
[sync-dev-fallback] 缓存根 adapters：真实目录 + 子项级锚点（1 项）
[sync-dev-fallback] 缓存根 spike：真实目录 + 子项级锚点（7 项）
[sync-dev-fallback] 并列位软链 adapters/babylon -> ../.dev-fallback/adapters/babylon（kept）
[sync-dev-fallback] 并列位软链 spike/babylon-poc -> ../.dev-fallback/spike/babylon-poc（kept）
[sync-dev-fallback] world 仓 = /home/hotjp/Work/stratix-world @ 41685b19
[sync-dev-fallback] 已镜像 461 份副本进 .dev-fallback/ 缓存（不进 git）
> stratix@0.1.5 typecheck
> npm run build:task-engine && tsgo -p tsconfig.native.typecheck.json --noEmit
（无任何诊断输出）        EXIT=0
```

副本数 456 → **461**（+5 = 根级最小闭包）。

### 其它门禁

| 项 | 命令 | 结果 |
|---|---|---|
| 测试面类型 | `STRATIX_WORLD_PATH=… npm run typecheck:tests` | **0 错**（EXIT=0） |
| 合同点名的 4 套定向 jest | `npx jest src/app/__tests__/sync-dev-fallback-root.test.ts src/app/__tests__/materialized-owned-files.test.ts src/app/__tests__/task-delivery-verification-environment.test.ts src/app/__tests__/delivery-gate-world-path.test.ts --runInBand` | **4 suites / 35 tests 全绿** |
| 全量 jest（冷缓存） | `node scripts/jest-full-logged.mjs --log-dir .stratix-scratch --json … --heap-mb 4096` | 见下「全量 jest」 |
| dev 回退树逐条可核对 | `node scripts/repo-split/contract-parity-check.mjs` | ✓ **461/461 条**：清单 blob = World 仓跟踪 blob = 工作树内容哈希 |

`contract-parity-check` 另有 1 条**既存**红（`@stratix/contracts` 的解析口径两侧不一致：server=`packages/contracts/src/index.ts` vs world=`./packages/contracts/src/index.ts`）—— 与本单改动面无交集（jest/tsconfig 别名，未动），如实记。

### 全量 jest（冷缓存 · 堆上限 4096MB）

```
$ node scripts/jest-full-logged.mjs --log-dir .stratix-scratch --json .stratix-scratch/jest-full.json --heap-mb 4096
--- jest 全量跑摘要 ---
退出码：0
耗时：603.2 s
jest 参数：--testPathIgnorePatterns /node_modules/ /dist/ /tests/texture-management/ --cacheDirectory /tmp/jest-gate-cold-20261231-153939-3636

Test Suites: 1 skipped, 945 passed, 945 of 946 total
Tests:       18 skipped, 13317 passed, 13335 total
Snapshots:   1 passed, 1 total
Time:        602.752 s

--- FAIL 套件：0（本次无失败套件）---
```

**0 红**（1 个套件 / 18 个用例 skip 是仓内既有 skip，与本单无关）。

证据落盘（可随交付核对，不留悬空引用）：
`reports/weak-model/evidence/task_1798702136223_1-jest-full.json`（解析结果，含全部套件名）、
`…-jest-full-summary.txt`、`…-typecheck.txt`（合同命令原样输出，0 条 TS 诊断）。

### 真仓库幂等复核（连跑两次）

```
$ node scripts/sync-dev-fallback.mjs --world /home/hotjp/Work/stratix-world   # ×2
digest1=sha256:2e9834d2e06cb4b65f7bca618bdd792f72ce33386bb77302235d639a5b002f1b
digest2=sha256:2e9834d2e06cb4b65f7bca618bdd792f72ce33386bb77302235d639a5b002f1b
tree1=eea511e0619e106f0199def3a17ff72c7b71b28be98b238e304f057db4940614
tree2=eea511e0619e106f0199def3a17ff72c7b71b28be98b238e304f057db4940614
IDEMPOTENT=OK
```

主仓活树的 tracked 改动面只有 `scripts/sync-dev-fallback.mjs`（`git diff --name-only HEAD`），主仓自有根级文件字节不变
（`adapters/phaser/SpriteStack.js` = `823c2a0f…`、`spike/vendor/ply2d/package/dist/cache.js` = `e9f2ef97…`）。

## 运行时与基线漂移

- **运行时**：脚本仍**只读** World（不写对端仓一个字节）。主仓工作树里多出**两条未跟踪软链**（`adapters/babylon`、`spike/babylon-poc`）——它们指向 `.dev-fallback/` 缓存里的实体副本，是 §③ 的解析位置载体。交付面按「untracked 腿」口径**单列留痕**（`observed_untracked` / `outOfScopeUntracked`），**不判越界**；收尾快照的暂存范围吃**生效写范围** ⇒ 这两条软链不会被卷进 WIP 提交。
- **基线漂移**：`scripts/repo-split/dev-fallback-manifest.json` 仍由脚本改写（`worldCommit` 随 World HEAD、`fileCount` 461、新增 `rootItemLinks` 留痕），自身仍走 **skip-worktree** ⇒ 对 git 隐形（物化拥有面语义不变）。清单里每份副本都记**真实 World 来源 blob sha**（`git ls-files -s` 口径），可逐条对账。
- **World 仓零改动**：本单没动 `/home/hotjp/Work/stratix-world` 一个字节。

## 一次通过率待父复核

父会话会独立复跑：类型检查（合同命令原样）、定向 4 套、全量 Jest。本单自查结果见「验收证据」；**一次通过率待父复核**（本单未在父会话的自动驾驶环境复跑过，只在本 worktree + 本机 World 检出上验过）。

## 交付物与边界

| 路径 | 性质 |
|---|---|
| `scripts/sync-dev-fallback.mjs` | 本单改动（物化集合 + 根级缓存布局 + 并列位 + 清理守卫） |
| `src/app/__tests__/sync-dev-fallback-root.test.ts` | 本单新增（双仓夹具 6 钉） |
| `reports/weak-model/2026-12-31-task_1798702136223_1-dev-fallback-babylon-root.md` | 本单新增（本报告） |
| `reports/weak-model/evidence/task_1798702136223_1-{jest-full.json,jest-full-summary.txt,typecheck.txt}` | 本单新增（门禁证据落盘，避免引用会被清理的临时日志） |
| `scripts/repo-split/dev-fallback-manifest.json` | 脚本自身改写的**物化拥有**清单（skip-worktree ⇒ 对 git 隐形） |

未做（明确不做）：不改 World 仓；不改 server `src/world` 的 import；不改 tsconfig / vite / jest 配置；不复制 node_modules；不 push / PR / merge；不写主检出。
