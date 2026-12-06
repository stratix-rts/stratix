# CONTRACTNET —— 模块源码证据与 Stratix 融合评审

> 评审日期：2026-12-06
>
> 上游：<https://github.com/Evernight317/ContractNet>
>
> 固定提交：`5d81e8f2f06126b3006bb40a81e1a8f3a8efaa03`（本地 `HEAD` 已逐字核对，clone 保持无改动）
>
> 本地只读对象：`/tmp/contractnet-20261206`
>
> Stratix 对照快照：`/home/hotjp/Work/stratix-autopilot` @ `3eed68cff85548b835c79fcc20caea0b77e48769`
>
> 性质：**静态源码、测试与接线评审**，不是 README 摘要，不是测试运行报告，也不是完整安全或法律审计。

## 0. 结论

**不建议把 ContractNet 作为框架、Python 包或运行时融入 Stratix；本固定提交没有任何适合直接复制的核心源码。** Stratix 应继续以 TypeScript 的 `@stratix/task-engine`、现有 Harness Adapter、worktree、G1/G2/G3/G4、结果信封和单 driver 为主干。

对 owner 截图与 README 中的两项关键声明，结论不同：

- **“43 tests”数量有源码依据**：静态 AST 枚举恰好得到 43 个 `test_*` 函数；但按任务边界没有安装依赖或运行 pytest，故 **“43 passed”未核验**。
- **“end-to-end usable”不能成立为当前源码事实**：离线路径会自动换成占位 Stub，真实 LLM 路径首次执行又会遇到确定的 `self.memory=None` 调用错误；DAG 从不保存，而 `dag/replay/eval` 都新建内存数据库。现有 4 个 Orchestrator 测试只用 Stub，且不断言真实交付或 `result.success`。

真正值得吸收的不是竞标公式、HTN 名称或三层门禁外壳，而是两个**经重写才有价值**的语义：

1. 把真实模型用量与成本作为可缺失证据记回现有 task/result/audit；这对应 Stratix 仍存在的真实 usage 缺口，列 **P1**。
2. 将“成功模板 / 失败预警”改造成**只从已验证结果派生、带来源和过期时间的角色实践证据**，服务既有能力路由，而不是自动学习后自行派单；列 **P2**。

**本评审不产生新的 P0。**审批 continuation、eval 启动对账、回执 repair-only、429 half-open、5 小时配额窗口、六组 Harness 对照等已有实现或任务证据，不得再写成缺口；也不建议新 Harness、云端多机、A2A 骨干或第二套任务系统。

---

## 1. 证据口径与许可证

### 1.1 路径缩写与验证等级

- `CN:` = `/tmp/contractnet-20261206/`，所有行号均属于上述固定提交。
- `SX:` = `/home/hotjp/Work/stratix-autopilot/`，所有行号均属于上述 Stratix 快照。
- `SD:` = `/home/hotjp/Work/stratix-docs/docs/`。
- **已证实**：读到了具体实现或测试源码，不等于本次执行成功。
- **声明**：README/TASKS/docstring 的说法，没有相应生产接线时不升级为事实。
- **未验证**：需要安装、执行、真实模型、服务或外部系统的行为，本次均保持未验证。

本次只用只读命令和 Python 标准库 AST 统计测试函数；没有运行 ContractNet 的 Python 模块、pytest、install、CLI、工具沙箱、服务或真实模型，也没有做任何外部写操作。

### 1.2 LICENSE：自述 MIT，但固定树中许可文件实际缺失

证据如下：

- README 有 MIT badge（`CN:README.md:5-8`），末尾也写有 `MIT`（`CN:README.md:220-222`）。
- 固定提交的完整 tracked tree 中**没有 `LICENSE`、`COPYING` 或 `NOTICE` 文件**。
- `pyproject.toml` 没有 `license` 字段或 license classifier（`CN:pyproject.toml:1-38`）。

因此准确结论是：**上游在 README 自述 MIT，但本固定快照无法核验完整 MIT 许可正文和版权主体，不能凭 badge 当作复制源码的充分凭据。**在许可补齐前，本报告只讨论机制与接口，不建议复制实质源码。即使日后取得明确 MIT 文本，复制实质部分仍需保留版权与许可声明；许可也不等于安全、质量或外部服务条款背书。

---

## 2. 模块图与真实调用链

### 2.1 生产组装图

```text
contractnet run <goal>
  │
  └─ cli._build_orchestrator
       ├─ StateStore（可选 Redis + SQLite；默认 SQLite :memory:）
       ├─ LLMClient：初始化成功才存在
       ├─ Planner(llm_client)
       ├─ QualityGate(judge_client=同一个 llm_client, state_store)
       ├─ Auctioneer / ContractManager / ConflictResolver
       └─ 六类 Agent
            ├─ 有 LLMClient：ReActAgent + 共享 ToolSandbox
            └─ 无 LLMClient：CLI 内联 StubAgent，返回占位文本

Orchestrator.run
  ├─ Planner.plan → TaskDAG
  ├─ while not dag.all_done()
  │    ├─ TaskDAG.get_ready_tasks
  │    ├─ ContractManager.create_contract / open_bidding
  │    ├─ Auctioneer.auction → BaseAgent.bid → Bid
  │    ├─ ThreadPoolExecutor → agent.execute
  │    │    └─ ReActAgent：LLM chat → tool call → ToolSandbox → Artifact
  │    ├─ QualityGate.review → Schema → Semantic → Impact
  │    ├─ 成功：Task.DONE + StateStore.save_artifact
  │    └─ 失败：原任务重试；到限后 Planner.replan + 合并新任务
  ├─ ConflictResolver.detect / resolve
  └─ FinalResult（artifacts + success + duration + tokens + metrics）
```

组装证据见 `CN:src/contractnet/cli.py:37-89`，主循环见 `CN:src/contractnet/core/orchestrator.py:102-213`。

**不在这张生产图里的模块：**`Tracer`、`MetricsCollector` 和 Dashboard 没有被 Orchestrator 调用；CLI 虽导入 Tracer/MetricsCollector，却没有实例化或接线（`CN:src/contractnet/cli.py:22-32`）。`StateStore.save_dag` 和 `save_contract` 也没有生产调用方。

