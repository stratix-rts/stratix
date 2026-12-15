# failed 保留工作区的清理出路：discard 收 failed 终态 + 预检废弃跳过语义钉死

- 任务：task_1797320297060_32（观澜 · claude-code）
- SPEC：mission_1797318478801_108
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797320297060_32/worktree`
- 分支：`stratix/task_1797320297060_32`
- 日期：2026-12-15

## 0. 一句话

`stratix_task_discard_delivery` 现在收 **failed 终态**（前提：失败现场已落盘）——
失败交付的**保留工作区**不再没有清理出路；续 WIP 预检的废弃跳过语义经真机复现**确认是生效的**，
本单把「废弃 ⇒ 该工作区不再出现在 foreign 列表」钉成测试。

## 1. 证据 2 考据结论（停手条款的正面答复）

合同 §0 证据 2 说「已废弃交付的触点疑似仍被枚举」（assign 回执仍列 5 个文件为 foreign，
同时 `discardedSkipped: 1`）。**考据结论：废弃跳过是生效的；残留的 foreign 来自另一条
没被废弃的登记条目**（一条 failed 的保留工作区）—— 而那条 failed 交付当时**没有废弃出路**
（就是本单主诉）。

### 1.1 真机复现（真探针 + 真登记处 + 真 git + 真账本）

复现脚本（只读，不写任何东西）：`/tmp/evid2-repro/probe.ts`，用
`createWipTouchedFilesProbeNode` 对着**真** dataDir
`/home/hotjp/Work/stratix-autopilot-data` 与**真**仓库
`/home/hotjp/Work/stratix-autopilot` 探 base `e5be469f8155cfd4b8bf7b0bac7dc4338fba45f0`
（2026-12-15 15:22 那次续派用的基点）：

```
node_modules/.bin/tsx --tsconfig tsconfig.test.json /tmp/evid2-repro/probe.ts
```

输出（截取）：

```
ledger state = ok  discarded ids = [... , "task_1797318461179_25"]
=== WITH discard skip（真实账本）===
baseCommit = e5be469f8155cfd4b8bf7b0bac7dc4338fba45f0
discardedSkipped = 1
sources = [ "worktree:task_1797316977138_22",
            "worktree:task_1797320174505_29",
            "worktree-untracked:task_1797320174505_29",
            "worktree:task_1797316977083_18",
            "worktree:task_1797316977096_20" ]
