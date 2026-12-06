# PLAY-LAYER · Stratix RTS「玩法与陪伴层」设计书

- 作者：minimax/MiniMax-M4（mcode 0.8.4）· 2026-12-07 · 分支 autopilot/task-214-04-openclaw-wing
- 写入范围：只新增本文件；未改任何其它文件，未 git add / commit / push / 切分支
- 证据口径：**【已证实】** = 本轮我在 worktree 里读过源码 / 文档原文；**【推断】** = 我的判断；**【未核】** = 本轮没查，标明待核
- 回答 owner 的原话：「趣味性如何体现？agent 在干活用户只能干看着就没意思；纯玩能做什么？当成 rpg 模拟器？陪伴类世界也是一句话的事」

---

## 0. 结论先行

**一句话玩法定位**：Stratix 的乐趣不是「看 agent 干活」，而是**在一块有真实后果的沙盘上做调度决策** —— 每一次批准、驳回、重派、加预算、换人，都会在 30 秒内变成战场上看得见的一栋楼亮灯 / 一面旗 / 一个角色升级；角色扮演是**放大器**（让这些后果有情绪重量），不是**替代品**（不能靠人设演出假装进度）。

**现状的一句话诊断**【已证实】：战场上的操作**只有 1 个有真实业务后果**（unit.move 改真实位置并落库），其余全部是**表现层演出**（框选 / 流线 / 涟漪 / 集火 / 插旗 / 翻卡 / 气泡）。真实业务动作（派单 / 审批 / 取消 / 重派 / 合并确认 / 加预算）**全部在 HUD 面板里，不在战场上**——所以用户「只能干看着」是结构性的，不是特效不够细。

### 需要 owner 拍板的 4 个决定

| # | 决定 | 选项 | 代价 |
|---|---|---|---|
| **D1** | **战场右键命中卡住单位（集火）要不要接真实动作？** | **A. 接「加一轮尝试」**：右键卡住单位 → 走真实 evaluation confirmation（decision=continue + additionalAttempts），真实追加预算与轮次（已证实后端存在：src/stratix-gateway/api/routes/tasks.ts:109-131）。<br>**B. 接「重派」**：发 task.assign 重跑同一 prompt（已证实存在：src/hud/panels/task-board.ts:328-332）。<br>**C. 保持纯表现**，但在 UI 上不再叫「集火支援」（现在它只换一句气泡 + 脚下脉冲 + 音效，见 src/world/scenes/BattlefieldScene.ts:1387-1407）。 | A：最像 RTS（「集火=加码」），但要新增 HUD→gateway 的桥接与 core 侧的可见状态（现在 confirmation 只在 task-board 面板里）。<br>B：语义最清楚（卡住→换人重跑），但会**丢掉原任务上下文**，与「集火」的画面语义不符。<br>C：零成本，但**本设计书 A 节的底线被破**——「只有动画没有真实效果的假动作」正是 owner 问的病根。**我不推荐 C。** |
| **D2** | **优先级能不能在战场上改？** | **A. 新增 mission.priority.update 命令**，把已存在的 MissionPriority（src/core/types.ts:1675-1683，缺省 P2；src/core/runtime.ts:743 只在 create 时透传）做成可改字段，战场操作 = 拖动任务卡到「加急」栏。<br>**B. 不做**，优先级只在建单时给一次。 | A：core 加一个命令 + manager 一个写入面 + HUD 一个入口；收益是「改优先级」这个真实动作第一次有了战场形态。<br>B：零改动，但用户少一个最高频的调度动作（真忙的时候最想改的就是顺序）。 |
| **D3** | **纯玩模式（没有真实 agent 在跑）到底做不做、做成什么？** | **A. 只做「新手关 = 真实回放 + 只读」**：复用已证实的演示模式只读边界（src/hud/theme/demo-readonly.ts:10-38 拦 28 条写命令；docs/DEMO-MODE-M0.md:19-24），把真实历史任务当关卡回放，用户在回放里练操作手感，**不产生任何假进度**。<br>**B. A + 一个「沙盒派单」**：允许在隔离 WorldState 里发 task.assign（走 fake driver），用于练派单与审批。<br>**C. 做完整纯玩（假 agent 模拟经营）**：需要一整套假 agent 状态机。 | A：零新真相源、零污染风险、现在就能做（回放器已存在：src/hud/components/demo-mode/demo-replay-controller.ts）。<br>B：需要一个**明确隔离的 WorldState 实例 + 不落库**的写入面，是本设计书里风险最高的一项（详见 C 节）。<br>C：工作量最大且**与「绝不假装成功」铁律正面冲突**——假 agent 干完活不是真交付。**我不推荐 C。** |
| **D4** | **关系 / 好感度做不做？** | **A. 做，且只做派生视图**：关系值 = 由真实协作历史（同一 mission 下共同完成 / 互相支援 / 连续失败）实时算出的**只读投影**，不落库、不存第二份真相、不参与任何数值结算。<br>**B. 不做**，只保留人设 + 气泡 + 会话互聊。 | A：能撑起「陪伴」，但必须严守「不另存关系真相」——一旦落库就变成可刷的数值，立刻滑向 D5 要禁的成瘾机制。<br>B：零风险，但角色之间只有工作关系，没有「相处」。 |

