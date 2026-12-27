# 三层分域备忘录 R2 收编复核（mission_1797480364712_13）

> **本报告性质**：收编复核报告（D4）。D1 = 机械落位，D2 = 独立红线复核，D3 = 验收实跑，
> D4 = 本文件。**不修 WIP 缺陷**（只记录），**不改全局配置**，**不伪造成功**。
> 上游 WIP 提交：`2a44bc9e`（旧 worktree `task_1797477892077_1`，15 文件 +2620 −2）。
> 上游自评报告随收编一并落位：`reports/weak-model/memo-three-tier-20261217.md`。

## 0. 开工坐标

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797480392042_16/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797480392042_16

$ git log --oneline -1        # 开工时
8777aa6d docs(weak-model): 2026-12-17 指标日报——dsh/minimax 双一次通过，CC 两连败；收编模式第三次验证有效
```

## 1. 结论摘要

| 项 | 结论 |
| --- | --- |
| D1 15 文件落位 | ✅ cherry-pick 零冲突成功；15 文件 blob SHA 与 `2a44bc9e` **逐一相同** |
| D2 红线复核 | ✅ 三条红线均守住（worker 面零改动 / 主面零新增 / 注入可见性矩阵）——但**红线二的字面口径存在一处待裁定分歧**（见 §4） |
| D3 验收 | ✅ typecheck 0 / typecheck:app 0 / 备忘录用例 61 全过；全量 jest 893 套件过、1 例**负载计时抖动**（单跑复绿，非回归） |
| D4 报告 | ✅ 本文件 |
| 写域 | ✅ 15 文件全在 R2 写域内；工作区零出域残留 |

**一句话**：机械收编成功，红线守住；但**任务级备忘录不论 audience 都注入 worker** 这一条，
与 R2 SPEC D2 的字面口径「注入块只对 audience=worker 可见」不一致 —— 需父会话裁定（§4）。

## 2. D1 · 15 文件逐字节落位

### 2.1 落位方式

先试 cherry-pick（SPEC 指定的首选路径），**零冲突一次成功**，未触发只读 `index.lock`，
故未启用 `git diff 2a44bc9e^ 2a44bc9e | git apply` 的降级路径。

```
$ git cherry-pick 2a44bc9e
[stratix/task_1797480392042_16 fd12a45e] feat(memo): 三层分域备忘录——存储/注入块/副驾 MCP 四件 + 可见性矩阵守卫
 15 files changed, 2620 insertions(+), 2 deletions(-)
```

**未切分支 / 未 push / 未开 PR / 未 merge**；提交只落在本任务 worktree 的
`stratix/task_1797480392042_16` 分支上。

### 2.2 落位前的前置核对（基线可比性）

落位前先确认 WIP 的父提交与本任务 HEAD 在这 13 个既有源文件上**逐字节相同** ——
否则 cherry-pick 落位后的差异不能直接与 `2a44bc9e` 比对：

```
$ git diff --stat 3265bb61 HEAD -- <13 个 memo 相关源文件 + 两个 __tests__ 目录>
 .../__tests__/task-delivery-protected-path.test.ts | 112 +++++++++++++++++++++
 1 file changed, 112 insertions(+)
