# SAC 会话复用（cache-aware dispatch）

> SAC E14。决策器：`src/core/dispatch/session-reuse.ts`（纯函数）；接线：`src/app/services/wake-adapter.ts`。
> 开关 `STRATIX_SESSION_REUSE`，**缺省 on**（SAC E16 起 —— 语义升级为「池级 + 链级」完整口径，
> E14 时代缺省 off；见 [SAC-SESSION-LINKS.md](SAC-SESSION-LINKS.md)）；显式 `=0` 时全链路冷启动，
> spawn 形态与旧版逐字节一致。

## 1. 目标

派单泵给 worker 起会话时，对 prompt cache 友好：连续任务间复用会话（`--resume` 类续接），
让会话头部（系统提示 + 角色合同）跨任务吃缓存命中 —— 省钱（new-api 上缓存命中计费远低于全价）、
快启动（头部不用每次全价重算）。

## 2. 派单会话的五槽结构

一个派单会话的上下文按五槽组织：

| 槽 | 内容 | 写入纪律 |
|---|------|----------|
| 1 | 系统提示 | **冻结**（永不改写；要改就 fork 新会话） |
| 2 | 角色与技能 | **冻结**（同上） |
| 3 | 任务合同（SPEC） | 任务边界追加；边界后不再改写 |
| 4 | 过程记录 | 只追加 |
| 5 | 收尾 / 验收指令 | 任务边界追加 |

四条规则（决策器与 brief 写法的行为准则）：

1. **头部冻结**：槽 1/2 永不改写；要改就 fork 新会话。
2. **只追加**：增量 brief 只带新合同与新指令，不复述旧内容。
3. **压缩挑边界**：任何「收窄 / 重述」只在任务边界做，不在任务中间。
4. **尾巴增长 > 冷启动就 fork**：增量成本估算超过冷启动成本 × 系数时，fork 比复用划算。

## 3. 决策器

`decideSessionReuse(input)`（`src/core/dispatch/session-reuse.ts`，纯函数）—— 判定顺序自上而下短路：

1. `prev` 缺失 → `cold`（无可续；第一单 / 登记被抹后必然走这条路）；
2. 中态不进决策器：调用方只传「边界完结」的会话；worker 异常退出的会话由 adapter 抹登记
   （`mid-task` 枚举保留，当前无人产它）；
3. `incomingBriefChars > coldStartChars × 0.6` → `fork`（`tail-growth`）；
4. `prev.tasksDone ≥ 8` → `fork`（`task-cap`）；
5. 其余 → `reuse`。

常数（量纲与调法见源码注释）：

| 常数 | 值 | 含义 |
|------|----|------|
| `FORK_TAIL_RATIO` | 0.6 | 增量 brief 字符数 / 冷启动头部字符数 的 fork 阈值（比值，无量纲）；模型越贵 / 缓存折扣越小，该越小 |
| `MAX_TASKS_PER_SESSION` | 8 | 单会话已完结任务数硬护栏；任务轻可调大、任务重可调小 |

## 4. 开关与 adapter 行为

`STRATIX_SESSION_REUSE`：`1` 开 / `0` 关 / 没设 ⇒ **开**（缺省 on，SAC E16 起；E14 时代是 off ——
E16 把语义升级为「池级 + 链级」完整口径并翻转缺省：交付保留、返修复用、无果才杀）/ 其它 ⇒
告警一行 + 按关处理（解析 `parseSessionReuseSwitch`，与 `STRATIX_SANDBOX_RO` 同款口径）。
显式 `=0` 仍是全链路冷启动、行为同旧版（合同红线）。

开关 **on** 时 adapter 每池维护登记：`Map<池键, { sessionId, tasksDone, approxChars }>`：

- 每次 spawn 前按登记决策；`cold` / `fork` 按现状形态起（fork 同时重置登记）；
- **任务完结**（进程干净退出 0 且 stdout 的 exec 信封里摘到 `sessionId`）→ 登记续上：
  `tasksDone+1`、`approxChars` 累加本次 output 字符粗估（信封行长度）；