> 另有两件不需要拍板但必须知情【已证实】：① 仓库里**没有** merge / release 的 core 语义，「合并」只以 evaluation confirmation 的 decision=approve_merge 存在（src/stratix-gateway/api/routes/tasks.ts:119；src/hud/panels/task-board-catalog.ts:169），所以「合并」目前是**后端确认动作**，不是 core 任务相位；② 本 worktree 里**找不到** docs/PRODUCT-atlas*.md 与 docs/MISSION-GOVERNANCE*.md（find 全仓无命中），所以任务书第 4 项的产品定位我**无法引用原文**，相关判断按 CLAUDE.md 与 docs/STRATIX_WORKBENCH_DESIGN.md 的定位做【推断】。

---

## A. 用户动作清单（每个动作都必须改一份真实状态）

### A0 底线

**动作合法性归 core，HUD / world 只发命令与画表现**（src/hud/panels/mission-confirm.ts 禁止事项 4；src/hud/panels/new-task-dialog/new-task-dialog.ts 禁止事项 3、5）。所以「战场动作」的正确形态是：**战场手势 → HudCommand → core 状态机 → WorldEvent → 战场表现**。下面每个动作都按这条链写。

### A1 已有真实动作（现状可用，但入口不在战场）

| # | 动作 | 战场上的操作方式（该有） | 反馈（视觉 / 音效 / 角色 reaction） | 改的真实状态 | 现状 |
|---|---|---|---|---|---|
| 1 | **批准计划** | 点头顶黄色 ? 的单位 → 弹出计划卡 → 点「批准」 | ? 浮标换回工作环（src/world/objects/task-fx.ts:189、:267-270 已证实）；角色气泡从「思考中」池切到「工作中」池（src/core/theme/bubble-copy.ts:86-88） | task.approve → manager.approveTask：awaiting_approval → running，单位回 busy，task.approved 事件（src/core/runtime.ts:847-849；src/core/task/manager.ts:158、:402） | **已有，入口在 HUD**：agent-panel 的批准按钮（src/hud/panels/agent-panel.ts:589；命令构造 src/hud/panels/agent-catalog.ts:580-582）；task-board 的「去审批」只是**选中单位**（src/hud/panels/task-board.ts:334-338）——**战场里点 ? 不会弹出批准入口** |
| 2 | **驳回计划** | 同上，点「驳回」 | ? 换红色 !（task-fx.ts:189-194、:270）；气泡走 error 池（bubble-copy.ts:74） | task.reject → manager.rejectTask：awaiting → failed(rejected)，单位回收 idle（src/core/runtime.ts:850-852；src/core/task/manager.ts:164、:413） | **已有，入口在 HUD**（src/hud/panels/agent-panel.ts:595；agent-catalog.ts:585-587） |
| 3 | **派单** | 选中单位 → 右键一块空地（或拖到建筑地基上）→ 弹出派单框（prompt + 承接人 + 预算三档） | 目标点涟漪 + 信号弹（BattlefieldScene.ts:1403-1405）；单位气泡「收到新任务，正在拆解」（bubble-copy.ts:86） | task.assign：characterId / prompt / targetCharacterId / missionId / timeoutMs / idleTimeoutMs / maxOutputEvents / idempotencyKey / driver / workspace（src/core/runtime.ts:823-836 全字段已证实） | **已有，入口在 HUD**（new-task-dialog + agent-panel 表单；承接人推荐纯函数 src/hud/panels/task-assign-catalog.ts，权重 idle 0.5 / specialty 0.3 / successRate 0.2）。**战场上没有派单入口** |
| 4 | **取消排队任务** | 右键一块地基（queued）→ 「撤掉」 | 地基消失 / 单位回静息 | task.cancel → manager.cancelTask，**仅 queued 可取消**（src/core/runtime.ts:840-842；相位裁决在状态机，拒绝走 Notice） | **已有，入口在 HUD**（task-board.ts:315-318；canCancel = status==='queued'，task-board-catalog.ts:186-196） |
| 5 | **重派（换人重跑）** | 把失败单位拖到另一个角色身上 | 红色 ! 换工作环；被拖到的角色冒「这个我来！」（bubble-copy.ts:88） | task.assign 用**原始 prompt** 新建任务（task-board.ts:328-332，注释明写「绝不能拿卡片截断文案伪造指令」） | **已有，入口在 HUD**，且**只能重派给同一角色**（buildTaskAssignCommand(card.result.characterId, prompt)）——**「换人」这个动作现在不存在** |
| 6 | **合并确认（approve_merge）** | 点「待副驾确认合并」的任务 → 确认 | 完成态插旗 + 庆祝特效（task-fx.ts:289-300：completed → celebrate） | evaluation confirmation decision=approve_merge（src/stratix-gateway/api/routes/tasks.ts:109-131；展示判定 src/hud/panels/task-board-catalog.ts:169） | **已有，入口在 HUD 任务板**；core 无 merge 相位（见 §0 知情②） |
| 7 | **加预算 / 加轮次** | 对卡住或待确认的任务点「加码」 | 预算条上涨；单位从灰度恢复 | evaluation confirmation 的 additionalAttempts / additionalOutputEvents / additionalCostUnits（tasks.ts:117-131 已证实是真实字段） | **已有后端，入口在 HUD**；**与战场「集火」手势没有任何连接**（这是 D1 的核心机会） |
| 8 | **Halt 自循环** | 点正在自循环的任务 → 「停」 | 单位从工作中回静息 | port.haltEvaluation(taskId)（src/hud/panels/task-board.ts:319-327） | **已有，入口在 HUD** |
| 9 | **移动编队** | 框选 + 右键地面 | 流线 + 双重涟漪 + 信号弹 + 气泡 + 音效（BattlefieldScene.ts:1394-1407） | unit.move → applyUnitMove：**位置立即生效于状态**，落库经 unit.position（src/core/runtime.ts:676-680、:365） | **已有，且是唯一在战场上的真实动作** |
| 10 | **与角色单独聊天** | 双击单位 | 打开聊天抽屉 | unit.chat.open（src/core/runtime.ts:977）；chat.send 会发 exp.gained(chat_round)（src/app/__tests__/chat-service.test.ts:736-745） | **已有**（气泡文案里也写了「双击单位 = 打开它的单独聊天框」，bubble-copy.ts:108） |
| 11 | **角色互聊 / 续跑 / 分叉 / 中断** | 选中两个角色 → 「让他们聊聊」 | 会话面板出消息 | session.interrupt / resume / fork（src/core/runtime.ts:856-875）；互聊编排 app/services/agent-chat-service.ts（回合超时如实标「（互聊中断：…）」，见 src/app/__tests__/agent-chat-service.test.ts:528-540） | **已有，入口在 HUD 会话面板** |
| 12 | **改人设 / 改名 / 换外观 / 上下文开关** | 点角色卡 | 形象即时换 | character.persona.update / appearance.update / contextEnabled.update / name.update（src/core/runtime.ts:772-794） | **已有，入口在 HUD** |

