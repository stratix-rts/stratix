# R2 根并列位物化忽略与 git status 清零（task_1798703868195_4）

- 任务号：`task_1798703868195_4`（SPEC R2，返修上一轮 `task_1798702136223_1` / commit `ef71f8d8914e997a4dfe5b775ba7c53b212827d2`）
- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798703868195_4/worktree`
- 分支：`stratix/task_1798703868195_4`（基线 = 上一轮交付 commit `ef71f8d8`，**从它续做**，不回滚其脚本 / 6 条双仓回归 / 报告）
- World 检出：`/home/hotjp/Work/stratix-world` @ `41685b19`（只读消费，未改）

## 一、上一轮问题（返修原因）

上一轮交付信封给出 `outOfScopeUntracked=[adapters/babylon, spike/babylon-poc]`，worktree `git status --short` 有两条 `??` 软链：

```
?? adapters/babylon
?? spike/babylon-poc
```

这两条是 `scripts/sync-dev-fallback.mjs` 在**主仓根**生成的「根级并列位」目录软链（指向 `../.dev-fallback/{adapters,spike}/…`）。
它们的来历与必要性（上一轮已论证、本轮保留）：TS（tsgo / tsc）按**文本路径**解析 World 副本里的相对 import
（`--traceResolution` 实测候选落点逐字是 `<仓根>/adapters/babylon/…`、`<仓根>/spike/babylon-poc/…`，**不含 `.dev-fallback/`**）
⇒ 只在缓存里放一份不够，主仓根必须有并列位。

问题是它们是**未跟踪物化产物**（字节只在 `.dev-fallback/` 里，实体不入库）却**没被任何忽略规则声明** ⇒
`git status` 恒有残留、WIP 快照会误收、交付面把未跟踪条目报成越界。上一轮靠「untracked 不判越界」的 G2 缺口放行，
板上 `mission_1798697507555_63` 正要堵这个漏洞 ⇒ 本单必须先自清。

**不准的做法**（本单明确避开）：删掉两条并列位让类型检查绕绿；或靠 `outOfScopeUntracked` 放行。

## 二、本轮改动（两个文件，均在合同写范围内）

### 1. `.gitignore`（tracked）—— dev-fallback 段**精确声明**两条并列位

在「副本缓存整目录」段之后新增独立小节（`.gitignore:177-192`）：

```
/adapters/babylon
/spike/babylon-poc
```

注释写清三件事（逐条对应合同要求）：

- **谁生成**：由 `scripts/sync-dev-fallback.mjs` 生成的根级并列位目录软链（World 根级 Babylon 面的物化产物）。
- **实体在哪**：字节只在 `.dev-fallback/` 里（`/.dev-fallback/` 已整目录忽略）⇒ 主仓根只是**指向缓存的软链**，单一事实源不变。
- **为何不能入库**：未跟踪的物化产物（实体副本入库 = 主仓活树长出实体文件，是旧机制的老坑）；
  且不被忽略时 `git status` 恒有 `?? adapters/babylon` / `?? spike/babylon-poc` 残留（WIP 快照误收 + 交付面报未跟踪越界）。

形态与精确性：

- **无尾斜杠**（gitignore 的「目录条目」匹配不了目录软链 —— 与仓内 `/src/{electron,hud,world,spike}` 段同一个探针实测坑）。
- **不得放宽**：`adapters/`、`spike/` 是**主仓自有**目录（`adapters/phaser` 的 SpriteStack 出面 import、`spike/bench` 的 bench 面、
  `spike/vendor/ply2d/package` 的入库 dist）⇒ 写成 `/adapters/*` 或 `/spike/*` 会把主仓自有的可追踪内容一起吞掉。
  故精确到子项名，且由用例钉死（见下）。

### 2. `src/app/__tests__/sync-dev-fallback-root.test.ts` —— 补两条回归（既有 6 条双仓回归全部保留）

- **夹具改造**：临时 server 仓的 `.gitignore` 改为**逐字取真实仓根 `.gitignore`**（原先是手抄的最小规则）。
  why：不取真实规则的话，「精确声明那两条」的断言只是在自证一份手抄件 —— 真实 `.gitignore` 被删改时测试照样绿。
  连带把「主仓活树里的未跟踪文件」挪到提交**之后**落盘 ⇒ 该文件恒为未跟踪，不受忽略规则影响（保住断言 ⑤ 的原意）。
- **新增断言 ⑦**（真实物化后，临时双仓夹具内）：
  - 两条并列位软链在位且指向缓存（`realpath` 核对）；
  - `git check-ignore -q --no-index adapters/babylon` / `spike/babylon-poc` 退出码 = 0（**精确规则命中**）；
  - `git status --porcelain` **不再出现**这两条并列位；
  - server 自有子项 `adapters/phaser`、`adapters/phaser/SpriteStack.js`、`spike/bench`、`spike/bench/run-bench.mjs`
    的 check-ignore 退出码 = 1（**不被这些规则吞掉**），且不出现在 status 里。
- **新增断言 ⑧**（直接核**真实仓根** `.gitignore`）：
  - 精确规则命中：`adapters/babylon` = 0、`spike/babylon-poc` = 0；
  - server 自有子项 + `spike/vendor/ply2d/package/dist/index.js`（上面那条否定规则刻意开口的入库面）= 1，不被误伤；
  - 规则文本**逐字钉住**：必须含 `/adapters/babylon` 与 `/spike/babylon-poc`，
    且**不得**出现 `/adapters/*`、`/spike/*`、`/adapters/`、`/spike/`（堵「放宽成整目录忽略」的退化）。

## 三、证据

### A. 真实 worktree：sync 真跑过之后，`git status` 不再有那两条 `??`

物化脚本真跑（本 worktree，`STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world node scripts/sync-dev-fallback.mjs`，退出码 0）：

```
[sync-dev-fallback] 并列位软链 adapters/babylon -> ../.dev-fallback/adapters/babylon（linked）
[sync-dev-fallback] 并列位软链 spike/babylon-poc -> ../.dev-fallback/spike/babylon-poc（linked）
[sync-dev-fallback] 已镜像 461 份副本进 .dev-fallback/ 缓存（不进 git）
```

并列位在位（`ls -l`）：

```
777  adapters/babylon -> ../.dev-fallback/adapters/babylon  33B
777  spike/babylon-poc -> ../.dev-fallback/spike/babylon-poc  34B
```

`git status --short`（**只剩本轮两处刻意改动**）：

```
 M .gitignore
 M src/app/__tests__/sync-dev-fallback-root.test.ts
```

`git status --porcelain | grep -i babylon` ⇒ 空（grep 退出码 1）。

### B. 精确规则命中（`git check-ignore -v --no-index`，真实仓根）

```
.gitignore:191:/adapters/babylon	adapters/babylon
.gitignore:192:/spike/babylon-poc	spike/babylon-poc
```

### C. server 自有子项**不被**这些规则吞掉（期望退出码 1 = 不被忽略）

```
adapters/phaser -> exit=1
adapters/phaser/SpriteStack.js -> exit=1
spike/bench -> exit=1
spike/bench/run-bench.mjs -> exit=1
spike/vendor/ply2d/package/dist/index.js -> exit=1
```

### D. 交付面枚举口径也已清零

交付门禁枚举未跟踪文件用的是 `git ls-files --others --exclude-standard -z`（`src/app/services/task-delivery-node.ts:1790`），
该口径**尊重 .gitignore** ⇒ 上一轮信封里的 `outOfScopeUntracked=[adapters/babylon, spike/babylon-poc]` 由此从根上消失：

```
$ git ls-files --others --exclude-standard | wc -l
0
```

## 四、验收命令与结果

| 门禁 | 命令 | 结果 |
|------|------|------|
| 合同命令①（类型检查） | `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run typecheck` | **退出码 0，0 条 TS 诊断**（`pretypecheck` 先真跑物化脚本，两条并列位在位） |
| 合同命令②（定向 5 套） | `npx jest src/app/__tests__/sync-dev-fallback-root.test.ts src/app/__tests__/materialized-owned-files.test.ts src/app/__tests__/task-delivery-verification-environment.test.ts src/app/__tests__/delivery-gate-world-path.test.ts src/architecture/__tests__/repo-ignore-rules.test.ts --runInBand` | **5 suites / 41 tests 全绿，0 失败**（上一轮同口径 4 套 35 tests ⇒ 本轮 +6 用例：断言 ⑦⑧ 与仓内 `repo-ignore-rules` 契约套件 4 条） |
| 附加：测试族类型检查 | `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run typecheck:tests` | 退出码 0（改了用例文件 ⇒ 补跑） |
| 附加：全量 Jest（冷缓存） | `node scripts/jest-full-logged.mjs --log-dir .stratix-scratch/jest-logs --json .stratix-scratch/task_1798703868195_4-jest-full.json --heap-mb 4096` | **退出码 0**：945 suites passed / 1 skipped，13319 tests passed / 18 skipped，**0 FAIL 套件**（耗时 587.2s） |

说明：全量 Jest 的 1 个 skipped 套件 / 18 个 skipped 用例是**仓内既有 skip**，与本单无关（上一轮同口径亦然）。

`.gitignore` 与用例文件都不在 eslint 的扫描面（`__tests__/` 属仓内 eslint ignorePatterns）⇒ 本单无新增 eslint 面；
`.gitignore` 改动不触达任何 tsconfig / jest 配置面。

## 五、写范围核对

合同写范围（自 `character_tasks.task_meta` 实读）与本单实际落点逐条对齐：

| 落点 | 合同允许 | 本单改动 |
|------|----------|----------|
| `.gitignore` | ✅ 允许 | 新增 dev-fallback 根并列位精确忽略小节 |
| `src/app/__tests__/sync-dev-fallback-root.test.ts` | ✅ 允许 | 夹具取真实 `.gitignore` + 新增断言 ⑦⑧ |
| `reports/weak-model/…` | ✅ 允许 | 本报告 |
| 其它文件 | ❌ 未动 | 脚本 / tsconfig / jest 配置 / World 仓 / 生产数据 一律未动 |

本轮**未**修改：`scripts/sync-dev-fallback.mjs`（上一轮的实现保留原样）、任何 `tsconfig*.json`、`jest.config.js`、
`src/architecture/__tests__/repo-ignore-rules.test.ts`（只跑不改）、World 仓与任何生产数据。
未 push / PR / merge，未写主检出（全部改动只落在本任务 worktree）。

## 六、边界与遗留

- 两条并列位**软链仍在**（这是类型解析所必需）：它们现在是**已声明的物化产物** ⇒ 被 git 忽略 ⇒
  既不进 commit，也不出现在 `git status` / `git ls-files --others` 里。删除并列位会让 typecheck 回到 TS2307（红），本单不做此事。
- 忽略规则的精确性由用例 ⑧ 钉死（日后有人放宽成 `/adapters/*` 或 `/spike/*` 会红）。
- **一次通过率待父复核**：本单只在本 worktree + 本机 World 检出（`/home/hotjp/Work/stratix-world` @ `41685b19`）上验过，
  父会话复核环境复跑的结果以父会话为准。
