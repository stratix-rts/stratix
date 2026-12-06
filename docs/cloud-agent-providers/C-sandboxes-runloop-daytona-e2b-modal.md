# C 线服务商评审：Runloop / Daytona / E2B / Modal

> 主题：全托管云端编码 Agent 候选评审（C 线）
> 访问日期：2026-12-06（全部证据来自本地已抓取的官方原始资料，路径见各条）
> 核心判定（已逐家验证）：四家均为**沙箱/计算基础设施**，不自带 agent 循环。

## 0. 核心判定与总览

**四家全部是沙箱/计算基础设施（C 类），不是全托管编码 Agent。** 判定依据（逐家证据见各节）：
它们交付物是「可编程的云端机器」——create / exec / files / snapshot / pause-resume / terminate 的 API 原语，**没有任何一家提供 agent 循环**（无「给我一个任务，返回补丁」的高层端点）。Runloop 官方 FAQ 原文最直白：
> "Devboxes expose standard shell and filesystem interfaces -- **you bring your agent framework, Runloop provides the execution and evaluation substrate beneath it**."
> 证据：`/tmp/cloud-group4/runloop/pricing.txt`（来源 https://runloop.ai/pricing ，访问 2026-12-06）

**因此在「全托管云端 Agent」主题下四家均为 C 类（不合适直接接入）。但作为 Stratix 自带 agent 的远程执行后端，价值很高**——它们正好补齐 Stratix 需要的「云端机器」能力（隔离、快照、暂停计费、流式日志、webhook 事件）。

| 厂商 | 类别 | 生命周期完整度 | 流式日志 | 事件/webhook | 快照 | 暂停不计费 | 官方单价（vCPU） |
| - | - | - | - | - | - | - | - |
| Runloop | C 沙箱 | 完整（含 suspend/resume） | SSE | 仅 eviction SSE，无 webhook | 磁盘快照 + Blueprint | 是 | $0.108/CPU-hr |
| Daytona | C 沙箱 | 完整（pause/fork 仅 VM） | WebSocket 回调 | 有（Svix） | 冷/热快照 + fork | 是（仅磁盘费，归档全免） | $0.0504/vCPU-h |
| E2B | C 沙箱 | 完整（pause 保留内存） | 回调流 | 有 webhook + 事件 API | 有（文件系统+内存） | 是 | $0.0504/vCPU-h |
| Modal | C 沙箱（Serverless 平台） | 无 REST；pause 为 alpha | 流式迭代器 | unknown | 有（fs/目录/内存/exit） | 默认 ephemeral；paused 计费 unknown | ≈$0.071/vCPU-h |

（单价为官方标价的 vCPU 口径；unknown 表示本地资料无证据）

## 1. Runloop

**1. 类别**：C 类，沙箱/计算基础设施（micro-VM Devbox）。官方自述定位是「AI agents 的执行底座」而非 agent 本身（`pricing.txt`："Secure micro-VM environments to build and run AI agents at speed"）。**可作为 Stratix 自带 agent 的远程执行后端：可行，且是四家里 API 最贴近「agent 底座」的一家。**

**2. API**
- Base URL：`https://api.runloop.ai`（证据：`/tmp/cloud-group4/runloop/openapi.json` → `servers[0].url`；来源 https://docs.runloop.ai ，访问 2026-12-06）
- 版本：OpenAPI `info.version = "0.1"`，路径前缀 `/v1/`
- 认证：`bearerAuth`（HTTP bearer，`Authorization: Bearer <RUNLOOP_API_KEY>`）；另有 `POST /v1/apikeys` 与 `POST /v1/restricted_keys`（细粒度受限 key）
- 自助开通：是。Google/GitHub 注册，**免信用卡**，送 $50 额度（`docs_overview_your-runloop-trial.md`；来源 https://docs.runloop.ai/docs/overview/your-runloop-trial ，访问 2026-12-06）

**3. 机器生命周期端点（准确路径，来自 openapi.json `paths`）**
- 创建 `POST /v1/devboxes`；列表 `GET /v1/devboxes`；查详情 `GET /v1/devboxes/{id}`；更新 `POST /v1/devboxes/{id}`
- 启动：无独立 start（创建即 Provisioning→Initializing→Running）
- 暂停 `POST /v1/devboxes/{id}/suspend`；恢复 `POST /v1/devboxes/{id}/resume`
- 终止 `POST /v1/devboxes/{id}/shutdown`
- 保活 `POST /v1/devboxes/{id}/keep_alive`
- 状态机：`Provisioning / Initializing / Running / Failure / Shutdown / Suspending / Suspended / Resuming`（`docs_devboxes_lifecycle.md`；来源 https://docs.runloop.ai/docs/devboxes/lifecycle ）
- 阻塞等待 `POST /v1/devboxes/{id}/wait_for_status`（可返回 408 超时）
- 快照：`POST /v1/devboxes/{id}/snapshot_disk`（同步）、`/snapshot_disk_async`；列表 `GET /v1/devboxes/disk_snapshots`；状态 `GET /v1/devboxes/disk_snapshots/{id}/status`；删除 `POST /v1/devboxes/disk_snapshots/{id}/delete`；从快照开机 = `POST /v1/devboxes` 带 `snapshot_id`
- 镜像：`POST /v1/blueprints` / `GET /v1/blueprints` / `POST /v1/blueprints/preview` / `GET /v1/blueprints/{id}/logs`
- 用量 `GET /v1/devboxes/{id}/usage`

**4. 命令执行 / 流式日志 / 取消**
- 执行：`POST /v1/devboxes/{id}/execute`（通用）、`/execute_sync`、`/execute_async`
- 取消：`POST /v1/devboxes/{devbox_id}/executions/{execution_id}/kill`；交互输入 `POST .../send_std_in`
- 查询单次执行 `GET /v1/devboxes/{devbox_id}/executions/{execution_id}`；阻塞 `POST .../wait_for_status`
- **流式日志是 SSE**：`GET .../stream_stdout_updates` 与 `GET .../stream_stderr_updates`，均带 `offset` query 参数（断点续读）；另有 `GET /v1/devboxes/{id}/logs/tail`（live tail）。证据：`openapi.json` summary "Tails the stdout logs for the given execution with SSE streaming"；文档 `docs_devboxes_execution-logs.md`（来源 https://docs.runloop.ai/docs/devboxes/execution-logs ）
- 交互终端：`GET /pty/{session_name}` + `POST /pty/{session_name}/control`；另有 `POST /v1/devboxes/{id}/create_pty_tunnel`
- Shell 语义：默认每次 exec 新 shell（状态不保留）；传 `shell_name` 得到有状态 shell（env/cwd 保留）——对 agent 多步命令很关键（`docs_devboxes_execute-commands.md`）