### A2 现在是「假动作」的动作（只有动画，没有真实效果）——必须裁决

| # | 动作 | 现状真相【已证实】 | 处置 |
|---|---|---|---|
| F1 | **集火支援**（右键命中卡住单位） | BattlefieldScene.ts:1387-1389 判定 hit.status === 'error' → 只换气泡池（support）、加一次 footPulse、换音效（soundCue('focus')），最后仍然只是 bridge.unitMove。**没有任何任务 / 预算 / 重试状态被改动** | **D1**：接真实动作（推荐 A：加一轮尝试）。在接上之前，UI 文案不应暗示「支援生效」 |
| F2 | **插旗 / 翻卡 / 框选波浪 / 指令流线** | 全部是 task-fx.ts:302-459 的纯算术 + task-fx-layer 绘制，注释自述是「交互特效的纯裁决」；插旗与翻卡由任务事件驱动，**本身不是用户动作** | 保留（它们是**反馈**，不是动作）。但不能让用户误以为「点旗子 = 做了什么」 |
| F3 | **镜头 / 导演模式 / 里程碑大字** | camera.center / camera.overview / camera.shake / camera.director（src/core/runtime.ts:689-714）；directorEnabled 写 WorldState（真状态），其余是瞬态 | 保留（视图操作）。里程碑大字（docs/DEMO-PLAN.md:92）目前是**纯表现**，需绑定真实计数（见 E 节） |

### A3 该有但现在没有的动作

| # | 动作 | 背后要改的真实状态 | 依赖 |
|---|---|---|---|
| N1 | **改优先级** | MissionPriority（src/core/types.ts:1675-1683；现仅 create 时透传，src/core/runtime.ts:743）→ 需新增 update 命令与 manager 写入面 | D2 |
| N2 | **换人（把在办任务交给另一个角色）** | 需 core 侧「改承接人」语义；现在重派只能同角色（task-board.ts:331） | 新 core 语义，**不要用「取消 + 重派」冒充**（会丢上下文与历史） |
| N3 | **重试（同一任务再跑一轮）** | 与 N2 不同：保留任务 id 与历史。evaluation 的 continue + additionalAttempts 已经是最近似物（tasks.ts:117-131） | D1 |
| N4 | **现场介入（把卡住的任务交给人）** | 现有 project.enter（src/core/runtime.ts:891-901）可进工作区；「接管」语义未定义 | 需 owner 定义「人接手」是否等于终止 agent 侧执行 |
| N5 | **给角色派「非工作」的相处场景**（见 D 节） | 只能是**真实会话**（chat.send / 互聊），不能是演出 | 已有会话能力，缺场景入口 |

