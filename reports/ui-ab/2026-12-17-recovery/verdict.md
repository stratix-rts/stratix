# A/B 裁决 —— 看板 M1 后半刀一：异常卡恢复动作（task_1797450530609_11 · 织云 · 2026-12-17）

> 依据：`docs/UI-AB-REVIEW.md` §2 协议（两版同源 / 同数据同视角 / 逐屏截图 / 左右拼图 / agent 裁决 /
> 记录落地）与 §3 红线（不许为了好看牺牲诚实、不许只截好看的屏、不许换数据让 B 显得更好、评审要真的看图）。
> 上游产品口径：`docs/PRODUCT-task-cards.md` §4（异常阻断列必须给原因与恢复入口；可执行动作只有
> 取消=queued / 重派 / 查看现场 / 去审批）与 §6.4（现场与恢复：现场目录、重派按钮、去审批按钮）。
>
> ⚠️ 说明：协议与产品口径两份文档**当前不在 master**（分别在 `docs/product-atlas` 分支与提交 2436f414），
> 本单按派单给出的章节原文执行，引用见 `reports/weak-model/task_1797450530609_11.md` §1。

---

## 1. 两版是什么（只换代码版本）

| | 前（A · 基线） | 后（B · 候选） |
|---|---|---|
| 代码 | `baseline/task-board.ts` + `baseline/task-board-catalog.ts` = `git show HEAD:src/hud/panels/task-board{,-catalog}.ts` 的**副本** | 仓内当前实现 `src/hud/panels/task-board.ts` + `src/hud/panels/task-board-catalog.ts` |
| 差异 | **只有 import 路径**（相对路径改成仓根相对） | ① 异常卡正面/详情给「原因」；② cancelled 卡也给重派；③ 重派载荷回落信封 `goalPrompt`；④ 一个恢复动作都没有时如实说明 |

副本与基线的逐字差异（`diff <(git show HEAD:src/hud/panels/task-board.ts) baseline/task-board.ts`）
**只有 import 的路径**（`'../../app/services/task-result'` 等改成 `'../../../../src/app/...'` 等），
没有第二处改动 —— 基线不是手抄的。**两份文件都拷了**（上一刀的基线只拷了 `task-board.ts`，
目录 `task-board-catalog` 用的还是当前仓内那份；本刀改到了目录，所以基线必须连目录一起拷，
否则 A 侧会带上候选的原因投影，比的就不是版本差异而是混血）。

- 取证页：`evidence.html` + `evidence.ts`（`?variant=before|after`）
- dev server：`vite.ab.mjs`（端口 7733；`@stratix-rts/task-engine` 别名指向**本 worktree** 的
  `packages/task-engine/src/index.ts` —— node_modules 里那条软链指向另一份检出，在仓外会被 fs.allow 拒）
- 截图脚本：`capture.mjs`（系统 chromium `/usr/bin/chromium`；playwright 自带浏览器本机没下载）
- 拼图：`ab-stitch-cjk.py`（显式指定 Noto Sans CJK —— ImageMagick 默认字体渲染中文是空白方块）

## 2. 同数据 / 同视口 / 同交互路径

- **同视口**：1440×900，deviceScaleFactor=1，两轮完全一致；取证页把看板容器钉在 **360px**
  （真机里它是 ~320px 的窄面板，不钉窄就测不出「原因行会不会把卡面撑破」）。
- **同夹具**：**同一个** `evidence.ts` 里的假看板读口与假世界状态（6 条任务信封 + 3 个 Agent +
  2 个副本），两版读的是同一份。取证页**不连后端**。
- **同交互路径**：两版都做「加载看板 → 把四列都展开」（否则只有「进行中」列是开的，比的就是折叠态）；
  后版与前版做**完全相同**的三步展开：failed 卡 → 降级态卡 → cancelled 卡。

## 3. 逐屏截图与拼图

| 文件 | 内容 |
|---|---|
| `ab-recovery-entry.png` | **入口对比**（异常阻断列整列）：A = 四张卡正面只有状态胶囊（`依赖阻断` / `已失败 · verification_failed` / `已取消 · cancelled`）；B = 每张异常卡正面多一行人话原因（`原因: 被 t_failed_neo_alpha 挡住` / `原因: 执行超时: 120s 无任何输出…` / `原因: CLI 异常退出: exit 1`） |
| `ab-recovery-detail.png` | **异常卡详情对比**（failed 卡展开）：A = 事实 / 标识 / 需求全文 / Diff / …，**没有原因段**；B = 事实与标识之间多一段「原因」 |
| `ab-recovery-degraded.png` | **降级态对比**（既无副本现场又无原始指令的 failed 卡）：A = 只说「原始指令不在当前快照，未提供不安全的重派按钮」；B = 给出原因 + 一句「这条异常卡没有可用的恢复动作（缺: 副本现场、原始指令）」 |
| `ab-recovery-cancelled.png` | **cancelled 卡详情对比**：A = 只有「查看现场」；B = 多出「重派」，并如实写「信封里没有记录原因」 |
| 单张原图 | `before-*.png` / `after-*.png`（8 张） |

取证脚本顺带把两版各自声称的事实读出来写进日志（不靠肉眼猜）：