```

⇒ 唯一差异是一份**与备忘录无关**的既有用例（task_1797477902581_5 引入），13 个被收编的源文件零差异。

### 2.3 零差异校验（SPEC 指定 `git diff 2a44bc9e --stat`）

```
$ git diff 2a44bc9e --stat -- <15 个文件>
--- 空输出 = 零差异 ---
```

追加做了一轮 **blob 级 SHA 逐文件比对**（比 `--stat` 更硬，直接比对象）：

```
MATCH  reports/weak-model/memo-three-tier-20261217.md  36f80fcb2ee8000bd0170d3c9712a06ef00bd25c
MATCH  src/app/__tests__/memo-context-block.test.ts  35a7bb4332fc270ce18e31af8f3859e963d78805
MATCH  src/app/__tests__/memo-dispatch-injection.test.ts  2398b2ef39043e43bb92ef2c052078814f6a063f
MATCH  src/app/__tests__/memo-store.test.ts  1d541955992fb2446d848ca37cd6795f526144c7
MATCH  src/app/services/memo-context-block.ts  ae40c52f2de0c2aa9cd38c1ffee0aed74b43696d
MATCH  src/app/services/persistence/memo-store.ts  133a909229afa673a6c6723b72ad1bad124863b5
MATCH  src/app/services/task-service.ts  d3e1e22cb85b2980ce9cdd782250a55262566250
MATCH  src/stratix-gateway/mcp/__tests__/memo-tools.test.ts  df9bc3e6c76a72e4288eeb82bef40b9e42cdb987
MATCH  src/stratix-gateway/mcp/context.ts  ef5b8f172c26e9f5c7ef7ffde147d775ae7b9712b
MATCH  src/stratix-gateway/mcp/copilot.ts  8d3cc55c83f7767d4253149d097731c19252edbf
MATCH  src/stratix-gateway/mcp/tools/atlas.ts  ab075c1b6c60d0c2363cbf1d94519d9ce2ea12b8
MATCH  src/stratix-gateway/mcp/tools/memo.ts  74aeeeb306ba6706bace69da141089356d131d81
MATCH  src/stratix-gateway/mcp/types.ts  316da659f42ff60a5d8607ab54f1bda791b2ad6d
MATCH  src/stratix-gateway/service/boot.ts  2bb78716ec953a7185cdd40a437422f95367c0ac
MATCH  src/stratix-gateway/service/task-execution.ts  c48cdb3ac532eb1204e7062339ba60830098aa77
```

### 2.4 逐文件一致性结论

| # | 文件 | 落位 | 一致性结论 |
| --- | --- | --- | --- |
| 1 | `src/app/services/persistence/memo-store.ts` | 新增 | ✅ 与 `2a44bc9e` 逐字节相同 |
| 2 | `src/app/services/memo-context-block.ts` | 新增 | ✅ 同上 |
| 3 | `src/app/services/task-service.ts` | 改 | ✅ 同上（改动集中在 `:346` import、`:1914` 端口、`:3033-3046` 拼装器、`:4713` / `:6172` 两处首发注入点） |
| 4 | `src/stratix-gateway/service/boot.ts` | 改 | ✅ 同上（`:140` import、`:744` store、`:748` provider、`:759-760` 取件、`:928` 接线） |
| 5 | `src/stratix-gateway/service/task-execution.ts` | 改 | ✅ 同上（`:412` 透传 `provideMemoContext`） |
| 6 | `src/stratix-gateway/mcp/tools/memo.ts` | 新增 | ✅ 同上（四件 ToolSpec，`:298` 工具数组，`:306` 名字数组） |
| 7 | `src/stratix-gateway/mcp/tools/atlas.ts` | 改 | ✅ 同上（`:21` import、`:292` 注册进 `ATLAS_MCP_TOOLS`） |
| 8 | `src/stratix-gateway/mcp/context.ts` | 改 | ✅ 同上（`:163-169` 端口声明、`:541-545` 缺省装配、`:666-668` 挂 `host.memo`） |
| 9 | `src/stratix-gateway/mcp/registry.ts` | **未改** | ✅ 正确 —— 注册表是纯 `buildToolRegistry(specs)`（`:101`），主面不引入 memo ⇒ 无需改。写域授权了它但不需要动 |
| 10 | `src/stratix-gateway/mcp/copilot.ts` | 改 | ✅ 同上（`:6` import、`:96` 白名单追加） |
| 11 | `src/stratix-gateway/mcp/types.ts` | 改 | ✅ 同上（`:873-882` `McpHost.memo` 端口） |
| 12-14 | `src/app/__tests__/memo-{store,context-block,dispatch-injection}.test.ts` | 新增 | ✅ 同上 |
| 15 | `src/stratix-gateway/mcp/__tests__/memo-tools.test.ts` | 新增 | ✅ 同上 |
| +1 | `reports/weak-model/memo-three-tier-20261217.md` | 新增 | ✅ 同上（上游自评报告，随收编落位，**本报告是第二个报告，不覆盖它**） |

## 3. D2 · 红线独立复核（逐条给 file:line）

### 3.1 红线一：worker 面（stdio 九件白名单）零改动 —— ✅ 守住

| 证据 | 位置 |
| --- | --- |
| `worker.ts` **完全未被 WIP 触碰** | `git diff --stat 2a44bc9e^ 2a44bc9e -- src/stratix-gateway/mcp/worker.ts` → **空输出** |
| worker 白名单仍是 10 条（= 九件 + 一件入队），逐字未变 | `src/stratix-gateway/mcp/worker.ts:38-53`（`stratix_task_enqueue` / `claim` / `heartbeat` / `status` / `result` / `events` / `complete` / `fail` / `question` / `stratix_context_get`） |
| worker 面的工具面靠**双交集**收窄，主面没有的备忘录工具进不来 | `worker.ts:70`：`DEFAULT_MCP_TOOLS.filter((tool) => allowed.has(tool.name))` —— 备忘录四件既不在 `DEFAULT_MCP_TOOLS`，也不在白名单 |
| 主面工具数组无 memo | `server.ts:106` `DEFAULT_MCP_TOOLS` 起，`:173` 收尾，全数组无 `memo` 字样（`grep memo server.ts` → 空） |
| 有专测钉住 | `src/stratix-gateway/mcp/__tests__/memo-tools.test.ts`：「worker 视图**一件都不许有**备忘录工具」「worker 面 tools/list 里看不到备忘录四件」；`dual-view.test.ts:59` 与 `cold-start.test.ts:314` 断言 worker 的 tools/list **恰好等于** `WORKER_MCP_TOOL_NAMES`（一件不多一件不少） |

### 3.2 红线二：注入块只对 audience=worker 可见 —— ⚠️ 主体守住，但字面口径有一处分歧

**守住的部分**（`src/app/services/memo-context-block.ts:237-243`，`isWorkerVisibleMemo` 是唯一判据）：

```ts
export function isWorkerVisibleMemo(memo: MemoRecord): boolean {
  const kind = memoScopeKind(memo.scope);
  if (kind === 'system') return false;                    // ① 系统级绝不进块
  if (kind === 'project') return memo.audience === 'worker';  // ② 项目级只进 audience=worker
  if (kind === 'task') return true;                       // ③ 任务级无条件进块
  return false;                                           // 形状不合法不放行
}
```

- 守卫落在**渲染层**而非只在 provider 侧 ⇒ provider 取多了也漏不进 worker 块
  （`memo-context-block.ts:311` `renderSections` → `selectWorkerVisibleMemos`）。
- provider 侧只取**项目级 + 任务级**两层，系统级根本不入候选
  （`src/stratix-gateway/service/boot.ts:759-760`）。
- 有专测钉住 ①②③ 与「跨项目零串扰」（`memo-context-block.test.ts:47-107`）。

**分歧的部分（唯一一条，等父会话裁定 —— 见 §4）**：任务级条目**不论 audience 都注入**。

### 3.3 红线三：主面 /mcp 不新增备忘录工具（只进副驾面）—— ✅ 守住

| 证据 | 位置 |
| --- | --- |
| 备忘录四件注册在**副驾注册表** | `src/stratix-gateway/mcp/tools/atlas.ts:292`：`ATLAS_MCP_TOOLS = [ ...existing, ...MEMO_MCP_TOOLS ]` |
| 副驾白名单追加四件 | `src/stratix-gateway/mcp/copilot.ts:96`：`...MEMO_MCP_TOOL_NAMES` |
| 副驾装配面 = `DEFAULT ∪ ATLAS` 交集白名单 | `copilot.ts:105`：`[...DEFAULT_MCP_TOOLS, ...ATLAS_MCP_TOOLS].filter((tool) => allowed.has(tool.name))` |
| **主面装配只喂 `DEFAULT_MCP_TOOLS`**（备忘录工具不在其中 ⇒ 主面看不见） | `server.ts:361` `options.registry ?? buildToolRegistry(DEFAULT_MCP_TOOLS)`；`server.ts:530` `createMcpServer({ host, registry: buildToolRegistry(DEFAULT_MCP_TOOLS) })` |
| 主面件数**被既有测试钉死 76**，且收编后仍是 76 | `bearer-auth.test.ts:115` / `:333` `expect(body.result.tools.length).toBe(76)`；`character-edit.test.ts:336` `expect(registry.size).toBe(76)`；`server-version.test.ts:119` `expect(registry.listTools()).toHaveLength(76)` —— 三处均随本次落位一起复跑通过（见 §5.4） |
| 副驾面 tools/list 能看到四件 | `memo-tools.test.ts`：「副驾视图注册了备忘录四件」「副驾面 tools/list 里能看到备忘录四件」「副驾面装配不抛错（白名单没有悬空项）」 |
| 无悬空引用（白名单 ⊆ 已注册） | `copilot.ts:108-110` 装配期当场抛错；`memo-tools.test.ts` 专测覆盖 |

### 3.4 红线四：不新增任务相位取值 —— ✅ 守住

- 全 WIP 新增行里与相位相关的只有两处 `scripted({ type: 'done', ... })`（`memo-dispatch-injection.test.ts` 的**传输层事件**夹具，`type` 是 transport 事件类型，不是任务相位）。
- `src/app/services/task-service.ts` 的改动只涉及上下文块拼装（`:346` / `:1914` / `:3033-3046` / `:4713` / `:6172`），**未触碰相位枚举与状态机**。
- `src/core/**` 与 `packages/**` 零改动。

### 3.5 红线五：不写主检出与其它 worktree —— ✅ 守住

- 只读旧 worktree 取 WIP（`git -C <旧 worktree> show --stat 2a44bc9e`），未写入。
- 写操作全部在本任务 worktree 内；`git status --porcelain` 收尾为空（工作区干净）。

## 4. 独立发现 · 唯一一条待裁定分歧（只记录，不修）

### 4.1 现象

**任务级备忘录即使 `audience=copilot`（副驾专用），也会被注入 worker 的派单 prompt。**

三处代码合成这个事实：

1. **写入口允许该组合存在** —— `src/stratix-gateway/mcp/tools/memo.ts:234-238`：
   `requireScope(...)` 与 `requireAudience(...)` 各自独立校验，**scope 与 audience 之间没有任何交叉约束**。
   因此 `stratix_memo_set` 接受 `{ scope: "task:<id>", audience: "copilot", ... }` 并成功落盘
   （`memo.ts:239-248` 构造记录 → `store.put`）。
2. **渲染层无条件放行任务级** —— `src/app/services/memo-context-block.ts:241`：
   `if (kind === 'task') return true;` —— **不看 audience**。
3. **注入管线照单注入** —— `src/app/services/memo-context-block.ts:322-325` 把任务级条目渲染进 `# 任务说明` 分节；
   `src/app/services/task-service.ts:3040-3045` → `:4713` / `:6172` 两处首发注入点把它拼进 prompt。

### 4.2 与 R2 SPEC D2 的字面口径的差距

R2 SPEC 的 D2 红线原文是「**注入块只对 audience=worker 可见**」。
按字面读，任务级 + `audience=copilot` 的条目不该进 worker 块；**当前实现会进**。

### 4.3 上游 WIP 已自行标记了同一条（不是本单新发现的上游缺陷）

收编落位的上游报告 `reports/weak-model/memo-three-tier-20261217.md:317-319`（**R1 · 任务级 audience 语义**）已如实记录：

> 任务级条目**不论 audience 都注入**（严格照 brief 原文「只取 audience=worker 的项目级条目 + 任务级条目」实现）。
> 若 owner 的意图是「任务级也要分 audience」，这就是一条偏差，改动很小（渲染层一个条件），
> 但会改动 brief 口径 ⇒ 等 owner 裁定。

⇒ **口径分歧的根因是 brief 与 R2 SPEC 两份票面的措辞不一致**：上游按原 brief 实现，
R2 SPEC 的红线措辞写成「只对 audience=worker 可见」。**本单是机械收编，不改这行判定**，
按红线「发现 WIP 本身的缺陷只记录不修」如实上报。

### 4.4 该组合**无任何测试覆盖**

- `memo-context-block.test.ts` 的 ①②③ 三个用例分别覆盖「系统级」「项目级×audience」「任务级」，
  但任务级用例（`:70-76`）的 audience 取的是 helper 缺省值 `'worker'`
  （helper 定义 `:33-45`，缺省 `audience: 'worker'`）。
- `memo-dispatch-injection.test.ts` 的「任务级条目进派单 prompt」（`:177-183`）同样用缺省 `'worker'`。
- ⇒ `task` scope × `audience='copilot'` 这一格**是空白格**：既没有钉住「该注入」，也没有钉住「不该注入」。

### 4.5 修与不修的取舍（供父会话裁定，本单不动）

| 选项 | 改动面 | 代价 |
| --- | --- | --- |
| **A. 保持现状**（照原 brief） | 零 | 与 R2 SPEC 的红线措辞不符；副驾若误把编排面向条目写进任务级，会意外进 worker prompt |
| **B. 任务级也按 audience 分流**（渲染层一个条件） | `memo-context-block.ts:241` 改成 `return memo.audience === 'worker';` | 改动很小，但**改动了原 brief 的口径**，且需补一条测试钉住新语义 |
| **C. 写入口就拒收该组合** | `memo.ts` 的 `requireScope`/`requireAudience` 加交叉校验 | 收得更紧，但同样改口径；且会拒掉「先写后改」的场景 |

**建议**：若 owner 的原意确为「只对 audience=worker 可见」，取 **B**（渲染层一个条件 + 补一条
`task×copilot` 用例钉死），改动面最小且与矩阵其余两格口径统一。**在裁定前不动。**

### 4.6 其余遗留风险（原样承接上游 R2–R7）

上游报告 `:320-333` 已列出 R2（项目 id 归一在组合根）/ R3（无实例 ⇒ 不取项目级）/ R4（`docs/MCP-SPEC.md`
工具矩阵欠账）/ R5（续发不注）/ R6（单机单写无并发锁）/ R7（`listAll()` 遍历项目目录）。
本单复核后确认**这六条描述与当前代码一致**，逐条不重复展开（复核证据：

- R2：`boot.ts:757` `canonicalProjectId(rawInstanceId)`；`memo-context-block.ts:211-218` 注释说明为何 service 层不归一。
- R3：`boot.ts:756-757` 解析不到实例 ⇒ `return null`，不回落默认项目。
- R4：`grep stratix_memo docs/MCP-SPEC.md` → **空**（文档矩阵确实没有这四件；`docs/` 不在本单写域）。
- R5：`task-service.ts` 的改动只落在首发两处（`:4713` / `:6172`），续发口 `buildResumedTaskPrompt` 未接线。
- R6：`memo-store.ts:36-38` 文件头已声明「单机单写，不做跨进程锁」。
- R7：`memo-store.ts:291-328` `listAll()` 遍历 `<dataDir>/projects/*/memos.json`，任务级不入全量清单。

## 5. D3 · 验收实跑（原始输出尾部）

> 执行环境：Node 23.11.1 / npm 10.9；20 核机器；按 CPU 纪律**串行**跑（typecheck → typecheck:app → jest → eslint），
> 未与任何其它 CPU 密集型任务并发。

### 5.1 `npm run typecheck` → ✅ 0 错

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "..." && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 .../worktree/packages/task-engine/dist/build-manifest.json fingerprint=cb794dd89dc74b208bee837f51c3552dd4e786779d19411d0d4c7a60a82d7541 files=21

real	0m12.683s
EXITCODE=0
```

