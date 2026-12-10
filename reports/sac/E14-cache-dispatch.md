# E14 · 缓存感知派单（会话复用决策器 + wake adapter 接线）· 收尾报告

> SAC 批次 3 ｜ 切片 E14 ｜ 分支 `sac/e14-cache-dispatch`（基线 wave-a 头 `a2822e11`）
> worktree `/home/hotjp/Work/stratix-sac-e14` ｜ 收尾时间：2026-12-10（Asia/Shanghai）
> 合同：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/E14-cache-aware-dispatch.md` ｜ Node v23.11.1（mise）

## 0. 结论

1. **交付一（决策器纯模块）**：`src/core/dispatch/session-reuse.ts`（新文件，91 行）—— 精确按合同的判定次序（prev 缺失 ⇒ cold → 增量 > 头部×0.6 ⇒ fork(tail-growth) → tasksDone ≥ 8 ⇒ fork(task-cap) → 其余 reuse）与接口（`PrevSessionInfo` / `SessionReuseInput` / `SessionReuseDecision`）；常数 `FORK_TAIL_RATIO = 0.6`、`MAX_TASKS_PER_SESSION = 8` 带量纲注释；mid-task 判定不在此产（合同 ②：adapter 抹登记即可）。
2. **交付二（wake adapter 接线）**：开关 `STRATIX_SESSION_REUSE` **缺省 off**（解析同 `parseSandboxRoSwitch` 口径：没设/空串关、`1` 开、`0` 关、歪值关+告警）；每池登记 `Map<池键, {sessionId, tasksDone, approxChars}>`；**off 时 spawn 形态与现状逐字节一致**（专门快照断言 + 零决策日志断言）；任务完结（窗口内干净退出 0 / 窗口后退出）按 exec 信封顶层 `sessionId` 登记或更新；worker 异常退出（FIX4b onProcessExit 路径）抹登记；session_id 取不到不登记不报错；**不新增任务相位取值、不改任何 MCP 工具入参语义**。
3. **交付三（文档）**：`docs/SAC-SESSION-REUSE.md`（新文件，104 行：五槽表、四条规则、决策器判定顺序与常数、开关行为、§4.1 当前通道落地形态与升级路线、排障三条）+ `docs/MCP-SPEC.md` §2.32 唤醒票段加一行开关说明（明确「不改任何 MCP 工具的入参语义」）。
4. **五条门禁全绿**：typecheck ×3 = 0；eslint（3 个源文件）= 0；定向 jest 38 条全过 + architecture 31 条全过；**全量 jest `--maxWorkers=4` 两轮 593 套件 / 10167 条全 0 失败**（19 skipped 基线就有）；`git diff --check`（工作区 + 暂存区）= 0。
5. **主要偏差一条（如实）**：reuse 决策的**落地形态降级** —— 现场 wake 通道是 openclaw 嵌入式 exec 形态，实测上游拒绝一切续接旗标 ⇒ reuse 决策**按冷启动形态起**、登记保留、决策日志明说降级（详见 §4 偏差 1 与 §5 取证）。决策器 / 登记 / 开关 / fork 重置全部真实运转。

## 1. 谁做了什么（提交）

| 提交 | 内容 |
| --- | --- |
| `9fe0e117` | E14 主体：决策器纯模块 + wake adapter 接线（开关缺省 off）+ 文档 + 单测（决策器 9 条、adapter 接线 10 条） |
| `c9247b23` | 伴生修复（既有潜伏缺陷，与 E14 改动无关，详见 §6）：`dispatch-pump-wiring.test.ts` F-06 wake 用例补 `await` + 钉 `STRATIX_SANDBOX_RO`（孤儿续体在判分后跑断言，失败以 unhandled rejection 误归属到同 worker 下一个文件的用例） |
| （本提交） | 本报告 |

## 2. 改了什么（文件清单 + 定位）

`git diff --stat a2822e11..9fe0e117`：7 文件，+627 / −4。

| 文件 | 内容（file:line） |
| --- | --- |
| `src/core/dispatch/session-reuse.ts`（新，91 行） | 接口 `PrevSessionInfo`:19 / `SessionReuseInput`:28 / `SessionReuseDecision`:43；`FORK_TAIL_RATIO = 0.6`:55、`MAX_TASKS_PER_SESSION = 8`:63（各带量纲与调法注释）；`decideSessionReuse`:77 —— 判定次序与合同逐条对齐，文件头禁止事项写明 mid-task 不在此产 |
| `src/core/dispatch/index.ts` | :17 `export * from './session-reuse';`（出口只做再导出） |
| `src/app/services/wake-adapter.ts` | import 决策器:35；文件头禁止事项第 6 条:25-27（off 逐字节一致 + 不许悄悄塞续接旗标）；`SESSION_REUSE_ENV_VAR`:67；`parseSessionReuseSwitch`:77（同 SandboxRoSwitch 口径）；`WorkerSessionRecord`:92；`WAKE_SESSION_HEAD_CHARS_ESTIMATE = 20_000`:104（头部估算常数，注释写明非实测）；`SESSION_ID_LINE_RE`:111（取信封流里最后一次匹配 = 顶层键，理由在注释）；`collectStdoutTail` 第三参（session 可选）:~190-199（off 不传，逐字节不变）；开关解析与登记表:295-301；wakeOnce 步骤 5c 决策块:340-365（`poolKey` = `plan.worker.pool`，fork ⇒ 删登记，reuse ⇒ 冷启动形态 + 决策日志带 sessionId 与降级说明）；stdout 会话观察:392-393；`settleSessionRegistration`:400-412（exit 0 且有 sessionId ⇒ upsert `tasksDone+1` / `approxChars` 累加；否则抹登记）；调用点:463（窗口内干净退出）/ 471、476（窗口后退出，正常与 rejected 两支） |
| `src/core/dispatch/__tests__/session-reuse.test.ts`（新，101 行） | 9 条：常数导出值、prev 缺失 ⇒ cold（两种形式）、tail-growth（12001/20000 与 601/1000）、0.6 整边界不 fork（严格大于）、task-cap（8/99）、7 仍复用、判定次序（tail 先于 task-cap）、reuse 透传（approxChars 不参与）、PrevSessionInfo 键形状 |
| `src/app/__tests__/wake-adapter.test.ts` | `envelopeLines` 夹具:506（pretty JSON 七行、sessionId 靠后）；`parseSessionReuseSwitch` describe:518-533（2 条）；「会话复用接线」describe:535 起（8 条）：**off 快照逐字节一致 + 零决策日志**、写歪值告警:564、on+cold、on+reuse 降级（断言 argv 仍是 exec 形态、无 `--session-id`/`--resume`，日志带 sessionId 与「冷启动形态」，lineage 跟最新会话）、异常退出抹登记:619、干净退出无凭证不登记、8 任务 task-cap fork+重置:653、off 全程零决策日志 |
| `docs/SAC-SESSION-REUSE.md`（新，104 行） | 五槽表、四条规则、决策器判定顺序与常数表、开关行为（§4.1 当前通道落地形态：exec 拒绝续接旗标的实测证据、网关形态为何不接、claude 通道升级路线）、排障三条 |
| `docs/MCP-SPEC.md` | :2116 §2.32 唤醒票段加一行：开关说明 + 链接 + 「本开关不改任何 MCP 工具的入参语义」 |
| `src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts`（`c9247b23`） | import `SANDBOX_RO_ENV_VAR`:27；沙箱开关钉关 + 用完还原:323-324、373-374；`await withWakeSwitch(...)`:328（断言回到用例生命周期内，用例耗时 2ms → 56ms） |

## 3. 五条门禁（真实输出，cpu-lock 串行）

门禁命令一律 `bash ~/.openclaw/workspace/tmp/sac/cpu-lock.sh <命令>`（CPU 串行纪律），node 经 mise。

| # | 门禁 | 结果 |
| --- | --- | --- |
| 1 | `npm run typecheck` / `typecheck:app` / `typecheck:tests` | exit=0 / 0 / 0 |
| 2 | `npx eslint src/core/dispatch/session-reuse.ts src/core/dispatch/index.ts src/app/services/wake-adapter.ts` | exit=0，无输出（eslint 不收测试文件，见记忆条目） |
| 3 | `npx jest src/core/dispatch/__tests__/session-reuse.test.ts src/app/__tests__/wake-adapter.test.ts --runInBand` → **Tests: 38 passed, 38 total**；`npm run test:arch` → 5 套 / **31 passed** | 全过 |
| 4 | `npx jest --maxWorkers=4` | **两轮全绿**：`Test Suites: 1 skipped, 593 passed, 593 of 594 total` / `Tests: 19 skipped, 10167 passed, 10186 total`（skipped 均为基线就有） |
| 5 | `git diff --check` + `git diff --cached --check` | exit=0 / 0 |

日志存档：`/tmp/e14-tc{1,2,3}.log`、`/tmp/e14-eslint.log`、`/tmp/e14-targeted.log`、`/tmp/e14-arch.log`、`/tmp/e14-full-final{,2}.log`、`/tmp/e14-single-fixed.log`、`/tmp/e14-combo-fixed.log`。

## 4. 与合同的偏差（如实）

| # | 合同写的 | 实际 / 取舍 | 依据 |
| --- | --- | --- | --- |
| 1 | 交付二设想 worker 命令 `bash -lc 'claude -p …'`，复用时带 `--resume <id>` | **reuse 决策按冷启动形态起（明说降级，非静默）**。现场 wake 通道只有 openclaw 嵌入式 exec 形态（B05b/B06a 契约）：实测 `openclaw agent exec --session-id <id> …` → `OpenClaw does not recognize option "--session-id"`；上游 dist（`agent-exec-CfhbH_6I.mjs`）每轮 `randomUUID()` 生成 sessionId、临时 state 目录用完即删、无任何续接旗标。网关形态 `openclaw agent --session-id` 支持续会话（task_055 实测）但没有 `--cwd` / `--config-override`、需网关常驻 ⇒ 丢 worktree 钉定与工具收窄，不可接。claude adapter 有真机验证的 `--resume`（spawnOptions.sessionId 透传），但 wake 通道门禁只接 openclaw（B05b），打开属另一切片 ⇒ 落地：决策器 / 登记 / 开关 / fork 重置全量运转，reuse 分支冷启动起 + 决策日志写明 + 登记保留（退出上报按新信封登记新会话，lineage 跟最新会话）；「不许悄悄塞旗标」写进 adapter 文件头禁止事项第 6 条，升级路线写进 SAC-SESSION-REUSE.md | 实测探测（2026-12-10）+ 上游 dist 源码；`src/app/services/wake-adapter.ts:340-357` 注释与决策日志 |
| 2 | MCP-SPEC 解析「session_id」 | 实际 exec 信封顶层键名是 **`sessionId`**（上游 `writeRuntimeJson` 的键序拼装，sessionId 靠后 ⇒ 逐行正则取最后一次匹配即顶层键）；解析按 `sessionId` | `src/app/services/wake-adapter.ts:108-111` 注释 |
| 3 | `approxChars`（上轮会话内容量粗估） | 以该 worker 本轮 **stdout 行字符量累加**为代理（模型 usage 拿不到的现实下可得的最佳口径；量纲注释写明「粗估」） | `src/app/services/wake-adapter.ts:196-199、408` |
| 4 | `coldStartChars`（冷启动头部量） | 合同没给测量方法 ⇒ 估算常数 `WAKE_SESSION_HEAD_CHARS_ESTIMATE = 20_000`（注释写明非实测、调法：按真实会话头部 token 折算后改这里） | `src/app/services/wake-adapter.ts:104` |
| 5 | 合同写范围不含 `dispatch-pump-wiring.test.ts` | 伴生修复一条**既有潜伏缺陷**（证据链见 §6：工作树回到基线等价态组合复现器仍必现 ⇒ 与 E14 改动无关）；全量门禁要稳定过，绕不开它。修复 = 收紧夹具（补 `await` + env 钉定），**不删不 skip 不放宽任何断言** | `c9247b23` |

其余无偏差：开关缺省 off、off 逐字节快照断言、判定次序五条、mid-task 不进决策器（adapter 抹登记）、异常退出抹登记、session_id 取不到不登记不报错、常数带量纲注释、五槽结构 —— 均按合同落地。

## 5. reuse 降级的取证记录（为什么不能接真续接）

- **exec 形态**（wake 唯一通道，B05b 契约恒用）：CLI 探测 `openclaw agent exec --session-id …` 直接报不认识该选项；上游 dist 里 `agent exec` 每次执行 `randomUUID()` 生成新 sessionId、写进临时 state 目录、跑完即删 —— 上游根本没实现续接，不是「藏了旗标没写文档」。
- **网关形态**（`openclaw agent --session-id <id>`）：续会话可用（task_055 实测过），但 argv 没有 `--cwd`、没有 `--config-override`，且要求网关进程常驻 —— wake 的执行边界（worktree 钉定 + 工具收窄 + 票凭据投递）会整个丢掉，判定不可接。
- **claude 通道**：`src/app/services/cli-transport/adapters/claude.ts` 的 `--resume <id>` 有真机验证，但 wake 门禁（B05b）只认 openclaw 通道；打开属于「wake 通道扩展」切片，不在 E14 范围。
- 结论：登记机制先建全（五槽结构与决策器完全运转，fork 的 task-cap / tail-growth 重置已有效果 —— 防 tasksDone / approxChars 无界增长），等通道有真续接机制时把 reuse 分支换成真复用形态即可，改动点集中在 `wake-adapter.ts` 一处（路线见 `docs/SAC-SESSION-REUSE.md`）。

## 6. 伴生修复：dispatch-pump-wiring 孤儿续体潜伏缺陷（排查记）

**症状**：全量 jest `--maxWorkers=4` 三轮各挂 1 个用例，失败归属的套件每轮不同（snapshot-throttle / task-schema-v8），栈都指向 `dispatch-pump-wiring.test.ts` 的 `expect(spawns[0].command).toBe('openclaw')`，actual 为 `'bwrap'`；而 pump-wiring 自身那几轮全是 12/12 PASS。

**证据链**（每步都真跑）：
1. pump-wiring 单文件 `--runInBand`：12/12 全过、无崩溃输出 —— 单独跑不触发。
2. 工作树回到**基线等价态**（adapter / 其测试 / index.ts 全回 `a2822e11`，只剩一个未被任何模块引用的死文件 `session-reuse.ts`）后，组合 `dispatch-pump-wiring + task-schema-v8 --runInBand` **仍必现**同一签名 —— 与 E14 改动无关，是既有潜伏缺陷；基线那轮全量全绿是 rejection 落进空档的运气。
3. 组合跑时失败归属到 task-schema-v8 正在跑的用例（`--detectOpenHandles` 下可稳定复现归属）—— unhandled rejection 被 jest 归到同 worker 里当前活跃的用例。
4. 单文件修复前后对照：修复前该用例耗时 **2ms**（测试体同步前缀跑完即被判分）；修复后 **56ms**（断言真实在用例生命周期内跑完并计入结果）。

**机理**：`test('F-06 wake 缺省开…', async () => { withWakeSwitch(undefined, async () => { …断言… }); })` —— 回调是 async 但 `withWakeSwitch` 的返回值没被 await：测试在同步前缀（造 service / 播种池子，到第一个 `await pump.tick()`）跑完即返回 undefined，jest 当场判 PASS；之后的 tick → until → 全部断言作为**孤儿续体**在判分后跑。干净 env 下沙箱缺省开（B06b），spawn 形状是 `bwrap`，而断言写的还是 B06b 之前的 `openclaw` 直启形态 ⇒ 断言必挂 ⇒ 异步 rejection 无人接 ⇒ 归属到同 worker 下一个正在跑的文件的用例头上。这个文件每跑一次都会在 ~60ms 后产出一个 unhandled rejection，落不落得出来取决于 worker 文件编排与时序 —— E14 新增测试文件改变了编排，把运气打没了。

**修复**（`c9247b23`，收紧夹具）：
- `await withWakeSwitch(undefined, async () => { … })` —— 断言回到用例生命周期内，失败计入本用例（不再有孤儿续体）；
- 进程环境钉 `STRATIX_SANDBOX_RO='0'`（用完还原）—— exec 形态归本用例（沙箱形态另有 wake-adapter 的 B06b 专门用例组），不再依赖同 worker 前序文件的环境残留；同款先例 `wake-e2e.test.ts:230`。

**修复后验证**：单文件 12/12；组合复现器 16/16；全量 `--maxWorkers=4` 两轮 593 套件 / 10167 条全绿。

## 7. 禁改核对

- `git diff a2822e11 --name-only | grep docs/rubric` → 空（`SOLO_OBE_*` / `eval_*` 未碰）。
- 未切分支、未 push、未开 PR、未 merge、未 amend（`9fe0e117` 之后只追加了 `c9247b23` 与本报告提交）。
- 测试无删、无 skip、无断言放宽（pump-wiring 修复为夹具收紧 + 断言照旧全量生效）。
