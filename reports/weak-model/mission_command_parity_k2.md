# mission_1796653799586_19 K2 —— 人工关单：HudCommand `mission.complete` + MCP 工具 `stratix_mission_complete`

> 角色：验潮（openclaw）。只在 Stratix 建好的 worktree 里干活；未 push / 开 PR / merge / rebase / amend。

## 一、执行事实

| 项 | 事实 |
|---|---|
| 执行时间（UTC） | 起 `2026-12-07T22:00:07Z` / 报告 `2026-12-07T22:17:02Z`（均为真实 `date -u +"%Y-%m-%dT%H:%M:%SZ"` 输出） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796680801787_13/worktree` |
| 分支 / 基线 | `autopilot/mission-command-parity-k2-complete`；基线 `fcc0d4e4`。开工时 `git rev-parse --short origin/master` = `fcc0d4e4`，`git log fcc0d4e4..origin/master` 为空 → **无漂移**；K1 提交 `a3241051` 在 `git log --oneline -3` 里 |
| 真实模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| 运行时 | `node -v` → `v23.11.1`；`npm -v` → `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`） |
| 返修轮数 | 0 |
| 一次通过率 | 待父会话复核 |
| 越界文件数 | 0（改 14 个文件 + 本报告 1 个新文件，全部在写范围内；`packages/task-engine/dist/` 由 typecheck 重建、gitignored） |
| 提交 | 一个 commit，message 含 `mission_1796653799586_19` 与 `K2` |

## 二、改了哪些文件（行号为提交前 `grep -n` 实取）

| 文件 | 改动 |
|---|---|
| `src/core/types.ts:1732–1739` | A：`mission.cancel` 之后插入 `mission.complete` 成员 + JSDoc（照抄） |
| `src/core/runtime.ts:761–765` | B：`case 'mission.complete'` → `mission.completeMission`（照抄） |
| `src/stratix-gateway/api/websocket/world-sync/protocol.ts:442` | C1：`HUD_COMMAND_TYPE_FLAGS` 加 `'mission.complete': true` |
| `src/hud/theme/demo-readonly.ts:16` | C2：`WRITE_COMMANDS` 加 `'mission.complete'` |
| `src/stratix-gateway/mcp/tools/mission.ts:1225–1329` | D：`missionCompleteTool`（`export const` 在 1232，派发在 1288；逐字照抄，紧跟 `missionCancelTool`） |
| `src/stratix-gateway/mcp/server.ts:21`、`:90` | E：import 与工具清单各加一行 |
| `src/stratix-gateway/mcp/__tests__/registry.test.ts:75` | F1：工具名清单加 `'stratix_mission_complete',`（紧跟 cancel） |
| `src/stratix-gateway/mcp/__tests__/transport.test.ts:98` | F1：同上 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts:278`、`:280` | F1b：用例名「27 件」→「28 件」，`registry.size` 27 → 28（合同指定，其余未动） |
| `src/stratix-gateway/mcp/__tests__/mission.test.ts:24`、`:1111–1206` | F2：import 加 `missionCompleteTool`；在 confirm/cancel 那个 describe 之后追加新 describe（3 条用例，照抄） |
| `src/core/__tests__/mission.test.ts:524–542` | F3：`mission.cancel 停掉在办任务` 之后追加一条用例（照抄） |
| `src/architecture/command-parity-ledger.ts:35` | G1：`mission.decompose` 之后登记 COVERED |
| `docs/COMMAND-PARITY.md:24`、`:45`、`:100–103` | G2：统计行改 18/16/13、共 47 条；矩阵 47 行由派单给的 `npx tsx` 命令重新生成后原样贴入；「双向都没有的命令」改写 |
| `docs/MCP-SPEC.md:3`、`:15`、`:1235–1284`、`:1341`、`:1393`、`:1419`、`:1533` | H：见第六节（有偏差） |

## 三、登记处