（`tsc` 无任何输出 = 0 error。）

### 5.2 `npm run typecheck:app` → ✅ 0 错

```
> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit

[task-engine dist] 清单已写入 .../worktree/packages/task-engine/dist/build-manifest.json fingerprint=cb794dd89dc74b208bee837f51c3552dd4e786779d19411d0d4c7a60a82d7541 files=21

real	0m19.664s
EXITCODE=0
```

### 5.3 SPEC §3 指定的四个备忘录用例 → ✅ 全过（61 例）

```
$ npx jest src/app/__tests__/memo-store.test.ts src/app/__tests__/memo-context-block.test.ts \
          src/app/__tests__/memo-dispatch-injection.test.ts src/stratix-gateway/mcp/__tests__/memo-tools.test.ts

PASS src/app/__tests__/memo-dispatch-injection.test.ts
  备忘录块注入派单 prompt（D2 接线 + D4 可见性矩阵在派单口的实际效果）
    ✓ 首发 prompt 含 <stratix-memo> 块，且位置在角色设定之后、任务指令之前 (7 ms)
    ✓ 系统级不进派单 prompt（副驾操作记忆绝不注入 worker） (1 ms)
    ✓ 项目级 audience=copilot（编排面）不进派单 prompt；audience=worker 进 (1 ms)
    ✓ 任务级条目进派单 prompt
    ✓ 供给口 null / 缺省 / 抛错 ⇒ 无块，且任务照常完成（上下文是增强不是依赖） (1 ms)
    ✓ 与战场现状块互不嵌套（两块都是独立标签） (1 ms)

PASS src/stratix-gateway/mcp/__tests__/memo-tools.test.ts
  MCP 工具面 · 备忘录四件（副驾专用）
    ✓ 副驾视图注册了备忘录四件（列 / 读 / 写 / 删） (1 ms)
    ✓ worker 视图**一件都不许有**备忘录工具（硬约束） (1 ms)
    ✓ 副驾面装配不抛错（白名单没有悬空项） (7 ms)
    ✓ 副驾面 tools/list 里能看到备忘录四件 (4 ms)
    ✓ worker 面 tools/list 里看不到备忘录四件 (3 ms)
    ✓ 没接 memo 端口 ⇒ 四件工具都如实报 internal_error (11 ms)
    ✓ 写 → 列 → 读 → 删 的真落盘回环 (16 ms)
    ✓ 跨项目零串扰：A 项目写的东西，B 项目列不出来 (9 ms)
    ✓ scope 形状不合法 ⇒ invalid_arguments（零副作用） (3 ms)
    ... (共 14 例)

Test Suites: 4 passed, 4 total
Tests:       61 passed, 61 total
Snapshots:   0 total
Time:        7.875 s
EXITCODE=0
```