---

## B. 核心循环（四条）

### B1 经营（调度）

- **10 分钟**：看战场 → 发现一个 ? 浮标（awaiting）→ 点开计划 → 批准 → 单位开工 → 3 分钟后完成 → 插旗 + 角色升级 toast。**做完这步，用户下一步想做什么**：看下一个 ? / 看哪块地基还空着 → 派单。
- **一天**：早上把 5 个任务派出去（承接人推荐给出「谁空闲 / 谁擅长」），中途两次批准、一次加预算、一次重派；晚上看当日回放（docs/DEMO-PLAN.md:112-117「60 秒看完今天」）。**下一步想做什么**：看今天的瓶颈在哪（谁失败最多）→ 明天换人 / 改优先级。
- **一周**：区域从「地基」变成「亮灯的街区」；发现某个角色总在同类任务上失败 → 改它的人设（character.persona.update）或换 archetype（**archetype 建档后不可改**，src/stratix-gateway/mcp/tools/character.ts:359 → 只能建新角色）。**下一步想做什么**：整理编年史 / 复盘哪类任务该合并成流水线（pipeline.start 已存在，src/core/runtime.ts:879-885）。

### B2 养成

- **10 分钟**：完成一单 → exp.gained → 角色卡经验条动（src/app/services/progression-service.ts:1-45：exp.gained → grantExperience → level.up）。**下一步**：看升级有没有解锁新外观部件（src/hud/screens/appearance-unlock-catalog.ts:49-58 角标「Lv.X 解锁」）。
- **一天**：聊天也会给经验（chat_round，默认 5，src/app/__tests__/chat-service.test.ts:736-745）→ 一天下来 2-3 级。**下一步**：去形象编辑里用受限重随机换装（appearance-unlock-catalog.ts:65-77）。
- **一周**：成长页看 30 天经验事件曲线（src/hud/screens/character-growth-data.ts:109 读 expEvents + recentTasks；接口 /api/storage/growth-overview，src/app/services/persistence/exp-service-client.ts:41、src/stratix-gateway/api/routes/storage.ts:337-341）。**下一步**：给角色换定位（人设预设库 src/hud/screens/persona-presets.ts）——**但注意：等级与人设无关，不能靠刷经验改能力**（数值真相只在 core/progression，progression-service.ts 禁止事项 1）。

### B3 收集

- **10 分钟**：每完成一单 → 战报卡（docs/DEMO-MODE-M0.md:8「最后一拍显示战报卡，可导出 PNG」）。**下一步**：想把它留下来 → 藏品柜。
- **一天**：一天 5-10 张战报卡 + 1-2 次升级。**下一步**：挑最好的一张分享。
- **一周**：编年史按周汇总。**下一步**：回看「这周我批准了几个计划、驳回几次」——**收集的对象必须是真实交付物（分支 / commit / diff / 验证结果），不是徽章**。

### B4 陪伴

- **10 分钟**：任务完成时角色冒一句「任务完成」类气泡（bubble-copy.ts:72，指挥台播报口吻）；闲置时冒技巧 / 世界观闲话（bubble-copy.ts:101-116）。**下一步**：双击它聊天。
- **一天**：早晚各一次互聊（agent-chat-service）。**下一步**：看它今天干了什么（成长页 recentTasks）。
- **一周**：关系（若 D4 选 A）由真实协作历史推导 → 「它俩这周一起完成了 4 单」这种可读句子。**下一步**：想让他们再合作 → 派单时把它俩放进同一 mission。

---

## C. 纯玩模式（沙盒 → 新手关）

### C1 现状事实【已证实】

- 演示模式已有**只读边界**：src/hud/theme/demo-readonly.ts:10-38 列出 28 条被拦的写命令（unit.move / mission.* / character.* / chat.send / link.* / task.assign / task.cancel / task.approve / task.reject / pipeline.start / session.* 等），由 src/hud/bridge/bus-adapter.ts:91 拦截并广播 stratix:demo-readonly 事件。
- 回放器与战报卡已存在：src/hud/components/demo-mode/{battle-report,demo-playback,demo-replay-controller,demo-task-replay}.ts；docs/DEMO-MODE-M0.md:1-9 描述「输入真实终态 task id → 读取并回放 → 0.5/1/2/4 倍速 → 战报卡导出 PNG」。
- 回放**不发** task.* 事件、不上行 world-sync（docs/DEMO-MODE-M0.md:24）。
- 缺口如实：结果信封**没有 PR URL、任务标题、时间戳**，缺失显示「未记录」，**不从 prompt / 路径 / 当前时钟伪造**（docs/DEMO-MODE-M0.md:15）。

### C2 没有真实 agent 在跑时：哪些玩法成立 / 不成立