**5. 文件与产物**
- 单文件读写：`POST /v1/devboxes/{id}/read_file_contents`、`/write_file_contents`（UTF-8 文本）
- 二进制/大文件：`POST /v1/devboxes/{id}/upload_file`、`/download_file`（文档称支持任意大小、非文本）
- 目录同步：**unknown（无证据）**。openapi.json 无 rsync/目录级同步端点；本地资料未见 dir-sync API
- 启动时注入（mounts，创建时 `mounts` 数组，`type` 判别）：`code_mount`（clone GitHub 仓库，支持私有 token）、`object_mount`（挂载 Runloop 对象存储）、`file_mount`（内联文件内容）、`agent_mount`（挂载预置 agent）。证据：`docs_devboxes_mounts_overview.md`、`docs_devboxes_mounts_code-mounts.md`（来源 https://docs.runloop.ai/docs/devboxes/mounts/overview ）
- 独立对象存储：`POST /v1/objects`、`GET /v1/objects/{id}/download`、`POST /v1/objects/{id}/complete`（分片上传）、`POST /v1/objects/{id}/delete`；支持生成限时下载 URL（`secondsToExpire`，示例 3600s）。证据：`docs_storage-objects_overview.md`
- 快照语义：仅**磁盘**快照（"Currently only disk snapshots are supported"）；**默认永久保留并持续计存储费**，需手动删除（`docs_devboxes_snapshots.md`）；删除不可撤销
- suspend/resume 只保留磁盘，**内存状态不保留**，suspend 时的 daemon 需 resume 后手动重启；但 devbox ID 与 SSH key 跨 suspend/resume 保留（`docs_devboxes_lifecycle.md`）

**6. 状态与观测**
- 轮询：`GET /v1/devboxes/{id}`、`POST /v1/devboxes/{id}/wait_for_status`
- 事件流：`GET /v1/devboxes/evictions/watch`（**SSE**，账号级基础设施驱逐预警）。官方明确标注 "Best-effort and advisory ... delivery is not guaranteed"，事件体含 `devbox_id` + `eviction_deadline_ms`
- **Webhook：unknown（无证据）**。`grep -c -i webhook openapi.json llms.txt` 均为 0
- 日志：`GET /v1/devboxes/{id}/logs`；**执行日志保留 28 天**后自动删除，devbox 已关机也能取回；无跨 devbox 批量下载（`docs_devboxes_execution-logs.md`）

**7. 超时 / 并发 / 幂等 / reconcile**
- 机器寿命：创建时 `launch_parameters.keep_alive_time_seconds`，**默认 1 小时**；或 `lifecycle.after_idle{idle_time_seconds, on_idle: suspend|shutdown}`。文档警告两者不要混用（可能 400 或 idle 策略优先）（`docs_devboxes_start-stop.md`）
- 并发上限：Pro Trial **3 个 running devbox**；付费档具体上限 **unknown**（本地资料只给试用上限）
- **幂等键：unknown（无证据）**。openapi.json 全库无 idempotency 字段，`POST /v1/devboxes` 无 header 参数
- 重启后 reconcile：进程**不能**自动恢复——suspend/resume 后 daemon 必须手动重启（官方明示）。可恢复的是磁盘状态、devbox ID、SSH key。另有 eviction SSE 提示机器即将被抢占（`provisioning_tier: flex` 为 alpha、可能被 pre-empt）

**8. 隔离与数据保留**
- 隔离：**microVM 级硬件隔离**（租户间），官方称 SOC2 Type II、HIPAA、GDPR-ready；Enterprise 支持 Deploy to VPC（跑在客户自己云账号内）（`pricing.txt`）
- 密钥隔离：Credential/Agent Gateway 做不透明 token 注入，"agents never see raw secrets"；MCP Hub 同理
- 网络出口：默认**无限制**；可用 Network Policy（`POST /v1/network-policies`）限定 egress：`allow_all` / `allowed_hostnames`（支持首段通配 `*.github.com`）/ `allow_devbox_to_devbox` / `allow_agent_gateway` / `allow_mcp_gateway`；`allow_all=false` + 空列表 = 全禁（`docs_network-policies.md`；来源 https://docs.runloop.ai/docs/network-policies ）
- 数据保留：执行日志 28 天；快照默认永久（计费）；suspended devbox 仍计存储费直到 shutdown

**9. 价格 / 配额（官方数字，`pricing.txt`，来源 https://runloop.ai/pricing ，访问 2026-12-06）**
- 计划：Basic 免费（100GB 免费存储，首月免费）+ 按量计算；**Pro $250/月** + 按量（1TB 免费存储，含 Suspend/Resume、Repo Connections、Beta）；Enterprise 联系销售
- 按小时：Devbox CPU **$0.108 / CPU-hr**；Devbox Memory **$0.0252 / GB-hr**；Blueprint Build **$0.252 / hr**
- 按秒：CPU **$0.00003 / CPU-sec**；Memory **$0.000007 / GB-sec**；Blueprint Build $0.00007/sec
- 存储（按秒）：Devbox Storage $0.0000000951/GB-sec（≈$0.00034236/GB-hr）；Blueprint / Snapshot / Object Storage 均 **$0.000072 / GB-hr**
- Agent Coordination：Active Axon $0.006/axon-hr；Inactive Axon Storage $0.20/GB-month
- **计费口径关键**：只在 `initializing/running/suspending/resuming` 计 CPU+内存；**suspended 不计计算费**（只计存储）——官方称这是为间歇性 agent 负载省钱的机制
- 官方算例：2 vCPU/4GB 每天活跃 8 小时 ≈ **$2.73/天**（2×0.108+4×0.0252=0.3168/hr ×8h），22 工作日 ≈ $56/月计算 + $250 Pro 底费
- 试用配额：3 running devbox / 5 blueprint / 10 snapshot / 3 object；尺寸仅 X Small / Small / Medium；keep-alive 上限 1 小时；$50 额度按 vCPU-sec、GB-sec、disk GB-sec 扣减（`docs_overview_your-runloop-trial.md`）
- 机器尺寸（openapi.json `resource_size_request` 描述）：X_SMALL 0.5vCPU/1GiB/4GiB；SMALL 1/2/4；MEDIUM 2/4/8；LARGE 2/8/16；X_LARGE 4/16/16；XX_LARGE 8/32/16；或 CUSTOM_SIZE 自定义

**10. 区域与账号限制**
- **区域：unknown（无证据）**。全部本地 .md 文档 grep `region|data residen|us-east|eu-west` 无命中；仅 Enterprise 的 "Deploy to VPC" 提到 data residency controls，无具体区域清单
- 架构：默认 `x86_64`（`launch_parameters.architecture`），其他架构值 unknown
- 账号：试用档受上述配额限制；升级需在 dashboard Billing 页操作

**11. 对 Stratix 的判断**
- 作为**全托管 Agent 接入**：**不合适**。它没有 agent 循环、没有任务级 API，Stratix 拿不到「提交任务→拿补丁」的语义。
- 作为**自建 agent 的执行后端**：**可行，且是四家里最顺手的一家**。理由：(a) 生命周期原语齐全，suspend/resume 是官方 Pro 卖点且暂停不计计算费，正好匹配 agent「长时间空闲 + 突发执行」的成本结构；(b) SSE 流式 stdout/stderr 带 `offset` 续读，agent 日志回放可靠；(c) `shell_name` 有状态 shell 避免 agent 每步丢 env/cwd；(d) code_mount 直接把 GitHub 仓库挂进 devbox，省掉 Stratix 自己 clone；(e) Network Policy + Agent Gateway 让 agent 不接触真实密钥。
- 需付代价：Pro 档 **$250/月底费**（Basic 免费但无 suspend/resume）；日志只留 28 天，Stratix 必须自己落地归档；**无 webhook**，状态变更只能轮询 `wait_for_status` 或订阅 eviction SSE；无幂等键，重试需自建去重；resume 后进程不自动恢复，Stratix 需自建「机器重启后重放 agent 步骤」的 reconcile 层；区域信息缺失，多区域/数据驻留需找销售确认。