### 5.4 全量 jest（自查，SPEC 未要求但必须跑）→ ⚠️ 893 过 / 1 例负载抖动

```
$ npx jest --cacheDirectory=/tmp/jest_t16 --maxWorkers=4

FAIL src/app/__tests__/gateway-boot-health-sequence.test.ts (6.256 s)
  ● startGatewayService 启动序列：监听就绪 ⇒ /api/health 已注册 › 第一个能收到 HTTP 响应的时刻起，GET /api/health 立即 200（监听与注册零时序缺口）

    expect(received).toBeLessThan(expected)

    Expected: < 5000
    Received:   5724

      191 |     // 钉子 3（SPEC「boot 后 5 秒内」的启动侧口径）：从拉起进程到首探 200 在 5s 内。
      192 |     const firstOkElapsedMs = firstListening?.elapsedMs ?? Number.POSITIVE_INFINITY;
    > 193 |     expect(firstOkElapsedMs).toBeLessThan(5000);
          |                              ^

Test Suites: 1 failed, 1 skipped, 893 passed, 894 of 895 total
Tests:       1 failed, 19 skipped, 13708 passed, 13728 total
Snapshots:   1 passed, 1 total
Time:        172.472 s
EXITCODE=1
```

**这一例是负载计时抖动，不是收编引入的回归**，两条独立证据：

