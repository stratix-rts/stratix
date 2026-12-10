# mission_context_c1 —— 项目级上下文文件（context.md）+ MCP 三件工具

- **任务**：`mission_1796653799590_25`（C1）—— `context.md` 存储 + `stratix_context_get` / `_append` / `_compact`
- **分支 / worktree**：`autopilot/mission-context-c1-tools`（基线 `b101bcfe`），worktree = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796684337446_4/worktree`
- **执行体**：受控实验执行员（织云）· Harness = Claude Code
- **自身模型标识**：unknown（本次会话未提供可读的自身模型标识字段；按合同如实写 unknown，不猜测）
- **起止时间（真实命令输出）**：起 `2026-12-07T22:59:02Z`（`date -u`），止 `2026-12-07T23:02:57Z`（`date -u`，写报告时取的最后一个时间戳；提交时刻略晚于此）
- **运行时**：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（`env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v` / `npm -v` 真输出）

---

## 1. 改了哪些文件

### A. 三个新源码文件（**从参考目录逐字节复制，一个字符未改**）

| 文件 | 落地路径 | 字节 |
|------|----------|------|
| `context-file.ts` | `src/app/services/context-file.ts` | 7814 |
| `context-file-node.ts` | `src/app/services/persistence/context-file-node.ts` | 4816 |
| `tools-context-file.ts` | `src/stratix-gateway/mcp/tools/context-file.ts` | 9210 |

来源：`/home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-context-c1-src/`（按合同给出的三条 `cp` 命令执行；复制后与参考目录逐字节一致）。

### B. 错误码 `context_capacity_exceeded`（三处）

| 文件 | 行 | 登记处 |
|------|----|--------|
| `src/stratix-gateway/mcp/types.ts` | 175 | `McpErrorCode` 联合新增 `\| 'context_capacity_exceeded'`（带 why 注释） |
| `src/stratix-gateway/mcp/envelope.ts` | 103 | `MCP_ERROR_CATALOG` 新增一项（message / retryable=false / hint） |
| `docs/MCP-SPEC.md` | 2183 | 附录 A 错误码总表新增一行 |

### C. 端口 `McpHost.contextFile`

| 文件 | 行 | 登记处 |
|------|----|--------|
| `src/stratix-gateway/mcp/types.ts` | 26 / 304 | import `ContextFileStore`；`McpHost` 新增 `readonly contextFile?: ContextFileStore;`（在 `atlas` **之前**，`atlas` 仍是最后一个成员） |
| `src/stratix-gateway/mcp/context.ts` | 13 / 62 / 158 / 180 | import；`CoreMcpHostOptions.contextFile?`；`const contextFile = options.contextFile;`；host 对象 `...(contextFile ? { contextFile } : {})` |

### D. 注册与装配

| 文件 | 行 | 登记处 |
|------|----|--------|
| `src/stratix-gateway/mcp/server.ts` | 19 / 105–107 | import `contextAppendTool/contextCompactTool/contextGetTool`；`DEFAULT_MCP_TOOLS` 末尾追加三件（28.1 / 28.2 / 28.3） |
| `src/stratix-gateway/index.ts` | 30 / 365–366 / 371 | import `createNodeContextFileStore`；`const contextFile = createNodeContextFileStore({ dataDir });`；`createCoreMcpHost({ …, contextFile })`（**只接 `mcpHost`，`copilotMcpHost` 未动**） |

### E. 测试（三个新文件 + 三处件数清单）

| 文件 | 内容 |
|------|------|
| `src/app/__tests__/context-file.test.ts` | 纯逻辑 13 例：时间戳 / 行格式 / 文本校验（blank·multiline·entry_too_long 按码点）/ 来源校验 / 实例 id 形状 / 追加（空文件·补尾换行·恰好 2000 通过·2001 拒绝）/ 压缩归一（CRLF·空·超限）/ 归档块 / 快照计数 / 阈值 |
| `src/app/__tests__/persistence/context-file-node.test.ts` | 落盘 10 例：不存在读空 / 追加两行与路径 / 重启后仍在 / 三类拒绝文件逐字不变 / 压缩归档 / `not_smaller` 两文件不变 / `nothing_to_compact` / 非法实例 id（dataDir 仍为空）/ 读失败抛 `io` |
| `src/stratix-gateway/mcp/__tests__/context-file.test.ts` | 工具面 9 例：端口未接三件都 `internal_error` / 缺省实例读回 / 追加回执 / 三类拒绝 / 超上限 `context_capacity_exceeded` 且文件不变 / 压缩归档 / 空实例压缩 / `warning` 非空 / schema 门（计数替身证明零调用） |
| `src/stratix-gateway/mcp/__tests__/registry.test.ts` | 87 行后插三件清单 |
| `src/stratix-gateway/mcp/__tests__/transport.test.ts` | 110 行后插三件清单 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts` | 278–280 行用例名「28 件」→「31 件」，断言 `registry.size` 28 → 31（其余不动） |

### F. `docs/MCP-SPEC.md`

