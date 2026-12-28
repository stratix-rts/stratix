# docs 线使用说明 —— 派单 `--target-repo docs`（第三承接形态）

> 发版验收 3f79d6c8 · task_1798420975472_1 · 2026-12-28。签名与行为**以源码为准**，本文只引不抄判据正文：
> `src/core/dispatch/target-repo.ts`（词表单源）、`src/stratix-gateway/service/repo-ownership.ts`（归属判据）、
> `src/stratix-gateway/service/delivery-merge-node.ts`（交付路由）、`src/app/services/docs-line-path.ts`（检出找路）、
> `scripts/stratix-dispatch.py`（派单入口）。术语见 `docs/UBIQUITOUS-LANGUAGE.md`。

## 1. 是什么：同仓分支线，不是第三份仓

`target_repo` 词表三值 `server | world | docs`（`TARGET_REPO_VALUES`，单源 `core/dispatch/target-repo.ts`，顺序 = schema enum 顺序）。
- `server` / `world` = **两份仓、各自一份检出**：world 线派单根按项目注册表直登的检出路径，归属靠拆仓清单的 ownership 词。
- `docs` = **同仓分支线**：文档长期分支 `docs/product-atlas`（`DOCS_LINE_BRANCH`，不并回 master）。文档单的 worktree
  从该分支 tip 拉起 `stratix/task_<id>`（与 world 同机制，在仓 `.git/worktrees/` 注册），交付并回**该分支**。
  日常检出 `/home/hotjp/Work/stratix-docs` 是主仓的 linked worktree，共用同一个 `.git`。

与 world 线的关键差异：docs 派单根就是主仓（`docs/product-atlas` 引用直接可达），但**基点必须钉到该分支** ——
缺省 HEAD 是 master 系的，不钉就把文档单切在代码基线上。MCP 侧缺省基点 `DOCS_LINE_BASE_REF`（= 本地分支 tip）；
派单脚本缺省发 `origin/docs/product-atlas`（与 `origin/master` 同宽：推上远端才算并回）；显式 `workspace.base_ref`（`--base-ref`）永远赢。

## 2. 判据：归属是否定式（清单列到的 = 代码面，一条不受理）

拆仓归属清单 `scripts/repo-split/manifest.json` 只有 `server | stratix-world | contracts` 三个词，**没有 docs 词** ——
清单只列 `src/` 代码面。所以 docs 线的归属判定是**否定式**（`validateOwnershipAgainstTarget`，`repo-ownership.ts`）：

| 写范围条目（归一后） | 与清单的关系 | docs 单结论 |
|---|---|---|
| 精确命中清单某文件 | 命中即代码面 | **违规，零副作用拒收** |
| 前缀盖住清单文件 —— 纯其它归属 **或** 混合 | 盖住即代码面 | **违规，零副作用拒收** |
| 清单外（`docs/**`、`reports/**`、新文件） | unlisted | 放行 |
| 清单判不了（缺文件 / 坏 JSON / 形状不对） | — | fail-open：放行并留痕 `reason` |

world 线「混合前缀不判死」的宽口径**不**套到 docs 线：迁移期两仓都要承接的是代码，文档线不承接任何代码
（文档分支上的代码改动永不并回主仓，正是要拦的「落错仓」事故面）。
拒收文案含仓归属、样例文件与改派建议（`target_repo=server|world`，或把该路径含子路径移出写范围）。
清单每次现读不缓存；位置可用 env `STRATIX_REPO_SPLIT_MANIFEST` 覆盖（trim 后非空才生效）。

## 3. 合并路由：按 git 事实识别，绝不在主根 merge

交付并回哪条线**不看声明、只看 git 事实**（`probeDeliveryLine`，`delivery-merge-node.ts`）。取任务信封
`workspace.baseCommit`（交付**分叉点**，不取交付头 —— 交付头是 worker 新写的提交，并回前两条线上都找不到）：
- 是 `origin/docs/product-atlas` 的祖先 **且不是** `origin/master` 的祖先 ⇒ `'docs'`（两条线自分叉点 `c2ae86bd` 后互不包含）；
- 任一探针「不是」⇒ `'main'`（普通交付）；任一探针判不了（基线引用缺失 / git 不可用）⇒ `'unknown'`，
  按「不是 docs 线」落回既有路径 —— 判不了不猜，绝不把普通交付误路由到 docs 检出。

识别为 `'docs'` 后（`routeDocsLineDelivery`），**任何一条路都不在主根里 merge**（文档线分叉并进 master = 落错仓本身）：
1. 配了 docs 检出（`docsCwd`，组合根经 `resolveDocsLinePath` 解析：`STRATIX_DOCS_PATH` → `<仓根>/../stratix-docs`
   → `<仓根>/stratix-docs`，判据 = 候选下有 `.git`）且其 HEAD 逐字在 `refs/heads/docs/product-atlas` 上
   ⇒ 在该检出里跑**同一套**守卫 + `git merge --no-ff`（`mergeIn`，不存在第二把尺子）。
   检出游离 / 判不了 / 在别的分支上 ⇒ 不并，`failed` 并写明原因；成功回执 `scene` 写实际合并根。
2. 没配 docs 检出 ⇒ 先问幂等（零副作用）：交付头已在 `origin/docs/product-atlas` 或本地 `docs/product-atlas` 血统上
   ⇒ `already_merged`；真未并回才 `failed`，死因写明 `STRATIX_DOCS_PATH` 指引（设为检出路径并重启服务，或人工 `git merge --no-ff <branch>`）。

守卫语义与主根逐字同款：tracked 脏改动（`git status --porcelain` 非 `??` 行）⇒ `dirty_tree` 停手，纯 `??` 不挡；
同树幂等；失败不清洗现场。本模块不 push、不改引用、不重写历史；审计账本由 MCP 工具层记。

## 4. 用法示例

```bash
scripts/stratix-dispatch.py assign \
  --instance <项目 id> --character <承接角色> --prompt-file <SPEC.md> \
  --target-repo docs --allowed-path docs/design \
  --verification-command "<验收命令>"            # 基点缺省 origin/docs/product-atlas，显式 --base-ref 可覆盖
```

- 不传 `--target-repo` ⇒ 请求体不出现 `target_repo` 键（缺省 server 语义，既有请求形状逐字不变）。
- 显式给出（任一值）⇒ `--instance` 随 assign 透传（world 定位 world 项目 / docs 落主仓）。
- 基线漂移警告对照本地 `docs/product-atlas`（server / world 对照本地 master）；显式 `--base-ref` 不出警告。

## 5. 排障速查

| 现象 | 看哪里 |
|---|---|
| 派单被拒「写范围…是代码面」 | 写范围里有清单列到的路径：改派 `target_repo=server` / `world` 或移出该路径 |
| 交付 `merged` 但 master 没动 | 预期行为 —— 并回的是 `docs/product-atlas`；回执 `scene` 是实际合并根 |
| 血统仍判 unmerged | 血统按**远端**基线 `origin/docs/product-atlas` 判：本地领先远端时不算并回 |
| `failed`：docs 检出未配置（`STRATIX_DOCS_PATH`） | 设 env 指向 `docs/product-atlas` 检出并重启服务；或人工 `git merge --no-ff` |
| `failed`：检出不在 `docs/product-atlas` 上 / detached | 先把 docs 检出切回该分支；模块不猜意图 |
| `failed` `dirty_tree` | docs 检出有 tracked 未提交改动：模块不 stash / reset，人来处置 |
