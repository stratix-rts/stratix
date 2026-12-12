# referenceFiles S2：SpawnOptions 透传链 + minimax `--file` + 稳定拒收

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797112416286_47/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797112416286_47
```

## 0. 交付结论

**状态：合同外断点阻塞，不可把整单宣称为完成。**

本单写范围内的 SpawnOptions 透传、minimax `--file`、7 类 adapter 的受理前拒收、结果信封与交付审计投影均已实现；最终相关测试 8 个文件、421 条全绿，三向 typecheck 与 `git diff --check` 通过。

但实际读取 `src/core/runtime.ts` 并增加一条真实 core runtime 断言后发现：`task.assign` 在 `src/core/runtime.ts:893-918` 逐项构造 `assignTask` 入参时没有传 `command.referenceFiles`。因此经真实 MCP 派单时，清单能到 core 命令（`src/stratix-gateway/mcp/tools/task.ts:755`），却到不了任务记录，后续 SpawnOptions 会收到 `undefined`。该文件属于本单明确禁止写范围，故没有用旁路状态或 workspace 私货字段绕开。

合并换版前需要有权修改 `src/core/runtime.ts` 的任务在 `assignTask` 入参中补 `referenceFiles: command.referenceFiles`，再跑真实 MCP → 任务记录 → SpawnOptions 链路。父会话的真实派单看图验收仍未执行。

## 1. 断链与修复映射

| 链路 | 修复位置 | 已验证行为 |
|---|---|---|
| 任务记录 → SpawnOptions | `src/app/services/task-service.ts:4991`（首发）、`:5170`（审批续段） | 从 `task.referenceFiles` 填 `SpawnOptions.referenceFiles`；`:4902` 追加指令续轮、`:3748` 拉取式回合也保持同一口径 |
| SpawnOptions 契约与能力白名单 | `src/app/services/cli-transport/transport.ts:364`、`:420` | `referenceFiles?: readonly string[]`；语义为 S1 归一后绝对路径，按序逐个作为 CLI 图像输入，不做文件 IO、不改文本 |
| SpawnOptions → minimax argv | `src/app/services/cli-transport/adapters/minimax.ts:445-446` | 每个路径生成一对 `--file <path>`，保持输入顺序；缺省不生成旗标 |
| 不支持 adapter 的受理前拒收 | `src/stratix-gateway/mcp/tools/task.ts:616-635` | `unsupported_kind`、`retryable:false`、可操作 hint 与结构化 details；位于 `dispatchCommand` 之前 |
| 工具说明 | `src/stratix-gateway/mcp/tools/task.ts:286`、`:292`、`:317` | 同步写明仅 minimax 支持，其它通道带图为 `unsupported_kind` 零副作用拒收 |
| 任务记录 → 工作区登记 | `src/app/services/task-service.ts:4848`、`src/app/services/task-workspace-lifecycle-node.ts:68`、`:741` | 工作区准备输入和 registry entry 保存同一清单 |
| 交付审计 | `src/app/services/task-workspace-lifecycle.ts:11-17`、`src/app/services/task-workspace-lifecycle-node.ts:786-844` | G2 与 post-mortem 审计均补写 `referenceFiles`；无参考图的老路径不重写审计 |
| 结果信封 | `src/app/services/task-result.ts:25-35`、`src/app/services/task-result-node.ts:253-263`、`:355-363` | 顶层 task 段恒有 `referenceFiles` 数组，`g2`/`postMortem` 按审计投影；单条与批量共用 `project`，除 `goalPrompt` 外逐字段一致 |

app 侧通过交叉类型扩展审计与结果形状，没有修改禁止范围内的 `packages/task-engine/` 或 persistence DAO。

## 2. 8 个 adapter 能力裁决

裁决原则是“仓内存在可实现的图像输入命令契约才透传”。`vision: unknown` 不等于声称上游永远没有视觉能力，但 Stratix 当前没有可靠旗标可拼，故本单按不支持处理并明确拒收，不猜测参数。

| adapter | 裁决 | 仓库证据 |
|---|---|---|
| minimax | **支持**：逐个 `--file <path>` | `src/app/services/cli-transport/manifest.ts:429-432` 记录 help 实读 `exec --file <path>` 且可重复；`reports/ui-ab/2026-12-06/task-210-03-02/vision-review-lpc-pass.md:3` 记录父会话经 `mcode exec --file` 真跑看图；实现于 `adapters/minimax.ts:445-446` |
| claude-code | **拒收** | `adapters/claude.ts:635-665` 的 headless argv 仅含 model、`-p`、stream-json、权限与 resume；`manifest.ts:196` 为 `vision: unknown`，无图像旗标引文 |
| codex | **拒收** | `adapters/codex.ts:157-169` 仅拼 `exec --json`、model、resume、prompt；`manifest.ts:277` 为 `vision: unknown` |
| custom | **拒收** | `adapters/custom.ts:139-156` 只按注册模板渲染 `{prompt}`，没有图像占位符或附件协议；不能替任意自定义 CLI 猜旗标 |
| dsh | **拒收** | `adapters/dsh.ts:380-402` 仅拼 profile、patch、json、session-id 与任务文本；`manifest.ts:379` 为 `vision: unknown` |
| kimi | **拒收** | `adapters/kimi.ts:424-437` 仅拼 model、session/agent-file、output-format、prompt；`manifest.ts:245` 为 `vision: unknown` |
| openclaw | **拒收** | 网关形 `adapters/openclaw.ts:660-681` 只有 message/session/model/json；exec 形 `:373-384` 只有 cwd/model/config/json/prompt；`manifest.ts:337` 为 `vision: unknown` |
| opencode | **拒收** | `adapters/opencode.ts:163-176` 仅拼 run/format/model/attach/session/prompt；`manifest.ts:305` 为 `vision: unknown` |

## 3. 错误码选型与零副作用

- 选 `McpToolError('unsupported_kind')`，不新增 `TransportErrorCode`。拒收发生在 MCP 受理层，此时尚无 transport、任务或 CLI 进程；若用 TransportError，就只能在建单后把任务打 failed，违反零副作用要求。
- 复用既有码避免修改附录 A 全局错误目录；本次覆盖 message/hint 为 CLI 图像输入语义，`retryable:false`。
- `details.reason = reference_files_unsupported`，另带 `agentKind`、`supportedKinds:['minimax']`、`referenceFileCount`，便于机器稳定判因。
- hint 明确要求改用 minimax 或去掉 referenceFiles，并禁止把路径贴进 prompt 冒充图像输入。
- `src/stratix-gateway/mcp/__tests__/task.test.ts:2248` 对 claude-code、codex、opencode、kimi、openclaw、dsh、custom 共 7 类逐一断言错误码、hint、details、零 dispatch、零任务记录。

## 4. 测试与检查

最终合并命令：

```text
npx jest \
  src/core/__tests__/task-reference-files.test.ts \
  src/app/__tests__/task-reference-files-node.test.ts \
  src/app/__tests__/cli-transport-adapters.test.ts \
  src/stratix-gateway/mcp/__tests__/task.test.ts \
  src/app/__tests__/task-service.test.ts \
  src/app/__tests__/task-result-envelope.test.ts \
  src/app/__tests__/task-workspace-lifecycle.test.ts \
  src/app/__tests__/task-post-mortem.test.ts \
  --silent --runInBand

