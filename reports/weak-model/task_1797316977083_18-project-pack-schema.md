# Pack schema：ProjectTypePack 类型 + 校验器 + 通用工坊 fallback（task_1797316977083_18）

> 角色：观澜（claude-code 通道 · 受控实验执行员）· 任务号：task_1797316977083_18
> 分支：`stratix/task_1797316977083_18` · 未 push、未开 PR、未 merge、未写主检出。
> 开工时在该目录里实测的输出（原样贴出）：
>
> ```
> $ pwd
> /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797316977083_18/worktree
> $ git rev-parse --abbrev-ref HEAD
> stratix/task_1797316977083_18
> $ git log --oneline -1
> e5be469f Merge task_1797315487323_12: 性能基线 M0 报告（验潮/minimax，零代码…）
> ```

## 1. 一句话

按 INTERACTION-LAYER §I 的数据形状落了「项目类型包」的**纯数据形状层**：`src/core/project-pack.ts`
（类型 + 运行时校验器 + 缺省回落）+ `src/core/__tests__/project-pack.test.ts`（36 条用例）。
**只含三样**（任务类型词表 / 设施配方 / 成果查看），**不含流程模板、不含 personaTemplates**，
**不接线**（task-engine / runtime / world / hud / gateway 一个字没动）。

## 2. 交付文件（写范围自证）

