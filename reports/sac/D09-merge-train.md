# D09 · SAC 合并列车（merge train）报告

> SAC 批次 1 · 切片 D09（集成、合并、清理）｜分支 `sac/d09-merge-train`（基线 = wave-a 最新头 `1d79380f`）
> worktree `/home/hotjp/Work/stratix-sac-d09`｜运行时 Node `v23.11.1`｜合同：`specs/COMMON.md` + D09 任务书
> 门禁在被测提交 `d7cd144f` 上跑；本报告在它之后单独提交，只多这一个 Markdown 文件
> 铁律：没有切分支、没有 push / PR / merge 进 master；没有碰 `src/**`、`packages/**` 与其它脚本；
> CPU 密集命令全部经 `cpu-lock.sh` 串行

## 0. 结论

1. **脚本落地**：`scripts/sac-merge-train.mjs`（Node 内置模块，无第三方依赖）实现了任务书 ①–⑤ —— CLI、逐条合并 + 门禁串联、冲突即停不自动解、push / PR（只在 `--push`）、markdown 报告、幂等跳过。
2. **端到端用例 7 条全过**（`tests/sac-merge-train.test.ts`，jest）：临时 git 仓库当靶子，覆盖三分支一冲突一正常、全绿、幂等重跑、门禁红、分支不存在、`--push` 撞 master、`--push` 远端不可用 —— 断言报告内容与退出码。
3. **五条门禁全绿**（§5 是真实输出尾部）：typecheck ×3 = 0；eslint 两个改动文件 0 错（两个文件都在 eslint 的 `ignorePatterns` 里，见 §5.2）；定向 jest 7 条 + architecture 31 条全过；全量 jest 585 套 10047 条 0 失败（19 条 skipped）；`git diff --check origin/master..HEAD` 无输出。
4. **真实跑过一次（幂等跳过演示）**：对 `/home/hotjp/Work/stratix-sac-int` 跑 `--branches sac/fix3-wave-a`，那条分支已是该检出当前头的祖先 → 报告记「已跳过（已合入，幂等）」，退出码 0（§6 附完整报告）。这次跑**没有改动那个检出的任何东西**（只读 git 命令）。
5. **本切片没有动一行源码**：`src/**`、`packages/**` 一字未改；共享文件一个都没碰（§4）。

## 1. 改了什么

| 文件 | 类型 | 说明 |
|---|---|---|
| `scripts/sac-merge-train.mjs` | 新建（新增 1 个脚本） | 合并列车脚本：CLI / 合并流程 / 门禁 / 报告 / 幂等 / push / PR |
| `tests/sac-merge-train.test.ts` | 新建（配套用例） | 端到端用例（jest，跑在仓内标准测试目录 `tests/`，被全量 jest 收进去） |
| `docs/SAC-MERGE-TRAIN.md` | 新建 | 用法、流程、环境变量、报告结构、边界 |
| `reports/sac/D09-merge-train.md` | 新建 | 本报告 |

提交（每条一个提交）：

| 提交 | 内容 |
|---|---|
| `8cbadba1` | feat(sac)：合并列车脚本（任务书 ①②④⑤ 同在一个文件里，一次提交；见 §2 偏差） |
| `a7dca92c` | test(sac)：端到端用例（任务书 ⑥） |
| `d18b578a` | docs(sac)：`docs/SAC-MERGE-TRAIN.md` |
| `d7cd144f` | fix(sac)：报告里「全部分支被跳过」时的措辞（别写成「门禁全绿」） |

## 2. 与任务书 / SPEC 的偏差