| 玩法 | 成立？ | 理由 |
|---|---|---|
| 看回放、练镜头 / 框选 / 编组手感 | **成立** | 视图操作不在只读拦截名单里（demo-readonly.ts:10-38 未含 camera.* / unit.select / selection.box） |
| 看战报卡、导出 PNG | **成立** | 只读 GET（DEMO-MODE-M0.md:21） |
| 批准 / 驳回 / 派单 / 重派 / 加预算 | **不成立**（在只读演示里） | 全在 WRITE_COMMANDS 里 |
| 角色升级 / 外观解锁 | **不成立** | exp 来自真实 task / chat（progression-service.ts:1-45） |
| 陪伴对话 | **不成立**（只读演示里 chat.send 被拦） | demo-readonly.ts:23 |
| 「纯玩经营」（假 agent 干活） | **不成立，且不应做** | 见 C4 |

### C3 新手关设计（推荐 D3-A）

1. **第一关：认识战场**（2 分钟，只读回放）—— 播一段真实历史任务回放，脚本式提示「这是 ? = 等你批准」「这是 ! = 卡住了」。用户能做的只有镜头与选择。
2. **第二关：批准**（真实）—— 退出只读，给一个真实待审批任务，让用户点批准。**通过标准 = 任务真的跑起来**（不是动画）。
3. **第三关：派单**（真实）—— 派一单最小任务（承接人推荐给出理由，task-assign-catalog.ts）。
4. **第四关：救火**（真实）—— 制造一个 failed，让用户重派。
5. 之后不再有「关」，只有真实工作。

### C4 隔离方案（如果 owner 仍要 D3-B 沙盒派单）

**硬要求**（缺一不可）：

1. **独立 WorldState 实例**：沙盒 store 与生产 store 是两个对象，绝不共享（core/runtime.ts:594 的 task manager 是按 store 建的，所以「换 store」在架构上是可行的【推断】）。
2. **不落库**：沙盒的 store 变更不得进 game-save-coordinator 的 diff 订阅（progression-service.ts 文件头说明落库是「存档协调器顺 characters diff 自动写」——沙盒必须绕过这条链）。
3. **不写 exp_events**：沙盒里完成任务**不给经验**（否则假进度污染成长曲线，而 exp_events 是「成长曲线 / 活动热力的时间序真相源」，progression-service.ts:10-13）。
4. **UI 上不可混淆**：沙盒态必须有常驻标识（现有 demo 模式已有 filterEngineering / 字号放大机制，src/hud/theme/demo-mode.ts）。
5. **不产生战报卡 / 藏品**：藏品只收真实交付物（见 E 节）。

---

## D. RPG 模拟器与陪伴世界

### D1 人设怎么进入世界【已证实】

- 建档即绑定：archetype = 绑定的 CLI agent 种类（src/stratix-gateway/mcp/tools/character.ts:5、:72、:86、:118、:146 写进 agentKind），**建档后不可改**（:359）；persona 是人设提示词；人设预设库在 src/hud/screens/persona-presets.ts（六节结构：角色定位 / 使命 / 沟通风格 / 自主程度 / 交付习惯 / 行为规则，底线规则从 core 的 DEFAULT_PERSONA_TEMPLATE 派生）。
- 战场上的「性格」目前只有一处：气泡的**性格彩蛋池**，agent 自述时 20% 概率替换（src/core/theme/bubble-copy.ts:141、:230-231）。**它与角色的人设文本无关**——这是当前最大的「人设断点」【推断】。
- 事件口吻纪律：事件池是**指挥台播报**（「移动指令已下达」），状态池才是 agent 自述（「这个我来！」），文件头明确写了「写成 agent 口吻就是假回执」（bubble-copy.ts:33-41）。**这条纪律必须延伸到陪伴层**：角色主动搭话只能出现在**真的有 agent 在说话**的时刻。

### D2 角色主动搭话的触发（全部基于真实事件）

| 触发 | 真实事件源 | 说什么 | 底线 |
|---|---|---|---|
| 开工 | task.started（src/core/types.ts:2164） | 状态池 working（bubble-copy.ts:88） | 已有 |
| 卡住 | task.failed（types.ts:2166） | error 池（bubble-copy.ts:74） | 已有 |
| 等审批 | task.awaiting_approval（types.ts:2181） | **该有**：一句「计划好了，等你点头」——但必须是**播报口吻**，因为此刻 agent 不在说话 | 该有 |
| 完工 | task.completed（types.ts:2165） | complete 池 | 已有 |
| 连续失败 | 由真实任务历史聚合（character_tasks 表聚合已用于推荐，task-assign-catalog.ts 文件头） | **该有**：角色自述「这一类我总搞砸」——**只能由真实失败计数触发** | 该有 |
| 闲置 | 全场静默 | 闲置池（技巧 + 世界观，bubble-copy.ts:101-116） | 已有，但**必须标明是系统彩蛋，不是角色发言** |

### D3 关系 / 好感度（若 D4 选 A）

