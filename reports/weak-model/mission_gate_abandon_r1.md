# 需求门放弃路径 R1 · 执行报告（mission_1796698998842_32 · R1）

- 角色：砌墨（openclaw）· 模型：newapi/glm-5.4 · 轮次：R1（首轮，返修 0 次）· 一次通过率：待父会话复核
- 分支 `autopilot/mission-gate-abandon-r1`，基线 `ab1baca0` = `origin/master`（开工时 `git log ab1baca0..origin/master` 为空，无漂移；`git merge-tree --write-tree --name-only origin/master HEAD` 干净）
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 时间（`date -u`）：开工 2026-12-08T08:13:52Z；基线 08:15:59Z；终轮验收 08:30:21Z–08:31:03Z

## 改了什么（每处一句）

| 文件 | 改动 |
|---|---|
| `src/stratix-gateway/mcp/tools/mission.ts` | A：`stratix_mission_cancel` 终态预检之后只在 `running` 相位查账本（L1281–1283），`gate !== null && gate.status !== 'passed'` ⇒ 改派 `mission.cancel`；回读相位为 `cancelled` 即返回 `abandoned: true` 回执（L1310，含 `mission_id` / `title` / `previous_phase: 'running'` / `gate { kind, status }` / `note` / `poll`）；否则落到同一条 `illegal_transition` 报错（L1332，放弃没落地时文案说「没能放弃」，不新造错误）；`description`、工具头注释、文件头（L4 / L37 的 `@since`）同步；`cancelRejectionHint` 的 `running` 分支（L1517）补「挂着需求门且门没过的可以放弃」，`confirmed` 分支文案不变 |
| `src/stratix-gateway/mcp/tools/governance.ts` | B：`requirementGatesSection` 对 `listOpen()` 先过滤——世界态查不到、或相位终态（core 的 `isTerminalPhase`）的门不列（L200），新增 `omitted_terminal`（L179 / L207，0 也如实给），`count` 仍等于列出条数；工具 `description`（L230）补一句 |
| `src/app/services/gap-ledger-core-bridge.ts` | C：`VERBATIM_CODES` 加 `'requirement-gate-not-passed'`（L23） |
| `src/architecture/command-parity-ledger.ts` | D：`mission.cancel` 改 `COVERED` + `tool: 'stratix_mission_cancel'` + `reason`（边界与后续单写在 reason 里，L33） |
| `docs/COMMAND-PARITY.md` | 矩阵按账本重生成（47 行，`mission.cancel` 移到 `mission.remove` 之后）；「现状」改 `COVERED 19 / UI_ONLY 16 / GAP 12`、12 条 GAP；文末新增「后续」（L111） |
| `docs/MCP-SPEC.md` | §2.15：description、放弃出口的返回形状（L982）、映射（L992）、分工表（L999）与段尾；另同步 §2.22 分工句（L1302）、落点表（L1480）、§3.2 约束表的 `stratix_mission_cancel` 行；头部 Spec v1.21、§5.5 追加 v1.21 行（L1720） |
| `docs/REQUIREMENT-GATE.md` | 「进缺口账本」的 ⚠️ 改成现状（L152）；「已知边界」补「需求门卡住的 running 任务可以放弃」（L183）并把「缺口账本的码映射」改成已逐字；「落地范围」加一行（L171） |
| `src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` | E：新增 describe「stratix_mission_cancel · 需求门卡住时的放弃出口」（L562，8 条）；既有用例「有账本 ⇒ …」按合同改（L475，已删除任务不列、`omitted_terminal: 1`），补一条钉过滤（L522） |
| `src/app/__tests__/requirement-gate.test.ts` | C：L895 用例改为断言 `'requirement-gate-not-passed'`，用例名改成陈述现状 |
| `src/app/__tests__/gap-ledger-core-bridge.test.ts` | C：补一行断言（L12） |

新用例明细：门 `rejected` / `awaiting_answers` / `malformed` / `open` 四种状态各一条（派发的是 `mission.cancel`、回执 `abandoned: true`、`gate` 如实、相位 `cancelled`、note 不提依赖）；没登记门（有账本 / 没账本两种宿主）仍派 `mission.remove` 被拒；门已 `passed` 同上；放弃后的墓碑再撤 ⇒ `mission_terminal` 零派发；派发落空（没人接管）⇒ `illegal_transition`。

## 验收（基线 → 终轮）

| 命令 | 基线（08:15:59Z） | 终轮（08:30:21Z–08:31:03Z，源码原样） |
|---|---|---|
| `npx jest requirement-gate gap-ledger command-parity …governance.test.ts …mission.test.ts src/architecture --runInBand` | 14 套 / 199 条全绿，exit 0 | **14 套 / 208 条全绿，exit 0**（+9 = 新增 9 条；`Snapshots: 0`，`Time: 6.997 s`） |
| `npm run typecheck` | — | exit 0，无 `error TS` |
| `npm run typecheck:app` | — | exit 0，无 `error TS` |
| `npm run typecheck:tests` | — | exit 0，无 `error TS` |
| `npx eslint --max-warnings 0`（四个源码文件） | — | exit 0，无输出 |
| `git diff --check` | — | exit 0，无输出 |