1. **①–⑤ 落在同一个提交里。** 任务书写「按序，每条一个提交」，但 ①CLI、②流程、③push/PR、④报告、⑤幂等 是同一个 `.mjs` 文件的五个部分。拆成五个提交意味着中间四次重写同一文件，且中间提交都是不可运行的半成品。按「最小变更 + 每步留提交」的口径合成一个脚本提交（`8cbadba1`），用例、文档、修正各自一个提交。**报告模板（④）**与说明文档一起在 `d18b578a`。
2. **`--base` 做成可选。** 任务书 ① 把 `--base` 写进必填参数，但 §2 的示例里没有它。脚本做成「给了就用，没给取 `origin/master`，取不到退回 `master`」，并在报告抬头写明基线是「命令行」还是「缺省」。真跑演示时显式给了 `--base origin/master`。
3. **push 失败算失败（退出码 1），`gh` 失败不算。** 任务书原文：「`gh` 不存在或失败：报告记录，不影响退出码逻辑——未 push 时退出码 0」。据此：`gh` 失败只写报告、退出码不动；`git push origin HEAD` 本身失败算「请求的动作没做成」，退出码 1。没请求 `--push` 时退出码 0（一切照 §5.1 的口径）。
4. **推 master / main 一律拒绝。** 任务书铁律「不 push（除非 --push 且目标不是 master）」。脚本发现目标检出的当前分支是 `master` / `main` 就拒推，记进报告，退出码 1（用例里有一条专门钉这个）。
5. **冲突后自动 `git merge --abort`。** 任务书只说「冲突则立即失败并记录冲突文件清单（不自动解冲突）」。脚本 abort 是为了不留一个半合并的工作区给下一个人；报告里明写「已执行 git merge --abort」。
6. **只挡已跟踪的改动。** 合并前查 `git status --porcelain --untracked-files=no`：已跟踪文件有改动就不合（报「工作区不干净」）；未跟踪文件（报告、日志）不挡。第一版把未跟踪文件也算脏，结果自己写的报告会把下一次跑堵死 —— 已改。
7. **门禁命令可用环境变量替换**（`SAC_MT_GATE_*`）。这是给端到端用例用的：临时仓库里没有 `package.json`，真跑 `npm run build:task-engine` 必然红，用例就没法测「绿」那条路。生产不设这些变量就是任务书写的命令。
8. **瞬时失败重试按任务书做在门禁上**：失败且输出像 429 / 网络抖动 → 等 60 秒重试，最多两次（`SAC_MT_RETRY_MAX` / `SAC_MT_RETRY_DELAY_MS` 可调）。
9. **用例用 jest，不用 `node --test`。** 理由：仓内标准测试命令是 jest，`tests/` 在 jest 的 `roots` 里，用例因此被全量 jest 收进去（§5.4 的 585 套里就有它）。jest 的默认 `testTimeout` 15 秒不够跑 git 编排，用例里逐条显式给了 120 秒。
10. **用例文件放在 `tests/` 而不是 `scripts/` 旁边**：jest 的 `roots` 只有 `tests/` 与 `src/`，放 `scripts/` 下不会被任何标准命令跑到。

## 3. 脚本行为要点（给集成者的速查）

```
for 分支 in --branches（串行）：
    分支解析不到提交          → 记「分支不存在」，停（退出码 1）
    已是 HEAD 的祖先          → 记「已跳过（已合入，幂等）」，下一条
    目标检出有已跟踪的改动    → 记「工作区不干净」，停（退出码 1）
    git merge --no-ff --no-edit <分支>
        冲突 → 记冲突文件清单 → git merge --abort → 停（退出码 1）
        成功 → 跑门禁：build:task-engine → typecheck ×3 → npx jest --maxWorkers=4
            任一红 → 记红的门禁 → 停（退出码 1）
全绿后：
    git diff --check <base>..HEAD（rc≠0 → 退出码 1，不再 push）
    --push 时：git push origin HEAD（当前分支是 master/main 则拒推）→ gh pr create --base master --fill
```

- **不切分支**：合并落在 `--repo` 当前检出的分支上。
- **门禁的 cwd 是 `--repo`**：所以 `npm run build:task-engine` 改的是那个检出的 `packages/task-engine`（集成检出里的软链要指着它自己的 worktree）。
- **CPU 锁**：`SAC_CPU_LOCK` 指向锁脚本时，每条门禁经 `bash <锁> <命令>` 执行；不设就不加锁。合同 COMMON.md §门禁 2 要求 CPU 密集命令经 `cpu-lock.sh` 串行 —— **跑这个脚本时应当设上**：`SAC_CPU_LOCK=/home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh node scripts/sac-merge-train.mjs …`
- **幂等**：中断后重跑 = 接着上次的地方继续（已合入的分支跳过）。
- **报告**：五节（结论 / 合并顺序与结果 / 逐条明细 / 收尾 / 留给人的提示 / 口径与说明），每条命令保留输出尾部 20 行（`SAC_MT_TAIL_LINES` 可调）。

