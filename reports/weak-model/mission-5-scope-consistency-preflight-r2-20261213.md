# 派单前写范围自洽预检（R2 返修）· mission_1797119057482_6

- 任务号：task_1797119310370_3
- 分支：`stratix/task_1797119310370_3`
- 开工目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119310370_3/worktree`
- 开工基点：`ee166a3b`（master，含收尾证据完整性检查热修）

## 0. 开工取证

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119310370_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797119310370_3
```

## 1. 背景与本单定位

真实事故（2026-12-09，`task_1796762516479_22`）：派单合同把

```
allowedPaths:   ["src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts"]
forbiddenPaths: ["src/stratix-gateway/service"]
```

同时写进同一份派单合同。门禁口径是 **forbidden 优先** ⇒ worker 无论怎么写都命中 forbidden ⇒
这条任务**注定**在 G2 阶段被判 `write_scope_violation`，交付必败。

本单只做一件事：**在派单前**把这类自相矛盾的合同拦下来 —— `invalid_arguments` 零副作用拒收
（不建单、不建工作区、不占角色、不起 CLI），回执点名「哪一条 allowed 被哪一条 forbidden 压住」。

**门禁的 forbidden 优先语义不改**：G2 的写范围审计仍照旧裁决；本单只在它之前加一道
「注定越界的合同不许派出去」的拦截。

R1（`task_1797118332506_1`，分支 `stratix/task_1796763476494_5`，head `4e37c342`）实现与验证全绿，
却被父会话的收尾证据完整性检查裸长度比对误杀（自锁已由 master `ee166a3b` 解除）。
本单在**本 worktree 独立重做**：实现重新读源码重写，用例重新写，验证重新跑，
不沿用 R1 的产物。R1 的思路仅作参考（`git log/diff` 只读查阅）。

## 2. 匹配规则（两层同口径）

### 2.1 判定式

对**归一后**的合同（`allowedPaths` / `forbiddenPaths` 各条目）：

```
矛盾  ⟺  ∃ allowed 条目 a、forbidden 条目 f，使得  a == f  或  a 以 "f/" 开头
```

- **相等**算矛盾（`src/app` vs `src/app`）。
- **路径段前缀**算矛盾：`src/a/b` 压住 `src/a/b/c`。
- **路径段边界不算矛盾**：`src/a/b` **不**压住 `src/a/bc`（按路径段比，不按裸字符串前缀）。
- **反向不算矛盾**：`forbidden` 落在 `allowed` **之内**（`allowed=src/app`、`forbidden=src/app/secret.ts`）
  是**收窄**写范围，不是矛盾 —— 那种合同照旧受理、照旧派出。
- **归一后判**：先过 `normalizeTaskDeliveryContract`（去首尾空白、去尾斜杠、拒绝对路径 / `..` /
  反斜杠 / `.git`），再判矛盾 —— 门禁比对的就是归一后的路径。
- **路径合法性优先**：非法路径（如 `../outside`）在归一那一步就抛，报的是「路径非法」，
  **不**被抢先报成「自相矛盾」。

### 2.2 派生 `__tests__` 白名单同样参与

派单合同里的 `__tests__` 派生白名单是脚本层 `assign` 自动补的（`deriveDefaultTestScopePaths`：
目录条目 `D` ⇒ `D` 末段换成 `__tests__`；文件条目 `F` ⇒ `F` 的 parent 目录再同规则）。
派生条目会**并进合同**一起送 MCP ⇒ 它同样是 allowed 条目 ⇒ 同样参与矛盾判定：

- 脚本层：显式条目 + 派生条目合并后与 forbidden 一起判（本地拒派，不发 MCP 请求）。
- MCP 层：收到的是合并后的完整清单，直接判（派单方直连 MCP 的路径也拦得住）。

## 3. 两处实现 diff 映射（file:line）

### 3.1 MCP 层 —— `src/stratix-gateway/mcp/tools/task.ts`

