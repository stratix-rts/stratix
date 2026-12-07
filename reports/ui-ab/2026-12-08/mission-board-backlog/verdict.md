# mission_1796649463041_3 任务看板「待办（编组任务）」区 · A/B 证据 —— **待强模型看图，未裁决**

> 日期 2026-12-08 · A = master `91d6e94d`（游离检出 `stratix-ab-board-backlog-base`，vite 7741）· B = `autopilot/mission-board-backlog-final` @ `934573ec`（vite 7742；K1 `c448fc08` + K2 `6ccaefe0`←`aab44dac` + K3 `934573ec`←`1226aafc`，三片叠在 master `91d6e94d` 上）
> 数据：夹具 `ab-backlog-fixture.mjs`（7761）模板取自专用实例 7724 的**只读快照**（真实 63 条编组任务：52 pending + 2 running + 7 done + 2 cancelled；脚本 `/api/tasks*` 首读缓存回放保证 A/B 同一份结果信封；`command.forward` 只记账、不转发、不改状态）。场景 `real` / `empty` / `edge`（在真实数据外加 草稿 P0、被阻断 P0、超长标题 P0）。
> **状态：机器证据齐全、弱模型旁证见下；强视觉模型（MiniMax-M4）Token Plan 到顶（2056：03:43、04:26 两次探测；`view_image` 探针显示 MiniMax-VL-01 同池 2056、kimi/k3.1-pro 周上限 429），`vision-review-m4-*.md` 尚不存在。按 UI-AB-REVIEW.md 与 owner 指令（弱模型不评审设计、看图必须真看），强模型看图之前不合并。**

## 改了什么（三个切片，都走 Stratix 派单）

| 切片 | worker | 提交 | 内容 |
|---|---|---|---|
| K1 纯逻辑 | 验潮 `task_1796671558884_4` | `c448fc08` | `task-board-catalog.ts` 追加 `resolveMissionBacklog` / `missionBacklogSignature` / `MISSION_BACKLOG_COLLAPSE_AT`：作用域 = 当前副本（照 `buildMissionQueue` 的 `scopeOf`），排序复用 `compareMissionReadiness`，被阻断 = `resolveMissionDependencies` 未满足，在制已满时 rows 仍给全 |
| K2 界面 | 砌墨 `task_1796673059629_7` | `aab44dac` | `task-board.ts` 在四列之前画 `<details class="backlog">`：优先级 chip + 标题 + 状态说明 + 时间 + 「确认」「撤掉」两行式行；签名闸门；`backlog-*` 点击先于 `runAction` 分流；「确认」→ `mission.confirm(accept)`、「撤掉」→ `mission.remove`（**不是** `mission.cancel`） |
| K3 收口 | 验潮 `task_1796675517396_10` | `1226aafc` | `.backlog-rows { max-height: 240px; overflow: auto }` + 「展开全部（N）」移到盒下的 `.backlog-foot` + `.backlog-note:empty / .backlog-foot:empty { display: none }`（规则 17 → 19） |

## 机器事实（`ab-capture-backlog.json`，B 侧；A 侧无待办区）

| 场景 | 计数 | 画出的行 | 行盒 scrollH / clientH | 四列起点（板顶 +px） | 横向溢出 | 1400 / 640 / 2000 三档 ok |
|---|---|---|---|---|---|---|
| real 1400×900 | 52 | 10（前 3×P0 + 7×P1）+「展开全部（52）」 | 566 / 240 | **+411**（K2 版 +737；A +75） | 无（host 320/320、panel 318/318、行盒 292/292，行 284px 全在内容盒 [25,319] 内） | true / true / true |
| real 640×1200 | 52 | 10 | 566 / 240 | +411（看板高 764px，A 428px，K2 版 1090px） | 无 | 同上 |
| empty | 0 | 0（「没有待办的编组任务」） | 33 / 33 | +160（A +75） | 无 | 同上 |
| edge 1400×900 | 55 | 10 | 566 / 240 | +411 | 无 | 同上 |

- 行高 52px；最小字号 11px；P0 胶囊 `rgb(224,108,117)`（`--srf-danger`）、P1 `rgb(240,198,116)`（`--srf-warn`）、P2 / P3 muted；状态说明灰、被阻断琥珀。
- 320px 面板里标题列 148px（≈11 个汉字）全部省略号截断，`title` 带全文；640 宽下标题列 468px，10 行里 3 行截断。
- 展开全部后行数 = 计数（52 / 55），行盒 scrollH 2926 / 3094、clientH 240（盒内滚），foot 清空；收起标题行后四列起点 +127。
- 交互（夹具日志，real 与 edge 各一次）：点「确认」⇒ `{"type":"mission.confirm","missionId":"mission_1796653799586_19","decision":"accept"}`；点「撤掉」⇒ `{"type":"mission.remove","missionId":"mission_1796618059913_144"}`；全程 0 页面错误。
- edge：草稿行只有「撤掉」（状态「草稿 · 未指派」）；被阻断行 `data-blocked="true"`、状态「被阻断：缺 mission_25」；超长标题省略号、未撑高行。

## 父会话已做的复核

