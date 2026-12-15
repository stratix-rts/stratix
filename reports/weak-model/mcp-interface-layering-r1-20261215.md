# MCP 接口分层：worker/副驾双视图 + 方言统一 + compact 投影（mcp-interface-layering-r1）

> 执行者：观澜（Stratix 受控实验执行员）｜分支：`autopilot/mcp-interface-layering-r1`｜基线：`c7d716db`
> 报告日期：2026-12-16

## 0. 开工时的实际工作目录与分支（实测输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797350065052_41/worktree

$ git rev-parse --abbrev-ref HEAD
autopilot/mcp-interface-layering-r1
```

本单的全部改动只落在这个目录里（50 个文件，6 次提交，无 push / 无 PR / 无 merge，未写主检出）。

**提交序列**（每 ≤15 分钟一次，遵守增量纪律）：

| 提交 | 内容 |
|---|---|
| `91cdac3d` | 接口分层第一段：参数方言层（dialect.ts）+ compact 投影（compact.ts）+ worker 视图装配（worker.ts） |
| `10749e27` | 方言层收口：入参全表驼峰 + 必填最小化 + 投影开关（`debug: true`） |
| `ac33edbf` | 方言层补数组元素字段 + 令牌回喂同拼写（认领回执 `scopeToken`）+ 仓内调用方适配 |
| `ef682221` | 冷启动验收 + 双视图广播断言（验收金标准落成用例） |
| `006bb2f0` | 契约文档同步方言/双视图/投影 + usage day/series 形状归一 |
| `91e09ee3` | import 序对齐（eslint import/order） |

---

## 1. 一句话结论

**做完了**：73 件工具的入参方言全表统一为 camelCase（硬切换，无拼写变体静默兼容）、必填最小化、
回执默认 compact 投影（`debug: true` 取全量）、tools/list 按调用方身份分三个面（stdio worker 十件 /
`/mcp/copilot` 副驾 / `/mcp` 主面），并落成**自动化冷启动验收**：零上下文 agent 只凭 `tools/list` 的 schema，
在 worker 视图上把两条样例任务链（enqueue→claim→heartbeat→question→complete 与 enqueue→claim→fail）
走完，**每一步第一次调用就成功**（实测输出见 §5）。

### 完成标准逐条对照

| 派单完成标准 | 落点 | 证据 |
|---|---|---|
| ① `tools/list` 按调用方身份广播（stdio=worker / `/mcp/copilot`=copilot / `/mcp`=main） | `src/stratix-gateway/mcp/worker.ts`（`WORKER_MCP_TOOL_NAMES` 十件 + `createWorkerMcpServer`）、`copilot.ts`（副驾白名单不变）、`server.ts`（主面全量） | `__tests__/dual-view.test.ts` 五个用例（§5.3） |
| ② 方言 camelCase + 必填最小化 + cancel 的 reason + update 对齐 + day/series 归一；键名逐字、无静默变体 | `dialect.ts`（广播 schema + 运行期 schema 门同一份）、`scope-guard.ts`（补全驼峰 `taskId`/`claimEpoch`）、`tools/pull.ts`（结局三件 `required` 去掉 `task_id`）、`tools/mission.ts`（`mission_cancel` 加 `reason`；`mission_update` 补 `mission_id` 单条寻址 + 标签词表与 `mission_create` 对齐）、`tools/usage.ts`（day/series 形状归一） | `__tests__/dual-view.test.ts`「三个面广播出去的 schema 一个下划线拼写都不许剩」+ 全量 jest 绿 |
| ③ 默认 compact 投影，`debug` 取全量 | `src/stratix-gateway/mcp/compact.ts`（协议层一处投影）+ `server.ts`（`debugRequested` 分流） | `__tests__/cold-start.test.ts`「投影」用例 + 各工具既有用例（`debug: true` 取全量） |
| ④ 冷启动样例任务集 100% 一次调用成功 | `__tests__/cold-start.test.ts`（真 core + 真 task-service + 真 stdio 传输） | §5.2 实测输出 |

---

## 2. 交付物清单

### ① worker 视图装配

- **新增** `src/stratix-gateway/mcp/worker.ts`：`WORKER_MCP_TOOL_NAMES`（十件）+ `createWorkerMcpServer(host, options?)`。
  可见集 = 入队 / 认领 / 续租 / 自己任务的只读面（状态 / 结果 / 终态事件清单）/ 结局三件 + 提问 / 合同读取（`stratix_context_get`）。
  **不可见**：`stratix_mission_*` 全套、`world_snapshot`、`usage_list`、`driver_*`、`dispatch_policy_*`、
  编排写面（`delivery_merge` / `release_deploy` / `escalate_report`）、`session_*`、`character_*`、`project_*`。
- 白名单是**显式列举**（不是「全量减去黑名单」）：新工具默认不给 worker 看，要开是人显式开一条。
  白名单里有未注册的工具 ⇒ 装配时当场抛错（契约歧义必须暴露）。
- **接线**：`src/stratix-gateway/mcp/bin/stratix-mcp.ts`（stdio 入口）改挂 worker 视图，stderr 一行
  「[mcp] Stratix MCP server 已启动（stdio · worker 视图）」。

### ② 73 件工具的 schema 方言统一 + 仓内调用方适配

- **新增** `src/stratix-gateway/mcp/dialect.ts`：对外广播的 schema 与运行期 schema 门用**同一份驼峰 schema**；
  门放行后由方言层把驼峰键转回实现内部的键（`toInternal`），工具实现一个字不动。
- **必填最小化**：`stratix_task_heartbeat` / `_complete` / `_fail` / `_question` / `_status` / `_result` /
  `stratix_review_submit` 的任务键不再必填（带作用域令牌时由令牌绑定推导）。
- **cancel 的 reason**：`stratix_task_cancel` 已有 `reason`；`stratix_mission_cancel` 补上可选 `reason`（一句话，回执带出 ⇒ 审计可见）。
- **update 对齐 create**：`stratix_mission_update` 补单条 `missionId` 寻址（与 `stratix_mission_create` 同款），
  标签词表口径与 create 一致（受控词表 `<命名空间>:<名字>`，四种命名空间）。
- **day/series 归一**：`stratix_usage_list` 的 `days` 自带逐日序列语义（不再要求 `series=true` 配对；
  「days 没配 series」这个错误码随之消失），日期只有两种形状：`day`（单日过滤）/ `days`（桶清单），都归到同一日键词表。
- **仓内调用方适配**（全部随本单改完）：
  - `src/app/services/worker-context.ts`（只读展开口的入参：`missionId` / `taskId`）、
  - `src/app/services/wake-adapter.ts`（开工 prompt：worker 照抄 prompt 里的键名，prompt 写错 = worker 递一个 schema 门不认的键）、
  - `src/app/services/gap-ledger.ts`（账本值白名单补驼峰那一份，否则「是哪个 id 被拒」这一格会退化成形状）、
  - `docs/MCP-SPEC.md`（入参 schema 全表改驼峰 + 新增三节）、`docs/COPILOT-HANDBOOK.md`、`docs/EVAL-OPTIMIZE-LOOP.md`、`docs/GAP-LEDGER.md`、
  - 仓内全部相关用例（gateway 124 套 + app 侧 eval-optimize / wake-adapter / gap-ledger 等）。

### ③ compact 投影 + debug 开关

- **新增** `src/stratix-gateway/mcp/compact.ts`：协议层一处投影，去掉 `poll` 回显、`from_store`、
  `unit_count` / `automatic_reassign_limit` 这类冗余派生字段，以及值为 `null` 的字段。
- 投影做在**协议层**而不是逐工具各写一套 —— 73 份口径必然漂移；一处投影 ⇒ 三个视图拿到的是同一个形状。
- `debug: true`（**每件工具都有**，写进广播的 schema，调用方看得见）⇒ 回全量投影。

### ④ 冷启动测试 + 双视图断言测试

- **新增** `src/stratix-gateway/mcp/__tests__/cold-start.test.ts`：真 core 运行时 + 真 task-service + 真凭据服务 +
  真 stdio 传输（`startStdioMcpServer` + 行帧 JSON-RPC）的 worker 视图；零上下文 agent 只凭 `tools/list` 的 schema 走完两条样例链。
- **新增** `src/stratix-gateway/mcp/__tests__/dual-view.test.ts`：三个面的工具集断言 + 「三个面广播出去的 schema 一个下划线拼写都不许剩（含数组元素）」。

### ⑤ 报告

- 本文件（`reports/weak-model/mcp-interface-layering-r1-20261215.md`）。
- 迁移指南：`reports/weak-model/mcp-interface-layering-r1-dialect-migration.md`（逐键对照表 + 调用方改动清单）。

---

## 3. 关键取舍（派单要求解释 trade-off 的那条）

### 3.1 方言落在**协议边界**，不改 73 份工具实现

**选法**：新增一层 `dialect.ts`，在注册表装配时把每件工具的 `inputSchema` 驼峰化（广播出去的那一份），
并在 handler 之前把驼峰键转回实现内部的键。

**为什么这样**：对外契约只有一处（`tools/list` 广播的 schema + 运行期 schema 门）——「键名逐字」这件事只在一个地方可审计；
逐个工具改 21k 行工具代码会把同一件事散成 73 份，且每份都要各自改测试。core 侧的数据面本来就是 camelCase
（`CharacterTask.missionId` / `idempotencyKey`），MCP 层的下划线拼写只是对外曾经的口径。
硬切换靠 schema 门兑现：驼峰 schema + `additionalProperties:false` ⇒ 下划线拼写进不来（回 `invalid_arguments`，
**不做拼写变体静默兼容**）。

**代价（如实说）**：
1. 工具实现内部仍读下划线键 —— 仓内**直接调用 handler** 的单测仍用内部拼写（它们绕过注册表，不经过方言层）；
   对外契约（`tools/list`）与内部实现是两套拼写，这是**有意的边界**，不是漂移。
2. 错误文案里的键名按**入参词表**统一改写成驼峰 —— 副作用是：描述/文案里提到的**回执字段名**也会被改成驼峰
   （回执字段本身仍是下划线拼写）。这是本次已知的一处口径瑕疵，列在 §7 遗留里。
3. **回执字段名整体没有改**（仍是 `task_id` / `base_ref` 这类下划线形状）—— 回执字段名是既有契约的一部分，
   整体改名要动上千处断言与仓外调用方，超出本单边界。**唯一例外是作用域令牌 `scopeToken`**（见 §3.3）。

### 3.2 compact 投影做在**传输层一处**，不是逐工具

**选法**：协议层统一投影（`compact.ts`），`debug: true` 作为**统一入参**写进每件工具的广播 schema。

**为什么这样**：投影规则若逐工具各写一套，73 份口径必然漂移（而且漂移了没人发现）；传输层一处投影 ⇒
主面 / 副驾面 / worker 面拿到的是同一个形状，验收也只是验一处。`debug` 做成**入参**（而不是 HTTP 头 / 连接参数）
是因为 stdio 通道没有头载体 —— agent 唯一能表达「我要全量」的方式就是随这次调用带一个键。

**代价**：投影是**协议层统一**的，没法「只给某几件工具开投影」；调用方想要全量只能整次调用带 `debug: true`。
另有一处已知不对称：**失败信封恒定 compact**（错误路径上 `debug` 不生效）—— 错误信封本来就不大，
少一个分支比多一个分支稳。

### 3.3 作用域令牌：回执字段与入参**同拼写**

认领回执里的令牌字段从 `scope_token` 改成 `scopeToken`。理由：它是**唯一**一个「既是回执字段、又是下一次调用的入参」的字段 ——
同拼写才能被 agent 逐字复制（冷启动判据要求的就是这个）。写成下划线拼写的话，agent 照抄回执就会递一个 schema 门不认的键名。
其余回执字段不动（理由同 §3.1 第 3 点）。

---

## 4. 冷启动判据怎么落成自动化

**「零上下文」怎么保证**：测试里的冷 agent 只拿到两样东西 —— `tools/list` 的 schema，和自己上一步的回执。
它**不许**发明 schema 之外的键名（断言逐条核对：传的每个键都必须是该工具 schema 声明过的属性；
schema 标了必填的键必须都给了）。这条纪律由用例本身兜住：**它传错键名 = 测试红**，
所以「光看 schema 不足以正确调用」这种情况不可能悄悄溜过去。

**「一次调用成功」怎么保证**：客户端记录每次 `tools/call` 的工具名；整条链跑完后断言调用序列**逐条**等于
`[enqueue, claim, heartbeat, question, complete]` / `[enqueue, claim, fail]` —— 有任何一次重试或补调，
序列就不对，测试红。失败信封（`ok:false`）在冷 agent 里直接抛错，不会被当成「再试一次」。

**为什么用真东西**：协议面走真 stdio 传输（行帧 JSON-RPC，与线上 worker 同一条路），业务面走真 core 运行时 +
真 task-service + 真凭据服务（认领/续租/结局的权威语义在那儿），只有 worktree 托管器是假的
（git 动作不在本用例的判据里）。不打桩工具 —— 冷启动的意义就是「真契约下零上下文可走通」。

---

## 5. 验收证据（实测输出）

### 5.1 类型检查 / lint / 全量用例

```
$ npm run typecheck
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
...
（无 error TS 输出 ⇒ 0 错）
```

```
$ npx eslint --cache <本单改动的 14 个源文件>
（无输出 ⇒ 0 问题；EXIT=0）
```

```
$ npx jest --maxWorkers=4
Test Suites: 1 skipped, 825 passed, 825 of 826 total
Tests:       19 skipped, 12865 passed, 12884 total
Snapshots:   1 passed, 1 total
Time:        95.242 s
Ran all test suites.
```

> 1 套 19 例 skip 是仓里既有的条件跳过（与本单无关）；**0 失败**。

### 5.2 冷启动实测（`npx jest src/stratix-gateway/mcp/__tests__/cold-start.test.ts --verbose`）

```
PASS src/stratix-gateway/mcp/__tests__/cold-start.test.ts
  冷启动：零上下文 agent 只凭 tools/list 的 schema 就能一次调用成功（worker 视图 · stdio）
    ✓ worker 视图的 tools/list 只有十件：看不见编组任务 / 用量 / 驱动者 / 策略 / 编排写面 (14 ms)
    ✓ 样例任务集①：enqueue → claim → heartbeat → question → complete，每步第一次调用就成功（零重试） (23 ms)
    ✓ 样例任务集②：enqueue → claim → fail（另一条 worker 的收尾路），同样每步第一次就成功 (3 ms)
    ✓ 必填最小化：worker 协议四件的 taskId 不再是必填（作用域令牌能推导出是哪一条） (3 ms)
    ✓ 投影：缺省 compact（无 poll 回显 / 无 null 字段），debug: true 取全量 (3 ms)
