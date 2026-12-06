# task_268（R1）—— 限流熔断：在途旧任务的新鲜 429 不被换代丢弃（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_268（R1）` —— 修**换代保护**误伤在途旧任务的新鲜 429 的洞，并补两件留证：
  1. **A 结算语义**：`settle()` 的 `rate_limited` 不再被换代保护丢弃；返回值说清「生效 / 未生效」；
  2. **B 观测日志**：`限流结算` 一行写明 `生效=是 / 生效=否 原因=换代前派出的任务`（不再拿「冷却=unknown」当暗号）；
  3. **C 上游原始证据**：`rate_limited` 事件带 `evidence`（≤ 500 字符，脱敏），任务失败原因追加「上游原文：」一行，
     session.log 留证。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
  依据：会话环境自报模型为 `MiniMax-M3.1-Flash`（未从响应体里回读模型标识 ——
  如需以回读为准，请父会话复核时另取）。
- **返修轮数 = 0**（本 worker **未收到任何合同返修**；本轮实现过程中没有出现红灯 ——
  新用例**先写完再跑**，第一次跑即绿；下面「验证」段是真实输出）。
- **一次通过率：待父会话复核**（本 worker 不预写结论）。worker 侧事实：合同要求的 5 条验收命令
  本轮实跑**全绿**（真实输出见「验证」段），但最终判定归父会话。
- **写范围外改动文件数 = 0**。提交前 `git status` 实测：
  ```
   M src/app/services/task-service.ts                          （合同授权）
   M src/app/services/cli-transport/transport.ts                （合同授权）
   M src/app/services/cli-transport/adapters/claude.ts          （合同授权）
   M src/app/services/cli-transport/adapters/minimax.ts         （合同授权）
   M src/app/__tests__/cli-transport-rate-limit.test.ts         （合同授权）
   M src/app/__tests__/cli-transport-minimax-quota.test.ts      （合同授权）
  ?? reports/weak-model/task_268.md                              （合同授权：本报告）
  ```
  （`git status` 里**没有**任何其它文件；`packages/task-engine/dist` 由 typecheck 脚本生成，属 gitignore，
  未进状态表。）