1. **单跑复绿**：
```
$ npx jest src/app/__tests__/gateway-boot-health-sequence.test.ts --maxWorkers=1
PASS src/app/__tests__/gateway-boot-health-sequence.test.ts (5.576 s)
  ✓ 第一个能收到 HTTP 响应的时刻起，GET /api/health 立即 200（监听与注册零时序缺口） (2323 ms)
Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
EXITCODE=0
```
   ⇒ 并行 4 worker 下 5724ms、单跑 2323ms —— 卡的是 5 秒**墙钟上限**，不是行为回归。

2. **收编代码不贡献 boot 时间**：`boot.ts:744` 的 `createNodeMemoStore(...)` 构造**零 IO**
   （`memo-store.ts:217-283` 构造体只闭包三个函数，所有 `fs` 调用都在 `list`/`put`/`remove` 里发生）；
   `boot.ts:748` 的 provider 是惰性闭包，取件只在真正派单时触发（`boot.ts:756-761`）。
   ⇒ 备忘录接线**不在 boot 路径上做任何 I/O**，与该计时无关。

### 5.5 红线钉子套件（专门复跑）→ ✅ 7 套件 93 例全过

```
$ npx jest src/stratix-gateway/mcp/__tests__/dual-view.test.ts \
          src/stratix-gateway/mcp/__tests__/cold-start.test.ts \
          src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts \
          src/stratix-gateway/mcp/__tests__/character-edit.test.ts \
          src/stratix-gateway/mcp/__tests__/server-version.test.ts \
          src/stratix-gateway/mcp/__tests__/validation.test.ts \
          src/stratix-gateway/mcp/__tests__/memo-tools.test.ts

    ✓ 工具进 tools/list（76 件）且带四段式说明 (4 ms)

Test Suites: 7 passed, 7 total
Tests:       93 passed, 93 total
Time:        7.466 s
EXITCODE=0
```