### 2.2 模块真实度

| 模块 | 源码实际提供的能力 | 评审判断与证据 |
|---|---|---|
| Planner / 所谓 HTN | 一次 LLM JSON 数组分解；无 LLM/异常时固定 4 任务；到 retry 上限后固定拆成 Part 1/2 | 有任务分解，但未见 HTN 方法库、算子或递归 HTN 搜索；`CN:src/contractnet/core/planner.py:46-64,161-192` |
| Task DAG | 字典存任务、ready 查询、状态更新、合并 | 是轻量依赖容器，不是有完整不变量的 DAG 引擎；`CN:src/contractnet/core/types.py:185-222` |
| Contract / Auctioneer | 按任务类型给默认约束、收集 Bid、加权选最高分 | 契约生命周期和评分都存在，但约束会被自动降质，分数不可信；`CN:src/contractnet/core/contract.py:28-89`、`CN:src/contractnet/core/auctioneer.py:33-154` |
| ReActAgent | OpenAI 兼容多轮消息与 function calling，工具结果回填 | 循环结构真实，但 CLI 首次执行有 memory 空对象阻断；`CN:src/contractnet/core/react_agent.py:42-129,148-190` |
| QualityGate | jsonschema、可选 LLM Judge、同路径 Artifact 检查，前层失败短路 | 三层调用真实，但多处 fail-open，不能作为 Stratix 放行门；`CN:src/contractnet/core/quality_gate.py:54-153,186-227` |
| ConflictResolver | 文件路径、依赖违规、部分运行态环检测；修改 DAG 状态/依赖 | interface/semantic 只定义入口，没有检测或实际比较；`CN:src/contractnet/core/conflict_resolver.py:49-96,202-253` |
| AgentMemory | 每 Agent 内存执行日志、模板和失败提示 | 数据类存在，但生产学习闭环断线，无持久化、来源和过期；`CN:src/contractnet/memory/agent_memory.py:30-154` |
| StateStore | SQLite Artifact/Contract/DAG 表，Redis 失败降级内存热层 | Artifact 保存有接线；DAG/Contract 保存无接线，trace/bid/quality 冷存储只有注释声称；`CN:src/contractnet/memory/state_store.py:85-115,170-209` |
| Tracer / Dashboard | 自研内存 Span/Trace；DOT 与文本渲染；Streamlit 页面 | 不是已接线的 OpenTelemetry；Dashboard 五页均为占位提示；`CN:src/contractnet/observability/tracer.py:18-146`、`CN:src/contractnet/observability/dashboard.py:116-153` |
| Eval | 两套 Benchmark 定义、运行 Orchestrator、汇总少数字段 | 不检查预期 Artifact 和 success criteria，只信 `result.success`；`CN:eval/runner.py:47-80,94-110,204-209` |

### 2.3 状态机不是 README 所列九态都已生产使用

`TaskStatus` 确实声明九态（`CN:src/contractnet/core/types.py:24-33`），但 Orchestrator 实际只写入 `ASSIGNED`、`DONE`、`FAILED`、`PENDING`、`REPLANNED`、`IMPOSSIBLE`；没有生产写入 `AUCTIONING`、`RUNNING`、`REVIEWING`。Contract 成功后也没有调用 `ContractManager.close`，所以 `AWARDED` 不会随正常完成转 `CLOSED`（`CN:src/contractnet/core/orchestrator.py:138-200,279-300`；`CN:src/contractnet/core/contract.py:100-121`）。

这直接削弱依赖违规和死锁检测，因为两者主要扫描 `RUNNING/REVIEWING` 或 `RUNNING/AUCTIONING/ASSIGNED` 状态（`CN:src/contractnet/core/conflict_resolver.py:128-170`）。

---

## 3. 核心机制源码审查

### 3.1 Planner 与 DAG：有分解形状，没有可靠拓扑合同

1. LLM 输出只经 `json.loads` 和很浅的列表检查；依赖校验只删越界/自依赖，**不禁止后向依赖和环**（`CN:src/contractnet/core/planner.py:161-176,194-210`）。README prompt 中“dependencies reference earlier tasks”只是提示词，不是机制强制。
2. `get_ready_tasks` 对不存在的依赖 id 直接忽略，因为 `all(...)` 的生成器带 `if dep in self.tasks`；缺依赖会被当成已满足（`CN:src/contractnet/core/types.py:193-206`）。
3. 死锁检测不扫描两个 `PENDING` 任务组成的环，而 LLM 计划正好可以产生这种环；Orchestrator 在无 ready 且无 conflict 时直接 break，最终失败而不是修复（`CN:src/contractnet/core/orchestrator.py:125-136`；`CN:src/contractnet/core/conflict_resolver.py:128-154`）。
4. `Planner.get_dag()` 永远返回新空 DAG，并不返回当前计划（`CN:src/contractnet/core/planner.py:153-155`）。
5. Task 的 `output_artifact_id` 从未由执行链回写，依赖任务也没有自动获得上游 Artifact id；`input_artifacts` 基本停留于模型字段和 prompt 拼接（`CN:src/contractnet/core/types.py:36-49`、`CN:src/contractnet/core/react_agent.py:179-180`）。

**融合判断：**不移植。Stratix 的 `validateMissionDecomposition` 已强制 2–6 个子任务、完整四段 brief、稳定 key、未知/重复/自依赖与环检测，并以结构化 issues 整体拒绝；物化也有父终态、重复拆解和 id 映射检查（`SX:packages/task-engine/src/decomposition.ts:116-193,249-330`）。这是比 ContractNet 更合适的既有主干。

### 3.2 能力、成本、置信度公式及可操纵性

#### 公式真值

```text
capability = 0.6 × type_match + 0.4 × required_tool_coverage

confidence = 0.4 × capability + 0.6 × dynamic
dynamic = 0.5 × success_rate + 0.5 × avg_quality
          若无历史则 dynamic = 0.5

score = 0.3 × capability
      + 0.2 × 1 / (1 + estimated_cost / 1000)
      + 0.3 × confidence
      + 0.2 × history
      其中 history = confidence
```

