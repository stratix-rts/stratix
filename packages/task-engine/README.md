# @stratix-rts/task-engine

Stratix 任务域的纯 TypeScript 包。包含 task/mission 状态机、mission brief 与依赖判定、动态拆解（父任务 → 子任务 DAG）、副本隔离、优先级/WIP 就绪队列、G1 写范围合同归一、G2 纯写范围审计，以及 Agent 结果信封和既有测试计数解析。

## 独立命令

在仓库根目录执行 `npm install` 后，可直接在本目录运行：

```bash
npm test
npm run typecheck
npm run build
```

测试全部从 `@stratix-rts/task-engine` public entry 导入；Jest 映射到本包源码，因此不需要预先存在 `dist`。`npm run build` 同时产出 `dist/cjs`（Node/backend）与 `dist/esm`（Vite/frontend），声明文件在两处生成。根构建与类型检查脚本会显式先构建本包，根 Jest 同样映射到源码。

## 边界

- 无第三方运行时依赖，无 Electron、HUD、Phaser、DOM、SQLite、HTTP/MCP、CLI transport 或文件 IO。
- 不 import Stratix `src/` 其他层；manager/store/Notice 与所有 IO 仍留在原层。
- 原 core/app 路径只是兼容出口，实际调用与本包 public entry 是同一实现。
- `TaskResultEnvelope<TEvaluation>` 将自循环评估投影留作泛型，避免结果契约反向依赖 app 的评估服务；Stratix app 用既有 `TaskResultEvaluation` 实例化它。

## 与 LRA 的语义对应

只移植源码语义，不在运行时调用或依赖 LRA 进程/CLI：

- task/mission 终态拒绝所有后续动作；完成不是 worker 自称，app 必须先取得真实验证与写范围证据，再推进既有完成动作。
- `isDependencyStatusSatisfied` 集中归一 `completed/success/finalized/done`，并保留 Stratix 既有 `cancelled` 解锁下游语义；`failed`、`skipped` 与在制状态不满足依赖。没有给 Stratix 增加或放宽状态。
- 缺失依赖按历史裁剪口径视为已满足，自依赖永不满足；依赖索引只收当前副本，缺省归属按 `wsp_sandbox` 归一。
- G1 要求非空 allowedPaths 与 verificationCommands，并拒绝绝对路径、反斜杠、空段、`.`、`..` 和 `.git`；G2 先判 forbidden，再判 allowed，越界集合稳定去重排序。
- LRA 的模板版本与 `required_for_completion` 对应这里的显式 brief、合同与验证硬门；本包不新增模板渲染器。
- LRA 的 session_id、孤儿锁和父子锁继承留待后续锁任务；本包不提前实现锁系统或自造任务流程。

## 动态拆解（父任务 → 子任务 DAG）

粗需求先拆成 2–6 个有完整合同的子任务，形成客户端 key 的 DAG，子任务全部 `done` 后父任务才允许聚合验收。与 LRA `split_task` 语义的取舍：只移植"父带子、按计划创建"的结构，**不复制其"父任务完成后才释放子任务"的旧口径**——这里父任务先拆、子任务执行、最后父任务聚合验收；且 LRA 对非法拆解项悄悄降级成 "Part N"，这里一律结构化拒绝。core/MCP 只需调用下面三个纯函数，不必复制校验/DAG/聚合规则。父聚合门以物化时的 `decomposition` 审计记录为准（记录权威）：子任务可依公开合同跨副本（`instanceId` 覆盖）物化，父门必须按记录中的 `missionId` 全局判定，不得因 instance 不同而跳过；详见下面第 3 步。

```ts
import {
  evaluateParentMissionCompletion,
  materializeMissionDecomposition,
  validateMissionDecomposition,
} from '@stratix-rts/task-engine';

// 1) 拆解合同校验：2..6 个子任务；key 稳定唯一、title 非空、四段 brief（
//    requirements/acceptance/deliverables/constraints）trim 后全非空；
//    dependsOnKeys 只能引用本次拆解内的其他 key（无自/重复/未知依赖、无环）。
//    非法输入一次性聚合成 issues 返回，不悄悄丢弃；归一化计划保留输入顺序，
//    合法空 unitIds 仍表示待指派草稿。
const validation = validateMissionDecomposition([
  {
    key: 'schema', title: '定表结构', unitIds: [],
    brief: {
      requirements: '给出表结构', acceptance: '评审通过',
      deliverables: 'schema.md', constraints: '只在 worktree 内改',
    },
  },
  {
    key: 'import', title: '跑导入', unitIds: ['unit_1'],
    brief: { /* 同上四段 */ },
    dependsOnKeys: ['schema'], // 客户端 key 的 DAG 边
  },
]);
if (!validation.ok) throw new Error(JSON.stringify(validation.issues));

// 2) 物化（纯函数，不改传入对象）：子任务经 createMission 构造，带 parentId、
//    缺省继承父任务 instanceId/priority、同一 createdAt；dependsOnKeys 映射成真实
//    mission id。父任务带可审计 decomposition 记录（拆解时间戳 + 按输入顺序的
//    key/missionId 映射），父子关系与依赖图重进状态后仍可完整审计。
//    id 映射缺失/多余/重复/含父 id、终态父任务、重复拆解一律结构化拒绝，不产半棵树。
const result = materializeMissionDecomposition({
  parent,
  plan: validation.plan,
  missionIds: { schema: 'mission_a1', import: 'mission_b2' }, // 每个 key 一个新 id
  at: Date.now(),
});
if (!result.ok) throw new Error(JSON.stringify(result.issues));
const { parent: nextParent, children } = result; // children[1].dependsOn === ['mission_a1']

// 3) 父聚合验收门，记录权威：带 decomposition 审计记录的父任务按记录中的
//    missionId 全局判定（跨副本子任务同样计入）——记录声明的子任务在 missions
//    数组中缺失或在办（pending/running 等）一律拒绝，缺失的 missionId 也列入
//    incompleteChildIds，不"看不见就放行"；@since task_1797652285353_5：cancelled
//    视为已结算（合法终态，叫停 ≠ 还在办），不挡门、显式单列 cancelledChildIds；
//    cancelled 带 supersededBy 回挂时按替代单链收敛（替代单 done ⇒ 收敛，否则挡门
//    并点名替代单 id）。parentId 指向父任务但不在记录中的 mission 不影响物化父门。
//    无分解记录的 legacy 父任务保持既有口径：同 instance（按 DEFAULT_INSTANCE_ID 归一）
//    且 parentId === 父 id 的子任务按同一收敛判据判定。无子任务的既有 mission 保持
//    可完成；拒绝时返回全部挡门子单 id，供上层形成 children-incomplete 证据；本函数
//    不改任何 phase。
const gate = evaluateParentMissionCompletion(nextParent, [...children, ...otherMissions]);
if (!gate.allowed) throw new Error(`children-incomplete: ${gate.incompleteChildIds.join(', ')}`);
```