（`76 件` 是主面 `/mcp` 的件数钉子 —— 收编后**未变**，直接印证 §3.3。）

### 5.6 ESLint（只跑改动的源文件；`__tests__` 被 `ignorePatterns` 排除）→ ✅ 零新红

按「基线逐条比对」口径核对：把 7 个被改的既有源文件临时回退到收编前（`8777aa6d`）、跑同一组 ESLint，
再恢复落位版跑第二次，**逐条 diff 两次的告警集合**：

```
baseline EXITCODE=1
after    EXITCODE=1

=== 两者差异 ===
  374:1  error  `./self-authored-task-service` import should occur before import of `./session-reference`   import/order
> 378:1  error  `./self-authored-task-service` import should occur before import of `./session-reference`   import/order
  401:1  error  There should be at least one empty line between import groups                              import/order
> 405:1  error  ...（同上）
  ...（逐条只有行号平移，消息文本一字不差）

baseline: 14 条
after   : 14 条
```

⇒ **14 条 = 13 error + 1 warning，前后完全一致，只有行号因新增 import 块整体下移（task-service.ts +4、types.ts +1）**
⇒ **收编新增 0 条 ESLint 问题**（存量 `import/order` 债是仓库既有的，见 §7 备注）。

> 备注：全量 `eslint src` 在 master 上约有 50 条存量 error（集中在未改动文件），按纪律**未做全量追红**，
> 只对本单改动文件做基线比对。