因此实际等价于 `0.3 × capability + 0.2 × cost_efficiency + 0.5 × confidence`，历史项没有独立数据，而是把 confidence 再算一次。出处：`CN:src/contractnet/core/agent.py:179-227`、`CN:src/contractnet/core/auctioneer.py:96-114`。

#### 为什么分数不能作为 Stratix 路由依据

| 问题 | 源码证据 | 可操纵/失真方式 |
|---|---|---|
| 任务类型靠描述子串，不靠结构化 `task_type` | `CN:src/contractnet/core/agent.py:184-200,243-250` | 描述里出现关键词即可改变 type match；`"*"` 恒为 1 |
| `self_assessed_skills` 完全不参与公式 | 字段在 `CN:src/contractnet/core/agent.py:37-44`，计算在 `179-227` | 看似有能力档案，实际得分不消费其技能声明 |
| 成本是 token 估计，不是真实用量或费用 | `CN:src/contractnet/core/agent.py:220-227` | 默认直接采用合同 `max_tokens`，并非执行测量；低报成本即可提高分 |
| Bid 数值没有范围约束 | `CN:src/contractnet/core/types.py:92-101` | 自定义 Agent 可提交超范围 capability/confidence；负成本可令分数失真，`estimated_cost=-1000` 会除零 |
| `estimated_steps` 不参与仲裁 | `CN:src/contractnet/core/auctioneer.py:96-114` | 工期声明不会影响选择 |
| 历史性能由执行记录自更新，但质量在复核前缺失 | `CN:src/contractnet/core/react_agent.py:114-123`、`CN:src/contractnet/memory/agent_memory.py:104-115` | ReAct 在 QualityGate 前恒写 `success=True` 且不写 quality，失败/返修不会如实进入历史 |
| 并列无稳定、可解释的第二裁决依据 | `CN:src/contractnet/core/auctioneer.py:90-94` | 同分时由输入顺序决定；General 通配符也能与专用 Agent 同分 |

这不是“权重还需调优”的小问题，而是**评分输入没有可信证据边界**。Stratix 的 Adapter Manifest 已把 `verified/documented/unknown/unsupported/blocked` 和证据引用显式建模（`SX:src/app/services/cli-transport/manifest.ts:38-112`），不应退化成自报加权分。

此外，owner 已明确“能力匹配硬门槛是伪需求，人设是倾向而非限制”（`SD:MISSION-GOVERNANCE.md:109-117`）。所以即便修复公式，也不应引入自动拍卖作为派单权；最多让**已验证历史**成为 driver 的辅助证据。

### 3.3 ReAct、LLM 与工具：真实实现和假实现没有清楚分产品边界

#### 真实 LLM 主链的确定性阻断

`BaseAgent.__init__` 把 `self.memory` 置为 `None`（`CN:src/contractnet/core/agent.py:96-100`）。`ReActAgent.execute` 先调用 `_build_initial_messages`，后者无条件执行 `self.memory.get_reference(...)`（`CN:src/contractnet/core/react_agent.py:52-54,148-157`）；而 memory 的惰性初始化发生在执行结束后的 `record_execution`（`CN:src/contractnet/core/agent.py:163-168`；`CN:src/contractnet/core/react_agent.py:114-123`）。

所以按 CLI 当前组装，**第一次真实 ReAct 执行会在首次模型调用前触发 `None.get_reference` 的 AttributeError**。除非外部调用者手工预置 memory，但 CLI/Eval 都没有这样做，也没有任何 ReAct 测试覆盖它。

#### 其他断线

- `max_tokens` 只是 prompt 文本和出价估计，没有作为本轮或累计 LLM 调用的硬上限；真正请求使用 `LLMConfig.max_tokens`，默认每次 2000（`CN:src/contractnet/llm/client.py:39-48,168-179`；`CN:src/contractnet/core/react_agent.py:171-177`）。
- `preferred_model` 没有消费方；所谓 `downgrade_stronger_model` 只写 metadata，没有换模型（`CN:src/contractnet/core/types.py:56-62`、`CN:src/contractnet/core/planner.py:227-239`）。
- LLMClient 对 401/403/404 快失败，但包括 429 在内的其他异常都自行睡眠重试，未采纳 Retry-After，也没有 Stratix 已有的 half-open/配额闸（`CN:src/contractnet/llm/client.py:190-217`）。
- Orchestrator 读取的是 `agent._execution_log`，实际日志在 `agent.memory._execution_log`；因此生产 token 累加通常为 0（`CN:src/contractnet/core/orchestrator.py:256-268`；`CN:src/contractnet/core/agent.py:170-173`）。

#### 假实现不是显式离线模式

CLI 在**任何** LLM 初始化异常时自动注册内联 StubAgent，返回 `Generated output for: ...`；没有 `--offline`、结果模式字段或显著的最终 Stub 标记（`CN:src/contractnet/cli.py:37-53,74-89,117-132`）。EvalRunner 也复制同样的 fallback（`CN:eval/runner.py:147-202`）。Quick Start 则使用另一种 DemoAgent（`CN:examples/quick_start.py:16-26`）。

与此同时，无 Judge 时 Semantic 层自动通过。因此“无 Key 的端到端成功”只可能证明占位编排走过，不证明目标被实现。真实/离线/演示没有与生产结果清楚分离，不能用于 Stratix 的真实验收。

#### ToolSandbox 不是可复用安全边界

- ReAct 每次只构造 `ToolPermission(tool_name=name)`，`allowed_paths` 为空；而空列表在 `_is_path_allowed` 中表示全允许（`CN:src/contractnet/core/react_agent.py:192-205`、`CN:src/contractnet/tools/sandbox.py:230-241`）。
- 文件路径只检查字符串是否含 `..`；没有以 workspace 的解析后真实路径做最终约束，绝对路径与 symlink 都没有被这层封住（`CN:src/contractnet/tools/sandbox.py:94-103,148-168`）。
- `code_run` 只是同用户 subprocess，支持 Python/Bash；没有 OS 沙箱、CPU/内存/网络限制（`CN:src/contractnet/tools/sandbox.py:170-183,243-268`）。
- `http_get` 注释声称 domain whitelist，但实现没有域名白名单（`CN:src/contractnet/tools/sandbox.py:206-216`）。