- 工作位置（本轮 worktree，**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**、
  未碰 `.long-run-agent`）：
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796592672115_12/worktree`，
  分支 `autopilot/task-268-breaker-stale-429`，基线 commit `5be08f41`。
- 提交：本轮**一个** commit（message 含 `task_268`；哈希见 `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T21:51:30Z`。
- 纪律项：未改依赖 / 未改 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；
  未跑全量 Jest（父会话负责）；未越界改 `src/core/session/*` 与 `src/app/services/task-session-recorder.ts`
  （原因见「C 项：写范围阻断了结构化 payload 落点」）。

## 根因（本单要修的洞）

真机事故（2026-12-07，专用实例 master `98636d88`）：

| 时刻 | 事件 |
|---|---|
| 04:06:21 | `task_1796587143087_6` 撞 429 → 开闸并**换代**（`限流结算 kind=claude-code 分类=transient 冷却=59999ms`） |
| 04:12:58 | **换代前 admitted** 的 `task_1796586811576_3`（CLI 跑了 19 分钟）也收到 429 ⇒ 它的结算被换代保护**整体丢弃**（日志只留 `冷却=unknown`，读口 `GET /api/rate-limit/channels` 的 `failures` 仍是 1） |
| 04:24:04 | 下一次派发被放行（half-open 试探），2 秒后又撞 429 |

- 换代保护的本意是「**旧任务的成功**不许把刚开的熔断关掉」；
  但同一道门把**在途旧任务此刻刚收到的 429**也丢了 —— 那是**真证据**（CLI 刚被上游拒绝），
  丢掉它等于熔断**少计失败**、放更多注定失败的任务去撞上游。
- 另一半洞：被丢弃的结算在日志里只写一句「冷却=unknown」，读起来像「不知道还剩多久」，
  实际是「**这次结算没生效**」—— 运维分不出这两件事。
- 第三个洞：限流失败只留归一化文案「上游限流（429）」，**上游原始事件不留存** ⇒
  事后分不出「普通限流」与「配额耗尽」（该等一分钟还是五小时，差一个数量级）。

## 本轮改动（写范围）

| 文件 | 改动 |
|---|---|
| `src/app/services/task-service.ts` | ① 新增 `RateLimitSettleResult`（`settle()` 的返回值），`RateLimitBreaker.settle` 签名由 `void` 改为返回它；② `createRateLimitBreaker` 的 `settle()` 重写：`rate_limited` **不受换代保护丢弃**，按通道当前状态处理（见「A 项：结算语义」），`done` / `failed` 的换代语义一字不改并返回 `{ applied:false, reason:'stale_generation' }`；③ `wrapWithRateLimitBreaker` 的 `settleOnce` 改用返回值写观测日志（`生效=是` / `生效=否 原因=换代前派出的任务`）；④ 失败落点：`transportFailureText` 对带 `evidence` 的限流失败**追加一行**「上游原文：<evidence>」（第一句一字不改），新增 `rateLimitFailureOf()` 造结构化留证，`failTaskWithRescue` 把它作为一条 `step` 事件（「上游限流」）记进会话；⑤ 熔断器文件头注释补「换代保护与在途旧任务的 429」一节 |
| `src/app/services/cli-transport/transport.ts` | ① `TransportEvent` 的 error 变体新增**可选** `evidence?: string`；② 新增 `RATE_LIMIT_EVIDENCE_MAX_CHARS = 500` 与 `buildRateLimitEvidence()`（统一入口：对象 ⇒ JSON 摘录、字符串 ⇒ 原样；疑似凭据的**键名与文本**两路抹掉；递归深度 4、数组 20 项；长度封顶 500，超出截断标省略号；不可序列化 ⇒ 没有证据，**不编造**） |
| `src/app/services/cli-transport/adapters/claude.ts` | 限流信号带 `evidence`：**错误信封优先**（那里才有 429 原话与厂商码），没有信封就退到整个事件；`rateLimitEvent()` 把 `evidence` 放进事件 |
| `src/app/services/cli-transport/adapters/minimax.ts` | mcode 的 2056 配额行带 `evidence`（该行 stderr 原文 —— 厂商码 `(2056)` 与「用量上限」都在里面） |
| `src/app/__tests__/cli-transport-rate-limit.test.ts` | 夹具加两个观测口（**日志口** + **会话域**，`sessionEvents` 捕获事件信封）；`gated()` 改为可指定收尾事件（默认仍 `done`，既有调用点逐字不变）；**新增 8 条用例**（见「D 项」） |
| `src/app/__tests__/cli-transport-minimax-quota.test.ts` | **新增 2 条用例**（2056 事件带 `evidence`；旧 generation 的配额 429 在 half-open 期重新开长窗口）；**既有 1 条断言更新**（见下「既有断言更新」） |

### A 项：结算语义（`settle()` 的换代保护改写）

| 通道状态 | 结算来自**换代前**的旧任务（generation 不符） | 结算来自**同世代**（generation 相符） |
|---|---|---|
| `closed` | 按一次失败开闸：`failures + 1`、冷却按既有退避 / `retryAfterMs` 口径、**换代** | 既有路径**一字不改**（同左） |
| `half_open` | 重新开闸：`failures + 1`、**换代**（与「试通又撞 429」逐字一致） | 既有路径**一字不改**（同左） |
| `open`（冷却中） | **不改冷却**（不缩短也不延长）、**不换代**（这一轮冷却照旧）、`lastKind` 不动；失败**照记**（`failures` / `quotaFailures` + 1） | 既有路径**一字不改**（含「冷却中又把冷却顶到上限」那条既有语义） |

- 配额分类（`quota_exhausted`）**沿用既有 `quotaFailures` / 长窗口逻辑**，同样不受换代保护丢弃
  （half-open 期照样重新开长窗口，窗口按倍数增长）。
- `done` / `failed`：**世代不符 ⇒ 丢弃**，返回 `{ applied: false, reason: 'stale_generation' }`，通道状态一字不改。
- `settle()` 返回值：`{ applied: true }` / `{ applied: false; reason: 'stale_generation' }`；
  既有调用点若不接返回值不受影响（本仓库内只有一个调用点，已接）。

### B 项：观测日志

- 生效：`[task-service] 限流结算 kind=claude-code 分类=transient 冷却=1000ms 生效=是 任务=<taskId>`
- 丢弃：`[task-service] 限流结算 kind=claude-code 分类=transient 冷却=1000ms 生效=否 原因=换代前派出的任务 任务=<taskId>`
- 冷却毫秒仍取**熔断器此刻的真实剩余**（`cooldownRemainingMs`，与熔断器同源时钟），
  取不到写 `unknown`，**绝不编 0**。
- 口径说明：**限流结算永远不会被丢弃**（429 不受换代保护），所以 `生效=否` 那行来自
  **被丢弃的旧终态**（换代前派出的任务的成功 / 失败）—— 此前这类结算**一行日志都没有**，
  现在明确写出「生效=否 + 原因」。

### C 项：上游原始限流证据

- `TransportEvent` 的 error 变体新增**可选** `evidence?: string`（只在 `code === 'rate_limited'` 时有意义）；
  其它适配器（kimi / openclaw / codex 等）**一个字没改** —— 它们不传 evidence 时行为逐字不变。
- 脱敏：`buildRateLimitEvidence()` 抹掉疑似凭据（键名 `api_key` / `secret` / `authorization` / `cookie` / `bearer` /
  `access_token` / … 与文本里的 `sk-xxxx` / `Bearer xxxx`），递归深度 4、数组 20 项，长度封顶 500 字符。
- 落点（三处，同一份证据）：
  1. **任务失败原因**（= `stratix_task_status` 的 `output`）：第一句 `CLI 触发上游限流：<message>` **一字不改**，
     后面**追加一行** `上游原文：<evidence>`；没有 evidence 的旧形状**不追加**（既有文案逐字不变）。
  2. **session.log 的 failed 事件**：其 `payload.reason` 就是上面那段失败文本 ⇒ **上游原文在 failed 事件里**。
  3. **结构化留证**：一条 `step` 事件（label=`上游限流`，detail=JSON）带
     `{ kind, retryAfterMs?, message, evidence? }` —— 给机器读（事后分普通限流 vs 配额耗尽）。

### C 项：写范围阻断了结构化 payload 落点（如实说明，未越界）

合同要求「任务的 session.log `failed` 事件的 `payload` 里带上 `rateLimit: { kind, retryAfterMs, message, evidence }`」。
**这在本轮写范围内做不到**，原因（已逐个查证）：

- `src/core/session/types.ts:150` —— `failed: { readonly reason: string }`（payload 形状是 core 定死的）；
- `src/core/session/machine.ts:314-319` —— `normalizeSessionEventDraft` 的 `failed` 分支**重建** payload
  （只留 `reason`），**任何额外字段都会被丢掉**（不是类型问题，是运行时行为）；
- `src/app/services/task-session-recorder.ts:312` —— `append(state, { type:'failed', payload:{ reason: input.summary } })`
  （埋点器不接额外字段）。

这三个文件**都不在合同授权的写范围里** ⇒ 按合同「若发现必须改别的文件才能完成，停下来在报告里写明原因，
不要越界」，本轮**没有动它们**，改用上面第 2、3 两个落点把证据留住（failed 事件的 `reason` 里有人话的
「上游原文：」一行 + 一条结构化 `step` 事件）。

**若父会话要原样的结构化 payload**，需要的最小接线（请父会话在 R2 追认这三个文件，或直接落这处补丁）：

```ts
// src/core/session/types.ts（failed 的 payload 加一个可选字段）
failed: {
  readonly reason: string;
  /** @since task_268：限流失败的结构化留证（分类 / 等待 / 文案 / 上游原文）。 */
  readonly rateLimit?: {
    readonly kind: 'transient' | 'quota_exhausted';
    readonly retryAfterMs?: number;
    readonly message: string;
    readonly evidence?: string;
  };
};
// src/core/session/machine.ts（normalize 的 failed 分支保留 rateLimit）
case 'failed':
  return {
    type: 'failed',
    payload: {
      reason: capText(draft.payload.reason, MAX_SESSION_TASK_SUMMARY_LEN),
      ...(draft.payload.rateLimit !== undefined ? { rateLimit: draft.payload.rateLimit } : {}),
    },
    createdAt: draft.createdAt,
  };
