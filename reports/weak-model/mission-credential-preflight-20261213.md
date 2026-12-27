# 凭据预检 R3：requiredEnv 清单 + assign 即拒零副作用

任务：`task_1797126973209_2` / `mission_1797121748846_11`  
角色：衡镜（kimi-code / k3.1-pro）  
日期：2026-12-13

## 开工目录与分支（实际输出）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797126973209_2/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797126973209_2
$ git status --short
```

开工时 `git status --short` 无输出，工作区干净。

## 结果

- 通道能力清单新增顶层 `requiredEnv`，七家条目在同一处声明；assign 预检从 manifest 读取，不另维护一份静态清单。
- 必需变量缺失或为空时，`stratix_task_assign` 以 `invalid_arguments` 拒收，message 点名通道和缺失变量；`details = { reason: "missing_required_env", agentKind, requiredEnv: <缺失变量数组> }`。
- 拒收发生在 `host.dispatchCommand` 之前，因此不建任务登记、不进入工作区生命周期、不占角色。
- 凭据齐全、无环境凭据要求及 custom 通道继续走原路径；既有 referenceFiles、driver、熔断拒收优先级不变。
- `requiredEnv` 放在 manifest 顶层而非 `capabilities` 内，因此 `src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts:137` 的八项能力键集无需改；该禁止写入的测试文件未改，形状钉子在全量 Jest 中通过。

## 逐通道凭据清单与证据

| agentKind | requiredEnv | 依据 |
|---|---|---|
| `claude-code` | `ANTHROPIC_API_KEY` | 固定真实 init 样例的 `apiKeySource=ANTHROPIC_API_KEY`：`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/claude-stream-json-2.1.337-glm-5.3-flash.jsonl:1`；声明落点 `src/app/services/cli-transport/manifest.ts:192`。 |
| `codex` | `NEWAPI_API_KEY` | 本单事故原文：织素/codex 启动后报 `Missing environment variable: NEWAPI_API_KEY`；声明落点 `src/app/services/cli-transport/manifest.ts:286`。未把其它 CLI 的变量名套到 codex。 |
| `opencode` | `[]` | adapter 只处理 serve 探测、run/attach/session/model 参数，不声明固定环境凭据：`src/app/services/cli-transport/adapters/opencode.ts:145-185`；由 OpenCode 自身 provider/auth 配置承载，不臆造变量名。 |
| `kimi` | `[]` | 既有归档为 managed `kimi-code` OAuth，而非固定环境变量：`src/app/services/cli-transport/manifest.ts:234-239`。 |
| `openclaw` | `[]` | 本通道是经本机 gateway 的客户端，adapter 不要求固定环境变量：`src/app/services/cli-transport/adapters/openclaw.ts:654-724`；认证配置归 OpenClaw gateway。 |
| `dsh` | 默认 `DEEPSEEK_API_KEY` | 出厂路由为 `deepseek-official:deepseek-flash`，无 DeepSeek 凭据会 `MISSING_CREDENTIAL`：`src/app/services/cli-transport/adapters/dsh.ts:120-128`、`docs/DSH-INTEGRATION-PLAN.md:59-65`。合法自定义端点改按其实际 `apiKeyEnv` 检查，规则见 `src/app/services/cli-transport/dsh-endpoint.ts:212-215`。 |
| `minimax` | `[]` | mcode 的实测认证阻塞明确指向 `mcode login`，不是某个可直接预检的固定环境变量：`src/app/services/cli-transport/adapters/minimax.ts:28-35`、`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/mcode-exec-nocredentials-0.8.3.txt:1`。 |

清单由 `src/app/__tests__/cli-transport-manifest.test.ts:116-127` 逐家精确断言；任何一家增删或改错都会红。

## 环境判定口径

1. systemd `LoadCredential=NAME:<file>` 由 gateway 启动时的 `importSystemdCredentials()` 导入 `process.env`：`src/stratix-gateway/index.ts:202-207`；空文件不会导入：`src/stratix-gateway/service/credential-import.ts:166-174`。
2. CLI 子进程继承 service 的 `process.env`，再叠加显式 `spawnOptions.env`：`src/app/services/cli-transport/node-process.ts:77-90`。
3. 因而 assign 只检查当前 `process.env[name]` 是否 `undefined` 或空串。它**不读取凭据目录、不读取/打印/回传凭据值**。本口径也覆盖 LoadCredential 已注入的情况；未导入或导入为空都会被判缺失。
4. dsh 的 `STRATIX_DSH_MODEL_ENDPOINT` 若是合法非空配置，实际要求为其中的 `apiKeyEnv`；未配置或配置非法时与执行环一致，回落 manifest 的出厂路由要求 `DEEPSEEK_API_KEY`。解析失败内容不进错误回执。

## 实现 diff 映射

- `src/app/services/cli-transport/manifest.ts:117`：`AdapterManifest.requiredEnv` 类型；`manifest.ts:155` 把同一字段纳入静态证据行。
- `src/app/services/cli-transport/manifest.ts:192,243,286,316,350,394,452`：七家清单唯一维护点。
- `src/app/services/cli-transport/manifest.ts:523`：投影 `requiredEnv`，HTTP 读面自动获得同形字段。
- `src/stratix-gateway/mcp/tools/task.ts:324-337`：按绑定 kind 取清单；custom 返回空；dsh 合法自定义端点改用 `apiKeyEnv`。
- `src/stratix-gateway/mcp/tools/task.ts:1195-1218`：缺失/空值判定与结构化拒收；位置在既有 referenceFiles、driver、熔断守门之后，仍在容量/分支检查及 `dispatchCommand` 之前。
- `src/stratix-gateway/mcp/tools/task.ts:786`：工具描述同步新拒收合同。
- `src/stratix-gateway/mcp/tools/__tests__/task-credential-preflight.test.ts:116-232`：新增五条行为用例。
- `src/app/__tests__/cli-transport-manifest.test.ts:116-127,149`：逐通道清单与顶层形状钉子。

适配器无需改动；`canCommit` / `deliveryMode` 与 dsh `snapshot-only` 均未触碰。

## 用例证据

新增行为覆盖：

- `task-credential-preflight.test.ts:116`：codex 缺 `NEWAPI_API_KEY` 与空串两档均拒；断言错误码、通道/变量点名、结构化 details、零 dispatch、零任务、unit 全 idle。因为没有 core 派单命令，工作区生命周期和登记均不会启动。
- `task-credential-preflight.test.ts:134`：codex 凭据齐全后受理；完整钉住 17 个回执字段及原 `task.assign` 命令形状，没有新增回执字段。
- `task-credential-preflight.test.ts:192`：kimi 无环境凭据要求，其它通道变量全缺也照常受理。
- `task-credential-preflight.test.ts:202`：dsh 自定义端点只检查其 `apiKeyEnv`；默认 `DEEPSEEK_API_KEY` 存在也不能替代自定义变量，补齐后受理。
- `cli-transport-manifest.test.ts:116`：七家 requiredEnv 精确清单；`cli-transport-manifest.test.ts:128`：七家顶层/能力组同形。

定向复跑（含首轮全量暴露的两个既有优先级测试）原始末尾输出：

```text
$ npx jest --silent --runInBand src/stratix-gateway/mcp/tools/__tests__/task-credential-preflight.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts
PASS src/stratix-gateway/mcp/__tests__/task.test.ts
PASS src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/task-credential-preflight.test.ts