Stratix 应保留现有受控 Adapter、写范围、worktree、进程边界，不能将该模块称为“沙箱”后接入生产。

### 3.4 Schema → LLM Judge → 冲突影响：有调用，但不可信

| 层 | 真实接线 | 关键缺陷 |
|---|---|---|
| Schema | JSON 内容会调用 `jsonschema.validate`（`CN:src/contractnet/core/quality_gate.py:80-103`） | ContractManager 永远把 schema 设为 `{"type":"string"}`（`CN:src/contractnet/core/contract.py:71-83`）；普通文本不校验；**以 `{`/`[` 开头但 JSON 损坏也被 JSONDecodeError 分支放行**（`CN:src/contractnet/core/quality_gate.py:85-96`） |
| Semantic | 有 judge 时真实调用 `.complete`，按 score 与 threshold 比较（`CN:src/contractnet/core/quality_gate.py:105-146`） | 无 judge 自动 pass；调用异常自动 pass；解析失败给 `satisfied=True, score=0.8`；`satisfied` 字段本身不参与判定；只看前 2000 字（`113-153,155-184`） |
| Impact | 有 StateStore 时查询同路径、不同 task 的 Artifact（`186-212`） | 只查文件路径；ReAct 返回 Artifact 时不填 `file_path`（`CN:src/contractnet/core/react_agent.py:125-129`），所以真实工具写文件不会自然进入该检查 |

前层失败短路是真实实现（`CN:src/contractnet/core/quality_gate.py:62-78`），但整体仍 fail-open。CLI 还把同一个 LLMClient 同时注入执行 Agent 和 Judge，并未落实 docstring 所说“使用不同模型避免偏差”（`CN:src/contractnet/cli.py:46-73`；对照 `CN:src/contractnet/core/quality_gate.py:43-52`）。

**裁决：**不能把这层包装成 Stratix 的 G2/G3。Stratix 的 G2 有真实命令退出码、base/head/diff 和写范围审计（`SX:src/app/services/task-delivery-node.ts:119-211`），G3 reviewer 收到真实 diff/verification 且严格 JSON 拒绝坏输出（`SX:src/app/services/eval-optimize-agent.ts:68-90,229-261`）。LLM 意见只能是证据之一，真实验证不能因 Judge 不可用而跳过。

### 3.5 动态重规划与“约束放宽”：既降质，又大多不生效

这里有两条不同路径，不能混写：

1. **Auctioneer 无 Bid 时真的自动放宽**：token、steps、deadline 乘 1.5，质量阈值乘 0.9，最低仍可到 0.5，没有审批（`CN:src/contractnet/core/auctioneer.py:57-78,144-154`）。这直接违反 Stratix“绝不为过关放宽门禁/验收标准”的红线（`SD:WEAK-MODEL-EVAL.md:36-40,56-63`）。
2. 这种放宽对“无 Bid”通常**不能吸引新 Bid**：无 Bid 来自缺 required tools 或 capability < 0.3，而放宽不改 required tools、type match 或 tool coverage（`CN:src/contractnet/core/agent.py:118-150`；`CN:src/contractnet/core/auctioneer.py:144-150`）。它主要改变预算与后续质量门，而非解决无人可接。

Planner 虽声明更强模型、细分、加依赖、放宽、重试等策略（`CN:src/contractnet/core/planner.py:32-37,227-239`），Orchestrator 却在每次失败时先自行增加 `retry_count` 并重置原任务；只有达到上限才调用 `planner.replan`，此时必走固定 Part 1/2 细分。也就是说，基于 schema/semantic/timeout 的策略选择在生产主循环不可达（`CN:src/contractnet/core/orchestrator.py:284-300`；`CN:src/contractnet/core/planner.py:103-145`）。

重规划还有两个终态问题：

- 原任务被置为 `REPLANNED`，但 `TaskDAG.all_done()` 的终态集合不含它（`CN:src/contractnet/core/types.py:208-211`；`CN:src/contractnet/core/orchestrator.py:294-300`）。即使新子任务全 DONE，父 DAG 仍不能自然 all_done。
- 原任务的后继仍依赖旧 task id，新子任务 DONE 不会把旧任务变成 DONE，后继可能永久 blocked。

**融合判断：**不采用自动放宽，也不移植该重规划。Stratix 现有 eval loop 已采用“真实验证 + 独立 reviewer + 最大轮次 + 共享 deadline/budget + 同 worktree 返修 + 当前 driver 决策”的受控路径（`SX:src/app/services/eval-optimize-loop.ts:1-21,959-1040`）。

### 3.6 冲突检测/消解：不会自动改代码，但会无证据改 DAG

对重点问题给出精确回答：**ConflictResolver 本身没有文件写、patch 或代码执行路径，因此不存在“冲突消解器无证据自动改代码”的实现。**它会无额外证据自动修改 DAG：

- 文件冲突：给后一任务追加依赖，但不重跑、不选择 Artifact（`CN:src/contractnet/core/conflict_resolver.py:202-213`）。
- 依赖违规：把涉及的task状态改回 PENDING（`229-238`）。
- 死锁：按 retry_count 选一个任务直接 FAILED（`240-253`）。

同时：

- `detect()` 只接文件、死锁、依赖违规三类（`CN:src/contractnet/core/conflict_resolver.py:49-72`）。
- Interface mismatch 和 semantic contradiction 没有检测器；对应 resolve 方法只返回策略文字，既不改任务，也不调用 Judge 或比较 Artifact（`215-227`）。
- 虽然构造器接受 `quality_gate`，方法中没有使用它；CLI 也只构造空 `ConflictResolver()`（`45-47`；`CN:src/contractnet/cli.py:55-63`）。
- ReActArtifact 没有 file_path，使生产文件冲突检测进一步失去输入。