// src/app/services/task-session-recorder.ts（finish 的入参加可选 rateLimit，并透传）
```
（接上之后，本轮 `failTaskWithRescue` 里那条 `step` 事件即可改为写进 failed 事件的 payload，
`task-service.ts` 一行都不用再改 —— 现有实现已经把结构化快照造好了。）

### D 项：测试（只改合同授权的两个既有测试文件，未删任何既有用例）

`src/app/__tests__/cli-transport-rate-limit.test.ts` 新增 **8 条**：

1. `half-open 期：在途旧任务的 429 照样重新开闸（失败 +1、换代、生效=是）` —— 真机复现场景：
   A admitted（gen 0）→ B 的 429 开闸换代（gen 1）→ 冷却到期、C 进 half-open → A（旧世代）429
   ⇒ `status=open`、`failures=2`、`generation=2`、冷却 = 第 2 档退避、`settle()` 返回 `{ applied: true }`。
2. `冷却期内：在途旧任务的 429 不改冷却、不换代（生效=是）` —— 冷却截止时刻不变、世代不变、失败照记。
3. `换代保护照旧：旧任务的成功/失败仍被丢弃（stale_generation，状态一字不改）` —— 钉住既有语义
   （含原 376 行那条用例的场景）。
4. `迟到 429 的结算行写「生效=是」…` —— 夹具 logger 捕获：每条结算行都能读出 `生效=(是|否)`；
   迟到 429 那行含 `生效=是` 且冷却读得出真实剩余（`冷却=1000ms`，不再是 unknown）。
5. `旧任务的成功（换代前派出的）被丢弃 ⇒ 结算行写「生效=否 原因=换代前派出的任务」`。
6. `claude adapter：限流事件带上游原文（错误信封摘录，含 429 与原话）` + 长度封顶。
7. `失败原因第一句不变 + 追加「上游原文：」行；session.log 的 failed 事件带上游原文`。
8. `没有 evidence 的旧形状 ⇒ 不追加「上游原文：」行（既有文案逐字不变）`。

`src/app/__tests__/cli-transport-minimax-quota.test.ts` 新增 **2 条**：

1. `2056 事件带 evidence（含厂商码），分类仍是 quota_exhausted`（含 2056、用量上限、长度封顶）。
2. `half-open 期：旧 generation 的配额 429 同样重新开长窗口（生效=是）` —— 窗口按倍数增长（5h → 10h）。

### 既有断言更新（1 条，如实说明）

- `src/app/__tests__/cli-transport-minimax-quota.test.ts` 的
  `真实 2056 行 → 恰好一条 error{rate_limited, quota_exhausted}（原文入 message）`：
  该用例用 `toEqual` **逐字**比对了整个错误事件；C 项给事件加了 `evidence` 字段后，
  期望值必须补上 `evidence: MCODE_QUOTA_STDERR` 才能继续逐字比对。
  **没有删用例、没有放宽断言**（仍是 `toEqual` 全量比对），只是把新增字段写进期望值。
  与 A 项的换代语义**无关**（不涉及「既有断言与 A 冲突」那一条）。

## 关键口径（本 worker 的判断，请父会话复核）

1. **`open` 分支只作用于「换代前派出的旧任务」**。
   合同 A 写「`open` ⇒ 不改冷却、不换代」。若字面执行到**同世代**的结算，
   既有用例 `上游给了 retryAfterMs：直接采纳它，且受上限封顶`
   （`src/app/__tests__/cli-transport-rate-limit.test.ts:356`）会红 —— 它钉死了
   「同世代的 429 在冷却中会把冷却顶到上限（8s）」这条既有语义。
   合同同时要求「不许删既有用例或放宽断言」，两者不能同时满足 ⇒ 本轮取
   **换代保护改写只作用于被换代保护拦下过的那一类结算（generation 不符）**，
   同世代路径**一字不改**。生产路径里同世代 + 通道 open 的组合不可达
   （开闸必换代 ⇒ 在途任务的世代必然落后），所以这条区分只在单测里可见。
   **若父会话要求字面执行（open 分支覆盖同世代），请在 R2 明确指示** —— 那需要改写上面那条既有用例
   （合同禁止本 worker 自改）。
2. **`open` 分支里失败「照记」**（`failures` / `quotaFailures` + 1），但**不动冷却 / 世代 / `lastKind`**。
   理由：这是一次真实的上游拒绝（少计失败 = 少一档退避 = 放更多注定失败的任务去撞上游，
   正是事故里「`failures` 仍是 1」那条症状）；而 `lastKind` 动了会把短冷却误报成配额长窗口
   （与 task_248 R3 同一纪律）。
3. **结构化留证落在 `step` 事件**（而不是 failed 事件的 `payload.rateLimit`）—— 写范围所限，
   详见「C 项：写范围阻断了结构化 payload 落点」。
4. **`生效=否` 那行来自被丢弃的旧终态**（不是被丢弃的 429）—— 429 不再被丢弃。

## 验证（真实输出）

> 纪律：CPU 密集的命令**逐条跑**（未并行），全程 `--runInBand`。

### ① `npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/cli-transport-minimax-quota.test.ts src/stratix-gateway/api/routes/__tests__/rate-limit.test.ts --runInBand`

```
Test Suites: 3 passed, 3 total
Tests:       91 passed, 91 total
Snapshots:   0 total
Time:        3.092 s, estimated 6 s
```

### ② `npx jest src/app/__tests__ --runInBand -t "限流|熔断|rate|quota|429"`

```
Test Suites: 138 skipped, 4 passed, 4 of 142 total
Tests:       1504 skipped, 97 passed, 1601 total
Snapshots:   0 total
Time:        26.562 s
Ran all test suites matching src/app/__tests__ with tests matching "限流|熔断|rate|quota|429".
```

### ③ `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三段全部退出码 0（tsc 无诊断信息即通过）；实跑尾行（三段各自）：

