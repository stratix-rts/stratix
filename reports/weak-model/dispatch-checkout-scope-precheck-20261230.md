# 派单预检补仓落点校验 · 交付报告（task_1798586015494_5 · mission_1798582251273_31）

## 结论先说

- 给 `scripts/stratix-dispatch.py` 的 assign 预检链补上**仓落点预检**：`--target-repo world` 的单，合同生效写范围（显式 allowed-path + 派生 `__tests__` + 自评缺省）逐条对照 `--instance` 在 projectRegistry 登记的检出根探测 —— **全部不存在 ⇒ 派单前拒绝**（exit 2，一行死因点名「这些路径在该实例的仓里不存在，是否派错实例/仓」，零 MCP 写副作用）；部分存在 ⇒ 放行 + stderr 一行警告；检出根解析不出 ⇒ 整段跳过（fail-open，不新增派单失败面）。
- 事故背景（实证 mission_1798580310948_3）：合同 allowedPaths 在目标实例检出里一条都不存在，派单链全绿放行，worker 领单后对着空仓无处下笔，阻塞 ~3.5 分钟即终态（零交付），白烧一轮派发。
- 门禁实测：`python3 scripts/tests/test_stratix_dispatch_*.py` **20 个直跑套件全绿**（另补跑主套件 `test_stratix_dispatch.py` 65 tests 绿，零回归）；`npm run typecheck` **exit 0**（python 侧改动，TS 面不受影响，如实记录）。
- 工作区收尾状态：`git status` 只剩本单两个落点 —— `scripts/stratix-dispatch.py`（+180，纯插入、零删改）与新建 `scripts/tests/test_stratix_dispatch_checkout_scope.py`（28 tests）。未 commit、未 push、无 PR。
- **模型自报**：本单由「试锋」（DSH 通道 worker）执行，模型 **glm-5.3-flash**，经 DSH 通道 new-api 端点接入。