- **只做派生视图**：关系 = f(真实协作历史)。数据源全部已存在：同一 mission 下的共同任务（src/core/runtime.ts:823-836 的 missionId）、互聊会话（session.* / agent-chat-service）、经验事件（exp_events）。
- **不落库**：不新增 relationship 表，不新增 affection 字段，不参与任何结算。理由：一旦落库就成为可刷数值，与「不伪造进度」冲突。
- **可读句子而非数字**：「A 和 B 这周一起完成了 4 单」比「好感度 37」更符合「不与真实进度脱钩」。
- **本轮未核**：我**没有**对全仓做 relationship / affinity / 好感度 的穷举 grep，所以「现在完全没有关系字段」这一点是【未核】而非已证实。

### D4 非工作的相处场景（只能是真实会话）

1. **收工闲聊**：任务完成后，角色在聊天抽屉里就**刚完成的那一单**说两句（上下文来自真实任务结果，不是编的）。
2. **互聊**：两个角色就一个真实话题对话（已有，agent-chat-service；中断如实标注「（互聊中断：…）」）。
3. **复盘**：把一次真实失败拿出来，两个角色各说一条「我以为 / 我做了」。
4. **世界观闲话**：闲置池已有（bubble-copy.ts:111-115），但**它是系统文案，不挂在任何角色名下**。

**底线（不可协商）**：不伪造工作进度。角色**永远不能**说「我干完了」而任务相位不是 completed；**永远不能**在没有真实会话的情况下「回话」；气泡的事件池口吻纪律（bubble-copy.ts:33-41）就是这条铁律的现有实现。

---

## E. 动机与成就感

### E1 做什么

| 机制 | 内容 | 真实数据源 |
|---|---|---|
| **成果藏品** | 每次真实完成 / 合并 = 一件藏品：分支名 + commit + diff 摘要 + 验证结果 + 参与角色 | 结果信封（docs/DEMO-MODE-M0.md:13-16；**缺 PR URL / 标题 / 时间戳时显示「未记录」，不补造**） |
| **战报卡** | 单次任务的回放战报，可导出 PNG（已存在） | demo-mode/battle-report.ts |
| **编年史** | 按周聚合：完成数 / 失败数 / 批准次数 / 升级次数 | exp_events + character_tasks + growth-overview（src/stratix-gateway/api/routes/storage.ts:337-341） |
| **每日小剧场** | 「60 秒看完今天」：时间轴 scrubber + 自动导演镜头（docs/DEMO-PLAN.md:112-117 已规划） | task_run 事件流 + session 事件 |
| **设施升级** | 区域点亮（区域全部完成 → 底色变亮 + 区域名浮现，docs/DEMO-PLAN.md:84） | 真实任务相位 |
| **分享** | 战报卡 / 藏品卡导出图片 | 只读导出 |

### E2 不做什么（明确否决）

| 不做 | 理由 |
|---|---|
| **成瘾式签到 / 连续登录奖励** | 与真实进度脱钩；用户登录 7 天什么都没干也拿奖励 = 奖励假的。Stratix 的价值是「在一台电脑里干好活」 |
| **数值膨胀（等级 / 经验可刷）** | 等级只来自真实任务与真实会话（progression-service.ts:1-45）；外观解锁挂在等级上（appearance-unlock-catalog.ts）——一旦等级可刷，外观解锁就变成假成就 |
| **抽卡 / 随机奖励** | 与真实交付无关 |
| **好感度可刷 / 可送礼** | 见 D3：关系只能是真实协作历史的投影 |
| **假进度动画**（角色假装在干活） | 违背「绝不假装成功」；现状 unit-layer 已有「除离线外所有单位无条件步进 walk 帧」的问题（引用 reports/design/task-214/ab-m4/innovation-proposals.md:16），陪伴层绝不能复制这个错误 |

---

## F. 最小可行玩法集（5 个「做了就好玩一倍」的动作，按 影响 ÷ 成本 排序）

