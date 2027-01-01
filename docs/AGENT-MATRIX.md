# 本地 CLI Agent 能力矩阵（v3.x 首启引导调研）

> 调研时间：2026-10-22 · 用途：首启引导「本地 agent 检测 + 注册 + 对话桥」的设计输入
> 原则：只收录**本机可实际调用**（headless 非交互）且**对话可回收展示**的 CLI；无法回收输出的不进 T1/T2。

## T1 深度适配（流式 + 会话恢复 + 结构化输出）

| Agent | 检测命令 | headless 调用 | 会话恢复 | 结构化输出 | 备注 |
|-------|---------|--------------|---------|-----------|------|
| Claude Code | `which claude` / `claude --version` | `claude -p "<prompt>" --permission-mode bypassPermissions` | `--resume <session-id>` | `--output-format stream-json`（逐事件 JSONL；**2.1.337 实测 task_217_01：`-p` 下必须搭配 `--verbose`，否则 exit 1**） | 2026-10-21 全天实战验证；环境变量 `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1` 规避代理模型警告；2.1.337 复验（task_217_01）：`--model glm-5.3-flash` 直调成功且模型以 `result.modelUsage.canonicalModel` 自证，stderr 每轮 `unrecognized_model` 警告（不影响调用），spawn 宜显式重定向 stdin 避免 3s 等待 |
| Codex CLI | `which codex` | `codex exec "<prompt>"` | `codex exec resume <id>` / `codex resume` | `--json`（JSONL 事件流） | OpenAI 官方，⭐130k；exec 子命令即 headless 模式 |
| OpenCode | `which opencode` / `opencode --version` | `opencode run --format json "<prompt>"`（adapter 的逐字形态；`--model provider/model` 可选） | `--session <id>`（会话由受管服务持久化） | `opencode run --format json` 的 NDJSON 事件面（**无 JSON Schema**）；`opencode serve --port <n>` 的 v2 HTTP API（最佳路径） | **本机 v2.6.4**（2026-12-19 实测，真机样例 `adapters/__fixtures__/task-1797632946535_6/`）：`run --format json` 的一行 = `{type,timestamp,sessionID,…}`，载荷在**顶层 `part`**；错误信封 2.6.4 换成 `{type,message,status,response.body}`（限流帧另带 `retryAfterMs`）；受管服务默认端口 **49374**（`opencode service set port <port>` 可改，**不是** 4096），且 `--server <url>` 需 `OPENCODE_PASSWORD` ⇒ 探测不到即降级 `run`（2.6.4 的 run 会自动连受管服务）；本轮三条路径全被上游拒（401×2 + 429×1）⇒ **无成功回合样例** |
| Kimi CLI | `which kimi` / `kimi --version` | `kimi --prompt "<prompt>" --output-format stream-json`（**task_217_02_02：普通 worker 缺省即 stream-json**） | `--session <id>` / `-C` 继续 | 2.9.0 的 `--output-format stream-json` 实测三事件（task_217_01：`system.version` / `assistant` / `session.resume_hint`，resume_hint 含 session_id + resume 命令）；终局仍为纯文本 assistant 消息、**无 result 信封**、无 JSON Schema 终局校验 | 本机 Kimi Code 2.9.0 复验（task_217_01；2.3.2 时代记录见 task_063）：模型别名语法 `<provider>/<model>`，默认 `kimi-code/k3.1-pro`，非法别名启动期 exit 1；`-p` 不可与 `--yolo` 同用；每轮 stderr 尾行 `To resume this session: kimi -r session_<uuid>`（1.52 时代为裸 `<uuid>`，两种格式均兼容）；`--session` 回显同 id = 命中；stream-json 模式 stderr 为空、事件不含 model 字段；旧 text 兼容面（整段纯文本 + stderr 收尾行收割会话 id）保留但**不再是默认执行面** |
| OpenClaw | `which openclaw` / `openclaw status` | `openclaw agent --message "<p>" --json`（本机 gateway）；`--session-id <id>` 自选会话 id | `--session-id <id>`（自选 id 即建同名会话，续接命中） | JSON（pretty-print，result 包裹信封） | task_055 真机两轮验证：自选 uuid 建 session + 暗号记忆命中；无路由参数时会落 gateway 主会话（副作用，宜带 --session-id）；旧有 `stratix-openclaw-adapter` 协议基础（task_007 参考源）；取消 / 超时后经 `openclaw gateway call chat.abort` 中止网关侧 run；停不掉时结果如实标注 |
| OpenClaw（嵌入式 exec 形态，缺省关） | `which openclaw` / `openclaw status`（同上一行）；**另需 service 进程环境 `STRATIX_OPENCLAW_EXEC=1`**（只认 `1`；不设 / 留空 = 关，其它取值告警并按关处理 —— 解析见 `src/stratix-gateway/service/task-execution.ts` 的 `parseOpenclawExecSwitch`） | `openclaw agent exec --cwd <任务 worktree> --model <角色模型> --config <环境配置> --config-override '<json>' --json -- <prompt>`（prompt 是位置参数；`--model` 仅角色绑定了模型才带） | ✗ —— exec 没有 `--session-id`，**一轮一会话**（收尾事件 `sessionId` 恒为 `null`；带着 `sessionId` 续发会如实失败 `spawn_failed`，不静默换成一轮新会话） | JSON（pretty-print，扁平信封：文本在顶层 `final`，用量在 `usage` / `costUsd`，失败在 `error: {message, kind}`；退出码 2 = 超时） | SAC B06a（2026-12-10，`reports/sac/B06a-openclaw-exec.md`）：agent 循环就是这个 CLI 进程 ⇒ 整个 worker 都落在这次 spawn 的 bwrap PID namespace 里，终止 = killTree、不去中止网关（不调 `chat.abort`）；工具面按次收窄（`--config-override` 在 `coding` 档之上 deny 19 项）；`TMPDIR` 钉在 `<数据目录>/tmp`；一次性 exec 另将 `TSX_DISABLE_CACHE` 钉为 `1`（逐次或通道 env 给 `0` 也不重开），禁止 tsx 把磁盘缓存写进 `cwd/.openclaw/tmp`，网关 `exec=false` 路径不受影响；锁兼容采用每轮独立 `OPENCLAW_STATE_DIR=<tmpDir>/openclaw-exec-bootstrap-<uuid>`（无 tmpDir 时落系统临时目录）+ 同源 `OPENCLAW_CONFIG_PATH` / `--config`，逐次 env > 通道 env > 进程 env > 当前用户默认配置；不加 `--isolated` / `--local` / `--state-dir`，凭据仍由原配置 / SecretRef 解析，不共享 PID namespace、不关闭锁或所有权校验。父会话已做两次真实 qwen 对照（详见 `reports/weak-model/mission_1798802184857_28.md`）；**生产真机门禁 `scripts/sac-openclaw-exec-gate.sh` 与 Stratix 全链验收仍由父会话跑，本单不记为已通过**；provision 受理段缺省窗：仅 `exec=true` 且任务未显式指定 `provisionTimeoutMs` 时为 **300000ms**，任务显式值原样优先，`exec=false` / 网关形态与普通任务仍为 **120000ms**，idle、墙钟、G2 与失败判据不变（B06a R4 两个真实探针在 120s 下均为 provision_timeout，加窗后探针 A completed、usage 正常、B 取消 124ms 清零，R5 四项全绿；生产接线回归见 `mission_1798808406843_4`）；去掉开关即回上一行的网关路径 |
| DeepSeek Harness (dsh) | `which npx` / `npx --version`（缺省 `npx -y @deepseek-ai/dsh`；装了本地 dsh 时可设 `STRATIX_DSH_RUNNER=local`；模型端点见 DSH-INTEGRATION-PLAN §6） | `npx -y @deepseek-ai/dsh --profile headless --json "<task>"` | `--session-id <id>`（认领已持久化 Session；未知 id 报错） | NDJSON 运行事件（session / text / thinking / tool_call / tool_result / status / final / error） | task_088 真机实测（@deepseek-ai/dsh 0.2.1-rc.5）：headless profile 首次运行自动铺设；`--json` 吐事件流；无 `--json` 时 stdout 只有最终答案；失败 exit 1 且 stderr 一行 `dsh: <CODE>: <原因>` |
| MiniMax Code (mcode) | `which mise` / `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode --version`（**无本地安装**：探测到的版本是 **mcode 0.8.3**，不是 npx/mise 的版本） | `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec "<prompt>" --output-format stream-json` | `--session <id>`（help 实读；本轮无登录态未实测续接 ⇒ documented） | `--output-format text\|json\|stream-json`、`--output-schema <schema>`（JSON Schema 文件或内联对象，帮助实读）；**本轮无成功样例 ⇒ documented** | task_217_01 实测（@minimax-ai/code 0.8.3，仅 npm 分发、无公开仓库）：**双 bin** ⇒ 必须 `-p @minimax-ai/code mcode`（裸 `npx @minimax-ai/code` 报 "could not determine executable"）；**node 门槛** engines `>=22.19 <23 \|\| >=24 <27` ⇒ node 23.11.1 下进程静默失败（stdout 空 + exit 1），经 `mise exec node@26.14.0` 后 `--version`/`--help`/`exec --help` 全部 exit 0；**认证阻塞**：本机 mcode 无登录态，`mcode exec` exit 3（stderr 一行 `… Run \`mcode login\`, then retry.`）⇒ 真实模型执行为 blocked，version/help 面 verified |

