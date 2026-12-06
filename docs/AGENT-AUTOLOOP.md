# agent-autoloop 模块设计、源码证据与 Stratix 融合评审

> 评审日期：2026-12-06
>
> 上游：<https://github.com/KKKKhazix/agent-autoloop>
>
> 固定提交：`56400e60cc8bc76b145eea35957654b48100ed9d`（本地 `HEAD` 已逐字核对）
>
> 本地只读对象：`/tmp/agent-autoloop-20261206`
>
> Stratix 对照快照：`/home/hotjp/Work/stratix-autopilot` @ `1613f6b53270eed7602305ed292a87672a4d1660`
>
> 性质：**静态源码评审与融合设计**，不是 README 摘要，不是运行验收报告，也不是安全审计。

## 0. 结论

agent-autoloop 的核心不是“又一个 Agent Harness”，而是一个**以事件为输入、以持久事项为状态、以单轮进程为执行单位的自动化中台**。它最有价值的部分是：

1. 把“事项”与“一轮执行”分开：提问或定时复查时进程退出，回答/到期后开新一轮并尽量续原会话。
2. 事件、领取、回执、回答、复查、重试和投递均有明确的持久状态与幂等边界。
3. worker 在慢操作前落盘，Agent 进程脱离 worker 存活；worker 重启后能继续盯原进程、补交结果。
4. 用同一个确定性 kernel 做生产决策、随机故障模拟和有界穷举，再另用真实 HTTP/进程测试覆盖外壳。
5. `delivery` 是复用上述队列的普通 Agent 插件，不是内核里的第二套交付系统。

对 Stratix 的正确融合方向是：**保留现有 Harness Adapter、worktree、G1/G2、结果信封、单 driver、自循环与治理门，只补持久续办、限定的恢复、结构化输出修复和真实用量账。**不引入第二个中台、第二套 `/v1` 协议、第二个 worker 监督层或整套 GitHub 标签交付系统。

本评审确认的真实缺口只有：

- **P0**：`awaiting_approval` 的续发上下文仍是内存态；运行中的 eval loop 在 service 重启后没有启动对账/续办入口。
- **P1**：reviewer/副驾结构化输出损坏时没有“只重写回执、不重做业务”的受控修复；任务主链没有采集并持久化真实 token/cost，自循环生产适配器甚至把 `costUnits` 固定为 0。
- **P2**：没有上游 `later` 那种可去重、可取消、跨重启的事项级复查；只有确有持续跟进需求时才应建设，不能借此新建通用调度平台。

普通任务刷新/重启恢复、孤儿对账、PID namespace、进程回收、idle/output 预算、429 half-open 熔断、发布后核实和六组 Harness 对照均已存在，不列为新缺口。

---

## 1. 证据口径、许可证与融合边界

### 1.1 证据口径

下文路径缩写：

- `AA:` = `/tmp/agent-autoloop-20261206/`，行号均属于上述固定提交。
- `SX:` = `/home/hotjp/Work/stratix-autopilot/`，行号均属于上述 Stratix 快照。

“已证实”只表示读到了实现或测试源码；不表示本次重新运行成功。上游文档中的性能数字和真机接入结果均作为**上游声明**单独标注。

### 1.2 LICENSE

上游是 MIT，版权人为“数字生命卡兹克”，允许使用、复制、修改、合并、发布、再许可和销售；条件是复制或实质部分中保留版权与许可声明，软件按原样提供、无担保（`AA:LICENSE:1-21`）。因此：

- 可以移植纯函数、状态语义和测试思路，也可复制源码片段。
- 复制实质源码到 Stratix 时必须保留上游版权和 MIT 许可文本；只在文档里写“参考了项目”不能替代源码中的许可义务。
- MIT 不等于安全背书，也不覆盖 Claude/Codex/DSH/ZCode、飞书、GitHub 等外部服务的条款和凭据授权。

### 1.3 SECURITY 给出的真实边界

- 默认仅本机监听，对外需 HTTPS 反向代理；文件权限不隔离同一系统账号内的进程（`AA:SECURITY.md:11-12`）。
- `askFirst` 只是提示词要求，真正有效的是 `access` 与 Agent 自己的沙箱；`command` 不限制任意程序权限，`read` 也不保证读不到密钥（`AA:SECURITY.md:13-15`）。
- 第三方插件是安装者信任的本地代码；`add` 只克隆，但随后加载入口就会执行插件（`AA:SECURITY.md:20-24`；加载优先级见 `AA:host/plugins.ts:7-12`）。
- ACP 权限桥只处理 Agent 主动发起的权限请求，不能阻止 Agent 不询问就执行（`AA:SECURITY.md:24`）。
- 卡片链接是“持有即授权”，Webhook 发送成功但送达报告丢失可能重复；飞书应用只能有一个卡片事件监听（`AA:SECURITY.md:30-32`）。
- 强杀/模拟不等于整机断电恢复证明或完整安全审计（`AA:SECURITY.md:42-46`）。

这些边界直接决定后文哪些机制可借、哪些绝不能当作 Stratix 的治理强制力。

---

## 2. 模块图与端到端调用链

### 2.1 模块图

```text
GitHub/GitLab Webhook ─┐
业务 HTTP / CLI emit ───┼─> kernel/http 路由与鉴权
cron / timer / answer ──┘              │
                                      v
                         kernel/decide：唯一业务决策
                                      │ facts
                                      v
                    kernel/store + evolve：日志与投影同事务
                                      │
                       host/runtime：SQLite、规则快照、why/state
                                      │
                     host/server：长轮询唤醒 + 最早到期定时器
                                      │ Job
                                      v
                     worker/worker：领取、心跳、容量、恢复
                                      │ Turn
                                      v
            Agent Adapter（claude/codex/acp/dsh/zcode/command）
                                      │ stdout/stderr/exit
                                      v
                 worker/contract：第一行结论 + 有界回执 JSON
                                      │ Result
                                      v
                       finish：终态 / 重试 / ask / later / events
                                      │
                           cards + deliveries + timers
                                      │
                 desktop / feishu / webhook / CLI / MCP / owner
```

`delivery` 不在这条图里另建骨干；它是一个普通 Agent Adapter，入口只启动 `run.ts`，输出仍按 `command` 方式读取（`AA:plugins/delivery/agent.ts:1-15`）。

### 2.2 模块职责不是按目录名猜测

