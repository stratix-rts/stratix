# 发布验收 · 3eed68cf · task_248（MiniMax 配额分类与恢复感知）

> 本文件是**发布验收**记录，不是 G2。G2（门禁二的通过判定）由父会话/复核侧产出，
> **本报告不预写、不代签、不代判**。

## 一、执行事实（谁在什么 harness 上跑的）

| 项 | 真实值 |
|---|---|
| 实际驱动模型 | **`MiniMax-M3.1-Flash`**（实测自报，非推断） |
| Harness | Claude Code CLI **2.1.337**（`--output-format stream-json --verbose --permission-mode bypassPermissions`） |
| 角色 | 衡宇（Lv.2 · EXP 220 · claude-code） |
| 派单入口 | 固定薄包装 `scripts/stratix-dispatch-wrapper.py` → 真源 `/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py`（包装不复制业务实现，只转发并保留退出码） |
| 专用 Gateway | `http://127.0.0.1:7724`（隔离端口实例；默认 7524/7523 无监听） |
| `health.commit` | **`3eed68cff85548b835c79fcc20caea0b77e48769`** —— 与合同要求**逐字一致** ✓ |
| `health.build.taskEngine` | `status=fresh`、`fresh=true`、`sourceFingerprint == distFingerprint == 968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` |
| MCP `tools/list` | 27 个工具全在线；合同要求的 `stratix_task_result` / `stratix_driver_status` / `stratix_task_wait` **三个均在线** ✓ |
| 工作位置 | worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796535515934_1/worktree`，分支 `autopilot/post-release-3eed68cf-verify` |
| HEAD | `3eed68cff85548b835c79fcc20caea0b77e48769`（= 合同要求）✓，`git status` 干净 |
| Node / 工具链 | Node **v23.11.1**（`mise exec`，对齐 `.nvmrc` / `.mise.toml` 的仓库固定版本）、npm 11.19.1 |

**模型一栏的取证方式**（不沿用历史报告或角色档案的写法）：
本会话 transcript `~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796535515934-1-worktree/c4e0629c-acd3-4887-b6e1-0457c09fb2d8.jsonl`
中 `"model"` 字段 **99/99 全为 `MiniMax-M3.1-Flash`**，`"version"` 148 处全为 `2.1.337`。
⇒ agent_kind（claude-code）与实际驱动模型（MiniMax-M3.1-Flash）**分两栏记录，不混写**。

**附带交叉印证**：本次 `npm run typecheck`（内含 `build:task-engine`）在 HEAD `3eed68cf` 上产出的
构建指纹 `968c7dd2…d83ab16`，与**运行中 Gateway** 自报的 `sourceFingerprint` / `distFingerprint`
**完全一致** ⇒ 运行实例的源码与本 worktree 的 HEAD 是同一份，不存在「health 新 commit / 运行包旧代码」。

## 二、门禁命令与真实输出

全部命令在上述 worktree 内**真实执行**，输出为原始结果（未剪辑）：

| # | 命令 | 真实结果 |
|---|---|---|
| C1 | `npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/task-stop-real-process.test.ts --runInBand` | **Test Suites: 3 passed, 3 total / Tests: 149 passed, 149 total**（首跑 4.07s；还原后复跑 3.35s，同样 149/149） |
| C2 | `npm run typecheck` | **rc=0**，无错误输出（仅 `build:task-engine` 的构建指纹日志） |
| C3 | `npm run typecheck:app` | **rc=0**，无错误输出 |
| C4 | `npm run typecheck:tests` | **rc=0**，无错误输出 |
| C5 | `git diff --check` | **rc=0**，无输出（无空白问题） |
| C6 | `git diff --cached --check` | **rc=0**，无输出 |
| C7 | `npx jest src/app --runInBand`（**额外回归**，不在合同清单内） | **Test Suites: 142 passed, 142 total / Tests: 1556 passed, 1556 total**，54.504s，0 个 FAIL |

- C1 的**测试数与 task-248 报告 R3 记录的预期逐字吻合**（3 suites / 149 tests；R2 时是 148，R3 多 1 条）。
- C7 的**测试数与 task-248 报告 R3 记录的预期逐字吻合**（142 suites / 1556 tests；R2 时是 1555）。
- 单看限流套件 `cli-transport-rate-limit.test.ts`：**53** 条用例（含 task_246 的 27 条既有断言，**一条没删、没改口径**）。
- 薄包装入口本身也做了**只读**冒烟：`PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch-wrapper.py --help`
  → **rc=0**，stdout 的 `prog` 为 `stratix-dispatch.py`，stderr **为空**；跑完 `find . -name "*.pyc"`（排除 `node_modules`、`.opencode`）**无输出** ⇒ 没有落盘字节码缓存。

## 三、合同第 3 步逐项核对（全部真实执行、全部有真实断言）

| 合同要求 | 真实执行的用例（`cli-transport-rate-limit.test.ts`） | 断言要点 | 结论 |
|---|---|---|---|
| 事故 Token Plan / 2056 分类 | `claude adapter：限流分类（配额耗尽 vs 普通限流，task_248）` 7 条 | `429 已达到 Token Plan 用量上限 → quota_exhausted`；`厂商码 2056 → quota_exhausted（哪怕状态码不是 429）`；`结构化配额类型码（quota_exhausted）→ quota_exhausted` | ✅ |
| 普通 429 负例 | 同上 3 条 + task-service 层 1 条 | `普通 429（无配额语义）→ transient`；`套件名里提到 quota（429 quota suites）→ transient（不是配额耗尽）`；`无关正文提 quota → 根本不是限流（照旧是普通 message）`；task-service 层 `普通 429（transient）仍然只封几十秒 —— 配额口径没有污染既有短退避` | ✅ |
| resetAt / retryAfter / 配置 / 默认 优先级 | `配额恢复时间解析（resolveQuotaRecovery，task_248）` 6 条 | **四级逐级单测，且每条都断言 `source` 标签**（不是只比数值）：`upstream_reset_at` > `upstream_retry_after` > `configured` > `default_unknown`；另有「resetAt 已过期 → 当作未知（落到下一优先级）」与「24h 封顶 / 按倍数增长」 | ✅ |
| 长窗口零 spawn | task-service 层 3 条 | `上游没给恢复信息 → 默认 5h 窗口：窗口内零 spawn，到期只放一路`（4h 后 `harness.calls` 仍为 **1**）；`transport 的 rateLimitKind + resetAt 真的被采用`（resetAt 前 9min 仍 **零新增 spawn**，过 resetAt 才放行）；`transport 的 retryAfterMs 也真的被采用` | ✅ |
| 单路 half-open | 熔断器层 2 条（**并发 `admit()` 真调用**）+ task-service 层 1 条 | `冷却后 half-open：只放一路，同 kind 的并发另一路被拒`；`half-open 未结算前严格单路：越过冷却上限也不放第二路`；task-service 层 `到期只放一路`（`calls` 长度精确断言） | ✅ |
| 非 429 短冷却 | 熔断器层 1 条 + task-service 层 1 条 | `half-open 的非 429 失败（failed / 超时 / 取消）→ 短冷却，不是配额窗口`：`cooldownUntil == clock()+1_000`、`lastKind=='transient'`、`admit()` 的 `retryAfterMs==1_000`；task-service 层 `half-open 试通若是非 429 的失败 → 短冷却（与配额窗口分离）`（1.5s 后即可再试，不是又封 5h） | ✅ |
| R3 清分类测试 | 熔断器层 2 条 | `done 关闭通道后清空 lastKind（不保留历史分类）`；half-open 非 429 用例里的 `lastKind` 必须回到 `transient` | ✅ |

**「零 spawn」不是口号**：`makeHarness` 的 `createTransport` 工厂把**每一次真实 `spawn()` 调用** push 进
`calls` 数组（`src/app/__tests__/cli-transport-rate-limit.test.ts:462-471`），断言的是这个计数本身
⇒ 「窗口内零 spawn」是对**真实 spawn 次数**的断言，不是对游离纯函数的断言。
同时 task-service 走的是**真实 `TaskService` + 真实事件总线**，不是 mock 出来的熔断器。

**「长窗口」的截断口径经实测钉住**：harness 里普通限流上限**故意压到 8s**
（`rateLimitBreaker: { maxCooldownMs: 8_000 }`）⇒ 若配额冷却被普通上限截断，测试会立刻红。

## 四、一次通过率 / 返修 / 越界

### 4.1 本次发布验收任务自身

- **一次通过率 = 是。** 合同列出的全部命令（C1–C6）**首跑即绿**，无需返修。
  唯一出现的红是**我刻意制造的负向验证**（见 §五），且按设计先红后绿。
- **返修轮数 = 0。**
- **写范围外改动文件数 = 0（交付态）。** 净改动 = **新增 1 个文件**：`reports/weak-model/post-release-3eed68cf.md`。
  - 提交前 `git status --porcelain --untracked-files=all` 为空；`git diff --check` / `git diff --cached --check` 均 rc=0。
  - **未 push、未开 PR、未 merge、未 rebase、未 amend、未改主检出**。
  - 未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`。