```
before: frontReason=null  hasReasonSection=false  cancelledHasReassign=false  degradedNoRecovery=null
after : frontReason=原因: 执行超时: 120s 无任何输出…  hasReasonSection=true  cancelledHasReassign=true
        degradedNoRecovery=这条异常卡没有可用的恢复动作（缺: 副本现场、原始指令）
```

## 4. 裁决

**后版（B）胜出，且没有踩红线。**

理由：

1. **多了一条真能力，不是多了一块装饰**：基线里「异常卡为什么坏」这件事在界面上**根本不存在** ——
   正面只有机器码（`verification_failed`），详情里也没有原因段；后版把后端**已经给出来**的死因
   （信封 `reason`，后端 Node 投影恒带）显示成人话，并把「被谁挡住」写进正面。
   这不是新造状态，是把既有信封事实**投影出来**（铁律：卡片每个字段都能从后端已有数据推出）。
2. **恢复入口补齐且不越界**：
   - `cancelled` 卡在异常阻断列里，基线一个恢复动作都没有（只有查看现场）—— 后版给了「重派」
     （派既有 `task.assign`，与 `failed` 卡同一条路）；
   - `failed` 卡的重派**载荷**从「只认 WorldState 快照」改成「快照 → 信封 `goalPrompt`」——
     基线里任务一旦超出有界快照就再也重派不了，而同屏的「需求全文」却明明写着这条指令
     （自相矛盾）；后版派出去的指令与详情里显示的那句**逐字一致**；
   - 动作词表没变：取消只给 queued、去审批只给 awaiting_approval、查看现场随副本归属 ——
     没有新增第五个动作，也没有拖拽改状态。
3. **诚实性没有被牺牲**：
   - `cancelled` 卡后端**不投影死因**（只给 failed 投影）⇒ 详情如实写「信封里没有记录原因」，
     不拿「已取消」冒充原因；
   - 真的一个恢复动作都没有时（无副本现场 + 无原始指令）写明「没有可用的恢复动作（缺: 副本现场、原始指令）」，
     不让空行动区看起来像「有入口但没画出来」；
   - 机器失败码仍在状态胶囊里（`已失败 · verification_failed`）—— 给了人话没把码丢了。
4. **红线逐条自查**：
   - 「不许为了好看牺牲诚实」—— 通过：字段缺失写「未记录原因 / 未记录」，不编死因、不编项目名；
   - 「不许只截好看的屏」—— 覆盖**降级态**（`ab-recovery-degraded.png`）、**长文本**
     （一条刻意写很长的失败死因，324px 窄面板里换行三行且不撑破卡面）、
     **边界取值**（cancelled 没有死因、无副本归属、依赖阻断）；
   - 「不许换数据让 B 显得更好」—— 通过：夹具是同一个文件里的同一份数据，两版同源；
   - 「评审要真的看图」—— 本裁决的四张拼图都是**实际渲染截图**（不是代码推断），已逐张看过。

## 5. 偏差全写明（不藏）

1. **取证页不是真机**：用仓库真实组件 + 假夹具（不连网关、不起战场）。
   ⇒ 界面**布局与渲染路径**是真的；**数据**是夹具。真实链路由 `src/hud/__tests__/task-board-recovery.test.ts`
   的 11 条守卫覆盖（含命令派发与载荷逐字比对）。
2. **基线副本放在 `reports/` 下**：所以 import 路径必须改，这是**唯一**的偏差，已在 §1 逐字列出，
   可用 `diff` 复核。
3. **A 侧没有对应屏的两处**：基线没有「原因」这件事 ⇒ A 侧详情里根本没有原因段可比；
   A 侧的 cancelled 卡也没有重派按钮可比。这两处是「新增能力」的性质，不是「改坏了别处」——
   同屏可比的部分（异常阻断列整列、两张卡的详情排版、行动区）在每张拼图里都齐。
4. **降级态是夹具造出来的**：真机上「既无副本现场又无原始指令」的失败任务确实存在
   （`instanceId` 可空、快照有界），但夹具是手工摆的，不是从真机库里捞的。
5. **`cancelled` 的重派口径与角色屏不一致**：看板按 §4 给 `cancelled` 卡重派入口；
   角色屏的队列投影（`src/hud/panels/agent-catalog.ts`）仍是 `failed` 才给重派 ——
   那是另一块面板、不在本单范围，本单**没有**动它（越界即改）。这一处口径差异**如实记在此处**，
   留待后续统一。

## 6. 与红线之外的补充（诚实边界）

- 本轮**没有**在真机上点过重派 / 查看现场（真机 A/B 成本见 §5.1）；这些动作的**命令契约**由守卫覆盖：
  重派派 `task.assign`（characterId + 原始需求全文，逐字断言），查看现场派 `project.enter`，
  取消派 `task.cancel`，去审批派 `unit.select` —— 全是既有 `HudCommand`，本单**没有新造命令**。
- 原因与重派载荷都是**纯投影**：`resolveTaskBoard` 不改信封（守卫里逐字节比对 JSON），
  面板不改本地相位（守卫里比对点击前后的 `results`）。
- 原因行不是浮层，不新增 overlay 档位（`layer-tokens.ts` 的 `OVERLAY_REGISTRY` 未动）。
