# task_228 调研 R1：service 运行期角色写点 —— 只读定位 + 实现方案

（转圈）验潮接单。只读调研，没改任何源码 / 测试 / 文档，只新建本文件。

## 0. 开工核对

- 分支 `autopilot/mission-228-research`，HEAD = `origin/master` = `80890f6b`，`git log HEAD..origin/master` 为空 ⇒ **基线无漂移**；worktree 起始 `git status --short` 为空。
- 运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v` = **v23.11.1**（`.mise.toml` / `.nvmrc` 同钉 23.11.1）。
- **必读缺口（如实）**：`docs/MISSION-GOVERNANCE.md` **不在基线上**（`git cat-file -e origin/master:docs/MISSION-GOVERNANCE.md` 报「不在 origin/master 中」；该文件只在 `docs/product-atlas` 分支，最新提交 `6f6f40f8` 不是 HEAD 祖先）。只在那条分支上看了标题：§9「状态机与管理逻辑向 LRA 学什么」、§10「悬赏认领与自造任务」—— 与角色写点无直接关系，正文**未读**，不下结论。
- `docs/ARCHITECTURE.md` 是通用文档（部署模式 A/B、Gateway 配置），标题里**没有** service 拓扑角色写面 / world-sync 的章节；`docs/WORLD-SYNC.md`、`docs/SERVICE-SPLIT-PLAN.md` 存在但本轮**未细读**（不确定）。

## 1. 现状证据表

| 写命令 | core 处理位置 | 落 service 存储？ | 丢失发生在哪一步 |
| --- | --- | --- | --- |
| `character.create` | `src/core/runtime.ts:816-828` → `src/core/character/manager.ts:391`（只 `store.setState`，`:410`） | **否**（manager 无 IO；新建的视图**不带 `instanceId`**，`manager.ts:421-434`） | 切走：`src/app/services/persistence/instance-loader.ts:242`（enter 全量替换）/ `:253`（exit 清空）；重启：`world-persist.ts:146-152` |
| `character.name.update` | `runtime.ts:803-805` → `manager.ts:653`（setState `:668`） | **否** | 同上 |
| `character.persona.update` | `runtime.ts:783-785` → `manager.ts:522`（`:525`） | **否** | 同上 |
| `character.appearance.update` | `runtime.ts:790-792` → `manager.ts:565`（`:576`） | **否** | 同上 |
| `character.contextEnabled.update` | `runtime.ts:796-798` → `manager.ts:617`（`:620`） | **否**（`runtime.ts:795` 注释说的「存档协调器顺 diff 落库」是渲染侧 `game-save-coordinator`，远程模式不跑，见 task-210-06 报告 §1） | 同上 |
| `character.model.update` | `runtime.ts:810-812` → `manager.ts:725`（`:740`） | **否**，且**库和快照都没有 model**：表结构 `src/app/services/persistence/game-save-dao.ts:161-182` 无 `model` 列；快照 `src/stratix-gateway/service/world-snapshot.ts:114-127` 无 `model` 键；两向翻译 `src/app/services/persistence/character-record.ts:72-124` 都不带 | enter / exit 替换 **+ 重启水合也丢** |
| `character.delete` | `runtime.ts:830-832` → `manager.ts:779`；`src/stratix-gateway/service/stratix-service.ts:337-346` 包一层调 `storage.deleteCharacter`（`service/storage.ts:199`、实现 `:656` → `capacity-limits.ts:321`） | **是**（全表唯一接通的写） | — |
| 经验 / 等级（`grantExperience`） | `src/app/services/progression-service.ts:69` → `manager.ts:467` | **否**（只落 `exp_events`，不回写 characters 的 level / exp） | 替换后读回旧等级 |
| Atlas 调动改归属 | `src/app/services/atlas-agent-move-service.ts:147-153` 直接 `setState` 改 `instanceId`；接线 `service/boot.ts:677-684` | **否** | 切回 / 重启读回旧归属 |

丢失链条（三步，均 file:line 已核）：

1. 写只进 store：manager 八个写方法全是 `store.setState`，无任何 IO（`manager.ts:410/470/525/576/620/668/740/782`）。
2. 切走：core 裁决 `runtime.ts:464`（`adjudicateProjectEnter`）在 `:493` 调 `loader.load` → `instance-loader.ts:242` `store.replaceEntities(snapshot)`。读侧 `instance-loader-node.ts:490-511` 是「store provider 先占位、库行按 id 补缺」—— 新角色不在库 ⇒ store 被换成别的副本后它彻底消失。exit 走 `runtime.ts:559` → `instance-loader.ts:253` 清空。
3. 切回 / 重启都救不回：store 里已没有、库里也没有。重启也救不回的原因：`world-persist.ts:146-152` 的 `onStateChange` 在 characters 引用变化后防抖 500ms（`:32`），用**此刻**的 store 建快照（`world-snapshot.ts:109-127`），而此刻 store 只装着新副本 ⇒ 快照档被改写成只剩新副本的角色（与 task-210-06 报告「已知边界 1/2」一致）。

附带的坑：新建角色不带 `instanceId`（`manager.ts:421-434`）⇒ **就算落库也落 `instance_id NULL`**（`character-record.ts:119` 只在视图带归属时写键），读侧 `COALESCE(instance_id, 'wsp_sandbox')`（`game-save-dao.ts:293-295`）会把它归进默认沙盒 ⇒ 在副本 B 里建的角色，切回 B 读不回、跑去沙盒。

## 2. 既有接缝清单

| 接缝 | 名字与位置 | 说明 |
| --- | --- | --- |
| 角色 DAO（写） | `upsertCharacters(db, records): void` `game-save-dao.ts:250` | 按 id 全字段覆盖；`instance_id` 冲突走 `COALESCE(excluded, 原值)`（`:267`）；不写 `role_id`、冲突不改 `created_at` |
| 角色 DAO（读） | `loadCharacters(db, { instanceId })` `game-save-dao.ts:296` | COALESCE 按副本过滤，`created_at` 升序 |
| 记录形状 | `PersistedCharacterRecord` `game-save-dao.ts:68` | 快照里的角色条目就是它（`world-snapshot.ts:75`） |
| 建表兜底 | `ensureGameSaveTables(db)` `game-save-dao.ts:161` | service 侧回写已在调 |
| 翻译（只有一份） | `characterViewToRecord(view, createdAt)` `character-record.ts:102`；`recordToCharacterView(record)` `:72` | 渲染侧与 service 侧共用，不许抄第二份 |
| 容量 / 级联 | `filterCharactersWithinCapacity(db, records)` `capacity-limits.ts:152`；`deleteCharacterCascade(db, ids)` `:321` | 新行守门、老行放行 |
| service 存储端口 | `ServiceStorage` `service/storage.ts:126`；角色相关现只有 `deleteCharacter?` `:199`（实现 `:656`） | 工厂 `createServiceStorage` `:405`，`src/stratix-gateway/index.ts:268` 建好 → `:291-292` `bootStratixService({ storage })` → `boot.ts:446` |
| **组合根写穿先例** | `createStratixService` `stratix-service.ts:331-346` | `characterBase` 外包一层 `deleteCharacter`：`result.ok` 才调 `storage.deleteCharacter`；注释原话「why 在组合根包一层（不改 core）」。包过的 `character` 同时注入 runtime（`:425`）与养成回路（`:460`） |
| core 结果面 | `manager.ts:100-209` 各 `*Result` | 成功分支都带 `character: CharacterView`，**除** `CharacterContextToggleResult` 只有 `enabled`（`manager.ts:172-177`） |
| HTTP 写路由先例 | `createStorageWriteRoutes` `service/storage-write-routes.ts:69`（`/chat` `:80`、`/exp-events` `:116`、`/tasks` `:156`） | 面向「壳」的 HTTP 写入口，**绕过 core 裁决**，角色写不该走这里 |
| Electron 侧先例（只读参考） | `game-save-coordinator.ts:135`、`:191-196` | 订阅 store、同 id 比引用 diff、只回写变化的档案 |
| 读回真相 | `createStoreCharactersProvider` `instance-loader.ts:102-110` + `loadCharacters` `instance-loader-node.ts:490-511` | 写穿之后读侧**不用改** |

为什么复用就够：一张 `characters` 表、一个 DAO、一份翻译，已经同时被 Electron 主进程、service 启动回写（`world-restore.ts:113`）、读侧共用。缺的只是「运行期写入口」，没有任何理由再立一套库。

## 3. 方案

**(a) 端口**：`ServiceStorage` 加一个 `upsertCharacters?: (records: readonly PersistedCharacterRecord[]) => number`（命名待定）。实现 = `ensureGameSaveTables` → `filterCharactersWithinCapacity` → DAO upsert；失败不抛只警告，口径照抄 `writeBackRestoredCharacters`（`world-restore.ts:113`）。

**(b) 注入点**：`stratix-service.ts:331-346` 的 `character` 包装层，从只包 delete 扩到 create / updateName / updatePersona / updateAppearance / updateContextEnabled / updateModel / grantExperience：调 base → `result.ok` → `characterViewToRecord(result.character, createdAt)` → `storage.upsertCharacters([record])`。**同步写**：命令返回时库已落，不依赖防抖窗口。storage 缺席时退回 `characterBase`（现状不变，Electron 拓扑零影响）。
- `createdAt`：`CharacterView` 没有这个字段（`world-snapshot.ts:101` 注释），DAO 冲突又不改 `created_at`（`game-save-dao.ts:255-268`）⇒ 包装层自己记「首见时刻」Map（与 `world-persist.ts:90` 同款）。
- 不确定：`updateContextEnabled` 结果不带 character，包装层得从 `store.getState().characters` 按 id 取；或者改 core 结果面加 `character`（动 core，不建议）。

**(c) 建档归属 —— 不确定，需父会话验证**：`createCharacter` 不带 `instanceId`。① 包装层落库时用 `store.getState().activeInstanceId ?? DEFAULT_INSTANCE_ID` 补归属（不动 core；但 store 视图仍无归属，`createStoreCharactersProvider` `instance-loader.ts:106-108` 仍把它当沙盒角色）；② core `createCharacter` 从 `current.activeInstanceId` 盖章（动 core，要查 `src/core/__tests__/character.test.ts` 是否钉住形状）。倾向 ②，读侧「缺省 = 沙盒」才不会把副本里建的角色漏出去。

**(d) 与 world-snapshot 的职责边界**：

| | 改后谁负责 | 依据 |
| --- | --- | --- |
| characters 运行期真相 | **SQLite**（写穿，同步、按 id） | 新端口 |
| missions 重启恢复 | 仍是快照（库里没有 missions 表） | `instance-loader.ts:71-73` |
| characters 重启恢复 | 快照退为「兜底 / 旧档迁移来源」，库为准 | 见下 |

启动顺序现状（`boot.ts:711-767`）：读快照 → 水合进 store（`:713`）→ `writeBackRestoredCharacters` 用快照**覆盖**库（`:723`）→ `restoreWorldFromDatabase` 只补 store 缺的 id（`:767`）。
风险：进程在 500ms 防抖窗口内被杀、或切副本后快照只剩最后那个副本 ⇒ 快照里的角色比库**旧**，`:723` 会把库里新改的名字覆盖回旧值，且 `:713` 先占位让 store 也停在旧值（MCP 读到旧名）。
建议：characters 改成「库为准」—— 回写只补库里缺的 id（insert-if-missing），store 水合角色时库行优先、快照角色补缺。
不确定 + 需父会话验证：这改了 task_210_06 的「快照先到先占」口径，`restart-recovery-enter.test.ts` / `default-sandbox-boot.test.ts` 是否钉住顺序。

**(e) task_210_06 副本隔离怎么保持**：靠 `CharacterView.instanceId` ↔ `instance_id` 列。写侧 `characterViewToRecord`（`character-record.ts:119`）只在视图带归属时写键，DAO 冲突 `COALESCE`（`game-save-dao.ts:267`）不清原值；读侧 `loadCharacters` COALESCE 过滤（`:293-295`）+ `createStoreCharactersProvider`（`instance-loader.ts:106-108`）双侧过滤，读出后统一盖章（`instance-loader-node.ts:539`）。**多副本不串写的关键**：每次写只 upsert 那一个角色 id（绝不做全量回写），别的副本的行碰不到。
不确定：Atlas 调动（`atlas-agent-move-service.ts:147-153`）改的是归属，不经过 manager 包装层 ⇒ 需在 `boot.ts:677-684` 处单独接一次写穿，否则切回 / 重启读到旧归属。

**(f) model 绑定**：库无列、快照无键、翻译不带（见 §1）。要让「改档不丢」覆盖 model，得加列（迁移兜底仿 `game-save-dao.ts:232` 的 v9 做法）+ `PersistedCharacterRecord.model` + 两向翻译 + 快照键。超出「复用现有 DAO、不动表」的范围 ⇒ **需父会话裁决是否纳入本单**（验收原文没点名 model，必读清单点了 `character.model.update`）。

## 4. 切片建议

套数经 `npx jest --listTests` 实测（node v23.11.1）：`service/__tests__` 24；`service/__tests__ + app/__tests__/persistence + remote-store/__tests__ + world-sync/__tests__` 82；`core/__tests__` + 5 个 persistence DAO 测试 47；全量 524。

| 片 | 写范围（文件清单） | 测试 | 验收命令 |
| --- | --- | --- | --- |
| S1 存储端口 | `src/stratix-gateway/service/storage.ts` | 改 `src/stratix-gateway/service/__tests__/storage.test.ts`（落库 + 读回、坏形状拒入、超容量拒入） | `npx jest --runInBand src/stratix-gateway/service/__tests__/storage.test.ts`（1） |
| S2 写穿包装 | `src/stratix-gateway/service/stratix-service.ts` | 新增 `src/stratix-gateway/service/__tests__/character-write-through.test.ts`（真 SQLite + 真 runtime + 总线命令；每条写命令一条 + 被拒不落库 + storage 缺席不报错） | `npx jest --runInBand src/stratix-gateway/service/__tests__/storage.test.ts src/stratix-gateway/service/__tests__/character-write-through.test.ts src/stratix-gateway/service/__tests__/stratix-service.test.ts`（3） |
| S3 端到端往返 | `src/stratix-gateway/service/boot.ts`（Atlas 调动写穿；若父会话采纳则调启动顺序）、`src/stratix-gateway/service/world-restore.ts` | 新增 `src/stratix-gateway/service/__tests__/character-roundtrip.test.ts`（真 boot：新建 / 改名 / 人设 / 外观 / 上下文开关 → enter B → enter A 读回；二次 boot 仍一致；多副本不串写） | `npx jest --runInBand src/stratix-gateway/service/__tests__ src/app/__tests__/persistence src/app/services/remote-store/__tests__ src/stratix-gateway/api/websocket/world-sync/__tests__`（82） |
| S3'（仅当采纳 (c)②） | `src/core/character/manager.ts` | 改 `src/core/__tests__/character.test.ts` | `npx jest --runInBand src/core/__tests__ src/app/__tests__/persistence/instance-loader.test.ts src/app/__tests__/persistence/game-save-dao.test.ts`（跑前重新 `--listTests` 核套数） |
| S4（父会话裁决后）model 列 | `game-save-dao.ts`、`character-record.ts`、`world-snapshot.ts` | 迁移测试仿 `src/app/__tests__/persistence/character-schema-v9.test.ts` | 同上重新核套数 |

全量 Jest（524 suites）与 typecheck 三向由父会话收尾跑。S2 依赖 S1，S3 依赖 S2；每片一个 worker 一轮可完成。

## 5. 风险

- **可能被钉住的行为**：`src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts:177`（重启 → 进沙盒，角色 / 单位 / 终态任务与快照同源一致）、`:296`（归属随档）—— 若 S3 改启动顺序为「库为准」，这两条可能变红，动手前先读断言。
- `src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts:244` 用快照档造角色（注释写明「characters 表没有写入点」）；回写改成 insert-if-missing 后应仍绿（库里缺的 id 照补），**未验证**。
- `stratix-service.test.ts:25`（六件套）、`:81`（养成回路，落库口缺席照常工作）⇒ 包装层保持展开对象（`stratix-service.ts:338`）加方法，storage 缺席必须不报错。
- `storage.test.ts:114`、`:132` 的守卫用例口径 ⇒ 新端口也要有坏形状拒入。
- **容量两层口径**：core 判内存上限 `maxCharacters`（`manager.ts:417`），库判每副本 / 全局上限（`capacity-limits.ts:152`）⇒ 可能 core 放行、库拒入 ⇒ 包装层必须如实警告，不能假装落库成功。
- **兼容**：老库 `instance_id NULL` = 沙盒（`game-save-dao.ts:24-25`）；写穿若给沙盒角色写 `'wsp_sandbox'` 读侧仍命中，但**未验证**是否有用例钉「沙盒行必须为 NULL」。唯一索引 `idx_characters_role_instance`（`game-save-dao.ts:223`）按 id upsert 不触发。
- **写放大**：`grantExperience` 每条 `exp.gained` 调一次 ⇒ 每次一条同步 upsert。本地 SQLite 量级小，但是否阻塞事件环**未测**，需按 `docs/PERFORMANCE_GUIDELINES.md` 复核。
- 同步写落在命令处理器里 ⇒ 失败不能抛进 core，照 `writeBackRestoredCharacters` 口径吞掉 + 警告。
- **没读到 / 不确定**：`src/core/agent-link` 是否直接改 characters（未读）；渲染侧远程模式下是否还有别的角色写入口（`src/app/main/main-entry.ts` 含 characters 写，未读）；`docs/WORLD-SYNC.md` 未细读。

## 交付

- 只新建本文件；未 push / PR / merge / rebase / amend；未写主检出与 `.long-run-agent`。
- 时间（UTC）：`2026-12-08T08:49:02Z`
- 模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- `node -v`：v23.11.1