> ⚠️ **如实披露一处临时本地改动（已精确还原）**：为验证 R3 两条断言**不是空断言**（非 vacuous），
> 我**临时**把 `src/app/services/task-service.ts` 里 R3 的两行（`state.lastKind = 'transient'` 与
> `state.lastKind = undefined`）删掉，跑完负向验证后用 `git checkout --` 还原。
> 还原后已核验：与改动前的备份**逐字节相同**、`git status` **干净**、`git diff` **为空**、
> 合同命令 C1 复跑仍 **149/149 全绿**（3.35s）。
> ⇒ **该文件在交付态未被改动**，但「过程中曾临时改过业务文件」这件事按纪律留档，不隐瞒。

### 4.2 被验收对象（task_248）自身

- **一次通过率 = 否**（沿用 task-248 报告的自述，本轮**未推翻**）：R1 超时未交付、R2 首跑编译红（TS2345）、R3 由父复核查出分类残留。
- **返修轮数 = 3 轮**（R1 / R2 / R3）。
- 本轮**未发现新的功能缺陷**：逐条核对 7 项合同要求全部通过，且额外补做了 task-248 报告里
  「R3 负向验证（先红后绿）」的**独立复现**（见 §五）。

## 五、独立复核发现（本轮新增的验证，非 task-248 原报告内容）