Test Suites: 3 passed, 3 total
Tests:       105 passed, 105 total
Snapshots:   0 total
Time:        4.406 s
```

说明：第一次全量曾有两条失败，原因是凭据拒收抢在既有 `unsupported_kind` 与熔断 `character_offline` 前面。随后仅调整预检顺序，定向 105 条转绿，再亲自重跑全量得到下节结果；未改禁止范围内的既有测试。

## 合同验证（均在任务 worktree 内执行）

### 1. `npm run typecheck`

最终代码状态下原始输出，exit 0：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797126973209_2/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

### 2. `npx jest --silent`（全量，亲自执行）

最终全量原始末尾汇总，exit 0：

```text
Test Suites: 1 skipped, 705 passed, 705 of 706 total
Tests:       19 skipped, 11585 passed, 11604 total
Snapshots:   1 passed, 1 total
Time:        109.16 s, estimated 173 s
```

其中 `src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts` 通过；未修改该禁止路径。

### 3. `git diff --check`

```text
$ git diff --check
```

无输出，exit 0。

## 写范围自查

交付改动仅为：

```text
 M src/app/__tests__/cli-transport-manifest.test.ts
 M src/app/services/cli-transport/manifest.ts
 M src/stratix-gateway/mcp/tools/task.ts
?? src/stratix-gateway/mcp/tools/__tests__/task-credential-preflight.test.ts
?? reports/weak-model/mission-credential-preflight-20261213.md
```

全部属于允许清单。未写 `task-service.ts`、工作区生命周期、task-result-node、core、packages 源文件、HUD/world、scripts、docs、`.long-run-agent` 或 `src/stratix-gateway/service/**`。typecheck 按仓库标准命令重建了既有忽略的 `packages/task-engine/dist` 构建产物；`git status --short` 无对应跟踪差异。

未 push、未开 PR、未 merge；未写主检出或其它 worktree；未触运行实例、未调用 MCP。

## 待补

合同指定的「专用实例用 codex 角色探针真拦一次留证」由父会话换版后补做。本 worker 未在运行实例上执行该探针，不把核心 runtime 单测冒充真机留证。