| 排序 | 动作 | 影响 | 成本 | 验收方式（同数据 A/B 截图或录屏，看什么） |
|---|---|---|---|---|
| **1** | **战场内批准 / 驳回**：点 ? 浮标单位 → 直接弹出计划卡与两个按钮（复用 buildTaskApproveCommand / buildTaskRejectCommand，src/hud/panels/agent-catalog.ts:580-587） | 最高：把「干看着」变成「我在做决定」，且**零新 core 语义** | 低：HUD 一个新面板 + world 一个点击命中 ? 的判定 | 同一 awaiting 任务：A 录屏（现状：点单位只出选择环 + 气泡）vs B 录屏（点单位出计划卡，点批准后 ? 变工作环、单位开始 busy）。**看：浮标是否从 awaiting 变成 working；任务板该卡是否从待审批列移走** |
| **2** | **集火接真实动作**（D1-A）：右键卡住单位 → 发 evaluation confirmation（continue + additionalAttempts） | 高：RTS 手势第一次有了真实后果 | 中：需要 HUD→gateway 的桥接 + 战场侧的状态回显（预算 / 轮次） | 同一 failed / needs_driver 任务：A（现状：只有气泡 + 脉冲）vs B（点右键后：任务卡上 currentAttempt +1、预算数字变化）。**看：数字变没变，而不是特效好不好看** |
| **3** | **战场派单**：选中单位 → 右键空地 → 派单框（prompt + 推荐承接人 + 预算三档） | 高：把最高频动作搬进战场 | 中：复用 new-task-dialog 的命令构造（禁止事项 3 已要求复用），加 world 侧手势 | 同一角色：A（右键只移动）vs B（右键弹派单框，提交后出现 queued 任务与地基）。**看：WorldState.tasks 是否新增一条、task-board 是否出现该卡** |
| **4** | **角色升级 / 完成时的战场反馈补齐**：升级播 levelUp 特效（src/world/scenes/BattlefieldScene.ts:940 已接 level.up），完成播 celebrate（task-fx.ts:289-300 已接）——缺的是**把「为什么升级」写在战场上**（头顶飘「+EXP · 完成任务」） | 中高：让养成回路在战场上可见 | 低：纯表现层，但**数值必须来自真实 exp.gained 事件** | 同一角色完成一单：A vs B 录屏。**看：飘字数值是否等于真实 exp 事件 amount（不是写死的数字）** |
| **5** | **每日小剧场「60 秒看完今天」** | 中：一天结束时的仪式感 + 分享素材 | 中：回放器与导演镜头已存在（docs/DEMO-PLAN.md:95-117），需要接 task_run 事件流 | 同一批真实任务：A（无）vs B（60 秒回放）。**看：回放里的每个事件是否都能在事件流里找到对应行（不凭空生成事件）** |

---

## G. 依赖关系

### G1 现在就能做（零 core 改动）

- 战场内批准 / 驳回（F1）：命令已存在，只差 HUD 面板 + world 命中判定。
- 战场派单（F3）：task.assign 已存在（src/core/runtime.ts:823-836）。
- 角色升级 / 完成的战场反馈（F4）：level.up 与 task.* 事件都已接（BattlefieldScene.ts:940；task-fx.ts:257-273）。
- 新手关第一关（只读回放）：回放器与只读边界都已存在。
- 每日小剧场（F5）：回放 + 导演镜头已存在。
- 人设 → 气泡的连接（D1 断点）：气泡文案唯一事实源在 core/theme/bubble-copy.ts，可以加「按角色人设取池」的**纯函数**，不需要改 core 状态。

### G2 依赖设施语义（建筑 = 工作地点）

- 「拖任务到建筑」「右键地基取消」这类手势，依赖建筑坐标与任务的一一对应（现有 building-layer 的三态映射：地基 = queued/failed/cancelled、施工 = running/awaiting_approval、完工 = completed，src/world/objects/building-layer.ts:19）。
- **注意**：任务 = 楼 还是 任务 = 窗，尚未拍板（reports/design/task-214/concepts/COMPARISON.md:23 的 D1）。**手势设计应等这个决定**，否则命中判定要重写。

### G3 依赖角色按任务移动

- 「派单后角色走到工地」这类表现，需要单位位置由任务驱动；现在 unit.move 是**用户手动移动**（src/core/runtime.ts:676-680），位置真相在世界层（runtime.ts:727-730 注释：UnitView 不含位置）。
- 所以「角色自己走去干活」目前**没有实现**，任何依赖它的玩法（跟随镜头看干活、路上被打断）都要先做这件事。

### G4 依赖任务类型字段

- **core 没有任务类型字段**【已证实】：task.assign 的载荷里没有 kind（src/core/runtime.ts:823-836 全字段列出）；COMPARISON.md:25 的 D3 也记录了三稿一致的结论。
- 依赖它的玩法：按类型分流、四类任务视觉、按类型推荐承接人（现在的推荐只能靠 agentKind 反向推断，task-assign-catalog.ts 文件头写明「任务本身是自由文本，没有 kind 可正向匹配」）。
- **永不用 prompt 文本猜类型**（COMPARISON.md:25 三稿一致）。

### G5 依赖相位时间戳齐全

- **已有**：createdAt（src/core/types.ts:998、:1108，具体归属接口本轮未逐行确认【未核】）；startedAt（core/__tests__/task.test.ts:830 断言「startedAt 保留首开时刻」，说明字段存在且语义明确）。
- **未证实**：completedAt / failedAt / awaitingSince 是否齐全，本轮未核。
- 依赖它们的玩法：编年史的时间轴、每日小剧场的时长、耗时排行榜、关系推导的「谁先卡住」。**做之前先核字段**。

---

## 附录：动作 × 真实状态 × 现状