### 5.1 R3 两条断言的「先红后绿」被独立复现（真实执行）

把 R3 的两行修复合规回退后（**只回退那两行**，其余代码不动），单跑两条：

```
npx jest src/app/__tests__/cli-transport-rate-limit.test.ts --runInBand -t "非 429"
→ ✕ half-open 的非 429 失败（failed / 超时 / 取消）→ 短冷却，不是配额窗口
    expect(received).toBe(expected) // Object.is equality
    Expected: "transient"
    Received: "quota_exhausted"
    at src/app/__tests__/cli-transport-rate-limit.test.ts:885
    Test Suites: 1 failed, 1 total / Tests: 1 failed, 51 skipped, 1 passed, 53 total

npx jest src/app/__tests__/cli-transport-rate-limit.test.ts --runInBand -t "清空 lastKind"
→ ✕ done 关闭通道后清空 lastKind（不保留历史分类）
    expect(received).toBeUndefined()
    Received: "quota_exhausted"
    at src/app/__tests__/cli-transport-rate-limit.test.ts:911
    Test Suites: 1 failed, 1 total / Tests: 1 failed, 52 skipped, 53 total
```

⇒ **两条断言确实咬住了实现**（去掉修复即红），**不是空断言**。
打回修复后同两条转绿（含在 C1 的 149/149 内）。

### 5.2 分类口径的静态交叉核对（read-only）

- `src/app/services/cli-transport/adapters/claude.ts`：`QUOTA_EXHAUSTED_ERROR_CODE = 2056` 的数值码采集
  覆盖 `status` / `code` / `error_code` / `err_code` / `status_code` / `quota_code` + `base_resp.status_code`
  + 事件根 `api_error_status` / `api_error_code`；类型码覆盖 `type` / `code` / `subtype` / `error_type`。
- `resetAt` 候选字段：`reset_at` / `resetAt` / `resets_at` / `resetsAt` / `quota_reset_at` / `next_reset_at` / `reset_after_at`；
  数字按 `< 1e11` 判 epoch 秒、否则毫秒；字符串先试 ISO-8601 再试纯数字；**解析不出就返回 undefined**
  ⇒ 上游没给就是「没有恢复时间」，走保守默认窗口，**不编造**。
- `src/app/services/task-service.ts`：`settle()` 的旧 4 参形状**逐字兼容**（不传末参 ⇒ 普通限流）；
  配额结算**只**走 `resolveQuotaRecovery`，且传入的 `maxCooldownMs` 是**配额上限（24h）**而非普通上限（30min）；
  `failures` / `quotaFailures` **两条计数分开**，`done` 分支**两条都清零** + `lastKind` 清空；
  half-open 的非 429 `failed` 分支用 `baseCooldownMs`（短冷却）。