`src/architecture/__tests__/command-parity.test.ts` 没动，账本改完后单独跑过一轮（4 套 / 27 条绿）确认矩阵与统计行对齐。全量 Jest 没跑（按合同留给父会话）。

## 变异抽检（两处都杀死；`cp` 备份 → 改 → 跑第 1 条验收 → `cp` 还原 → `cmp` 退出码 0）

| 变异 | 改法 | 结果 |
|---|---|---|
| ① A 的 `gate.status !== 'passed'` → `true` | `const abandoning = gate !== null && true;`（`diff -q` 确认改上） | 1 套红 / **1 条红**：用例③「running + 门已 passed ⇒ …」红在 `expect(received).toEqual(expected)`（期望 `mission.remove`，实得 `mission.cancel`）；`Test suite failed to run` = 0 |
| ② B 的过滤去掉 | 谓词改成恒真 `return kept \|\| !kept;`（`diff -q` 确认改上） | 1 套红 / **2 条红**：改过的「有账本 ⇒ …」与新补的「终态任务上的门不列出…」都红在 `toEqual` 深比较；`Test suite failed to run` = 0 |

变异②没有直接删行：删掉谓词会让 `mission` / `isTerminalPhase` 变成未使用变量，套件会因编译失败跑不起来，那不算杀死。

施工中红过（都已修，终轮全绿）：
1. A 写完首跑：4 个套件 `Test suite failed to run`，`TS18048: 'after' is possibly 'undefined'`（三元 else 分支里 `after` 没被收窄）—— 改成 `title` / `phase` 两个局部量。
2. 把用例③改成不经 `toolError` 之后重跑变异：先是一次编译红（`TS2339`：handler 同步抛，返回类型是联合，不能直接 `.then`）；改用 `Promise.resolve` 后源码原样仍然红（同步抛绕过了 `.then` 的拒绝分支）—— 最终用 async IIFE + try/catch 接住，预检 208 条全绿后才做的终轮变异与终轮验收。

## 偏差与自裁（合同之外的改动）

1. **`docs/MCP-SPEC.md` 的范围比「条目同步」大**：§2.22 分工句、落点表、§3.2 约束表里「叫停仍只在界面侧」「对在跑的任务一律拒绝」两处话改了之后就不成立了，一并改掉；头部 Spec 版本 v1.20 → v1.21、§5.5 追加 v1.21 行是按该文档 §5.4 / §5.5 自己的规矩（工具面变更必须记行、只加不删）做的。版本号是我的自裁——若另有在途单也占 v1.21，请父会话顺延。
2. **账本里 `mission.cancel` 一行换了位置**：从 GAP 组挪到 COVERED 组、紧挨 `mission.remove`（矩阵由账本生成且逐行按序比对，留在 GAP 组里会出现一条 COVERED 行）；没保留 `followUp` 字段（COVERED 不带后续单，单号写在 `reason` 里）。两组注释里的条数改成实数——COVERED 那行注释原先写 17、实际 18 行，是既有的过期数字，现在写 19。
3. **测试多于合同的 3 条**：放弃出口 8 条（四种门状态各一条 + 没门 + 门过 + 墓碑 + 落空兜底），副驾过滤多 1 条。用例③特意先钉派发再钉抛错，是为了让变异①红在 `expect` 上而不是红在 `toolError` 的「应当抛错」。
4. `RequirementGateItem` 的注释改了（过滤后 `title` / `phase` 实际不会再是 null），类型没动，读这一段的调用方不受影响。
5. `docs/REQUIREMENT-GATE.md` 多加了一行「落地范围」；`docs/COMMAND-PARITY.md` 的「后续」是新开的章节（原文档没有这一节）。

## 写范围外、没动、留给父会话

- `docs/GAP-LEDGER.md:40` 逐字码那句仍只列四个码（`illegal-transition` / `dependencies-unmet` / `children-incomplete` / `decompose-rejected`），现在少了 `requirement-gate-not-passed`。不在写范围，未改（`git hash-object` = `b3af81309f1c0ff0cd0c591f7b8984e355ff92bc`）。最小改法：在那句末尾补 ` / requirement-gate-not-passed`。
- 回执 `note` 与文档都没有对「放弃后下游依赖放不放行」下结论（按合同）；core 的 `mission.cancel` 落终态时会走既有的解锁逻辑，这次没有专门验证，也没有写进任何对外文案。
- 真机（专用实例）上的实跑没做：本单只到单测与静态验收，MCP 端到端叫停一条门卡住的任务请父会话发版后验证。
