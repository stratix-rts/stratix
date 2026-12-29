# CLI help / version 能力矩阵

| 安装面 | 顶层 help 能力 | 运维命令 | version --json 离线 | 版本不兼容 |
|---|---|---|---|---|
| ops（缺省） | Quick Start 四步 + 自举/脚本/运维三段树 | 有 | `offline:true`，exit 0 | 报告 `compatible:false`，exit 0 |
| worker（`STRATIX_CLI_FACE=worker`） | 恰好 `pull/progress/ask/done/fail/version` + 能力边界声明 | 不显示且调用 exit 2 | `offline:true`，exit 0 | fail-fast，exit 2 |

## 冷启动路径

| 消费者 | 路径 | 完成判据 |
|---|---|---|
| 人类 | `stratix --help` | 首段依次看到 serve start → roster_create → mission create + task enqueue → connect |
| worker | 四层注入 → `stratix version --json` → `stratix pull` | API range 覆盖服务版本；真实 `/api/work/claim` 返回任务全文和 worktree，并写本地会话凭据 |
| copilot | `stratix connect` → 客户端 initialize | `.mcp.json` 使用服务注册 URL；initialize 含 apiVersion 和模型/起步/约定/边界四段 instructions |

## 单一源关系

| 面 | 来源 |
|---|---|
| MCP 域 action / CLI 域 action | `src/stratix-gateway/mcp/tools/domain.ts` 路由与 inputSchema，经 `tools/list` 发布 |
| MCP instructions | `src/stratix-gateway/mcp/surface-model.ts` 的状态机、枚举与 runbook 行 |
| 域 help | 同一次 `tools/list` 的 action enum、description 与参数 schema |
| worker 五动词 | 服务端既有 claim/heartbeat/question/complete/fail handler；`/api/work/*` 只做 HTTP 暴露 |
| 旧四路由 | `scripts/doctor.mjs`、gateway 入口、`scripts/dev.mjs`、`scripts/mission-pipeline.mjs` |

worker 的 CLI HTTP 面不发送 MCP initialize/tools/call；copilot 与脚本层才使用 MCP 传输。两者最终共享服务端业务 handler 与 core 状态，不复制任务状态。
