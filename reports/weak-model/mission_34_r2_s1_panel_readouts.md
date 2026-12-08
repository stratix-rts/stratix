# 交付报告 · mission_1796731602908_4 S1（R2 返修）· Agent 面板读数诚实化：战力下掉 / 能力未评估写原因 / 取消选择统一

- **执行者**：筑衡（OpenClaw 通道 worker）· 任务 `task_1796731727998_3`
- **自报模型标识**：`newapi/glm-5.4`（取自运行时上下文 Current model identity）
- **运行时**：`node v23.11.1` / `npm 10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，实测输出原样）
- **分支 / 基线**：`autopilot/mission-34-r2-s1-panel-readouts`，基线 `origin/master` = `fa10734b`；开工时 `git log fa10734b..origin/master` 为空（**无漂移**），`git diff --stat fa10734b..HEAD` 为空（上一轮零改动，从基线新起）
- **时间戳（系统 `date -u`，UTC；耗时以 Stratix 时间戳为准）**：开工后第一条命令 `2026-12-08T12:08:59Z`；最终验收轮 `START 2026-12-08T12:25:22Z` → `END 2026-12-08T12:27:43Z`
- **轮数**：本轮是 mission_34 的 R2 返修第 1 片；一次通过率：待父会话复核
- **禁止动作**：未 push / 未开 PR / 未 merge / rebase / amend，未写主检出；`.long-run-agent/` 未动

---

## 0. 偏差与需父会话裁决（先看这里）

1. **合同未点名的既有用例改了输入，断言未动**：`src/hud/__tests__/agent-catalog.test.ts:266`「选中单位的读数变了 → 签名变」。合同 §2① 要求删掉签名里的 `unit.power`，而这条用例拿 power 5→6 当「读数变了」的样本 —— 按 §3「其余断言一律不动」原样保留必红。做法：样本换成 `status: 'idle' → 'busy'`，断言 `expect(after).not.toBe(before)` 一字未改；另在 `:278` 新增对照例「战力变了 → 签名不变」。两组结果：**不改输入** ⇒ 该用例红（power 已不进签名）；**改输入** ⇒ 绿（最终轮 98/98）。没有放宽断言、没有 skip、没有删断言。
2. **`missingUnit()` 里的 `power: 0` 没删**（合同 §2① 写了「未知单位行里的 power」）：`UnitView.power` 是必填字段（`src/core/types.ts:270`），合同同时要求「不许改 core 契约」⇒ 两条互斥，保留并在 `agent-catalog.ts:489` 加注释说明它不是读数。
3. **能力未评估的原因分句与合同建议措辞不同**：合同建议「能力探测只在评测时跑，结果不写回单位档案」，复核为对本读数**不成立**（见 §2②）⇒ 按合同「不真就改成真的原因」改写。
4. **编组行 `row-meta`**：合同写「只留任务那一段；没有任务时的呈现保持原逻辑」。原逻辑是「战力 N」常驻 + 可选「 · 任务标题」。去掉战力后没有任务就没有内容 ⇒ 不渲染该 span（不补占位文案）；分隔符「 · 」只对「战力 N · 任务」有意义，一并去掉。
5. **能力未评估框加了 `.empty-note`（左对齐，`agent-panel.ts:300`）**：文案从 2 字变 45 字，宽屏 318px 内容区里折 2 行，`.empty` 的居中对多行长句两头都是毛边。合同没明说的样式微调，父会话可在图上否决（去掉该 class 即回居中）。
6. **行按钮没有 `title`**（合同「若有也同步」⇒ 没有，未新加）。
7. **A/B 图我没有做过视觉判断**：本轮模型不支持看图（`read` PNG 返回 `Current model does not support images`）。图是真浏览器截图，几何有探针读数（§6），但「好不好看」没评 —— 请父会话真看图。
8. 夹具调试记录：首版夹具的 toggle 写错（移出后又加回），导致「点 remove → 无选中态」一步超时；修正为逐个 toggle 并把选择集改成按连接持有后重跑，两侧均 exit 0。最终证据全部来自重跑那一轮。

---

## 1. 改动文件清单

| 文件 | 改了什么 |
|---|---|
| `src/hud/panels/agent-catalog.ts` | 删 `UnitDetailModel.power` / `UnitRowModel.power` 及 `toDetail` / `toRow` 构造；删签名里的 `unit.power`；新增导出常量 `CAPABILITIES_UNEVALUATED_TEXT`（`:124`）；改准文件头（`:5`）、`missingUnit`（`:489`）、`remove` 文档（`:507`）、签名文档（`:618`） |
| `src/hud/panels/agent-panel.ts` | 删详情区「战力」fact；删行内「战力 N」；`.empty-note`（`:300`）；未评估态渲染「状态 + 原因」+ `data-state="unevaluated"`（`:1139`）；两处 remove 按钮文案「取消选择」（`:1084` 详情、`:1182` 编组行）；删掉错挂在 `renderTaskApproval` 上的重复注释，改准 `renderCapabilities` 的注释（`:1132`） |
| `src/hud/__tests__/agent-catalog.test.ts` | §3 逐条；新增 1 条签名对照例 |
| `src/hud/__tests__/agent-panel.test.ts` | §3 逐条；新增 3 条取消选择闭环 / 文案统一用例；引入 core 真实选择状态机 `applySelectionAction`（`:14`）做裁决替身 |
| `reports/ui-ab/agent-panel/`（新） | `ab-fixture.mjs` / `ab-dev.mjs` / `ab-capture.mjs`、拼图 `ab-*.png` ×5、`capture/` 原图 24 张 + 几何 JSON 2 份 |
| `reports/weak-model/mission_34_r2_s1_panel_readouts.md`（新） | 本报告 |

未改且确认无需改：`src/hud/__tests__/agent-panel-pipeline.test.ts`（`:28` 的 `power: 72` 只是 `UnitView` 必填夹具字段，全绿）。未引入任何依赖。

---

## 2. 逐条回答

### ① 战力：最终结局 = **下掉**。依据

运行时没有任何真实战力来源，`UnitView.power` 在真实链路里恒为 0：

- 唯一的非测试写入点：`src/core/character/unit-projection.ts:46`（`toCharacterUnit` 写死 `power: 0`），文件头 `:10` 与 `:31` 写明「能力评估器未落地，不编造数值」。`src/core` 非测试代码里 `power` 只出现两处：契约字段 `src/core/types.ts:270` 与上述 `:46`。
- `src/app`：只有 dev 入口 `src/app/dev/hello-loop-entry.ts:42-45` 填了假数字（3 / 5 / 4 / 1）。
- `src/world`：只有 dev 场景 `src/world/dev/animation-dev-scene.ts:125`、`fx-dev-main.ts:107`、`speech-dev-scene.ts:73` 填假数字；`src/world/objects/unit-object.ts:68-70` 是透传 getter，`:134` 只是变更比对的相等判断，全仓没有任何消费者读这个 getter（`grep -rnE "[a-zA-Z_]\.power\b" src` 排除测试 / hud / 契约 / 上述两文件后零命中）。
- `src/stratix-gateway`：`grep` 零命中。

没有用等级 / 经验 / 六维冒充战力；core 契约、dev 入口、夹具都没动（三向 typecheck 绿即证）。

### ② 能力未评估：最终措辞 + task_217 复核

**最终措辞**（`agent-catalog.ts:124`，渲染在 `agent-panel.ts:1139`）：

> 未评估 —— 运行时还没有能力评估结果：能力评估器尚未落地，单位档案里没有能力数据

保留「未评估」四字 + 一个原因分句；有 `capabilities` 时的渲染分支未改。

**原因分句为什么不用合同建议的措辞**：合同建议「能力探测只在评测时跑，结果不写回单位档案」。复核结论：

- task_217 的「能力探测」探测的是 **agent CLI 适配器（Harness）的能力合同**，不是单位的六维能力。证据：`reports/agent-compat/task-217-01/probe.json` 的 `title` = 「三家官方 Harness 真实探测与版本样例」；`reports/weak-model/task-217-02-01.md` 标题「Adapter Manifest 能力合同与探测证据状态」；`reports/weak-model/task-217-03-02.md` 标题「角色屏「能力」tab（Adapter Manifest → 人读能力表）」。
- **task_217 不能作本读数的运行时数据源**：它描述的是 `AdapterCapabilities`（`src/app/services/cli-transport/manifest.ts:111` 起），与 `UnitCapabilitiesView`（`src/core/types.ts`，六维 + overall + level）是两份不同的合同；全仓没有任何代码把前者投影到 `UnitView.capabilities`。
- 「运行时没有写入点」属实：`grep -rnE "capabilities\s*[:=]|capabilities:" src`（排除测试与 hud）命中的全是 `AdapterCapabilities` / `AgentCapabilities` / MCP 能力 / 脚本上下文（`src/app/services/agent-manifest-client.ts:130`、`src/stratix-agent/EnhancedStratixAgent.ts:91`、`src/stratix-gateway/mcp/server.ts:311`、`src/app/services/project-context-loader.ts:309`），没有一处给 `UnitView` 写 `capabilities`；`toCharacterUnit` 也不写它。
- 所以真的原因是「能力评估器尚未落地」（`unit-projection.ts:10` 原话），不是「评测跑了但没写回」。合同里「产物是评测期报告」这半句对 task_217 本身成立，但和这个读数无关。

文案进常量并在注释里写明：评估器落地、开始写 `capabilities` 时要同步改这句。

### ③ 取消选择：语义复核 + 真的清空 + 其它取消途径

**语义复核**：两处按钮都是 `data-action="remove"` + `data-unit`，同走 `runAction('remove', unitId)` → `buildAgentCommand('remove', unitId)` → `{ type: 'unit.select', unitIds: [unitId], mode: 'toggle' }` → `src/core/runtime.ts:666-668` 把 mode 原样交给 `applySelection` → `src/core/unit/selection.ts:63-81` 的 `resolveUnitIds`（toggle：命中 delete、未命中 add）。同一条命令、同一个处理器 ⇒ **语义相同：把该单位从当前选择里去掉**。旧文案「移出选择 / 移出编组」只是叫法不同，不存在列表行语义不同的情况 ⇒ 可以统一。

**single 模式下是否真的清空**（各说各的证据）：

- 单测：`src/hud/__tests__/agent-panel.test.ts:308`。点详情「取消选择」→ 断言派发的命令是 toggle（不是 `selection.reset`、不是 set 空集）→ 用 **core 真实状态机** `applySelectionAction` 裁决这条命令，得到 `unitIds = []`、`revision + 1` → 喂回面板 → `mode === 'empty'`、summary「未选中单位」、无详情、无 remove 按钮。配套：`:287`（编组 3 → 2 仍是编组）、`:343`（编组 2 → 1 切到 single 详情）、`:359`（两处文案统一、旧文案不再出现）。core 自己的既有用例 `src/core/__tests__/selection.test.ts:95`「已选中 → 移出」覆盖 toggle 命中移出。
- 真机：A/B 取证第 3 步（§6）。两侧点详情里的 remove 之后 summary 都变成「未选中单位」、remove 按钮数 0（`ab-wide-cancelled.png`；`capture/*-cancelled.png`）。

**其它取消途径：有，未新造全局快捷键。**

| 途径 | 位置 | 发什么 |
|---|---|---|
| Esc（HUD 侧；帮助浮层开着时先关浮层） | `src/hud/components/shortcuts/shortcut-catalog.ts:90-93`、`shortcut-manager.ts:188-190` | `{ type: 'unit.select', unitIds: [], mode: 'set' }` |
| 命令面板「取消选择」（有选择才可用） | `src/hud/panels/command-catalog.ts:80`、`:170`；`src/hud/lib/command-registry.ts:364-366` | 同上载荷形态 |
| 画布点空地 / 拖空框（零命中即清空） | `src/core/runtime.ts:985-989`；用例 `src/core/__tests__/runtime.test.ts:511`；`src/world/scenes/BattlefieldScene.ts:1526` | `unit.click` → `set` 空集 |

补充两点如实报告：world 侧 Esc 是镜头归位（`src/world/scenes/BattlefieldScene.ts:622`、`:1855`），不是取消选择；`selection.reset`（`src/core/types.ts:1914`、`src/core/runtime.ts:673`）是设置页「重置编组」（清选择 + 清编组槽位），不算面板的普通取消途径。

---

## 3. 既有断言逐条（合同 §3 点名的全部照改，其余未动）

| 位置（改后行号） | 用例 | 改法 |
|---|---|---|
| `agent-catalog.test.ts:107` | 「状态 / 任务 / 成长 / 能力都映射到可渲染读数」 | 用例名去掉「战力」；`toMatchObject` 里删 `power: 5`；**加** `:137` `not.toHaveProperty('power')` |
| `agent-catalog.test.ts:195` | 「行只带能一眼扫完的读数：状态 / 任务标题」 | 用例名去掉「战力」；`toEqual` 里删 `power: 5`（全量比对，多出字段即红） |
| `agent-catalog.test.ts:244` | 「取消选择 → unit.select(toggle)：与 core 选择状态机同名同义」 | 只改用例名，命令断言不变 |
| `agent-catalog.test.ts:266` | 「选中单位的读数变了 → 签名变」 | **合同未点名**，见 §0.1 |
| `agent-panel.test.ts:168` | 「未选中 → 空态引导；单选 → 详情（名称/状态/任务/成长/能力）」 | 用例名去掉「战力」；`toBe('72')` 改为 `[data-role="power"]` 为 null + 详情文本不含「战力」 |
| `agent-panel.test.ts:196` | 「多选 → 编组列表：每行带状态徽标、在办任务（无任务不渲染读数段）」 | 用例名去掉「战力」；`toContain('战力 72')` 改为 `not.toContain('战力')`；加两条：有任务的行 meta = 任务标题、无任务的行不渲染 `.row-meta` |
| `agent-panel.test.ts:237` | 「能力数据缺失时显示「未评估 + 原因」，不拿战力冒充六维」 | 断言含「未评估」+ 正则钉住原因分句 + 等于常量 + `data-state="unevaluated"`；仍断言不出六维条（`[data-cap]` 0 个、`cap-level` 为 null；原用例标题写了但没断言，这次补上） |
| `agent-panel.test.ts:287` | 「「取消选择」→ unit.select(toggle)，只带被点的那个 id（编组行按钮）」 | 用例名改；命令断言不变；追加裁决后状态与编组行数断言 |
| `agent-panel-pipeline.test.ts` | — | 跑过全绿，未改 |

---

## 4. 新增用例（4 条，94 → 98）

- `agent-catalog.test.ts:278`「战力变了 → 签名不变」
- `agent-panel.test.ts:308`「single 模式点「取消选择」→ 派发 toggle → core 状态机清空选择 → 面板回到无选中态」
- `agent-panel.test.ts:343`「编组只剩 2 个时取消其中一个 → 选择降为 1 个，面板切到 single 详情」
- `agent-panel.test.ts:359`「详情按钮与编组行按钮的 remove 文案统一为「取消选择」，旧文案不再出现」

---

## 5. 验收命令与退出码（最后一次代码改动之后，按派单顺序）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| V1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | **0** | 三段都过 |
| V2 | `npx jest <三份单测> --runInBand` | **0** | `Test Suites: 3 passed, 3 total` · `Tests: 98 passed, 98 total`（改前基线 94 passed） |
| V3 | `npx jest src/architecture --runInBand` | **0** | `Test Suites: 4 passed, 4 total` · `Tests: 27 passed, 27 total` |
| V4 | `npx jest --maxWorkers=4` | **0** | `Test Suites: 1 skipped, 528 passed, 528 of 529 total` · `Tests: 19 skipped, 8585 passed, 8604 total`（skipped 为既有的 web_search / httpbin 用例，与本单无关） |
| V5 | `git diff --check` | **0** | 无输出；暂存后再查 `git diff --cached --check`，结果见提交前核对 |

V4 之前：`nproc` = 20，`uptime` load average 5.08 / 5.66 / 4.21（`2026-12-08T12:26:12Z`），未与其它重命令并行。

---

## 6. A/B 证据（真实浏览器）

- **夹具**：`reports/ui-ab/agent-panel/ab-fixture.mjs` —— world-sync 假服务，4 个单位：`unit_alpha`（关联角色 · 忙碌 · 在办任务 + 队列）、`unit_bravo`（关联角色 · 空闲）、`unit_gamma`（无角色 · 离线）、`unit_delta`（异常）；`power` 全 0、`capabilities` 全缺省（照真实运行时）。命令面按 core 语义裁决 `unit.select` 并回新快照，选择集按连接持有。
- **两侧**：A = `git archive origin/master | tar -x -C /tmp/m34-base`（`fa10734b`，node_modules 软链），vite `7842`；B = 本 worktree，vite `7843`；共用夹具 `7841`。chromium headless（`/usr/bin/chromium`），1440×900 / 640×1200，deviceScaleFactor 2。两侧 `pageerror` / console error 均为 0。
- **交互路径（两侧逐字相同）**：首帧编组列表（选中 3 个）→ 点 `unit_alpha` 行「查看详情」→ 详情展开（选中 1 个）→ 点详情里的 remove → 无选中态。窄屏两版都摘掉 `data-rts-overview`（否则 ≤720px 的媒体查询把左栏藏掉，条件对称）。

| 拼图 | 尺寸 | 证明什么 |
|---|---|---|
| `ab-wide-detail.png` | 1376×824 | 1440 详情展开：A 有「战力 0」格、按钮「移出选择」、能力只写「未评估」；B 无战力格、按钮「取消选择」、能力是「未评估 + 原因」两行 |
| `ab-wide-group.png` | 1376×496 | 1440 编组列表：A 每行「战力 0 · …」+「移出编组」；B 行内只剩任务标题 +「取消选择」 |
| `ab-narrow-detail.png` | 2560×824 | 640 详情展开：窄屏下原因句一行放得下、不溢出 |
| `ab-narrow-group.png` | 2560×472 | 640 编组列表：同上，行内无溢出 |
| `ab-wide-cancelled.png` | 1376×386 | 两侧点 remove 后都回到「未选中单位」（③ 的真机证据） |

原图 24 张与几何读数在 `reports/ui-ab/agent-panel/capture/`（`ab-capture-before.json` / `ab-capture-after.json`）。

**几何读数**（真浏览器量得，before = after 的项写成「同」）：

| 读数 | 1440 宽 | 640 宽 |
|---|---|---|
| `.panel` scrollWidth / clientWidth | 318 / 318（三态、两版全同） | 638 / 638（同） |
| 面板内横向溢出元素数 | 0 | 0 |
| 详情态 `.panel` 高 | A 368.1 → B 364.1（少一格战力 −21，能力框 +16.8） | A 368.1 → B 347.3 |
| 编组态 `.panel` 高 | 204.4 / 204.4 | 192.4 / 192.4 |
| 无选中态 `.panel` 高 | 149.4 / 149.4 | 149.4 / 149.4 |
| `[data-role="power"]` | 详情态 A 有（文字「0」）/ B 无；其余态两版都无 | 同左 |
| 详情区 fact 标签 | A `战力 / 任务 / 成长 / 队列` → B `任务 / 成长 / 队列` | 同左 |
| `[data-role="capabilities"]` 文字 | A「未评估」（1 行，294×50.8，居中）→ B「未评估 —— 运行时还没有能力评估结果：能力评估器尚未落地，单位档案里没有能力数据」（2 行，294×67.6，左对齐） | A 同左；B 一行，614×50.8，左对齐 |
| remove 按钮文字 | 编组 A `移出编组 ×3` → B `取消选择 ×3`；详情 A `移出选择` → B `取消选择`；两版 `title` 都是 null | 同左 |
| 行内 `row-meta` | A `战力 0 · 契约测试与门禁` / `战力 0` / `战力 0` → B `契约测试与门禁` / 无 / 无 | 同左 |
| 旧文案残留（shadow DOM 全文） | A：编组含「移出编组」、详情含「移出选择」→ B 两处都 false | 同左 |

说明：宿主 `strat-agent-panel` 的 `scrollWidth / clientWidth` 读数是 0 / 0 —— `:host { all: initial }` 让宿主成为无自身盒的行内元素，有意义的宽度在 `.panel`（上表第一行）；宿主外接矩形与 `.panel` 一致（1440 下 320 宽，640 下 640 宽）。

---

## 7. 变异抽检（写报告前做；5 处全杀，源码已 `read == 写前原文` 校验还原）

| 变异 | 改坏位置 | 结果 | 被哪条咬住 |
|---|---|---|---|
| M1 | 签名加回 `unit.power` | 1 failed / 88 passed | `战力变了 → 签名不变` |
| M2（校准用，已知会被杀） | `remove` 的 mode 改 `set` | 4 failed / 85 passed | catalog `取消选择 → unit.select(toggle)`、panel `「取消选择」→ …`、`single 模式点「取消选择」…`、`编组只剩 2 个…` |
| M3 | 未评估文案去掉原因分句（只剩「未评估」） | 1 failed / 88 passed | `能力数据缺失时显示「未评估 + 原因」…` |
| M4 | 详情按钮文案改回「移出选择」 | 3 failed / 86 passed | `single 模式点「取消选择」…`、`编组只剩 2 个…`、`详情按钮与编组行按钮的 remove 文案统一…` |
| M5 | 编组行 meta 加回「战力 0 · 」 | 1 failed / 88 passed | `多选 → 编组列表…` |

每轮跑的是 catalog + panel 两份（合计 89 条）；无 `Test suite failed to run`。

---

## 8. 已知限制

- **视觉评审未做**（见 §0.7）：左对齐的能力说明框、编组行去掉战力后只剩任务标题的观感，都只有几何证据，没有视觉结论。
- **编组行的行级按钮叫「取消选择」可能有歧义**：在编组列表里，一行上的「取消选择」可能被读成「取消整个选择」，实际只移除该行。已按合同统一，未擅自加 `title`；若评审认为需要，加一行 `title="从当前选择里去掉这个单位"` 即可。
- 未评估原因句里「能力评估器尚未落地」是对当前产品状态的事实陈述；评估器落地后要同步改 `CAPABILITIES_UNEVALUATED_TEXT`（常量注释已写明），否则部分单位没有能力数据时会显示过时原因。
- A/B 取证为量几何在两版都摘掉了 `data-rts-overview` 属性（窄屏下否则左栏被媒体查询藏掉）；这只影响取证条件，不影响面板自身布局。
- 本单未做 ④聚焦、⑤派任务合同式、⑥上下文开关（合同禁止顺手做）。