## 4. 动过哪些共享文件

**一个都没动。** COMMON.md §共享文件列的 `src/stratix-gateway/mcp/*`、`docs/MCP-SPEC.md`、`packages/task-engine/src/types.ts`、三个 MCP 测试文件，本切片全部没碰：

- `src/**` —— 零改动
- `packages/**` —— 零改动（`npm run build:task-engine` 只写 `packages/task-engine/dist/`，是 gitignore 的产物，`git status` 干净）
- `docs/MCP-SPEC.md` —— 零改动
- `docs/rubric/**` —— 零改动
- 其它 `scripts/*` —— 零改动（只新建了 `scripts/sac-merge-train.mjs` 一个文件）

本切片是**纯新增**，与别的切片没有写范围重叠，可以并进 wave-a。

## 5. 五条门禁（真实输出尾部）

被测提交 `d7cd144f`（门禁跑完之后只多一个本报告的 Markdown 提交）。全部经
`bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行；Node `v23.11.1`。
完整日志在 `/tmp/sac-d09/`（`gate1.log`–`gate5.log`、`demo-run.log`、`demo-report.md`），机器重启会丢，这里留尾部。

### 门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
...
> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-d09/packages/task-engine/dist/build-manifest.json fingerprint=40d9154e133502ed750cf7df39dcb3b34178ef44b79a0da7c7232049b0b0c4bf files=9
[cpu-lock] 结束 exit=0：bash -c npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

三条都是 rc=0（`gate1.log` 里没有一行 `error TS`）。

### 门禁 2 · `npx eslint <改动的源码文件>`

本切片的改动文件是 `scripts/sac-merge-train.mjs` 与 `tests/sac-merge-train.test.ts`，
**两个都在 `.eslintrc.cjs` 的 `ignorePatterns` 里**（仓里的 `scripts` 与 `tests` 整体被忽略），
所以 eslint 没有可查的源码文件。实跑（加 `--no-error-on-unmatched-pattern` 免得没匹配到就报错）：

```
$ npx eslint --no-error-on-unmatched-pattern scripts/sac-merge-train.mjs tests/sac-merge-train.test.ts
/home/hotjp/Work/stratix-sac-d09/scripts/sac-merge-train.mjs
  0:0  warning  File ignored because of a matching ignore pattern. Use "--no-ignore" to override

/home/hotjp/Work/stratix-sac-d09/tests/sac-merge-train.test.ts
  0:0  warning  File ignored because of a matching ignore pattern. Use "--no-ignore" to override

✖ 2 problems (0 errors, 2 warnings)
[cpu-lock] 结束 exit=0
```

**0 错 2 警，两条警都是「文件被 ignore」**。这一条门禁对本切片是空的 —— 不是漏跑，是仓里的 eslint 覆盖面本来就不含 `scripts/` 与 `tests/`。
（`docs/**`、`reports/**` 也不在 eslint 的范围里。）类型门禁（门禁 1）覆盖了 `tests/**`：`tsconfig.test.json` 的 `include` 里有 `tests/**/*`，所以用例文件是受类型检查管的。

### 门禁 3 · 定向 jest 与 `npx jest src/architecture --runInBand`

```
$ npx jest tests/sac-merge-train.test.ts --runInBand
PASS tests/sac-merge-train.test.ts
  sac-merge-train
    ✓ 三分支（一冲突一正常）：正常那条合入，冲突那条停下并记录冲突文件，后面的不再处理 (336 ms)
    ✓ 全绿的分支：退出码 0，报告写明最终头与 diff --check，没有 push (224 ms)
    ✓ 幂等：重跑时已合入的分支自动跳过，头不动，退出码仍是 0 (278 ms)
    ✓ 门禁红：立刻停下，报告记录红的那条门禁，后面的分支不再处理 (262 ms)
    ✓ 分支不存在：报告写明，退出码 1 (78 ms)
    ✓ --push 但远端不可用：报告记录推送失败，退出码记 1 (226 ms)
    ✓ --push 撞上 master：按铁律拒绝推送，报告写明 (215 ms)

Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total