## 2. Daytona

**1. 类别**：C 类，沙箱基础设施（容器 / Linux VM / Windows / GPU 四类沙箱；官方："Each sandbox runs in isolation, giving it a dedicated kernel, filesystem, network stack, and allocated vCPU, RAM, and disk"）。无 agent 循环。**可作为 Stratix 远程执行后端：可行，且生命周期/持久化语义是四家里最丰富的（含内存态暂停、fork、归档）。**（证据 `/tmp/cloud-group4/daytona/sandboxes.md`；来源 https://www.daytona.io/docs/en/sandboxes ，访问 2026-12-06）
**2. API**：Base URL `https://app.daytona.io/api`（SDK 默认 `DAYTONA_API_URL`；官方 curl 示例 `POST https://app.daytona.io/api/sandbox`）。**注意本地 `openapi.json` 的 `servers` 写的是 `http://localhost:3000`（自托管默认值），不是云端地址**。版本：OpenAPI 3.0.0、`info.version="1.0"`，路径无 `/v1` 前缀；SDK 分 0.x（可自定义 URL）与 2.x（仅连 Daytona Cloud）（证据 `authentication.md`、`regions.md`、`python-sdk.md`；来源 https://www.daytona.io/docs/en/authentication ，访问 2026-12-06）
- 认证：Bearer API Key（组织级、可设过期与 scope）或 CLI JWT + `X-Daytona-Organization-ID` 头。**关键限制：沙箱运行时访问（执行进程/读写文件）不受 scope 约束**——"The organization is the trust boundary for sandbox compute"，组织内任何有效 key 都能操作运行中的沙箱（证据 `api-keys.md`；来源 https://www.daytona.io/docs/en/api-keys ，访问 2026-12-06）
- 自助开通：是。免费试用无需信用卡，送 **$200** 免费计算额度（GPU 沙箱不可用免费额度）（证据 `pricing.txt`、`billing.md`；来源 https://www.daytona.io/pricing ，访问 2026-12-06）
**3. 机器生命周期端点（`openapi.json` `paths`，均无前缀）**
- 创建 `POST /sandbox`；列表 `GET /sandbox`；详情 `GET /sandbox/{id}`；删除 `DELETE /sandbox/{id}`；从 error 恢复 `POST /sandbox/{id}/recover`；扩缩容 `POST /sandbox/{id}/resize`
- 启动/恢复 `POST /sandbox/{id}/start`；暂停 `POST /sandbox/{id}/pause`；停止 `POST /sandbox/{id}/stop`；归档 `POST /sandbox/{id}/archive`；快照 `POST /sandbox/{id}/snapshot`；备份 `POST /sandbox/{id}/backup`；fork `POST /sandbox/{id}/fork`；自动化 `POST /sandbox/{id}/autostop/{interval}`、`/autopause/{interval}`、`/autoarchive/{interval}`、`/autodelete/{interval}`、`/ttl/{ttlMinutes}`；快照管理 `POST /snapshots`、`POST /snapshots/{id}/activate`、`/deactivate`、`DELETE /snapshots/{id}`
- 状态枚举（`SandboxState`）：`creating / pulling_snapshot / building_snapshot / pending_build / starting / started / stopping / stopped / pausing / paused / resuming / archiving / archived / restoring / snapshotting / forking / resizing / error / build_failed / destroying / destroyed / unknown`。**能力按沙箱类别不同**：容器沙箱**不支持 pause 与 fork**（stop 清内存、保留文件系统）；Linux VM / Windows 支持 pause（保留内存）、fork、热快照；GPU 沙箱 ephemeral（stop 即删除）（`sandboxes.md` 生命周期表）
**4. 命令执行 / 流式日志 / 取消**：执行经沙箱内 **toolbox** 代理，只有 SDK 方法、HTTP 路径未公开——`process.exec(command, cwd, env, timeout)` 同步返回 `exit_code/result/artifacts`；`process.code_run()`；`create_session` + `execute_session_command(run_async=True)` 有状态后台会话；PTY `create_pty_session` / `connect_pty_session` / `kill_pty_session`。默认 shell 为 zsh（默认快照），后台进程不重定向输出会阻塞 exec。流式日志：`get_session_command_logs_async(..., on_stdout, on_stderr)` 回调实时流，文档提示阻塞回调会导致 **WebSocket** 断连；另有 `get_entrypoint_logs_async`。取消：`delete_session(session_id)`、`kill_pty_session`；`request_timeout` 仅客户端等待、**不取消**命令；exec `timeout` 到期是否杀进程：**unknown**（只写 "Maximum time to wait"）。官方坑：沙箱内 `nproc`/`os.cpu_count()` 可能报宿主机核数（证据 `python-sdk_sync_process.md`、`log-streaming.md`；来源 https://www.daytona.io/docs/en/log-streaming ，访问 2026-12-06）
**5. 文件与产物**：上传 `upload_file` / `upload_files` / `upload_file_stream`；下载 `download_file`（默认超时 30 分钟）/ `download_files` / `download_file_stream`（进度回调、可取消）；`find_files` / `search_files` / `list_files` / `move_files` / `replace_in_files` / `set_file_permissions` / `get_file_info`（证据 `python-sdk_sync_file-system.md`；来源 https://www.daytona.io/docs/en/python-sdk_sync/file-system ，访问 2026-12-06）
- 目录同步：**unknown（无证据）**——无 rsync/目录级同步 API；可用 Git 代替（`git.clone/pull/add/commit/push/status/checkout`，`python-sdk_sync_git.md`）。快照：冷快照（文件系统）/ 热快照（文件系统+内存，仅 VM），可从快照创建任意数量沙箱，Warm Pool 预热池（`snapshots.md`）。持久化三层：文件系统 / 内存 / 外部存储（Volumes `POST /volumes`、挂载外部存储）（`persistence.md`；来源 https://www.daytona.io/docs/en/persistence ，访问 2026-12-06）
**6. 状态与观测**：轮询 `GET /sandbox/{id}` 返回 `state`、`desiredState`、`errorReason`、`recoverable`、`lastActivityAt`。**Webhook：有**，经 Svix（`POST /webhooks/organizations/{id}/initialize`、`/app-portal-access`）；事件 `sandbox.created`、`sandbox.state.updated`（含 `oldState/newState`）、`snapshot.created/state.updated/removed`、`volume.created/state.updated`；Dashboard 可看每次投递；组织未启用需邮件 support。签名校验/重试策略：**unknown**（证据 `webhooks.md`；来源 https://www.daytona.io/docs/en/webhooks ，访问 2026-12-06）
- 日志：`GET /sandbox/{id}/build-logs`、`/build-logs-url`；进程日志经 toolbox 拉取；**执行日志保留期 unknown**。可观测：OTel `GET /sandbox/{id}/telemetry/logs|traces|metrics`、`PUT /organizations/{id}/otel-config`；审计日志 `GET /audit/organizations/{id}`；用量 `GET /organizations/{id}/usage`。官方建议用 webhook 替代轮询以省 rate limit（`limits.md`）
**7. 超时 / 并发 / 幂等 / reconcile**：默认自动停机——容器/GPU 沙箱 **15 分钟不活动 auto-stop**，且"triggers even if there are internal processes running"；VM 沙箱 **60 分钟 auto-pause**；容器沙箱停止 **7 天后 auto-archive**（上限 30 天）；auto-delete 与 wall-clock TTL 默认关（`ttlMinutes` 到期即销毁，含 stopped/paused/archived）；auto-stop 与 auto-pause 互斥，`0` = 永不自动停（`persistence.md`、`sandboxes.md`）。创建可能排队：`queueTimeout`（分钟，等 runner 分配）（`openapi.json`）
- 并发上限（`limits.md`；来源 https://www.daytona.io/docs/en/limits ，访问 2026-12-06）：组织 tier 共享资源池 vCPU/RAM/存储——Tier 1（邮箱验证）10/10GiB/30GiB；Tier 2（绑卡+$25）100/200GiB/300GiB；Tier 3（$500）250/500GiB/2000GiB；Tier 4（每 30 天 $2000）500/1000GiB/5000GiB（Tier 1 内存官方两表不一致：10GiB vs 20GiB）。每分钟限速 API 请求/沙箱创建/生命周期：T1 10,000/300/10,000；T2 20,000/400/20,000；T3 40,000/500/40,000；T4 50,000/600/50,000；响应头 `X-RateLimit-Remaining-*`、`Retry-After-*`，超限 429
- **幂等键：unknown（无证据）**——`openapi.json` 全库 0 处 idempotency，`POST /sandbox` 无相关 header；弱替代：`labels`、`name`（未传 name 时用 ID 当 name）。重启后 reconcile：**VM 沙箱可恢复进程**——pause 保留内存，"Resume continues all processes from the point they were frozen"；fork 可复制文件系统+内存；**容器沙箱不能**（stop 清内存）；error 态 `recoverable=true` 时可 `recover`（`persistence.md`）
**8. 隔离与数据保留**：每沙箱独享内核/文件系统/网络栈/vCPU/RAM/磁盘；**底层虚拟化技术与合规认证（SOC2/HIPAA/GDPR）unknown**——本地资料 grep `firecracker|gvisor|SOC 2|HIPAA|GDPR` 零命中。网络出口：沙箱级防火墙 `networkAllowList`(CIDR) / `domainAllowList`(通配域名) / `networkBlockAll` / `outboundProxyUrl`，可运行中修改（`POST /sandbox/{id}/network-settings`）；**Tier 1/2 网络受限且不能在沙箱级覆盖**，Tier 3/4 默认全开放可逐沙箱收紧（`network-limits.md`；来源 https://www.daytona.io/docs/en/network-limits ，访问 2026-12-06）
- 密钥：组织级 Encrypted Secrets（`/secret`）经创建参数 `secrets` 注入；manager key（`manage:api_keys`）可运行时签发子 key。保留：stopped/paused/archived 沙箱保留到手动删除（或 auto-archive/auto-delete/TTL）；沙箱删除后其快照仍保留并计存储费（`billing.md`）
**9. 价格 / 配额（`pricing.txt`、`billing.md`，来源 https://www.daytona.io/pricing ，访问 2026-12-06）**：vCPU **$0.0504/h**；内存 **$0.0162/GiB-h**；存储 **$0.000108/GiB-h**（前 5GiB 免费）；Windows $0.0858/vCPU-h；macOS $0.0082/core-h；GPU 抢占式 $0.57–$5.17/h、按需 $0.99–$8.99/h（RTX 4090 → B300）。**全部按秒计费、无月底费**。计费口径：creating/starting/stopping/pausing 与 started 同价；**stopped 与 paused 只收磁盘费、内存不收费**；**archived 与 deleted 完全不计费**（来源 https://www.daytona.io/docs/en/billing ，访问 2026-12-06）
- 自算算例：2 vCPU/4GiB = 2×0.0504+4×0.0162 ≈ **$0.1656/h** ≈ $1.32/天（活跃 8h）。配额：见第 7 点 tier 表；GPU 配额独立（earth region）；BYOC 自定义区域无并发上限；初创最高 $50k 额度；Enterprise（更大限额/SSO/审计日志/BYOC）联系销售
**10. 区域与账号限制**：共享区域仅 **`us`** 与 **`eu`** 两个（`regions.md`；来源 https://www.daytona.io/docs/en/regions ，访问 2026-12-06）；共享 GPU 属逻辑 `earth` 区域，**忽略区域偏好**由平台调度。Dedicated region（销售开通）与 Custom region（BYOC 自带机器）。账号：Tier 1–2 网络受限不可覆盖；高级限额靠充值解锁（$25/$500/$2000）；SSO/SCIM（WorkOS）、OIDC IdP、组织角色
**11. 对 Stratix 的判断**
- 全托管 Agent 接入：**不合适**（无 agent 循环/任务级 API）。自建 agent 执行后端：**可行，综合最推荐**——(a) 单价最低且无月底费，paused 只收磁盘费、archived 免费；(b) VM 沙箱 pause **保留进程内存**，resume 后长任务直接续跑，reconcile 成本远低于其他家；(c) `sandbox.state.updated` webhook 可做事件驱动编排；(d) 有状态会话 + 实时日志回调 + PTY；(e) 容器/VM/Windows/GPU 多类别 + fork + warm pool
- 需付代价：(a) 默认 15 分钟 auto-stop **即使有进程在跑也停机**，必须显式 `autoStopInterval=0` 或调大；(b) Tier 1/2 网络受限不可覆盖，agent 要自由 `pip install`/`git clone` 须升 Tier 3（$500 充值）；(c) 运行时访问不受 key scope 约束，key 泄露 = 全组织沙箱可操作；(d) 容器沙箱不支持 pause，要内存续跑必须用 VM 沙箱；(e) 无幂等键；进程执行只能依赖 SDK（toolbox HTTP 路径未公开）；(f) 虚拟化技术与合规认证 unknown；(g) 仅 us/eu 两区域