```
$ git status --porcelain
?? reports/weak-model/task_1797316977083_18-project-pack-schema.md
?? src/core/__tests__/project-pack.test.ts
?? src/core/project-pack.ts
```

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/core/project-pack.ts` | 764 | 类型（ProjectTypePack / KindDef / FacilityDef / ViewerDef / BuildingRecipe / LayerPick / PackBuildingLayer）+ 校验器 + 回落 |
| `src/core/__tests__/project-pack.test.ts` | 293 | 合法包放行 / 坏包逐条拒收 / 三个缺省口落通用工坊 |
| `reports/weak-model/task_1797316977083_18-project-pack-schema.md` | 本文件 | 工作报告 |

`src/core/types.ts` 未改、`packages/task-engine/**` 未改、其它任何文件未改（`git diff --stat` 为空，
三个文件全是新增）。既有用例不删不 skip 不放宽。

## 3. 形状与权威口径

| 口径 | 出处（行号） | 本单落法 |
|---|---|---|
| 包只含三样（硬约束） | `reports/design/task-214/concepts/INTERACTION-LAYER.md:579-581` | `ProjectTypePack` 只带 kinds / facilities / viewers |
| §I.1 数据形状 | 同上 `:586-608` | 逐字段照抄；`personaTemplates` **不建**（见 §7） |
| §I 缺省口径「通用工坊」 | 同上 `:611` | `resolveKindOrFallback` 三个缺省口都落「通用工坊」 |
| §H.2 `BuildingRecipe` | 同上 `:528-535` | 本文件内定义（core 不得反向依赖 world） |
| 工序链自下而上投影、包不预置顺序 | `docs/UBIQUITOUS-LANGUAGE.md:129` | 包里**没有**流程/顺序字段；`facility.order` 只是街区内槽位序，注释写明 |

### 3.1 校验规则（坏包逐条拒收，错误带字段路径）

| 段 | 规则 | 错误码 |
|---|---|---|
| 顶层 | `id` / `name` / `version` 必填非空；`version` 只当字符串看，不解析语义 | `missing_field` / `empty_string` / `wrong_type` |
| ① 任务类型词表 | `kinds` 非空；`kind` 字符串唯一；`label` 必填；`icon` 可选 | `empty_list` / `duplicate_kind` / `missing_field` |
| ② 设施配方 | `servesKinds` 每项必须指向本包词表内已定义的 kind（悬空引用拒收）；`order` 有限数值；`slotCapacity` 正整数、缺省 4（缺省合法，非正整数/非整数拒收）；`recipe` 按 §H.2 校验，`footprintPx` 恒 48 | `dangling_kind_reference` / `not_finite_number` / `not_positive_integer` / `invalid_footprint` / `missing_layer` |
| ③ 成果查看 | `match` 的 mime / ext 至少一项非空；`open` 只允许 `in-app-html` / `image-preview` / `video-preview` / `report-render`；`withAgentChat` 可选 | `empty_list` / `invalid_enum` |
| 全体 | 包内 id 唯一（设施配方与成果查看共用一个 id 空间） | `duplicate_id` |

校验器**一次列全所有问题**（不短路、不藏错），每条错误带 `path`（如 `facilities[0].servesKinds[1]`）
与一句指明字段的 `message`；坏包**不半放行**（`ok=false` 时不返回 `pack`）。

### 3.2 缺省口径：通用工坊

- `resolvePackOrDefault(pack)`：合法包原样返回；坏包 / 缺包 ⇒ 内置缺省包（本身是**合法包**，回落不产出坏数据）。
- `resolveKindOrFallback(pack, kind)`：kind 在词表里且有设施承接 ⇒ 那个设施（多个承接取 `order` 最小者，
  并列取包内先出现者，确定性）；**kind 不在词表 / kind undefined / 整包缺失 / 包是坏包** ⇒ 每包内置的
  「通用工坊」设施。三个缺省口**都不抛**。
- **绝不从 prompt 猜类型**：kind 只认词表，空白串也落通用工坊（用例逐条钉死）。

## 4. 过程中的一个真问题：LAW-5 契约同名

第一版把 §H.2 的层名原样导出（`BuildingLayer` / `BUILDING_LAYERS`），全量 jest 直接红：

```
✕ 铁律 LAW-5：未豁免违规为 0（有违规 = 测试失败）
  + "src/world/appearance/building-part-registry.ts:133 BUILDING_LAYERS"
  + "src/world/objects/building-layer.ts:222 BuildingLayer"
```

原因：core 域任一文件的顶层导出名在**全仓**不得有第二处独立定义（`src/architecture/law-scanner.ts:597`
「契约单一事实源」），而这两个名字已被 world 层占用（`building-layer.ts:222` 是同名**类**）。
core 又不得反向依赖 world（`src/core/README.md`「Forbidden」），所以**改名**而不是复用：
本文件用 `PackBuildingLayer` / `PACK_BUILDING_LAYERS`，**形状照 §H.2 不变**，注释里写明为什么改。
改名后全量 jest 归零。（第一个失败的套件是 `src/architecture/__tests__/architecture-laws.test.ts`。）

## 5. 门禁实测（原样输出 + 真实耗时）

| 门禁 | 命令 | 结果 | 耗时 |
|---|---|---|---|
| 类型 | `npm run -s typecheck` | exit 0，0 错误 | 13.1s |
| 类型（测试面） | `npm run -s typecheck:tests` | exit 0，0 错误 | 22.5s |
| 聚焦用例 | `npx jest src/core/__tests__/project-pack.test.ts --silent=false` | `Tests: 36 passed, 36 total` | 3.9s |
| 全量用例 | `npx jest --silent --maxWorkers=4 --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" "mcp/__tests__/character-edit" "sandbox-whitelist"` | `Test Suites: 1 skipped, 804 passed, 804 of 805 total` / `Tests: 19 skipped, 12615 passed, 12634 total` / FAIL 行数 **0** | 1m44s |
| Lint | `npx eslint src --max-warnings 200` | `✖ 24 problems (21 errors, 3 warnings)` —— **全部落在 13 个既有文件**（见下） | 29.7s |
| Lint（本单新文件） | `npx eslint src/core/project-pack.ts --max-warnings 200` | exit 0，零输出 | — |

全量 jest 原样尾段：

```
Test Suites: 1 skipped, 804 passed, 804 of 805 total
Tests:       19 skipped, 12615 passed, 12634 total
Snapshots:   1 passed, 1 total
Time:        103.853 s, estimated 127 s
```

**关于 eslint 那 21 个 error**：全在本单**未触碰**的既有文件里（`git status` 只有三个新增文件），
是仓里的既有基线（`import/order` 类），不在本单写范围、也不由本单引入 —— 原样记录，不代改：

```
src/app/main/main-entry.ts
src/app/services/cli-transport/runtime.ts
src/app/services/task-service.ts
src/core/store.ts
src/hud/screens/settings-screen.ts
src/stratix-gateway/index.ts
src/stratix-gateway/mcp/context.ts
src/stratix-gateway/mcp/server.ts
src/stratix-gateway/mcp/tools/eval.ts
src/stratix-gateway/mcp/tools/mission.ts
src/world/objects/replay-priority.ts
src/world/objects/task-building.ts
src/world/scenes/BattlefieldScene.ts
```

（`src/core/store.ts` 出现在列表里也是**既有**问题：本单没碰它，`git status` 可证。）

## 6. 明确**没做**的事（本单不接线）

- 不改 `packages/task-engine/**`：任务类型词表、`resolveTaskKind`（`packages/task-engine/src/types.ts:279-295`）
  一字未动；本文件的 `FALLBACK_KIND = 'general'` 与 task-engine 的 `DEFAULT_TASK_KIND` 同值但**不 import**
  （core 数据形状层不依赖任务契约包，注释里写明口径对齐）。
- 不改 `src/core/types.ts`（本单的类型**不在**总线契约面再导出，LAW-5 也不许 core 内同名第二处定义）。
- 不改 runtime / world / hud / gateway；新文件**零 import**（纯数据 + 纯函数）。
- 不预置开发 / 教学 / 漫剧 / 调研四包内容：那四包各带各的词表与美术素材，属**内容**不属数据形状层；
  本单只保证「包没了也不会炸」。

## 7. 存疑 / 需升级（不私自扩形状）

1. **§I.1 形状里带着 `personaTemplates?`（`INTERACTION-LAYER.md:593`），与同节硬约束「包只含三样」
   （`:579-581`）自相矛盾。** 本单按 SPEC §1「不含 personaTemplates（本单不建该字段）」**没建**这个字段
   —— 停手条款（§5「考据后发现三样之外还有必须进包的字段」）**未触发**：本单实现这个任务并不需要它，
   人设模板归名册模板化单。但这条文档内部张力列出来给 owner 拍板。
2. **SPEC 引用的 `OWNER-REVIEW-2026-12-14.md` §十九（:207）在本仓不存在**：该文件在
   `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md`，**全文只有 168 行、止于 §十五**，
   没有 §十九。SPEC 已把该更正的口径复述在正文里（依据 = INTERACTION-LAYER §I，示意图条目不采纳），
   本单照此执行；此处只作事实记录，指向的章节号与实际不符。
3. **§I.1 的 `FacilityDef.slotCapacity` 缺省 4 与 `§I.3` 的表格**（`:611` 缺省口径）在实现里的落法：
   缺省 4 记在**校验器**（缺省合法、显式非正整数拒收），回落设施自带 4。

## 8. 术语自查

全篇用「任务类型词表 / 设施配方 / 成果查看 / 通用工坊」，未自造同义词（未出现「项目类型模板 / 建筑类型表 /
成果渲染器 / 默认工坊」等说法）。
