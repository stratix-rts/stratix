# 任务治理增强 R2 返修：mission labels 与批量优先级（mission_1797126419047_14 R2）

> 角色：试墨（minimax 通道）· 任务号：task_1797231258745_30 · 分支：`autopilot/mission-1797231246452-29`
> 开工时在该目录里实测的输出（原样贴出）：
>
> ```
> $ pwd
> /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797231258745_30/worktree
> $ git rev-parse --abbrev-ref HEAD
> autopilot/mission-1797231246452-29
> ```
>
> 未 push、未开 PR、未 merge、未写主检出（主检出在 `/home/hotjp/Work/stratix`）。

## 1. 一句话

owner 2026-12-13 09:44 探针实测的两个缺口（任务本体没有 label 字段 / 既有 mission 的 priority 无工具可改）合一张单修完：新增 MCP 工具 `stratix_mission_update`（批量改 priority 与 labels），给 `stratix_mission_create` 加可选 `labels`，`stratix_mission_status` 回显 labels，标签与改过的优先级落一条**文件面账本**，编组相位机一个字没动。

## 2. 两个缺口各自的修法与理由

### 2.1 缺口一：任务本体（mission）没有 label 字段

**修法**

| 环节 | 落点 | 说明 |
|---|---|---|
| 数据模型 | `packages/task-engine/src/types.ts`：`MissionView.labels?: readonly string[]` + `MAX_MISSION_LABELS = 16` | 缺省 = 无此键（与其余可选字段同一口径） |
| 建单归一 | `packages/task-engine/src/mission-machine.ts`：`createMission` 接受 `labels`；`normalizeLabels` 去重保序 / 丢空串 / 截断到上限 | 原样不 trim |
| MCP 入参 | `src/stratix-gateway/mcp/tools/mission.ts`：`stratix_mission_create` 新增**可选** `labels`（数组，上限 16） | 建档**之前**校验 |
| 词表校验 | core 的 `validateLabels`（`src/core/labels/vocabulary.ts`） | 复用既有四命名空间，不新增 |
| 读回 | `stratix_mission_status` 单条与列表模式都回 `labels`（没挂标签时是空数组） | 读面先合账本再回 |

**理由**

- **复用既有四命名空间**（kind / lang / domain / skill），不新增 —— 词表由 `stratix_label_define` 维护，任务标签挂上去之后 worker 画像那侧的标签语义不用重定义。
- **校验用 core 的同一份 `validateLabels`**：不在词表里 ⇒ `unknown_label`（带 `details.unknown`）；形状不对 ⇒ `invalid_arguments`。两件事两个错误码，与 `stratix_task_enqueue` / `stratix_worker_profile_set` 同一口径。
- **建档之前校验**：不在词表里直接拒收，这次调用**一条编组任务都不建**（零副作用，名册里不留孤儿）—— 与 `stratix_mission_create` 既有的「先验后建」纪律同款。
- **标签原样保存、不 trim**：带空白的标签是「形式不合法」，洗白它会把拼错的标签变成另一个标签（`stratix_label_define` 文件头的同一纪律）。
- **上限 16 个**：标签随任务进 WorldState 全量广播，无界标签能把一次广播撑爆。

### 2.2 缺口二：既有 mission 的 priority 无工具可改（批量调整不存在）

**修法**：新工具 `stratix_mission_update`（`src/stratix-gateway/mcp/tools/mission.ts`，mission 域写面，排序位 6.5，第 19 位）。

- 入参：`mission_ids`（数组，1–64，去重保序）+ `priority`（可选，P0–P3）+ `labels`（可选，替换语义；传空数组 = 清空）。两个字段都不给 ⇒ `invalid_arguments`（没有要改的东西不改）。
- **整批要么全成要么全不成**：任何一条不在名册（`mission_not_found`）/ 已收尾（`mission_terminal`）/ 标签不合法（`unknown_label`）⇒ 整批拒收，账本一个字都不动。
- **只碰两个非相位字段**：域规则由 `@stratix-rts/task-engine` 的 `applyMissionMetadata` 裁决（相位一个字都不改；终态不改写 —— 与 `renameMission` 同一纪律）。相位词表（MissionPhase）零改动。
- **落点是文件面账本** `<dataDir>/mission-metadata.json`（原子替换写；条数上限 512、按 `updatedAt` 淘汰最旧的 —— 不会无界增长）。