## 3. E2B

**1. 类别**：C 类，沙箱基础设施（Firecracker microVM，"isolated Linux VM for your agent"）。无 agent 循环；**仅 CPU、无 GPU**（llms.txt 索引："E2B sandboxes are CPU-only ... BYOC does not change this"）。**可作为 Stratix 远程执行后端：可行，是四家里「幂等创建 + 事件 API/webhook + 后台命令跨进程重连」文档最完整的一家。**（证据 `/tmp/cloud-group4/e2b/sandbox.md`、`llms.txt`、`security.md`；来源 https://docs.e2b.dev/sandbox ，访问 2026-12-06）
**2. API**：Base URL `https://api.e2b.app`（Platform API）；沙箱内端点（envd）在 `sandbox.e2b.app`，用 `E2b-Sandbox-Id` + `E2b-Sandbox-Port` 头定位沙箱。OpenAPI 3.1.0、`info.version="0.1.0"`；路径分旧版 `/sandboxes` 与推荐版 `/v2/sandboxes`（旧版创建官方标注 "Use POST /v2/sandboxes instead"）。认证：请求头 `X-API-Key`（key 前缀 `e2b_`，Console 创建）。自助开通：是，Hobby **无需信用卡**（少数账号需一次性 $5 验证，$5 计入额度）（证据 `api-reference_sandboxes_create-sandbox-v2.md`、`api-key.md`、`pricing.txt`；来源 https://docs.e2b.dev/api-reference/sandboxes/create-sandbox-v2 ，访问 2026-12-06）
**3. 机器生命周期端点**：创建 `POST /v2/sandboxes`（推荐）/ `POST /sandboxes`（旧）；列表 `GET /v2/sandboxes`（分页）/ `GET /sandboxes`（>5000 个返回 400）；详情 `GET /sandboxes/{id}`；暂停 `POST /sandboxes/{id}/pause`；连接/自动恢复 `POST /v2/sandboxes/{id}/connect`；暂停保留期 `PUT /sandboxes/{id}/paused-retention`；快照列表 `GET /snapshots`；日志 `GET /v2/sandboxes/{id}/logs`；指标 `GET /sandboxes/metrics`。Resume / Kill / Fork / Create snapshot / Set timeout / Refresh / Update network 本地资料**只有操作名、无确切路径**（官方 API Reference 索引见 `llms.txt` 210–232 行；来源 https://docs.e2b.dev/llms.txt ，访问 2026-12-06）
- 状态：Running / Paused / Snapshotting / Killed（`sandbox_persistence.md` 状态图）。创建参数（`NewSandboxV2`）：`templateID`、`timeout`（默认 **300** 秒）、`cpuCount`/`memoryMB`（不超过模板上限）、`autoPause`、`autoPauseMemory`、`autoResume`、`pausedRetentionSeconds`、`allow_internet_access`、`network`、`metadata`
**4. 命令执行 / 流式日志 / 取消**：`commands.run(cmd, {background, timeoutMs, envs, onStdout, onStderr})`；默认 shell `/bin/bash -l -c`，可用 `shell` 选项换成任意解释器。**命令超时默认 60 秒，到期会杀掉进程（即使 `background: true`）**，`timeoutMs: 0` 关闭。流式输出靠回调，SDK 每 50 秒发 keepalive，但"No single connection is guaranteed that long, so build your client to reconnect"。取消：`command.kill()`。**后台命令在 SDK 断开后继续跑**（直到沙箱 timeout），可从另一进程用 `Sandbox.connect(sandboxId)` + `commands.connect(pid)` + `wait()` 重连；但流式 stdout 只发给启动它的进程，官方建议输出重定向到文件。stdin：`streamInput` / `sendStdin`（证据 `commands.md`、`commands_streaming.md`、`commands_background.md`；来源 https://docs.e2b.dev/commands/streaming ，访问 2026-12-06）
**5. 文件与产物**：`files.write`（支持流式上传、不缓冲，可选 gzip）、`files.read`、可生成限时预签名上传 URL；"Upload directory / multiple files" 是客户端循环逐文件上传，**不是服务端目录同步——目录级同步 unknown（无证据）**。目录监听 WatchDir/CreateWatcher。快照：`createSnapshot()` 捕获文件系统+内存，默认含内存，`mode: 'filesystem'` 仅文件系统；模板（Template）= 预构建基础镜像；Team Volumes 持久卷（证据 `filesystem_upload.md`、`sandbox_snapshots.md`；来源 https://docs.e2b.dev/filesystem/upload ，访问 2026-12-06）
**6. 状态与观测**：轮询 `GET /sandboxes/{id}`、`Sandbox.list()`（按 state/metadata/template/开始时间过滤、分页）。**生命周期事件 API**：`GET https://api.e2b.app/events/sandboxes/{id}` 与 `GET /events/sandboxes?limit&offset&orderAsc&types`，事件默认保留 **7 天**；类型 `sandbox.lifecycle.created / updated / paused / resumed / checkpointed / killed`，`eventData` 含 `kill_reason`、`pause_mode`、`resume_mode`。**Webhook：有**——用 API key 调 `https://api.e2b.app/events/webhooks` 注册（url + `signatureSecret`），可 CRUD；签名头 `e2b-signature` = base64(sha256(secret + payload)) 去掉末尾 `=`。日志：`GET /v2/sandboxes/{id}/logs`（`cursor` 毫秒时间戳、`limit` 最大 1000、`direction`）；指标 `GET /sandboxes/metrics`（证据 `sandbox_lifecycle-events-api.md`、`sandbox_lifecycle-events-webhooks.md`；来源 https://docs.e2b.dev/sandbox/lifecycle-events/webhooks ，访问 2026-12-06）
**7. 超时 / 并发 / 幂等 / reconcile**：沙箱 `timeout` 到期后默认 `onTimeout: "kill"`，可设 `"pause"`；`autoResume` 默认 false（按请求自动恢复）；连续运行上限 **Hobby 1 小时 / Pro 24 小时**，pause+resume 后重置；暂停保留期 `pausedRetention` 1 小时–100 年，**默认无限期直到 kill**。并发上限见第 9 点；API 限速按「项目 × 端点」Hobby 10 req/s、Pro 20 req/s，超限 429 + `Retry-After`（证据 `sandbox_persistence.md`、`billing.md`；来源 https://docs.e2b.dev/sandbox/persistence ，访问 2026-12-06）
- **幂等键：有**——`POST /v2/sandboxes` 支持 `Idempotency-Key` 头（团队级、1–255 位 `[a-z0-9-]`），匹配重试重放已完成响应，参数不同返回 409 `idempotency_request_mismatch`，进行中 409 `idempotency_in_progress`，结果未知 422 `idempotency_outcome_unknown`；模板构建 v2 也支持。响应头 `Should-Retry: true` 表示可安全重试
- 重启后 reconcile：pause 保留**文件系统 + 内存**，resume 约 **1 秒**，pause 约 **4 秒/GiB RAM**；进程与变量原样恢复。例外：暂停时沙箱无响应（`envdUnresponsiveAtPause: true`）则只能 `memory: false` 冷启动（进程丢失）；pause 被节点拒绝时返回 503 且沙箱继续运行，不丢状态（`sandbox_persistence.md`）
**8. 隔离与数据保留**：每沙箱一个 **Firecracker microVM**、独立内核、hypervisor 隔离；**SOC 2 Type II**（Trust Center trust.e2b.dev，签约主体 FoundryLabs, Inc.）；托管沙箱跑在 Google Cloud（默认 `us-west1`）与 AWS（`us-west-2`/`us-east-1`），存储用云厂商默认静态加密，E2B 不自持密钥。出口 IP **临时轮换、任何档位都不提供固定 IP/CIDR**；可用 `allow_internet_access`、每沙箱 allow/deny 列表、自建代理隧道；Secrets 在沙箱外注入出站 HTTPS。BYOC（AWS/GCP/Azure）仅 Enterprise。保留：事件 7 天；暂停沙箱默认无限期（证据 `security.md`、`faq_egress-ip-ranges.md`；来源 https://docs.e2b.dev/faq/security-and-compliance 、 https://docs.e2b.dev/faq/egress-ip-ranges ，访问 2026-12-06）
**9. 价格 / 配额（`pricing.txt`、`billing.md`；来源 https://e2b.dev/pricing ，访问 2026-12-06）**：vCPU **$0.000014/vCPU-秒 = $0.0504/h**；RAM **$0.0000045/GiB-秒 = $0.0162/GiB-h**；磁盘免费。**只在运行中计费**："Once a sandbox is paused, killed or times out, compute billing stops immediately"。自算算例：2 vCPU/4GiB ≈ **$0.1656/h** ≈ $1.32/天（活跃 8h）
- 计划：**Hobby** $0/月 + 一次性 $100 额度、10 并发、单沙箱最长 1 小时、8 vCPU/8GiB、10GiB 盘；**Pro** $150/月 + 用量、100 并发、24 小时、20GiB 盘；Pro+ $650/月（600 并发）、Pro++ $1,150/月（1,100 并发）；SSO 加购 $300/月/工作区；**Enterprise $2,000/月起**。模板 vCPU 为 1 或偶数，RAM 偶数 MiB ≥128；默认模板 `base` 2 vCPU/512MiB。创建速率 Hobby 1/s、Pro 5/s；每项目可设月消费上限（`billing.md`）
**10. 区域与账号限制**：区域 **US（GCP us-west1，默认）/ US West（AWS us-west-2）/ US East（AWS us-east-1）/ EU（GCP europe-west1）/ APAC（GCP asia-southeast1）**；除默认 US 外全部需联系 support 开通，EU/APAC 还需绑定支付方式；平台可能跨多个 GCP 区域调度、不保证固定（`faq_eu-region.md`、`faq_egress-ip-ranges.md`；来源 https://docs.e2b.dev/faq/eu-region ，访问 2026-12-06）
**11. 对 Stratix 的判断**
- 全托管 Agent 接入：**不合适**（无 agent 循环/任务级 API）。自建 agent 执行后端：**可行，推荐第二**——(a) `Idempotency-Key` 是四家唯一有官方幂等创建的，Stratix 重试/去重成本低；(b) 事件 API + webhook 双通道，`kill_reason`/`pause_mode` 便于 reconcile；(c) 后台命令跨进程重连（sandboxId + pid）正是「agent 步骤可恢复」的语义；(d) pause 保留内存且不计费，resume 约 1 秒；(e) Firecracker + SOC 2 Type II 有据可查
- 需付代价：(a) **无 GPU**；(b) 命令默认 60 秒超时会杀进程，agent 长任务必须显式 `timeoutMs: 0`；(c) Hobby 单沙箱 1 小时上限，长会话需 Pro（$150/月）并配置 `onTimeout: pause`；(d) 默认 US 区域，EU/APAC 需人工开通，无固定出口 IP——要访问 Stratix 私有仓库/内部 API 时需自建代理；(e) 流式 stdout 只送达启动进程，日志归档必须自己写文件；(f) 暂停沙箱默认永不清理，不设 `pausedRetention` 会无限积累（虽不计计算费）；(g) 目录级同步、Resume/Kill/Fork 的确切路径本地资料缺失