| 模块 | 实际职责与边界 | 源码证据 |
|---|---|---|
| `kernel/decide` | 所有会改变中台的输入统一在这里裁决；时钟和秘密作为参数注入 | `AA:kernel/decide.ts:1-3,75-96` |
| `kernel/evolve` | 定义事实、投影表、索引和 `View`；独占持久投影写入 | `AA:kernel/evolve.ts:1-23,55-80,194-250` |
| `kernel/store` | 独占事实追加；乐观序号检查；日志与投影同事务；格式变化重建 | `AA:kernel/store.ts:1-49` |
| `kernel/due` | 为 cron、later、重试、投递、离线和租约计算下一到期点 | `AA:kernel/due.ts:1-18,32-69` |
| `kernel/http` | HTTP 只做鉴权、解析、路由，把请求变成 kernel 输入 | `AA:kernel/http.ts:1-26,75-97,280-357` |
| `host/runtime` | 打开 SQLite，WAL + FULL，维护规则版本、执行决策、状态/why 查询 | `AA:host/runtime.ts:37-59,102-110,143-175,206-229` |
| `host/server` | 单一定时器、长轮询唤醒、规则文件 watch、SSE 背压、Webhook 插件调用 | `AA:host/server.ts:17-57,72-159` |
| `host/up` | 同机组合根；hub、worker、channels 即便同进程也走同一 HTTP 协议 | `AA:host/up.ts:1-3,62-123` |
| `protocol` | Job/Result 类型、严格校验、HTTP client、真实 HTTP conformance | `AA:protocol/job.ts:1-53`；`AA:protocol/validate.ts:157-204`；`AA:protocol/conformance.ts:12-180` |
| `worker` | 文件化执行记录、独立进程组、输出解析、恢复、取消和结果补交 | `AA:worker/worker.ts:1-4,182-255,257-350,576-707` |
| `cli` / `bin` | 用户与 Agent 的命令面；`bin` 只加载 `cli/main.ts` | `AA:bin/agent-autoloop.ts:1-2`；`AA:cli/main.ts:993-1041` |
| `plugins` | Agent、source、channel 和 delivery 适配器；不是受沙箱隔离的扩展系统 | `AA:docs/plugins.md:11-15` |
| `sim` | 复用生产 `decide/evolve` 的故障模拟、穷举、不变量、强杀和变异 | `AA:sim/world.ts:43-103`；`AA:sim/mutate.ts:7-68` |

### 2.3 主调用链：事件到 Agent

1. 来源直接 `POST /v1/events`，或 GitHub/GitLab Webhook 经 `adaptWebhook` 先验签、翻译成事件（`AA:kernel/http.ts:121-125,299-303`；`AA:host/server.ts:59-69`）。
2. `host/runtime.execute` 在最新视图上调用 `decide`，再由 `commitLatest` 同事务追加事实并更新投影（`AA:host/runtime.ts:102-110`；`AA:kernel/store.ts:43-49`）。
3. `ingest` 用 `source + event.id` 去重，按可信 `rules.json` 匹配来源和类型；`enqueue` 将事件挂到 `rule + lane` 的 queued run，同事项等待中的事件会合并（`AA:kernel/decide.ts:194-204,237-265`）。
4. worker 长轮询 `/v1/work`，同一请求同时携带 `claim`、`running` 心跳和 `capacity`（`AA:protocol/client.ts:33-40`；`AA:kernel/http.ts:162-177`）。
5. `claimNext` 做 worker 归属、暂停、额度、到期、lane 互斥、group/rule/agent 三层并发限制；相同 `claim` 重试返回原 run（`AA:kernel/decide.ts:317-350`）。
6. `jobOf` 固定领取时的规则版本，组装 cwd、prompt、Agent、session 和事件/回答/复查/开放卡片上下文（`AA:kernel/query.ts:148-216`）。
7. worker 先保存 `entry.json`，再写 `context.json`、构造 prompt、启动 Adapter 命令；Unix 使用独立进程组，Windows 用监督进程/Job Object（`AA:worker/worker.ts:224-230,357-383`；`AA:worker/worker.ts:257-350`；`AA:worker/run.ts:1-56`）。

### 2.4 回执链：Agent 到持久事实

1. Adapter 把厂商输出归一为 `Reading {text, session, usage, error, limitedUntil, finished, started}`（`AA:worker/agents.ts:31-55`）。
2. `worker/contract` 从最后一条消息读取第一行结论和最后一个 `agent-autoloop` fenced JSON；未知字段、数组数量、文字长度、日期和事件字符均在提交前校验（`AA:worker/contract.ts:119-191`；`AA:protocol/validate.ts:157-204`）。
3. 回执损坏且有 session 时，worker 最多两次要求“只重写最后一条消息，不重做业务”；仍失败则保留原业务结局、作废旧回执并发通知（`AA:worker/contract.ts:100-102`；`AA:worker/worker.ts:400-412,464-479`）。
4. `endWith` 先把 Result 落盘，`settle` 再向 hub 提交；5xx/网络失败保留，成功或明确 4xx 后才移除 entry（`AA:worker/worker.ts:352-355,576-596`）。
5. `finish` 用 `last_issued + last_result + last_answer` 实现同 token、同内容重放同应答；不同内容返回冲突（`AA:kernel/decide.ts:540-554`）。
6. 成功回执由 `applyReceipt` 在同一事实中处理 run 终态、卡片、later 和允许发出的事件；失败回执只允许通知，其他副作用被拒绝（`AA:kernel/decide.ts:396-443,498-537`）。

### 2.5 提问、复查与回答链

- `ask` 创建 `open` 卡片后本轮即可 `done`；通道长轮询 `nextCard`，再报告 delivered/failed（`AA:kernel/decide.ts:176-188,516-520,623-647`）。
- 通道回答必须同时通过 answerer 和原消息 `ref` 校验；第一次回答将卡片改为 `decided`，创建 `card.answered` 事件并排回原 lane，重复回答不改状态（`AA:kernel/decide.ts:586-620`）。
- 新一轮成功处理回答后才将卡片改为 `done`；取消续办不会伪造“已执行”（`AA:kernel/decide.ts:507-510`）。
- `later` 按 `rule + lane + key` 设置、改期或取消；`tick` 创建唯一 `timer.due` 事件并放回原事项，保留 session/agent 和来源事件链（`AA:kernel/decide.ts:472-493,685-700`）。
- `due` 与业务事实一起提交，host 只安排最早到期的一个 timer，不为每类任务各跑轮询（`AA:kernel/decide.ts:81-91`；`AA:host/server.ts:92-107`）。