### 5.7 写域审计 → ✅ 全在域

```
$ git diff --name-only 8777aa6d..HEAD
reports/weak-model/memo-three-tier-20261217.md
src/app/__tests__/memo-context-block.test.ts
src/app/__tests__/memo-dispatch-injection.test.ts
src/app/__tests__/memo-store.test.ts
src/app/services/memo-context-block.ts
src/app/services/persistence/memo-store.ts
src/app/services/task-service.ts
src/stratix-gateway/mcp/__tests__/memo-tools.test.ts
src/stratix-gateway/mcp/context.ts
src/stratix-gateway/mcp/copilot.ts
src/stratix-gateway/mcp/tools/atlas.ts
src/stratix-gateway/mcp/tools/memo.ts
src/stratix-gateway/mcp/types.ts
src/stratix-gateway/service/boot.ts
src/stratix-gateway/service/task-execution.ts
```

对照 R2 SPEC §4 写域：15/15 全在域（`reports/weak-model/`、`src/app/__tests__/`、
`src/stratix-gateway/mcp/__tests__/` 三个目录型授权 + 8 个点名源文件）。
**本单新增的唯一一个文件是本报告**（`reports/weak-model/memo-r2-collect.md`，在 `reports/weak-model/` 授权内）。

> ⚠️ **与上轮不同的关键点**：上轮 task_1797477892077_1 判 `write_scope_violation` 的四个文件
> （`copilot.ts` / `tools/atlas.ts` / `types.ts` / `service/task-execution.ts`）
> **本轮已在写域内**（SPEC §4 明确点名）⇒ 这次不是「越界合理化」，是**合规收编**。

