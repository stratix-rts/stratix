# Stratix MCP 表面 · 最终版设计规范（v3-final）

> 状态：**定稿，进入开发**。版本：2026-12-28（打磨版 r2）。
> 依据：盲测三轮（R1 基础 5 模型 / R2 进阶 5 run / A2 调优验证 5 模型）+ 功能缺口访谈 4 场（52 条缺口跨模型合成）+ owner 逐节评审（修订记录见文末）。
> 前置文档：mcp-cli-surface-v2-design.md（架构）、mcp-surface-v2-blindeval-results.md（盲测+访谈全录）。
> 实施目标版本：**0.2.0**（MCP 面切换 + CLI 树）；0.3.0（legacy 视图退役）。

---

## 目录

- §0 设计原则
- §1 消费者分型
- §2 编排视图（copilot）：全局约定 / 状态机 / 18 域工具 / 读路径 / 返回值契约 / server instructions
- §3 Worker 通道：纯 CLI 铁律 + 注入协议
- §4 CLI 通道：分工判据 / 自举层 / 脚本层 / 诊断层 / 角色化 / help 与 version / connect
- §5 旧 87 工具映射
- §6 新增能力优先级
- §7 验收
- §8 实施拆分（S1-S7）
- §9 威胁模型与韧性（含生命周期所有权）
- §10 遗留与不做
- 修订记录

## 0. 设计原则（owner 钦定，全程铁律）

1. **omakase**：最佳实践=默认值。普通 Agent 零参数得全功能；参数只为高阶用户解决真实特殊场景问题（新参数须「具名消费者+触发案例」双证）；
2. **角色分发 = 通道分工**：编排 copilot 走 MCP（单面 18 工具，无需按 caller 过滤）；worker 走纯 CLI（永不接触 MCP，见 §3）；人类走看板/飞书。能力面随安装面收敛（§4.4），不靠运行时过滤；
3. **CLI 与 MCP 同一动词词表**：schema 单一源派生两个面（git 式全而分层）；单一面纪律——任一面不提供另一面没有的能力，防漂移；
4. **功能零损失**：旧 87 工具逐一映射，端到端等价用例由映射表派生；
5. **热扁平、冷成域、描述即文档、盲测放行**：高频动词独立扁平工具；低频收域桶；description 逐 action 写全参数；盲测出题放行。

## 1. 消费者分型

| 角色 | 实例 | 通道 | 面 |
|---|---|---|---|
| 编排者 copilot | 副驾/自动驾驶父会话 | MCP | 编排视图（本文 §2，18 工具） |
| 执行 worker | 垒青/试墨/执矩/照野/试锋/dsh | 纯 CLI | 自举层五动词（§3/§4.1，永不接触 MCP） |
| 脚本/cron/CI | watcher、进度汇报、回收审计 | CLI | 脚本层（§4.2） |
| 人类 | owner | 看板/飞书 | board 只是 shell 扫板快捷方式 |
| 未接线 Agent（降级） | 随手开的裸会话 | CLI | 脚本层全量（§4 分工判据场景④） |

## 2. 编排视图（copilot）

### 2.0 全局约定

- **写返回体**：`{ ok:true, 具名主键, state, ...具名字段 }`（如 mission.create → `{ok, missionId, state}`；task.enqueue → `{ok, taskId, state}`）。**禁止只用泛型 id**；
- **错误体**：`{ ok:false, code, message, ...上下文 }`——`lane_busy` 附 `holder:{characterId, taskId?}`；`mission.complete` 前置不满足附 `blockingTasks:[{taskId,state}]`；`pipeline.advance` 被拒附 `blockedBy:[...]`；
- **幂等**：写操作同参幂等；支持 `idempotencyKey?` 显式去重（G20）；
- **看板中文标签**（人类面展示用，MCP/CLI 枚举值不变）：task：pending=排队中 / assigned=已派定 / running=进行中 / held=已暂停 / done=已完成 / failed=失败 / rejected=已驳回 / cancelled=已取消；mission：pending=待确认 / halted=已停机，余同 task；
- **枚举表**：priority P0-P3；task.state = pending/assigned/running/held/done/failed/rejected/cancelled（**done 唯一不可逆终态**；failed/rejected/cancelled 可 reopen→pending；held 可 resume 回原态）；mission.state = pending/running/halted/done/cancelled（done/cancelled 可 reopen）；character.state = idle/claimed/running；verdict = pass/fail；escalate.level = owner/ops。

### 2.1 状态机