所以“五种检测 + 五种消解”是枚举与声明数量，不是五种已闭环能力。Stratix 不需要借这套事后状态突变；现有独立 worktree、G2 diff/writeScope 和串行集成更接近真实冲突边界。

### 3.7 Agent 记忆：隔离、来源、过期均不足，生产学习未闭环

**已有的真实结构：**每个 AgentMemory 有独立 `_execution_log`、`_failure_patterns`、`_success_templates`；按 task_type 选一个最高分模板，并取最多两条失败提示注入后续 system prompt（`CN:src/contractnet/memory/agent_memory.py:44-98`；`CN:src/contractnet/core/react_agent.py:154-170`）。这说明“按类型沉淀正/负经验”的语义确实存在。

**但闭环和治理不成立：**

1. 全为进程内存，没有持久化、TTL、expiresAt、失效或版本字段。
2. 模板只保存 description、steps_taken、quality_score，没有原始结果、diff、验证报告或 Artifact 引用；失败提示只是截断 feedback（`CN:src/contractnet/core/agent.py:68-79`、`CN:src/contractnet/memory/agent_memory.py:117-152`）。来源不可复核。
3. `get_reference(task_type, description)` 实际不使用 description 做相似度，所谓 similar task 只是同 task_type（`60-87`）。
4. ReAct 在质量复核前恒记 `success=True`，且没有 quality_score；正常生产路径不会得到高质量模板，质量失败也不会转为失败模式（`CN:src/contractnet/core/react_agent.py:114-123`）。
5. 更严重的是首次执行先读尚未初始化的 memory，见 §3.3。
6. AgentMemory 实例虽按 Agent 分开，`ALL_PROFILES` 却是模块级共享可变 Profile；历史性能写回 Profile，跨 Orchestrator/Eval 复用同一对象，破坏“每运行独立历史”的隔离（`CN:src/contractnet/tools/builtins.py:125-180`；`CN:src/contractnet/memory/agent_memory.py:104-115`）。
7. 原始 failure feedback 被拼进 system 层，没有可信来源、内容分级或注入隔离。

**值得借的仅是“正/负经验分型 + 有界注入”语义，不是实现。** Stratix 若做，应由 G2/G3 结果派生证据，默认只供 driver 路由参考；跨任务仍开新会话，不把这变成原始上下文长期污染通道（`SD:MISSION-GOVERNANCE.md:127-136`）。

### 3.8 StateStore、trace/replay 与 Dashboard：名称多于生产事实

- Orchestrator 只调用 `save_artifact`，从未调用 `save_dag` 或 `save_contract`（`CN:src/contractnet/core/orchestrator.py:176-188`；存储方法见 `CN:src/contractnet/memory/state_store.py:170-209`）。
- `dag`、`replay`、`eval` 都另建 `StateStore()`，默认是 `:memory:`，没有使用 `run --db` 的路径；`goal_id` 参数在 replay/eval 中也不参与查询（`CN:src/contractnet/cli.py:100-117,145-159,197-205,238-249`）。因此这些命令在当前接线中无法读取上一次 CLI 进程的 DAG。
- `status` 和 `conflicts` 同样新建空 Orchestrator，只能看到新实例状态（`CN:src/contractnet/cli.py:135-143,184-194`）。
- StateStore docstring 声称 cold layer 有 trace、bid history、quality records，但实际 schema 只有 artifacts/contracts/dag_snapshot 三表（`CN:src/contractnet/memory/state_store.py:1-5,85-115`）。
- Tracer 是自研 dataclass + dict，未使用 OpenTelemetry API，且只存内存；replay 实际只显示 DAG 与 Artifact，不重放 Span 或工具事件（`CN:src/contractnet/observability/tracer.py:18-59,76-146`；`CN:src/contractnet/cli.py:212-235`）。
- Streamlit 各页面只显示“提交后会出现”等静态提示，没有连接 StateStore/Tracer（`CN:src/contractnet/observability/dashboard.py:128-153`）。

Stratix 已有结果信封，包含 workspace、changes、verification、writeScope、G2、artifacts、dependencies 和 evaluation（`SX:src/app/services/task-result-node.ts:311-354`），还有 sessionLogPath、WIP/rescue 证据（`SX:src/app/services/task-result-node.ts:134-183`）。不能为了“trace/replay”名称再建一套结果真相。

---

## 4. “43 tests”与“end-to-end usable”逐项核验

### 4.1 43 个测试函数：数量吻合，覆盖很窄

静态 AST 结果如下；没有参数化装饰器扩展，也没有运行动态导入。

| 文件 | 函数数 | 实际覆盖 |
|---|---:|---|
| `tests/core/test_types.py` | 11 | 默认值、DAG ready/all_done/merge、Contract/Bid/Artifact 形状 |
| `tests/core/test_contract.py` | 6 | 创建、类型默认工具、award/cancel、active 查询 |
| `tests/core/test_planner.py` | 6 | 规则 fallback、依赖/类型存在、固定 replan、增量加任务 |
| `tests/core/test_auctioneer.py` | 5 | 单/多 Bid、无工具无 Bid、分数范围、no-bid 终态 |
| `tests/core/test_quality_gate.py` | 5 | 普通文本/缺字段 Schema、短路、无 Judge 放行、手工 file_path 冲突 |
| `tests/core/test_conflict_resolver.py` | 6 | 空检测、手工构造的文件/死锁/依赖消解与 history |
| `tests/core/test_orchestrator.py` | 4 | 两次 Stub 跑目标、status/register、metrics 字段 |
| **合计** | **43** | 全部集中在 7 个 core 测试文件 |

因此 **43 的数量声明成立，43 passed 未验证**。`tests/memory/`、`tests/observability/`、`tests/tools/` 只有空的 `__init__.py`；没有 LLMClient、ReActAgent、CLI、StateStore、Tracer、Dashboard、EvalRunner 或 examples 测试。

测试强度也不能由数量替代：

