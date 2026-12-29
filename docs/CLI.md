# Stratix CLI

对应 `docs/design/mcp-surface-final-spec.md` §2.5、§3.1④、§4、§9.1。入口为 `bin/stratix.js`，新层单源位于 `src/stratix-gateway/cli/`，随后端构建进入已发布的 `dist/stratix-gateway/cli/`。

## 三层命令

- 自举层：`pull | progress | ask | done | fail`。worker 设置 `STRATIX_CLI_FACE=worker` 后，顶层 help 只显示这五动词和 `version`；其它面命令直接以 exit 2 拒绝。连接来自 spawn 注入的 `STRATIX_SERVICE_URL`、`STRATIX_TASK_ID`、`STRATIX_CHARACTER_ID`、`STRATIX_WORKTREE`。
- 脚本层：18 个 MCP 域工具对应 `stratix <域> <action>`，另有 `wait | board | events | health | dump | tail | gc | whoami`。域 action、action 枚举、参数名与参数类型在每次调用时从服务端 `tools/list` 读取，不在 CLI 保存第二份 action 表。
- 运维层：`doctor`、`serve start|stop|status|logs`、`connect`。`doctor` 继续执行既有 `scripts/doctor.mjs`，离线可用。

`start`、`demo` 与旧形式 `pipeline list|get|create|advance` 继续路由到原有事实源；`pipeline query` 走域 schema。

## 脚本契约

```bash
stratix task list --view active --json
stratix task enqueue "任务标题" --idempotency-key ci-42 --json
stratix wait task_123 --until completed --timeout 60
stratix dump --json
```

- stdout 只写数据；错误与等待提示写 stderr。业务拒绝在 `--json` 下同时把错误信封写 stdout，脚本可读取 `error.code`；服务不可达不写 stdout。
- `--json` 输出 JSON；`--quiet` 只输出回执中的具名主键。
- `--idempotency-key` 只有目标 action 的 MCP schema 声明该字段时才透传；不支持时明确拒绝，不静默丢弃。
- exit 0 = 成功；exit 2 = 业务拒绝或等待超时；exit 3 = 服务不可达。`version --json` 是例外：离线输出 `offline:true` 且 exit 0。
- `gc` 缺省为 dry-run；只有 `--apply` 才执行，复用服务端保留工作区回收器，不另写回收判据。

## help 与 version

`help`、`--help`、`-h` 等价；`version`、`--version`、`-v` 等价，兼容旧 `-V`。运维面首段固定为中文 Quick Start 四步。域级 help 需要服务在线，因为内容从 MCP schema 派生。

普通 `version` 只读本地包版本。`version --json` 返回 `{cliVersion,face,serverVersion?,apiVersion?,offline?}`，另附 `apiRange` 与 `compatible` 作为版本门证据。服务端 `apiVersion` 独立于 npm 包版本；当前 CLI range 为 `^1.0.0`。`src/stratix-gateway/service/task-execution.ts` 给带任务工作区的 spawn 注入开工自检：第一步执行 `stratix version --json`，非零即停止后续动作；无工作区预热调用不注入。worker 面遇到在线但不兼容的 API 时 exit 2，阻止继续 `pull`。

## connect

```bash
stratix connect
stratix connect --global
```

`connect` 读取服务根端点注册的 copilot MCP 路径，执行 initialize 核对 `apiVersion`，再原子写入当前项目 `.mcp.json`。已有 `mcpServers` 中其它条目保留。`--global` 缺省写 `~/.claude.json`，可用 `STRATIX_GLOBAL_MCP_CONFIG` 指定客户端配置落点。`serve start` 检测到项目尚未 connect 时只输出一行可选提示。

## serve 树停机

`serve start` 缺省后台启动，pid、连接信息和日志落在运行时数据目录；`--foreground` 保持前台。停止前会核对根端点实例 pid 与 `gateway.pid`，避免误停同机其它实例。

默认 `serve stop`：停止派发泵（drain）→ 活动任务经既有 `task.hold` 留痕 → 写 maintenance 与 `serve-tombstone.json` → 服务执行既有优雅关闭。`--force` 跳过独立 drain 请求，仍先留 held/tombstone，再终止本服务进程组。`serve status` 返回服务和按任务列出的 worker pid/状态；`serve logs --lines 80` 读取黑匣日志。

服务侧按可观测 worker 事实维护 `spawn-registry.json`；下次启动时对仍存活的旧树条目执行孤儿对账、转 held、终止并写 incident。账本只记录进程事实，不是第二份任务状态。
