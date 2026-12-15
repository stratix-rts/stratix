# 血统重评 R5：续用 R4 分支收口（task_1797357273520_19 · 试锋/dsh）

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797357273520_19/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-lineage-reeval-r5
```

开工时 HEAD = d8bc1dab（= master tip，任务口径 base）。分支由 Stratix 预建。

## 续用链（不是从零实现）

```
9ab91204  R3：血统重评首次实现（mission_1797347877314_48，试锋）
   ↓ 变基
5daa10a3  R3 变基落 master 血统（R4 分支第一笔）
   ↓ 补口径
eeaad534  R4：补三处口径（mission_1797356576012_7，试墨）
   ① 结算门 tasks-not-settled（名下全部角色任务终态才可关单，判据单源 isTerminalTaskStatus）
   ② 审计落痕 onMaster / MissionLineageOnMaster（检查点写「任务 id ↔ commit」）
   ③ 读面回执键 lineage_reevaluation + 标记表写读对齐（血统重评自动关单/未能自动关单）
   ↓ WIP
1a028cf0  R4 WIP 快照（13 文件 +1806，树净；试墨死于 quota，非实现问题）
   ↓ 本单 R5
d8bc1dab+  当前分支 = R4 树 + 本单增量（快照交付，见下）
```

## 本单增量（R5 做了什么）

**通道为纯快照交付**：本 worktree 的 git 目录只读（`git rev-parse --git-dir` →
`/home/hotjp/Work/stratix/.git/worktrees/worktree6`，touch 探测「只读文件系统」），无法移动
HEAD / 写 index，`git merge --ff-only` 与 `git commit` 均不可行（也不被允许）。按快照语义改为：

1. **续接**：`git archive autopilot/mission-lineage-reeval-r4 | tar -x` 把 R4 三笔的树内容
   物化进工作区，`git status` 13 个改动文件与 R4 diff stat 逐一吻合（12 M + 1 报告 +
   reevaluation.ts + 两份测试 untracked，共 13 条）——R4 实现**逐字**落在当前 master tip 之上。
2. **查缺补漏（实现层零缺口，无增量代码改动）**——逐项核对结果：
   - **判定纯函数**（`src/core/mission/reevaluation.ts`）：判据表五门顺序（相位→血统检查点→
     结算→其它未过检查点→冷却→探针）齐整；结局码 13 个；空集口径、冷却 0 语义均有。
   - **读路径接线**：`types.ts` 窄口 `MissionLineageReevaluator = Pick<MissionManager,…>`；
     `context.ts` 可选注入（缺省即缺席，宿主行为逐字不变）；`tools/mission.ts` 读前触发
     （上限 8 条/次、炸了跳过不挡看板）+ 回执键 `lineage_reevaluation`（缺省无键）。
     独立 worker 入口 `stratix-mcp.ts` 的 `createCoreMcpHost()` 无参调用本就按「缺省即缺席」
     契约工作，无需补挂。
   - **审计落痕**：生产守门在 `src/app/services/task-service.ts:3265`
     （`setMissionDeliveryLineageGuard` → `evaluateMissionDeliveryLineage`），verdict 单源构造
     （唯一 `violations:` 非空构造点），`onMaster` 自动随单源带上；写侧四处留痕
     （`交付血统检查：` / `交付血统越线…` / `血统重评自动关单…` / `血统重评未能自动关单…`）
     与读侧标记表逐一比对吻合。
   - **测试覆盖**：core 19 例（判据表逐分支 + manager 五门逐支 + 审计断言
     「任务 task-1 的交付 commit abc1234」）+ gateway 10 例（真 core store + 真 manager + 真
     MCP 工具面：自动关单、三态不误关、防误关、无窄口逐字不变、结算门读面生效、审计落痕）。
   - **相位词表**：未新增取值（关单落点仍是 `done`，中间态仍是 `awaiting_review`）；
     结局码是码不是相位。禁改目录（src/hud、src/world、packages、src/app 非 services）零触碰。
3. **三门禁实测**（数字见下）。

> 关于「每 15 分钟至少 commit 一次」：与通道规则「不执行 git commit」冲突，且 git 目录只读，
> 按通道规则与物理事实两者一致处理：不 commit，改动全部留在工作区由 Stratix 收尾生成 WIP 快照。

## 门禁数字（实测）

| 门禁 | 命令 | 结果 |
|------|------|------|
| 1 | `npm run typecheck` | exit 0（task-engine dist 指纹 17 文件） |
| 2 | `npx jest src/core/mission --silent` | exit 0，**4 套件 48 过 / 0 挂**（3.7s） |
| 3 | `npx jest src/stratix-gateway --silent` | exit 0，**129 套件 1674 过 / 0 挂**（44.6s） |

均为逐条串行实测（jest 附加 `--maxWorkers=1`，遵守机器保护纪律），非引用旧数字。

## 交付口径核对（SPEC 逐条）

- 「编组名下全部任务终态且变更已进 master ⇒ 自动 done + 血统审计」：
  ③结算门 + ⑤探针 + `completeMission` 受控推进 + 检查点写 `任务 id ↔ commit` ✓
- 「证据不足 ⇒ 不关单，如实给中间态」：`still-off-master` / `probe-unknown` /
  `tasks-not-settled` / `throttled` 等码 + 回执键如实报中间态，相位不动、不新造相位 ✓

验收通过。