touched = [ ... 没有 "reports/weak-model/battlefield-dispatch-f3-r2-20261215.md" ... ]
=== WITHOUT discard skip ===
touched = [ ... 有   "reports/weak-model/battlefield-dispatch-f3-r2-20261215.md" ... ]
```

要点：
- `sources` 里**没有** `worktree:task_1797318461179_25` —— 被废弃那条的工作区**根本没被枚举**；
- 不带跳过时才会出现它独有的那个文件（`battlefield-dispatch-f3-r2-20261215.md`）；
- `sources` 里**有** `worktree:task_1797316977138_22` —— 那条**failed、没被废弃**的保留工作区
  才是残留 foreign 的来源。

### 1.2 残留的 5 个文件逐个对上（写范围审计 + 真 git diff）

`git -C <worktree> diff --name-only --no-renames e5be469f81 --`（真跑）：

| 登记条目 | 状态 | 与 15:22 那单的 allowedPaths 之差 |
|---|---|---|
| task_1797318461179_25（**已废弃**） | completed | 被跳过 ⇒ 零贡献（`discardedSkipped: 1`） |
| task_1797316977138_22（**failed，未废弃**） | failed | `battlefield-dispatch-dialog.ts` / `battlefield-task-dialog.ts` / `dispatch-budget.ts` / `code-fx-production-wiring.test.ts` / `BattlefieldScene.ts` = **恰好 5 个** |
| task_1797316977083_18 | completed（他角色） | 角色过滤挡掉（不是同一个角色） |
| task_1797316977096_20 | active（他角色） | 角色过滤挡掉 |

那 5 个文件正是 task_1797320174505_29 的 `allowedPaths`
（`src/hud/__tests__/battlefield-dispatch-dialog.test.ts` /
`src/world/__tests__/interaction-matrix.test.ts` / `reports/weak-model`）之外的差集 ——
**逐字命中合同里点名的 `battlefield-dispatch-dialog.ts / dispatch-budget.ts / BattlefieldScene.ts 等`**。

结论：门禁口径与回执口径**一致**（同一个 `foreign` 数组既判门禁又进回执），
不存在「回执展示与实际门禁不一致」；跳过判据也无需改。

## 2. 改动（写范围 2 文件，都在合同白名单内）

### 2.1 `src/stratix-gateway/mcp/tools/governance.ts`（唯一改动文件）

1. **failed 收进废弃口**（`deliveryDiscardTool`）：
   - `envelope.status === 'failed'` ⇒ 进 `failureSceneOnDisk` 判「失败现场是否已落盘」；
   - 现场已落盘（`task-artifacts/<taskId>/` 下 `delivery.json` 或 `workspace.diff` 任一份在盘上）
     ⇒ 照常写同一份废弃账本（`by`/`at`/`reason` **与 completed 同构**，一个字段都不多）+ 一行审计；
   - 现场没落盘 ⇒ **仍拒**（`illegal_transition`），hint 指路「先落证」；
   - `running` / `queued` / `awaiting_approval` / `cancelled` ⇒ 逐字不变（还是「还没跑完」）。
2. **`failureSceneOnDisk` 辅助**：候选目录 = 信封自带的 `rescueDir` 优先，其次
   `<dataDir>/task-artifacts/<taskId>`（与 app 层 `task-workspace-reclaim-node` /
   `delivery-gate-service` 同一份落点规则）；只认**文件**（`stat().isFile()`）。
3. **回执**：failed 分支多带 `task_status: 'failed'`（completed 的回执形状逐字不变 ——
   该键只在 failed 分支出现）。`verdict` 对 failed 恒为 `unknown`（血统判定门槛只认
   completed —— failed 交付没有「并没并回」可言，如实说判不了，不猜）。
4. **工具 description** 同步改口径（failed 也收 / 现场前提 / 错误码语义）。

### 2.2 `src/stratix-gateway/mcp/tools/__tests__/failed-delivery-discard.test.ts`（新增）

四钉 + 一条边界：

| 钉 | 用例 | 断言要点 |
|---|---|---|
| ① | failed + 现场已落盘 | `status=discarded` / `changed=true` / `verdict=unknown` / `task_status=failed`；账本键**恰好** `at,by,reason,task_id`（与 completed 同构）；审计一行 `outcome=discarded` |
| ② | failed 无现场 | `illegal_transition` + message 含「失败现场」+ hint 含「先落证」「task-artifacts」；账本与审计**一个文件都不落** |
| ③ | failed→discard 后同角色续派 | 废弃前被 `wip_touched_outside_allowed` 拒（foreign=死交付的文件）；废弃后**放行**，`wipPreflight.foreign=[]`、`touchedCount=0`、`discardedSkipped=1` |
| ④ | 已废弃交付的工作区不再出现在 foreign 列表 | 两条同 base 同角色条目：废弃后越界清单里**只剩活着的那些**，死交付的文件一个都不在（钉证据 2 的语义） |
| 边界 | running / queued / cancelled | 仍 `illegal_transition` + 「还没跑完」，账本不落 |

**变异校验**（把实现改回旧行为重跑）：①②③④ 四条**全部转红**、边界那条仍绿 ——
四钉真的钉住了新语义，不是摆设。恢复实现后 5/5 绿。

## 3. 没动的东西（边界逐条自证）

- `src/stratix-gateway/mcp/tools/task.ts`（预检段）**一字未改** —— 废弃跳过走既有
  `readDiscardedTaskIds` 通路即可覆盖 failed（账本键 = task_id = 登记处 taskId）；
  考据证明该通路本来就生效（§1.1），无须改判据。
- `src/core/**` 零改动（G2 / `auditTaskWriteScope` 语义零改动；`delivery-lineage.ts` 的
  判定资格门槛也没动 —— failed 落在门外 ⇒ verdict=unknown）。
- 错误码目录零新增（`invalid_arguments` / `task_not_found` / `illegal_transition` /
  `driver_not_active` / `internal_error` 全在原位）。
- `allowForeign` 豁免语义未动（只豁免本预检，G2 事后审计照旧）。
- 既有测试断言零改动零删除（只新增本文件）。
- MCP-SPEC 工具矩阵零改动（没加工具、没改注册序）。

## 4. 门禁（自跑，输出见交付消息）

- `npm run -s typecheck` ⇒ 0；`npm run -s typecheck:tests` ⇒ 0
- SPEC 三条验收命令 ⇒ 全绿（57 / 14 / 全量）
- `eslint --cache src/stratix-gateway/mcp/tools/governance.ts` ⇒ 0 告警
- 全量 jest ⇒ **807 套件 / 12624 通过 / 0 失败**（19 skip 既有），133.4s

## 5. 已知限制（如实报）

1. **failed 废弃的条目不出现在 `stratix_unmerged_deliveries`** —— 那份清单只扫已完成
   交付（`view: 'done'`），failed 交付本来就不在里面。查废弃事实看
   `<dataDir>/delivery-discards.json` / `delivery-discards-audit.jsonl`（回执也带
   `task_status=failed` 提示这件事）。**本单没有改这份清单的窗口语义**（改它会动
   completed 路径的既有行为，超出合同边界）。
2. **`cancelled` 终态仍不可废弃** —— 合同只点名 failed；本单按最小变更处理，
   cancelled 维持「还没跑完」的逐字拒收。
3. **`docs/MCP-SPEC.md` §2.62 未同步** —— 工具语义变了（failed 也收 + 现场前提），
   但 `docs/**` 不在本单的允许写范围里，**需另立一单补文档**（矩阵与注册序没变，
   故不违反现有门禁）。
4. **失败现场的落点规则抄了一份在工具层** —— 与 app 层
   （`task-workspace-reclaim-node` / `delivery-gate-service`）规则相同，但**不是同一份代码**；
   候选目录优先听信封自带的 `rescueDir`（登记处记了别的位置时以它为准），兜底才用
   `<dataDir>/task-artifacts/<taskId>`。
