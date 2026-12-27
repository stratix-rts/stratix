# MCP 表面 v2 盲测结果（第一轮）

> 2026-12-27 22:1x 收卷。受测者：5 个隔离空会话，只见 A 版极简文档，3 道真实场景题，禁读代码/联网。
> 出题与参考答案：docs/design/mcp-surface-v2-exam-questions.md。

## 成绩矩阵（三维合计，百分制估算）

| 模型 | Q1 派单 | Q2 收割 | Q3 干预 | 总评 | 特征 |
|---|---|---|---|---|---|
| **glm-5.4** | 92 | 95 | 95 | **94** | 最深：25 条摩擦笔记、条件分支兜底、诚实标注「文档没有我会停下问 owner」 |
| **MiniMax-M4** | 85 | 93 | 92 | **90** | 操作序列最完整（含 attach_link 留痕、unmerged 复核） |
| **kimi k3.1-pro** | 84 | 85 | 92 | **87** | 最紧凑：答案与参考序列几乎逐条对齐，零废话 |
| **qwen4-35b** | 82 | 86 | 88 | **85** | 稳健，governance 兜底路径自觉补上 |
| **glm-5.3-flash** | 78 | 80 | 85 | **81** | 最快但**幻觉了一个参数**（roster_edit on_battlefield 是编的——好在自曝） |
| MiniMax-M3.1-Flash | — | — | — | 待重试（Token Plan 2056，窗口刷新后补测） | |

**放行判定（§7.3）**：完成率 100%（5/5 全部产出可用序列）、参数一次正确率抽样 ~75-90%——**文档层达标，但暴露的文档缺口必须在 B 版（完整版）补齐后才可实施**（见下）。

## 跨模型共识摩擦（按命中数排序，★★=全部 5 家命中）

| # | 共识发现 | 命中 | 设计动作 |
|---|---|---|---|
| 1 | ★★ **所有接口无返回值定义**——missionId/taskId/characterId 字段名全靠猜 | 5/5 | B 版每 action 补「返回」列，三个 ID 字段名定死 |
| 2 | ★★ **「角色绑进战场」无写接口**——field 全只读，名册≠战场，绑定语义缺失 | 5/5 | 补 `stratix_field deploy(characterId)` 或明写「名册即战场」 |
| 3 | ★★ **task 无 reopen**——误判 failed 无法翻案，approve 对终态是否受理未知 | 5/5 | 补 `stratix_task reopen(taskId, reason)` |
| 4 | ★★ **assign 的 driver 语义歧义**——填角色还是执行体名 | 5/5 | 改 `assign(taskId, characterId, driverName)` |
| 5 | ★★ **filter 参数全黑盒**——battlefield/usage/list 的过滤字段无 schema | 5/5 | 每个可变参给字段表 + 示例 JSON |
| 6 | ★★ **状态机与连坐规则零文档**——父子联动、approve 前置状态 | 5/5 | 补 task/mission 两张状态机表 + 「失败传播与恢复」节 |
| 7 | checkpoint 只有 mission 级，任务级留痕缺位 | 4/5 | 补 `stratix_task checkpoint(taskId, text)` 或文档约定 |
| 8 | approve 与 governance.review_submit 双验收路径关系不明、verdict 枚举缺失 | 3/5 | 写明分工（approve 改状态 / review 留记录）+ verdict 枚举表 |
| 9 | steer 送达语义与回执缺失；与 ask_progress/question 的边界不清 | 3/5 | 补送达回执字段 + 「卡住排障」决策树 |
| 10 | 缺端到端 runbook（派单/收割/连坐恢复/卡单干预四条） | 1/5（但价值最高） | B 版附四条 runbook，覆盖摩擦 6-14/18-23 大半 |
| 11 | driver vs executor 术语三套混用 | 2/5 | 统一术语表 |
| 12 | 三条建任务路径（units/decompose/enqueue）关系不明 | 2/5 | 一句话定位说明 |

## 结构性结论

1. **候选面的域划分经受了盲测**：5 个模型都顺利定位到正确工具域完成三题——「域级单工具 + action」的骨架成立；
2. **失分不在结构在文档深度**：返回值/状态机/filter 是三层系统性缺失——这正是 A 版（极简）与 B 版（完整）的差距所在，盲测精准量化了这个差距；
3. **弱模型护栏生效**：flash 幻觉参数但自曝了——摩擦笔记机制让幻觉可见，比静默错误好；
4. **共识摩擦 1-6 是「必须有」级**：不补齐则新面上线即复现今日事故（误判翻案无路径=mission_41 同类）。

## 待办

- [ ] m31flash 补测（Token Plan 窗口刷新后）
- [ ] B 版文档按共识摩擦 1-10 补齐（返回列/状态机表/filter 表/runbook 四条/verdict 枚举）
- [ ] 偏好 A/B 轮（受测者体验新旧两面选边）——待 B 版定稿后
- [ ] 映射表 + 门禁重写按 §4 执行
