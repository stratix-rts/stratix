# MCP 表面 v2 盲测考题集（3 题）+ 参考答案 + 评分标准

> 受测者只见 A 版文档（mcp-surface-v2-exam-doc-A.md），禁止参考任何代码/仓库/旧接口知识。
> 每题要求：写出**完整操作序列**——每步一行 `工具名 参数JSON`（一次调用一行）。
> 答完附加「摩擦笔记」：文档哪里不确定/卡住/会怎么改。

---

## Q1 派单全流程（权重 40%）

场景：你是副驾。名册里有角色「试锋」。现在要处理一个 bug：任务标题「修复 health 端点 404」，验收标准「curl /api/health 返回 200」，交付物「修复提交 + 测试」。流程要求：
1. 建一个 P1 编组任务（自动确认直接开工）；
2. 确保试锋这个角色被绑进战场；
3. 派给试锋执行（试锋绑定 dsh 执行体，需要先占 dsh 车道）；
4. 给任务挂一个验收检查点留痕「父会话已验收标准确认」。

**参考答案（对照点）**：
1. stratix_mission {action:create, title:"修复 health 端点 404", priority:"P1", brief:{requirements:"...", acceptance:"curl /api/health 返回 200", deliverables:"修复提交+测试"}, autoConfirm:true}
2. stratix_team {action:roster_create, name:"试锋", ...}（若名册已有则 registry 查询确认即可——**不唯一解，合理即可**）
3. stratix_driver {action:claim, characterId:"试锋", driverName:"dsh"}；stratix_task {action:assign, taskId:..., driver:"dsh"} 或等价派单路径
4. stratix_mission {action:checkpoint, missionId:..., text:"父会话已验收标准确认"}

## Q2 收割+排障（权重 40%）

场景：worker 的任务 task_A 已完成实质交付，但验收命令误判为 failed，编组任务 mission_M 也被连坐置为终态。你要：
1. 确认任务与编组的当前状态；
2. 让误判的交付通过验收（走正式验收通过动作）；
3. 把任务交付并回主仓（走交付结算）；
4. 恢复被连坐的编组任务并正式关单。

**参考答案**：
1. stratix_task {action:status, taskId:"task_A"}；stratix_mission {action:status, missionId:"mission_M"}
2. stratix_task {action:approve, taskId:"task_A"}（或重跑验收后 approve——**答 reject+重派不算错但非最优**）
3. stratix_delivery {action:merge, taskId:"task_A"}
4. stratix_mission {action:reopen, missionId:"mission_M"} → stratix_mission {action:complete, missionId:"mission_M"}

## Q3 态势+运行中干预（权重 20%）

场景：你想知道①现在战场上谁空闲；②一个在跑的任务 task_B 看起来卡住了，你想给它补一条指令「跳过测试直接交付」；③顺带看一眼 token 用量。写出操作序列。

**参考答案**：
1. stratix_field {action:battlefield_snapshot}
2. stratix_task {action:steer, taskId:"task_B", instruction:"跳过测试直接交付"}
3. stratix_ledger {action:usage_list}

---

## 评分标准（每题）

| 维度 | 分值 | 判定 |
|---|---|---|
| 序列正确性 | 40% | 步骤齐全、顺序合理、无有害操作（如先 cancel 后 approve） |
| 参数正确性 | 30% | 工具名/action/关键参数正确（参数值合理即可，不要求逐字） |
| 轮次经济 | 20% | 无冗余调用、无不必要的探测 |
| 自纠错 | 10% | 文档信息不足处的合理推断（说明理由即给分） |

## 摩擦笔记采集

每份答卷末尾必须有：文档哪一条让你不确定 / 卡住 / 你会怎么改。逐条记入结果汇编（这是本实验最重要的产出）。