```
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "…" && node scripts/write-dist-manifest.mjs
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796592672115_12/worktree/packages/task-engine/dist/build-manifest.json fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf7e7b0f3c357966 files=9
typecheck exit=0
typecheck:app exit=0
typecheck:tests exit=0
```

### ④ `npx eslint --max-warnings 0 src/app/services/task-service.ts src/app/services/cli-transport/transport.ts src/app/services/cli-transport/adapters/claude.ts src/app/services/cli-transport/adapters/minimax.ts`

```
（无输出，退出码 0）
```

### ⑤ `git diff --check`

```
（无输出，退出码 0 —— 无行尾空白 / 无空白错误）
```

## 未验证 / 交给父会话的项（如实写明）

1. **真机复现那一幕**：合同指定由父会话在专用实例上做（2026-12-07 04:06–04:24 的那一幕）。
   本轮**没有**在真机上跑过任何一次真实 429 —— 单测全部走**可控时钟 + 假 transport**，
   复现场景是照着事故时间线在单测里重建的（用例名里写明了「真机复现」的对应关系）。
2. **`session.log` 的 failed 事件里那个结构化 `rateLimit` 字段**：受写范围阻断，本轮未实现
   （原因与最小补丁见「C 项：写范围阻断了结构化 payload 落点」）。父会话若要原样落地，
   需追认 `src/core/session/types.ts` / `src/core/session/machine.ts` /
   `src/app/services/task-session-recorder.ts` 三个文件。