- **worker 异常退出**（FIX4b 的退出上报路径，exit 非 0 / exit 流失败）→ 登记抹掉（下一单必然 cold）；
- **取不到会话凭证**（信封没有 `sessionId` / stdout 不是信封）→ 不登记、不报错（下一单 cold）；
  会话登记宁可冷启动，不冒险续接。
- 窗口内非 0 退出（泵的重试路）不动登记 —— 会话没被碰过，重试时按原登记再判。
- E16 起登记带交付时刻（`lastDeliveredAt`）：RETAINED 池按 `RETAIN_TTL_MS`（缺省 30 分钟）
  过期销毁（进程随班次生灭，无常驻）；链判定（continue / reapproach）接管时池级决策让位，
  见 [SAC-SESSION-LINKS.md](SAC-SESSION-LINKS.md) §6。

开关 **off** 时：决策、登记、决策日志一概不跑；spawn 形态与现状逐字节一致（快照断言在
`src/app/__tests__/wake-adapter.test.ts`）。

### 4.1 当前通道的落地形态（重要）

当前 wake 只接 openclaw 的**嵌入式 exec 形态**（`openclaw agent exec`，B06a 合同）。该形态**一轮
一会话**：上游每次自己生成随机 sessionId、用完即删临时状态目录，且 CLI **拒绝任何会话续接旗标**
（`--session-id` / `--resume` 实测报 `OpenClaw does not recognize option`，2026-12-10）。

因此本切片 reuse 决策**按冷启动形态落地**（明说降级，日志写明），决策与登记机制完整运转：

- 决策器三条输出都真实计算并记日志（`会话复用决策（池=…）= cold / reuse / fork`）；
- `reuse` 命中时 spawn 仍是 exec 形态、登记保留 —— 等 exec 通道上游提供会话续接机制后，
  把这一支换成真复用 argv（增量 brief + 续接旗标）即可，登记与决策无需再动；
- 网关形态（`openclaw agent --session-id`）虽支持续会话（task_055 实测），但丢 `--cwd` worktree
  钉定与 `--config-override` 工具收窄、且要求网关常驻 —— **不接**（worker 没钉在任务 worktree
  上干活是正确性事故，不是优化问题）。

另一条升级路线：wake 通道扩展到 claude（`claude -p --resume <id>`，adapter 已实现且真机验证过
`--resume` 命中，见 `src/app/services/cli-transport/adapters/claude.ts` 与 docs/AGENT-MATRIX.md
T1 行的 session 实测）—— 那是把 B05b「wake 只接 openclaw」的口子打开的独立切片。

## 5. usage 事件接上后的决策输入升级

当前决策输入是启发式（字符数 / 任务数）；`coldStartChars` 用估算常数
（`WAKE_SESSION_HEAD_CHARS_ESTIMATE = 20_000`，非实测）。已知缺口：精确 token 计量要 transport
带 usage（`parseOpenclawExecUsage` 已收 `usage` / `costUsd` 三计数，另切片接线）。usage 事件接上后：

- `coldStartChars` ← 真实头部计量（首轮 token 数）；
- `incomingBriefChars` ← 本单 brief 的真实 token 数；
- 可加输入：会话闲置时长（`now` 字段已预留）、会话累计真实成本 —— fork 判据从「字符比值」
  升级为「成本对比」；决策器签名不变，调用方换输入即可。

## 6. 排障

1. **先看开关**：`STRATIX_SESSION_REUSE` 显式 `=0` ⇒ 一切照旧（无决策日志）；没设 ⇒ **缺省 on**
   （E16 起，决策日志照跑）；写歪值 ⇒ 启动时一行告警 + 按关处理。
2. **决策日志**：开关 on 时每次 spawn 一行 `[wake-adapter] 会话复用决策（池=…）= …`；
   reuse 日志里写「exec 通道无续接旗标，本单按冷启动形态起、登记保留」= 当前降级形态，属预期。
3. **登记为什么没续上**：上一单 exit 非 0（异常退出抹登记）/ stdout 没有带 `sessionId` 的信封
   （取不到不登记）/ fork 重置 —— 三种都会让下一单判 cold，属安全侧失效，不是故障。
