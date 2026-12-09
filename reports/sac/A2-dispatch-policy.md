# A2 · 调度策略（配置 + 读写工具 + 审计）· 交付报告

- 分支 `autopilot/sac-a2-dispatch-policy`（基线 `origin/master` = `a950f387`），worktree `/home/hotjp/Work/stratix-sac-a2`
- 运行时 Node `v23.11.1`；没有切分支、没有 push / PR / merge / amend
- 合同：`specs/COMMON.md` + `specs/A2-dispatch-policy.md`（SAC 批次 1）

| 提交 | 内容 |
|------|------|
| `642fd860` | ① 纯模块 `src/core/dispatch-policy/`（类型 / 缺省 / 校验 / 差异清单）—— **前任子 agent 已提交**，我逐条核对后未改 |
| `0e62e758` | ② 服务 `src/app/services/dispatch-policy-service.ts`（读 / 预览 / 落盘 / 审计，坏文件降级） |
| `41808db7` | ③ MCP 工具面 `stratix_dispatch_policy_get` / `_set` + 端口与组合根接线 + 错误码 + `docs/MCP-SPEC.md` 追加节 |
| 本报告所在的提交 | 只新增 `reports/sac/A2-dispatch-policy.md` |

## 1. 改了什么（文件清单）

### 新建

| 文件 | 内容 |
|------|------|
| `src/core/dispatch-policy/types.ts` | `DispatchPolicy` 及子结构、三张受控词表（分摊模式 / 难度 / 档位）、`DISPATCH_POLICY_VERSION = 1` |
| `src/core/dispatch-policy/defaults.ts` | `defaultPolicy()`（空池的最小合法策略，不含任何池名）与 `DEFAULT_TIER_FLOOR` |
| `src/core/dispatch-policy/validate.ts` | `validatePolicy(input)`：合法 ⇒ 规范化后的冻结快照；不合法 ⇒ 逐字段的中文问题清单（至多 50 条）。不静默兜底（缺字段不补缺省、未知字段不丢弃） |
| `src/core/dispatch-policy/diff.ts` | `diffPolicy(before, after)`：`{ path, kind: added / removed / changed, before?, after? }[]`，顺序固定 |
| `src/core/dispatch-policy/internal.ts` / `index.ts` | 字段清单与取值小工具（模块内部用，不从出口导出）／统一出口（只做再导出） |
| `src/core/dispatch-policy/__tests__/validate.test.ts`（28 例）、`diff.test.ts`（8 例）、`defaults.test.ts`（5 例） | 纯模块测试 |
| `src/app/services/dispatch-policy-service.ts` | `createDispatchPolicyService({ dataDir, now?, warn? })` → `get()` / `preview()` / `set()`；落盘 `<dataDir>/dispatch-policy.json`，审计 `<dataDir>/dispatch-policy-audit.jsonl`（只追加） |
| `src/app/__tests__/dispatch-policy-service.test.ts`（21 例） | 真临时目录 + 真文件系统，不打桩 fs |
| `src/stratix-gateway/mcp/tools/dispatch-policy.ts` | `stratix_dispatch_policy_get`（只读）与 `stratix_dispatch_policy_set`（不带 `confirm` 只预览、带 `confirm` 才落盘） |
| `src/stratix-gateway/mcp/__tests__/dispatch-policy.test.ts`（11 例） | 走完整协议路径（`createMcpServer({ host }).handlePayload`）+ 真服务 |
| `reports/sac/A2-dispatch-policy.md` | 本报告 |

共新增 73 个测试用例（28 + 8 + 5 + 21 + 11），没有删测试、没有 `.skip`、没有放宽断言。

### 共享文件（最小增量；逐处见第 4 节）

`src/stratix-gateway/mcp/{types,context,envelope,server}.ts`、`src/stratix-gateway/index.ts`、
`src/stratix-gateway/mcp/__tests__/{registry,transport,character-edit}.test.ts`、`docs/MCP-SPEC.md`。

### 三步各自的要点

**① 纯模块**（对照 SPEC「要做」1–4 与「验收」）

