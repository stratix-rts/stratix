# 2026-12-13 车道合同审计与 R2 波次复盘（15:52 三连败 → 16:29 换版全收口）

## 事件链

- 15:52 三车道 task_1797148216692_11（对账 R2）/ task_1797148220315_13（空白检查 R2）/ task_1797148263427_15（manifest R2）全部 `write_scope_violation`。审计确认拦截为真：worker 确实写了合同外文件；根因是**父会话合同漏列**（对账/空白检查两单 SPEC 接线集成点漏列，manifest 单是 brief 交付要求写 `reports/weak-model/` 报告而 allowedPaths 漏列）。
- 三条编组任务连带 cancelled；16:01 建 R2×3 + 缺口单，16:22–16:29 R2 全部交付。
- 16:29 换版 master 58c96222（61dce70b manifest / 45df48a9 对账 / 58c96222 rescue-f 三连合并，合并态全量 jest 11673/0、typecheck 绿，父会话亲跑）。

## 弱模型指标（按 docs/WEAK-MODEL-EVAL.md 口径）

| 车道 | worker | 自报模型 | 轮次 | 结果 | 越界 | 归因 |
|---|---|---|---|---|---|---|
| 对账 R1→R2 | 垒青 | kimi（R1）/ R2 一次过 | R2 首轮过 | 231+51 测全绿 | 0 | R1 败因=合同漏列 instance-loader-node.ts 等 |
| 空白检查 R1→R2→R3（在途） | 衡镜 | R1 kimi / R2 一次过实现本体 | R2 实现过、验证败 | 耦合扫批次 4 存量用例裸断言红 | 0 | R2 败因=验证批次含未跟改的存量用例（父会话 SPEC 未点名） |
| manifest R1→R2 | 绘岚 | R1 / R2 一次过 | R2 首轮过 | 45 测全绿 | 1（照 brief 写报告） | R1 败因=合同漏列 reports/weak-model/ |
| rescue-f | 垒青 | 一次过 | 首轮过 | 50/50 回归 | 0 | — |

- 一次通过率：R2 波次 3 单交付本体全部首轮合格；15:52 三连败 0/3 通过，**主因均为父会话合同/SPEC 缺陷，非模型能力**（manifest 单 worker 照 brief 行事反被判越界）。
- 越界次数：3（R1），其中 1 次为照令行事；R2 波次 0。
- 缺口单 mission_1797150750131_5（deliverables↔写范围一致性预检）在途，完工后此类冤案在派单口拦截。

## 父会话流程教训（本轮新增）

1. **换版窗口纪律**：16:29 重启时误把两单（task_1797150485635_32 / task_1797150527982_34）派在重启前 1 分钟，开机对账按新逻辑如实判死（死因=session 缺，worker 进程随服务死）。两条编组连带 cancelled 后重派（mission_1797150734456_1 / mission_1797150750131_5）。规则固化：**push → 重启 → 验证服务 → 再派单**，重启窗口内零派单。
2. **探针设计**：rescue-f 验收探针要求 worker 零提交以触发现场保存路径——零改动门禁如实判失败（设计正确），但探针目的（-f 收编 ignored 路径）已经由快照 65a92371 真机实证（`reports/weak-model/probe-task_1797150794009_9.log` 被 -f 收进 WIP 提交，旧代码此处 fatal）。后续探针要么让 worker 提交、要么 `--allow-empty-delivery`，勿再制造设计性失败。
3. **关单路径**：挂 mission_id 的任务 completed 只把编组任务带到 awaiting_review（running→收尾不自动 done）；父会话复核后需显式 `stratix_mission_complete`。failed 任务带检查点保持 running，关单需补一条完成的验收任务再 complete（mission_1797147499839_20 实证路径）。

## 真机验收证据（58c96222）

- claude-code 通道：探针 task_1797150768829_5 completed（凭据预检放行；自报 MiniMax-M3.1-Flash，ANTHROPIC_MODEL 承载）→ mission_1797149270600_29 done。
- 对账分流：治理文档 §9.6 补行（stratix-docs 4da4dc54）+ 探针 task_1797150784361_7 completed → mission_1797149277367_32 done。
- 现场保存 -f：快照实证（上表）→ mission_1797147499839_20 done。
- dsh 通道：agent=dsh 受理并执行（自报 glm-5.3-flash），通道健康。