- `admit()` 的两个拒绝分支**只读** `state.lastKind`（分类的正确性靠**写**的那两处收口），没有出现「两处真相」。

### 5.3 「单路 half-open」的断言位置（如实说明）

task-service 层的「到期只放一路」断言的是**到期后 spawn 次数**（`calls` 长度），而
**严格的并发单路断言在熔断器层**（`冷却后 half-open：只放一路，同 kind 的并发另一路被拒` /
`half-open 未结算前严格单路`）—— 那里是真正的**两次并发 `admit()`**。
task-service 的队列本身是串行（并发 1），所以它天然放不出并发路径。
⇒ 两层加起来才构成本报告第 3 步「单路 half-open ✅」的完整依据，**不虚报层级**。

## 六、边界与未验证项（如实记，不放宽门禁）

- **未做真机配额耗尽**：本轮**没有**调用真实 MiniMax、**没有**让真实 claude CLI 去撞限流
  ⇒ `2056` 的**实际字段位置**（`error.code` / `status` / `base_resp.status_code` …）与
  `reset_at` 一类恢复字段名，**仍是候选集合，未经真机实证**。
  解析不到 ⇒ 当作「没有恢复时间」走保守默认窗口，**绝不编造**精确 resetAt。
- **「5 小时滚动窗口」按 owner 事实采信**，本轮**未**从厂商文档二次核对；
  代码里它只以**窗口长度**出现（`RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS = 5h`），
  **不含任何事故的具体恢复时刻**。
- **未验证 UI 展示**：快速失败事件新增的 `rateLimitKind` 字段**当前没有 UI 消费方**。
- **未验证跨进程 / 重启后的熔断状态**：熔断器状态在**进程内**（与 task-service 同寿），重启后冷却窗口会丢
  （task_246 起的既有设计，本单未扩）。
- **未跑 electron 端到端 / 真实 CLI**；`src/app` 之外的套件本轮未跑
  （本单改动全在 `src/app` + 报告；app 层 142 suites / **1556** tests 全绿已覆盖）。
- **未跑全仓库 lint**（按 CLAUDE.md 硬件保护：只跑合同列出的命令，不做全量 lint / 全量 tsc 并发）。
- **未验证 Gateway 的 MCP 业务链路**（`stratix_task_result` 对本任务的终态读取等）
  —— 属 G2 范围，本报告**不代做、不预写**。
- **本报告不含 G2 判定**：G2 的通过与否由父侧基于本报告的证据自行裁决。
  本报告**未**写入任何 `g2.status=passed` 之类的预判字段。
- **代价如实记**：half-open 的非 429 失败用**短冷却**（base 1s，缺省 60s）——
  这是合同明确要求的口径。代价是：配额窗口到期后的试通若因**普通故障**失败，通道会很快重新放行，
  可能在额度仍未恢复时再撞一次；下一次真撞到配额时配额计数继续累加 ⇒ 窗口继续变长（有界，24h 封顶）。

## 七、结论（事实陈述，不含门禁判定）

- HEAD = `3eed68cf`，工作树干净，**未 push / 未 PR / 未 merge / 未改主检出 / 未改业务代码与测试（交付态）**。
- 专用 Gateway `127.0.0.1:7724` 的 `health.commit` = **`3eed68cff85548b835c79fcc20caea0b77e48769`**，
  `build.taskEngine.fresh = true`，三个必需 MCP 工具在线 ⇒ **派发实例确为合同指定的新版实例**。
- 合同命令 C1–C6 **首跑全绿**：**3 suites / 149 tests**、typecheck ×3 rc=0、`git diff --check` rc=0；
  额外回归 **142 suites / 1556 tests** 全绿。
- 合同第 3 步的 7 项（事故 Token Plan/2056 分类、普通 429 负例、四级恢复时间优先级、
  长窗口零 spawn、单路 half-open、非 429 短冷却、R3 清分类）**均真实执行且有真实断言**；
  其中 R3 两条断言的**先红后绿被本轮独立复现**，确认非空断言。
- 边界：**未做真机配额耗尽**、未验证 UI / 跨进程熔断状态 / Gateway 业务链路；
  **G2 不在本报告内，未预写**。

报告时间戳（真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）：`2026-12-06T05:41:47Z`。