Test Suites: 8 passed, 8 total
Tests:       421 passed, 421 total
Snapshots:   0 total
```

其中合同指定 4 文件的定向轮次为 **4 suites / 170 tests 全通过**；最终 8 文件轮次再次覆盖这 170 条。

新增关键用例：

- `src/app/__tests__/cli-transport-adapters.test.ts:603`：两个参考图按序生成两个 `--file`，缺省无旗标。
- `src/stratix-gateway/mcp/__tests__/task.test.ts:2230`：minimax 合法图片经 S1 realpath 后进入 core 命令。
- `src/stratix-gateway/mcp/__tests__/task.test.ts:2248`：其余 7 类稳定拒收与零副作用。
- `src/app/__tests__/task-service.test.ts:3090`：任务记录到首发 SpawnOptions、工作区 prepare 的传递。
- `src/app/__tests__/task-service.test.ts:3110`：批准后续段仍传同一清单。
- `src/app/__tests__/task-result-envelope.test.ts:229`：真实 worktree + SQLite 下，registry、交付审计 JSON、单条与批量结果均读到同一清单；单条/批量除 `goalPrompt` 外深度相等。

静态检查：

```text
npm run typecheck   # 通过；根脚本先 build:task-engine，再 tsc --noEmit，0 错
git diff --check    # 通过，无输出
```

### 既有用例调整清单

仅调整 `src/stratix-gateway/mcp/__tests__/task.test.ts` 的 S1 合法路径用例：承接角色由 kimi 改为 minimax，以符合 S2 新增能力门；断言语义仍是“合法路径归一后进入派单命令”。没有为通过测试而放宽拒收或删除既有边界断言。

调查 core runtime 断点时曾临时增加“真实 MCP 后 core 快照含 referenceFiles”断言，实际得到 `undefined`，据此确认第 0 节阻塞；该越界目标断言没有保留在最终测试中。最终全绿不代表这条真实链路已通。

## 5. 写范围自查

最终改动文件：

- `src/app/services/cli-transport/transport.ts`
- `src/app/services/cli-transport/adapters/minimax.ts`
- `src/app/services/task-service.ts`
- `src/app/services/task-result.ts`
- `src/app/services/task-result-node.ts`
- `src/app/services/task-workspace-lifecycle.ts`
- `src/app/services/task-workspace-lifecycle-node.ts`
- `src/stratix-gateway/mcp/tools/task.ts`
- `src/app/__tests__/cli-transport-adapters.test.ts`
- `src/app/__tests__/task-service.test.ts`
- `src/app/__tests__/task-result-envelope.test.ts`
- `src/stratix-gateway/mcp/__tests__/task.test.ts`
- `reports/weak-model/reference-files-s2-20261213.md`

全部属于允许清单。没有修改 `src/core/runtime.ts`、`src/core/task/`、`packages/task-engine/`、persistence、docs、HUD/world 或其它禁止路径。typecheck 生成的 task-engine dist 没有进入 git diff。

合同提到的 `docs/UBIQUITOUS-LANGUAGE.md` 在工作区不存在；实现与报告沿用源码既有术语“任务记录、参考图、派单、续段、交付审计”。

未 push、未开 PR、未 merge，未操作运行实例或 MCP 真机，未伪造真实派单看图证据。