- 合同点名的两处：`protocol.ts:442`（`Record<HudCommand['type'], true>` 白名单）、`demo-readonly.ts:16`（`WRITE_COMMANDS`）。
- `npm run typecheck` / `typecheck:app` / `typecheck:tests` 三条全绿、`error TS` 0 条 → **没有别的「缺键」报错**，登记处齐了，没有动写范围外的文件。
- 动手前预检 `grep -rnE "Record<[A-Za-z]+\\['type'\\]|satisfies Record<" src --include=*.ts`：只命中 `protocol.ts`（写范围内）。
- 变异 M5 佐证这处登记真被 typecheck 钉着：删掉 `'mission.complete': true,` → `tsc --noEmit` 报 `TS2741: Property '"mission.complete"' is missing`。

## 四、验收命令（真实输出摘要；终轮 = 变异抽检与临时探针都清理之后，`22:15:42Z–22:16:27Z` 按派单顺序跑的）

动手前先留了基线：jest 25 套 / 406 条全绿，typecheck ×3 全绿。

1. `npx jest src/architecture src/core/__tests__/mission.test.ts src/stratix-gateway/mcp src/hud/theme/__tests__/demo-readonly.test.ts --runInBand` → **exit 0**
   `Test Suites: 25 passed, 25 total`；`Tests: 410 passed, 410 total`；`Time: 7 s`（比基线多 4 条 = MCP 3 条 + core 1 条，四条新用例在输出里逐条 ✓）
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` → **0 / 0 / 0**；三份日志 `error TS` 各 0 条
3. `npx eslint --max-warnings 0 <派单列的 7 个源码文件>` → **exit 0**，零输出
4. `git diff --check` → **exit 0**；暂存后在提交链里再跑 `git diff --cached --check`，非 0 则链中止（本 commit 存在即为 0）

施工中红过的验收命令：无（首轮即全绿）。没有跑全量 Jest（合同规定由父会话跑）。

## 五、变异抽检（改坏一处 → 跑对应用例 → 从备份恢复 → `cmp` 确认逐字节还原）

| # | 改坏什么 | 跑什么 | 结果 |
|---|---|---|---|
| M1（校准） | 工具派发改成 `mission.cancel` | MCP mission.test + src/architecture | **杀死**：2 套红、4 条红 |
| M2 | runtime 把 `completeMission` 换成 `cancelMission` | core mission.test + MCP mission.test | **杀死**：2 套红、4 条红 |
| M3b | 工具终态守门只拦 `cancelled`（`done` 放行） | MCP mission.test | **杀死**：1 条红（`mission_terminal` 那条） |
| M4 | 账本删掉 `mission.complete` 一行 | src/architecture | **杀死**：3 条红 |
| M5 | 协议白名单删键 | `npx tsc --noEmit` | **杀死**：TS2741 |
| M6 | 演示只读清单删掉 `mission.complete` | `npx jest src/hud/theme` | **存活**（97 条全绿）→ 没有用例钉住这处登记，见第八节 |

M3 第一次用 `false && …` 改，套件报 `Test suite failed to run` / `Tests: 0 total`，是编译失败、不算杀死，换成上面类型合法的改法重跑才算。存活 1 处，原因是用例缺口不是用例没咬住；没有为凑红改实现或用例。

另跑了一个临时探针（副本测试文件，跑完即删，`git status` 无未跟踪文件），补合同用例没覆盖的两条分支的真实输出：
- draft 相位关单 → `illegal_transition`，文案「…没能关单（仍是 draft 相位）：当前状态下这一步不可执行…」，相位仍 draft。
- 父任务带 2 个未完成子任务时关单 → `illegal_transition`，文案带 core 原话「聚合验收未过：还有 2 个子任务未完成（子A（mission_5）、子B（mission_6））」，父任务仍 running；两个子任务先后关成 done 后，父任务才关成 done（`previous_phase: running → phase: done`）。→ 「不存在绕过聚合门的完成通道」这句有实证。

## 六、偏差与自裁（留给父会话裁决）

1. **版本号 v1.15 → v1.16。** 合同写「在 v1.14 那一行上面加 `v1.15`」。实际表里 v1.15 已被「运行期 schema 门」（2026-12-05）占用，而且这张表是新版本在上。做法：记为 **v1.16**，加在表首（既有 v1.15 行上面）；文档头部 `Spec v1.15` → `Spec v1.16`（`MCP-SPEC.md:3`）。照合同字面做会出现两条 v1.15 且次序颠倒。另：合同说的「§5.3 变更日志表」实际在 **§5.5**「版本演进记录」（按合同给的行号 1481 附近定位的）。
2. **版本行补了第 4 格「兼容性」。** 合同给的行只有 3 格，而表是 4 列（版本 / 日期 / 变更 / 兼容性）。前三格逐字照合同，第 4 格照既有「新增工具」行的体例写（纯增量、27 → 28 件、排序位 9.1、不新增错误码、不新增状态机）。
3. **`MCP-SPEC.md` 多同步了三处**（合同 H 未列；`§4.2` 原文写「确需新动词时先在本节登记再用」，而 `complete` 不在受控词表里）：§3.4 写工具清单（`:1341`）、§4.2 已占用域 `mission` 清单（`:1393`）、§4.2「已登记的扩展动词」登记 `complete`（`:1419`）。不认可可以整段撤掉，不影响任何测试。
4. §2.22 标题写成「（v1.16 新增）」，照 §2.21「（v1.14 新增）」的体例；§2.22 的返回示例是我按工具实际返回形状写的（合同只规定 description / inputSchema / 映射 / 错误表 / 常规路径优先五项）。

## 七、发现但没动（不在合同条款内；「只按派单文本」，列给父会话定）

- `src/architecture/command-parity-ledger.ts:28` 注释写「COVERED（17）」，现在是 18 条。最小改法：`17` → `18`。合同写「其余条目一个字符不动」。
- 工具件数旧口径「二十七 / 27 件」：`src/stratix-gateway/mcp/server.ts:51`、`:65`、`:372`（注释）；`__tests__/registry.test.ts:57`（用例名）；`__tests__/transport.test.ts:81`（注释）；`__tests__/tool-contract.test.ts:91`、`__tests__/validation.test.ts:78`（用例名，**这两个文件不在写范围**）。都不是断言，测试全绿；合同只点名改 character-edit 的那一处。
- `docs/COMMAND-PARITY.md:24` 括号里「2026-12-08 master `c3924126` 实测」：47 条是本分支的数，`c3924126` 时是 46 条。合同只让改统计与「共 N 条」，这半句留着了。
- 既有工具（如 `stratix_mission_confirm` / `stratix_mission_cancel`）的 description 没有加指向 `stratix_mission_complete` 的引用（合同没要求改既有工具的 description）。

## 八、未验证项

- **界面目前发不出这条命令。** 本单只加了 `HudCommand` 与 MCP 工具；`src/hud/panels/**`、`src/hud/screens/**` 禁改，没有任何按钮 / 面板派发 `mission.complete`。也就是说「界面的关单出口」现在只有命令类型、没有入口；要真有按钮得另开单。
- 演示只读清单对 `mission.complete` 的拦截没有用例（M6 存活）。`src/hud/theme/__tests__/demo-readonly.test.ts` 不在写范围，合同也没要求。最小补法：照该文件「character.model.update 一律拦截」那条，加一条 `mission.complete` → 被拦。
- 聚合验收门拒绝、draft 拒绝两条分支只有上面的临时探针跑过，**没有落成用例**（合同的 describe 是照抄的，没让加）。最小补法：在 `mission.test.ts` 的新 describe 里各加一条 `it`。
- `confirmed` 相位没测（合同用例也没覆盖）：没找到能把任务停在 `confirmed` 的命令路径，探针没做。
- 没起真机、没经 MCP 传输层实际调用新工具（只跑了单测与 transport 的清单断言）；没跑全量 Jest。
- core 对「非 running」拒绝给的 Notice 原话是通用文案（draft 探针实测：「当前状态下这一步不可执行（可能已经确认过或已经收尾）」），对没开工的任务不贴切；pending 走同一个拒绝码，没单独取证。工具自己的前缀「仍是 X 相位」与 hint 是准的。core 在禁改范围，没动。

验收通过 —— 四条验收命令全绿，一个 commit，`git status --short` 为空。