| 位置 | 内容 |
|------|------|
| `src/stratix-gateway/mcp/tools/task.ts:265` | `interface ScopeConsistencyConflict` —— 冲突两元组（`allowedPath` / `forbiddenPath`） |
| `src/stratix-gateway/mcp/tools/task.ts:276` | `isPathPrefix(prefix, candidate)` —— 路径段前缀判定（相等或 `prefix/` 开头） |
| `src/stratix-gateway/mcp/tools/task.ts:288` | `findScopeConsistencyConflict(allowedPaths, forbiddenPaths)` —— 返回首对冲突，无则 `null` |
| `src/stratix-gateway/mcp/tools/task.ts:309` | `scopeConsistencyConflictMessage(conflict)` —— **与脚本层同源**的点名文案 |
| `src/stratix-gateway/mcp/tools/task.ts:339` | 归一之后调用判定，取到冲突即在 `requiredDelivery` 内抛 `McpToolError` |
| `src/stratix-gateway/mcp/tools/task.ts:341` | 抛错点：`invalid_arguments` / `retryable: false` / `details.reason = 'scope_consistency_conflict'` |
| `src/stratix-gateway/mcp/tools/task.ts:759`（工具描述） | 派单前自洽预检的行为说明（进 `tools/list` 广播） |
| `src/stratix-gateway/mcp/tools/task.ts:57-69`（文件头 `@since` 块） | 本单的判据来源、事故回放与「为什么在派单前拦」的说明 |

关键片段：

```ts
// src/stratix-gateway/mcp/tools/task.ts:276
function isPathPrefix(prefix: string, candidate: string): boolean {
  return candidate === prefix || candidate.startsWith(`${prefix}/`);
}

// src/stratix-gateway/mcp/tools/task.ts:288
function findScopeConsistencyConflict(
  allowedPaths: readonly string[],
  forbiddenPaths: readonly string[],
): ScopeConsistencyConflict | null {
  for (const allowedPath of allowedPaths) {
    for (const forbiddenPath of forbiddenPaths) {
      if (isPathPrefix(forbiddenPath, allowedPath)) {
        return { allowedPath, forbiddenPath };
      }
    }
  }
  return null;
}

// src/stratix-gateway/mcp/tools/task.ts:339
const conflict = findScopeConsistencyConflict(delivery.allowedPaths, delivery.forbiddenPaths);
if (conflict) {
  throw new McpToolError('invalid_arguments', scopeConsistencyConflictMessage(conflict), {
    retryable: false,
    hint: '调整 allowedPaths 或 forbiddenPaths：没有任何 allowed 条目可以等于 forbidden 条目或落在其路径段前缀之下（src/a/b 压住 src/a/b/c，但不压住 src/a/bc）',
    details: {
      reason: 'scope_consistency_conflict',
      allowedPath: conflict.allowedPath,
      forbiddenPath: conflict.forbiddenPath,
    },
  });
}
```

**零副作用保证的落点**：判定在 `requiredDelivery` 内 —— 它由 `handler` 在
`src/stratix-gateway/mcp/tools/task.ts:923`（`const workspace = { ...workspaceValue, delivery: requiredDelivery(args) }`）
调用，**早于** `host.dispatchCommand`（`:1236`）、早于建工作区、早于占角色、早于起 CLI。
拒收时 `dispatch` 从未被调用 ⇒ 一条单都不建。

### 3.2 脚本层 —— `scripts/stratix-dispatch.py`

| 位置 | 内容 |
|------|------|
| `scripts/stratix-dispatch.py:253` | `_is_valid_scope_entry(entry)` —— 条目合法性（口径对齐 MCP 侧 `normalizeRepoRelativePath`）；非法条目跳过，把裁决权留给 MCP 的路径校验 |
| `scripts/stratix-dispatch.py:273` | `find_scope_consistency_conflict(allowed_paths, forbidden_paths)` —— 同 §2.1 判定式 |
| `scripts/stratix-dispatch.py:301` | `scope_consistency_conflict_message(allowed, forbidden)` —— **与 MCP 层同源**的文案 |
| `scripts/stratix-dispatch.py:595` | 判定调用点：显式 + 派生合并后与 `forbidden_path` 一起判 |
| `scripts/stratix-dispatch.py:598` | `ap.error(scope_consistency_conflict_message(*conflict))` —— 退出码 2 |
| `scripts/stratix-dispatch.py:571-573` | 显式/派生两份清单在此处算好（原先在 `driver_claim` 之后算，现提到预检处，复用同一份） |

**零副作用保证的落点**：判定在 `main()` 里 `discover()` **之前**（`discover()` 在
`scripts/stratix-dispatch.py:600`）⇒ 不 discover、不 `driver_claim`、不发任何 MCP 请求。
脚本层拒派形态沿用既有的 `ap.error`（与 `--title` / `--timeout-ms` 等本地门禁同一形态）。

### 3.3 两处同步义务（明确写下来）

MCP 层与脚本层各有**一份**判定实现与**一份**文案，**改一处必须同步另一处**：