## 6. 交付清单

| 交付 | 状态 | 落点 |
| --- | --- | --- |
| D1 15 文件逐字节落位 | ✅ | 提交 `fd12a45e`（cherry-pick，零冲突；15 blob SHA 与 `2a44bc9e` 全等） |
| D2 独立红线复核 | ✅ | 本报告 §3（三条红线守住）+ §4（一条待裁定分歧，附证据） |
| D3 验收全跑 | ✅ | 本报告 §5（typecheck 0 / typecheck:app 0 / 备忘录用例 61 全过 / 全量 jest 893 过 1 负载抖动 / 红线钉子 93 例全过 / ESLint 零新红） |
| D4 收编复核报告 | ✅ | 本文件 `reports/weak-model/memo-r2-collect.md` |

## 7. 自评与遗留

**做到了**：

- D1 机械收编零冲突，且用 blob SHA 做了比 `--stat` 更硬的逐字节证明。
- 红线三条守住，并给到 file:line 级证据（不是复述上游报告的结论，是重新读代码核对）。
- 验收除了 SPEC §3 必跑的三条，还补了**全量 jest**（记忆教训：只跑自己新加的测试会漏掉陈旧件数钉子）、
  **红线钉子套件专项复跑**、**ESLint 基线逐条比对**（判定「零新红」而非只报一个红数）。
- 把唯一一条口径分歧挖到**代码级三处证据 + 无测试覆盖 + 上游自报 R1**，并给出 A/B/C 三个修法与取舍，**不擅自修**。

**没做到 / 如实留白**：

- 全量 jest 有 1 例红（`gateway-boot-health-sequence`，5s 墙钟上限）。已用「单跑复绿 + boot 路径零 IO」两条证据
  判定为负载抖动，但**没有在低负载下再跑一次全量**（机器 20 核、其它会话并发不可观测，跑了也可能同样抖动）。
  父会话若要更硬的证据，建议在安静环境复跑一次全量。
- §4 的口径分歧**未修**（按红线「只记录不修」），需要 owner 裁定后才好动。
- 全量 `eslint src` 的约 50 条存量 error 未追（纪律：只对改动文件跑）。
- `docs/MCP-SPEC.md` 的工具矩阵欠账（上游 R4）**未补** —— `docs/` 不在本单写域。

## 8. 交接给父会话的三句话

1. **收编干净**：15 文件逐字节落位（cherry-pick 零冲突，blob SHA 全等），验收全绿，四个上轮越界文件本轮均在写域内 ⇒ **合规收编**。
2. **红线守住**：worker 面零改动（`worker.ts` 未触碰、白名单仍 10 条）、主面件数仍 76（`server.ts` 只喂 `DEFAULT_MCP_TOOLS`）、
   备忘录四件只进副驾面（`atlas.ts:292` + `copilot.ts:96`）。
3. **一条待裁定**：任务级备忘录**不论 audience 都注入 worker**（`memo-context-block.ts:241`）——
   与 R2 SPEC D2 的字面口径「注入块只对 audience=worker 可见」不一致，且该组合**无测试覆盖**；
   上游报告已自报为 R1。请裁定：保持现状（照原 brief），还是改为任务级也按 audience 分流（渲染层一个条件 + 补一条钉子）。