**理由（为什么落文件面而不是改世界态）**

- core 侧**没有**「改既有 mission 的 priority / labels」的通道：`mission.create` 命令只带 `priority` / `brief` / `dependsOn`，`HudCommand` 的契约文件（`src/core/types.ts`）与 core 的任务域写入面（`src/core/mission/**`）都在本单**禁止触碰**的写范围里。
- 工具层另开文件面是本仓已有的做法：§2.28 的标签词表（`label-vocabulary.json`）、§2.57 的双轨合成记录（`<dataDir>/dualtrack/`）都是「core 零 IO、工具层拥有数据面」这一类。
- **相位仍在 core 世界态里**（真相唯一），账本只管两个非相位字段 —— 不造第二份相位真相。
- **读面一律先合账本再回**：有效优先级 = 账本值 ?? 世界态值；`stratix_mission_status` 回显 labels；`stratix_mission_ready` / `stratix_copilot_status` 的就绪队列按**有效优先级**排序 —— 改过的优先级真的进排序（不是只改了账本、队列还按旧值排）。
- 建单时的 `priority` 仍走 core（`mission.create` 命令带进去，真值）；只有**更新**走账本。

### 2.3 交付口径对照

| 交付定义 | 落地位置 |
|---|---|
| ① `stratix_mission_create` 增可选 `labels`（经既有词表校验）+ `stratix_mission_status` 回显 | `src/stratix-gateway/mcp/tools/mission.ts`（create 的 schema / handler / 回执；status 的单条与列表两处） |
| ② 新增 `stratix_mission_update`（改 priority 与 labels，支持批量，非法值拒收，不动相位机） | 同文件新增 `missionUpdateTool`；域规则 `packages/task-engine/src/mission-machine.ts` 的 `applyMissionMetadata` |
| ③ 测试三钉 | 见 §3 |
| ④ MCP-SPEC 同步（§2 工具面表加行 + §5.5 追加一行） | `docs/MCP-SPEC.md`：§2 工具面表第 19 行 + §2.59 小节 + §5.5 v1.59（**只加不删**） |
| ⑤ 工具注册面 + 副驾白名单 | `src/stratix-gateway/mcp/server.ts`（`DEFAULT_MCP_TOOLS` 第 19 位）+ `src/stratix-gateway/mcp/copilot.ts`（`ATLAS_COPILOT_MCP_TOOL_NAMES`） |

## 3. 测试三钉（结果）

新增 `src/stratix-gateway/mcp/__tests__/mission-labels-update.test.ts`（走完整协议路径：schema 门 + 信封 + isError；真 core 运行时 + 真落盘账本，**不打桩**）与 `packages/task-engine/tests/mission-labels.test.ts`（包纯函数层）。

| 钉 | 用例 | 结果 |
|---|---|---|
| a 建单带 labels → status 回读一致 | 「钉一：建单带 labels → status 读回一致（同一份清单，不洗白、不缺席）」 | ✅ 建单回执 `labels: ['kind:feature','domain:mcp']`；status 单条与列表模式读回同一份清单 |
| b 批量改多单 priority 生效 | 「钉二：stratix_mission_update 批量改多单 priority 生效（读回 + 就绪队列排序真的变了）」 | ✅ 两条改成功（`updated_count=2`）、两条 status 读回 P0、未改的仍 P2；**就绪队列顺序真的变了**（改前 [甲,乙,丙] → 改后 [甲,丙,乙]，丙这条 P0 排到 P2 的乙前面） |
| c 非法标签拒收 | 「钉三：非法标签（词表外 / 命名空间错）拒收，且整批不落盘」 | ✅ `kind:does-not-exist` 与 `bogus:thing` 均回 `unknown_label`；两次被拒都没落盘（labels 仍为空、priority 仍 P2） |