### 2.6 停止链

owner 调 `/cancel` 后，queued 可直接 cancelled，claimed 只写 `cancel_at`；worker 下一次 poll 收到 cancel，先发 SIGTERM，10 秒后对仍存活的进程组 SIGKILL，确认组内无活进程才交 cancelled（`AA:kernel/decide.ts:887-906`；`AA:worker/worker.ts:482-574,649-658`）。无法核实进程是否停止时，不谎报 cancelled，而是交不再自动重试的 failed（`AA:worker/worker.ts:513-524`）。

---

## 3. 状态机、并发、背压、恢复与重试

### 3.1 状态机真值

| 对象 | 状态/迁移 | 关键语义 |
|---|---|---|
| run | `queued → claimed → done/nothing/cancelled`；`claimed → unknown`；failed 执行回 `queued` 或达限 `cancelled` | `done` 只表示本轮结束，不妨碍 open ask/later 继续事项；unknown 可收迟到结果（`AA:kernel/decide.ts:286-315,361-367,540-583`） |
| execution claim | 同 `claim` 返回原 run；每次领取有新的 issued/token | 丢失领取响应不重复派活；run token 只授权该次执行（`AA:kernel/decide.ts:267-271,338-350`） |
| ask card | `open → decided → done`，或 `open → closed` | decided 是“决定已记录”，done 是“续办成功”，closed 是无需再决定（`AA:kernel/decide.ts:143-147,586-620`） |
| notice | 普通 notice `open → closed`；FYI 创建即 closed | FYI 仍可投递 24 小时，但不进入后续 open 上下文（`AA:kernel/decide.ts:176-188,274-284`） |
| delivery | `(version, ref, tries, first_try_at, not_before, given_up)` 组合 | 是租出、重试、同步、放弃的持久元组，不是单一布尔值（`AA:kernel/decide.ts:623-647,917-937`） |
| timer | `event_id=null` 等待；触发后非空；关联 run 终态后清活动投影 | 事实日志保留历史；同 key 改期不制造第二个 timer（`AA:kernel/decide.ts:472-493,685-700`） |
| schedule | `cron/next_at/skipped_at` | 睡眠后只补最近一次；暂停期不积欠（`AA:kernel/decide.ts:650-684`；`AA:kernel/cron.ts:95-107`） |
| pause | `pauses[name]` 存在且未到期即有效 | 已领取不受影响；queue 保留；新事件记 skipped，不自动补跑，只能显式 replay（`AA:kernel/decide.ts:705-780`） |
| worker entry | `turn/pid/launchedAt/finishedAt/stopping/why/result` 持久组合 | 先落 job，再启动；先落 result，再提交；保留未确认结果（`AA:worker/worker.ts:224-255,352-383,576-596`） |

### 3.2 并发与背压

**执行并发有五层，不是一个全局 semaphore：**

1. 同 group、同 lane 的 claimed run 互斥。
2. group `parallel` 限制整组。
3. rule `maxActive` 限制单规则。
4. agent `maxActive` 跨规则限制。
5. worker `capacity` 限制本机手上的 entry 数；默认 2。

前四层在 `claimNext` 同时检查（`AA:kernel/decide.ts:317-336`），第五层在 worker poll 前计算（`AA:worker/worker.ts:182-190,646-654`）。规则解析还强制同 group 的 `parallel` 一致，避免同组配置歧义（`AA:protocol/rules.ts:191-195`）。

**I/O 背压：**

- work/card 长轮询最多 50 秒，事实变更主动唤醒；密钥撤销也会终止等待（`AA:kernel/http.ts:99-103,162-190`）。
- SSE 每次只读一条事实，`controller.desiredSize <= 0` 时暂停，不预缓存全日志（`AA:host/server.ts:27-56`）。
- worker 输出文件读取保留 64 KiB 头 + 1 MiB 尾，避免每次把全部历史读入内存（`AA:worker/worker.ts:47-49,166-180`）。
- 历史目录只在启动或异常后恢复扫描，正常 poll 不重复扫描；清理解异步执行（`AA:worker/worker.ts:247-255,620-697`；对应回归 `AA:tests/worker-active.test.ts:15-70`）。

### 3.3 持久化与恢复

- 数据库为 WAL + `synchronous=FULL`，busy timeout 5 秒（`AA:host/runtime.ts:37-39`）。
- 正常启动复用投影及序号/编号高水位；格式指纹变化才逐条重放日志，旧事实不改写（`AA:kernel/store.ts:22-30`；`AA:host/runtime.ts:48-59`）。
- `entry.json` 使用临时文件 + rename；保存失败时不拿新内存状态覆盖最后已持久状态（`AA:worker/worker.ts:224-230`）。
- Agent 进程可脱离 worker；worker 重启后按 marker 查进程身份，而不是只凭 PID 猜（`AA:worker/worker.ts:117-164,247-255`）。
- 已接上 session 后出错，不开新会话重放业务；只有尚未 started 的 resume 失败才允许 fresh session（`AA:worker/worker.ts:442-462`）。
- 中台业务状态和 worker 执行状态是两层持久化；二者靠 run token、重复回执和结果补交收敛，不靠分布式事务。

### 3.4 重试、超时、取消与“不确定”

- 普通失败 5 分钟起指数退避，封顶 1 小时；最多连续 10 次，第 3 次通知（`AA:kernel/decide.ts:40-49,396-443`）。
- `limitedUntil` 会把同一 Agent 的 queued work 保留到恢复时刻；手动 run 可提前试通，成功后释放等待任务（`AA:kernel/decide.ts:446-470,540-580`）。这是配额闸，不是 Stratix 已有的 half-open 熔断器。
- worker 默认单轮 180 分钟，可由 Agent 配置覆盖；turn 已 finished 但进程不退出时另有 30 秒 grace（`AA:worker/worker.ts:32-46,552-563`）。
- worker 在线但某 run 超 5 分钟未心跳，转 unknown 并放开组；整台 worker 不在线时不擅自放开工作，只通知（`AA:kernel/due.ts:6-18`；`AA:kernel/decide.ts:286-315`）。
- 取消以“进程组确实停止”为完成条件，不以发出信号为完成条件。

**不应把上游普通失败自动重试当成普适最佳实践。**一旦 `started=true`，重派仍可能让有副作用的提示词再执行一次；上游降低风险的办法是续原 session，而不是证明业务幂等。Stratix 当前“普通任务 failed 即终态、不自动重试”的纪律应保留（`SX:src/app/services/task-service.ts:1-16`）。