> **⚠️ core 实况差距（2026-12-28 S3a 实测，待 owner 裁决）**：core TaskStatus 实为六态（queued/running/awaiting_approval/completed/failed/cancelled），无 assigned/held/rejected；task-machine 终态铁律拒改写（completed/failed/cancelled 不可逆）；无 reopen 动作、无 halt→held 任务级级联；mission.reopen 实现只认 awaiting_review→running。即本节状态机是**设计语义**，与 core 状态机存在结构性差距。S3a（task_1798442602098_46）按网关层承接假设交付到一半（血缘承接新任务替代原位复活、hold≙awaiting_approval、不立假契约），contract-question 请求扩 core 写范围 45 分钟无回执。**三选项待裁决**：A 动 core 状态机实现设计语义（大手术，动终态铁律）；B 调设计语义适配实况（reopen→血缘新任务等）；C 混合——「复活」作为受控迁移边（新增复活迁移记录链，原终态记录不动，不违真相唯一），其余适配实况。编排者推荐 C。

**mission×task 协作语义**：mission=委托容器（编排者视角），task=执行单元（worker 视角），一对多。五个结合机制：①归属（task.enqueue 必挂 missionId）；②连坐（worker fail ⇒ mission 默认置 cancelled——安全缺省，防烧 token 放大错误；coupleOnFail:false/isolated 可豁免，backlog）；③complete 聚合（mission done 由子任务终态聚合，非失败才可 complete）；④halt/resume 编组级暂停；⑤task 换代不换组（reopen 原位复活 / retry 同组原子承接 WIP，mission 历史完整）。

**级联语义表**（mission 状态变化对子任务的影响）：

| mission 动作 | 在跑 task | pending/assigned task |
|---|---|---|
| confirm | ——（放行派单） | 可正常 assign |
| halt | 会话 interrupt → held（留现场） | 冻结不派 |
| resume | held 逐个 resume（或按 halt 超时策略自动） | 解冻可派 |
| cancelled（连坐/人为） | interrupt → held（留现场待裁决，不连锁 cancel） | 保持原态（不连锁） |
| complete | 前置=全部 task 终态且非失败 | —— |
| reopen | mission 回 pending；个别 cancelled task 需逐个 reopen 或 retry | 同左 |

```
task:   pending→assigned→running→done | running→failed(可 reopen→pending 或 approve→done)
        running→held(session interrupt；resume 回原态) | pending/assigned→cancelled
mission: pending→running→done | running⇄halted(resume) | running→cancelled
        cancelled→reopen→pending
连坐：worker fail ⇒ mission 置 cancelled（可配：mission.create{coupleOnFail?:bool,缺省 true}；
      或 task.enqueue{isolated?:true}）；连坐发生时 fail 返回体附 collateral:{missionId,from:taskId}
```

### 2.2 域工具清单（18）

