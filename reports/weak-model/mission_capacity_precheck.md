# MCP 建单前置容量守门与 core 同口径 · 执行报告（mission_1796734901982_9）

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 筑衡（OpenClaw 通道 worker） |
| 模型标识 | `newapi/glm-5.4`（取自运行时上下文 Current model identity；未从上游响应体回读） |
| 运行时 | `node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；`.mise.toml` 钉 `node = "23.11.1"`，`engines` 为 `>=23.11.0 <24` / `>=10.9.0 <11`） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796734901982_9/worktree` |
| 分支 | `autopilot/mission-capacity-precheck` |
| 基线 | 开工时 HEAD = `origin/master` = `47658ab8`，`git log --oneline 47658ab8..origin/master` 为空（**漂移 0**） |
| 任务号 | `mission_1796734901982_9`（推断，见「五、偏差」第 1 条） |
| 返修轮数 | 0（单提交，无返工） |
| 一次通过率 | **待父会话复核**（本 worker 无权判定） |
| 越界（写范围外）改动文件数 | **0** |
| 报告时间 | `2026-12-08T13:19:24Z`（真实 `date -u +"%Y-%m-%dT%H:%M:%SZ"`） |

任务起止耗时以 Stratix 时间戳为准，本报告不自记起止时间。

改动统计（`git diff --numstat`，报告写入前；报告文件本身不在其中）：

```
1    1  docs/MCP-SPEC.md
170  1  src/stratix-gateway/mcp/__tests__/mission.test.ts
30   4  src/stratix-gateway/mcp/tools/mission.ts
```

全部落在合同写范围内（G1）。测试文件删掉的 1 行是 import 行的改写（多行化并加 `DEFAULT_INSTANCE_ID` / `type MissionView`）；diff 里被删的 `expect(` / `it(` 行数为 **0**，`.skip(` / `xit(` / `xdescribe(` / `it.todo(` 计数为 **0**。

## 二、做了什么

### A. 前置守门与 core 同一把尺子（`src/stratix-gateway/mcp/tools/mission.ts:276-297`）

改前（基线 `:267`，数 `state.missions` 的全量长度）：

```ts
if ((state.missions ?? []).length >= MAX_MISSIONS) {
  throw new McpToolError('mission_capacity_exceeded', `编组任务数已满（上限 ${MAX_MISSIONS}）`, {
    hint: '等在办编组任务收尾后重试',
  });
}
```

改后（`:288-297`；上方 `:277-287` 是照 `task.ts` 写的 why 注释）：

```ts
const capacityScope = scopeOf(state.activeInstanceId);
const scopedMissions = filterInstanceScope(state.missions ?? [], capacityScope);
const keptMissions = dropSettledMissions(scopedMissions, MAX_MISSIONS - 1);
if (keptMissions.length >= MAX_MISSIONS) {
  throw new McpToolError(
    'mission_capacity_exceeded',
    `编组任务数已满（上限 ${MAX_MISSIONS}），全是在办任务，腾不出位置`,
    { hint: '等在办编组任务收尾后重试' }
  );
}
```

与 core `createMission` 逐条对齐：

| 积木 | core（`src/core/mission/manager.ts`，未改） | 本单（`tools/mission.ts`） | 一致？ |
|---|---|---|---|
| 作用域 | `:325` `scopeOf(state.activeInstanceId)` | `:288` 同一表达式 | ✅ |
| 副本过滤 | `:326` `filterInstanceScope(state.missions, scope)` | `:289` 同一函数（入参带 `?? []` 防御，沿袭原守门写法） | ✅ |
| 腾位子 | `:329` `dropSettledMissions(scoped, this.maxMissions - 1)` | `:290` `dropSettledMissions(scopedMissions, MAX_MISSIONS - 1)` | ✅（`maxMissions` 缺省即 `MAX_MISSIONS`，`manager.ts:301`） |
| 满了的判据 | `:330` `kept.length >= this.maxMissions` → `:331` `limit-exceeded` | `:291` `keptMissions.length >= MAX_MISSIONS` → 抛错 | ✅ |

- 错误码不变（`mission_capacity_exceeded`）；`retryable` 未显式传、仍取错误目录缺省（`envelope.ts:178`），用例断言为 `true`；hint 逐字不变；message 按合同补「全是在办任务，腾不出位置」。
- **导入来源**：`dropSettledMissions` 加在既有的 core/mission 统一出口导入里（`mission.ts:61`；链路 `core/mission/index.ts:12` `export * from './machine'` → `machine.ts:7` → `@stratix-rts/task-engine` 的 `mission-machine.ts:276`），与 core 用的是**同一个函数**；终态定义只有包里那一份（`mission-machine.ts:29` `TERMINAL_PHASES = ['done', 'cancelled']`），本单没有另写。`filterInstanceScope` / `scopeOf` 取自 `core/project/entity-scope`（`mission.ts:71`），与 `task.ts:64` 同一条依赖边。没有新增依赖、没有改 `src/core/`。
- 头注释补了一条 `@since`（`mission.ts:40-43`），沿用该文件每次行为变更都登记的惯例。

