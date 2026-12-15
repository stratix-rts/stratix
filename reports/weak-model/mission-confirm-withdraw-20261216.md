# 确认撤回 confirmed → pending（task_1797370444751_1）· 实现报告

## 现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797370444751_1/worktree
$ git branch --show-current
stratix/task_1797370444751_1
```

只快照交付：未 commit、未 push/merge、未动主检出、未生成 bundle/HANDOFF。

## 改动清单

**engine 层（相位机）**
- `packages/task-engine/src/mission-machine.ts`：`MissionAction` 新增 `withdraw-confirm`；`applyMissionAction` 新增迁移边 —— 仅 `confirmed` → `pending`，其余相位 `illegal-transition`。不新增相位取值、不删既有边。

**core 层（manager 守门 + 接线）**
- `src/core/types.ts`：`HudCommand` 新增 `mission.withdraw-confirm`（带 missionId）。
- `src/core/mission/manager.ts`：新增 `withdrawMissionConfirmation(missionId)` —— 不存在 → 静默 `reportRejection('mission.withdraw-confirm','not-found')`；非 confirmed → `illegal-transition` + warn Notice + null；名下有未结算挂载（`findUnsettledMissionTasks`，判据单源 `isTerminalTaskStatus`）→ warn Notice（清单 `id（status）`）+ 新拒绝码 `withdraw-mount-not-settled` + null；通过 → 派 `mission.withdraw-confirm` + 成功后检查点「已撤回确认（confirmed → pending，可再次确认）」。`MissionRejectionCode` 词表补一码，`rejectionText` 穷举补 case。
- `src/core/runtime.ts`：`case 'mission.withdraw-confirm'` → `mission.withdrawMissionConfirmation(command.missionId)`。

**门面（协议面 + MCP 工具）**
- `src/stratix-gateway/api/websocket/world-sync/protocol.ts`：`HUD_COMMAND_TYPE_FLAGS` 补 `mission.withdraw-confirm`。
- `src/hud/theme/demo-readonly.ts`：`WRITE_COMMANDS` 补同命令。
- `src/stratix-gateway/mcp/tools/mission.ts`：新增 `stratix_mission_withdraw`（域 mission、动词 withdraw、排序位 8.5、readOnly false、errors 五码），插在 halt 之前；handler 照 halt 纪律：存在性 → 终态 → **撤回前挂载快照** → 派命令 → 回读核对。
- `src/stratix-gateway/mcp/server.ts`：注册插在 confirm 之后 cancel 之前（注释 §2.71）。

**测试钉（新增两件 + 既有四件件数/清单钉 + 账本）**
- `src/core/mission/__tests__/mission-withdraw.test.ts`（新）：6 例 —— 零挂载撤回可逆 / running 挂载挡门（withdraw-mount-not-settled、相位原样）/ queued+awaiting_approval 挡门 / 全终态放行 / running 相位拒（illegal-transition）/ 不存在静默 not-found。
- `src/stratix-gateway/mcp/__tests__/mission-withdraw.test.ts`（新）：10 例 —— 成功回执（withdrawn/previous_phase/mounted_tasks/poll/单位占用不释放）/ running 挂载拒（details.mounted_tasks、相位原样）/ queued 挡门 + 全终态放行 / 撤回后 confirm 工具真链路再开工（→ running）/ pending 拒 / 终态 mission_terminal / not_found / 重复撤回拒 / cancel 旧语义未动 / 无运行时接管拒。
- `packages/task-engine/tests/mission-machine.test.ts`：追加 3 例 —— confirmed→pending 迁移 / 其余六相位全拒（边表穷举）/ 可逆往返。
- `registry.test.ts`：七十四件 + withdraw 位次钉住；`transport.test.ts`：清单位次插 withdraw；`bearer-auth.test.ts`：两处 `toBe(74)`；`character-edit.test.ts`：`toBe(74)`；`command-parity-ledger.ts`：`mission.withdraw-confirm` → COVERED。

**文档**
- `docs/MCP-SPEC.md`：Spec v1.67→v1.68；矩阵整块用文档内命令重新生成（74 行，withdraw 位次 29、排序位 8.5、写）；两处件数 73→74；新增 §2.71 登记段（description 四段式 / inputSchema / 返回示例 / 映射与两层守门分工 / 与撤掉、叫停的三动作分工表）；§4.2 mission 域清单补 `_withdraw`、`withdraw` 动词登记（含与 cancel/halt 的对比理由）；§3.4 写工具清单 + 命令映射表补行；§5.5 追加 v1.68 行。
- `docs/COMMAND-PARITY.md`：统计行 COVERED 26→27（共 50 条）+ 矩阵补 `mission.withdraw-confirm` 行。

## 设计取舍

1. **两层守门分工**：相位机（engine）只管「这条迁移边在不在」—— 只认 confirmed，其余相位 `illegal-transition`；「名下有没有未结算挂载」在 manager 层（相位机不知道 tasks）。MCP 工具不复刻任何一层，只发命令 + 回读核对。
2. **新拒绝码 `withdraw-mount-not-settled` 与 `illegal-transition` 的分工**：相位不对 = `illegal-transition`（既有码够用）；「有活儿在手」是另一档可自解释的事实，单开一码让调用方一眼知道「先收尾挂载任务，别重试同参」。core 内部码，MCP 错误面不新增码（映射 `illegal_transition`，details 报清单）。
3. **回读核对比对前后相位**：修掉了初版「只看 after 是否 pending」的假成功漏洞 —— 输入停在 pending 时 core 拒绝后相位仍是 pending，只看 after 会把拒绝误报成撤回成功（测试「重复撤回」正是钉这条）。
4. **回执挂载快照取自撤回前**：回执报「撤回那一刻」名下有什么，而不是撤回之后的空表（后者会掩盖「曾有什么在跑」）。
5. **可逆性**：撤回不进终态、不留墓碑、不释放单位占用 —— 与 halt（终态墓碑）、cancel（从名册消失）的语义分野是本工具存在的理由（§2.71 分工表）。
6. **挂载判据单源**：`findUnsettledMissionTasks`（`isTerminalTaskStatus`）—— completed/failed/cancelled 不挡门；不另写第二份判据。

## 验证

- `npm run typecheck`：0 错。
- 新增 + 受影响 jest（`--maxWorkers=1`）：11 套件 149/149 绿（两件新测试、mission-halt、transport、bearer-auth、character-edit、core/mission 五件、engine mission-machine）。
- `npx jest src/architecture --maxWorkers=1`：34/34 绿（command-parity 账实 + COMMAND-PARITY.md 矩阵逐行）。
- `npx jest src/stratix-gateway/mcp/__tests__/registry.test.ts --maxWorkers=1`：22/22 绿（SPEC 矩阵逐行一致）。

## 偏差与如实记录

1. **「governance.ts 302 行」实际路径**是 `src/stratix-gateway/mcp/tools/governance.ts`（核心纪律摘要写在 core/mission/manager.ts 侧时引用过该行数），不在 core。
2. **character-edit.test.ts 的「69 件」是历史遗留旧文案**：`it` 标题写 69 件而断言本为 `toBe(73)` —— 本次一并把标题改为「七十四件」并断言 `toBe(74)`，文案与断言不再打架。
3. **目录条目只到 §2.57 的既有惯例**：MCP-SPEC 目录（§2 链接清单）自 v1.48 起就停在 §2.57（v1.53–v1.65 新增的 §2.58–§2.70 都没进目录），本次按文档自身惯例**未追加** §2.71 目录链接。
4. **`src/hud/wip.ts` L224 提示句**：写面出口清单语境下现在多一条 withdraw 出口，该句不在本单写范围内，**未改**（如需把 withdraw 列进提示句，归后续单）。
5. **engine 测试为追加非新建**：相位机 withdraw 分支的边表穷举追加进既有 `mission-machine.test.ts`（该文件已有全链测试与夹具），未另开新文件。

## 工单要求核对

- 只按任务原文做事，未 commit、未 push/merge。
- CPU 纪律：全部 jest `--maxWorkers=1`，typecheck 单进程串行，无并行 CPU 密集任务。
- 报告落 `reports/weak-model/mission-confirm-withdraw-20261216.md`。

## steer 指令

截至本报告落盘，**未收到过任何 steer 指令**。