---

## 4. 插件适配器边界与能力声明

### 4.1 公共 SPI 很小，能力不是统一 Manifest

Agent SPI 只有 `command(turn)`、`read(stdout, code, stderr)`、可选 `link(session)` 和 `check(program)`；`Reading` 另承载 session、usage、finished、started、limitedUntil（`AA:worker/agents.ts:12-55`）。因此上游**没有**类似 Stratix 七家 Adapter Manifest 的显式能力/证据等级表；各能力只能由具体插件实现和文档判断。Stratix 的 `verified/documented/unknown/unsupported/blocked` 五值证据声明更完整（`SX:src/app/services/cli-transport/manifest.ts:38-87`），不应退化。

source/channel 的边界同样简单：

- source 是同步纯翻译函数 `{headers, body, secret} → events`，先验签，不发请求（`AA:docs/plugins.md:97-111`）。
- channel 是长驻函数 `{hub, options, log, signal}`，只经 HTTP client 领卡片、报告和转交回答（`AA:host/channels.ts:23-32`）。

### 4.2 Agent 插件逐项核对

| 插件 | 实际调用与能力 | 明确限制/风险 |
|---|---|---|
| `claude` | `claude -p --output-format stream-json --verbose`；session-id/resume；read/edit/full 映射 plan/acceptEdits/bypassPermissions；解析 result、usage、后台任务（`AA:plugins/claude/agent.ts:42-75,89-121`） | full 不是系统隔离；费用是 session 累计值，需要 baseline delta；登录检查调官方 CLI（`AA:plugins/claude/agent.ts:123-134`） |
| `codex` | `codex exec [resume] --json`；sandbox 三档；approval never；thread.started/turn.completed/item.completed；token 是 session 累计（`AA:plugins/codex/agent.ts:47-80,81-121`） | 此插件没有使用 final response schema；Windows elevated sandbox 需给 context 文件额外 ACL，存在 SECURITY 明示窗口（`AA:plugins/codex/agent.ts:48-58`） |
| `acp` | 独立 Node bridge，stdio JSON-RPC ACP v1；initialize、session/new、session/load 或 resume、session/prompt；聚合 message chunk（`AA:plugins/acp/bridge.ts:50-70,132-171`） | 只回答权限请求；read/search 和 cwd 内 edit 依赖 Agent 遵守协议；model/effort/tier 不生效；无额外系统沙箱（`AA:plugins/acp/bridge.ts:34-48,97-115`） |
| `dsh` | `dsh headless --json`；permission-mode + approval-policy never；session、step_end usage、final；resume（`AA:plugins/dsh/agent.ts:34-83`） | model/effort 不由规则生效，无桌面链接、无费用；文档声明要求 0.2.2+（`AA:docs/plugins.md:58`） |
| `zcode` | `zcode -p --json`；plan/edit/yolo；最终一个 JSON，sessionId/response/usage；resume（`AA:plugins/zcode/agent.ts:51-83`） | 无流式终态；进程在跑就乐观 started；model/effort 不生效，无链接和费用（`AA:docs/plugins.md:60`） |
| `command` | 可信 argv 模板，支持 `{prompt/model/effort/cwd/context}` 单轮替换；stdout 为最后消息（`AA:plugins/command/agent.ts:1-25`） | 无 session、usage、权限中继或沙箱；非零退出即失败；不能因为走公共 SPI 就宣称拥有专用插件能力 |
| `delivery` | 启动确定性 Node 交付进程，read 复用 command | 本身不是通用模型 Agent；模型只用于其审查器；GitHub/gh/项目配置是外部前置条件 |

### 4.3 source、channel 与外部平台

| 插件 | 能力与可信边界 | 未保证事项 |
|---|---|---|
| `github/source` | HMAC-SHA256 验签，使用 delivery header 做稳定事件 id，映射 issue/PR/comment 等 | 不验证业务当前状态；正文仍是不可信资料（`AA:plugins/github/source.ts:9-32`） |
| `gitlab/source` | 常时比较 token；优先 idempotency-key，否则 hash(body) | 上游文档承认只按官方格式测试，未接真实 GitLab（`AA:plugins/gitlab/source.ts:9-32`；`AA:README.md:160`） |
| `desktop/channel` | macOS/Linux/Windows 通知；标题只作参数，不拼脚本；无图形会话记 skipped | 不能回答，只能通知人去 CLI/status（`AA:plugins/desktop/channel.ts:1-3,13-47,71-103`） |
| `feishu/channel` | lark-cli 长连接；交互卡片、更新原消息、answerer/ref 回传；发送带幂等 key（`AA:plugins/feishu/channel.ts:169-177,179-213,215-250`） | 单应用只能一个监听；回调监听冲突可能持续；本仓测试使用假 CLI（`AA:plugins/feishu/channel.ts:252-287`；`AA:SECURITY.md:32`） |
| `webhook/channel` | 出站 JSON POST；内置钉钉、企微、Slack、Discord 模板；可携卡片回答链接 | 无按钮回调；无外部幂等保证，成功发送后丢 delivered 报告会重复（`AA:plugins/webhook/channel.ts:40-74`；`AA:docs/protocol.md:465-469`） |

### 4.4 delivery 是独立可移植机制，但不能整套照搬

其强于普通“CI 绿即合并”的地方：

- 只接受规则指定仓库内分支到 main，设置和审查要求从固定 main 提交读取（`AA:plugins/delivery/delivery.ts:197-223,277-292`）。
- PR 只 fetch 到 bare Git 对象并生成文本 diff，不 checkout、不执行 PR 代码/hooks/config（`AA:plugins/delivery/github.ts:123-167`；`AA:plugins/delivery/review.ts:133-156`）。
- 审查绑定 head、main、审查器/模型/effort 和账本摘要；合并前重读 head/base/labels/main，head 改变即作废旧证据并等待重审/重试（`AA:plugins/delivery/review.ts:310-415`；`AA:plugins/delivery/delivery.ts:333-437`）。
- 完整检查要求当前 head 的 pull_request workflow 与指定矩阵 job 全成功；同仓库仅最终同步/合并持锁，审查与发布跟踪可并行（`AA:plugins/delivery/delivery.ts:94-118,375-440`）。
- 合并/关自动合并/清标签的响应丢失先读回，不盲重复副作用（`AA:plugins/delivery/delivery.ts:74-91,401-437`）。
- 合并不是上线：等待覆盖 merge 的 Ship 成功，再验证健康版本包含目标；文档变更也按整个 release diff 判断（`AA:plugins/delivery/delivery.ts:120-151,468-479`；`AA:plugins/delivery/project.ts:121-163`）。