| 工具 | action 集 | 本轮新增能力（来自缺口访谈） |
|---|---|---|
| **stratix_mission** | create{title,priority,brief,coupleOnFail?,autoConfirm?}/confirm/decompose/dualtrack/checkpoint/update/status/ready/complete/halt{maxWaitSec?,onTimeout?}/**resume**/reopen/withdraw/cancel | resume（halt 配对）；halted 态允许 checkpoint/attach_link；halt 支持 maxWaitSec 自动恢复策略；**mission.events{since?}**（状态迁移/checkpoint/连坐/escalate 全留痕可读——G4） |
| **stratix_task**（编排面） | enqueue{missionId,title,brief?,**repository?**,writeAllowlist?,acceptanceCwd?,**stageId?**,pipelineId?,**wipFrom?**,**baseRef?**,isolated?}/assign{taskId,**characterId**,driverName}/status{taskId?}→**含 full:true 时返回任务全文**/list{filter{missionId,state?,repository?,characterId?,**pausedOn?**}}/result/events{since?}/wait{taskId,timeoutSec,until?}/approve{taskId,notes?}/reject/cancel/fail/steer→{ack,instructionId}/**checkpoint**/attach_link/question{taskId,answer,**escalateId?**}/discard_delivery/**reopen{taskId,reason}(failed/rejected/held/cancelled 均可)**/**update{taskId,patch,reason}**/**verify{taskId,acceptance[]}→{verdict,results[]}**/**get{taskId}→任务全文**/**retry{fromTaskId,characterId,driverName,carryWip?,extraBrief?}→原子承接**/**hold{taskId,reason?}**/**dispatch{missionId,taskIds[],characterId,driverName}→批量** | 全部标注=缺口访谈共识（详见 §5 映射与 §6 优先级） |
| **stratix_pipeline** | create{missionId,stages[]}/advance{pipelineId,**dryRun?**}——被拒附 blockedBy/query→{stages:[{id,state,taskIds,failedTaskIds,readyToAdvance}]} | query 返回阶段任务归属与就绪判定（G3） |
| **stratix_program** | create{goalId?,missions[]?}/advance/get | |
| **stratix_goal** | propose{text}/advance/get/**close{summary}**/**link{goalId,missionId}** | close+link（Q9 联动闭环） |
| **stratix_session** | fork{spec,**fromSessionId?**——继承上下文与 WIP 指针}/get→{state,lastHeartbeatAt,taskId}/interrupt——任务转 held/list{taskId?,executorName?}/**diagnose{sessionId}→{alive,heartbeatAgeSec,resumable,recommendedAction,evidence}**/resume{sessionId,**instruction?**} | diagnose（G6 共识）；fork 继承（flash G10）；resume 带指令防竞态 |
| **stratix_driver** | claim{characterId,executorName}→**{driverName}**/release{characterId}/status→车道列表{driverName,characterId,taskId?} | claim 返回 driverName（qwen G1 全卷最大卡点） |
| **stratix_dispatch** | policy_get / policy_set | |
| **stratix_release** | **create{missionId}**→releaseId / deploy{releaseId} / drift | create（glm G21：无来源则无 releaseId） |
| **stratix_delivery** | merge{taskId,**dryRun?**}→冲突时 code=merge_conflict+详情 / unmerged | dryRun+冲突路径（flash G7） |
| **stratix_executor** | probe/verify/capability | |
| **stratix_team** | bootstrap/create/**roster_create{name,archetype,persona,executorName}**（建档即入战场）/roster_edit/**registry{query?}** | |
| **stratix_context** | append{scope:{taskId\|missionId},text} / compact / get / **search{scope,q}** | |
| **stratix_field** | battlefield_snapshot{filter{characterId?,state?,**含 currentTaskId/currentMissionId 联合视图**}} / queue_status / copilot_status{**含看门狗阈值**} | 联合视图（flash G12）+ 阈值可读（glm G17）；world_snapshot 改名并入本域（原 stratix_world 工具行移除） |
| **stratix_ledger** | usage_list{filter{missionId?,characterId?,**taskId?**,since?,until?}} / reconcile_report{scope?} | taskId 过滤（三家共识 G6/G8/G13） |
| **stratix_governance** | review_submit{taskId,verdict(pass/fail),notes} / escalate_report{level,text,taskId?,missionId?}→escalateId / **escalate_get{escalateId}→{state:open/acknowledged/answered,answer?,decidedBy?}** / **escalate_wait{escalateId,timeoutSec}→answered 或 timeout** / eval_confirm{evalId} | escalate 闭环（G2 四家共识） |
| **stratix_vision** | describe{imagePath,question,model?} | |
| **stratix_label** | define{name,appliesTo} | |

### 2.3 读路径补齐（glm-5.4 专项：「写路径已补齐，读路径停留在状态码」）

| 缺口 | 新增 |
|---|---|
| 停机提问原文读不到（G1，P0） | task.status 返回 `pendingQuestion:{id,text,askedAt,options?}`；events 增 `ask_raised`/`ask_answered` |
| escalate 有去无回（G2，P0） | escalate_get / escalate_wait / escalate_report 附 taskId 关联（§2.2 governance 行） |
| 任务全文读不到（G7） | `task.get`（status 保持轻量） |
| 失败原因/判死来源不可读（G8） | task.status/failed 返回 `failure:{by:worker\|watchdog\|copilot, code, reason, at}`；events 增 `task_failed{by}` |
| worker 进度不可见（G9） | copilot 增 `task.log{taskId,tail?,since?}`；worker 侧进度经 CLI `stratix progress`（§3） |
| 管线阶段归属不可查（G3，P0） | pipeline query 返回 stages[].taskIds + enqueue 可带 stageId + attach + advance blockedBy |

### 2.4 返回值契约：预设计分层

**结论：不是「预先设计 vs 事后优化」二选一，分三层**。直接采用「实现完后按实际返回值优化」的风险：实际返回值 = 旧 87 工具遗留形状，照抄即继承盲测中被 5 模型集体骂过的毛病（泛型 id、字段名二义）；且 MCP outputSchema、CLI --json、门禁（S5）、弱模型实测（S6）全部消费返回值契约——后定 = 四处返工。

| 层 | 内容 | 定死时机 |
|---|---|---|
| **信封层（锁死）** | 写成功 `{ok:true, 具名主键, state, ...}`；错误 `{ok:false, code, message, ...上下文}`；错误码枚举（lane_busy/precondition/merge_conflict/not_found/invalid_transition…）+ 上下文附件（holder/blockingTasks/blockedBy）；分页游标（--since/--cursor）；时间戳 ISO8601 UTC | 实现前定死，0.2.0 内不变 |
| **字段层（清单预设计，只增不删）** | 每 action 的具名字段清单（§2.2 已带：claim→driverName、diagnose→{alive,heartbeatAgeSec,…}）；实现期允许**增补**字段，双门：①具名消费者+触发案例（谁程序化读它）②outputSchema/CLI/门禁三处同步改。增字段向后兼容（Agent 对多余字段宽容）；删/改名是破坏性的，0.2.0 后走 deprecation | 清单实现前定；增补实现中随时 |
| **摩擦层（实测优化）** | 盲测第三轮复测的「返回体观测点」+ 真实使用暴露的「返回了没用/需要没有」→ 0.2.x minor 吸收 | 实现后持续 |

**预设计方法：消费者决策反推字段**（防闭门造车）——每个 action 先答「编排者拿到返回后要做的下一步决策是什么」，返回体必须支撑那个决策；旧实现的真实返回是**素材不是标准**（有什么数据 ≠ 该返回什么）。例：assign 的决策是「派给谁、占哪条车道」→ 返回体必含 characterId+driverName，缺了就是设计缺陷而不是实现细节。

### 2.5 MCP server instructions：copilot 的 help

**copilot 冷启动无人工指引**：tools/list 只给工具名+description，全局心智模型（这是什么系统/从哪开始）没有着落。MCP initialize 响应的 instructions 字段就是 copilot 的 help，随 schema 单一源同源生成，四段：

1. **模型**：task/mission/character 三层关系 + 两张状态机表 + 终态/可翻案口径；
2. **起步**：第一次编排的推荐动词序列（建队→建组→建 mission→enqueue→assign→wait→验收→delivery）；
3. **约定**：返回体信封/错误码语义/幂等/读路径（pendingQuestion、failure 结构在哪看）；
4. **边界**：哪些事不在此面（人类沟通走飞书、worker 走 CLI、域工种不在此仓）。

## 3. Worker 通道：纯 CLI，不接触 MCP（铁律）

**现状即铁律**：worker 通道无 MCP 客户端接线（AGENT-LOOPS.md 成文）；worker 是 spawn 出来的一次性 CLI 进程，零引导只能靠零配置通道。定死：**worker 永不接触 MCP**——MCP 面不设 worker 视图（不服务不存在的消费者，omakase 零使用不下线）；服务端同一套 worker handler，唯一暴露面是 CLI 自举层五动词（§4.1）：pull=claim / progress=heartbeat+progress / ask=question→askId / done=complete / fail=fail。提问回复经 pendingQuestions 记账，worker 用 `stratix ask` 阻塞读答。

**连锁简化**：MCP 只有编排单面（§2.2 的 18 工具），tools/list 无需按 caller 过滤；角色分发从「MCP 过滤机制」降为「CLI 二进制拆分」（§4.4）——S1 复杂度下降一档。

### 3.1 注入协议：四层，接口变更零传播

**注入时机**：worker spawn 时一次性完成（派单动作的 spawn 步骤，非交互无后补）。

| 层 | 内容 | 时机 | 接口变更时要改吗 |
|---|---|---|---|
| ① 环境变量（结构化连接） | STRATIX_SERVICE_URL / STRATIX_TASK_ID / STRATIX_CHARACTER_ID / STRATIX_WORKTREE | spawn 时注入 | 否（值由派单器生成，格式稳定） |
| ② worker 环境模板（常量纪律） | 五动词工作流（干活随手 progress、卡住就 ask、完成前自验）+ 能力边界声明：「`stratix --help` 的输出即你的全部能力；它没有列出的命令不属于你，即使可执行也勿调用」 | 一次性配置（角色建档时） | **否（常量，接口无关）** |
| ③ brief | 任务内容（SPEC/验收/范围） | 派单时生成 | 否（接口无关） |
| ④ 版本门 | spawn 后第一步 `stratix version --json` 自检：CLI 与服务 API 版本不兼容即 fail-fast | 每次 spawn | 自动生效 |

**铁律：注入文本禁止罗列命令/参数清单**。`--help` 与 MCP tools/list 是唯一接口文档（schema 单一源派生），注入只指路不抄书——抄书即漂移源。连接/端口细节同理永不进 Agent 上下文（§4.6）。

**接口变更的传播路径（注入内容永不需要改）**：schema 单一源更新 → CLI --help / MCP tools/list / instructions 同源自动反映 → apiVersion bump → 旧 worker 被④版本门拦截。四层注入全程零改动。现状迁移：派单文本合同里的接口说明段落（工具清单/参数说明）在 S4 落地时删除，换指路句+版本门。

## 4. CLI 通道：按消费者形态分工（不是 MCP 镜像）

**分工判据：消费者是什么形态，就用什么通道**。MCP 是持久会话协议（工具发现+schema 描述），CLI 是单发进程（退出码+管道）。四个 CLI 不可替代场景：

1. **自举**：worker 领单第一跳。新 worker 被派活时 MCP 配置尚未存在——鸡生蛋问题，领单必须走零配置通道（装二进制+env 发现服务端口即用）；
2. **脚本化**：cron/CI/自愈脚本里起 MCP 会话很别扭；CLI 一次调用一个进程，退出码可编程（`stratix wait --until done` 阻塞至终态、exit 0/2/3 表意）、可管道组合（`stratix task list --json | jq`）；
3. **诊断**：服务挂了时排障入口不能依赖它要诊断的东西——doctor 不要求服务在线；
4. **降级**：未接线 MCP 的临时 Agent（随手开的 claude code 等）用 CLI 获得完整能力面。

### 4.1 自举层（worker 主通道，omakase 零参数）

```
stratix pull              # 领单：env 发现 characterId → work.claim → 打印任务全文+worktree 路径
stratix progress <text>   # 心跳+进度合一（干活中随手落，失败不阻塞）
stratix ask <question>    # 提问 → 阻塞等答复（返回 askId；答复到达时进程继续）
stratix done [--summary]
stratix fail <reason>
```

### 4.2 脚本层（cron/CI/自愈；全部 --json + 退出码契约 0=ok / 2=业务拒绝 / 3=服务不可达）

```
stratix mission|task|pipeline|goal|session|driver|delivery|governance <动词> ...
    # 动词表与 MCP 域工具 action 1:1、schema 同源派生；消费者是脚本，编排 Agent 不走这层
stratix wait <taskId|missionId> [--until <state>] [--timeout <sec>]
stratix board [--watch]   # 人类可读看板（中文标签）
```

**脚本形态专项**（具名消费者：自动驾驶 watcher、进度汇报 dump、回收审计——omakase 双证过关）：

- `stratix events [--since <cursor>] [--json]`——跨对象统一事件流：轮询脚本只看一个口，游标续传；
- `stratix health --json`——机器探针（一行 JSON + 退出码），与 doctor（人类全文排障）分开；
- `stratix dump --json`——全板一次拉齐（missions/tasks/drivers/sessions/queues）：进度汇报「mission 全量 dump」的一等化，替代手工拼 REST；
- `stratix tail <taskId|sessionId>`——task.log 的脚本面（卡单诊断跟随输出）；
- `stratix gc [--dry-run|--apply]`——终态任务/worktree 回收（用完即清纪律的 CLI 一等化，先 dry-run 后 apply）；
- `stratix whoami`——环境自检第一步（身份/服务端口）；
- **管道纪律**：数据写 stdout、进度写 stderr（管道安全）；`--quiet` 只回 id；`--idempotency-key` 透传（脚本重试不重复入队）。

### 4.3 诊断与运维层（唯一不要求服务在线的入口）

```
stratix doctor     # 服务进程/端口/DB/MCP 握手/worktree 残留/孤儿会话全链自检
stratix serve start|stop|status|logs
    # stop = 树停机协议（§9.1）：drain→通知 worker→等待→落盘 tombstone→退出；
    #        [--force]=跳过 drain 直接杀树（紧急用，任务全转 held 留痕）
    # start = 拉起服务 + 孤儿对账（上次非正常退出的 spawn registry 收编）
    # status = 报树：服务 + N 个 worker（各在什么任务/什么状态）
```

**单一面纪律**：CLI 不提供 MCP 没有的编排能力（同一动词表防漂移）；新增 CLI 命令同样过 omakase 双证审计。

### 4.4 CLI 角色化（防误用与越权）

- **worker 安装面**：worker 环境里的 `stratix` 仅含 §4.1 五动词 + `--json` 只读查询；serve/doctor/board 属运维面，worker 面不存在；
- **help 即能力边界（S4 验收项）**：每个安装面的顶层 `--help` 必须恰好等于该角色的全部能力面——worker 二进制顶层 help 只见五动词+version，不见 serve/doctor/board；配合 §3.1 能力边界声明，即使环境配置错误混入完整二进制，worker 也不会尝试越面命令；
- **实现口径**：拆二进制（worker 环境只装自举面，首选）或运维子命令要求 operator token（worker 环境不注入）；
- **边界声明**：这防的是 Agent 误用/越权，防不了同机同用户下有 shell 的恶意进程——那是 §9 的韧性命题，不靠 CLI 门禁硬扛。

### 4.5 help 与 version：三个冷启动入口 + 生态默认命令

「人类不碰 CLI」只对**日常操作**成立；安装后第一次 `--help` 是人类必经时刻。help 矩阵按安装面×消费者分层，git 式渐进披露（顶层→域→动词→参数）：

| 安装面 | 消费者 | 顶层 help 内容 |
|---|---|---|
| 运维面（完整版，人类安装即得） | 人类 / 运维脚本 | **中文 Quick Start 四步**（serve start → team roster_create → mission create+enqueue → **connect 让 Agent 接入**）+ 三段命令树 + 「看板 board / 排障 doctor」指路 |
| worker 面（§4.4 拆分） | worker 进程 | 五动词 + version + 能力边界声明（§3.1/§4.4）；参数级用 `stratix pull --help` |
| MCP instructions + tools/list | 编排 copilot | 心智模型四段（§2.5）+ 18 工具 schema |

- **人类面中文**纪律延伸到 help：说明文字中文，命令/参数保持英文；
- Quick Start 是运维面 help 的**固定首段**（人类装完工具第一眼看到的是上手三步，不是 18 个域的命令墙）；
- help 文案同样从 schema 单一源派生，接口变更自动反映，零手工同步。

**version 与 --help：Node 生态默认命令一等公民**：

- 双形态支持：`--version` / `-v` flags 与 `version` 子命令等价；`--help` / `-h` flags 与 `help` 子命令等价（commander 惯例，装完第一秒就能敲）；
- **version 离线可用**：`stratix version` 纯本地读包版本（不连服务，服务挂了也能查）；默认一行 `stratix 0.2.0 (worker|ops face)`；
- `--json` 输出分层：`{cliVersion, face, serverVersion?, apiVersion?, offline?}`——连不上服务时 `offline:true` 且 **exit 0**（查本地版本不是故障）；
- **apiVersion 是接口契约版本**，独立于 npm 包版本：版本门（§3.1 ④）断言的是 CLI 声明的 semver range 是否覆盖服务 apiVersion；接口破坏性变更 = apiVersion major bump = 旧 worker 被拦。

### 4.6 connect：MCP 接线一条命令

**冷启动副驾不需要知道去哪连 MCP**——连接信息属于配置层，不属于 Agent 上下文层：

- `stratix connect [--global]`：读取服务注册的连接信息（端口/传输方式），写入当前项目 `.mcp.json`（`--global` 写用户级客户端配置）——生态同型：`gh auth setup-git` / `claude mcp add`；
- 之后所有冷启动 Agent：客户端按配置自动握手 → initialize 收 instructions（§2.5）+ tools/list——**Agent 全程不知端口**，只知道「我有这些工具」；
- 裸 Agent（没接线）兜底：CLI 脚本层完整可用；`--help` Quick Start 指路 connect；
- `serve start` 时检测未 connect 过则输出一行提示（不强制，omakase 不打断）；
- connect 写入的 server 声明自带 apiVersion 协商（版本门同构）。

## 5. 旧 87 工具映射（处置汇总）

- **52 个** → 域工具 action（§2.2 全覆盖，映射表逐条对账由映射文件派生）；
- **14 个** worker 运行时动词 → CLI 自举层五动词（§4.1；worker 不接触 MCP，无 MCP worker 视图）；
- **9 个** camera/character/world 域 → character→team.roster（名册编排）、world_snapshot→field.battlefield_snapshot（态势查询，改名消除与 stratix-world 仓撞名）；**camera（enter_overview/exit_overview/center/focus_unit）= world UI 相机控制的遗留面，不是编排能力也不属于任何域工种——移出主仓 MCP 面，随订阅机制归 world 侧：主仓不依赖 world，未来若需 agent 控制世界画布，由 stratix-world 仓自行暴露扩展点/插件，主仓有则消费无则跳过**；
- **12 个** REST 内部化：label_define、eval_confirm、delivery 内部结算、审计 ledger 写面等（Agent 不需要）；
- 净结果：**87 旧工具 → 18 MCP 编排域工具 + CLI 自举层**；零功能删除（camera 归位 world 侧，非删除）。

> **逐条映射表（唯一事实源 · S5 落地）**：`src/stratix-gateway/mcp/legacy-tool-mapping.ts`（87 行，逐件登记四类处置与新路径）。
> 门禁与派生产物全部由它派生：
> ① `npx tsx scripts/design/mcp-surface-derive.ts --check`（映射表 ↔ 代码逐条核对 + 已发布面比对，差异即红）；
> ② 87 条对账用例 `src/stratix-gateway/mcp/__tests__/legacy-tool-reconciliation.test.ts`（工具名映射 / 参数面等价 / 返回信封等价三类断言）；
> ③ 派生产物 `reports/mcp-surface/`（矩阵产物 + 对账台账）。
>
> 上面的 52 / 14 / 9 / 12 是**落地前的计划数**；落地实况（域工具化 S2a/S2b/S2c 的收编面比计划宽、
> worker 动词大半同时留在编排面）由映射表按代码现算派生，实况口径见
> `reports/mcp-surface/legacy-tool-reconciliation.md` —— 计划数与实况数的差异在战报里逐条对账。

## 6. 新增能力优先级（访谈 52 条合成）

| 级 | 能力 | 来源（跨模型共识） |
|---|---|---|
| **0.2.0 必含** | 返回体具名字段+driver.claim 返 driverName | qwen G1（全卷最大卡点） |
| | 两张状态机表+枚举表+runbook 四条 | R1/R2 全员 |
| | task.reopen（含 cancelled）/task.checkpoint/task.update/task.get | glm G4/G6/G7 + R2 共识 |
| | assign 双参数 + field filter 枚举 | R1 全员 |
| | mission.resume + halt 超时策略 + halted 态留痕 | Q7 共识 |
| | goal.close/link + pipeline query 阶段任务归属 + advance dryRun/blockedBy | Q9/Q4 共识 |
| | task.retry（WIP 原子承接）+ work.progress + task.log | 4 模型独立发明同构方案 |
| | escalate_get/wait + question 关联 escalateId | 四家共识 |
| | task.verify + delivery merge dryRun/冲突路径 + complete 报缺项 + lane_busy 附占用方 | glm G5 / flash G7 / qwen G9/G7 |
| | batch dispatch + idempotencyKey + pausedOn list 过滤 | qwen G10/G20/G8 |
| **0.3.0** | session.diagnose / fork 继承 / battlefield 联合视图 / context search / label REST 化定稿 | flash/kimi 第三档 |
| **backlog** | 连坐可配置开关（缺省保留连坐——安全缺省） | glm G11 |

工程面新能力（CLI 三层/connect/instructions/版本门/树停机/事件流）不在本表——它们是 §3/§4/§9 的结构性交付，随 S1/S4 落地，不走访谈优先级流程。

## 7. 验收

1. **盲测第三轮复测**：同 A2 考卷 + 新增功能缺口场景题（Q4 承接用 task.retry、Q5 用 escalate_wait、Q9 用 goal.close）——5 模型矩阵，摩擦笔记放行标准同前；
2. **干净安装 boot**（0.1.4 教训入纪律）：干净目录 npm install → 真起 gateway → /health；
3. **映射对账**：87 旧工具逐一验证新路径等价（映射表派生用例）；
4. **越权测试**：MCP 无 worker 可见面（worker 接线尝试必拒）；worker CLI 安装面无运维命令（serve/doctor/board 不存在于 worker 二进制，help 即能力边界）；
5. **红队验收（S7）**：恶意 worker 模拟器（kill 服务进程/刷爆任务/越界写文件）——服务分钟级自动恢复、破坏全程留痕、失控 worker 被 watchdog 判死并隔离（§9）；
6. **冷启动矩阵走查**：人类（Quick Start 四步）/ copilot（connect→instructions）/ worker（四层注入→版本门→pull）三条路径从零到可用的实测。

## 8. 实施拆分（进自动驾驶，单仓单事）

| 单 | 内容 | 仓 |
|---|---|---|
| S1 | 通用返回体规范（信封层锁死）+ CLI 二进制拆分（worker 自举面 vs 运维面） | stratix 主仓 |
| S2 | 18 域工具 action 化实现（87 旧实现为内部函数复用；camera 移出、world 并入 field） | stratix 主仓 |
| S3 | 新增能力（§6 必含清单） | stratix 主仓 |
| S4 | CLI 三层（自举/脚本/诊断运维，§4）+ help/version 双形态 + Quick Start + connect + MCP instructions——文案全部由 schema 单一源派生 | stratix 主仓 |
| S5 | 门禁重写（MCP-TOOL-MATRIX/compat 由映射表派生） | stratix 主仓 |
| S6 | 弱模型选工具实测（qwen 车道） | 评测 |
| S7 | 红队（恶意 worker 模拟器，§7.5） | stratix 主仓 |
| 依赖 | S1→S2→S3/S5 并行→S4/S6/S7（S4 依赖接口面定形，不与 S2 并行） | — |

## 9. 威胁模型与韧性（单机现实）

**说穿**：worker 是同机同用户的 shell 进程，关服务不需要 stratix CLI（pkill/systemctl/删 DB 均可）。CLI 角色化（§4.4）防误用，防不了本机恶意进程。单机产品的安全目标因此不是「拦住」，是**防失控 + 可恢复**：

- **韧性**：服务 systemd Restart=always（先例：openclaw-gateway）；被杀留 tombstone（时间/信号/来源），重启后自动转 incident；独立 watchdog 进程检测死亡→记录现场→拉起→通知 owner；
- **破坏半径**：DB 独占写 + WAL + 定时快照（被杀最多丢内存态，盘上数据在）；worktree 隔离（worker 只有自己任务目录的写权限）；master 常推远端（git 是最后恢复层）；
- **信任边界**：worker 凭据最小化——只有自己 characterId 的车道凭据，无服务管理 token；派单合同限定写范围（合同层）+ worktree/git 隔离（物理层）双轨；
- **边界声明**：不防「本机 root 级恶意软件」——那需要多用户/容器隔离，违反单机叙事，明确不做。

### 9.1 生命周期所有权：用户语义单位是整棵树

**对用户来说，Stratix = 服务进程 + 它唤醒的所有 Agent 进程**。停/重启/状态的计量单位因此是**进程树**，不是服务进程。

- **树账本（spawn registry）**：服务 spawn 每个 worker 时登记 {pid, 进程组, 任务号, 启动时刻}；这是树停机、孤儿对账、树状态呈现的唯一依据；
- **树停机协议（serve stop 默认路径）**：① drain——不再接新单/不再 spawn；② 逐个通知在跑 worker（进程组 SIGTERM，会话转 held 留现场）；③ 等待退出（带超时，超时 killTree）；④ tombstone 落盘（停机原因/受影响任务清单）；⑤ 服务退出前写 maintenance 标记，watchdog/systemd 看到标记不拉起（防「想停停不住」）；`--force` 跳过 drain；
- **孤儿对账（serve start / boot 时）**：spawn registry 里 pid 仍活但服务已死（上次被硬杀/崩溃遗留）——任务转 held、孤儿进程 killTree 收尸，纳入 incident；不静默收养失控进程；
- **硬杀不丢过程的三层兜底**（被 SIGKILL/断电时）：① 服务侧真相全在盘（SQLite WAL，无内存-only 状态——「真相唯一」铁律的自然推论）；② worker 侧产出在 worktree + checkpoint（P0 保存现场）；③ 重启侧 abandoned 对账收编（P0 已落地）——最多丢「飞行中协调态」，由 held+resume 兜底，不丢事实；
- **status 报树**：`serve status`/board 呈现「服务 + N 个 worker（各在什么任务/什么状态）」——用户看到的 Stratix 健康就是整棵树的健康。

## 10. 遗留与不做

- 连坐可配置开关：backlog（缺省连坐=安全缺省，omakase）；
- 引擎 ESM 扩展名缺陷：0.1.1（独立于本设计）；
- mira/kettu/multica 的移动端收件箱/Marketplace：**不做**（单机叙事外的 table stakes，见竞品调研战略判断）。

---

## 修订记录

| 日期 | 版本 | 变更 | commit |
|---|---|---|---|
| 2026-12-28 | v3-final 初版 | 87→20 面 + A2 调优 + 52 条缺口合成定稿 | acd36696 |
| 2026-12-28 | r2 打磨 | camera 移出主仓面（world UI 遗留面归 world 侧）；world 工具并入 field 域（87→18）；枚举口径修正（done 唯一不可逆终态）+ 看板中文标签；CLI 分工重写（四场景三层次，非 MCP 镜像）；CLI 角色化 + 威胁模型与韧性（§9）+ 树停机协议（§9.1）；worker 纯 CLI 铁律（无 MCP worker 视图）+ 注入协议四层；脚本形态专项（events/health/dump/tail/gc）；返回值契约预设计分层（§2.4）；MCP server instructions（§2.5）；help/version 分层与生态默认命令规格；connect 接线命令；红队验收与 S7；冷启动矩阵走查验收 | fd8c12ee…452955e1 + 本版 |