- 判定式（相等 / 路径段前缀 / 反向不算矛盾）—— `task.ts:288` ↔ `stratix-dispatch.py:273`；
- 点名文案 —— `task.ts:309` ↔ `stratix-dispatch.py:301`；
- 路径合法性口径 —— `task.ts` 走 `@stratix-rts/task-engine` 的 `normalizeTaskDeliveryContract`，
  `stratix-dispatch.py:253` 的 `_is_valid_scope_entry` 逐条对齐它。

**同步义务的钉子**：`src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts:335`
（`脚本层与 MCP 层对同一份矛盾合同都拦，点名文案一致`）—— 同一份合同喂给两层，
断言脚本 stderr **逐字包含** MCP 层的 `error.message`。改一边文案而忘改另一边 ⇒ 该用例红。

why 两处都要有：脚本层本地先拦（不发 MCP 请求、零副作用、快）；MCP 层是权威兜底
（直连 MCP 的派单方、其它工具链都拦得住）。

## 4. 用例证据

新增测试文件：`src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts`
（13 条，全绿）。

| # | 用例 | 覆盖的 SPEC 要求 |
|---|------|------------------|
| 1 | 事故合同原文（allowed 在 forbidden 前缀之下）被拒派，零副作用 | 事故回放 + 前缀矛盾 + 点名 + `details` + 零副作用 |
| 2 | 相等矛盾（allowed == forbidden）被拒派，零副作用 | 相等矛盾 |
| 3 | 目录前缀矛盾（`src/a/b/c` vs `src/a/b`）被拒派 | 前缀矛盾 |
| 4 | 路径段边界不算矛盾（`src/a/b` vs `src/a/bc`） | 路径段边界 |
| 5 | forbidden 落在 allowed 之内（收窄写范围）不算矛盾，照旧派出 | 反向不算矛盾 |
| 6 | 归一后相等也算矛盾（allowed 带尾斜杠、forbidden 不带） | 归一后判 |
| 7 | 非法路径仍按路径合法性拒（不被自相矛盾抢先） | 路径合法性优先 |
| 8 | 派生 `__tests__` 白名单与 forbidden 矛盾时同样被拒 | 派生白名单参与（MCP 侧） |
| 9 | 不带 forbiddenPaths：回执与现状逐字不变 | 现状不变 |
| 10 | 完全自洽的合同：回执形状与现状逐字不变（不多不少一个字段） | 现状不变（逐字段） |
| 11 | 脚本层与 MCP 层对同一份矛盾合同都拦，点名文案一致 | 两层同拦 + 文案同源 |
| 12 | 脚本层：派生 `__tests__` 白名单与 forbidden 矛盾时也本地拒派 | 派生白名单参与（脚本侧） |
| 13 | 脚本层：自洽合同不因自洽预检被误拒（放行到 discover 之后） | 不误拒 |

第 9/10 条把「现状不变」钉死：回执 `workspace` 对象的键集合逐字比对
（`allowed_paths` / `base_ref` / `branch` / `forbidden_paths` / `retain` / `verification_commands`），
值也逐字比对 —— 自洽合同**不多一个字段、不少一个字段**。

脚本层用例（11/12/13）用**真实脚本进程**跑：`spawnSync('python3', ['-c', <harness>, ...])`，
harness 里把 `dispatch.discover` 换成哨兵（抛 `DISCOVER_REACHED`）——
于是「本地拒派」与「没拦下来」两种结果可分辨，且**全程零网络**（不碰真机 7724 上活着的实例）。

### 4.1 新测试文件的原始输出

```
$ npx jest src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts --maxWorkers=2

PASS src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts
  派单前写范围自洽预检
    ✓ 事故合同原文（allowed 在 forbidden 前缀之下）被拒派，零副作用 (1 ms)
    ✓ 相等矛盾（allowed == forbidden）被拒派，零副作用 (1 ms)
    ✓ 目录前缀矛盾（allowed 是 forbidden 目录下的子路径）被拒派 (1 ms)
    ✓ 路径段边界不算矛盾（src/a/b 与 src/a/bc 各自成对） (2 ms)
    ✓ forbidden 落在 allowed 之内（收窄写范围）不算矛盾，照旧派出 (7 ms)
    ✓ 归一后相等也算矛盾（allowed 带尾斜杠、forbidden 不带） (1 ms)
    ✓ 非法路径仍按路径合法性拒（不被自相矛盾抢先） (1 ms)
    ✓ 派生 __tests__ 白名单与 forbidden 矛盾时同样被拒（MCP 侧看到合并后的清单） (1 ms)
    ✓ 不带 forbiddenPaths：回执与现状逐字不变 (1 ms)
    ✓ 完全自洽的合同：回执形状与现状逐字不变（不多不少一个字段）
    ✓ 脚本层与 MCP 层对同一份矛盾合同都拦，点名文案一致 (64 ms)
    ✓ 脚本层：派生 __tests__ 白名单与 forbidden 矛盾时也本地拒派 (59 ms)
    ✓ 脚本层：自洽合同不因自洽预检被误拒（放行到 discover 之后的派单流程） (57 ms)

Test Suites: 1 passed, 1 total
Tests:       13 passed, 13 total
Snapshots:   0 total
Time:        2.933 s
```