| 动作 | 改的真实状态 | 命令 / 入口 | 现状 | 证据 |
|---|---|---|---|---|
| 批准计划 | task: awaiting_approval → running | task.approve | 已有（HUD） | src/core/runtime.ts:847；src/hud/panels/agent-panel.ts:589 |
| 驳回计划 | task: awaiting → failed(rejected) | task.reject | 已有（HUD） | src/core/runtime.ts:850；src/hud/panels/agent-panel.ts:595 |
| 派单 | WorldState.tasks 新增 | task.assign | 已有（HUD） | src/core/runtime.ts:823-836 |
| 取消排队任务 | task: queued → cancelled | task.cancel | 已有（HUD，仅 queued） | src/core/runtime.ts:840；src/hud/panels/task-board.ts:315 |
| 重派 | 新 task（原始 prompt，同角色） | task.assign | 已有（HUD，仅同角色） | src/hud/panels/task-board.ts:328-332 |
| 换人 | — | — | **不存在** | src/hud/panels/task-board.ts:331 只传 card.result.characterId |
| 改优先级 | MissionPriority | 仅 create 透传 | **不可改** | src/core/types.ts:1675-1683；src/core/runtime.ts:743 |
| 重试 / 加轮次 | evaluation attempts | confirmation(continue, additionalAttempts) | 已有后端（HUD 面板） | src/stratix-gateway/api/routes/tasks.ts:109-131 |
| 加预算 | evaluation budget | confirmation(additionalOutputEvents / additionalCostUnits) | 已有后端（HUD） | 同上 |
| 合并确认 | evaluation confirmations | confirmation(approve_merge) | 已有（HUD） | src/stratix-gateway/api/routes/tasks.ts:119；src/hud/panels/task-board-catalog.ts:169 |
| Halt 自循环 | evaluation loop | port.haltEvaluation | 已有（HUD） | src/hud/panels/task-board.ts:319-327 |
| 移动编队 | 单位位置（落库） | unit.move | **已有（战场）** | src/core/runtime.ts:676-680、:365 |
| 集火支援 | **无** | — | **假动作** | src/world/scenes/BattlefieldScene.ts:1387-1407 |
| 框选 / 编组 | 选择集 / 编组槽位 | unit.select / selection.box / unit.group.* | 已有（战场，视图状态） | src/core/runtime.ts:666-685、:987 |
| 镜头 / 导演 | directorEnabled（真状态）+ 瞬态相机 | camera.* | 已有（战场） | src/core/runtime.ts:689-714 |
| 聚焦单位 | 无（瞬态表现） | focus.unit / unit.focus | 已有 | src/core/runtime.ts:715-734 |
| 与角色聊天 | 会话 + exp(chat_round) | unit.chat.open / chat.send | 已有 | src/core/runtime.ts:977；src/app/__tests__/chat-service.test.ts:736-745 |
| 角色互聊 / 续跑 / 分叉 / 中断 | session 状态 | session.interrupt / resume / fork | 已有（HUD） | src/core/runtime.ts:856-875 |
| 改人设 / 外观 / 名 / 上下文 | characters | character.*.update | 已有（HUD） | src/core/runtime.ts:772-794 |
| 建档 / 删档 | characters | character.create / delete | 已有 | src/core/runtime.ts:798-812 |
| 任务单（mission）全流程 | missions | mission.create / assign / confirm / cancel / remove / checkpoint / decompose | 已有（HUD） | src/core/runtime.ts:737-767 |
| 流水线 | 端口转交 | pipeline.start | 已有 | src/core/runtime.ts:879-885 |
| 进 / 出项目现场 | activeInstanceId | project.enter / exit | 已有 | src/core/runtime.ts:891-909 |
| 经验 / 升级 | characters.level / exp_events | exp.gained → level.up | 已有（自动） | src/app/services/progression-service.ts:1-45 |
| 外观解锁 | 无（派生自 level） | — | 已有（派生） | src/hud/screens/appearance-unlock-catalog.ts:49-77 |
| 关系 / 好感度 | — | — | **不存在 / 未核** | 本轮未做穷举 grep【未核】 |

---

## 本轮的核查边界（如实）

- **已证实**：所有带 file:line 的源码与文档引用，均为本轮在 worktree 内实际读取。
- **未找到**：docs/PRODUCT-atlas*.md 与 docs/MISSION-GOVERNANCE*.md 在本 worktree 内不存在（find 全仓无命中），任务书第 4 项无法引用原文。
- **未核**：① 关系 / 好感度字段是否全仓完全没有；② CharacterTask 的 completedAt / failedAt / awaitingSince 是否齐全；③ core/progression/weights.ts 的经验权重表（我只确认了 chat_round 默认 5）；④ docs/STRATIX_WORKBENCH_DESIGN.md 原文未读；⑤ 「隔离测试 WorldState（非生产数据注入）」这句画布文案的源码位置（我引用的是 reports/design/task-214/ab-m4/innovation-proposals.md:20 的转述）。
- **未目视**：本轮没有截图 / 录屏，F 节的验收方式全部是**待做**的验收设计，不是已完成的验收。
