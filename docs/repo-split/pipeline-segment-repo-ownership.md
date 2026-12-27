# 流水线段的仓归属与派发路由（跨仓长链 R1）

> 任务：mission_1798216997307_34（task_1798237779679_8 · R1）
> 状态：已落地（typecheck 0 错；引擎 / app / gateway 套件全绿）
> 术语口径：[UBIQUITOUS-LANGUAGE.md](../UBIQUITOUS-LANGUAGE.md) §7 —— 概念叫**项目/仓**，
> `wsp_*` 是迁移期兼容别名；本文的「仓」指编排语义（选哪份检出干活），不是注册表行身份。

## 1. 语义

流水线段（`PipelineStepSpec`）新增可选字段 `repo`，封闭词表两个值：

| 词值 | 含义 | 派发实例（任务落库维度） |
| --- | --- | --- |
| `stratix`（缺省） | 主仓 | `wsp_sandbox`（`DEFAULT_INSTANCE_ID`） |
| `world` | world 仓 | `wsp_world`（`WORLD_INSTANCE_ID`） |

- **未声明 repo = 主仓**：既有规格零迁移，单实例派发路径行为逐字不变。
- 词表值是编排语义的**封闭小词表**（不是 `wsp_*` 实例 id）：项目注册是运行期动态集合
  （`stratix_project_register`），core/包层零 IO 读不了它；段规格只做白名单校验与路由，
  词值 → 实例 id 的映射单源在 `PIPELINE_REPO_INSTANCE_MAP`。
- 任务归属落库仍走 core `assignTask` 的既有口径（跟随承接角色的 `instanceId`），
  本次不新增落库形状；路由只影响**承接人候选按仓过滤**。

## 2. 单源位置（值与判定都在 @stratix-rts/task-engine，上层原样再导出）

| 符号 | 位置 | 职责 |
| --- | --- | --- |
| `WORLD_INSTANCE_ID` | `packages/task-engine/src/types.ts` | world 实例 id（兼容别名层词表） |
| `DEFAULT_PIPELINE_REPO_ID` / `WORLD_PIPELINE_REPO_ID` / `PIPELINE_REPO_IDS` / `PipelineRepoId` / `isPipelineRepoId` | `packages/task-engine/src/pipeline.ts` | 仓词表 + guard |
| `PIPELINE_REPO_INSTANCE_MAP` | 同上 | 仓 → 实例 id 路由映射（映射 + 缺省一处单源） |
| `resolvePipelineRepo` | 同上 | 读一站的仓（未声明/空/非法 → 主仓缺省；显式拒绝在校验面） |
| `validatePipelineRepo` | 同上 | 单站仓白名单校验（`validatePipelineSpec` 逐站调用；非法值拒绝，reason 带可选值清单） |
| `resolvePipelineStepInstanceId` | 同上 | 一站的派发实例路由（编排器派发处调用的唯一读口） |
| `resolvePipelineStepCharacterForRepo` | 同上 | 承接人按仓路由解析：先既有口径解析，解析结果不在目标仓实例上 ⇒ 在目标仓候选里重走同一次序；目标仓无人 ⇒ `null`（**不跨实例兜底**） |

导出面：`@stratix/contracts`（`src/core/types.ts`）再导出词表常量与类型、`PipelineStepSpec.repo?`；
core shim（`src/core/task/pipeline.ts`）薄转发三个新函数并再导出词表（保留上层契约类型签名）。

## 3. 编排器接线

`src/app/services/pipeline-service.ts` 派发处把裸 `resolvePipelineStepCharacter` 换成
`resolvePipelineStepCharacterForRepo`：主仓段/未声明段与既有行为一致（未标注归属的老角色
读作默认沙盒实例），world 段只在 world 实例候选里解析，解析不到记 `skipped` 继续走线
（缺人不缺流程，同既有跳站语义）。

## 4. 测试钉

- `packages/task-engine/tests/pipeline-repo.test.ts`（新）：主仓段→wsp_sandbox、world 段→wsp_world、
  未声明→主仓、映射表形状、guard、单站校验拒绝、按仓解析（含显式 characterId 指错仓不跨实例兜底）。
- `packages/task-engine/tests/pipeline.test.ts`（追加）：`validatePipelineSpec` 仓白名单
  （空/未声明放行、world 放行、`wsp_world` 兼容别名被拒且 reason 带词表）。
- `src/app/__tests__/pipeline-repo-routing.test.ts`（新）：端到端派发路由 —— 主仓段任务落
  主仓角色名下、world 段落 world 角色名下、未声明零回归、world 无人跳站整线继续、
  非法 repo 整线 failed（编排器断链口径：未到站 pending 记 skipped）。

## 5. 范围外（留后续轮次）

- **mission 管线**（`stratix_pipeline_create/query/advance`，段类型 `MissionPipelineSegment`
  在 `src/core/mission/mission-pipeline.ts`）未加仓归属：加字段要动 core/mission 与 gateway
  mission 工具面，超出本单写范围；mission 派单带仓归属归 R2/后续。
- HUD 表单 / gateway 入参 UI 面未动（contracts 类型已放开，UI 可跟进）。