## 一、开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798586015494_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798586015494_5
$ git log --oneline -1
b9ae2f87 Merge branch 'stratix/task_1798582816926_20' into autopilot-master
```

## 二、交付物

| 文件 | 性质 | 说明 |
|---|---|---|
| `scripts/stratix-dispatch.py` | 修改 | +180 行纯插入、零删改；5 个 hunk：docstring 口径段 / 常量与显式迁移映射 / 三个纯函数+读口函数 / argparse 旗标 / main() 挂点 |
| `scripts/tests/test_stratix_dispatch_checkout_scope.py` | 新建 | 28 tests：纯函数层 + 派单流程级 + 旗标与文档钉子 |
| `reports/weak-model/dispatch-checkout-scope-precheck-20261230.md` | 新建 | 本报告 |

## 三、口径（实现语义逐条）

**进闸条件**（四条同时成立才进预检，挂点在 `main()` 里 `merge` 分流之后、编组交付物预检之前 —— 即 discover 之后、driver_claim **之前** ⇒ 拒派零写副作用、不占 driver）：
1. `a.cmd == "assign"`；2. `a.target_repo in CHECKOUT_SCOPE_PROBE_TARGET_REPOS`（词表 = `("world",)`）；3. `a.instance` 非空；4. 非 `--continue-from-task-id`（world × continueFromTaskId 在受理面互斥，本地不拦）。

**检出根解析**（`project_checkout_path_for_instance`）：`stratix_project_list`（只读）回执里按 `project_id` **直查**实例 id 原值（新登记项目 id 就是实例 id ⇒ 直接命中）；未命中走**显式**迁移映射回落（`LEGACY_REGISTERED_PROJECT_ID_MAP = {"wsp_sandbox": "stratix", "wsp_demo": "stratix"}`）—— **不做** `wsp_` 前缀通配（对齐 TS 侧写口 `canonicalRegisteredProjectId` 的两把尺口径，防止 `wsp_world` 这类显式登记项目被通配吸走）。命中后还要求 `status == "active"`（非活跃条目跳过、继续找回落，与 service 侧 `boot.ts` 的 `resolveDispatchRoot` 同判）且 `checkout_path` 非空字符串、盘上真实存在（`os.path.isdir/isfile`）。工具失败 / 无登记 / 非活跃 / 缺路径 / 盘上不存在 ⇒ 返回 `None` ⇒ 调用方整段跳过（fail-open，stderr 留痕一行）。

**探测集合与存在性判定**（`probe_allowed_paths_against_checkout`）：生效写范围逐条探测（去重保序）；非法条目（绝对路径 / `. ..` 段 / `.git` 段）不计入（裁决权在 MCP 路径合法性校验）；前缀条目（尾缀 `/**`、`reports**` 同效折叠 / 裸目录形如字面）探折叠后的根段；裸 `**` ⇒ 仓根本身；文件条目探字面路径；判定只看 `os.path.isdir / isfile`。

**三态出口**：
- 全部不存在 ⇒ 死因一行（单行、含实例 id、登记检出路径、逐条点名、必含 SPEC 断言串「这些路径在该实例的仓里不存在，是否派错实例/仓」与「本次不派单（零写副作用：不 driver_claim、不建单不派活）」），`return 2`；
- 部分存在 ⇒ 放行 + `# 仓落点预检警告` 一行（点名缺的条目，提醒派错实例/仓的可能）；
- 解析不出 / `--skip-checkout-scope-precheck` ⇒ 跳过留痕一行（跳过旗标连读口都不调）。

**设计决策（挂点选 world 进闸）**：SPEC 只说「从 --instance 取 checkout_path」，而 instance 键只在显式 `--target-repo` 时才随 assign 透传（MCP 侧受理面用它定位副本）—— world 单的派单根就是 projectRegistry 按 projectId 直登的 world 检出，合同写范围全落空 = 派错实例/仓。docs 派单根 = 主仓（路径必在）、缺省 server 语义不变，两者进闸只会徒增误拦面。

**示例死因输出**（全缺场景实测文案）：
```
仓落点预检：实例「wsp_world」的登记检出 /tmp/… 里，合同的写范围落点**全部**不存在（reports/weak-model、reports/evidence）—— 这些路径在该实例的仓里不存在，是否派错实例/仓？核对 --instance（world 单的派单根 = projectRegistry 按 projectId 直登的检出）与 --target-repo 后重派；本次不派单（零写副作用：不 driver_claim、不建单不派活）。
```

## 四、验收命令与实测结果

| 命令 | 结果 |
|---|---|
| `python3 -m py_compile scripts/stratix-dispatch.py` | exit 0 |
| `python3 scripts/tests/test_stratix_dispatch_checkout_scope.py` | **28 tests OK**（五场景全覆盖 + 跳过旗标 / 非 world 不进闸 / continue WIP 跳过 / 文档钉子） |
| `for f in scripts/tests/test_stratix_dispatch_*.py; do python3 "$f" || exit 1; done` | **20 个套件全绿 OK**（串行直跑，符合 CLAUDE.md 禁并行 CPU 密集） |
| `python3 scripts/tests/test_stratix_dispatch.py`（主套件，glob 外补跑） | 65 tests OK，**零回归** |
| `npm run typecheck`（Node 固定 v23.11.1，`env PATH="$(mise where node@23.11.1)/bin:$PATH"`） | **exit 0**，0 失败 —— 本单只改 python 面，TS 面不受影响，父会话跑全量 |

## 五、边界自查

- **零写副作用钉子**：拒派路径的工具序列断言为 `["stratix_project_list"]` —— 只读读口，不 driver_claim、不建单不派活。
- **读口失败 / 登记漂移不新增失败面**：读口抛错、`projects` 缺失或形状不对、实例未登记、条目非 active、`checkout_path` 为空串或盘上不存在，六种情形全部实测跳过放行 + stderr 留痕。
- **零回归**：相邻既有套件（target_repo 15 / host_cli 12 / 主套件 65 等 20 个 glob 套件）全绿 —— host_cli 预检挂在 discover 之前的本地校验入口，与挂点在 discover 之后的新预检互不干扰；既有 `--target-repo world` 测试不带 instance 登记回执差异面，且新预检在其请求形状之外零新增请求键（不透传 MCP）。
- **范围外零字节**：typecheck 门禁里 `build:task-engine` 曾把 `scripts/repo-split/dev-fallback-manifest.json` 回写（构建产物刷新），已按 HEAD 内容原样写回（主仓 git 元数据只读，`git checkout` 不可用，走 `git show HEAD:…` 重写文件内容）；收尾 `git status` 只剩本单两个落点。
- **收尾说明**：`stratix_task_complete` 是网关 MCP 协议工具；本通道（DSH worker）无 MCP 客户端接线，且本机服务不可达（`stratix task --help` ⇒ ECONNREFUSED http://127.0.0.1:7524/mcp）⇒ worker 侧无法直调，按通道协议由父会话收尾。全部交付已验证完毕（见上表）。
- **纪律**：未 commit / 未 push / 未开 PR / 未 merge；写范围只触 `scripts/stratix-dispatch.py`、`scripts/tests/**`、`reports/weak-model/**`；本机保护按 CLAUDE.md 执行（测试串行、typecheck 单进程）。
- **证据路径**：本报告即证据底稿；测试文件 `scripts/tests/test_stratix_dispatch_checkout_scope.py` 可 `python3` 直跑复核全部断言（零第三方依赖，进程内 mock，绝不真连）。

## 六、自报

- 执行者：试锋（DSH 通道 worker）
- 模型：**glm-5.3-flash**（经 DSH 通道 new-api 端点接入）
- 任务：task_1798586015494_5 · mission_1798582251273_31
- 完成：2026-12-30
