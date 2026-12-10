# SAC 合并列车（merge train）

> 切片 D09 · 集成、合并、清理的自动化
> 脚本：`scripts/sac-merge-train.mjs`｜用例：`tests/sac-merge-train.test.ts`
> 报告样例：`reports/sac/D09-merge-train.md`

## 1. 它干什么

把若干条切片分支按给定顺序**逐条**合进一个「集成检出」，每合一条就跑一遍门禁；
任一条红就停下，把现场（冲突文件、红的门禁、输出尾部）写进一份 markdown 报告。

一句话：**它把「人工逐条合并 + 逐条跑门禁 + 手写集成报告」这件事变成一条可重跑的流水线。**

它**不做**的事：不切分支、不自动解冲突、不改任何源码（只在目标检出里产生合并提交）。

## 2. 用法

```bash
node scripts/sac-merge-train.mjs \
  --repo /home/hotjp/Work/stratix-sac-int \
  --base origin/master \
  --branches sac/fix3-wave-a,sac/fix4a-gates-hard,sac/fix4b-wake-loop \
  --out reports/sac/MERGE-TRAIN-wave-b.md \
  [--push]
```

| 参数 | 说明 |
|---|---|
| `--repo` | 目标检出（被合并的那个仓库），必填。合并落在它**当前检出的分支**上，脚本不切分支 |
| `--base` | 基线 ref，最后的 `git diff --check <base>..HEAD` 用它；不填则取 `origin/master`，取不到退回 `master` |
| `--branches` | 分支列表，逗号分隔，**按给定顺序**逐条合并 |
| `--out` | markdown 报告输出路径，必填（父目录自动建） |
| `--push` | 全绿后才 `git push origin HEAD` + `gh pr create --base master --fill` |

退出码：

| 码 | 含义 |
|---|---|
| 0 | 全部成功（含「已合入自动跳过」；没请求 push 时也算成功） |
| 1 | 有失败：合并冲突 / 门禁红 / `diff --check` 红 / 分支不存在 / 工作区不干净 / push 没推成 |
| 2 | 用法错误 |

`gh` 不存在或开 PR 失败**只写进报告**，不改退出码（合同原话：不影响退出码逻辑）。

## 3. 流程

```
for 分支 in --branches（串行）：
    分支解析不到提交          → 记「分支不存在」，停
    已是 HEAD 的祖先          → 记「已跳过（幂等）」，下一条
    目标检出有已跟踪的改动    → 记「工作区不干净」，停
    git merge --no-ff --no-edit <分支>
        冲突 → 记冲突文件清单 → git merge --abort → 停
        成功 → 跑门禁：
                npm run build:task-engine
                npm run typecheck
                npm run typecheck:app
                npm run typecheck:tests
                npx jest --maxWorkers=4
            任一红 → 记红的门禁 → 停
全绿后：
    git diff --check <base>..HEAD
    --push 时：git push origin HEAD；再 gh pr create --base master --fill
```

- **冲突不自动解**：脚本只记下 `git diff --name-only --diff-filter=U` 的清单，然后 `git merge --abort`
  把工作区还原干净，人工解完再重跑（重跑会跳过已经合进去的分支）。
- **冲突合同查表（L3）**：停下之前先查目标检出的 `docs/sac-conflict-contracts.json`
  （表与查表器见 [SAC-CONFLICT-CONTRACTS.md](SAC-CONFLICT-CONTRACTS.md)）—— 冲突文件命中合同就把
  拥有段 / 让位规则 / 核对清单打进 stdout 和报告（§2 对应条目下）；未命中打「无合同，需副驾裁决」；
  表缺失 / 破损按全部无合同处理并写明原因。查表只是**停止前多输出信息**，冲突即停、abort 还原的
  语义一个字不改。解完冲突跑 `node scripts/sac-conflict-contracts.mjs check <file>` 逐项核对。
- **门禁串行**：一条红就停，不跑后面的分支。合并提交留在目标检出上（可人工回退）。
- **幂等**：`git merge-base --is-ancestor <分支> HEAD` 为真就跳过这条分支。
  所以中断后重跑 = 接着上次的地方继续。

## 4. 环境变量

| 变量 | 默认 | 用途 |
|---|---|---|
| `SAC_CPU_LOCK` | 未设 | 锁脚本路径（如 `cpu-lock.sh`）。设了就每条门禁经它执行，串行化 CPU 密集型命令 |
| `SAC_MT_GATE_BUILD` | `npm run build:task-engine` | 替换构建门禁 |
| `SAC_MT_GATE_TYPECHECK` | `npm run typecheck` | 替换 typecheck 门禁 |
| `SAC_MT_GATE_TYPECHECK_APP` | `npm run typecheck:app` | 替换 typecheck:app 门禁 |
| `SAC_MT_GATE_TYPECHECK_TESTS` | `npm run typecheck:tests` | 替换 typecheck:tests 门禁 |
| `SAC_MT_GATE_JEST` | `npx jest --maxWorkers=4` | 替换全量 jest 门禁 |
| `SAC_MT_RETRY_MAX` | `2` | 瞬时失败（429 / 网络）重试次数 |
| `SAC_MT_RETRY_DELAY_MS` | `60000` | 重试间隔 |
| `SAC_MT_TAIL_LINES` | `20` | 报告里每条命令保留的输出尾行数 |

门禁命令替换项是给端到端用例用的（把门禁换成恒绿 / 恒红的假命令），生产上不要设。

## 5. 报告长什么样

报告（`--out` 指的那个文件）有五节：

- **§0 结论** —— 合入 / 跳过 / 失败各几条、最终头、收尾状态。
- **§1 合并顺序与结果** —— 一行一条：分支、分支头、状态、合并提交、冲突文件数。
- **§2 逐条明细** —— 每条分支的状态、说明、冲突文件清单、冲突合同查表段（命中合同全文 / 无合同需副驾裁决）、合并命令输出尾部、门禁结果表（命令 / 退出码 / 耗时 / 输出尾部）。
- **§3 收尾** —— `diff --check`、push、PR 三段的结果与输出尾部。
- **§4 留给人的提示** —— 冲突要人工解哪些、哪个门禁红、哪些分支没处理、推没推出去。
- **§5 口径与说明** —— 这次用的命令口径与环境。

## 6. 边界与注意

- **不切分支**：目标检出必须在你想接收合并的那条分支上。脚本不会替你切。
- **不推 master / main**：当前分支是 `master` 或 `main` 时，`--push` 会被拒（记进报告，退出码 1）。
- **不自动解冲突**：这是有意的。冲突解法先查合同表（`docs/sac-conflict-contracts.json`，列车停前已把
  命中的合同打进报告），再照 `reports/sac/INT-wave-a.md` 里的原则人工判断；两边都没口径的（无合同）
  才需要副驾裁决。
- **只挡已跟踪的改动**：目标检出有未提交的**已跟踪**文件改动时不合并；未跟踪文件（报告、日志）不挡。
- **门禁命令在目标检出里跑**：`cwd` = `--repo`，所以 `npm run build:task-engine` 改的是那个检出的
  `packages/task-engine`。集成检出里的软链要指着它自己的 worktree。
- **不做发版、不开 PR 到非 master 的基线**：`gh pr create` 固定 `--base master`。

## 7. 用例

```bash
npx jest tests/sac-merge-train.test.ts --runInBand
```

用临时 git 仓库当靶子（不依赖真实 stratix 仓库）：三分支一冲突一正常、全绿、
幂等重跑、门禁红、分支不存在、`--push` 撞 master —— 断言报告内容与退出码。
