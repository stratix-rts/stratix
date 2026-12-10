# SAC 工作链会话衔接（Link 模型）

> SAC E16。判定器：`src/core/link/resolve-link.ts`（纯函数）；接线：`src/app/services/wake-adapter.ts`；
> 落账：`character_tasks.link` 列（schema v21，一段可空 JSON）+ 账本投影 trail 的链行。
> 模型来源：PLATFORM-DESIGN §6.4（owner 2026-12-10 16:44/16:45 定案的通用抽象）。
> 前置：E14 已合入（会话登记基建 + `STRATIX_SESSION_REUSE` 开关，见 [SAC-SESSION-REUSE.md](SAC-SESSION-REUSE.md)）。

## 1. 目标

把 owner 的原始逻辑——**「worker 干完活 → 审查/返修用同一个 worker → 多次无果才杀」**——
抽象成**工作链（Link）模型**并代码化：会话的载体不是任务也不是池，是链。
泵每次派单前做链判定，三分支：CONTINUE / REAPPROACH / FRESH。

## 2. 模型：资产 / 包袱二分

一次班次结束后，会话里沉淀两类东西：

- **任务资产**：对这条链的后续步骤有用的私有上下文（做过的决定、走过的弯路、隐含约束）——
  评审意见包只能给结论给不出推理路径，外部不可重建；
- **思路包袱**：同一思路的惯性、锚定、过时假设 —— 对延续这条思路的下一步是资产，
  对换一条思路的下一步是纯包袱。

会话保留与否，取决于下一动作属于哪种衔接 —— 这就是全部逻辑。

**Link =（goal, approach, session, scoreHistory）**：一个目标下按同一思路推进的一串动作。
落账记录（`TaskLinkRecord`）的字段：`linkId / taskId / approachFingerprint / sessionId? /
scoreHistory / rounds / state / createdAt / closedAt?`。`state` 是链自己的词表
`LINK_STATES = open | stalled | closed`（三值）—— **不是任务相位**，与任务相位词表、
E15 的 goal 相位词表（GOAL_PHASES）零交集。

## 3. 链判定（resolveLink，纯函数）

判定顺序自上而下短路（合同原文顺序）：

1. 找 taskId 匹配的 **open** 链（多条并存取数组序最后一条 —— 调用方按创建次序追加）；
   找不到 ⇒ `fresh`（交给 E14 池级决策器决定 reuse / fork / cold）；
2. 找到了但 `approachFingerprint` 不同 ⇒ 关旧链（state=closed）⇒ `reapproach(angle-change)`。
   **angle-change 的结构化来源是调用方显式声明**（评审换批次、副驾裁换角度时传不同指纹即可），
   模型不猜；
3. 同思路：有分数信号，且 `scoreHistory + 本轮 score` 尾部连续 `killRounds` 轮无提升
   （且本轮 score 不高于前高）⇒ 关链（state=stalled）⇒ `reapproach(stalled)`；否则 `continue`；
4. `continue` 的落地处：沿用链上的 sessionId；**没有 sessionId 的链按 fresh 处理并注明**
   （note 进决策日志；链记录保留，结算位回填凭证）。

终止判据的语义（爬山口径，与 E15 的 accept 判据同款）：

- 「无提升」= 不高于**此前所有轮的最高分**（严格更优才算提升 —— 持平算无提升）；
- 「本轮 score 不高于前高」即尾部队列的最后一项，已含在这条判据里；
- 史长不足 `killRounds + 1`（连一个「前高」都凑不齐）⇒ 不判 stalled；
- 本轮没有分数信号（轨迹没行 / 该行已进链）⇒ 判据 3 不看 —— 客观失效信号缺席时，
  主观失效走 angle-change，不因「没分数」杀链。

思路指纹：`approachFingerprintOf(task.spec?.text ?? task.prompt)`（FNV-1a 32 位，定长 8 位 hex）。
**不用 wake prompt**：票 id / 密钥每单都换，进指纹的话每单都是 angle-change；
任务合同文本跨轮稳定，才是「同一思路」的稳定比对键。

## 4. 记账纪律：判定位 vs 结算位

链账本的写入收敛在两个位点上，天然幂等：

- **判定位**（每次 wake 一次，adapter 内部重试不重判）：只产出决策 + **至多一笔关链写**
  （reapproach 必须在起新单前可见 —— 重派时旧链已关，判定落到 fresh ⇒ 冷启动，
  与 reapproach 的落地形态一致）；
- **结算位**（worker 干净退出 exit 0 且信封摘到会话凭证，一进程至多一次）：轮数 +1
  （rounds = 已结算轮数；**开链那一单在开链时记 rounds=1**）、首次绑定会话凭证、
  按轨迹行时刻指纹（`at`）防重地追加分数。崩溃轮不推进、重派幂等重判。

分数防重的代价：adapter 内存里的已消费指纹表重启即失 —— 失守至多一次分数重记
（聚合面 skew，不放大成误杀）。慢门禁下两轮分数在两次结算之间同时落地时，
较旧一行会被跳过（stall 检测延迟一轮，fail-safe 方向）。

## 5. adapter 三分支的落地形态