```

**样例任务集① 的实际调用序列**（用例断言的就是它，不是「大概按这个顺序」）：
`stratix_task_enqueue` → `stratix_task_claim` → `stratix_task_heartbeat` → `stratix_task_question` → `stratix_task_complete`，
每件恰好一次；② 是 `stratix_task_enqueue` → `stratix_task_claim` → `stratix_task_fail`。

### 5.3 双视图广播实测（`npx jest src/stratix-gateway/mcp/__tests__/dual-view.test.ts --verbose`）

```
PASS src/stratix-gateway/mcp/__tests__/dual-view.test.ts
  双视图广播：tools/list 按调用方身份分面
    ✓ worker 面（stdio）= 十件 worker 协议工具；看不见 mission / 用量 / 驱动者 / 策略 / 编排写面 (8 ms)
    ✓ 副驾面（/mcp/copilot）= ATLAS_COPILOT_MCP_TOOL_NAMES，一件不多一件不少 (3 ms)
    ✓ 主面（/mcp）= 全量工具（DEFAULT_MCP_TOOLS） (5 ms)
    ✓ 视图之间各有各的职责：worker 面 ⊂ 主面；副驾面那几件 worker 协议工具不开放（编排者不替 worker 报结局） (2 ms)
    ✓ 三个面广播出去的 schema 全是驼峰拼写：下划线拼写一个都不许剩（含数组元素） (6 ms)
