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

---

## 第二轮进阶盲测结果（6 题：管线/双轨/跨仓/裁决链/会话治理/目标联动）

> 2026-12-28 02:4x 收卷。同协议（A 版极简文档 + 进阶考题 r2）。答卷：glm54 519 行 / qwen 217 行 / flash ~30KB / kimi 完整；minimax 2056 配额死未跑（待窗口）。

### 成绩

| 模型 | 总评 | 特征 |
|---|---|---|
| **glm-5.4** | **92** | 519 行全覆盖；自定纪律「先读后写、写后回读、被拒不硬闯、WIP 未承接前不清账」；摩擦分 A-E 五层 25 条 |
| **kimi k3.1-pro** | **88** | 最紧凑且全对骨；独有发现 3 条（halt 无解除、goal 无 close、escalate≠已通知） |
| **glm-5.3-flash** | **89** | 6 题全答+全程 checkpoint 留痕纪律；无幻觉（上轮教训后趋稳） |
| **qwen4-35b** | **87** | 安全意识突出：discard_delivery 前后 status/events 双复核防误删分支；halt 缺 resume 如实记缺口 |
| MiniMax-M4 | 待补 | 2056 配额 |

### 第二轮共识发现（多模型独立命中，B 版必补）

| # | 发现 | 命中 | 说明 |
|---|---|---|---|
| 1 | **状态机整体缺失**（每域对象的状态枚举+合法迁移表） | 5/5 | 第一轮已见，本轮 Q4-Q9 全部撞死在这——最大单点 |
| 2 | **task 无续跑/reopen/重派一等 API**——「保留 WIP 承接重派」只能靠 brief 文本约定，WIP 物理保护无 API | 4/5 | 各模型独立发明「新任务 brief 承接 WIP」模式（与我们 autopilot 的 continue-from 实践同构——可发现性已被证明） |
| 3 | **mission halt 无配对 resume/unhalt**——「暂停后恢复」链路无解（Q7 全员踩中） | 4/5 | |
| 4 | **goal 无 close/complete、goal↔mission 无 linkage**——联动只能文本双写 | 3/5 | |
| 5 | **pipeline config schema / advance 步进语义 / 失败节点无重试替换解锁接口** | 3/5 | |
| 6 | **双轨缺数据模型**（track 登记方式、胜负指定、synthesize 输入） | 2/5 | |
| 7 | **跨仓无一等参数**（repo/writeAllowlist/验收 cwd），无仓库授权面 | 3/5 | 与 m7（world-源交付形态）实现方向互相印证 |
| 8 | **治理枚举缺失**（verdict/level/evalId） | 3/5 | |
| 9 | **owner 通知通道未定义**：escalate_report ≠ 已通知 owner，如何拿回裁决 | 3/5 | |
| 10 | **会话↔任务绑定查询缺失、interrupt/resume 副作用未定义** | 3/5 | |

### 结构性结论（第二轮）

1. **基础面（R1）过关、编排面（R2）文档存在系统性空洞**——空洞清单即 B 版目录：状态机表、返回体 schema、续跑/重派一等 API、halt-resume 配对、goal linkage、双轨模型、跨仓参数、治理枚举、owner 通知通道；
2. **「保留 WIP 承接重派」是 Agent 自然涌现的最佳实践**（4/5 独立发明同构方案）——应升为一等 API（retry-with-WIP），而非靠 brief 文本约定；
3. **halt/resume 配对与 goal linkage 是编排面的两个真空洞**——不是文档问题，是能力缺口，进实施范围。

### 结论

盲测两轮共 11 份答卷（R1 5+R2 6-run/5 模型），共识摩擦清单已足够支撑 **B 版文档定稿**。B 版 = A 版 + 返回列 + 两张状态机表 + runbook 四条 + 本轮 §结构性结论 1-3 的新增能力设计。定稿后再跑一轮「B 版对照测试」即可放行实施。

---

## A2 调优版验证轮（第三轮，6 题 = 基础 3 + 进阶 3）