## 4. Modal

**1. 类别**：C 类，通用 Serverless 计算平台（Functions / Inference / Training）下的 **Sandboxes** 产品（"secure containers for executing untrusted code"，官网定位 "Isolated environments for coding agents, RL rollouts, and untrusted code"）。无 agent 循环。**可作为 Stratix 远程执行后端：可行但最重——它是 SDK 优先的平台，不是 REST API 优先的沙箱服务。**（证据 `/tmp/cloud-group4/modal/sandboxes.md`、`pricing.txt`；来源 https://modal.com/docs/guide/sandboxes ，访问 2026-12-06）
**2. API**：**本地资料无 REST Base URL / OpenAPI**；官方立场："Only the official SDKs are currently considered to be stable. Any other public interfaces are undocumented, subject to change without warning"。Python SDK 为主，**JavaScript/Go SDK 标 Beta**（未达功能对齐，定义 Function 仍仅 Python）（证据 `feature-maturity.md`、`sdk-javascript-go.md`；来源 https://modal.com/docs/guide/sdk-javascript-go ，访问 2026-12-06）
- 认证：**unknown**——本地文档未出现凭证形式/请求头；仅知所有方法 `client=None` 时用环境客户端 `Client.from_env()`。自助开通：是，Starter **$0 + 按量**，每月赠 $30 额度，含 3 席位（`pricing.txt`；来源 https://modal.com/pricing ，访问 2026-12-06）
**3. 机器生命周期（无 HTTP 端点，全部为 SDK 方法，证据 `Sandbox.md`、`sandbox-persistence.md`）**：创建 `Sandbox.create(app=...)`（容器异步启动）；重连 `Sandbox.from_id(sandbox_id)`（不做服务端校验）、`Sandbox.from_name`、`Sandbox.list(tags=)`、`hydrate`、`detach`（仅断客户端）；等待 `wait` / `wait_until_ready` / `poll`；终止 `terminate(wait=False)`（幂等，"no-op if already finished"）；暂停/恢复仅 **Persistent Sandbox（alpha）**：创建时 `_experimental_persistent=True`，然后 `_experimental_pause()` / `_experimental_resume()`
- 事件序列：**Created → Scheduled → Started → Ready（探针通过）→ Finished**；Finished 后不能再 exec。超 24 小时的会话官方建议用文件系统快照 + 新沙箱接力，而非长驻
**4. 命令执行 / 流式日志 / 取消**：`sb.exec(*args, stdout=PIPE, stderr=PIPE, timeout=None, workdir, env, secrets, pty=False)` 返回 `ContainerProcess`（`stdout`/`stderr`/`stdin` 流、`poll`、`wait`、`returncode`）；`timeout` "caps how long the command can run"，默认无（受沙箱寿命约束）。流式：直接迭代 `p.stdout`（按行或按块），`StreamType.PIPE/STDOUT` 或丢弃；性能：单次 exec 最快 3 ms，每沙箱约 150–200 exec/s，**官方建议并发 exec ≤ 16**。入口进程日志 `sb.stdout`/`sb.stderr`，`logs.fetch(since, until)` / `logs.tail(entries=100)`（**exec 的输出不在入口日志里**）。**无独立的进程 kill API（unknown）**，只能靠 exec timeout 或终止整个沙箱；`terminate` 发 SIGKILL，返回码 137（证据 `sandbox-spawn.md`、`ContainerProcess.md`、`Sandbox.md`；来源 https://modal.com/docs/guide/sandbox-spawn ，访问 2026-12-06）
**5. 文件与产物**：Filesystem API——`read_bytes/text`、`write_bytes/text`、`copy_from_local` / `copy_to_local`（**单文件**）、`list_files`、`make_directory`、`remove(recursive=True)`、`stat`、`watch`；**读上限 5GB、写无限制**。目录级：仅镜像构建期 `Image.add_local_dir(local, remote, copy=True)`，**运行时目录同步 unknown（无证据）**。Volumes（分布式文件系统，可子目录挂载；官方警告不要「每沙箱一个 Volume」）、CloudBucketMount（S3 等，用于数据驻留）。快照四类：文件系统快照（增量、可 fork 出数百沙箱/秒）、目录快照、**内存快照（alpha，`_experimental_snapshot()`）**、Exit 快照（退出时自动，仅文件系统，单次变更 ≤ 256GiB）（证据 `sandbox-files.md`、`sandbox-snapshots.md`；来源 https://modal.com/docs/guide/sandbox-snapshots ，访问 2026-12-06）
**6. 状态与观测**：轮询 `poll()`（运行中返回 None，否则退出码）、`wait()`、`list()`、`set_tags`/`get_tags`；日志 `logs.tail/fetch`（仅入口进程）；Dashboard 实时指标/日志（Starter 起）。**Webhook / 事件流：unknown（无证据）**——本地全部文档里 "webhook" 只出现在 Web Functions（入站 HTTP 端点）与 webhook-proxy-auth，**没有沙箱生命周期的 webhook 或事件订阅 API**；只有文档里的「lifecycle events」概念列表，不可订阅
**7. 超时 / 并发 / 幂等 / reconcile**：沙箱默认最长寿命 **5 分钟**，`timeout` 最大 **24 小时**；`idle_timeout` 按「有 exec 在跑 / stdin 在写 / 有开放 TCP 隧道」判定活跃；Persistent 沙箱每会话最长 1 小时、空闲 5 分钟自动 pause（可调至 24 小时），pause 时正在跑的 exec 最多宽限 `drain_timeout_secs`=60 秒（证据 `sandboxes.md`、`sandbox-persistence.md`；来源 https://modal.com/docs/guide/sandbox-persistence ，访问 2026-12-06）
- 并发/限速（`sandbox-scale.md`；来源 https://modal.com/docs/guide/sandbox-scale ，访问 2026-12-06）：**Starter 50 沙箱/s、250 并发、10 GPU；Team 500/s、10,000 并发、50 GPU；Enterprise ≥500/s、默认 100,000 并发**；不限不计费启动/恢复；资源默认 0.125 核/128MiB，上限 64 核/512GiB/512GiB 盘/8 GPU；快照创建 1,500/s、恢复 Team 500/s（Starter 50/s）
- **幂等键：unknown/无**——本地资料无 Idempotency-Key；弱替代：**Named Sandbox**（同一 App 内一个名字只能有一个运行中沙箱，重名抛 `AlreadyExistsError`），但 Persistent 沙箱不支持命名。重启后 reconcile：默认 ephemeral，终止即丢全部状态；Persistent 沙箱（alpha）pause **只保留文件系统、不保留内存**（内存支持计划 2027 Q1），resume 约 100ms，需显式 `_experimental_resume()` 否则 exec 抛 `SandboxPaused`；**paused 期间是否计费 unknown**（本地资料只有 "Does not limit or bill sandbox startups or resumes"，未说明暂停时存储/身份是否收费）；内存快照可恢复进程但**限制多**：快照会终止原沙箱、关闭所有 TCP 连接、exec 运行中不能快照、exec 启动的后台进程不能正确恢复、需同一实例类型、不能 pin 区域、不支持 GPU
**8. 隔离与数据保留**：两种运行时——**gVisor**（用户态实现 Linux syscall）或 **VM**（独立内核 + KVM 硬件虚拟化）；沙箱默认无权访问 Modal Workspace 其他资源，爆炸半径限于沙箱。网络：`block_network`、`outbound_cidr_allowlist`、`outbound_domain_allowlist`、`inbound_cidr_allowlist`、隧道加密、`encrypted_ports`、`set_outbound_policy`；可注入 OIDC 身份 token。合规：**SOC 2 Type II、GDPR（DPA）、HIPAA（仅 Enterprise；Images/内存快照/用户代码不在 PHI 范围内）**（Trust Center trust.modal.com）；支持客户自持加密密钥。保留（`security.md`）：沙箱日志 **Starter 1 天 / Team 30 天 / Enterprise 可配**；文件系统/目录快照 **30 天**（可改可永久）；内存快照 **7 天**不可延；Volumes/Images 直到手动删除（证据 `sandbox-security-and-isolation.md`、`security.md`；来源 https://modal.com/docs/guide/security ，访问 2026-12-06）
**9. 价格 / 配额（`pricing.txt`、`sandbox-resources.md`、`region-selection.md`；来源 https://modal.com/pricing ，访问 2026-12-06）**：沙箱 CPU **$0.00003942/物理核-秒**（1 物理核 = 2 vCPU，≈ **$0.0710/vCPU-h**）；内存 **$0.00000667/GiB-秒 ≈ $0.0240/GiB-h**；官方注 "Sandboxes are billed at non-preemptible rates of 3x list price"；计费取 `max(request, actual)`，下限 0.125 核/128MiB；Volumes $0.09/GiB-月（每月 1TiB 免费）；出口流量 $0.04/GiB（Starter 1TiB/Team 10TiB/Enterprise 100TiB 免费）
- 自算算例：2 vCPU/4GiB 不 pin 区域 ≈ 0.141912 + 4×0.024012 = **$0.238/h** ≈ $1.90/天（活跃 8h）；**pin 区域加价：宽区域 1.15×、窄区域 1.75×**。计划：Starter $0 + 计算（$30/月额度）；Team $250/月 + 计算（$100/月额度，SSO/SCIM、环境预算、静态 IP 代理）；Enterprise 定制（审计日志、HIPAA）。配额见第 7 点
**10. 区域与账号限制**：多云全球池；默认所有请求经 **Virginia（`us-east`）控制面**，沙箱生命周期请求（create/terminate）也走 `us-east`，数据面（exec 输入输出、隧道）直达容器所在区域。可选容器区域：`us`（us-east/central/south/west）、`eu`（eu-west/north/south）、`ap`（jp/kr/au/in、ap-northeast/southeast/south）、`uk`；pin 区域严格不迁移但容量池变小且加价。**持久存储（Images/Volumes/Secrets/快照）一律在美国**；要满足数据驻留需用 Cloud bucket mounts（`data-residency.md`、`region-selection.md`；来源 https://modal.com/docs/guide/data-residency ，访问 2026-12-06）
**11. 对 Stratix 的判断**
- 全托管 Agent 接入：**不合适**（无 agent 循环/任务级 API）。自建 agent 执行后端：**可行但代价最高**——(a) 规模上限最大（Team 10,000 并发、Enterprise 100,000），批量派单最从容；(b) 弹性计费 `max(request, actual)` 对间歇负载便宜；(c) 合规最全（SOC 2 + GDPR + HIPAA），区域最多（含 jp/kr/au/in）；(d) gVisor/VM 双运行时可按安全需求选
- 需付代价：(a) **无稳定 REST API，只能走 Python 为主、JS/Go 仍 Beta 的 SDK**，Stratix 若非 Python 技术栈则集成风险高；(b) **无 webhook/事件流**，状态只能轮询 `poll()`；(c) 无幂等键；(d) pause/resume 仍是 alpha（实验性 API，可能改名），且不保留内存；内存快照也是 alpha 且限制多；(e) 默认 5 分钟寿命，长任务必须显式设 `timeout`；(f) 入口日志 Starter 只留 1 天，且 exec 输出不在其中，日志归档必须自己做；(g) pin 区域加价 1.15–1.75×，持久存储固定在美国；(h) 无独立进程 kill，取消粒度只能是整沙箱