- `test_multiple_bids_best_wins` 只断言有 Bid，不断言“best”是谁（`CN:tests/core/test_auctioneer.py:43-52`）。
- `test_relax_constraints_on_no_bid` 读取了 original_max_tokens 却不断言约束变化，更不检查质量阈值被降低（`67-76`）。
- 两个 Orchestrator run 测试只检查 artifacts 数量和 metrics 字段，不断言 `result.success`、真实文件、依赖顺序、token 或验收内容（`CN:tests/core/test_orchestrator.py:26-31,46-53`）。
- Quality 测试把“无 Judge 自动通过”当成预期，不是 fail-closed 反例（`CN:tests/core/test_quality_gate.py:42-47`）。
- 冲突测试大量手工构造 RUNNING 状态和 Conflict，没有证明 Orchestrator 能产生这些状态或检测 interface/semantic（例如 `CN:tests/core/test_conflict_resolver.py:32-52`）。

### 4.2 End-to-end 声明逐项裁决

| 声明/链路 | 静态源码裁决 | 证据 |
|---|---|---|
| 目标 → 分解 → DAG | **部分存在** | 固定 fallback 与 LLM JSON 数组存在；拓扑/缺依赖不可靠，见 §3.1 |
| DAG → 契约 → 竞标 → 多 Agent | **形状存在** | 调用真实，但分数证据弱，运行状态不完整，见 §2.3、§3.2 |
| ReAct + 工具真实完成目标 | **当前 CLI 主链有确定阻断** | 首次 memory 空调用；沙箱也不能证明目标质量，见 §3.3 |
| 无 Key 可端到端运行 | **只能算占位演示，不能算真实任务交付** | 自动 Stub + 无 Judge 放行，见 §3.3 |
| Schema → Semantic → Impact | **调用已接，门禁语义不合格** | 默认 schema 空泛、坏 JSON/无 Judge/异常可放行、Impact 缺 file_path，见 §3.4 |
| 失败重试/动态重规划 | **有代码但未闭环** | 策略生产不可达、REPLANNED 非终态、后继依赖断线，见 §3.5 |
| 五类冲突检测与消解 | **仅三类有部分检测；另两类是空策略壳** | 见 §3.6 |
| 跨任务经验复用 | **数据结构存在，生产学习未闭环** | 首次读崩溃、质量前记成功、无持久/来源/TTL，见 §3.7 |
| Trace + 回放 + Dashboard | **未接生产；回放不是 trace replay** | 见 §3.8 |
| Token 统计 | **接线对象错误，通常恒 0** | `CN:src/contractnet/core/orchestrator.py:264-268` |
| 5 个标准 benchmark | **另一文件有 5 个定义，但 demo 实际 runner 只跑自己的 3 个** | `CN:eval/benchmarks/__init__.py:24-89`；`CN:eval/runner.py:47-80,138-145` |
| Benchmark 自动验收 | **未实现** | `_check_criteria` 只查 `result.success`，明确不检查 Artifact（`CN:eval/runner.py:204-209`） |

**最终裁决：owner 截图与 README 相符只能证明“声明一致”，不能证明运行事实。固定源码不仅缺运行证据，还含有与 end-to-end usable 直接相矛盾的生产阻断。**本报告不将 43 个单测数量换算成可用性，也不将 Stub 成功换算成真实完成。

---

## 5. Stratix 已有 / 部分有 / 真实缺口

### 5.1 已有，不得重新包装成新需求

| 能力 | 当前 Stratix 证据 | 对 ContractNet 的裁决 |
|---|---|---|
| 成熟 Harness 上的组织治理层 | `SD:POSITIONING.md:1-26`；七家 Adapter 的证据能力模型在 `SX:src/app/services/cli-transport/manifest.ts:1-25,38-112` | 不引入 Python ReAct/LLMClient/ToolSandbox，不重建 Harness |
| 结构化拆解、DAG、防环、原子物化 | `SX:packages/task-engine/src/decomposition.ts:116-193,249-330` | ContractNet Planner 更弱，不替换 |
| 优先级、依赖、WIP ready queue | `SX:packages/task-engine/src/mission-queue.ts:29-67` | 不需要 Auctioneer 来得到调度 |
| 合同与 G2 写范围/真实验证 | `SX:packages/task-engine/src/types.ts:68-99`、`SX:packages/task-engine/src/delivery-gates.ts:51-108`；生产执行见 `SX:src/app/services/task-delivery-node.ts:97-211` | 不采用可自动降质的 Contract/QualityGate |
| G3 独立复核与受控返修 | `SX:src/app/services/eval-optimize-agent.ts:68-90,229-261`；`eval-optimize-loop.ts:1-21` | 不以 LLM Judge 分数替代真实 diff/测试 |
| 单 driver、预算/轮次/合并确认 | `SX:src/app/services/task-driver.ts:94-123`；`eval-optimize-loop.ts:959-1040` | 不把 Auctioneer winner 当授权，不允许自循环自行放宽 |
| worktree、WIP、rescue、结果信封 | `SX:src/app/services/task-result-node.ts:134-183,311-354` | 不引入 StateStore/Artifact 作为第二真相 |
| 总/idle/output 限制与 TERM→KILL | `SX:src/app/services/cli-transport/runtime.ts:142-239,340-394` | 不采用 future timeout 后原线程仍运行的 Orchestrator 模型 |
| PID namespace 与进程树治理 | `SX:src/app/services/cli-transport/node-process.ts:31-46,154-195` | 不把 subprocess 当隔离 |
| 429 half-open 与 5h 配额窗口 | `SX:src/app/services/task-service.ts:461-493,505-658` | 不复制 LLMClient 的盲目重试 |
| 审批 continuation 跨重启 | 版本化记录见 `SX:src/app/services/task-continuation-store.ts:31-93`；挂起同步落盘与水合见 `SX:src/app/services/task-service.ts:1424-1548` | **已存在，不列 P0** |
| eval loop 启动中断对账 | `SX:src/stratix-gateway/service/boot.ts:589-611`，明确不自动重放 | **已存在，不列 P0** |
| reviewer/driver 回执 repair-only | `SX:src/app/services/eval-optimize-agent.ts:93-110,156-177,330-360`；上限见 `SX:src/app/services/eval-optimize-loop.ts:24-30` | **已存在，不列新缺口** |
| 发布后核实 | `SX:src/stratix-gateway/service/post-release-verification.ts:177-220` | 不沿用 USER-RESEARCH 早期“止步合并前”的旧状态 |
| 六组 Harness 对照 | `SX:reports/model-eval/task-218/verdict.md:1-54` | 不重复建设 Harness 或另起同类六组实验 |