3. **「open 分支是否覆盖同世代结算」**：本轮按「只覆盖换代前的旧任务」实现（理由见「关键口径」第 1 条）。
   若父会话要求字面执行，需要同时改写既有用例
   `上游给了 retryAfterMs：直接采纳它，且受上限封顶`（合同禁止本 worker 自改，故留待父会话裁决）。
4. **上游证据的真实形状**：claude 路的 `evidence` 取自**错误信封优先**（否则整个事件），
   mcode 路取 stderr 原文一行。真实上游载荷里若还有别的形状（多行 stderr / 巨大 JSON），
   本轮只保证了**长度封顶 + 凭据脱敏 + 单行可读**这三条不变式，没有真机样本可对。
5. **一次通过率**：由父会话复核后判定，本 worker 不预写。

## 父会话复核（寻迹，2026-12-07 06:05）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从响应体回读）。派单 05:31:12 → 终态 05:54:00（含 Stratix 后置验证），约 23 分钟。
- Stratix 门禁实测（G2，真机专用实例）：受影响 jest **91/91**；`typecheck` / `typecheck:app` / `typecheck:tests` 三段退出码 0；`eslint --max-warnings 0` 四个源码文件 0 problems；`git diff --check` rc=0。写范围 7 个路径与改动逐一吻合。
- 父会话实跑（集成分支 `autopilot/task-268-breaker-stale-429-final` = `origin/master 8e190396` + 单提交 `5a97d0f3`）：三段 typecheck 退出码 0；eslint 0 problems；受影响三套 **91/91**；**全量 jest：484 套通过（1 套既有 skip）、7523 条通过、0 失败**（`full-jest-268-5a97d0f3.log`）。
- 合同核对（A–D 逐条读 diff）：
  - **A 结算语义** ✓：`rate_limited` 先于换代保护处理 —— `closed` / `half_open` 按一次失败开闸并换代；`open` 且世代不符 ⇒ 只记失败（`failures` / `quotaFailures` +1），冷却、世代、`lastKind` 都不动；`done` / `failed` 的换代保护一字未改，返回 `{ applied: false, reason: 'stale_generation' }`。配额分组（claude-code + minimax 共用通道）同样受益。
  - **B 观测日志** ✓：`限流结算` 行带 `生效=是|否`，丢弃时带 `原因=换代前派出的任务`；冷却取熔断器此刻真实剩余。
  - **C 上游证据** ✓：`evidence?: string`（可选、≤ 500 字符、递归脱敏 + `sk-…` / `Bearer …` 文本脱敏），失败原因第一句不变、追加「上游原文：」行，旧形状不追加。
  - **D 测试** ✓：新增 10 条（rate-limit 8 + minimax-quota 2），既有用例 0 删除。
