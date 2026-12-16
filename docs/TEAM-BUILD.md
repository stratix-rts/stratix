# 一句话建队（指挥台 → 队伍落地）

> 状态：**M2 已落地**（task_1797429771733_1，2026-12-16）。
> 口径：用户面 P1「一句话建队」第二步 —— 一句话 ⇒ **队伍在基地可见且能接单**。
> 关系：M1（`src/app/services/team-plan.ts`）负责「队伍怎么干活」（子任务 DAG / 护栏 / 验证命令）；
> 本文档负责「队伍**是谁**」—— 把一句话解析成目标 / 人数 / 职责，并把角色与战场单位**建出来**。

---

## 1. 用户怎么用（两条入口，都不需要额外口令）

| 入口 | 动作 | 落点 |
|------|------|------|
| **直接写一句话** | 在指挥台输入框敲「帮我建一个三人开发队，负责前端」回车 | 意图判定命中 ⇒ 建队 |
| **⌘K 点「一句话建队」** | ⌘K → 搜「建队」→ Enter ⇒ 下一句按建队解析 | 建队模式（一次性） |

解析不出来时**如实回提示，什么都不派**（不瞎建、不把半截命令塞给 core）。

## 2. 解析口径（`src/app/services/team-request-parser.ts`）

纯函数、零 IO、零 dispatch。输出 `TeamRequest`：

- **人数**：句子里「N 人 / 三人」等显式人数优先；没有就按认出的职责数反推；两者都没有 ⇒ 拒（`no-headcount`）。
- **职责**：认出的职责数 **>** 人数 ⇒ 拒（`role-headcount-conflict`，句子自相矛盾时如实问一句）；
  职责数 < 人数 ⇒ 剩下的位用通用成员补，并在结果里标 `generic: true`（不假装是用户说的）。
- **目标**：优先「负责 X」这类从句；剥不到就用清理后的句子；再剥不到 ⇒ 拒（`no-goal`）。
- **有界**：输入 ≤ 200 码点、人数 ≤ 8（超了如实说「分批建队」）。

## 3. 建队落地面（`src/hud/lib/team-builder.ts` + 既有 core 命令）

建队**不新增状态源**：算出来的只是**既有 core 命令** `character.create`，
由 core 建档（`core/character/manager.ts`）在**同一次 setState** 里把角色投影成战场单位
（`core/character/unit-projection.ts`）⇒ 队伍**在基地可见**、可被既有派单链路选中（能接单）。

- **agent 种类**：只从 `WorldState.detectedAgents` 里取「探测到且 `installed`」的；一个都没有 ⇒ 回落 `claude-code` 并**如实说明**（能否真跑由运行期裁决）。
- **名字**：过 core 的名册命名规则（`core/character/name.ts`）；职责含占位词（如「测试」）⇒ 显示名降级成「队员一号」并**如实说明**；与名册重名 ⇒ 事前换名（core 会拒重名）。

## 4. 诚实边界

- **不建项目**：项目登记要真实仓库检出路径（`src/app/services/project-registry.ts` 的 `register`），
  一句话给不出 ⇒ 解析结果里只记 `projectHint` 作提示，**不代劳建项目**。
  角色落在**当前活跃副本**（core 建档时盖章 `activeInstanceId`），项目实例里建的角色随实例读回。
- **建队不派单**：建队只把人拉进名册与基地；「谁先接哪活」走既有派单链路（`task.assign` / `mission.assign`）。
- **一次建队 = N 条命令 = N 次全量广播**（N ≤ 8，WorldState 本身有界 ⇒ 可接受）。

## 5. 用例

| 文件 | 覆盖 |
|------|------|
| `src/app/__tests__/team-request-parser.test.ts` | 解析段：人数 / 职责 / 目标 / 四类结构化拒绝 |
| `src/hud/__tests__/team-builder.test.ts` | 编排段：命令构造 / 名字合法性 / 重名规避 / CLI 种类选择 / 意图判定 |
| `src/hud/__tests__/team-command.test.ts` | DOM 断言：composer 回车 ⇒ 派命令；解析不了 ⇒ 不派；⌘K ⇒ 事件；普通提示词不受影响 |
| `src/app/__tests__/team-command-core.test.ts` | 真总线闭环：`character.create` ⇒ 名册 + 战场单位 + 能接单 |