- 门禁：三片在各自 worker 分支 G2 四条全绿、0 越界；父会话在 node 23.11.1 复跑集成树：Jest 7 套 118 条、typecheck ×3、eslint（`task-board.ts` + `task-board-catalog.ts`）、`git diff --check` 全绿；**全量 jest 504 套通过 / 1 套 skipped（505），8254 条通过 / 19 skipped，0 失败**。
- 弱模型指标（`reports/weak-model/mission_board_backlog_k1.md` / `_k2.md` / `_k3.md`）：三片都是 OpenClaw / `newapi/glm-5.4` **首轮一次通过、返修 0 轮、越界 0 次、人工介入 0 次**；K1 变异 29/29 杀、K2 22 处（21 杀 + 1 等价变异）、K3 13/13 杀。
- **迭代依据是量出来的，不是猜的**：K2 落地后真实浏览器量到 10 行把四列推到 +737px（槽位 508px 高 ⇒ 四列整段在视口外），按 UI-LENSES 第 5 / 20 条与「只加面板不做隐藏」反模式追加 K3，降到 +411px（槽位内可见 97px 的四列顶部）。
- 探针脚本自带的坑已修：`ok` 汇总标志里误写 `panel.clientWidth`（字段实名 `clientW`）⇒ B 侧三档全报 false，逐项核对后确认横向其实零溢出。

## 弱模型旁证（glm-5.3-flash 经 new-api `/v1/messages` 直连，密钥只进进程内存；**不作裁决**）

- `vision-review-glm53flash-k2-precap.md`（K2 版待办区 2 倍图，限高之前）：无文字重叠 / 压线 / 裁切；P0 红粉、P1 琥珀、状态灰、被阻断琥珀；底部有「展开全部（N）」；标题行左侧有折叠小三角；无黑块残影。
- **最终版 8 张拼图的旁证未取得**：05:02 重试被 new-api 5 小时上限 429 拒绝（05:14:01 重置），记录在 `vision-review-glm53flash-final.log`；首轮 batch1 拿到的是空正文（thinking 占满 4000 token）。弱模型旁证因此只覆盖 K2 版；强模型裁决不受影响。

## UI-LENSES 25 条（父会话预判；最终以强模型看图为准）

| # | 镜头 | 判 |
|---|---|---|
| 1 | 本质体验 | 过 —— 待办可见让「指挥感」更强：知道排队的是什么、哪条最急 |
| 2 / 3 | 玩具 / 好奇与惊喜 | 不适用（无新增可玩件，无打断式反馈） |
| 4 | 可见进步与目标 | 过 —— 计数 + P0→P3 排序 + 状态，进步来自真实数据 |
| 5 | 心流 | 过（K3 后）—— 限高内滚 + 折叠，默认界面克制 |
| 6 | 控制感 | 过 —— 确认 / 撤掉 / 展开全部；能不能做由 core 裁决 |
| 7 | 有意义的选择 | 过 —— 确认哪条由人选，后果经下一份快照回显 |
| 8 | 诚实 | 过 —— 草稿 / 被阻断 / 在制已满三种状态如实；空态一句话；不编造 |
| 9–15 | 动机 / 成就 / 创造 / 拥有 / 社交 / 稀缺 / 未知 | 不适用（无奖励、无锁信息、无随机） |
| 16 | 反内卷 | 过 —— 不诱导造任务；「撤掉」可清理悬空任务 |
| 17 | 示能与意符 | **待强模型看图** —— 标题行折叠三角、「展开全部」按钮的可点感 |
| 18 | 反馈与映射 | **部分待看** —— 点「确认」「撤掉」无本地反馈，等下一份快照（已知，可后续加 pending 态） |
| 19 | 错误预防 | **待裁决** —— 被阻断行仍渲染「确认」（照 `mission-confirm.ts` 禁止事项 4：面板不在本地判能不能确认；core 拒绝并回 Notice） |
| 20 | 简约四策略 | 过 —— K3 把 10 行收进 240px 内滚 |
| 21 | 别让我思考 | **待强模型看图** —— 「待办（编组任务）」与四列角色任务的区分 |
| 22 | 瓶颈 | 过 —— 不提高并行度 |
| 23 | WIP 上限 | 过 —— 排队可见、在制已满说明可见 |
| 24 / 25 | 流动与反馈 / 边界与认知负荷 | 过 —— 写范围不重叠、独立 worktree |

## 已知限制（如实记）

- 四列起点 +411px（目标 ≤ +400px 差 11px）：1400×900 槽位内可见四列顶部 97px，看卡片仍要小幅滚动；640 宽下看板从 428px 涨到 764px（窄屏面板占位是既有 P2 问题 `mission_1796617749565_88`，本单未解决）。
- 空态仍比 A 多占 85px（空态文案行 + 标题行）。
- P2 / P3 chip 同为 muted，只靠文字区分。
- 盒内滚动条在 320px 面板里会吃一截宽度；展开后 52 行在盒内滚（设计如此）。
- 点「确认」「撤掉」到下一份快照之间没有本地 pending 态。

## 强模型看图时要回答的问题

见 `review-brief-m4-batch1.txt`（图 1–4：`AB-real-full-1400x900` / `AB-real-full-640x1200` / `AB-slot-real-1400x2000` / `AB-backlog-x2`）与 `review-brief-m4-batch2.txt`（图 5–8：`B-backlog-real-vs-edge-x2` / `AB-edge-full-1400x900` / `AB-slot-empty-1400x2000` / `AB-empty-full-1400x900`）。每批 ≤4 张、一次一图一答、brief 已写「直接看图作答」。

## 合并门（恢复后按此走）

① M4 最小探测确认额度 → ② 两批看图，原话存 `vision-review-m4-batch1.md` / `batch2.md` → ③ 更新本 verdict 为裁决（阻塞项先返修）→ ④ 转 ready、merge → ⑤ 无在途任务时 `scripts/stratix-autopilot-restart.sh <sha>` 重启专用服务 → ⑥ 真机探针 `release-verification/ab-live-probe-backlog.mjs`（已对 B 干跑：11/12，唯一失败项是干跑时夹具处于 edge 场景 55 条而线上快照 52 条的预期差）→ ⑦ 发版验收任务挂 `--mission-id mission_1796649463041_3` 关单。