## T2 基础适配（headless 可用，会话/结构化能力有限）

| Agent | 检测 | headless | 备注 |
|-------|------|----------|------|
| Gemini CLI | `which gemini` | `gemini -p "<prompt>" --output-format json` | `-c` 续聊；Google 账号鉴权 |
| Qwen Code | `which qwen` | `qwen -p "<prompt>"` | gemini-cli 分支，flags 基本同构 |
| Crush | `which crush` | `crush -m "<msg>"` | charmbracelet，⭐28.7k |
| Goose | `which goose` | `goose run "<prompt>" --json --session-id <id>` | block 出品，会话 ID 显式管理 |

## T3 仅探测注册（展示「即将支持」）

Aider（`which aider`，`--message` 单轮，历史走文件）、GitHub Copilot CLI（`which copilot`）、Amp 等。

## 集成要点（给 T-03 CLI transport 的输入）

1. **统一抽象**：`CliTransport.spawn(prompt, {session?}) → AsyncIterable<TransportEvent>`；事件归一化为 `{type: 'message'|'tool_use'|'done'|'error', ...}`，各家 adapter 负责翻译自家格式。
2. **Claude/Codex stream-json**：逐行 JSONL，`type` 字段区分 assistant/tool/result 事件，最易归一。
3. **OpenCode 特例**：优先走 `opencode serve` HTTP API（免子进程管理），检测 serve 端口失败再降级 `run` spawn。**2.6.4 实测**：受管服务默认端口 **49374**（`opencode service set port <port>` 可改），`--server <url>` 需 `OPENCODE_PASSWORD`（缺它直接 `error{unknown}`）⇒ 探测不到就降级 `run`（2.6.4 的 `run` 会自动连受管服务，语义等价）。
4. **会话标识**：各家 session id 语义不同（claude uuid / codex rollup / kimi session id），AgentProfile 里存 `externalSessionId` 原样透传。
5. **超时与取消**：spawn 场景必须有 kill 路径（AbortSignal → tree-kill），参考 2026-10-21 worker 20min 超时管理经验。
6. **持久化**：ChatMessage 走 core bus → chat-drawer 展示 → gateway SQLite（stratix.db 已有数据层）。

## 开源参考

- **claude-code-sdk**（Anthropic 官方 TS/Python）：spawn + stream-json 解析的参考实现
- **sst/opencode**：provider/adapter 分层架构 + 本地 server 模式
- **claude-squad**：tmux 多 agent 会话管理（会话生命周期参考）
- **stravu/crystal**：多 agent 工作区编排

## 检测策略

- 启动时对名单逐个 `which` + `--version`（10s 超时），结果写 `WorldState.detectedAgents` + gateway 缓存
- 开发期：每次启动重扫；正式版：首启扫 + 设置屏「重新扫描」按钮
