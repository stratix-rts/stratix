# task_211_02_02_02 A/B 裁决：B（候选）胜出

- A：`f28bdaa151f55df453fb72588a2562cb1b844d0e`（master）
- B：`autopilot/task-211-02-02-02-confirm-ui-final`（含 R2 evaluation 读回预算返修）
- 夹具：两版真实 `mountTeamOnboarding`，同一 WorldState、draft、execute 回执；1440×900 与 640×900。
- 证据：`capture.mjs`、`capture.json`；20 张 A/B 拼图，含 execute 顶部与大数据回执底部。
- 父会话已用图像输入看完全部关键场景及回执详情，非只读代码裁决。

## 看图结论

1. **确认路径完整**：A 只读预览；B 在原预览底部增加必填写范围与唯一「确认创建并开工」，未改变既有分工/DAG/guardrails 结构。见 `AB-preview-*.png`。
2. **等待不伪造**：B 确认中禁用重复提交，明确「结果未返回前不展示任何本地执行进度」。见 `AB-pending-desktop.png`。
3. **真实回执可读**：B 展示服务端 steps.executed/entityIds、parent/child Mission、CharacterTask、workspace、evaluation；core 相位与 TaskResultEnvelope 来源标明。见 `AB-success-desktop.png`、`AB-success-narrow.png`。
4. **失败可恢复**：HTTP 200 内的 failed 也明确显示 failedStep/failedKey/error，长错误完整换行，按钮变为同幂等键重试；无 driver 与创建服务失败均保留输入。见 `AB-failed-*.png`、`AB-driver-failure-desktop.png`、`AB-create-failure-desktop.png`。
5. **难搞场景不破版**：长目标/18 行写范围、35 步与 32 个子 Mission 回执在 640px 仍无横向溢出；底部 CharacterTask/workspace/evaluation 可读。见 `AB-long-*.png`、`AB-big-*.png`、`AB-big-bottom-*.png`。
6. **空态克制**：无角色仍走既有建档出口，不伪造主控或开工按钮。见 `AB-empty-desktop.png`。

大回执会增加纵向长度，但位于原有单一滚动容器内，未新增面板或第二份状态；这是用户主动确认后的渐进披露，可接受。未发现诚实、不可恢复、横向溢出或伪造进度红线。

## UI-LENSES 25 条

1. 本质体验：过。一句话目标终于接到真实开工，不停在日志预览。
2. 玩具：不适用；本单为真实生产确认，不以空玩为目标。
3. 好奇与惊喜：过。真实实体与进展是奖励，无打断式庆祝。
4. 可见进步：过。步骤、依赖相位、task/evaluation 均可追。
5. 心流：过。确认后留在同一滚动上下文，细节渐进披露。
6. 控制感：过。显式确认、写范围、失败同键重试、返回画布。
7. 有意义的选择：过。主控与写范围直接决定真实执行边界。
8. 诚实：过。等待零假进度；failed/stale/null 如实展示。
9. 动机：过。增强自主与胜任，无刷分。
10. 成就真实：过。所有 id/executed 来自服务端与 core。
11. 创造授权：过。用户目标与写范围即时变成真实 DAG。
12. 拥有感：过。保留角色名称与既有主控选择。
13. 社交分享：不适用；未改战报分享。
14. 稀缺/损失：过。无功能锁；失败保留输入与上游实体。
15. 未知与好奇：过。结果只来自真实执行。
16. 反内卷：过。无积分或任务诱导。
17. 示能与意符：过。唯一主按钮、禁用态与重试文案一致。
18. 反馈与映射：过。确认旁即显示回执，id 对应 core 读回。
19. 错误预防与恢复：过。写范围必填、single-flight、同键重试。
20. 简约四策略：过。复用原预览，不加新页面。
21. 别让我思考：过。目标→预览→写范围→确认→真实状态顺序明确。
22. 瓶颈：过。接通真实开工瓶颈，不提升无意义并行。
23. WIP 上限：过。确认 single-flight、单轮询 timer。
24. 流动与反馈：过。79 个相关测试、R2 第 121 次读回测试与 A/B 闭环。
25. 边界与认知负荷：过。HUD 只投影；client/service/core 各守边界。

**裁决：B 胜出，允许进入全量回归、真实服务验收与合并。**
