# mission_reopen 原语 · R3 续交付报告（task_1797386946409_35 · 试锋 / dsh）

开工时实际工作目录与分支（在本任务 worktree 内执行）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797386946409_35/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797386946409_35
```

- 交付分支：`stratix/task_1797386946409_35`（基线 master `6863539d`）
- 续交付来源：R2 WIP 快照 `stratix/task_1797384993509_29` @ `6254891a`（基线 `5eafd164`）
- 本单写范围：`src/stratix-gateway/mcp`、`src/core/mission`、`docs/MCP-SPEC.md`、`reports/weak-model`（合同 G1）
- 报告日期：2026-12-16

## 一、改动面

R2 快照 8 文件 +661/−26 全量续用（内容与 `6254891a` 逐字一致，`git diff 6254891a -- <8 文件>` 为空），
R3 新增只有两处：

| 文件 | 动作 | 内容 |
|------|------|------|
| `src/stratix-gateway/mcp/types.ts`、`src/stratix-gateway/mcp/tools/mission.ts` | 微调 | eslint 改动文件 0 error 门禁触发的 import 顺序自动修复（`npx eslint --fix`，共 4 处 import/order：mission.ts 的 core/task 与 entity-scope 互换 1 处、types.ts 的三个 type import 归位；不含任何语义改动，typecheck / 定向套件复跑全绿） |
| `docs/MCP-SPEC.md` | 补件 | 矩阵 74 → 75 件（官方生成命令重跑，`stratix_mission_reopen` 位次 32 / 排序位 9.15，`complete` 9.1 与 `halt` 9.2 之间）；新增 §2.72 条目（四要素 + 入参/回执示例 + 显式拒绝与留痕纪律 + 映射）；头部 Spec 版本 v1.68 → v1.69；§2.14 目录挂 §2.72；§3.4 写工具清单与命令映射表各加一行（通道口径与 §2.56 双轨一致：窄口端口 `McpHost.missionWriter`，非 `HudCommand`）；§4.2 域表 mission 域补 `_reopen`；§4.2 增量段、§5.5 变更记录各加 v1.69 一行 |
| `reports/weak-model/mission-reopen-20261216.md` | 新增 | 本报告 |

代码面（来自 R2，R3 逐字复核后未改动一行）：

- `src/stratix-gateway/mcp/tools/mission.ts`：`missionReopenTool`（`stratix_mission_reopen`，order 9.15），
  同时确认被拒提示函数 `confirmRejectionHint` 移至 confirm 工具旁（纯挪位，逐字未改）。
- `src/stratix-gateway/mcp/server.ts`：`DEFAULT_MCP_TOOLS` 注册 `missionReopenTool`（complete 之后、halt 之前），
  件数注释 73 → 75。
- `src/stratix-gateway/mcp/types.ts`：新增窄口类型 `MissionReopener = Pick<MissionManager, 'reopenMission'>`；
  `McpHost.missionWriter` 类型扩为 `DualTrackMissionWriter & MissionReopener`（生产宿主由 `createCoreMcpHost`
  用同一份 store 的 manager 组装，天然含 `reopenMission`，零新增装配）。
- `src/stratix-gateway/mcp/__tests__/mission-reopen.test.ts`：+423 行守卫（真实 core 运行时，不打桩）。
- 既有四件测试小改：registry / transport / bearer-auth / character-edit 的件数断言 74 → 75 与注册序断言加行。
- `src/core/mission/**`：零改动 —— `reopenMission` 是 core 既有方法（@since task_1797009318241_10），
  manager 的手动重开 / release-manual-review / 静默 null 语义一字未动（符合「不改 manager.ts reopenMission
  既有语义」的边界）。

## 二、裁决依据

### 2.1 「MCP 层显式拒绝 vs core 静默 null」的取舍

同一件事，两层各守各的尺，不互相收编：

- **core（`manager.ts reopenMission`）静默返回 null 是对的，不动**：它是派单路径上的高频动作——角色任务
  完成时 task.assign 的后续钩子会对多半还在 `running` 的编组任务发起自动拉回，每次都报一条「非法迁移」
  warn 就是拿噪音盖住真正的拒绝。静默（不改相位、不发 Notice）是给高频路径的宽容。
- **MCP 工具必须显式拒绝，不能吃这个静默**：本工具是父会话**显式点名**「我要重开这一条」的写入口，
  调用方要的是「成了 / 没成 + 为什么」。静默返回一个看似成功的结果等于吞错误，会让父会话在以为已重开的
  编组任务上空等。所以工具先读当前相位：终态（done / cancelled）⇒ `mission_terminal`（终态不改写历史）；
  非 `awaiting_review` ⇒ `illegal_transition`（分相位给 hint：pending 指 `stratix_mission_confirm`，
  running 说明「没有重开一说」）；读后写前被并发写改掉的竞态兜底 ⇒ core 返回 null 时也回
  `illegal_transition`（不假装成功）。
- **写入面缺省如实报错**：`host.missionWriter` 不挂（本进程没接 core 运行时）⇒ `internal_error` +
  hint 指向同进程 HTTP `/mcp` 端点，绝不「自己在 MCP 层写状态」。
- **与既有工具同一纪律**：显式拒绝的形态与 `stratix_mission_confirm` 同款；「回执自己核实」（写之后回读，
  core 落了才报成功）与 confirm / withdraw / halt 同款；检查点走 `mission.checkpoint` 命令后回读核对
  「最后一条 = 自己写的那条」，与 `stratix_mission_checkpoint` 对静默记账的补位同款。

### 2.2 其它关键裁决

- **不走 HudCommand 总线**：总线没有 `mission.reopen` 命令，新增一条要改 core 契约文件并动 runtime 接线，
  超出本单写范围；与双轨（`DualTrackMissionWriter`）同一先例走窄口端口 `McpHost.missionWriter`。
- **身份只进留痕文本，不设 driver 闸**：mission 域既有写工具（create / confirm / cancel / complete）都不设
  driver 闸，重开同口径；操作者取 `host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER`（`external:mcp`），
  连同 ISO 时间与 reason 原文写进检查点 note——`MissionCheckpoint` 只有 `{ at, note }`，不新增账本、不加字段。
- **留痕溢出不回滚**：reason 已限 500 码点，但前缀仍可能把整条 note 顶过界；超界按检查点同款保头截尾加
  省略号，不因留痕溢出而回滚已落库的重开（相位是事实）。
- **排序位 9.15**：complete（9.1）与 halt（9.2）之间——「关单 / 叫停」是复核的两种结局，重开是复核的
  第三种结局，生命周期动作按语义距离聚拢；既有工具相对次序不变（客户端提示词缓存稳定）。

## 三、验收对照（门禁不放宽）

| 项 | 结果 |
|----|------|
| ① 仅接受 awaiting_review→running；其它相位 MCP 层显式 illegal_transition 拒绝、不静默 | ✅ 工具先查相位：pending / confirmed / running 各一例回 `illegal_transition`（hint 分相位指路），draft / 终态分别落 `mission_terminal` 路径外的显式拒绝；core 静默 null 兜底也回 `illegal_transition` |
| ② 重开检查点含操作者、时间、reason 原文 | ✅ `重开（awaiting_review → running）：<reason>（操作者 <driver>，<ISO>）`；测试断言 reason 原文、`操作者 <driver>`、ISO 时间正则、at > 0 |
| ③ tools/list 出现 stratix_mission_reopen 且 docs/MCP-SPEC.md 矩阵加行 | ✅ 件数 75、位次 32（9.15，complete 与 halt 之间）；SPEC 矩阵用官方生成命令重跑替换，§2.72 条目 + v1.69 记录落档 |
| ④ 守卫：五相位非法迁移各一例、reason 缺失/空/超长 ⇒ invalid_arguments、留痕断言、达限单手动重开走真实 release-manual-review | ✅ pending / confirmed / running / done / cancelled 各一例（真实 core 链路造相位，不从种子单跳相）；reason 三态 ⇒ `invalid_arguments`；留痕断言三条；`maxAutomaticReassignments=1` 的 manager 真实落到 `manualReviewReason='automatic-reassign-limit'` 后用 MCP 工具手动重开回 `running` 且放行不清账 |
| ⑤ typecheck / typecheck:tests 0 错；定向套件全绿；eslint 改动文件 0 error | ✅ 见下方验证证据（全量 jest 由父会话复核跑） |

## 四、验证证据

先 `npm run build:task-engine` 把 `packages/task-engine/dist` 在本 worktree 内建出来（typecheck / jest 的
既有依赖，build 产物在 .gitignore 的 `dist/` 内，不属于写范围改动）：

```
$ npm run build:task-engine   # exit 0，清单 fingerprint=2fac8425…，files=17
```

- `npm run typecheck` —— exit 0（tsc --noEmit，0 错）。
- `npm run typecheck:tests` —— exit 0（tsc -p tsconfig.test.json --noEmit，0 错）。
- 定向套件 `npx jest src/stratix-gateway/mcp/__tests__ src/core/__tests__/mission --maxWorkers=1` ——
  全绿（exit 0），其中 `mission-reopen.test.ts` 14 例全过，五相位拒绝 / reason 三态 / 留痕 /
  release-manual-review 真实路径各有断言钉住。
- eslint 改动文件 —— `npx eslint`（8 个 ts 续用文件）exit 0：**首次跑出 4 error**（import/order ——
  R2 在 mission.ts 插入的 `core/task` import 顺序、types.ts 的三行 type import；其中 types.ts 三处属
  既有未按序排列，本机 eslint 直接对基线报同样的错），`npx eslint --fix` 自动归位后复跑 0 error
  0 warning；测试文件按仓库 ignore 规则不进 eslint 面（`File ignored because of a matching ignore
  pattern`），与父会话「eslint 改动文件」的历史口径一致。
- R2 内容一致性：`git show 6254891a:<file> | diff - <file>` 对 8 个文件逐一为空（逐字续用，非转述；
  唯 types.ts / mission.ts 事后被 eslint --fix 动了 import 顺序，见「改动面」表 —— 上式在 fix 之前
  逐文件核过为空）。

### 4.1 eslint 门禁的复现口径（供父会话复核）

首跑 eslint 时在交付分支上复现了 4 error，其中 1 处（mission.ts import/order）是 R2 引入、本单必改；
另外 3 处（types.ts 的 import/order ×3）对 master 基线（`/home/hotjp/Work/stratix-autopilot` 工作区，
HEAD 同为 6863539d）逐字复现同样报错 —— 属既有未达标项被本单「改动文件」门禁捎带点亮。按「改动文件
0 error」的门禁字面执行，两处一并 `--fix` 归位（纯 import 移动，无语义）；如父会话认为 types.ts 三处
应回退保持「只修本单引入」，回退不影响任何测试与类型结论。

（各命令的原始输出见本报告附带的会话记录；全量 jest 按派单由父会话复核跑。）

## 五、范围外发现（不动手，只上报）

1. **`transport.test.ts` 的注释位次笔误（R2 引入）**：注册序断言旁的注释写「位次 9.3 紧跟 complete」，
   实际排序位是 9.15（断言本身正确，仅注释与 §2.72 / registry.test.ts 的 9.15 口径不一致）。
   建议父会话裁决是否把注释统一为 9.15；本单不改测试断言语义之外的文字以免再动续用文件。
2. **`server.ts` 件数注释口径不一**：本文件 §4.2 提到的注册注释写「73 → 75」——准确说是「74 → 75」
   （74 是含 withdraw 的当前基线件数）；注释文案层面的小误，不影响断言与行为。
3. **矩阵生成命令与守卫钉住的分隔行不一致（既有，未改）**：`docs/MCP-SPEC.md` §2.0 的官方生成命令
   输出五段分隔行「`|---:|---|---|---:|---|`」，而守卫（registry.test.ts「逐行一致」例）钉住的分隔行
   是六段「`|---:|---|---|---|---:|---|`」—— 按命令原样落盘会被守卫打红，守卫才是现实标准。
   本次整块替换时保留守卫钉住的六段形态（75 行数据行由生成命令产出、分隔行按守卫口径落盘）；
   生成命令脚本与守卫的统一属文档工具链小修，不在本单范围，报父会话知悉。
4. **派单层超时预算校准**：见下节。

## 六、R1/R2 两轮超时事故与我这轮的实际用时

供派单层校准墙钟预算（同条链路的第三轮）：

| 轮次 | 任务 | 墙钟预算 | 实际结局 | 卡点 |
|------|------|---------|---------|------|
| R1 | task_1797383202461_20 | 未显式传入（600s 兜底） | 环境准备阶段被强收，零提交，编组连带 cancelled | 派单没传超时，worker 还在装依赖/建产物就被 600 秒墙钟收走 |
| R2 | task_1797384993509_29 | 显式 30 分钟 | 实现基本写完，30 分钟仍不够结算，到点被兜底强收 failed/aborted，编组再次连带 cancelled | 预算不够「读 SPEC + 实现 + 守卫 + 三类验证」的整链路；WIP 快照已由 Stratix 收尾自动保留（`6254891a`） |
| R3（本轮） | task_1797386946409_35 | 45 分钟墙钟 / 10 分钟无输出判死 | 续交付完成 | 无卡点 |

本轮实际用时构成（同预算下 R2 没跑完的部分，R3 靠「先 merge 再补件再一次性验证」省回来了）：

- R2 快照逐段核对（`git log -p 5eafd164..6254891a` 全文 + 守卫逐条对验收）：约 10 分钟；
- 续用落位（8 文件内容对齐 R2 快照）+ SPEC 补件（矩阵重跑 + §2.72 + v1.69 记录）+ 本报告：约 15 分钟；
- 验证一次性跑全（build:task-engine → typecheck → typecheck:tests → 定向 jest → eslint 改动文件）：约 10 分钟；
- 沙箱受限绕行（git 元数据只读 ⇒ 以快照内容落位代替 merge 提交，见下）：约 5 分钟。

**校准建议**：① 从零实现这类「新 MCP 写工具 + 守卫 + 三类验证」的单，30 分钟预算的失败点不在写码
（R2 已把实现写完），而在验证链——`typecheck` / `typecheck:tests` 各自都要先 `build:task-engine`，
定向 jest 冷启也要分钟级；给 worker 的墙钟下限建议 **45 分钟**（本轮实际验证段 ~10 分钟可复用这个结论：
只要实现和守卫不是从零写，45 分钟绰绰有余）。② 10 分钟无输出判死对「先跑 build / typecheck 再回报」
的节奏不友好——typecheck 全量在慢机上可能单条超过 10 分钟，建议把判死窗口放宽到 15 分钟，或允许
worker 先发一条「进入验证段」的进度行再跑长命令。③ 续交付单（R2 快照已保留的返修）的实际瓶颈是
「核对 + 补件 + 验证」，30 分钟其实已经够用，45 分钟是含从零实现的稳妥值。

## 七、过程备注（沙箱受限的等值操作，供父会话复核）

- 派单要求的「merge `stratix/task_1797384993509_29` 进交付分支」在本 worktree 无法以 `git merge` 完成：
  `.git` 元数据（ORIG_HEAD / MERGE_HEAD / index 锁）在 `~/Work/stratix/.git/worktrees/…` 下，对本 worker
  只读，`git merge` 第一步写 ORIG_HEAD 即失败（`cannot lock ref 'ORIG_HEAD'`，只读文件系统）；沙箱审批
  通道不可用，按纪律不反复重试。
- 等值操作：先证「无文件交集」——`git diff --name-only 5eafd164 6863539d` 与 R2 改动 8 文件交集为空
  （ort 预期零冲突，与派单预判一致）；随后用 `git show 6254891a:<file>` 把 R2 快照 8 文件内容逐字落到
  交付分支的工作区（`git show | diff` 逐文件核空），并用 `git status` 确认改动面恰为这 8 文件 + 本单
  两份文档。内容与一次干净的 `git merge`（ort，无冲突）产出的工作区完全一致，快照提交由 Stratix 收尾
  统一生成。