- 类型与 SPEC 的字段逐个对上；`tierFloor` 的值收窄为档位名（`simple / medium / hard / unknown`），缺省表与 SPEC 一致。
- 缺省策略：`pools` / `priority.byKind` / `reserve` / `weights` / `budgets` 全空，`claimGraceMs` 60000，`balance` `cheapest-first`，`unmatchedTimeoutMs` 600000，`respectPoolHint` false；自身通过校验。
- 校验：缺池 / 重复池 / 负数 / 未知字段四类验收各有用例，文案都带字段路径（`validate.test.ts`）。
- 差异：改一个权重、加一个池各有用例（`diff.test.ts`）。

**② 服务**

- `get()` 回 `{ policy, source, problem }`：`source` 为 `file` / `default` / `degraded`，让人分得清「落盘的那份」「还没有文件」「文件坏了之后的降级」。
- `preview(next, { actor, reason })`：与 `set()` 同一条校验、同一份 diff，零写入。
- `set(next, { actor, reason })`：先校验 → 读现状算 diff → 写盘 → 追加审计行 `{ at, actor, reason, diff }`。
- 坏文件（不是合法 JSON / 校验不过）降级为缺省策略并打一行告警（`[dispatch-policy] …已降级为默认策略`）；同一个坏文件只告警一次，内容换了再报。

**③ MCP 工具面**

- `stratix_dispatch_policy_get {}` → `{ policy, source, problem, audit_file }`。
- `stratix_dispatch_policy_set { policy, reason, confirm? }` → `{ status, diff, previous_source, problem }`，落盘的那一次另带 `actor` / `audit_file`；`status` 为 `policy_preview`（没写）或 `policy_applied`（已落盘并记审计）。
- 新错误码 `dispatch_policy_invalid`（策略**内容**不合规，文案逐字段）；参数形状不对仍是 `invalid_arguments`。
- 两件工具排在 `DEFAULT_MCP_TOOLS` 末尾（排序位 29.1 / 29.2），`tools/list` 三十一件 → 三十三件。

## 2. 与 SPEC 的偏差与取舍

先纠正一处现场描述：派单说「worktree 里只有一个未提交的新目录 `src/core/dispatch-policy/`」，实际它已经提交在 `642fd860`、工作区是干净的。所以第 ① 步是逐条核对（类型、校验、差异、缺省、验收用例），没有新的提交；第 ② ③ 步照做。

其余都是合同没写死、按「与现有代码最一致」取的解释：

1. **服务多一个 `preview()`**。合同只列 `get()` / `set()`，但验收要求「预览不落盘」，工具的不带 `confirm` 模式也需要它；`set()` 的含义没有变。
2. **`get()` 回快照而不是裸策略**。「坏文件降级」必须让人看得出来，所以带 `source` / `problem`。
3. **「写串行」的实现**：服务全程同步、没有 `await`，同一个进程里两次 `set()` 天然一前一后；写盘用「临时文件 + rename」。这不是跨进程锁 —— 前提是只有 service 进程写这个文件（与 `context.md` / `gap-ledger.jsonl` 同一前提）。
4. **审计行写不进去时把策略文件原样退回**并报 `io`：没有审计行的改动不算数。合同没规定这一支。
5. **现有文件读不出来**（权限 / 不是普通文件 / 超过 4 MiB 上限）时 `set()` / `preview()` 报 `io`、不写 —— 不拿新策略盖掉读不到的东西。合同只写了读口的降级。
6. **与现值相同的策略带 `confirm`**：照常写盘并记一行审计（`diff` 为 `[]`）。按合同字面「带 confirm 才落盘」，`confirm` 是一次明确的「就这么定」。
7. **新错误码 `dispatch_policy_invalid`**。合同没有定码；没有并进 `invalid_arguments`，因为那一码是「参数形状不对」，内容不合规要按字段改，单列一码模型才知道该改策略而不是重发。
8. **回执标签**：合同只定了 `policy_preview`；落盘那一次我定为 `policy_applied`。
9. **审计行的 `actor`**：MCP 面没有「谁在调」的身份，取端点的缺省来源（`host.defaultDriver`，没有则 `external:mcp`）。它是端点的标签，不是经验证的身份。
10. **文件读写上限 4 MiB**：合法策略各项顶格实测 2,046,348 字节，上限取它的两倍；超过的一定不是本服务写的文件，按坏文件处理、不读进内存。
11. **没有 `origin` 参数**：合同把入参写死为 `{ policy, reason, confirm? }`；配置类的 `stratix_context_*` 同样不带 `origin`（它们用 `source`）。
12. **`priority.default` 至少一个池**只在有池时成立：一个池都没有时它只能为空，否则缺省策略自己就过不了校验（合同同时要求「默认策略自身通过校验」）。
13. **端口只接在公共端点**：`mcpHost`（与 service 同进程的 `/mcp`）挂了 `dispatchPolicy`；副驾专用端点的白名单（`copilot.ts`）不在 A2 写范围，没有动。
14. **工具说明的措辞**：写的是「策略是一份配置，调度泵按它派活」「本工具只落盘与记审计，不派活」，没有承诺「改完立刻生效」—— 本切片不接泵。
15. **`character-edit.test.ts` 的工具数量断言 31 → 33**：这个文件不在合同点名的共享文件清单里，但断言的是默认工具面的件数，按「工具数量类断言按实际改数字」改了。