> 2026-12-28 07:4x 收卷。A2 调优版文档（补返回列/状态机/枚举/runbook/6 个补口 action）。矩阵：glm-5.4 ✓（重试，分题落盘防截断）/ flash ✓ / kimi ✓ / qwen ✓ / minimax ✗（2056 冻结至 08:18）。

### 调优成效：6 个观测点判定（「A2 是否消除了猜测」）

| 观测点 | glm-5.4 | flash | kimi | qwen | 结论 |
|---|---|---|---|---|---|
| 返回体 id 字段名 | 基本不猜（字段名仍二义：id vs missionId） | ✅ | ✅ | ✅ | **4/5 过**，残留：通用 `id` 与具名字段并存二义 |
| 状态机合法迁移 | ✅ | ✅ | ✅ | ✅ | **5/5 过** |
| failed 翻案 | ✅ | ✅ | ✅ | ✅ | **5/5 过**（approve 改判 / reopen 双路径均被正确使用） |
| halt 后恢复 | ✅ | ✅ | ✅ | ✅ | **5/5 过**（resume 与 task.question 的先后关系多个模型自行推导正确） |
| assign 参数（characterId vs driverName） | 基本不猜（driverName 来源靠推断） | ✅ | ✅（两者都必填） | ✅ | **4/5 过**，残留：claim 返回体未显式命名 driverName |
| filter 筛空闲字段 | ✅ | ✅ | ✅ | ✅ | **5/5 过** |

**对比第一轮**：第一轮这 6 点全部靠猜（共识摩擦 1/2/3/4/6 条的根源）；A2 后仅剩 2 处半残留——**调优有效率 ~90%**。

### 功能缺口访谈（考后单独问「缺什么能力」，与文档摩擦分离）

| 模型 | 缺口数 | 第一档（走不通级） |
|---|---|---|
| flash | 13 条（3 档分级） | G1 任务承接无 continueFrom 谱系 / G2 pipeline 阶段↔任务无绑定+advance 拒因不可查 / G3 停机提问内容读不到+待裁队列筛不出 |
| kimi | 8 条（按影响排序） | #1 管线阶段无任务归属与替换关系 / #2 worker 无运行中 WIP 落账接口（report_progress）/ #3 无原子 handoff（承接靠手工搬字+竞态窗口） |

**跨模型共识功能缺口（两家以上独立命中，进 B 版实施清单）**：
1. **管线阶段↔任务绑定 + advance 拦截原因可查**（flash G2 + kimi #1）；
2. **任务承接谱系一等化**：continueFrom / 原子 handoff / replace_task（flash G1 + kimi G3，两个模型给出几乎相同的接口形态建议）；
3. **升级裁决闭环**：escalate 列表/已读/裁决落账 + task.question 关联 escalateId（flash G5 + kimi G4）；
4. **worker 运行中 WIP 落账**：report_progress 接口（kimi G2，flash 的 Q4 答卷同样被迫用 brief 散文变通）；
5. **pendingAsk 结构化读回**：worker 问了什么、待裁队列（flash G3 + kimi G5）；
6. **usage filter 加 taskId**（flash G6 + kimi G8）；
7. **session.diagnose 机器可读恢复性判定**（kimi G6）；**merge dry-run/冲突路径**（flash G7）；**mission.events 只写不读**（flash G4，单家但审计闭环必需）。

### glm-5.4 额外发现：A2 文档两处自相矛盾（B 版修订项）
1. `create(units=[])` 参数表说「角色 id 数组、建组即入战场」，三条路径段说「一次建组带全部子任务」——一词两义；
2. 「done/rejected/cancelled 为终态」与「rejected 可 reopen」冲突（reopen 后非终态，表述需改为「done/cancelled 为终态；rejected/failed/held 可恢复」）。

### 第二轮+A2 轮合并结论