## 5. 未知项汇总（unknown）

（「—」表示该项有官方证据；每格为本地资料无证据、需实测或问销售的点）

| 评审项 | Runloop | Daytona | E2B | Modal |
| - | - | - | - | - |
| 2 API / 认证 | — | toolbox 执行的 HTTP 路径未公开 | — | REST Base URL / OpenAPI；认证凭证形式 |
| 3 生命周期端点 | — | — | Resume / Kill / Fork / Create snapshot / Set timeout 的确切路径 | — |
| 4 执行 / 取消 | — | exec `timeout` 到期是否杀进程 | — | 独立进程 kill API |
| 5 文件 / 目录同步 | 目录同步 | 目录同步 | 目录同步 | 运行时目录同步 |
| 6 观测 | webhook | webhook 签名校验 / 重试策略；执行日志保留期 | — | webhook / 事件流 |
| 7 幂等 / 并发 | 幂等键；付费档并发上限 | 幂等键 | — | 幂等键 |
| 8 隔离 / 合规 | — | 底层虚拟化技术；SOC 2 / HIPAA / GDPR | — | — |
| 9 价格 | — | — | — | Persistent 沙箱 paused 期间是否计费 |
| 10 区域 | 区域清单；非 x86_64 架构 | — | — | — |

**按格计**（一格可含多个点）：Daytona 6 格、Modal 6 格、Runloop 4 格、E2B 2 格。**按项计**：第 5 项「目录级同步」**四家全缺（4/4）**——没有一家提供服务端目录同步 API；其次第 7 项「幂等键」三家缺（3/4），仅 E2B 的 `POST /v2/sandboxes` 支持 `Idempotency-Key`。