### B. 用例（`src/stratix-gateway/mcp/__tests__/mission.test.ts:520` 起，独立 describe 块）

夹具照 `task.test.ts` 的 `bootWorld` 思路（`:561`）：真 core 运行时 + 真总线（`emitCommand`），dispatch 侧包一层记录器直接观测派出的命令（`:579` `createCommands()`）。本块自管运行时（起之前先停上一个），不借用外层 `beforeEach`，避免两个 runtime 同时订阅全局总线串台。造数助手：`settledMissions`（done / cancelled 交替，`:532`）、`activeMissions`（全 running，`:543`），都带可选 `instanceId`。

| # | 用例（行号） | 断言要点 |
|---|---|---|
| 1 | `:591` 事故复现：99 条终态历史（done / cancelled）+ 1 条 running ⇒ 不被前置守门拒，照常派发 mission.create | `callCreate` 成功（旧守门在此抛 `mission_capacity_exceeded`）；`mission.create` 恰好 1 条且 title 对得上；新任务落到 running；core 真的先丢终态腾位（总数仍 = 上限、在办那条没丢、终态 99 → 98） |
| 2 | `:618` 真的满了仍拒：100 条全是在办任务 ⇒ mission_capacity_exceeded（可重试），文案说清「全是在办任务，腾不出位置」 | code / `retryable: true` / message 逐字 / hint 逐字；零派单命令；名册原封不动 |
| 3 | `:637` 副本口径：别的副本的 100 条在办任务不占本副本的位子 ⇒ 照常派发 mission.create | `mission.create` 1 条；新任务 `instanceId = wsp_sandbox`、running；别的副本的 100 条一条没被丢 |
| 4 | `:655` 边界：99 条在办 + 0 条终态 ⇒ 放行（腾位子后 99 < 100，不差一格就误拒） | `mission.create` 1 条；建成后正好到上限 |

- 合同点名的既有用例「编组任务数已满 → mission_capacity_exceeded（可重试）」**一行未动**（基线 `:388`，因 import 多行化现为 `:394`），行为不变且仍绿。
- **`Tests:` 总数对账**（同一套定向命令）：改动前 `136 passed` → 改动后 `140 passed`，增量 4 = 新增用例数。

### C. 文档（`docs/MCP-SPEC.md:461`）

`stratix_mission_create` 的 `> **错误**：` 行，给 `mission_capacity_exceeded` 补了口径：上限按每副本只数在办编组任务；终态历史（done / cancelled）不算满，由 core 在建单时先丢终态腾位；全是在办任务、腾不出位置才拒。只动这一行。

## 三、验收命令与退出码（最后一次代码改动之后，按派单顺序串行实跑）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 三段各 `0`（按 `&&` 短路语义分别执行） | `error TS` 计数三段均为 0 |
| 2 | `npx jest …mission.test.ts …core/__tests__/mission.test.ts …gap-ledger-core-bridge.test.ts --runInBand` | `0` | `Test Suites: 3 passed, 3 total`；`Tests: 140 passed, 140 total` |
| 3 | `npx jest src/architecture --runInBand` | `0` | `Test Suites: 4 passed, 4 total`；`Tests: 27 passed, 27 total` |
| 4 | `npx jest --maxWorkers=4` | `0` | `Test Suites: 1 skipped, 528 passed, 528 of 529 total`；`Tests: 19 skipped, 8580 passed, 8599 total`；`FAIL` 行 0；`Time: 67.909 s` |
| 5 | `git diff --check` | `0` | 无输出 |

- 第 4 条之前按要求先看了 `nproc; uptime`：`20`，load `3.32, 2.83, 2.65`。当时另一个 worker（`task_1796734683673_6`）在跑 jest，按 CLAUDE.md「CPU 密集型同一时间只跑一个」做了有界等待，开跑前确认其已结束（等待 0 秒，未 kill 任何进程）。
- 全量里的 `1 skipped` 套 / `19 skipped` 条不是本单引入：本单改动的测试文件 skip 计数为 0，新增 4 条全部通过。
- 附加（非合同要求）：`npx eslint --max-warnings 0 src/stratix-gateway/mcp/tools/mission.ts` 退出码 `0`、零输出。
- 提交链：`git add`（仅下列 4 个写范围内文件）→ `git diff --cached --check` → `git commit -F`，链上任一步失败即停在提交之前。

## 四、变异抽检（写报告之前做的）

对 `tools/mission.ts` 逐处改坏 → 只跑 `mission.test.ts`（未变异基线 `64 passed, 64 total`）→ 恢复并 `cmp` 确认逐字节一致（`restored=true`、`CMP_OK`）。每处都是精确字符串替换且恰好命中一处。