$ npx jest src/architecture --runInBand
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
```

### 门禁 4 · 全量 `npx jest --maxWorkers=4`

```
Test Suites: 1 skipped, 584 passed, 584 of 585 total
Tests:       19 skipped, 10028 passed, 10047 total
Snapshots:   0 total
Time:        41.516 s
Ran all test suites.
[cpu-lock] 结束 exit=0：npx jest --maxWorkers=4
```

输出里以 `FAIL` 开头的行：0 条。19 条 skipped 与基线相同。

### 门禁 5 · `git -C /home/hotjp/Work/stratix-sac-d09 diff --check origin/master..HEAD`

```
（命令本身没有输出）

# 包装记下的一行（lines = 上面这条命令的输出行数）
G5_RC=0 lines=0
```

工作区在门禁跑完后干净（`git status --porcelain` 无输出）。

## 6. 真实跑一次（幂等跳过演示）

任务书要求：拿一条**已经合入**的分支做幂等跳过演示，报告附输出尾部。

```
$ node scripts/sac-merge-train.mjs \
    --repo /home/hotjp/Work/stratix-sac-int \
    --base origin/master \
    --branches sac/fix3-wave-a \
    --out /tmp/sac-d09/demo-report.md
[merge-train] 报告已写到 /tmp/sac-d09/demo-report.md
[merge-train] 最终头 1d79380f25afbd295c42295bf737af035c7c7607｜退出码 0
```

- 目标检出 `/home/hotjp/Work/stratix-sac-int` 当前在 `sac/wave-a`，头 `1d79380f`；
  `sac/fix3-wave-a` 的头 `8e24a656` 已是它的祖先 → 幂等跳过。
- **这次跑没有改动那个检出**：脚本在跳过分支时不碰工作区，只跑了 `rev-parse` 与 `merge-base --is-ancestor`；
  也没有 push（没给 `--push`），没有开 PR。
- 收尾的 `git diff --check origin/master..HEAD` 在那个检出里 rc=0、无输出。

生成的报告全文（`/tmp/sac-d09/demo-report.md`）：

````markdown
# SAC 合并列车报告

> 目标检出：`/home/hotjp/Work/stratix-sac-int`｜当前分支：`sac/wave-a`｜基线：`origin/master`（命令行）
> 起始头：`1d79380f25afbd295c42295bf737af035c7c7607`
> 分支顺序：`sac/fix3-wave-a`
> 开始：2026-12-10 06:51:10｜结束：2026-12-10 06:51:10
> 退出码：0（全绿）｜push：没请求

## 0. 结论

- 合入 0 条：（无）
- 跳过 1 条（已合入，幂等）：`sac/fix3-wave-a`
- 失败 0 条：（无）
- 最终头：`1d79380f25afbd295c42295bf737af035c7c7607`
- 收尾：`git diff --check origin/master..HEAD` → rc=0

## 1. 合并顺序与结果

| 序 | 分支 | 分支头 | 状态 | 合并提交 | 冲突文件 |
|---|---|---|---|---|---|
| 1 | `sac/fix3-wave-a` | `8e24a65602e9d12b1a5fa5854ac8bce55c422717` | 已跳过（已合入，幂等） | `—` | 0 |

## 2. 逐条明细

### 2.1 `sac/fix3-wave-a`

- 状态：**已跳过（已合入，幂等）**
- 分支头：`8e24a65602e9d12b1a5fa5854ac8bce55c422717`
- 说明：已经是当前头的祖先（幂等跳过）

## 3. 收尾

### 3.1 `git diff --check origin/master..HEAD`

- 退出码：0

```
（无输出）
```

## 4. 留给人的提示

- 没有待处理的人工项：本次没有需要合入的分支（全部已合入，被幂等跳过）。
- `sac/fix3-wave-a` 之前已经合入（`git merge-base --is-ancestor` 为真），本次跳过。
- 本次没有 `--push`：只合进了本地，没有推远端，也没有开 PR。
- 报告本身要提交到分支上；合并提交已经在目标检出的当前分支上。

## 5. 口径与说明

- 合并：`git merge --no-ff --no-edit <分支>`，串行逐条；冲突即失败，不自动解。
- 门禁顺序：`npm run build:task-engine` → typecheck ×3 → 全量 `npx jest --maxWorkers=4`。
- 幂等：`git merge-base --is-ancestor <分支> HEAD` 为真就跳过这条分支。
- CPU 锁：`SAC_CPU_LOCK` 指向的锁脚本用于串行化 CPU 密集型门禁；未设则不加锁。
````

### 6.1 报告模板的落盘位置

真实跑时 `--out` 指到了 `/tmp`（仓外），免得给别人的检出塞文件。集成到正式流程时建议 `--out reports/sac/MERGE-TRAIN-<批次>.md`，
落在集成检出里、跟着合并提交一起进仓。

## 7. 给集成者的提示

1. **本切片可以并进 wave-a**：纯新增三个文件 + 一份报告，与别的切片没有写范围重叠，也不碰共享文件。
2. **合并列车本身不会解冲突**。冲突要人工解（解法原则见 `reports/sac/INT-wave-a.md` §2：两边都是追加的都留、件数 / 版本号 / 节号按合并后的实际值改、错误码目录与联合类型与附录 A 三处同序）。解完在同一个检出里重跑脚本即可接着走 —— 已合入的分支会被幂等跳过。
3. **跑的时候把 `SAC_CPU_LOCK` 设上**，让门禁经 `cpu-lock.sh` 串行，别和别的 agent 的 jest / tsc 撞车：
   ```bash
   SAC_CPU_LOCK=/home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
   node scripts/sac-merge-train.mjs --repo <集成检出> --base origin/master \
     --branches <分支1,分支2,…> --out reports/sac/MERGE-TRAIN-<批次>.md
   ```
4. **门禁跑在目标检出里**：`cwd` = `--repo`。集成检出里的 `node_modules` 与 `packages/task-engine` 软链要指着它自己的 worktree，否则 `build:task-engine` 会写错地方。
5. **合并提交落在目标检出当前的分支上**，脚本不切分支 —— 跑之前先确认那个检出在你想接收合并的那条分支上。
6. **`--push` 会推 `origin HEAD` 并开 `--base master` 的 PR**。本切片自己没推过、没开过 PR（铁律）；真要用时先确认目标检出不在 `master` / `main` 上。
7. **报告是给人看的**：§4「留给人的提示」直接列了要人工解哪些冲突、哪个门禁红、哪些分支没处理。

## 8. 没做的事

1. **没有真的合过一条真分支**：真跑只做了幂等跳过演示（`sac/fix3-wave-a` 已合入）。合并 / 冲突 / 门禁红这三条路是用临时 git 仓库的端到端用例验的，不是拿真检出验的。
2. **没有跑过带真实 `npm` / `jest` 门禁的完整一轮**：端到端用例把门禁换成了恒绿 / 恒红的假命令（`SAC_MT_GATE_*`）。真门禁在真仓库上跑一遍，需要一次真实的集成跑，本切片没做。
3. **没有接进任何 CI / 钩子 / 泵**：脚本是手动跑的。批次 1 的「G2 集成门禁」接线（谁在什么时候调用它、失败怎么进 `needs_copilot`）不在本切片范围内。
4. **没有做切片 09 的另一半**（任务书里 D09 = 集成、合并、清理）：本切片只做「合并自动化」，**清理**（worktree 回收、临时分支删除）没有做。
5. **没有动发版 / 回滚**（那是切片 10），没有动评审（切片 08）。
6. **没有改任何既有脚本**：本切片是纯新增；仓里已有的 `scripts/` 一个字节都没动。
7. **门禁 2 对本切片是空的**：改动文件都在 eslint 的 `ignorePatterns` 里（§5.2 如实记录）。
