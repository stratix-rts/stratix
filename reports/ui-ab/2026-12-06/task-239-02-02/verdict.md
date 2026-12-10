# task_239_02_02 UI A/B verdict — 2026-12-06

## 裁决

**B（R3 `58c38031`）胜出，允许进入全量验证与合并门。** 父会话实际逐张查看了本目录全部 10 张 AB 拼图；没有只看代码或只采用 worker 自评。

A=`4f8a03d8`，B 的截图取自 R1 `autopilot/task-239-02-02-focus`；R2 只补测试/探针，R3 只修结果信封兼容性，视觉 DOM/CSS 未再变化，因此原拼图仍有效。两版同用隔离 `createStore`、真实 `createMainScreen/projectOverviewItems`，B 另接真实 `createWorldFocusNavigation`；1440×900 与 640×900，A/B `pageerror` 均为 0。32 个项目实例是明确标注的隔离组件夹具，没有写生产 WorldState。

## 实际看图结论

- **空查询 / 32 项 / 长名称**：B 顶栏出现统一搜索，项目实例结果可读；长名称省略且完整 `title` 保留。桌面列表 `clientHeight=386 / scrollHeight=1408`，窄屏 `461 / 1408`，是有界滚动列表而非把顶栏撑破。当前项、活跃/在办/异常/目录状态来自投影，未知不写成 0。
- **无结果**：桌面与窄屏都明确显示「无匹配结果」，不是空白菜单。
- **跨项目焦点**：B 记录 `project.enter:wsp_01 → activeInstanceId/project.changed → unit.focus:agent_01`；R2 探针补 `demo.focus:task_01` 和迟到 50ms 回调零误投。R3 再保留 `instanceId=null` 与历史结果信封回放，默认搜索仍有目标存在性门。
- **窄屏**：搜索展开时有界结果层暂时覆盖工作面板，属于可撤销的搜索态；Esc、点外部和选择后均可关闭。没有横向超宽，完整标题可从 title 读取。折叠后 Agent/任务看板/会话位置正常。
- **返回全局**：A/B 都只发 `camera.overview`；窄屏 `data-rts-overview=true` 时左右工作栏 `display:none`，桌面仍 `flex`。B 多出的搜索/计数行不遮错误反馈，不恢复 Atlas 页面，不发 `project.exit`。
- 截图是隔离真实组件 harness，不冒充生产 Phaser 场景截图；生产装配由组合根测试、全量 Jest 和合并后新版实跑共同兜底。

## UI-LENSES 25 条

1. 本质体验：**过**；项目→Agent/任务在同一 RTS 导航模型内。
2. 玩具：**过**；结果选择发出真实命令，不是装饰搜索框。
3. 好奇与惊喜：**过**；统一搜索自然披露真实目标，不新增页面。
4. 可见进步与目标：**过**；真实活跃/在办/异常与任务状态可见。
5. 心流：**过**；项目切换和焦点连续，不跳 Atlas。
6. 控制感：**过**；输入、键盘、Esc、点外部、返回全局均可控。
7. 有意义的选择：**过**；项目/Agent/任务类型和归属明确。
8. 诚实：**过**；32 项夹具明确标注，生产无注水；未知与不可进入如实。
9. 动机：**不适用**。
10. 成就真实：**不适用**。
11. 创造授权：**不适用**。
12. 拥有感：**过**；沿用当前项目高亮与焦点记忆，不另存真相。
13. 社交分享：**不适用**。
14. 稀缺与损失：**过**；进入失败/目标消失/超时可见，不静默丢目标。
15. 未知与好奇：**不适用**。
16. 反内卷：**过**；不造项目、Agent、任务或假按钮。
17. 示能与意符：**过**；placeholder、类型标签、禁用态、滚动与 Enter/Esc 提示一致。
18. 反馈与映射：**过**；等待、失败、选中、overview 属性与真实命令反馈同源。
19. 错误预防与恢复：**过**；归档/missing 拦截，连续导航取消，迟到回调作废，pagehide 清理。
20. 简约四策略：**过**；收进既有顶栏，复用 project.enter/unit.focus/demo.focus，无第二套路由。
21. 别让我思考：**过**；空查询、无结果、状态与目标归属一眼可读。
22. 瓶颈：**过**；消除全局搜索和焦点切换断点。
23. WIP 上限：**不适用**。
24. 流动与反馈：**过**；R1 timeout→R2 收尾，父审查发现回放回归→R3 修复并补 4 类回归。
25. 边界与认知负荷：**过**；HUD 只投影，组合根协调导航，world/core 状态机未被复制。

## 功能复核补充

- G2 写范围通过，R3 focused：**5 suites / 44 tests / 0 failed**；R2 完整相关集：**7 suites / 93 tests / 0 failed**。
- R3 明确只有 `demoPlayback.enterInstance` 开启结果信封缺失容忍；搜索和 Atlas 默认仍拒绝新 scope 中不存在的任务。
- 一次通过=否：R1 超时，R2 收尾，R3 修父审查发现的 `null` 实例/历史结果信封回归；外部返修累计 2 轮。
- 本裁决形成后不代替验证；父会话已继续完成下述集成门。

## 父会话集成后最终验证

- 先把 PR #80 的 master `9cb0b535` 合入本分支，解决串行集成；生产代码无冲突。
- 全量 Jest：**467 suites passed / 1 skipped；7112 tests passed / 19 skipped / 0 failed**（7131 total），耗时 156.198s。
- 三向 typecheck：`typecheck`、`typecheck:app`、`typecheck:tests` 均 exit 0；`git diff --check origin/master...HEAD` 通过。
- R1+R2+R3 的 G2 写范围均 passed；父会话实际查看 10 张 AB 拼图，UI-LENSES 25 条无合并阻断。
