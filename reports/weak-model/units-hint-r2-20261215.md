```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797351203022_50/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/units-hint-r2
```

# units 校验提示与 character→unit 映射 —— 交付报告

- 任务：`task_1797351203022_50` / mission `mission_1797351184284_76`
- 执行角色：砚青
- 分支：`autopilot/units-hint-r2`（基线 `318f91f5` = origin/master）
- 日期：2026-12-16
- 结论：三项活全做完（校验提示改进 / 角色 id→战场单位确定性映射 / 明确拒绝不再静默落 draft），
  测试与文档同步完成；**未 push、未 merge、未写主检出**。

## 一、病灶（为什么值得改）

2026-12-15 23:2x 派单方连踩两次 `stratix_mission_create` 的 `units`：

| 传法 | 旧行为 | 代价 |
|---|---|---|
| `units: [{...}]`（对象数组） | schema 门拒，hint 只说「必须是字符串」 | 不知道该传什么 → 再烧一轮 |
| `units: ['character_…']`（**角色 id**） | **不报错、静默落 draft**（无 units 指派） | `stratix_mission_confirm` 认不了 draft；`stratix_mission_update` 只认 mission_ids / priority / labels（**改不了 units**）⇒ 只能整单 cancel 重立 |

根因两处：**①** 形状错的入参在 schema 门（handler 之前）就被拒，handler 自己没机会补 hint；
**②** `units` 的语义只有"战场单位 id"一种，角色 id 既不拒也不映射。

## 二、改动清单（写死边界内）

| 文件 | 改动 | 对应要求 |
|---|---|---|
| `src/stratix-gateway/mcp/tools/unit-roster.ts`（**新增**，225 行） | `resolveUnitsArgument(state, requested)` —— units 入参解析：名册里真实存在的单位 id 原样用；`character_` 前缀当**角色 id** 解析（精确 id 命中 ⇒ 唯一；否则按角色名 / id 前缀匹配，一个都没匹配上 ⇒ 解析不到，匹配到多个 ⇒ 不唯一）；`unit_` 前缀当战场单位 id；其它形状 ⇒ 拒绝。解析不到 / 不唯一 / 角色没有对应战场单位 ⇒ 抛 `invalid_arguments`（带 `details.candidates`）。**纯函数、零副作用**（不建档、不发命令） | 要求 2（确定性映射 + 明确拒绝） |
| `src/stratix-gateway/mcp/tools/mission.ts` | ① `missionCreateTool` 接上解析（**在建档之前**，失败零副作用）；② 回执新增 `units_mapped`（审计说明：给了什么 → 映射成什么 → 对应哪个角色；没发生映射就不出这个键）；③ `argumentHints.units` = 「units 的每一项都须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查」；④ 工具描述与 schema 的 `units` 描述同步写明角色 id 会被自动映射 | 要求 1、2、3 |
| `src/stratix-gateway/mcp/types.ts` | `ToolSpec` 新增可选 `argumentHints`（键 = 顶层参数名，值 = 该参数专属的补充说明） | 要求 1（形状错的 hint 素材只能挂在 spec 上 —— 那些入参到不了 handler） |
| `src/stratix-gateway/mcp/validation.ts` | schema 门抛 `invalid_arguments` 时，把**违约路径所属参数**的 `argumentHints` 追加到 hint（别参数的错不捎上这句） | 要求 1 |
| `src/stratix-gateway/mcp/__tests__/mission-units-hint.test.ts`（**新增**，349 行 / 9 例） | ① 形状错（对象数组 / 不像单位 id 的字符串）的错误文案钉住；② 角色 id 唯一命中 ⇒ 自动映射 + 映射说明；③ 解析不到 / 同前缀多个 / 同名多个 / 角色没上场 ⇒ 明确拒绝；④ 既有"静默剔除"口径不变 | 要求 3 |
| `docs/MCP-SPEC.md` | §2.5 边界段与 `units` schema 描述同步；新增"角色 id 映射成功"的回执示例与 `units_mapped` 说明；§4.1 schema 门表增"逐参数提示"一行；§5.5 追加 v1.66 演进行；文档头部 Spec 版本 v1.65 → v1.66 | 要求 4 |
| `reports/weak-model/units-hint-r2-20261215.md` | 本报告 | 要求 4 |

**未碰**（边界写死）：`stratix_mission_update` 的字段白名单语义（给 draft 补 units 是另一个缺口）；
`packages/`、`src/core/`；`stratix_mission_decompose` 的 `children[].units`（本单只管 create）。

## 三、解析口径（四条，顺序即优先级）

1. **名册里真实存在的单位 id** ⇒ 原样当战场单位用（不改名、不猜、不纠错）。
2. **`character_` 前缀** ⇒ 当**角色 id** 解析：精确 id 命中 ⇒ 唯一；否则按**角色名**或 **id 前缀**匹配
   —— 一个都没匹配上 ⇒ **解析不到**（拒，列候选 id）；匹配到多个 ⇒ **不唯一**（拒，列候选 id）；
   唯一命中 ⇒ 映射成它的战场单位（`unit_character_<同一尾号>`，取名册里那个单位 id 本身，不是拼出来的）。
3. **`unit_` 前缀** ⇒ 当战场单位 id 用；**战场上没有的仍按 core 既有口径静默剔除**并在 `dropped_units` 报数
   （这条既有语义本单**不改** —— 改了会掀动一堆既有断言，且不在 SPEC 的活里）。