**共性缺口（不是 unknown，而是四家都没有）**：(a) agent 循环/任务级 API；(b) 服务端目录同步；(c) 进程级取消的统一语义（Runloop 有 `kill`，Daytona 有 `delete_session`，E2B 有 `command.kill()`，**Modal 没有**）；(d) 默认自动停机会打断长任务（Runloop keep-alive 默认 1 小时、Daytona 容器 15 分钟 auto-stop、E2B Hobby 1 小时、Modal 默认 5 分钟）。

**方法学限制**：全部结论仅基于本地抓取的官方文档（2026-12-06），未注册、未实测；价格为抓取值。官方文档自身不一致处已标注：Daytona Tier 1 内存 10GiB/20GiB 两表不一；E2B 沙箱 `timeout` API 默认 300 秒而 SDK 示例注释写 10 分钟。

## 6. 作为 Stratix 远程执行后端的排序

**排序（仅基于官方文档，未实测）：Daytona > E2B > Runloop > Modal**

| 排名 | 厂商 | 一句话理由 | 月成本自算（2 vCPU/4GiB × 8h × 22 天，不含区域加价） |
| - | - | - | - |
| 1 | Daytona | 单价最低、无月费、VM 沙箱 pause 保留内存、有 webhook | ≈$29 + $0 月费（Tier 1 可跑，但自由联网需 Tier 3 充 $500） |
| 2 | E2B | 唯一有幂等键、事件 API + webhook、后台命令跨进程重连 | ≈$29 + $0（Hobby，单沙箱 ≤1h）或 +$150（Pro，24h） |
| 3 | Runloop | SSE 日志可续读、有状态 shell、仓库直接挂载；但 suspend 需 Pro、无 webhook | ≈$56 + $250（Pro；Basic 不能 suspend/resume） |
| 4 | Modal | 规模 / 合规 / 区域最强；但无稳定 REST、JS/Go SDK Beta、无 webhook、pause 为 alpha | ≈$42 + $0（Starter）或 +$250（Team）；pin 区域再 ×1.15–1.75 |