- `continue` → spawn 命令带 E14 的复用形态。**当前 exec 通道没有会话续接旗标**
  （上游 `agent exec` 拒绝 `--session-id` / `--resume`）⇒ 按冷启动形态起 + 决策日志明说，
  不假装复用（与 E14 的降级纪律同一句，见 SAC-SESSION-REUSE.md §4.1）；
- `reapproach` → 新会话冷启动，**产出物引用继承**（worktree / 归档 / 报告路径照旧 ——
  链换了，产出没换），链记录闭合（判定位一笔写，stalled / closed 按 reason）；
- `fresh` → E14 既有逻辑。

链层是**惰性**的：adapter 的链三口（读链 / 写链 / 读分数）没接 = 纯 E14 行为，
渲染侧与不接链的调用方不受扰。

## 6. E14 分工边界：池级 vs 链级

`STRATIX_SESSION_REUSE` 一个开关管两级（E16 起语义升级为「池级 + 链级」完整口径）：

| | E14 池级决策器 | E16 链级判定器 |
|---|---|---|
| 决策对象 | **池**的上一会话要不要续（无任务语义） | **任务**的工作链要不要续（有任务语义） |
| 输入 | 登记的 sessionId / tasksDone / approxChars + 本单 brief 字符数 | 链的指纹 / 分数史 / 轮数 + 本单指纹 / 分数信号 |
| 输出 | cold / reuse / fork | continue / reapproach / fresh |
| 终止条件 | tail-growth（增量 > 头部 × 0.6）、task-cap（满 8 单） | stalled（连续 killRounds 轮无提升）、angle-change（调用方显式换指纹） |
| 生效次序 | **只在链判定落 fresh 时跑**（链接管 = 池级让位） | 先跑 |

判定次序：先链后池 —— 链判定 continue / reapproach 时本单的会话归属已定，池级决策不跑；
fresh（无链 / 链层没接端口）才进池级。

## 7. 参数表

| 参数 | 缺省 | 含义 |
|------|------|------|
| `STRATIX_SESSION_REUSE` | **on**（没设 / 空串 = 开；E16 起翻转，E14 时代缺省 off） | 全链路总开关。显式 `=0` ⇒ 池级 + 链级**全冷启动**，登记与决策一概不跑，spawn 形态与旧版逐字节一致（合同红线，快照钉住）；其它取值 ⇒ 告警一行 + 按关处理 |
| `REWORK_KILL_ROUNDS` | `2` | 链终止判据的连续无提升轮数。非 ≥1 的整数 ⇒ 告警 + 回缺省（fail-safe，不放大成「永不关链」或「一轮就杀」） |
| `RETAIN_TTL_MS` | `1800000`（30 分钟） | RETAINED 池的登记 TTL：交付后保留的会话登记，距上次干净交付超过 TTL 即销毁（进程随班次生灭，无常驻）。非 ≥1 的整数 ⇒ 告警 + 回缺省 |

RETAINED 并发上限：**结构性上限 = 每池一条 ≤ 池并发位**（登记本身就是每池最多一条）；
另有跨池兜底 `MAX_RETAINED_SESSIONS = 128`（非常量环境变量，代码常数）—— 池数失控时
最老登记让位。TTL 清扫在每次链判定读口前跑一趟（表有界，代价可忽略）。

## 8. 与 owner 原始例子的对照

| owner 的话 | E16 机制 |
|---|---|
| 「worker 干完活」 | 结算位：exit 0 + 信封 sessionId ⇒ 链轮数 +1、分数进史（判据的输入） |
| 「审查/返修用同一个 worker」 | 同任务同思路 + 尾部还有提升 ⇒ `continue`（沿用链上会话；exec 通道当前按冷启动形态起，日志明说） |
| 「换一个思路重新来」 | 调用方显式声明不同指纹 ⇒ `reapproach(angle-change)`：关旧链（closed）、新会话冷启动、产出物引用继承 |
| 「多次无果才杀」 | 尾部连续 `REWORK_KILL_ROUNDS` 轮无提升 ⇒ `reapproach(stalled)`：关链（stalled） |
| 「交付后保留一阵给返修」 | RETAINED 池 TTL：登记保留 `RETAIN_TTL_MS`，超时销毁（下一单必然冷启动） |

## 9. 观测

- 决策日志：每次派单一行 `[wake-adapter] 链判定（任务=…）= continue/reapproach(…)/fresh（…）`；
- 账本投影：任务投影 md 的 recent trail 段出现链行
  `link <linkId> state=<state> rounds=<n>[ session=<id>]`（trail 渲染取最新 3 条 ——
  链行按 claim → stage → link → outcome 的时间语义插在 stage 与 outcome 之间）；
- 存储：`character_tasks.link`（JSON 列，schema v21；读写粗筛 —— 坏形状读口不带 link 键不外泄）。

## 10. 边界与已知偏差

- **不动 E15 的 goal 状态机**：链的 approach 指纹输入将来可来自 goal 版本，本切片用方案文本哈希；
- **不改既有 MCP 工具参数语义；不新增任务相位取值**（链状态是 links 自己的字段）；
- 已知 skew（见 §4）：慢门禁下中间分数行可能被跳过（stall 检测延迟一轮）；adapter 重启后
  分数防重表失守，至多一次重记 —— 两者都 fail-safe，不放大成误杀。