## 5. 验证输出（全部在 worktree 内跑）

### 5.1 `npm run typecheck`

```
$ npm run typecheck

> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119310370_3/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```
退出码：`0`。

### 5.2 `npx jest src/stratix-gateway --silent`

```
$ npx jest src/stratix-gateway --silent --maxWorkers=2

Test Suites: 94 passed, 94 total
Tests:       1344 passed, 1344 total
Snapshots:   0 total
Time:        10.388 s, estimated 19 s
```
退出码：`0`。回归零红：既有 94 个套件（含 `task.test.ts` / `task-baseline-preflight.test.ts` /
`tool-contract.test.ts` / `error-envelope.test.ts`）全绿。

### 5.3 脚本层：`assign --help` + 矛盾合同的本地拒派演示

```
$ python3 scripts/stratix-dispatch.py assign --help
usage: stratix-dispatch.py [-h] [--instance INSTANCE] [--character CHARACTER]
                           [--prompt-file PROMPT_FILE]
                           [--idempotency-key IDEMPOTENCY_KEY]
                           [--base-ref BASE_REF] [--branch BRANCH]
                           [--no-retain] [--allowed-path ALLOWED_PATH]
                           [--forbidden-path FORBIDDEN_PATH]
                           [--verification-command VERIFICATION_COMMAND]
                           [--timeout-ms MS] [--idle-timeout-ms MS]
                           [--max-output-events N] [--title TITLE]
                           [--mission-id ID] [--origin {mcp,agent,script}]
                           [--driver DRIVER] [--task-id TASK_ID] [--wait]
                           [--wait-timeout WAIT_TIMEOUT]
                           {status,assign,result}
```

> 说明：仓内 7724 端口上**有活着的 Stratix 实例**。本单边界写明「不碰运行实例、不调用 MCP」，
> 因此下列演示一律在 `unshare -rn`（独立网络命名空间，127.0.0.1 不可达）里跑 —— 脚本**物理上**
> 无法连到真机，演示只证明本地门禁的判定与文案。

**演示 A —— 事故合同原文（矛盾）本地拒派：**

```
$ unshare -rn python3 scripts/stratix-dispatch.py assign \
    --instance wsp_demo --character kimi --prompt-file /tmp/scope_demo_prompt.md \
    --allowed-path 'src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts' \
    --forbidden-path 'src/stratix-gateway/service' \
    --verification-command 'npm test'
stratix-dispatch.py: error: 写范围合同自相矛盾：allowedPaths「src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts」被 forbiddenPaths「src/stratix-gateway/service」压住 —— 本次不派单
exit=2
```

**演示 B —— 派生 `__tests__` 白名单与 forbidden 矛盾：**

```
$ unshare -rn python3 scripts/stratix-dispatch.py assign \
    --instance wsp_demo --character kimi --prompt-file /tmp/scope_demo_prompt.md \
    --allowed-path 'src/stratix-gateway/service' \
    --forbidden-path 'src/stratix-gateway/__tests__' \
    --verification-command 'npm test'
stratix-dispatch.py: error: 写范围合同自相矛盾：allowedPaths「src/stratix-gateway/__tests__」被 forbiddenPaths「src/stratix-gateway/__tests__」压住 —— 本次不派单
exit=2
```
（显式条目 `src/stratix-gateway/service` ⇒ 派生 `src/stratix-gateway/__tests__` ⇒ 派生条目被 forbidden 压住 ⇒ 拒。）

**演示 C —— 路径段边界自洽合同（`src/a/b` vs `src/a/bc`）不被误拒：**

```
$ unshare -rn python3 scripts/stratix-dispatch.py assign \
    --instance wsp_demo --character kimi --prompt-file /tmp/scope_demo_prompt.md \
    --allowed-path 'src/a/b' --forbidden-path 'src/a/bc' \
    --verification-command 'npm test'
未发现运行中的 Stratix MCP（7724/7524/7624/7525/7625）
exit=1
```
⇒ 报错来自「没发现 MCP」（网络命名空间里当然连不上），**不是**自洽预检 ⇒ 自洽合同放行、
预检没误拒。