**快照纪律：**旧评审中的缺口描述不能覆盖当前源码。本次已直接读到 task_249/250/251 对应实现，因此不会再把 continuation、启动 reconcile、回执修复列为待办。

### 5.2 部分有与真实缺口

| 子能力 | 已有部分 | 真实缺口 | 优先级 |
|---|---|---|---|
| 真实用量与成本账 | 有 outputEvents/costUnits 预算形状；六组实验人工归档 token、quota、自报 USD，并区分口径 | 生产 `runAgent` 只数事件且把 `costUnits` 固定为 0（`SX:src/app/services/eval-optimize-agent.ts:267-309`）；缺统一、可缺失、可幂等归档的 attempt usage | **P1，沿用既有缺口，不重复造系统** |
| 角色领域能力路由 | Manifest 有 Adapter 协议能力证据；`AgentCapabilityRepository` 有 zone/capability/level/currentLoad 和按负载/等级排序（`SX:src/stratix-database/AgentCapabilityRepository.ts:7-17,96-128,178-200`）；USER-RESEARCH 已提出能力路由 | 未见把已验证 task 结果派生为带 model/adapter/来源/有效期的角色领域证据；手写 level 不能证明实际表现 | **P2，并入既有能力路由项** |
| 经验上下文 | 同任务返修续 session、跨任务新 session；父/兄弟/合同结构化摘要与只读展开口已有设计 | 只有在确有路由/复盘需求时补“已验证正/负证据”视图；**没有证据支持建设通用自动记忆系统** | P2 可选项，不提前扩 scope |

### 5.3 不是 Stratix 缺口的项目

- “没有三层质量门”：不成立。严格结构校验、G2 真实验证、G3 独立复核已更符合 Stratix 目标；ContractNet 的 fail-open Judge 不是缺失能力。
- “没有动态重规划”：不成立。受控返修与 driver continuation 已存在；不能为了对应名词引入低质量自动细分。
- “没有冲突消解”：不能这样泛化。worktree、G2 diff/writeScope 与串行集成已有；ContractNet 的 interface/semantic 也没实现，不能拿空壳反推 Stratix 缺口。
- “没有 trace/replay”：不成立。结果、审计、session log 和现场保存已有；ContractNet 自身 Tracer 未接线，不提供可移植增量。
- “没有 benchmark”：不成立。弱模型固定基准和六组 Harness 对照已有；ContractNet eval 不检查成功条件，不应引入。
- “没有自动放宽/自动拍卖”：这是有意的治理选择，不是缺陷。

---

## 6. 融合分组：接口、成本与风险

成本是静态工程粗估，不是排期承诺；均假设用 TypeScript 在现有组合根和测试体系内实现，不引入 Python 运行时。

### 6.1 可直接融入

**无。**原因不是单纯语言不同，而是：许可正文缺失、核心实现有断线、Stratix 同域能力多数更强。即便后续补齐 MIT，当前也没有值得原样复制的核心模块。

### 6.2 需适配：仅两项有真实增量

| 机制 | Stratix 落点与最小接口 | 粗略成本 | 风险与控制 |
|---|---|---|---|
| 真实 usage/cost 证据 | 扩展现有 TransportEvent/Adapter 的可选 usage；attempt 记录 `{inputTokens?,outputTokens?,cachedTokens?,costUnits?,currency?,basis,model,adapter,evidenceRef}`；结果仍投影到现有 TaskResult/audit | 4–8 天，按 Adapter 分批 | session 累计值必须做 baseline delta；未知保持 null，不写 0；New API quota、token、USD 不混算；重放不重复计费 |
| 已验证角色正/负证据 | 新增纯 TS 投影，例如 `RoleOutcomeEvidence {characterId,domain,model,adapter,outcome,resultRef,observedAt,expiresAt}`；来源只指现有 G2/G3/result；driver 查询，不设自动 award | 3–5 天，含迁移与回归 | 只有真实验证结果可入；按角色/模型/Harness/项目隔离；过期/未知不当 0；不注入原始 CoT，不跨任务续 session；这只是路由证据，不是权限 |

ContractNet 对这两项只提供反例和有限语义启发；实际实现应读 Stratix 现有 Adapter fixture、结果信封和验收记录，而不是调用 ContractNet LLMClient 或 AgentMemory。

### 6.3 不采用

| ContractNet 模块/机制 | 裁决 | 避免的成本与风险 |
|---|---|---|
| 整体 Python 包、CLI、Orchestrator | 不采用 | 避免第二任务状态真相、双语言运行时、第二套进程/恢复/权限治理 |
| Planner + TaskDAG | 不采用 | 避免缺依赖放行、PENDING 环漏检、REPLANNED 非终态和后继断链 |
| ContractManager + Auctioneer | 不采用 | 避免自报分数操纵、同分顺序中奖、无 Bid 自动降质和派单权绕过 driver |
| ReActAgent + LLMClient | 不采用 | 避免首次 memory 阻断、token 假账、盲重试和重建成熟 Harness |
| ToolSandbox | 不采用 | 避免把同用户 subprocess、空路径限制和无域名白名单误当安全隔离 |
| QualityGate | 不采用其放行语义 | 避免坏 JSON、无 Judge、调用异常、解析失败被自动放过 |
| ConflictResolver | 不采用 | 避免无证据改 DAG/强制失败；其 interface/semantic 本来也是空实现 |
| AgentMemory 原始实现 | 不采用；只借正/负证据语义 | 避免内存泄漏到共享 Profile、无来源/TTL、未验证成功和 prompt 污染 |
| StateStore + Tracer + Dashboard | 不采用 | 避免第二结果库、伪 OTel、静态 Dashboard 和不可达 replay |
| EvalRunner/Benchmark 体系 | 不采用 | 避免只信 result.success、3/5 benchmark 分叉及与既有六组实验重复 |
| 云端多机、新 Harness、新 A2A/事件骨干 | 明确不建议 | 当前没有证据表明这些是融合 ContractNet 的必要条件 |