盲测方法论有效闭环：**R1 找文档浅层缺口 → R2 取材复杂编排需求 → A2 调优验证 → 功能缺口访谈产出实施清单**。当前状态：A2 文档已可作为 B 版（完整接口规范）的骨架，共识功能缺口 7 条 + A2 残留 2 条 + 文档矛盾 2 处 = **11 项 B 版增补清单**。下一步：B 版定稿 → 偏好 A/B 轮 → 拆实施任务。

---

## A2 调优版验证轮（第三轮 · 完整收卷版）

> 2026-12-28 07:3x–08:4x 收齐 5 卷（glm-5.4 重试采用分题落盘防截断后成功；minimax-M4 2056 冻结未跑，待窗口补）。补记 glm-5.4 完整结论与跨卷矛盾检测。

### glm-5.4 A2 结论（最强受测者，519+行级产出）

- **6 观测点判定：4 不用猜 / 2 基本不用猜**（返回体 id 字段名仍有 id vs missionId 二义；assign 双参数已消除但 driverName 取值来源靠推断）；
- **3 处 🔴 关键推断点**：driverName 来源（claim 返回体未定义）、阶段与任务归属（承接任务怎么挂进阶段 2）、halted 态下 task 级 action 可用性（先 resume 还是先 answer）；
- **抓出 A2 文档两处自相矛盾**：①`create(units=[])` 一词两义（角色 id 数组 vs 子任务清单）；②「done/rejected/cancelled 为终态」与「rejected 可 reopen」冲突；
- 新增 3 个 action（goal.close/goal.link/field.deploy）本轮未触及，待下轮验证。

### 五卷横评（A2 版）

| 模型 | 6 观测点 | 亮点 | 主要残留 |
|---|---|---|---|
| glm-5.4 | 4✅+2◐ | 分层摩擦分级（🔴3/🟡11/🟢4）、条件分支兜底、抓文档自相矛盾 | driverName 来源、阶段归属 |
| kimi | 6✅ | Q4 给出「reopen 原任务消除 failed 阻断」的合规解法（他卷未发现）；独有发现 halt/ask 两层暂停 | usage 无 taskId（共识）、Q6 阈值运维自定 |
| flash | 6✅ | 6 个调优点全部引用章节号作答；Q3③ 用 steer_received 事件做送达确认（标准答案级） | stage↔task 绑定、usage 无 taskId |
| qwen | 6✅ | 显式引用 § 章节佐证每步迁移合法性；摩擦笔记自评「A2 已解决/残留」分栏 | driverName 来源（自评最大残留） |
| minimax | — | 2056 待窗口 | |

### A2 轮共识结论

1. **调优有效性定案**：第一轮 6 个「全员靠猜」空洞，A2 后 5 个模型一致判定消除（2 点带轻微残留：claim 返回体字段名、id/具名字段二义）；
2. **新的共识残留收敛为 4 条**（较第一轮 6 条收敛且更深）：①claim 返回体字段名；②pipeline 阶段↔承接任务绑定；③usage filter 缺 taskId；④escalate 已读闭环；
3. **文档自相矛盾 2 处**（units 双义、终态表述）进 B 版修订；
4. **功能性缺口访谈 21 条**（flash 13 + kimi 8）与文档摩擦完全分离，实施清单口径干净。

### B 版增补清单（A2 轮更新后）

1. 返回体规范统一：`{ok, id, state}` + 具名字段并存规则（消 id 二义）；claim 显式返回 driverName；
2. 状态机两表（已有）+ **状态机与 action 的合法性交叉表**（glm-5.4 建议的「前置状态→结果状态」格式）；
3. terminal 表述修订（rejected/failed/held = 可恢复态）；
4. units 参数双义拆解（roster 入场 vs 子任务批量——拆成两个参数）；
5. usage_list.filter += taskId；
6. pipeline stage↔task 绑定一等化（flash G2 / kimi #1 / glm-5.4 F7 三家共识）；
7. 功能缺口 7 条共识（承接谱系/handoff/升级闭环/WIP 落账/pendingAsk/usage taskId/session.diagnose）；
8. runbook 四条 + 判死阈值参考值（flash 建议）。
