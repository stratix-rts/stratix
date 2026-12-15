# 项目注册原语 R1（project-register-r1）交付报告

- 日期：2026-12-15
- 角色：观澜（Lv.6 · EXP 2010 · claude-code）
- 编组任务：mission_1797340958036_13（unit：观澜）
- 基线：master @ `6d2c7935`
- 本分支：`stratix/task_1797345040499_19` → **R2 续作：`autopilot/project-register-r2`**（见 §8）
- 状态：**已交付**（开工即先落盘本文件，随后随做随补 §2–§7）

## 0. 现场快照（开工时）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797345040499_19/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797345040499_19
$ git log --oneline -1
6d2c7935 Merge autopilot/orchestration-primitives-r2: 编排原语集（mission_1797332764787_111，试锋 R2 返修一次过）。…
```

## 1. 权威口径的读法（与派单的一处出入，据实记录）

派单要求「通读 `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` 的 §二十四（21:43 设计定案）+ §二十五（21:47 拍板+完成标准五条）」。

**实测：该文件在 worktree 与主检出里都只到 §十五（2026-12-14 20:42），全文 168 行，没有 §二十四 / §二十五。**

```
$ wc -l reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md
168 reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md
$ grep -n "^## " reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md | tail -3
158:## 十五、追加定案（owner 2026-12-14 20:42）：记忆要轻量——本地向量化必须过性能平衡
```

（主检出同文件同长度同尾节 —— 不是 worktree 落后。）

**处置**：派单正文已经把 §二十四/§二十五的**全部拍板结论**逐条列出（7 条定案设计 + 5 条完成标准），本单即以**派单正文**为执行口径，不猜测未见过的原文措辞。本报告 §2 逐条回证派单列出的 7 条设计定案。

<!-- 后续章节随做随补 -->

## 2. 七条设计定案 · 逐条回证

口径：派单正文逐条列出 7 条定案设计（§1 已说明权威文档缺 §二十四/§二十五，故以派单正文为执行口径）。

| # | 定案 | 落点（文件 · 符号） | 证据 |
|---|------|--------------------|------|
| ① | **项目 = 一等概念**：`{projectId, 名字, 仓库检出路径, 数据目录, 车道策略, 类型包, 默认角色}`；注册校验：检出必须是 git 仓、路径不得与其他项目重叠 | `src/app/services/project-registry.ts`（`createProjectRegistryService` / `register` / `update` / `archive` / `list`）、`src/app/services/project-registry-node.ts`（`inspectNodeCheckout` 真 git 仓探测、路径重叠判定） | `project-registry.test.ts`：非 git 检出 ⇒ `not_git_repository` **零副作用**；重叠路径 ⇒ `conflict`；字符串前缀（如 `/a/b` 与 `/a/bc`）**不算**重叠；非法 id ⇒ `invalid_arguments`；镜像/物化失败 ⇒ 整单回滚（注册表复原 + 不留审计） |
| ② | **注册原语四件**：`stratix_project_register / list / update / archive`（MCP 工具面 + 服务层） | `src/stratix-gateway/mcp/tools/project.ts`（四件工具）、`src/stratix-gateway/mcp/server.ts`（注册进 `DEFAULT_MCP_TOOLS`，73 件）、`src/stratix-gateway/mcp/copilot.ts`（副驾白名单同步开启四件） | `docs/MCP-SPEC.md` §2.67–§2.70（完整描述 + inputSchema + 返回形状 + 映射与落点）、§3.4 读写面清单；`project.test.ts` 16 例 |
| ③ | **数据分域**：`ledger/projects/<id>/`；旧 `wsp` 前缀迁移映射（`wsp_sandbox` → 项目 `stratix`） | 账本：`src/app/services/ledger-projection-service.ts`（`<dataDir>/ledger/projects/<projectId>/tasks/<taskId>.md` + `migrateLegacyLedgerLayout` / `migrateLegacyLedgerDomains`）；迁移映射：`src/app/services/project-data-paths.ts`（`LEGACY_PROJECT_ID_MAP` / `canonicalProjectId` / `canonicalInstanceId` / `projectIdWasRenamed`） | `ledger-project-partition.test.ts` 7 例（旧域 ⇒ `projects/stratix` 幂等；撞名 ⇒ 旧副本隔离进 `ledger/orphaned/` **不删**）；`project-data-paths.test.ts`（映射表冻结 + 双向函数）；读口 `legacy_id_map` / `retired_legacy_ids` 见现场 §4 |
| ④ | **任务带项目维度**；worktree 基址 = **注册检出路径** | 任务行 `instanceId`（core 契约，本单禁改 ⇒ 借它当项目维度）；派单根：`src/stratix-gateway/service/boot.ts` `resolveDispatchRoot`（**项目注册表 → 实例清单 → 进程 cwd**）；供给口：`src/app/services/dispatch-cwd.ts`（第二参数 `instanceId`）+ `src/app/services/task-service.ts`（工作区基点 / 失败现场保存处把**任务的项目维度**传下去） | `project-dispatch-routing.test.ts` 5 例；现场：两个项目的 worktree 基点分别是**各自仓的 HEAD**（§4） |
| ⑤ | **按项目维度读口**；worker 池共享 | `src/app/services/project-aggregate.ts`（`aggregateByProject`）、`src/stratix-gateway/mcp/tools/task.ts`（`project` 过滤 + `projects` 分组）、`src/stratix-gateway/mcp/tools/project.ts`（`projects_tasks` 聚合读口） | `project-aggregate.test.ts` 7 例（旧实例别名并进同名项目、计数相加、同任务去重、条数有界）；`project.test.ts`（`project_id` 过滤不编造任务、无聚合端口 ⇒ `projects_tasks: null` + `aggregate_readable:false`）；worker 池**不按项目分裂**（一套 transport / 一套能力池，服务进程唯一） |
| ⑥ | **单服务多项目**；cwd 与仓库解耦；**退役「派单根回落进程 cwd」**；一次性迁移（`wsp_sandbox` → `stratix`，`wsp_demo` 退役） | 组合根 `src/stratix-gateway/index.ts`：全进程**一份** `projectRegistry`（`createProjectRegistryService`）+ 实例清单兼容别名层（`mirror.syncProject`）+ 默认角色物化；派单根不再由进程 cwd 决定（凡有项目登记 ⇒ 按登记检出；只有「没登记 + 不在实例清单」才回落 cwd，属最后一级） | 现场：同一个服务进程（PORT 7624）同时管 `stratix` 与 `lra` 两个项目，两个项目各自的 worktree 落在**各自的仓**（§4）；迁移：`gateway.log` 实录 `[project] 旧 wsp_sandbox 已迁移为项目 stratix（检出 …）`；`retired_legacy_ids: ["wsp_demo"]` |
| ⑦ | **项目目录/配置是项目常量**；副驾**只报 projectId** | 项目的检出 / 数据目录 / 车道策略 / 类型包 / 默认角色都存在注册表里（派单时按项目取，不随调用方漂移）；外露字段一律 `project_id`（`legacy_instance_map` 已改名为 `legacy_id_map` 以免「实例」上外露） | `docs/UBIQUITOUS-LANGUAGE.md` §7「项目域（Project）」8 条；`project.test.ts`（外露字段全 snake_case 且带 `project_id`）；副驾口实测只报 `project_id`（§4） |

**术语裁定（owner 21:43，违反即返工）**：对外接口 / 文档 / UI / 编排措辞一律「项目（Project）」；「实例（instance/wsp）」只作为迁移期内部兼容别名保留。
本单已做：项目域工具外露字段 `legacy_id_map` / `retired_legacy_ids`；`UBIQUITOUS-LANGUAGE.md` 新增 §7 并登记别名注记；`MCP-SPEC.md` 项目域四件统一用「项目」。未全量清扫的部分见 §7-C。

## 3. 交付清单 · 七项

| # | 交付项 | 状态 | 落点 |
|---|--------|------|------|
| 1 | 注册原语 + 校验 + 审计 | ✅ | `project-registry.ts` / `project-registry-node.ts` / `mcp/tools/project.ts`；落盘 `<dataDir>/project-registry.json`（原子写）+ `<dataDir>/project-registry-audit.jsonl`（append-only：谁、何时、改了什么） |
| 2 | 数据分域迁移（一次性 + 迁移映射读口） | △ | 账本已按项目分域 + 一次性迁移 + 迁移映射读口；**`task-workspaces/` 与 `task-artifacts/` 未按项目分层** —— 原因与下一步见 §7-B |
| 3 | 任务带 projectId；派单 worktree 基于注册检出；零上下文污染 | ✅ | 任务行 `instanceId` + `resolveDispatchRoot` 按项目解析 + `dispatch-cwd` 传任务维度（现场补出来的缺，见 §7-G） |
| 4 | 双项目现场验证（LRA 检出注册为第二项目 + 派真任务 + 聚合读口看得到两个项目） | ✅ | §4（现场实例 PORT 7624） |
| 5 | 术语表更新 + 全仓措辞清扫 | △ | `UBIQUITOUS-LANGUAGE.md` §7 + 项目域工具措辞已收口；既有工具面上历史遗留的「副本/实例」措辞**未全量**清扫 —— §7-C |
| 6 | 测试（注册校验 / 路由落点正确 / 分域隔离 / 聚合读口）落在实现旁的 `__tests__/` | ✅ | §5 |
| 7 | 报告落盘 + 自证 | ✅ | 本文件（先落盘，再补细节） |

## 4. 双项目现场验证（自证 · 五条完成标准）

### 4.0 现场怎么跑的

- **隔离实例**（不动 owner 正在用的 dev 实例）：`PORT=7624` / `WS_PORT=7625` / `DATA_DIR=/tmp/stratix-r1-live/data`，从本单 worktree 起 `npx tsx src/stratix-gateway/index.ts`。
- **CLI 替身**：`/tmp/stratix-r1-live/bin/claude`（在隔离目录里，不在仓内）。why：派单链要**真跑**（core 状态机 → 队列 → transport → spawn 子进程 → 落库 → 交付门禁），但不许调真模型（不花 token、不依赖网络、不写 LRA 主检出）。替身在自己的工作区里写一个证据文件 `docs/r1-live-evidence.md` ⇒「代码精确落在该项目」可被 G2 门禁真跑验收命令验证。
- **检出路径**：LRA 主检出 `/home/hotjp/Work/long-run-agent` **全程零改动**（`/home` 是**只读** btrfs 子卷，`git worktree add` 无法在里面建 ref ⇒ 首次派单报 `workspace_unavailable`）。处置：把 LRA 克隆到可写处 `/tmp/stratix-r1-live/lra-clone`（同一 HEAD `c6a2998`），用 `stratix_project_update` 把项目 `lra` 的检出改指到克隆；**首次对真实 LRA 路径的注册留在审计流水里**。宿主项目 `stratix` 同理指向 `/tmp/stratix-r1-live/stratix-clone`（避免在 owner 的共享仓里造分支）。

### 4.1 注册：两个项目（一个服务进程）

`stratix_project_register` / `stratix_project_update` 后的注册表（`<dataDir>/project-registry.json`）：

```json
{ "version": 1, "projects": [
  { "projectId": "stratix", "name": "Stratix 宿主", "checkoutPath": "/tmp/stratix-r1-live/stratix-clone", "status": "active" },
  { "projectId": "lra", "name": "长跑代理", "checkoutPath": "/tmp/stratix-r1-live/lra-clone",
    "typePack": "lra-types", "defaultRoles": ["worker"], "status": "active" }
]}
```

`stratix_project_list`（**聚合读口**）：

```json
{ "projects": [ {"project_id": "lra", ...}, {"project_id": "stratix", ...} ],
  "total": 2, "total_registered": 2,
  "projects_tasks": [
    { "project_id": "lra",     "instance_ids": ["lra"],                  "in_flight": 1, "ready": 0, "terminal": 3,
      "tasks": [{ "task_id": "task_1797347131518_6", "character_id": "worker_lra", "status": "running", "title": "R1 并行验证 · 第二项目" }] },
    { "project_id": "stratix", "instance_ids": ["stratix", "wsp_sandbox"],  "in_flight": 1, "ready": 0, "terminal": 2,
      "tasks": [{ "task_id": "task_1797347131484_4", "character_id": "character_1797346896573_1", "status": "running", "title": "R1 并行验证 · 宿主项目" }] }
  ],
  "aggregate_readable": true,
  "legacy_id_map": { "wsp_sandbox": "stratix", "wsp_demo": "stratix" },
  "retired_legacy_ids": ["wsp_demo"] }
