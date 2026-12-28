# 2026-12-28 晚班指标（父会话轮 19:00–20:15）

- task_1798451254892_12 千问车道 R3 返修（试锋/dsh，自报上游 glm）：一轮过。父验 typecheck 0 + 定向 115 套件 1823 用例 + 全量(带 STRATIX_WORLD_PATH) 898 套件 12693 用例 0 失败；合并 73f341a0（mission_1798451245106_18 done）。
- task_1798450459820_7 留痕钉 R1（试锋/dsh）：steer 收敛后 22min 交付 8a4178db；父复核实钉有效但时差钉断言悬摆（两次 Date.now 同毫秒 ⇒ 全量并发 2 跑 1 挂）→ 触发 R2。
- task_1798456908341_1 留痕钉 R2 返修（试锋/dsh）：worker 修法正确（判据锚定格会话 lastEventAt + 泵侧 markWorkspaceProgress 显式直填 +200s），但合同缺陷＝SPEC 要求全量 jest（静默约 6 分钟）> idle 300s ⇒ 19:34 被判死（state=error），修复由 WIP 快照 0191b742 收割；父补门禁：单套件 3/3×2、typecheck 0、全量 899 套件 12681 用例×2 轮 0 失败、变异抽检（②级返值改坏 2/3 红）⇒ 合并 408bad72（mission_1798456835075_1 经发版验收小单关单 done）。**教训**：派单合同里长静默验证命令时长必须 < idle 超时（本轮起全量门禁任务 idle 提到 900s）；一过性 idle 判死不算模型缺陷，一次通过率记 0/1 但归因合同。
- task_1798456989739_3 S3 T1（执矩/CC）：19:23 上游 429「Token Plan 用量上限」4 秒死零产出（车道级限额，非任务问题）→ 按熔断优先级改道照野（newapi/glm-5.4）task_1798458602204_9 重派；发现合同漏列 src/stratix-gateway/index.ts（域工具注册接线面），steer 补授权扩域闭环。
- 现行 idle 超时纪律：实现类 300s 起步；SPEC 含全量 jest 的任务 900s。

## 2026-12-28 深夜追加（S3 T1 续作收割 + 5.1 升级）

- S3 T1 task_1798458602204_9（照野/openclaw 通道，自报 glm-5.4）：上轮 run 现场消失中断、留 16 文件实现件零测试零战报；21:04 网关复活重启 worker（裸复活，无 WIP 快照——缺口已立 mission_1798464361877_1 改派重跑原 task_1798370188483_4 交付 ca4e701d），复活 worker 续作一轮交付 fdef6f86：接线测试 30 用例（真 core/真 SQLite/真 HTTP 路由）+ task-engine reopen 9 用例 + MCP-SPEC 矩阵重生成；自验变异抽检 11/11 KILLED。父门禁 typecheck 0 + task-engine 637 + mcp 1748 + 全量 902 套件 12754 用例 0 失败 272s → merge 65540434 push。
- 计口径：S3 T1 记「续作一轮过（含复活续跑）」，返修轮数 0；越界 0（20 文件全在 allowed_paths，父程序化核对）。
- 观测假象教训：run_receipt 38min 无更新 + ask_progress 报「无执行现场」时 worker 实际活着（后段 21:04 复活后跑门禁自证）——「无事件更新≠worker 死」，判死前先 ps 查 worker 进程树。另：活动锚不在长命令结束时刻刷新的盲区已立单（mission_1798461747508_11，与在途文件域重叠暂缓派）。
- 5.1 升级：在途清零窗口兑现——stratix-autopilot.service 重启至 65540434（start:verified 校验链⑥项全过，7724 监听），真机验证用 task_1798464423480_3（发版验收单，试锋/dsh）实跑核验 S3 T1 交付面。