另附 5 例边界用例（建单带词表外标签 ⇒ `unknown_label` 且一条都不建；批量里混一条不在名册 ⇒ 整批 `mission_not_found` 且已改的那条也不落盘；两个字段都不给 ⇒ `invalid_arguments`；非法 priority ⇒ `invalid_arguments`；终态单 ⇒ `mission_terminal`）与 6 例包级用例（标签归一口径 / `applyMissionMetadata` 的字段隔离、替换语义、清空、幂等、终态拒写）。

**新增测试合计 14 例，全过。**

## 4. 门禁（自跑，全绿）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 类型 | `npm run typecheck` | ✅ 全绿（无错误输出；含 `@stratix-rts/task-engine` 构建） |
| 测试 | `npx jest packages/task-engine src/stratix-gateway/mcp --silent --maxWorkers=2` | ✅ **69 个套件 / 1170 个用例全过**（0 失败 0 跳过） |

改动涉及既有注册面不变式（工具面 61 → 62 件），同步更新了三处既有断言：`__tests__/registry.test.ts`（清单加行 + 件数 + 「新工具插在 mission_status 之后、registry 之前」的不变式改为「update 在 status 之后、checkpoint 在 update 之后」）、`__tests__/transport.test.ts`（tools/list 期望顺序加一行）、`__tests__/character-edit.test.ts`（`registry.size` 61 → 62）、`__tests__/bearer-auth.test.ts`（tools/list 件数 61 → 62）。文档侧 `docs/MCP-SPEC.md` 的「注册工具矩阵」由 `registry.test.ts` 逐行校验，已同步（§2 工具面表第 19 行 + 后续行号顺移至 62）。

## 5. 写范围核对

本分支相对基线 `51ba732c` 的改动文件（全部在允许写范围内，**未触碰** `src/app/**`、`src/hud/**`、`src/world/**`、`src/core/**`、`scripts/**`、其它 docs）：

```
packages/task-engine/src/mission-machine.ts
packages/task-engine/src/types.ts
packages/task-engine/tests/mission-labels.test.ts
src/stratix-gateway/mcp/__tests__/mission-labels-update.test.ts
src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts
src/stratix-gateway/mcp/__tests__/character-edit.test.ts
src/stratix-gateway/mcp/__tests__/registry.test.ts
src/stratix-gateway/mcp/__tests__/transport.test.ts
src/stratix-gateway/mcp/copilot.ts
src/stratix-gateway/mcp/server.ts
src/stratix-gateway/mcp/tools/governance.ts
src/stratix-gateway/mcp/tools/mission-metadata-store.ts   （新增）
src/stratix-gateway/mcp/tools/mission.ts
docs/MCP-SPEC.md
reports/weak-model/2026-12-14-mission-governance-labels-update.md   （本文件）
```

标签词表**复用**既有四命名空间，未新增命名空间。

## 6. 遗留（如实报）

1. **core 世界态里的 `mission.priority` 不会跟着更新** —— core 的任务域写入面（`src/core/mission/manager.ts`）与 `HudCommand` 契约（`src/core/types.ts`）都在本单禁止触碰范围内，没有「改既有 mission 的 priority」的 core 命令。MCP 工具面的**有效优先级**以账本为准（status / 就绪队列都先合账本），但**直接读世界态的读方**（HUD 面板）看到的仍是建单时的旧值。要让世界态同步，需要后续单在 core 侧加一条 `mission.update` 命令（相位机不动，只改两个非相位字段）并把这份账本迁进 core —— 本单没有越界去做。
2. **HUD 侧还看不到标签** —— UI 的任务聚合要按标签筛，得让 HUD 读面接这份账本；`src/hud/**` 不在本单写范围。
3. **副驾端点的端口接线未做** —— `stratix_mission_update` 已进副驾白名单，但副驾 host 若没挂 `dataDir` / `labelStore`，工具会如实回 `internal_error`（**不假装改过了**）。组合根（`src/stratix-gateway/index.ts`）不在本单写范围，接线另开单。
4. **终态（done / cancelled）的编组任务拒绝改写**（`mission_terminal`）—— 沿用「终态历史不重写」的纪律（与改名同一口径）；批量里混了终态的单 ⇒ 整批拒收。
5. **批量上限 64 条 / 单条标签上限 16 个** —— 两条都是自设上限（回执体积与广播体积纪律）；真要一次改更多条，分批改。

（转圈）mcode 收工。