**理由展开**：
- **Daytona 第一**：同样的 2 vCPU/4GiB 配置，Daytona 与 E2B 单价相同（$0.1656/h）且 Daytona 无月费；它是四家唯一同时具备「pause 保留内存（VM 沙箱）+ webhook 状态事件 + 归档不计费 + fork」的。对 Stratix 而言，agent 的长任务在 pause/resume 后可以直接续跑，reconcile 层最薄。扣分项是 Tier 1/2 网络受限不可覆盖（agent 装依赖会失败）、运行时访问不受 key scope 约束、仅 us/eu。
- **E2B 第二**：`Idempotency-Key` + 生命周期事件 API（含 `kill_reason`）是「可靠重试 + 事后审计」的硬基础，Daytona 没有幂等键；后台命令跨进程重连的语义最清晰；Firecracker + SOC 2 Type II 有据。排在 Daytona 之后是因为无 GPU、Hobby 单沙箱 1 小时上限、Pro 有 $150 月费、区域需人工开通、流式日志只送达启动进程。
- **Runloop 第三**：API 最贴近「agent 底座」（SSE 日志带 `offset` 续读、`shell_name` 有状态 shell、`code_mount` 直挂 GitHub 仓库、Network Policy + Agent Gateway 隔离密钥），Enterprise 可 Deploy to VPC。但同样配置单价是 Daytona/E2B 的 **1.9 倍**（$0.3168 vs $0.1656），suspend/resume 必须 Pro $250/月，无 webhook，区域 unknown——性价比落后。
- **Modal 第四**：并发上限（Team 10,000 / Enterprise 100,000）、合规（SOC 2 + GDPR + HIPAA）、区域（含 jp/kr/au/in）、弹性计费都是四家最强，适合超大规模批量派单。但「无稳定 REST API + JS/Go SDK Beta + 无 webhook + pause alpha」四个约束叠加，作为通用执行后端的集成风险与长期维护成本最高；仅当 Stratix 本身是 Python 栈或需要 HIPAA/万级并发时才往前排。

**无论选哪家，Stratix 都要自建的层**：(a) agent 循环与任务编排（四家都只是「机器」）；(b) 代码进出（目录同步四家全缺——用 Git 或逐文件上传）；(c) 日志归档（保留期：Runloop 28 天 / Daytona unknown / E2B 事件 7 天 / Modal 1–30 天）；(d) 关掉或调大默认自动停机，避免长任务被打断；(e) 幂等去重（除 E2B 外都要自己做，可用 metadata/labels/name 做弱幂等）。

**建议的下一步（PoC 验证点，不在本次只读范围内）**：先用 Daytona（$200 免费额度）与 E2B（$100 免费额度）各做一个最小 agent 步骤执行回路，实测四件事：pause/resume 后进程是否真的存活；exec 取消是否真的杀掉子进程树；webhook 延迟与丢失时的轮询兜底；Tier/ Hobby 档下 `pip install` 与 `git clone` 是否被网络策略拦截。Runloop 与 Modal 作为对照，仅在前两家不满足需求（需 VPC 部署 / HIPAA / 万级并发）时再评估。