### 5.4 既有 Python 脚本测试（回归）

```
$ python3 scripts/tests/test_stratix_dispatch_write_scope.py
PASS test_contract_unchanged_when_nothing_derivable
PASS test_directory_entry_rule
PASS test_duplicate_entries_do_not_inflate
PASS test_empirical_replay_derives_sibling_tests_dir
PASS test_entries_already_in_tests_dir_are_not_derived
PASS test_evidence_replay_shape_matches_dispatch_call
PASS test_explicit_entries_kept_verbatim_and_in_order
PASS test_file_entry_rule
PASS test_forbidden_paths_are_untouched
PASS test_illegal_entries_are_not_derived
PASS test_stdout_marks_derived_paths
全部通过：11 条
exit=0

$ python3 scripts/tests/test_stratix_dispatch.py
Ran 34 tests in 25.463s

OK
exit=0
```

### 5.5 `git diff --check`

```
$ git diff --check
DIFFCHECK_EXIT=0
```
（无输出 = 无尾随空白 / 无空白错误。）

### 5.6 ESLint（改动文件）

```
$ npx eslint --max-warnings 0 src/stratix-gateway/mcp/tools/task.ts
ESLINT_EXIT=0
```
（只 lint 改动的实现文件；测试文件在 `__tests__/` 下，被仓内 ESLint ignore 规则覆盖 ——
按仓内既有规矩不把测试文件列进验收命令。）

## 6. 写范围自查（G1）

```
$ git status --porcelain
 M scripts/stratix-dispatch.py
 M src/stratix-gateway/mcp/tools/task.ts
?? src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts
```

| 路径 | 合同允许 | 实际 | 判定 |
|------|---------|------|------|
| `src/stratix-gateway/mcp/tools/task.ts` | ✅ 允许 | 改（MCP 层判定 + 文案 + 描述 + `@since`） | 合规 |
| `src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts` | ✅ 允许（目录） | 新增（13 条用例） | 合规 |
| `scripts/stratix-dispatch.py` | ✅ 允许 | 改（脚本层判定 + 文案 + 预检挂点 + 文档） | 合规 |
| `reports/weak-model/mission-5-scope-consistency-preflight-r2-20261213.md` | ✅ 允许 | 新增（本报告） | 合规 |

- 禁止路径（`src/app/**`、`src/core/**`、`packages/**`、`src/hud/**`、`src/world/**`、
  `docs/**`、`.long-run-agent/**`）：**零改动** —— `git status` 干净可证。
- 未 push、未开 PR、未 merge；未写主检出与其它 worktree。
- 未碰运行实例：所有脚本层演示在 `unshare -rn` 里跑（真机 7724 物理不可达）；
  未调用 MCP（无任何指向 7724 的请求）。
- 最小变更：`task.ts` 只加判定函数与一处抛错，不动既有守门顺序与回执形状；
  `stratix-dispatch.py` 只加两个纯函数 + 一处预检挂点，派生/回显逻辑逐字不变。

## 7. 遗留与待补

1. **真机拦截证据待补（父会话换版后做）**：本单边界写明「不碰运行实例、不调用 MCP」，
   因此**没有**产出「真机 MCP 派单一份矛盾合同 ⇒ 真机回 `invalid_arguments`」的直接证据。
   本单提供的离线等价证据是：MCP 层用真实 core 运行时（`createCoreRuntime` + `createStore`）
   跑 `taskAssignTool.handler`（`src/stratix-gateway/mcp/tools/__tests__/task-scope-consistency-preflight.test.ts:144`），
   断言错误信封与零副作用；脚本层用真实脚本进程断言 stderr 与退出码。
   换版后建议补：真机 `stratix_task_assign` 一份事故合同 ⇒ 观察 `invalid_arguments` +
   `details.reason=scope_consistency_conflict` + 世界态里没有新任务。
2. **`stratix_task_pull` 的 delivery 合同未纳入本单**：pull 工具（`src/stratix-gateway/mcp/tools/pull.ts:203`）
   自带一份 `requiredDelivery`，形状相同（allowedPaths / forbiddenPaths / verificationCommands），
   但不在本单的 G1 写范围合同内，故未改。若那条路径也要拦，须另开一单并同步两边文案。
3. **两层同步义务是人工纪律 + 一条钉子**：MCP 层与脚本层的判定与文案各有一份实现，
   跨仓同步靠 §3.3 的说明与测试 11（逐字包含断言）。若日后有人改一边文案，需同时改另一边，
   否则测试 11 会红。