4. **其它形状**（既不像单位 id 也不像角色 id）⇒ **明确拒绝**（`invalid_arguments`，hint 指名该传什么）。

why 只有"唯一命中"才映射：猜错一次就是一条编错人的单 —— 宁可退回让调用方写全 id。

**why 判定用 `unit_` 而不是只认 `unit_character_`（这一条我按现场事实做了取舍，写在这里备查）**：
core 的角色→单位投影恒是 `unit_<角色 id>`（`src/core/character/unit-projection.ts` 的 `CHARACTER_UNIT_ID_PREFIX = 'unit_'`），
`unit_character_` 只是"角色 id 本身是 character_ 前缀"时的那一种**现场形态**（本部署的角色都由 core 生成
`character_<时间戳>_<序号>` ⇒ 单位 id 就是 `unit_character_…`）。若把 `unit_` 开头、但不是 `unit_character_`
的单位 id 一律判错，会误伤两种真实用法：① 仓内既有夹具与用例（`unit_kimi` / `un_xxx`）；
② 走 `roster-materializer` 物化的项目默认角色（角色 id = `<roleId>_<instanceId>` ⇒ 单位 id 也不是
`unit_character_` 形态）。所以：**错误文案与 schema 描述点名现场形态 `unit_character_`**（派单方照着去
`stratix_registry` 查），**判定口径用真实前缀 `unit_` + 名册实存**（不拿文案形态当硬门槛）。
既有的"战场上没有的单位 id 静默剔除"口径也一并留着（不在 SPEC 的活里，改它会掀动既有断言）。

## 四、验证（合同命令 + 加测）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | ✅ 0 错 |
| `npx jest src/stratix-gateway/mcp --silent` | ✅ **70 套件 / 1111 例全过 / 0 挂** |
| `npx jest --silent --maxWorkers=4`（全量） | ✅ 824 套件 / 12870 例过；**1 例挂 = `gateway-boot-health-sequence.test.ts` 的 5 秒启动时序钉子**，单独重跑即过（并行负载下的计时抖动，与本单无关：本单没碰 app / 启动链） |
| `npx eslint <改动的 4 个源文件>` | ✅ 本单新增/改动行 0 错；余下 3 条 `import/order` 是**基线既有**（`mission.ts:102` 的 worker-record、`types.ts:48-49` 的两个 type import —— 均不在本单 diff 内） |

新增用例逐条（`mission-units-hint.test.ts`）：

| # | 用例 | 钉住的事实 |
|---|---|---|
| ① | units 传对象数组（**经注册表包装的 handler**，与生产同一条 schema 门路径） | `invalid_arguments`；hint 含 `unit_character_` 与 `stratix_registry`；名册里一条任务都不留 |
| ① | units 传 `'砚青'`（不像单位 id 的形状） | `invalid_arguments`；message 含"不是战场单位 id"；hint 同上；零副作用 |
| ② | units 传 `'character_1753000000000_1'`（唯一命中） | 编组真的落到 `unit_character_1753000000000_1` 且 `phase=running`；`units_mapped` 逐字钉住 |
| ② | 角色 id 与战场单位 id 混传 | 两条都派出去；只记一条映射 |
| ③ | 角色 id 名册里查不到 | `invalid_arguments`；`details.candidates` 列出名册里的角色 id；**零副作用（不落 draft）** |
| ③ | 角色 id 前缀相同（匹配到 3 个） | 拒；候选 id 三个都列出；不替调用方挑一个 |
| ③ | **同名多个**（名册里几个角色共用一个名字） | 拒；候选 id 列出 |
| ③ | 角色在名册但没有对应战场单位（没上场） | 拒（不指派一个不存在的单位） |
| ④ | `unit_ghost`（既有口径） | 仍静默剔除、`dropped_units=1`；没发生映射就不出 `units_mapped` |

## 五、未验证 / 已知缺口（如实列出）

1. **真机未冒烟**：本单只做了单测 + 全量 jest，没起真机 gateway 打真 `stratix_mission_create`
   （现场名册的角色 id 形态需以真机 `stratix_registry` 的 `units` 段为准 —— 本单对"名册里真实存在的单位 id"
   一律原样放行，不依赖任何前缀假设）。
2. **`stratix_mission_decompose` 的 `children[].units` 未做同样处理**：拆解子任务的 units 仍是旧口径
   （角色 id 进去会静默落 draft）。SPEC 的活只写了 create，本单**没有顺手扩**（越界改另一件工具的语义）。
3. **`stratix_mission_update` 仍改不了 units**：给 draft 补 units 的缺口原样留着（边界写死：本单不改字段白名单）。
4. **`unit_` 前缀但战场上没有的单位 id 仍静默剔除**：既有口径未动（SPEC 只要求"character_ 解析对 / 拒得明"）。
   同理，`unit_` 前缀但**不是** `unit_character_` 形态的单位 id（`unit_kimi` / 物化角色的 `unit_<roleId>_<instanceId>`）
   仍**照收**（见 §三 的取舍说明：现场形态只写进文案，判定用真实前缀 + 名册实存）。
5. **`argumentHints` 是新增的 spec 字段**：目前只有 `stratix_mission_create` 用它；其余工具行为逐字未变
   （没声明这个字段的 spec，hint 拼装结果与之前完全一致）。