---

## 7. 只对真实缺口排期与可执行验收

### P0：无新增

ContractNet 的严重问题导致“不融入”，不是要求 Stratix 重写已有主干。审批 continuation、eval 启动对账、回执 repair、进程治理、429/5h 配额和 G1/G2 等不再开新 P0。

### P1：真实、可缺失、可重启的 attempt 用量账

**范围：**只改现有 Adapter/Transport、eval attempt 计量和 task/result/audit 投影；不引入 ContractNet LLMClient，不新建费用中心。

**验收：**

1. 每家支持的 Adapter 用固定真实 fixture 解析 usage；不支持的字段为 null/缺省，绝不写 0，也不把 outputEvents 当 token。
2. Claude/Codex 等若返回 session 累计值，保存 attempt 启动 baseline，只计 delta；无 baseline、累计倒退或口径不明时该字段为 unknown。
3. implementation、reviewer、repair-only、driver confirmation 凡有真实 usage 都归到原 task/loop；本地 verification 没有模型用量时保持缺省；同一结果重放不重复累计。
4. 所有阶段共享既有 deadline/budget；`maxCostUnits` 只有在同口径真实成本单位存在时才作硬门，未知成本不得被解释为“成本为 0”。
5. 结果视图记录 model、adapter、evidenceRef 与 `reported/estimated/unknown`；New API quota、订阅自报 USD 和 token 分列，不汇总成伪统一成本榜。
6. 现有六组 Harness 原始归档可作 fixture/对账输入，但不重跑、不替换既有实验。

### P2：把“经验”降为带来源、有效期的角色路由证据

**范围：**并入 USER-RESEARCH 既有“角色能力标签与按能力路由”，不是另建 AgentMemory 产品，不开放自动拍卖。

**验收：**

1. 正面证据只能来自同一结果信封下 G2 通过且独立 G3 pass；验证失败/越界可形成负面证据。实现者自报完成、Judge 单独高分、手写 self-assessed skill 均不能生成已验证证据。
2. 每条证据可从 resultRef 回到 task、base/head diff、验证日志、reviewer 结论，并含 characterId、domain、model、adapter、observedAt、expiresAt；重放同一结果幂等。
3. 不同模型、Harness、项目或角色默认不合并；无数据/已过期显示 unknown，不当作 0 分或永久能力标签。
4. driver 可看到正/负证据和出处并作最终选择；系统不依据加权分自动绕过 G1、WIP、预算、权限或当前 driver。
5. 默认只注入有界结构化摘要，不注入原始思维链；跨任务仍新 session。任何证据都不能触发质量阈值、写范围或权限的自动放宽。
6. 用故意伪造的自报成功、过期记录、跨模型记录、重复回执做负向测试，必须全部拒绝或隔离。

若当前版本不启动能力路由，本 P2 可保持未启动；不应为了“吸收竞品”提前建设。

---

## 8. 明确裁决：一个值得借，一个不应照搬

### 8.1 值得借：正/负经验分型，但必须改成可验证证据

ContractNet 将 SuccessTemplate 与 FailurePattern 分开，并在后续上下文中只选一个模板和最多两条失败提示（`CN:src/contractnet/memory/agent_memory.py:60-87,117-154`）。这个“小而有界的正/负经验视图”比无限拼接历史更符合 Stratix 的渐进披露原则。

可借的是语义，不是其质量闭环：Stratix 应把来源换成 G2/G3 已验证结果，补 resultRef、model/adapter、隔离和 expiresAt，并只供 driver 路由/复盘。上游当前“复核前恒成功、无质量分、无持久来源”的实现本身不能照搬。

### 8.2 不应照搬：无人 Bid 就自动降低质量阈值

`Auctioneer._relax_constraints` 会无审批把 `quality_threshold *= 0.9`，最低可降到 0.5（`CN:src/contractnet/core/auctioneer.py:144-154`）。这既没有解决缺工具/低 capability 的无 Bid 根因，又直接破坏弱模型实验的可比性和 Stratix 的门禁红线。

Stratix 应坚持：预算或轮次不足由当前活跃 driver 显式决策，**验收标准与权限不随失败自动降低**；QualityGate 的无 Judge/异常/坏 JSON 自动通过也同样不应复制。

---

## 9. 未验证项与边界

1. 本次没有安装依赖、运行 pytest、执行 ContractNet、启动 Redis/Dashboard、调用真实模型或执行其文件/命令/HTTP 工具；“43 passed”、性能、模型兼容性和实际 Artifact 质量均未复现。
2. 43 是固定源码的静态函数计数，不是 pytest collection 结果；若环境缺依赖或测试本身失败，本报告不预先宣称其通过。
3. 对真实 ReAct 首次执行失败的判断是确定性的静态对象生命周期推导；未通过真实运行复现，也未评估外部手工初始化 memory 的非 CLI 用法。
4. 没有核验上游其他分支、后续提交、GitHub 设置或外部发布物；LICENSE 结论仅限固定提交树，未联系上游补许可。
5. 本报告不是渗透测试、供应链审计或法律意见；ToolSandbox 所列问题足以作出“不采用”判断，但不声称穷举所有攻击面。
6. Stratix 对照以 `3eed68cff85548b835c79fcc20caea0b77e48769` 当前源码为准；本次没有运行 Stratix 测试。其既有未跟踪 `.github/`、`.stratix/`、`scripts/__pycache__/` 与本评审无关，未修改。
7. 工期、接口和 P1/P2 均为融合建议，不表示功能已实现或已获排期；没有建议云端多机、新 Harness 或新的外部写流程。