不应照搬的部分：GitHub 四个标签、PR 正文账本、`ops/delivery.json`、本机 advisory file lock、gh CLI 和 main-only 策略共同构成一个具体产品工作流，不是 Stratix 必须新增的中立协议。Stratix 已有 G2、driver merge confirmation 和发布后核实；只有实际增加“自动 merge executor”时才需补 exact-head 重检，不能把潜在需求冒充当前缺口。

---

## 5. CLI、真实流程、模拟与可测试性

### 5.1 真实使用流程

- `bin/agent-autoloop.ts` 只有 shebang 和加载 CLI（`AA:bin/agent-autoloop.ts:1-2`）。
- `init` 检测本机 Claude/Codex 或显式 command，创建私有 HOME、规则、密钥和可选登录服务（`AA:cli/main.ts:270-291,343-437`）。
- `try` 不是另写 demo 状态机：它发真实事件，轮询真实 state，等 ask；人回答后再等卡片 done（`AA:cli/main.ts:495-548`）。
- pause/resume/replay/run/stop/answer/status/why 都走 HTTP client；`mcp` 也是这些 HTTP 门的 stdio 包装，不直改数据库（`AA:cli/mcp.ts:115-190`）。
- shell worker/channel 示例走相同 HTTP，但明确只适合短任务，不能替代长任务心跳、取消和恢复（`AA:examples/worker.sh:1-18`；`AA:examples/channel.sh:1-15`）。

### 5.2 模拟与生产是否同路

**kernel 同路，全栈不同路。**

- `sim/World.act` 直接调用生产 `decide` 和 `evolve`，重启用同一事实日志重建；不是复制一份业务状态机（`AA:sim/world.ts:43-79`）。
- 随机模拟覆盖重复事件、丢失 claim/result 响应、重启、离线、通道失败、时钟回拨、配额、ask/later，并在每步检查独立 replay oracle 和不变量（`AA:sim/random.ts:17-119`；`AA:sim/invariants.ts:42-96`）。
- 穷举覆盖 2 workers、2 events、1 card 的 8 个动作全部 8! 顺序；这是有限状态空间，不是任意规模证明（`AA:sim/enumerate.ts:1-49`）。
- 变异测试直接移除去重、worker 边界、并发、回执幂等、事务等保护，要求行为测试抓住；语法错误不算检出（`AA:sim/mutate.ts:7-68,95-131`）。
- 强杀测试用真实 SQLite 子进程 SIGKILL，核对已确认 seq、integrity、投影与重放（`AA:sim/crash.ts:47-129`）。

但模拟不覆盖真实 Node HTTP 定时器、worker 进程组、厂商 Adapter、飞书或 GitHub。因此另有：

- `tests/loop.test.ts` 启动真实 `up`、真实 init/HTTP/SQLite/worker/桌面命令，只替换 Agent 和通知程序，走完事件→提问→回答→完成（`AA:tests/loop.test.ts:1-7,103-208`）。
- `protocol/conformance.ts` 对真实 HTTP 检查错误密钥、幂等、token 边界、回答、取消和 SSE（`AA:protocol/conformance.ts:29-180`）。
- `tests/examples.test.ts` 真正执行 shell 示例（`AA:tests/examples.test.ts:31-72`）。
- `scripts/real-agents.ts` 是可选真实 Claude/Codex 三轮上限验收（`AA:scripts/real-agents.ts:1-10,42-101`）。
- `scripts/delivery-e2e.ts` 会创建/删除指定私有 GitHub 仓库，是显式 opt-in 外部写测试，本次未运行（`AA:scripts/delivery-e2e.ts:1-18`）。

上游文档中的 20 万步、8!、1000 次 SIGKILL、110 万事实和性能数字均不是本次实测（声明与测法见 `AA:docs/protocol.md:437-455,509-523`）。

---

## 6. Stratix 已有 / 部分有 / 缺口对照

### 6.1 已有，不得重新包装成新需求

| 能力 | Stratix 当前源码证据 | 与上游关系 |
|---|---|---|
| 站在成熟 Harness 上，不重建执行层 | `SX:src/app/services/cli-transport/index.ts:171-200` 统一创建现有 transport；Manifest 已有七家证据模型 | 上游 Agent SPI 可借语义，不替换现有 Adapter/runtime |
| 七家能力声明与证据等级 | `SX:src/app/services/cli-transport/manifest.ts:38-112,153-429` | **Stratix 更强**：上游没有同形 capability evidence manifest |
| 独立 worktree、WIP、现场救援 | `SX:src/app/services/task-result-node.ts:134-183` 读取 base/head/WIP/rescue；worktree lease 在任务收尾前保存证据 | 上游 worker 文件恢复可借，不能再建第三套 worktree 管理 |
| G1 合同与 G2 写范围/真实验证 | `SX:packages/task-engine/src/delivery-gates.ts:73-108`；生产审查见 `SX:src/app/services/task-delivery-node.ts:97-211` | 上游 `emits`/review scope 是补充，不是“Stratix 没有门” |
| 结果信封 | `SX:src/app/services/task-result-node.ts:311-354` 包含 workspace/changes/verification/writeScope/g2/artifacts/evaluation | 不为上游 Result 另建结果真相 |
| 单 driver 与 merge/budget confirmation | `SX:src/app/services/task-driver.ts:94-123`；`SX:src/app/services/eval-optimize-loop.ts:705-795` | 上游 owner 卡片不能替代活跃 driver 决策 |
| 评估-优化自循环 | 真实验证 + 独立 reviewer + 最大轮次 + 共享 deadline/budget + 原 worktree 返修（`SX:src/app/services/eval-optimize-loop.ts:1-21,901-1025`） | 两者同构；只补格式修复和恢复，不重建 loop |
| WIP、依赖与就绪队列 | `SX:packages/task-engine/src/mission-queue.ts`；纯 mission 状态与依赖在 `SX:packages/task-engine/src/mission-machine.ts:22-46,186-273` | 上游 group/lane 是另一种并发粒度，不替换 mission 依赖模型 |
| 一般刷新/重启恢复与孤儿对账 | boot 启动即对账 running 任务、保存现场并落 failed，不盲重跑（`SX:src/stratix-gateway/service/boot.ts:625-659`） | 只能指出下述特定 continuation/eval 漏洞，不能宣称“没有重启恢复” |
| 总/idle/output 预算、杀树、TERM→KILL | `SX:src/app/services/cli-transport/runtime.ts:142-239,340-394` | 与上游相当，且 Stratix 已有统一 runtime |
| PID namespace 与进程回收 | `SX:src/app/services/cli-transport/node-process.ts:31-46,89-121,154-195` | 不采用上游只靠进程组/Job Object 替换此层 |
| 429 熔断与 half-open 单路试通 | `SX:src/app/services/task-service.ts:322-500`；所有首发/续段经同一包装（`SX:src/app/services/task-service.ts:1036-1087`） | **Stratix 在 429 并发试通上更强**；可补上游 session 用量语义，不能再造熔断器 |
| 发布后核实 | health commit、启动时间、真实加载 task-engine 构建指纹、MCP 工具、task result/G2 全链检查（`SX:src/stratix-gateway/service/post-release-verification.ts:177-380`） | 不能再写“Stratix 止步于合并前”；上游 Ship→live 链可供未来通用 merge executor 参考 |
| 六组 Harness 对照 | 3 模型 × 官方 Harness/Claude Code，独立 worktree，区分模型/Harness/成本口径（`SX:reports/model-eval/task-218/verdict.md:1-54`） | 不建议重建 Harness 或重复六组实验 |