| 行 | 登记处 |
|----|--------|
| 3 | 状态行 `Spec v1.16` → `Spec v1.17`（**合同未点名，自裁**：仓内惯例是状态行跟 §5.5 最新版本走；见 §4 偏差） |
| 15 | 目录行末尾补 `2.23 context_get` / `2.24 context_append` / `2.25 context_compact` |
| 231 | §2.0 错误码映射表新增 `ContextFileError.capacity_exceeded → context_capacity_exceeded` |
| 1285–1338 | 新增 §2.23 `stratix_context_get`（排序位 28.1 / description 原文 / inputSchema / 返回 / 映射与落点 / 错误表 / 与检查点的分工表 / 为什么先压缩） |
| 1340–1391 | 新增 §2.24 `stratix_context_append`（排序位 28.2 / 同结构，错误表含 `context_capacity_exceeded`） |
| 1393–1444 | 新增 §2.25 `stratix_context_compact`（排序位 28.3 / 同结构） |
| 1500–1503 | §3.4 只读清单加 `stratix_context_get`；写工具清单加 `_append` / `_compact`（另加一句：这两件是唯一不走状态机的写工具，守门是内容守门） |
| 1555 | §4.2 已占用域加 `context`（`_get` / `_append` / `_compact`） |
| 1583 / 1585 | §4.2 已登记扩展动词：`complete` 段之后追加 `append` 段与 `compact` 段 |
| 1699 | §5.5 新增 v1.17 行（在 v1.16 之上） |
| 2183 | 附录 A 新增 `context_capacity_exceeded` 行 |

> 写范围检查：`src/app/services/project-context.ts` 及其测试**一个字未碰**；未新增依赖、未改 lockfile；未 push / PR / merge / rebase / amend。

---

## 2. 验收（真实输出摘要）

全部命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，前台运行、等结果。

**① jest（合同第一条）**

```
$ npx jest src/app/__tests__/context-file.test.ts src/app/__tests__/persistence/context-file-node.test.ts src/stratix-gateway/mcp src/architecture --runInBand
Test Suites: 26 passed, 26 total
Tests:       364 passed, 364 total
Snapshots:   0 total
Time:        6.908 s
（exit 0）
```

**② typecheck 三连**

```
$ npm run typecheck        → exit 0（tsc --noEmit 无输出）
$ npm run typecheck:app    → exit 0
$ npm run typecheck:tests  → exit 0
```

**③ eslint（只列源码文件，测试文件被本仓 ignorePatterns 排除）**

```
$ npx eslint --max-warnings 0 src/app/services/context-file.ts src/app/services/persistence/context-file-node.ts \
    src/stratix-gateway/mcp/tools/context-file.ts src/stratix-gateway/mcp/types.ts src/stratix-gateway/mcp/envelope.ts \
    src/stratix-gateway/mcp/context.ts src/stratix-gateway/mcp/server.ts src/stratix-gateway/index.ts
（无输出，exit 0）
```

**④ `git diff --check`** → 无输出，exit 0。

**运行时**

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm -v
10.9.2
```

---

## 3. 关键实现事实（自证）

- **上限按码点算**：全文 2000、单条 400、压缩提示 200 —— `contextFileLength` 用 `[...text].length`；`'😀'.repeat(400)` 通过、`repeat(401)` 报 `entry_too_long`（单测已钉）。
- **拒绝时文件零改动**：追加被拒（blank / multiline / entry_too_long / capacity_exceeded）与压缩被拒（invalid_content / not_smaller / nothing_to_compact）都在写盘**之前**抛错；单测逐字比对 `fs.readFileSync` 前后一致。
- **压缩不丢历史**：旧全文原样追加进同目录 `context-history.md`（标题 `## 压缩于 <UTC 分钟>（来源 <source>）`），只增不删；`not_smaller` 时归档文件也不动。
- **读失败不吞**：只有 `ENOENT` 算「文件不存在」；`ENOTDIR` 等一律抛 `ContextFileError('io')` → 工具层 `internal_error`，绝不回空文件假装「没有上下文」。
- **端口缺省 = 工具如实报 `internal_error`**：`McpHost.contextFile` 未接时三件工具都回 `isError=true` + `error.code='internal_error'`（不是「上下文是空的」）。
- **schema 门真跑**：注册表统一门在 handler 之前拒未知字段 —— 单测用计数替身证明 `read` / `append` / `compact` 一次都没被调用。
- **装配只接一处**：`createCoreMcpHost` 的 `mcpHost` 挂了 `contextFile`；`copilotMcpHost` 按合同未动（副驾端点因此没有上下文面，工具报 `internal_error`）。

---

## 4. 偏差与自裁

1. **规范状态行 `Spec v1.16 → v1.17`**：合同 §F 的清单里没有点名这一行，但仓内惯例是状态行跟 §5.5 的最新版本走（改前状态行正好是 v1.16 = 改前 §5.5 最新行）。加上它以免文档自相矛盾；属**合同外的一处最小编辑**，如实登记。
2. **§3.4 补了一句解释**：合同只要求两个清单加工具名。因 `stratix_context_append` / `_compact` 是本仓唯一**不走状态机**的写工具（写文件，不进 WorldState / SQLite），我在清单后加了一句说明，否则 §3.4「写工具 = 产生状态迁移，须遵守 §3.2」与新工具自相矛盾。同样属合同外的最小补充。
3. **三个新源码文件未做任何改动**（合同要求逐字节复制）：包括它们自带的错误文案、`ContextFileStore` 接口签名与 `buildAppendedContent` 的具体判据。测试按**实际行为**写断言，而不是反过来改实现迁就测试。
4. **未跑全量 Jest**（合同明说父会话负责）；只跑了合同指定的四个文件组。
5. **CPU 纪律**：jest / tsc / eslint 全部串行前台执行，未并行起多个 CPU 密集任务。
6. **时间戳真实性**：起止时间取自真实 `date -u` 输出；本报告不编造任何时刻。