## 3. 五条门禁（真实输出尾部）

门禁 1–4 在提交 `41808db7` 所含的内容上运行（先跑后提交，提交只做 `git add` / `git commit`，内容逐字节相同；之后的提交只新增本报告，不在前四条门禁的检查范围内）。每条都经 `bash …/sac/cpu-lock.sh` 串行跑，npm / npx 前加了 Node 23.11.1 的 PATH。

### 门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三条分别运行，全部 `exit=0`、tsc 无任何输出：

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-a2/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
exit=0

> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
[task-engine dist] 清单已写入 …（同一行，fingerprint 同上）files=9
exit=0

> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit
[task-engine dist] 清单已写入 …（同一行，fingerprint 同上）files=9
exit=0
```

顺带确认三条命令真的覆盖到新文件（`tsc --listFilesOnly`）：`tsconfig.app.json` 列出了 `src/core/dispatch-policy/*.ts`、`dispatch-policy-service.ts`、`tools/dispatch-policy.ts`、纯模块测试与服务测试；`tsconfig.test.json` 在此之上还列出了 MCP 工具的测试；根 `tsconfig.json` 列出了全部源码文件。

### 门禁 2 · `npx eslint <改动的源码文件>`（只列文件，没有列 `__tests__`）

```
src/app/services/dispatch-policy-service.ts
src/core/dispatch-policy/{defaults,diff,index,internal,types,validate}.ts
src/stratix-gateway/index.ts
src/stratix-gateway/mcp/{context,envelope,server,types}.ts
src/stratix-gateway/mcp/tools/dispatch-policy.ts
eslint exit=0        （无任何输出：0 error、0 warning）
```

### 门禁 3 · `npx jest src/core/dispatch-policy src/stratix-gateway/mcp src/architecture --runInBand`

```
Test Suites: 31 passed, 31 total
Tests:       467 passed, 467 total
Snapshots:   0 total
Time:        9.762 s, estimated 12 s
Ran all test suites matching /src\/core\/dispatch-policy|src\/stratix-gateway\/mcp|src\/architecture/i.
jest exit=0
```

（31 套 = 纯模块 3 套 + `src/stratix-gateway/mcp` 23 套 + `src/architecture` 5 套，后者已含在同一条命令里。）

### 门禁 4 · 全量 `npx jest --maxWorkers=4`

```
Test Suites: 1 skipped, 551 passed, 551 of 552 total
Tests:       19 skipped, 9077 passed, 9096 total
Snapshots:   0 total
Time:        63.706 s
Ran all test suites.
jest exit=0
```

0 失败；19 条 skipped 与基线一致。跑完没有残留的 jest 进程。

### 门禁 5 · `git -C /home/hotjp/Work/stratix-sac-a2 diff --check origin/master..HEAD`

```
origin/master = a950f387   HEAD = 41808db7
（无输出）
diff --check exit=0
22 files changed, 3345 insertions(+), 10 deletions(-)
```

本报告提交前对暂存区跑同一条检查（`git diff --cached --check`），提交后在终态 HEAD 上再跑一次 `origin/master..HEAD`，结果写在最终回复里。

## 4. 动过哪些共享文件

都是追加；只有 `docs/MCP-SPEC.md` 里改了原句（头部版本号与 §3.4 的一句，见下）。

| 文件 | 改动 |
|------|------|
| `src/stratix-gateway/mcp/types.ts` | 类型导入；`McpErrorCode` 末尾加 `'dispatch_policy_invalid'`；`McpHost` 末尾加可选端口 `dispatchPolicy?: DispatchPolicyService` |
| `src/stratix-gateway/mcp/context.ts` | `CoreMcpHostOptions` 末尾加 `dispatchPolicy?`；`createCoreMcpHost` 原样透传（没给就不挂这个键） |
| `src/stratix-gateway/mcp/envelope.ts` | `MCP_ERROR_CATALOG` 末尾加 `dispatch_policy_invalid`（`retryable: false`） |
| `src/stratix-gateway/mcp/server.ts` | 导入两件工具；`DEFAULT_MCP_TOOLS` 末尾追加 `dispatchPolicyGetTool` / `dispatchPolicySetTool` |
| `src/stratix-gateway/index.ts` | `createDispatchPolicyService({ dataDir })`，只挂到 `mcpHost` 的选项上（没有挂副驾 host） |
| `src/stratix-gateway/mcp/__tests__/registry.test.ts` | 硬编码清单末尾追加两个工具名 |
| `src/stratix-gateway/mcp/__tests__/transport.test.ts` | `tools/list` 期望清单末尾追加两个工具名 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts` | `registry.size` 31 → 33（标题同步） |
| `docs/MCP-SPEC.md` | 见下 |

`docs/MCP-SPEC.md` 共 11 处改动，分三类：

- **新增行**：§2.0 映射表末尾一行（`DispatchPolicyError.invalid_policy → dispatch_policy_invalid`）；新节 §2.26 / §2.27（接在 §2.25 之后）；§3.1 投影表末尾一行；§4.2「已登记的扩展动词」末尾登记 `set`；§5.5 表头之后新增 `v1.26` 一行；附录 A 错误码表末尾新增 `dispatch_policy_invalid` 行。
- **在原有行里追加内容**（原有文字没动）：目录行末尾两个链接；§3.4 只读清单与写工具清单各追加一项；§4.2「已占用域」里加 `dispatch_policy`（插在「无域」之前）；附录 A `internal_error` 行的「典型触发」一格里追加几种触发。
- **改了原句的两处**：① 头部状态 `Spec v1.25` → `v1.26`；② §3.4 的「`stratix_context_append` / `_compact` 是**唯一两件**不走状态机的写工具 —— 它们写的是…；它们的守门是…」这一句整句改写为「…/ `stratix_dispatch_policy_set` 是**仅有的三件**…前两件…第三件…」（「唯一两件」不改就是假话）。

没有碰：`tool-contract.test.ts`（不需要改）、`packages/task-engine/**`、合同禁改的全部路径、`docs/rubric/**`。

## 5. 鉴权（合同要求写明）

同配置类工具的现行做法（`stratix_context_append` / `stratix_context_compact`）：

- **不另设鉴权，不设 driver 守门**（不要求活跃 driver，不会报 `driver_not_active`）。信任边界沿用 MCP-SPEC §4.4：MCP client 与 Stratix 同机同用户，HTTP `/mcp` 只绑 `127.0.0.1`。
- **能调到 = 已经能访问 `/mcp` 端点**。本工具只在挂了 `dispatchPolicy` 端口的进程里可用，现状只有 gateway 的公共 `/mcp`；独立拉起的 stdio 子进程没有这个端口，两件工具如实回 `internal_error`。
- **约束靠三件事**：必填的 `reason`（≤ 500 码点）、两段式 `confirm`（先看 diff 再落盘）、只追加的审计账本（谁 / 为什么 / 改了什么）。
- **`actor` 与 `reason` 都不是信任凭据**：`actor` 是端点的缺省来源标签，`reason` 是调用方自述 —— 与 `origin` / `source` 同一口径（只用于留痕）。

给集成者提个醒：调度策略是**整个部署共用**的，改它会改变各池的用量（花多少钱）。现在任何能访问 `/mcp` 的本机 client 都能带 `confirm` 改它。要不要比配置类工具更严（比如要求活跃 driver、或只许界面改）是产品决定，不在 A2 范围。

## 6. 给集成者的提示

1. **会冲突的地方**（别的切片也在改）：`server.ts`（工具清单末尾与导入）、`types.ts`（`McpErrorCode` 与 `McpHost` 的末尾）、`context.ts`、`envelope.ts`（目录末尾）、`index.ts`（`mcpHost` 选项）、`registry.test.ts` / `transport.test.ts`（清单末尾）、`character-edit.test.ts`（件数）、`docs/MCP-SPEC.md`。我的条目都加在各类清单的末尾；合并时保持其它切片条目的相对次序即可。
2. **合并后要按实际重排的数字**：MCP-SPEC 的版本号（我占了 `v1.26`，头部状态行也改成了 v1.26）、条目号 §2.26 / §2.27、正文里的「第 32 / 33 位」「三十三件」，以及测试里的件数断言（`character-edit.test.ts` 的 33）与两个硬编码清单。
3. **没动的过期计数**：`registry.test.ts` 的标题、`transport.test.ts` 的注释、`server.ts` 的注释里还写着「二十七件 / 27 件」。它们在本切片之前就已经不对，且别的切片多半也要改这几行，留给集成时一并处理。
4. **泵（后续切片）怎么接**：`createDispatchPolicyService({ dataDir }).get()` 回 `{ policy, source, problem }`；`source === 'degraded'` 表示文件坏了、现在用的是缺省策略，把 `problem` 报给人。纯模块从 `src/core/dispatch-policy` 桶文件导入；格式版本 `DISPATCH_POLICY_VERSION = 1`。
5. **性能提醒**：服务每次调用都重新读盘、不缓存（人手改了文件立刻生效）。策略通常只有几 KB，但合法策略最大可到约 205 万字节（各项顶格）—— 泵不要在每次派活的循环里调 `get()`，按节拍或按变更取一次就够。
6. **副驾端点**：两件工具不在 `ATLAS_COPILOT_MCP_TOOL_NAMES` 里，副驾 host 上也没有 `dispatchPolicy` 端口。要让副驾读 / 改策略，需要白名单加上工具名、并给那个 host 挂端口。
7. **审计行格式**：一行一条 `{ at, actor, reason, diff }`，`diff` 与预览回执里的同一份；现状 `actor` 恒为 `external:mcp`。

## 7. 性能与资源自检

- **阻塞**：服务是同步 fs 操作，只在小文件上做（策略文件上限 4 MiB，审计是追加一行）；调用频率等于人 / 副驾改策略的频率，不在任何循环里。最大合法策略的那条单测，jest 报告的一次性耗时约 72 ms（不是基准）。
- **增长**：策略文件大小被校验上限封顶（池 / 类别 / 名单各 ≤ 64、名字 ≤ 64 位）。审计账本只追加、**没有轮转** —— 只在带 `confirm` 的改动时各追加一行，增长由人的操作次数决定，见第 8 节。
- **清理**：临时文件在 `finally` 里删除；没有定时器、监听器、连接。
- **工具链**：门禁全部经 `cpu-lock.sh` 串行，全量 jest 固定 `--maxWorkers=4`，eslint 只跑改动的源码文件。

## 8. 没做的事

- **不接调度泵、不改任务记录、不做池的额度探测**（合同「不做」）。本版落盘的策略不会改变任何派活行为。
- **审计账本**：没有读账本的接口或工具，没有轮转 / 压缩；策略文件与审计行都没有 `fsync`（写盘是「临时文件 + rename」，审计是追加写），掉电时的持久性是尽力而为。
- **副驾端点的白名单**没有加这两件工具（见第 6 节第 6 条）。
- **多进程写**：没有跨进程锁，前提是只有 service 进程写这两个文件。
- **过期的「二十七件」计数**没有改（见第 6 节第 3 条）。
- 没有改策略的界面；没有给策略文件做迁移工具（版本不是 1 的文件按坏文件降级）。