### 6.2 部分有：必须精确到子状态

| 子能力 | 已有部分 | 尚缺部分 |
|---|---|---|
| 审批持久化 | `awaiting_approval` 快照与 plan 会落库（`SX:src/app/services/task-service.ts:1363-1371`） | 续发所需 kind/session/referenceBlock/workspaceLease 只在 `awaitingTasks` 内存 Map（`SX:src/app/services/task-service.ts:997-1016`）；重启后批准明确失败且不执行续发（`SX:src/app/services/task-service.ts:1425-1438`；测试 `SX:src/app/__tests__/task-service.test.ts:1365-1394`） |
| eval loop 持久化 | 每个 loop 原子 JSON 落盘，needs_driver/halt 等可读回（`SX:src/app/services/persistence/eval-optimize-loop-store-node.ts:28-58`） | `controls` 是新进程内空 Map（`SX:src/app/services/eval-optimize-loop.ts:534-540`）；boot 只创建 service/store，没有 running loop reconcile/resume（`SX:src/stratix-gateway/service/boot.ts:507-530`）。普通 task 孤儿对账不覆盖 eval loop 文件 |
| 用量 | 自循环有 outputEvents/costUnits 预算形状，六组实验有人工归档 token/cost | 公共 `TransportEvent` 没有 usage；生产 `runAgent` 只数非 done 事件并固定 `costUnits: 0`（`SX:src/app/services/eval-optimize-agent.ts:27-32,233-254`）。因此预算形状不是实际 token/费用账 |
| 后续跟进 | mission checkpoint、driver confirmation、task result 和手动任务链已有 | 没有“同 task + key 的持久绝对时间 wakeup、取消、到期续办”；`appendMissionCheckpoint` 只是有界备注，不调度执行（`SX:packages/task-engine/src/mission-machine.ts:165-176`） |
| 结构化输出 | reviewer 和 driver 都严格 JSON 解析，坏输出拒绝放行（`SX:src/app/services/eval-optimize-agent.ts:124-207`） | invalid review 直接使阶段失败（`SX:src/app/services/eval-optimize-agent.ts:275-290`），没有同 session、有限次数、禁止业务重做的回执修复 |
| 审计 | task/session SQLite、eval JSON audit、G2 audit、worktree diff 已有 | 不是单一 append-only 全业务事实日志。该差异本身**不是缺陷**，不应为对齐上游而重写存储；只要求新 wakeup/continuation 具备幂等与可重建边界 |

### 6.3 与 USER-RESEARCH / TapNow 的关系

- USER-RESEARCH 的“方案双轨、能力路由、发布后核实”不能借本次上游评审重复开单；其中发布后核实已有代码，六组对照也已有。
- 上游 usage/wakeup 报告能补强“花了多少、花在哪个触发原因上”的真实用户需求，但应落到现有 task/result/audit，不另造费用中心。
- TapNow 第 9 节是 HUD token、消费侧绕色、动效和中文回退的设计约束，与本仓库自动循环内核无直接模块对应。唯一可复用的是其证据纪律：**不把字面量命中数当缺陷数、不把已有状态诚实/恢复再写成新需求。**本报告不提出任何 HUD token 重建任务。

---

## 7. 融合分组：接口、成本与风险

成本为基于静态代码量的粗略工程估计，不是已排期承诺。

### 7.1 可直接融入（小边界，不搬上游运行时）

| 机制 | Stratix 落点与接口 | 成本 | 风险与控制 |
|---|---|---|---|
| `usageDelta` 的“累计值减 baseline；无 baseline/倒退则 unknown” | 纯函数可放现有 cli-transport usage 辅助模块：`usageDelta(total, baseline): Usage \| undefined`；缺字段保持缺省，不填 0。上游算法见 `AA:worker/usage.ts:35-47` | 0.5–1 天 + fixtures | 不同 CLI 的 input/cache 口径不同，必须按真实样例归一；不能跨币种汇总 |
| 独立 replay oracle + 关键保护变异测试方法 | 只给 `@stratix/task-engine` 现有纯状态机/新 continuation 状态写测试；复用当前 test runner，不引上游 sim 进程 | 1–2 天，随 P0/P2 落地 | 不变量过宽会误伤合法恢复；只断言终态不可变、幂等、lane/WIP/预算不突破 |
| 可信规则固定路由、事件正文只作资料 | 未来新增 source 时，Adapter 只产 `{id,type,subject,data}`；agent/cwd/access/写范围由 Stratix 服务端合同决定，复用现有 task assign/G1 | 每个 source 0.5–1 天 | 这不是“过滤 prompt injection”的完整方案；原 Harness 权限和 worktree 仍是最终边界 |
| 稳定事件 id 映射现有幂等键 | 外部 source 的 delivery id → 现有 `idempotencyKey`；重复触发返回原 task，不新增 event 协议 | 低 | 同 id 不同内容必须报冲突，不能静默覆盖；Stratix 当前已有 DB 唯一索引基础 |

### 7.2 需适配（借语义，落现有组合根）