```

### 4.2 并行：两个项目同窗在办（判据 ① / ⑤）

两条任务**相隔 0.03 秒**派出（替身 CLI 先吐 init 再空转 15 秒 ⇒ 保证同窗在办）：

| 项目 | task_id | 角色 | instance | 分支 | 基点 → 头 | 交付 | 验证 | 写范围 | G2 |
|------|---------|------|----------|------|------------|------|------|--------|----|
| `stratix`（宿主） | `task_1797347131484_4` | `r1host`（`character_1797346896573_1`） | `wsp_sandbox` | `stratix/r1-par-host` | `d2f57c0` → `9a9d4c9` | `docs/r1-live-evidence.md`（+6 行） | `test -f docs/r1-live-evidence.md` exit **0** | `passed` | `passed` |
| `lra`（第二项目） | `task_1797347131518_6` | `worker`（`worker_lra`） | `lra` | `stratix/r1-par-lra` | `c6a2998` → `2efc704` | `docs/r1-live-evidence.md`（+6 行） | 同上 exit **0** | `passed` | `passed` |

- 基点不同：`d2f57c0` = **Stratix 仓**的 HEAD；`c6a2998` = **LRA 仓**的 HEAD ⇒ 两条任务的 worktree 各自基于**自己项目**的检出（判据 ③）。
- 分支各自落在自己的仓里（`git branch` 在两个克隆里各见自己那条；owner 的共享仓里 `git branch --list 'stratix/r1-live*'` 为空）。
- 终态：`stratix_project_list` 聚合读口 ⇒ `lra: terminal 4`、`stratix: terminal 3`，`in_flight` 双双归 0。

### 4.3 判据逐条自证

| 完成标准 | 自证 | 判定 |
|----------|------|------|
| ① 多个项目并行推进任务 | 同一服务进程内两条任务同窗 `in_flight=1/1`（§4.2），各自 completed 且交付物落盘 | ✅ |
| ② 项目间零上下文污染 | 任务行带项目维度（`instance_id` = 各自项目）；工作区基点按项目解析（各自仓 HEAD）；两边的证据文件互不可见；账本分域（`<dataDir>/ledger/projects/{stratix,lra}/tasks/*.md`，各自文件互不混写） | ✅ |
| ③ 每个项目的代码精确落在该项目 | 判据 = 分支所在仓 + 基点 commit + 变更文件清单：宿主任务落 Stratix 仓（`stratix/r1-par-host` @ `d2f57c0`），第二项目任务落 LRA 仓（`stratix/r1-par-lra` @ `c6a2998`）；`writeScope`/`G2` 均 `passed` | ✅ |
| ④ 副驾能精确读到项目历史 | 副驾口 `/mcp/copilot` 实测：`stratix_project_list` → 两个项目各自的检出/类型包/计数；`stratix_task_list{view:"aggregate"}` → `projects[]` 按项目分组 + `instances[]` 兼容别名明细 + `project_totals`；`stratix_task_status{task_id}` → 单条任务明细（含 workspace/分支/门禁）。**副驾只报 `project_id`**（不报「实例」） | ✅ |
| ⑤ 同时派两个项目时副驾零混淆 | 并行窗口内副驾读到的 `projects_tasks` 两个桶各自独立（`lra` / `stratix`，计数不串），任务 id、角色 id、工作区分支互不交叉；`legacy_id_map` 明示旧别名归属（`wsp_sandbox`→`stratix`），`wsp_demo` 明示退役 | ✅ |

现场证据留档（隔离目录，不入库）：`/tmp/stratix-r1-live/evidence/`（`project-list-parallel-fixed.json` / `project-list-final-fixed.json` / `wait-par-host.json` / `wait-par-lra.json` / `assign-*.json`）。

## 5. 测试（落在实现旁 · `__tests__/`）

新增（6 个文件，全部贴实现放）：

| 文件 | 钉住什么 |
|------|----------|
| `src/app/services/__tests__/project-registry.test.ts` | 注册写入注册表 + 审计；非 git 检出 ⇒ `not_git_repository` 且**零副作用**；路径重叠 ⇒ `conflict`；字符串前缀不算重叠；非法 id ⇒ `invalid_arguments`；重复 id ⇒ 冲突；`update` 只动给定字段且重跑重叠校验；`update` 不存在 ⇒ `not_found`；归档 / 取消归档；镜像失败 ⇒ **整单回滚**（注册表复原 + 不留审计）；角色物化失败 ⇒ 回滚；物化只调一次；`list` 按 id 排序；落盘失败 ⇒ `persistence` |
| `src/app/services/__tests__/project-data-paths.test.ts` | 旧 `wsp` 前缀映射（`wsp_sandbox` / `wsp_demo` / `wsp_*` → `stratix`）；真实 id 恒等；映射表冻结；`projectIdWasRenamed`；`canonicalInstanceId` 双向；路径助手；目录名消毒；`pathsOverlap` 按**段**判定 |
| `src/app/services/__tests__/project-aggregate.test.ts` | 按规范项目 id 归并（旧实例别名并进同名项目）；计数相加；同任务 id 去重；摘要条数有界；`createdAt` 为空排最后；空输入不编造；升序稳定 |
| `src/app/services/__tests__/ledger-project-partition.test.ts` | 旧域（`wsp_sandbox` / `default`）⇒ `projects/stratix`（幂等 + 留痕）；撞名 ⇒ 旧副本**隔离**进 `ledger/orphaned/`（不删）；`projects/` `orphaned/` 不被当旧域；两个项目的投影互不串；域内名字漂移 + 真 `Database` 适配器；项目数据根对齐 |
| `src/stratix-gateway/mcp/__tests__/project.test.ts` | 四件工具的域/只读标记；注册 → 列出往返（外露字段 snake_case：`project_id` / `checkout_path` / `lane_policy.max_concurrent`）；一个进程里两个项目；`project_id` 过滤返回**空数组**（不编造任务）；`legacy_id_map` / `retired_legacy_ids`；错误码（`invalid_arguments` / `internal_error`）；缺端口 ⇒ `internal_error`；无聚合端口 ⇒ `projects_tasks: null` + `aggregate_readable:false`；有聚合 ⇒ 分项目计数 |
| `src/stratix-gateway/service/__tests__/project-dispatch-routing.test.ts` | 角色属于项目 ⇒ 派单根 = **注册检出**（压过实例清单与进程 cwd）；角色属于没登记的旧实例 ⇒ 逐字不变（实例清单 path）；既没登记也不在清单 ⇒ 回落进程 cwd；**角色未分配归属 + 任务自带项目维度** ⇒ 派单根 = 该项目的注册检出（现场补出来的缺，§7-G）；项目归档 ⇒ 不再拿它的检出当派单根 |

改（对齐新布局，非新行为）：`src/app/__tests__/ledger-projection-service.test.ts`（账本分域布局）、`src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts`（账本路径）、`tests/stratix-ledger-cli.test.ts`（CLI 路径 + `project=stratix`）。

夹具纪律：路由用例用**真 SQLite + 真 `bootStratixService` + 真 `git init` 检出 + 真 Node 注册表落盘**（注册校验要验「是不是 git 仓」，mock 不掉）；不调真 CLI（transport 用只记 prompt 的假实现）。

## 6. 验收门禁

| 门禁 | 命令 | 结果 |
|------|------|------|
| 类型检查 | `npm run typecheck` | **0 错误**（含 task-engine 重建） |
| 定向单测（派单口径） | `npx jest src/stratix-gateway src/app/services --silent` | **144 套件 / 1772 用例 / 0 失败** |
| 全量单测 | `npx jest --silent --maxWorkers=4` | **821 套件（1 跳过）/ 12842 用例 / 0 失败**（首轮 1 挂 = 架构铁律 LAW-5 撞名，见 §7-H，已修后复跑全绿） |
| lint（只 lint 本单改动文件，不列 `__tests__/` / `scripts/` / `tests/`） | `npx eslint --cache --max-warnings 200 <改动文件清单>` | **本单净增 0**；余下 17 处 `import/order` 是**基线 6d2c7935 就有的**（server 3 / context 2 / types 2 / index 7 / task-service 3）—— 按「最小变更」不越界改动无关代码 |
| 真机验证证据 | 见 §4 | 第二项目真任务 worktree = `/tmp/stratix-r1-live/data/task-workspaces/task_1797347131518_6/worktree`（基点 `c6a2998` = LRA 仓 HEAD），交付物 `docs/r1-live-evidence.md`（+6 行），写范围 / G2 均 `passed`；聚合读口同屏见两个项目 |
| 报告先落盘再补细节 | `reports/weak-model/project-register-r1-20261215.md` | ✅ 先落盘（开工即建），随做随补 |
| 增量纪律（每 15 分钟至少一次提交） | `git log` | ✅ 6 次提交（见下） |

提交序列（分支 `stratix/task_1797345040499_19`，基线 `6d2c7935`）：

```
d097cac7 style(stratix): 项目注册原语 R1 第六段（lint 收口：只修本单引入的 import 序）
b56ea6e1 feat(stratix): 项目注册原语 R1 第五段（术语收口 + 派单根按任务项目维度解析）
d2f57c00 feat(stratix): 项目注册原语 R1 第四段（派单根路由用例 + 分域隔离用例 + 迁移撞名修缺陷）
96273cfb feat(stratix): 项目注册原语 R1 第三段（测试落位 + 账本分域布局对齐 + MCP-SPEC 登记）
4c052d1e feat(stratix): 项目注册原语 R1 第二段（数据分域 + 项目维度读口 + 默认角色物化）
57c02312 feat(stratix): 项目注册原语 R1 第一段（注册表 + MCP 项目域四件 + 派单根按项目解析）
```

## 7. 据实记录的偏差、缺口与判断依据

- **A. 权威文档缺节**：派单点名的 `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` §二十四 / §二十五 **不存在**（worktree 与主检出同文件都只到 §十五、168 行；详见 §1）。本单以派单正文列出的 7 条定案 + 5 条完成标准为执行口径，不猜原文措辞。
- **B. `task-workspaces/` 与 `task-artifacts/` 未按项目分层（交付项 2 的剩余部分）**：账本已按项目分域（`ledger/projects/<id>/`），另两处仍是全局 `<dataDir>/task-workspaces/<taskId>/worktree`、`<dataDir>/task-artifacts/<taskId>/`。
  - **为什么不直接改**：禁改文件 `src/app/services/persistence/instance-loader-node.ts` 的 `workspaceDataDir()` 硬编码三段推导 —— `basename(cwd)=='worktree' && basename(taskDirectory)==taskId && basename(workspacesDirectory)=='task-workspaces'`，命中才返回 dataDir。若按派单字面把布局改成 `<dataDir>/task-workspaces/<projectId>/<taskId>/worktree`，该推导恒返回 `null` ⇒ 孤儿任务对账失去 dataDir（现场保存 / 执行根定位退化的既有链路）。
  - **可行路径（R2 建议）**：① 改成 `<dataDir>/projects/<projectId>/task-workspaces/<taskId>/worktree` —— 保留三段推导（`task-workspaces` 段仍在），同时满足「按项目分层」；② 或改禁改文件让推导认第四段。① 的代价是工作区登记处（`<dataDir>/task-workspaces/registry.json`）与 GC 链要跟着认多根目录 —— 那条链被多层用例钉死，R1 不动。
  - **影响面**：完成标准 ②③④⑤ 均不依赖该布局（判据是「任务带项目维度 + worktree 基点按项目解析 + 账本分域 + 聚合读口」），故本单自证仍成立；缺口如实记账。
- **C. 「实例/副本」措辞未全量清扫**：项目域（对外新面）已统一为「项目」，但既有工具面（`stratix_task_list` / `stratix_task_status` 等）仍带 `instance` 参数与 `instance_id` 字段 —— 那是 core 契约的归属维度（`instanceId` 是既有系统任务/角色/会话/世界态的真相源，本单禁改 core），对外改名会破坏既有调用方与 pinned 用例。做法：保留为**兼容别名**，在 `UBIQUITOUS-LANGUAGE.md` §7 登记「旧 id（兼容别名）」，并把项目域工具的对外字段从 `legacy_instance_map` / `retired_instance_ids` 改成 `legacy_id_map` / `retired_legacy_ids`（本单新增面不带「实例」字样）。
- **D. 现场第二项目用的是 LRA 的**克隆**，不是主检出**：`/home` 是**只读** btrfs 子卷（`findmnt` ⇒ `ro`），git 在里面建不了 ref ⇒ `git worktree add` 报 `cannot lock ref` ⇒ 派单报 `workspace_unavailable`。处置：克隆到 `/tmp/stratix-r1-live/lra-clone`（同一 HEAD `c6a2998`）并 `stratix_project_update` 改指。**LRA 主检出全程零改动**：`HEAD` 仍 `c6a2998`、无新分支、无新 worktree 登记、`git status` 干净。
- **E. 现场 CLI 是替身**：不调真模型 ⇒ 本单现场证明的是「派单链真跑 + 交付门禁真跑 + 落点精确」，**不**证明模型产出质量。
- **F. 现场跑在隔离实例**：`PORT=7624` / 数据目录 `/tmp/stratix-r1-live/data`，未动 owner 正在用的 dev 实例；主检出未写；LRA 仓只作路由目标（未改其代码）。
- **G. 现场补出来的缺（已修）**：派单时调用方显式指定了项目（任务的 `instance_id`），而角色档案的归属可能还是 `null`（待分配）⇒ 原先只看角色 ⇒ 派单根退回**进程 cwd** ⇒ 代码落错仓（这正是要退役的旧派单根）。修法：`DispatchCwdProvider` 加第二个可选参数 `instanceId`，`task-service` 在工作区基点与失败现场保存处把**任务的项目维度**传下去，`boot.ts` 的 `resolveDispatchRoot` 按「显式任务维度 → 角色归属 → 实例清单 → 进程 cwd」取值。修完复验：宿主项目的分支从共享仓（`stratix/r1-live-host`，已删）变成克隆仓里的 `stratix/r1-par-host`。用例：`project-dispatch-routing.test.ts` 第五条。
- **H. 首轮全量 jest 撞架构铁律 LAW-5（已修）**：全量首轮 1 挂 —— `architecture-laws.test.ts` 判 `src/app/services/project-registry.ts:37 ProjectStatus` 违反「契约名单一事实源」：**core 已有同名契约** `ProjectStatus`（src/core/types.ts，**实例级**状态 active/idle/archived/missing），本单在注册表里另写了一份同名但不同义（项目登记状态 active/archived）⇒ 撞名。
  修法：注册表那份改名 `ProjectRegistrationStatus`（并注明 why 不叫 `ProjectStatus`：同名 ≠ 同义的两份定义），复跑架构套件与全量 jest 全绿。
  **教训**（与本仓既有教训同款）：新增契约名先 grep core 有没有同名；撞名报错的位置指向**我的文件**，但病根是「名字撞了既有契约」。

---

# R2 返修段（project-register-r2 · 续完 R1 收口）

- 日期：2026-12-15
- 角色：观澜（Lv.6 · EXP 2020 · claude-code）
- 派单：mission_1797348417789_51（task_1797348503136_29）
- 基线：`3c5e3492`（= `stratix/task_1797345040499_19` 分支 tip：R1 六段提交 + WIP 保全）
- 本分支：`autopilot/project-register-r2`
- 性质：**收口验证**，不是重做。R1 六段已复核过，本段不改业务语义。

## 8. R2 现场快照

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797348503136_29/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/project-register-r2
$ git log --oneline -1
3c5e3492 chore(stratix): WIP task_1797345040499_19（观澜 R1 收口中断保存：registry 微调+战报）
```

## 9. 改名与换分支

| 项 | R1 现场 | R2 现场 |
|----|---------|---------|
| 分支 | `stratix/task_1797345040499_19` | **`autopilot/project-register-r2`**（从 `3c5e3492` 起，未改写历史） |
| 契约名 | `src/app/services/project-registry.ts` 自造 `ProjectStatus`（active/archived） | 改名 **`ProjectRegistrationStatus`**（`3c5e3492` 已落，R2 复核确认） |
| 改名原因 | —— | core 契约已有同名 `ProjectStatus`（`src/core/types.ts:1343`，**实例级** active/idle/archived/missing）⇒ 撞架构铁律 LAW-5「契约名在仓库内不得有第二处独立定义」；同名 ≠ 同义的两份定义 |
| 全仓残留 | —— | `grep 'ProjectStatus'` 只命中 core 契约本身 + core 侧消费者 + 无关历史文档；**注册表这份已无残留**，架构套件 LAW-5 复跑 0 违规 |

## 10. 改动范围核对（越界即报告）

`git log --oneline origin/master..HEAD` = 7 提交；`git diff --name-only origin/master...HEAD` = 33 文件。

按禁改清单逐条扫（`src/core/`、`src/hud/`、`src/world/`、`src/app/services/persistence/`、`packages/`）：**零命中** —— 越界清单干净。

改动落点分布（与派单给的允许面一致）：

| 落点 | 文件数 | 说明 |
|------|-------|------|
| `src/app/services/**` | 13（实现 8 + 本目录 `__tests__/` 4 + `src/app/__tests__/` 1） | 注册表 / 数据分域 / 聚合读口 / 派单供给口 |
| `src/stratix-gateway/mcp/**` | 11（实现 6：`context` / `copilot` / `server` / `types` + `tools/` 2 + `__tests__/` 5） | 项目域四件工具 + 注册 + 副驾白名单 + 上下文端口 |
| `src/stratix-gateway/service/**` | 3（`boot.ts` 1 + `__tests__/` 2） | 派单根按项目解析 |
| `src/stratix-gateway/index.ts` | 1 | 组合根装配（注册表单例 + 兼容别名层 + 角色物化） |
| `docs/**` | 2 | `MCP-SPEC.md`（§2.67–§2.70 + 件数/清单改期）、`UBIQUITOUS-LANGUAGE.md` §7 |
| `reports/**` | 1 | 本文件 |
| `scripts/` + `tests/` | 2 | `stratix-ledger.mjs`（账本分域 CLI 路径）+ 其用例（同目录，不在 `__tests__/`） |
| **合计** | **33** | 与 `git diff --name-only origin/master...HEAD` 行数一致 |

> 注：`src/stratix-gateway/index.ts`、`scripts/stratix-ledger.mjs`、`tests/stratix-ledger-cli.test.ts` 三处落在派单列举的六个目录之外，但**都不在禁改清单**内，且是 R1 已复核过的既有改动（分别落在第一/二/三段提交里）—— R2 不动它们，也不算越界。

## 11. R2 验证证据

| 门禁 | 命令 | 结果 |
|------|------|------|
| **合同门禁 ①** 类型检查 | `npm run typecheck` | **exit 0**，0 个 `error TS`（含 task-engine 重建：dist 清单 14 文件，fingerprint `dcde963f…`） |
| **合同门禁 ②** 定向单测 | `npx jest src/stratix-gateway src/app/services --silent` | **exit 0** —— **144 套件 / 1772 用例 / 0 失败**（23.6s） |
| 架构铁律（合同② 的路径过滤不含 `src/architecture`，故单跑） | `npx jest src/architecture --silent` | **exit 0** —— 5 套件 / 34 用例 / 0 失败；**LAW-5 = 0 违规**（改名后专项复核） |
| 全量单测 | `npx jest --silent --maxWorkers=4` | **exit 0** —— **821 套件通过 / 1 跳过 / 12842 用例（19 跳过）/ 0 失败**（134.8s） |
| lint（只 lint 本单改动文件，不列 `__tests__/` / `scripts/` / `tests/`） | `npx eslint --cache --max-warnings 200 <16 个改动源文件>` | HEAD **17 处** `import/order`；同命令在 `origin/master` 基线检出上跑 = **19 处**，且 HEAD 的 17 处**是基线 19 处的子集**（master 另有 2 处 `escalation-chain` 相关，HEAD 已不存在）⇒ **本单净增 lint 错误 = 0** |

**归因结论**：本轮验证**零失败** —— 既没有本分支引入的失败，也没有既有失败（挂 = 0）。故 R2 的「收口微调 a) 验证暴露的失败修复」**无单可修**；实际改动只有 b) 本报告 R2 段。**业务代码一行未动**（R1 六段语义原样保留）。

### 11.1 lint 基线比对怎么做的（可复现）

在同一仓另起一个 detached worktree 检出 `origin/master`，软链本 worktree 的 `node_modules`，对**同一组 5 个文件**跑同一条 eslint 命令（`--format json` 后逐条抽 `file :: ruleId :: message` 做集合比对），比完即删临时 worktree（`git worktree remove --force`，已确认 `/tmp/stratix-master-lint` 不复存在、`git worktree list` 无残留）。

## 12. 卡死经过（一句话）

R1 第六段之后的**收尾段输出涓流卡死**，worker 在 idle 纪律下被判停，其现场由 `3c5e3492`（WIP 保存：registry 改名 + 本文件补 §7）保全 —— 本段即从那个 tip 起续做，**未重做 R1 六段**。

## 13. R2 交付清单

| # | 项 | 状态 |
|---|----|------|
| 1 | 改动范围核对（禁改清单零命中 + 落点分布） | ✅ §10 |
| 2 | `npm run typecheck` = 0 失败 | ✅ §11 |
| 3 | `npx jest src/stratix-gateway src/app/services --silent` = 0 失败 | ✅ §11 |
| 4 | 补跑架构套件（LAW-5 改名后复核）= 0 违规 | ✅ §11 |
| 5 | 补跑全量 jest = 0 失败 | ✅ §11 |
| 6 | lint 基线比对 = 本单净增 0 | ✅ §11 |
| 7 | 战报补 R2 段（改名 / 换分支 / 验证证据 / 卡死一句话） | ✅ §8–§13（本节） |
| 8 | 提交到 `autopilot/project-register-r2` | ✅（本段单独一笔提交） |

**R2 未做（且不做）**：不 push、不开 PR、不 merge、不写主检出（`/home/hotjp/Work/stratix`）；不动 `src/core` / `src/hud` / `src/world` / `src/app/services/persistence` / `packages`；不改 R1 六段的业务语义；**不重新设计**（R1 §7-B 记的 `task-workspaces/` / `task-artifacts/` 未按项目分层这一缺口，本段只记账不动手 —— 它要改禁改文件 `src/app/services/persistence/instance-loader-node.ts` 的三段推导，越界）。
