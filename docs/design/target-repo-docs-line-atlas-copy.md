# docs 线使用说明 —— docs/product-atlas 线镜像副本（面向文档 worker）

> 本文为 docs/product-atlas 线镜像副本，主仓同步正本见 stratix master `docs/design/target-repo-docs-line.md`（4c5450ca）。
> 与正本冲突时以正本为准；签名与行为以源码为准，本文只引不抄判据正文。术语见 `docs/UBIQUITOUS-LANGUAGE.md`。
> **docs 线分支里没有下述源码**（本单开工实测，基点 `de60e483`：`target-repo.ts`、`repo-ownership.ts`、`delivery-merge-node.ts`、
> `docs-line-path.ts`、`scripts/repo-split/manifest.json` 均不在；`scripts/stratix-dispatch.py` 是没有 `--target-repo` 的旧版）。
> 要核对签名，去主仓 master 检出读。

在 docs 线干活只需要记住三件事：**worktree 从 `docs/product-atlas` 拉、只写清单外路径、交付并回 `docs/product-atlas`（master 不动）**。

## 1. 是什么：你的 worktree 从哪拉

- `target_repo` 词表三值 `server | world | docs`（`TARGET_REPO_VALUES`，单源 `src/core/dispatch/target-repo.ts`）。`server` / `world` 是两份仓、各自一份检出；
  `docs` 是**同仓分支线**：文档长期分支 `docs/product-atlas`（`DOCS_LINE_BRANCH`），不并回 master。
- 文档单的 worktree 从该分支 tip 拉起 `stratix/task_<id>`，在主仓 `.git/worktrees/` 注册；日常检出 `/home/hotjp/Work/stratix-docs`
  是主仓的 linked worktree，共用同一个 `.git`——它就是你交付的落点。
- 基点：派单脚本（`scripts/stratix-dispatch.py`）缺省 `origin/docs/product-atlas`；MCP 侧缺省 `DOCS_LINE_BASE_REF`（本地分支 tip）；
  显式 `--base-ref` 永远赢。缺省 HEAD 是 master 系的，不钉基点就会把文档单切在代码基线上。
- **开工自检**：`git rev-parse --abbrev-ref HEAD` 应是你的任务分支，`git rev-parse HEAD` 应等于派单给的基点 tip；对不上就停下报告，
  不要自行 fetch / rebase（任务边界禁止，也会把基点事实弄脏）。

## 2. 判据：哪些路径写了会被拒

拆仓归属清单 `scripts/repo-split/manifest.json` 只有 `server | stratix-world | contracts` 三个词，**没有 docs 词**——清单只列 `src/` 代码面。
所以 docs 线的归属判定是**否定式**（`validateOwnershipAgainstTarget`，`src/stratix-gateway/service/repo-ownership.ts`）：

| 写范围条目（归一后） | docs 单结论 |
|---|---|
| 精确命中清单某文件 | **违规，零副作用拒收** |
| 前缀盖住清单文件（纯其它归属或混合） | **违规，零副作用拒收** |
| 清单外（`docs/**`、`reports/**`、新文件） | 放行 |
| 清单判不了（缺文件 / 坏 JSON / 形状不对） | fail-open：放行并留痕 `reason` |

- 给文档 worker 的直白版：任务合同的写范围写什么就只写什么（本单写 `docs/design/` 就只碰 `docs/design/`）；`src/**` 一类代码面一律不碰。
  这不是「警告」，是整单拒收——文档分支上的代码改动永不并回主仓，正是要拦的「落错仓」事故面。
- world 线「混合前缀不判死」的宽口径**不**套到 docs 线。拿不准某条路径在不在清单里，去主仓读 `manifest.json`（docs 线 worktree 里没有这份文件）。
- 拒收文案会带仓归属、样例文件与改派建议（`target_repo=server|world`，或把该路径含子路径移出写范围）。

## 3. 交付去哪：按 git 事实路由，绝不在主根 merge

并回哪条线**不看声明、只看 git 事实**（`probeDeliveryLine`，`src/stratix-gateway/service/delivery-merge-node.ts`）。取任务信封
`workspace.baseCommit`——交付的**分叉点**，不是交付头（交付头是 worker 新写的提交，并回前哪条线上都找不到）：
- 是 `origin/docs/product-atlas` 的祖先**且不是** `origin/master` 的祖先 ⇒ `'docs'`（两条线自分叉点 `c2ae86bd` 后互不包含）；
- 任一探针「不是」⇒ `'main'`（普通交付）；判不了（基线引用缺失 / git 不可用）⇒ `'unknown'`，按非 docs 线落回既有路径——判不了不猜。

识别为 `'docs'` 后（`routeDocsLineDelivery`），**任何一条路都不在主根里 merge**（文档线分叉并进 master = 落错仓本身）：
1. 配了 docs 检出（`resolveDocsLinePath`：`STRATIX_DOCS_PATH` → `<仓根>/../stratix-docs` → `<仓根>/stratix-docs`）且其 HEAD 逐字在
   `refs/heads/docs/product-atlas` 上 ⇒ 在该检出里跑**同一套**守卫 + `git merge --no-ff`（`mergeIn`，不存在第二把尺子）；
2. 检出游离 / 不在该分支 / tracked 脏改动 ⇒ `failed` / `dirty_tree` 停手并写明原因；没配 docs 检出 ⇒ 先问幂等：交付头已在本线血统上
   ⇒ `already_merged`，真未并回才 `failed`。守卫与主根逐字同款，失败不清洗现场；本模块不 push、不改引用、不重写历史。

**所以**：你的交付提交最终出现在 `/home/hotjp/Work/stratix-docs` 的 `docs/product-atlas` 上，**master 不动是预期行为**，不是失败。
血统按远端基线 `origin/docs/product-atlas` 判：本地检出领先远端时，在远端视角仍算未并回，push 之后才闭环（push 不归 worker 做）。

## 4. 本单即链路冒烟（task_1798422695807_22）

本文件本身即「物化从 docs/product-atlas 拉分支 → 交付 → git 事实路由并回该分支」全链路的冒烟单，开工事实如下（2026-12-28）：
- `pwd` ⇒ `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798422695807_22/worktree`
- `git rev-parse --abbrev-ref HEAD` ⇒ `stratix/task_1798422695807_22`
- 基点 commit ⇒ `de60e483`（开工时 `origin/docs/product-atlas` 的 tip；与 `origin/master` 的分叉点为 `c2ae86bd`）
- 开工时 docs 检出 `/home/hotjp/Work/stratix-docs` 在 `refs/heads/docs/product-atlas` 的 `86b283fc`，领先远端 1 个提交（`de60e483..86b283fc`）
- 本单只写 `docs/design/target-repo-docs-line-atlas-copy.md`，单 commit；全程未 fetch / pull / merge / rebase / push，未开 PR
- 冒烟成立的直接证据（父会话核）：`git -C /home/hotjp/Work/stratix-docs log --oneline -1` 出现本单交付提交（`--no-ff` 合并提交）