| 机制 | 必要接口与改造 | 成本 | 主要风险 |
|---|---|---|---|
| 持久审批 continuation | 在 task DAO 增加版本化 continuation 记录：`taskId, kind, sessionId, referenceBlock, workspaceLeaseRef, state`；与 awaiting 快照协调写入，boot 重建占位 | 2–4 天 | worktree lease 不能只存内存对象；重复 approve、损坏记录、角色队列恢复都要确定 |
| eval loop 启动对账 | `EvalOptimizeLoopService.reconcileInterrupted(now)` + boot 调用；持久 `running` 不得继续显示为正常在跑，先转 interrupted/needs_driver 或 needs_human，再经活跃 driver 明确续办 | 2–4 天 | 最大风险是重启后重复实施/验证副作用；首版宁可停在对账态，不自动 replay |
| 回执-only 修复 | 在现有 eval agent 内保存真实 reviewer/driver session，新增 `repairOnly` 阶段和最多 2 次计数；修复 prompt 只含格式错误和原输出位置，不重新调用 implementer | 1–3 天 | 仅提示“不要工具”不是强制；必须验证修复轮没有改 diff，必要时使用现有只读执行环境 |
| 真实 usage 事件与账本 | 给 Adapter/TransportEvent 增加可选 usage/done usage；session 累计写 baseline；task/attempt 持久化 nullable input/output/cached/cost/model/evidence | 4–8 天，七家分批 | 弱模型输出 schema 与 usage 不可耦合；未知费用不得当 0，自报 cost 不等于真实账单 |
| `later` 事项级复查 | 新 `TaskWakeup {taskId,key,at,about,sessionRef,hops,state}` DAO + 单一到期泵；到期经现有 task queue/idempotencyKey，复用 worktree 和共享预算 | 4–7 天 | 时钟回拨、重复触发、旧 session 污染、无界事件链；首版只做绝对时间，不搬完整 cron |
| 外部通知/回答 | 若产品有需求，channel 只调用现有 Stratix HTTP/MCP 控制面；卡片是 continuation 的投影 | 每通道另计 | 不引入上游 owner/worker/channel 四类新密钥体系，不把 bearer 卡片链接当长期授权 |
| exact-head merge + Ship/live | 只有实现 merge executor 时，给现有 driver approval 绑定 expectedHead，执行前重读；发布后复用现有 post-release-verification | 随真实部署目标定 | 不能绕过平台 branch protection，也不能把 health 200 当作 Ship 成功 |

### 7.3 不采用

1. **不移植上游 kernel/store/host/worker 整套。**Stratix 已有 task-engine、SQLite、结果投影和统一 transport；双状态真相只会增加对账。
2. **不引入第二套 `/v1`、四类密钥和 MCP 工具面。**可借幂等/权限语义，不能同时存在两个 task/run/result 词汇源。
3. **不照搬普通 failed 自动重试 10 次。**保留 Stratix failed 终态和 429 half-open；有副作用的续办必须知道 started/原 execution，不得盲重放。
4. **不把 `askFirst` 或 ACP permission callback 当沙箱。**上游自己都明确否认其强制力；Stratix 治理必须由 G1/G2、工具面、worktree、执行环境和 driver 机制保证。
5. **不整套搬 GitHub delivery。**不默认引入 main-only、四标签、PR 正文账本、本机文件锁、gh 登录和自动 merge 权限。
6. **不默认长期 resume 所有事项。**上游文档也提醒长会话反复 later 会重读十几万 token；Stratix 应继续“同任务返修续会话、跨任务新会话”，later 默认携结构化摘要，session 只是可选优化。
7. **不让任意第三方 plugin 进入 Stratix 核心进程。**上游插件模型是受信任本地代码，不是隔离市场；这与小白产品的安全默认不兼容。
8. **不新建云端多机、通用 A2A、事件总线或新 Harness。**本评审没有证据证明这些是 Stratix 当前缺口。

---

## 8. 只对真实缺口排期：P0 / P1 / P2 与可执行验收

### P0-1：让 awaiting approval 的 continuation 跨重启可续办

**缺口证据**：状态落库但 continuation Map 不落库；现有测试明确期待重启后批准变 failed、transport 调用为 0。这是诚实的当前兜底，不是恢复完成。

**范围**：只改 task continuation 持久化、boot 重建和审批续段；不改任务六态机的基本语义，不新增上游卡片服务。

**验收**：

1. plan-first 任务进入 awaiting 后停止并重建整个 TaskService；恢复后角色仍被审批占位，后续 queued task 不抢先执行。
2. 恢复后 approve 只调用一次 transport；sessionId、角色 kind、原 cwd、同一 worktree/branch、referenceBlock 与重启前一致。
3. 有有效 session 时只发短续段指令；无 session 时用已持久原 prompt + plan + 引用重讲，不丢失任务目标。
4. 重复 approve、两个并发 approve 不产生第二次续发；损坏/缺失 continuation 仍走诚实 failed，不能卡住角色队列。
5. reject、halt、归属移动和 worktree rescue 在重启前后均只收尾一次；既有普通任务孤儿对账测试继续通过。

### P0-2：为 eval loop 增加启动中断对账，禁止“持久 running、内存无 driver”

**缺口证据**：loop JSON 可恢复，但 controls 只存在内存；boot 没有对 running loop 做 reconcile，普通 task 的 orphan reconcile 不会修改 eval loop。自动副驾决策在途时持久化的 `driverAction.automatic=true` 也会在重启后留下，而 `decide` 对该状态直接拒绝并发确认（`SX:src/app/services/eval-optimize-loop.ts:842-857,1093-1103`）。

**范围**：在现有 `EvalOptimizeLoopService` 和 boot 组合根增加对账，不引入自动业务重试。

**验收**：

1. 分别在 implementation、verification、review 三个 running 阶段，以及 automatic driver confirmation 在途时模拟重启；新进程不得自行调用任何 implementer/reviewer/verifier。
2. 原 `running` loop 必须进入明确 `interrupted`/待确认态，结果信封不能继续把它显示为正常运行；worktree、attempt、已用预算和最后证据路径完整。
3. 未超 deadline 时，当前活跃 driver 可依据最后持久边界选择安全续作/返修/放弃；已超过 deadline 或预算时不得借重启重置额度。
4. 若 implementation 已开始但未达可证明边界，首版必须要求核对现场后决策，不能直接重放原 prompt。
5. 自动决策在途留下的 `automatic=true` 必须被安全结算为可由当前 driver 接手的待确认态；未在自动决策途中的原 needs_driver，以及 needs_human、halted、completed 不被改写；连续两次 boot 幂等，不生成重复 confirmation。