```

**工具件数实测**：`default 73 / copilot 56 / worker 10`（`DEFAULT_MCP_TOOLS` / `ATLAS_COPILOT_MCP_TOOL_NAMES` /
`WORKER_MCP_TOOL_NAMES`）。

### 5.4 硬切换的负例（不是「兼容」而是「拒」）

- `stratix_task_assign` 的下划线别名 `allow_foreign` / `idempotency_key` **已删除**；
  用例改为断言「snake 拼写不被认 + 广播 schema 里没有这个键」（`task-wip-scope-preflight.test.ts`）。
- `stratix_task_assign` 的 `mission_id`（下划线拼写）递进来 ⇒ schema 门回 `invalid_arguments`（`task.test.ts` 已有该负例）。
- 方言层补齐了**数组元素**的字段驼峰化（此前广播出去的 schema 里还留着 4 处下划线拼写：
  `children[].instance_id` / `children[].depends_on_keys` / `tracks[].character_id` / `sections[].source_track`）——
  现在三个面广播出去的 schema 一个下划线拼写都不剩（§5.3 最后一条用例就是这条门）。

---

## 6. 仓外调用方清单与迁移提示（**本单未改，由父会话在合并窗口适配**）

派单明确：仓外调用方由父会话在合并窗口适配，本单只列清单。以下为**实测**（读过源码，不是猜的）：

| 调用方 | 位置 | 受影响的地方 | 适配动作 |
|---|---|---|---|
| 调度真源（派单/结果 CLI） | `/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py` | ① `run_result`：`stratix_task_result {"task_id": …}`（第 1073 / 1106 / 1397 行）② `wait_until_terminal`：`stratix_task_wait {"task_id": …}`（第 1029–1030 行）③ 编组状态：`stratix_mission_status {"mission_id": …}`（第 1271–1272 行） | 三处入参键改驼峰：`taskId` / `missionId`；**读回执里的字段名不变**（回执仍是 `task_id` 等下划线拼写），只有认领回执的令牌是 `scopeToken` |
| 调度包装（薄包装，转交真源） | `/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py` | 自身不构造 MCP 入参（只转交真源） | 无需改；但它转交的真源就是上一行那份 |
| 通用 MCP 调用器（纯 transport） | `~/.openclaw/workspace/scripts/stratix-mcp.py` | 自身不构造入参（入参来自命令行 JSON） | 调用方给入参时改驼峰即可；`--tools` 列出的工具名不变 |

**迁移提示（逐键对照）**：见 `reports/weak-model/mcp-interface-layering-r1-dialect-migration.md`
（含 `mission_id→missionId` / `task_id→taskId` / `scope_token→scopeToken` / `base_ref→baseRef` /
`timeout_ms→timeoutMs` / `worker_id→workerId` / `wake_ticket→wakeTicket` / `claim_epoch→claimEpoch` /
`instance_id→instanceId` / `character_id→characterId` / `reason_code→reasonCode` 等全表 + 调用方改动清单七条）。

**另有一处仓内、但落在禁改区的调用方（如实列出）**：
`src/core/needs-you/needs-you-summary.ts`（第 470 / 537 / 681 行）在「需要你」条目的 `action` 段里给出
`{ tool: "stratix_task_status", args: { task_id: id } }` 这类**展示用**的下一步提示。`src/core` 在本单的禁改清单里，
**未改**；且该字段只被 HUD 渲染成一行文字（`src/hud/panels/needs-you-catalog.ts`），**不会被当作 MCP 调用执行**，
因此不构成 schema 违约。请父会话在合并窗口决定是否一并改成驼峰（改了更整齐，不改也不影响调用面）。

---

## 7. 已知遗留与取舍（如实列出，不粉饰）

1. **回执字段名整体仍是下划线**（§3.1 第 3 点）：本单统一的是**入参**方言。回执字段整体改名要动上千处断言与仓外调用方，
   超出本单边界。唯一例外是 `scopeToken`（§3.3）。
2. **描述文本里的键名词元按「入参词表」统一改写成驼峰**：副作用是描述里提到的**回执字段名**也会被改成驼峰
   （如「回执里没有 `instanceId` 这个键」—— 回执里的键其实仍叫 `instance_id`）。这是口径瑕疵，不是行为差异
   （描述不影响 schema 门，也不影响任何返回体）。修干净要逐条人工辨认「这处说的是入参还是回执字段」，
   估算 30～60 分钟，本单时间预算优先给了冷启动与双视图验收。
3. **失败信封恒 compact**（`debug` 不生效）：错误路径上少一个分支。已知不对称，写在 §3.2。
4. **`usage` 的 day/series 归一**：本单按「`days` 自带序列语义」实现（少一个错误类）。
   派单原文「usage day/series 形状归一」没有更细的口径说明，这是本单的解释；
   若 owner 的原意是「单参数 `day` 同时接受单日与日期数组」，那需要 JSON Schema 联合类型
   （`type: ["string","array"]`）与运行期 schema 门的新分支 —— 未做，已在此登记。
5. **§二十二 在仓内找不到**：派单点名要通读的 `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md`
   **没有 §二十二**（该文件到 §十五 结束，168 行，与主检出逐字相同）。四个已决设计点按**派单正文**逐字实现，
   未自行发明口径。owner 的原意若与派单正文有出入，以 owner 为准。
6. **禁改区未碰**：`src/core` / `src/hud` / `src/world` / `src/app/services/persistence` / `packages` 一律未改
   （本单改动文件全在 `src/stratix-gateway` / `src/app/services`（三个文件）/ `docs` / `reports`）。

---

## 8. 复现命令

```bash
cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797350065052_41/worktree
npm run typecheck                                   # 0 错
npx eslint --cache <改动文件>                        # 0 问题
npx jest --maxWorkers=4                             # 825 套 / 12865 例过 / 0 挂
npx jest src/stratix-gateway/mcp/__tests__/cold-start.test.ts --verbose   # 冷启动 5 例过
npx jest src/stratix-gateway/mcp/__tests__/dual-view.test.ts --verbose    # 双视图 5 例过
```