| 变异 | 结果 | 咬住它的用例 |
|---|---|---|
| M7 文案：删掉「全是在办任务，腾不出位置」（兼作脚本校准） | 1 failed → **杀死** | `:618` |
| M1 不腾位：`dropSettledMissions` 一条都不丢 | 1 failed → **杀死** | `:591` |
| M3 忘了 `-1`：keep = `MAX_MISSIONS` | 1 failed → **杀死** | `:591` |
| M2 不按副本过滤 | 1 failed → **杀死** | `:637` |
| M4 放宽一格：`>=` 改 `>` | 2 failed → **杀死** | `:394`、`:618` |
| M5 过严一格：阈值再 `-1` | 2 failed → **杀死** | `:591`、`:655` |
| M6 整段守门失效（条件恒假） | 2 failed → **杀死** | `:394`、`:618` |

合计 7 处：杀死 7、存活 0、编译失败 0。

## 五、偏差与理由（留给父会话裁决）

1. **任务号是推断的**：worktree 目录名是 `task_1796734901982_9`，对照同批先例（目录 `task_1796731602900_1` 对应既有提交里的 `mission_1796731602900_1`）推得 `mission_1796734901982_9`。`execution/` 下没有可读元数据，本通道也没有 Stratix MCP 工具可只读核实。
2. **用例 2 条 → 4 条**：合同 B 点名第 1、3 条。第 2 条是因为合同 A 要求的「文案补一句」原本没有任何用例咬住（既有用例只断言 code / retryable，且合同明说不动）；第 4 条钉住「照抄口径」的 `-1` 与 `>=` 边界（M5 只有它能杀）。
3. **文档只补一句**：按合同 C 只改了 `:461`。没有追加 §5.5 演进记录行 —— 理由是工具名 / 参数 / 错误码 / 缺省行为都没变，这是把 core 一直有的口径写明并修正实现去对齐它；同节「边界」句末的「编组任务上限 100 条，超限拒绝新建。」（`:459`）未动，它不算错但没提终态不算满。
4. **源码头注释多了一条 `@since`**（`:40-43`）：合同只要求在判定处写 why；加它是沿用该文件的登记惯例。
5. **行号与派单不一致处（以源码为准）**：根因两处与派单一致（基线 `mission.ts:267`、`manager.ts:325-331`、`task.ts:521-524`）。`stratix_mission_decompose` 的 core 拒绝透传块派单写「约 655–668」，基线实际是 `647-666`（改后 `673-692`）。
6. **改动前的基线只留了定向 jest**（`136 passed`）：时间预算内没有在改动前单独跑一遍 typecheck 与全量 jest。落盘后三段 typecheck 0 error、全量 0 失败，没有需要归因的红。
7. **默认工作目录不是 worktree**：本通道 exec 的默认目录是 OpenClaw workspace，开头几条只读命令（`pwd` / `git status` / `git worktree list` 等）在那里跑过，没有任何写入；之后全部命令都在 worktree 内执行。

## 六、`stratix_mission_decompose` 那条路的核实结论

**不需要改。** 证据（基线行号）：

- 它在派发前**没有容量预检**：从工具定义到 `mission.decompose` 派发点（`mission.ts` 基线 `:430-635`）对 `MAX_MISSIONS` / `capacity` / `.length >=` 的引用只有 schema 的 description 与 `errors` 声明里的字符串 `'mission_capacity_exceeded'`（`:444`、`:551`）；全文件 `.length >=` 只有 1 处，就是 `:267` 的 create 守门。
- 它是**命令照发、事后看结果**：`mission.decompose` 派给 core，之后看父任务有没有 `decomposition` 审计记录（`:647`）；没有则找新的 warn Notice，文案含「任务数已达上限」才映射成 `mission_capacity_exceeded`（`:661`，改后 `:687`），其余落 `illegal_transition`（`:666`，改后 `:692`）。
- 容量裁决一直在 core：`decomposeMission` 用同一把尺子（`manager.ts:558-560`：`dropSettledMissions(scoped, this.maxMissions - children.length)` → 超限才 `limit-exceeded`），终态历史在那里本来就会被丢掉腾位。

## 七、已知限制 / 未验证项

1. **真机未验**：「总数到上限仍可建单」按合同由父会话在合并重启后于专用实例验证。本报告的证明范围是「进程内夹具 + 真 core 运行时 + 真总线」。
2. **模型标识来自运行时上下文**，未从上游响应体回读。
3. 文案「全是在办任务，腾不出位置」按合同原文；在副本口径下它实际指「本副本的非终态编组任务已到上限」，文案里没写「本副本」。
4. 守门与 core 都按 `state.activeInstanceId` 归属（同一表达式）。若调用方想建到别的副本，两边结论仍然一致（core 也把新任务盖在当前副本名下），不构成口径差，但 create 工具本身没有指定副本的入参。
5. `:394` 既有用例在新口径下走的仍是前置守门（100 条 running 无终态可丢 → `kept = 100` → 抛），不是落到 core 才拒 —— 行为与改前一致。

报告人：筑衡