### P1-1：结构化 reviewer/driver 回执的有限修复，不重做业务

**缺口证据**：上游有两次 repair-only；Stratix invalid review 当前直接 `review_failed`。这与弱模型工程托底需要的“严格 schema + 自动纠错”不完全匹配。

**验收**：

1. reviewer 第一次返回坏 JSON、第二次返回合法结果时，implementer 总调用次数恒为 1，worktree diff 在修复前后不变。
2. 修复轮续同一个 reviewer session，只携格式错误和必要原输出，不携实现者上下文，不允许重新审查业务或扩大权限。
3. 最多两次修复；仍失败则保留原业务结果、原 diff/verification 和失败原因，转现有 needs_human，不把整个实现任务标成可自动重试。
4. driver confirmation 的坏 JSON 走同类有限修复；不能由内置副驾冒名替外部 driver 决策。
5. 修复轮 outputEvents/真实 usage 计入同一 loop 共享预算，deadline 不重置。

### P1-2：真实、可缺失、可重启的任务用量账

**缺口证据**：公共 transport 无 usage，生产 eval agent 固定 cost=0；六组实验已证明不同来源有 token、quota、自报 USD、未知成本等不同口径。

**验收**：

1. 每家 Adapter 用固定真实 fixture 产出 usage；不支持时字段为 null/缺省，绝不写 0，不把 outputEvents 当 token。
2. Claude/Codex 等 session 累计值保存启动 baseline；worker/service 重启后只计 delta；无 baseline 或累计倒退时本轮该字段为 unknown。
3. 同一 attempt 结果重放不重复累计；implementation、review、repair、driver confirmation 均归到原 task/loop。
4. 结果信封和只读聚合按 project/role/task/attempt 展示 input/output/cached/cost/model/evidence；费用另标 `reported/estimated/unknown`，不混算 New API quota 与 USD。
5. `maxCostUnits` 只在有明确同口径成本单位时作硬门；未知成本不能被当成“成本为 0、预算永远充足”。

### P2-1：最小持久 later wakeup，而非通用调度平台

**缺口证据**：当前 checkpoint 不触发执行，代码中没有 task 级持久 wakeup。它不是当前 P0，因为 Stratix 已有手动派单、依赖解锁和 driver confirmation，且尚未证明所有任务都需要自动复查。

**验收**：

1. `schedule(taskId,key,at,about)` 同事项同 key 只保留一条，重复写为改期；`cancel(taskId,key)` 幂等。
2. 等待期间没有 Agent 进程、没有 token 消耗；到期经现有 task queue 和 idempotencyKey 只生成一个续办 task/run。
3. service 在到期前、到期未领取、已领取未 ack 三个点重启均不丢、不重复；多次 boot 不产生多个 timer owner。
4. 续办保留原 instance/task/worktree 关系和剩余共享预算；默认只带结构化 about，跨任务不污染 session。
5. 若允许续办再发后续事件，hops 从父事项继承，达到有界上限只记录并通知，不无限自循环。
6. 首版不实现完整 cron、多机调度、云端控制面或新协议；不需要时保持该 P2 未启动。

---

## 9. 上游更强与不应照搬：明确裁决

### 9.1 上游明确更强的机制

**第一，事项级持久挂起/唤醒比 Stratix 当前审批 continuation 完整。**上游 ask/later、lane、session、回答和到期都在 SQLite 事实中，worker 不需为等待保留内存 entry；Stratix 则有测试明确证明审批重启后无法续发。这不是主观架构偏好，而是可复现状态恢复差异。

**第二，用量数据的“缺失诚实”和 session baseline 处理更完整。**上游区分未上报与 0，持久化 session usage baseline，并按 wakeup 原因聚合（`AA:protocol/validate.ts:17-23`；`AA:worker/usage.ts:20-47`；`AA:cli/wakeups.ts:68-119`）。Stratix 生产 eval 路径目前尚未把已有 CLI 样例中的 usage 接入公共事件。

**第三，kernel 的故障测试闭环更系统。**生产决策、模拟、不变量、穷举、变异和真实 SIGKILL 互相补位；Stratix 不需要复制整套，但新 continuation/wakeup 应采用同等级的不变量与故障验收。

### 9.2 不应照搬的机制

**不应照搬 blanket retry。**上游普通 failed 会进入最多 10 次自动重派；这对网络错误有用，但对已 started 的非幂等业务没有普遍安全证明。Stratix 的普通 failed 终态、429 half-open 单路试通和 driver 决策是更合适的治理边界。

**不应把卡片/提示词审批当机制强制。**上游 `askFirst` 和 ACP 权限都依赖 Agent 自觉或主动询问；Stratix 的 G1/G2、写范围审计和工具能力收窄必须继续是权威。

**不应复制“完整中台”来得到两个优点。**持久续办和 usage 都是可局部落地的机制；复制上游整套存储/协议反而会破坏 Stratix 已有结果信封、单 driver 和进程治理。

---

## 10. 未验证项

1. 按任务边界，本次**没有运行上游任何测试、sim、benchmark、install、CLI、服务、真实 Agent、delivery-e2e 或外部网络写操作**；所有运行表现均只由源码/测试/文档静态判断。
2. 上游 README 所称 Claude/Codex/ACP/ZCode/Agentica/飞书真机结果，以及 GitLab/Webhook 模拟结果，本次未独立复现；DSH 的真实模型调用同样未验证。
3. 上游 20 万步、40320 条穷举路径、1000 次 SIGKILL、性能/内存/大历史数字未重跑，不能写成“本次实测通过”。
4. 上游强杀测试不证明断电、文件系统损坏、主机崩溃或恶意同账号进程场景；本次也未做安全渗透、依赖供应链和外部服务条款审计。
5. 对 Stratix 的 P0 eval 中断判断来自 store/service/boot 的静态调用链；未实际杀 service 复现。P0 审批重启行为除源码外还有明确测试源码佐证，但本次未运行该测试。
6. Stratix 快照中已有与本评审无关的未跟踪 `.github/agents/`、`.github/hooks/`、`.github/skills/`、`.stratix/`、`scripts/__pycache__/`；本次只读，没有把它们当评审改动。
7. 报告中的工期是静态估算；接口与优先级是建议，不表示功能已经实现或已获排期。