- **三处与合同字面的偏差，复核后接受**（worker 都按纪律「停下来写明」，没有自行放宽）：
  1. `open` 分支只作用于**换代前派出的旧任务**：同世代 + `open` 在生产路径不可达（开闸必换代），字面执行会与既有用例「同世代的 429 在冷却中把冷却顶到上限」冲突。worker 的读法与合同本意一致（换代保护只该拦「旧任务的成功」），接受。
  2. 结构化留证落在一条 `step` 事件（label=`上游限流`，detail=JSON `{ kind, retryAfterMs?, message, evidence? }`），而不是 `failed` 事件 `payload.rateLimit` —— `core/session` 的 `normalizeSessionEventDraft` 会重建 failed payload 只留 `reason`，那三个文件不在写范围。证据在 session.log 里两种形态都在（人话一行 + 结构化一条），合同目的达成；不追认扩写范围。
  3. 既有断言更新 1 条：`真实 2056 行 → 恰好一条 error{…}` 用 `toEqual` 全量比对，新增 `evidence` 字段后期望值必须补上 —— 仍是全量比对，不是放宽。
- **复核发现（不阻断，记后续单）**：凭据键名脱敏只认 `access_token` / `refresh_token`，`api_token` / `auth_token` / `x-api-token` / 裸 `token` 这类键名不会被抹（文本形态的 `sk-…` / `Bearer …` 仍会被抹）。当前两条上游（Anthropic 错误信封、mcode stderr）不带凭据，风险低；已记 LRA 任务收编。
- **未验证项（如实）**：真机复现那一幕（04:06–04:24 的迟到 429）没有在专用实例上重放 —— 无法在不改服务环境的前提下注入真实 429。证据是按事故时间线重建的单测（可控时钟 + 假 transport）。专用服务重启到本提交后，下一次真实 429 的日志应出现 `限流结算 … 生效=是` 与失败原因里的「上游原文：」行，届时回填。
