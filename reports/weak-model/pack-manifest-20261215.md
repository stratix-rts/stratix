# 项目类型包·pack.json 清单读取链（R3 返修）交付报告（task_1797324633657_23）

- **角色**：试墨（minimax 通道 · 真实验收角色）
- **日期**：2026-12-15
- **分支**：`stratix/task_1797324633657_23`（独立 worktree；**未 push、未开 PR、未 merge、未写主检出**）
- **base**：`5d65db7c`（当前 master）

## 0. 开工现场（原样贴出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797324633657_23/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797324633657_23
$ git log --oneline -1
5d65db7c Merge stratix/task_1797322548309_10: 项目类型包·dev 内置包数据（6 kind→设施→成果表）。新增 src/core/dev-pack.ts 纯数据模块（research→图书馆/design→画室/code→机房/test→实验室/review→评审室/release→发布台，六映射逐条对照 INTERACTION-LAYER §I.3①，release 按原文不给 viewer 不猜），形状过 validateProjectTypePack，素材层全占位（许可未核不预挂资产名）。零接线零行为改动。父验：typecheck 0+dev-pack/铁律/project-pack 68 过（含 LAW-1~5 零未豁免违规）。
```

## 1. 一句话

落地**项目类型包清单读取链**（app 侧读盘件）：`<项目根>/.stratix/pack.json`（过 `validateProjectTypePack`）→ **实例元数据缓存** → **内置 dev 包**，
`version` 作**配方升级时的缓存失效依据**；25 条新用例 + 既有 96 条相关用例全绿，typecheck 0 错。

## 2. 交付文件（写范围自证）

```
$ git status --porcelain
?? src/app/__tests__/pack-manifest-loader.test.ts
?? src/app/services/pack-manifest-loader.ts
?? reports/weak-model/pack-manifest-20261215.md
```

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/app/services/pack-manifest-loader.ts` | 521 | **新建** —— 清单读取链读盘口（fs 只出现在这一个文件）+ 缓存端口 + 回落结果形状 |
| `src/app/__tests__/pack-manifest-loader.test.ts` | 450 | **新建** —— 25 条用例，逐条钉住 §3 的行为钉子 |
| `reports/weak-model/pack-manifest-20261215.md` | 本文件 | 工作报告 |

`git diff --stat` **为空**（三个文件全是新增）⇒ `src/core/project-pack.ts` / `src/core/dev-pack.ts` / `src/core/types.ts` /
`src/hud/**` / `src/world/**` / `src/stratix-gateway/**` / `packages/**` **一行未动**，既有测试不删不 skip 不放宽断言。

## 3. 落位考据：读盘口选了哪个文件、为什么

**裁定：新建 `src/app/services/pack-manifest-loader.ts`（不并入 `project-context-loader.ts`）。**

| 判据 | `project-context-loader.ts`（既有读盘半） | 本单读盘口 | 结论 |
|---|---|---|---|
| 读的是什么 | `.stratix/project.json` / `roster/**` / `config/stratix.json` / 技能目录名 | `.stratix/pack.json`（**整份包文档**） | 两种数据形状不同源 |
| 风险模型 | **仓库文本进 agent prompt** ⇒ 窄白名单（只取 id / name / agentKind / systemPrompt 建议） | 结构化包文档 ⇒ 白名单 = `ProjectTypePack` 形状（词表 / 设施配方 / 成果查看三段都要全） | 白名单**互斥** |
| 失败语义 | 契约缺失 ⇒ **空输入**（渲染成空块），无「下一级来源」 | 三级回落（清单 → 缓存 → 内置），必须报告**命中哪一级 + 为什么回落** | 语义不同层 |
| 缓存 | 无 | 有（实例元数据缓存 + 版本失效） | 职责不同层 |

把「整份包文档」塞进「窄白名单」的读盘件里 = 给提示注入面开口子；反过来把窄白名单搬过来 = 包永远读不全
（校验器永远不通过 ⇒ 清单级形同虚设）。⇒ **分家**。

分层纪律沿用既有范式（`src/app/services/project-context-loader.ts:1-80` 头注释）：
读盘只在 app 侧（`core / world / hud` 零 IO，docs/DESIGN-project-map.md §3.3.4 :962），
本文件 import `fs` / `path` ⇒ **禁止**被渲染层引（与该文件同款约束）；
core 侧只取**形状与纯数据**：`validateProjectTypePack`（`src/core/project-pack.ts:632`）、
`ProjectTypePack`（:125）、`DEV_PROJECT_TYPE_PACK`（`src/core/dev-pack.ts:182`）。

## 4. 缓存挂点考据（SPEC §3.3 第 3 条 —— 证据 + 结论）

### 4.1 仓里现存的「实例元数据存取代码」（逐条查过）

| # | 位置 | 它是什么 | 能不能挂包缓存 |
|---|---|---|---|
| 1 | `src/app/services/persistence/instance-loader.ts:53` `InstanceRegistry`（写口 :133 `MutableInstanceRegistry.upsert`） | 按 `instanceId` 读一条 `ProjectInstanceView` 的**注册表读口** | 形状在 core/types.ts（**禁改**）⇒ 加不了字段 |
| 2 | `src/app/services/persistence/atlas-workspace-node.ts:68` `AtlasWorkspaceStore`（实现 :90 `createNodeAtlasWorkspaceStore`） | `<dataDir>/workspaces.json` 的**实例注册表落盘**（load/save，临时文件 + rename 原子替换） | 唯一写口是 `AtlasInstanceService.commit()`（`src/app/services/atlas-instance-service.ts:56`）按 `ProjectInstanceView` **重造整条记录** ⇒ 旁路写的包字段会被下一次落盘**抹掉** |
| 3 | `src/core/types.ts:1388` `ProjectInstanceView` | 实例元数据的**契约形状**（instanceId / projectId / path / title / vcs.branch / status …） | **禁改文件**（契约单一事实源，LAW-5）⇒ 不能加 `pack` 字段 |
| 4 | SQLite | 全仓 `CREATE TABLE` 清单里**没有** `instances` 表（实例只活在 workspaces.json 注册表里） | 想要就得**新表** = 发明持久层（SPEC 明令禁止） |

### 4.2 结论（为什么缓存做成「端口」而不是新持久层）

- **没有现成的、不会踩契约又不会竞态的持久位**：
  workspaces.json 是注册表文件，多一个写者会与 `AtlasInstanceService.commit()` 抢同一个文件
  （rename 覆盖 ⇒ 丢实例记录）；给它加字段则要改**禁改**的 `src/core/types.ts`；
  新建表 = 发明持久层。
- ⇒ 本单**不发明持久层**（不新表、不新 JSON 文件、不改 `workspaces.json` 结构），
  缓存以**端口**形态暴露：`PackManifestCache`（`read(key) / write(key, entry)`），
  **由调用方注入真实实现**；缺省实现 `noPackManifestCache` = 无缓存（行为确定，不留隐形状态）。
- why 是端口而不是现成存储：**范式同款** —— `project-context-loader.ts:589` 的 `ProjectRootProvider` /
  `defaultProjectRootProvider`（:592）也是「读数口 + 缺省给不出 + 组合根注入」，
  接线是后续单的事（该文件头写明「注入点接线是 M0-06 的范围；本条只交付**读数口**」）。
- 键的形状照 `InstanceRegistry.get(instanceId)` 的款：调用方给**副本 id**；
  没给副本 id 时读数口用**项目根绝对路径**兜底（仍是稳定的每副本键，测试已钉）。
- 缓存条目记**整份包 + id + version**（不只记 id）：仓里现存的包只有内置 dev 包
  （教学 / 漫剧 / 调研三个包还没进仓）⇒ 只记 id 的话缓存命中时**解析不出内容**，缓存白设。

**交接给接线单的一句话**：把 `PackManifestCache` 的真实实现接到实例元数据上（写进
`workspaces.json` 条目 or 新的实例元数据存储），并把缓存口注入 `readProjectTypePack` 的调用点即可；
本单**不做**接线（接线需要改 core 契约形状或注册表结构，超出本单写范围）。

## 5. 清单文件的形状裁定（如实记录一处与设计文档的差异）

- §I.2 的示例 JSON 是早期设想的「**指针 + 覆盖**」形：
  ```json
  { "pack": "teaching", "version": "1", "overrides": { "facilities": [ ... ] } }
  ```
- 该形状**过不了** `validateProjectTypePack`（缺 id / name / kinds / facilities / viewers）⇒
  按本单验收口径「清单存在且**过校验器** ⇒ 用它」，清单文件内容取**完整包文档**
  （`ProjectTypePack` 的 JSON 形状，唯一事实源 = `src/core/project-pack.ts`）。
- why 不再发明第二种清单形态：多一种形态就多一份解析口径，而「整份过同一个校验器」只有一条路。
- 本单**没有**在 core 加任何字段 / 改任何校验规则（`validateProjectTypePack` 一行未动）。

## 6. 行为钉子 ⇄ 测试对照表

| # | SPEC §3 的钉子 | 实现落点 | 用例（`src/app/__tests__/pack-manifest-loader.test.ts`） |
|---|---|---|---|
| 1 | **清单存在且过校验器 ⇒ 用它，不读缓存不落内置** | `readProjectTypePack` 清单分支：`source='manifest'`，缓存**只作版本维护**、内容一律不采用 | ①「来源 = manifest，包就是清单里那份」/「合法清单优先于缓存（缓存里是另一个包也不采用）」 |
| 2 | **清单缺失 / JSON 坏 / 校验不过 ⇒ 依次回落，原因可从返回值或日志看出** | `fallbacks[]`（码 + 人读 detail）+ `logger` 同文 | ②「清单缺失 ⇒ 用缓存，原因记在 fallbacks 里」/「清单 JSON 坏 ⇒ 用缓存」/「清单过不了校验器 ⇒ 用缓存」/「清单超尺寸上限 ⇒ 拒绝加载 ⇒ 用缓存」；⑤「回落原因同时进日志」 |
| 3 | **缓存 version ≠ 清单预期时失效重读（配方升级）** | 缓存条目记 `packId + version`；清单读得到时以清单自称版本为准，不一致 ⇒ `cacheStale=true`、不采用缓存、按清单重读并刷新缓存 | ③「缓存是旧版本 ⇒ 判失效，按清单重读并刷新缓存」/「缓存的包 id 不同 ⇒ 同样判失效」/「清单自己坏掉但声明了新版本 ⇒ 缓存失效不采用 ⇒ 落内置」/「清单读不到 ⇒ 不知道清单期望的版本 ⇒ 缓存照用」 |
| 4 | **两级都拿不到 ⇒ 内置 dev 包** | `DEV_PROJECT_TYPE_PACK`（`src/core/dev-pack.ts:182`），且**永不写进缓存** | ④「没有清单、没有缓存 ⇒ 内置 dev 包」/「内置包不写进缓存」 |
| 5 | **测试逐条钉住 1–4，含三根主钉** | —— | 三根主钉 = 「合法清单优先于缓存」/「缓存失效重读」/「内置兜底」，各一条独立用例 ✓ |
| 6 | **白名单纪律：未知字段不读不转述** | 校验器成功时**新造**干净对象（只带 6 个契约字段） | ①「清单里的未知字段不读不转述（白名单 = ProjectTypePack 形状）」 |

外加护栏用例（⑤）：全程不抛 / 缓存读抛错不炸 / 缓存写抛错不影响结果 / 缺省缓存口 = 无缓存 /
缓存键 = 副本 id（或项目根）/ 回落原因进日志；⑥ 分层铁律静态扫描（core 两个文件不 import fs 等 IO 模块、读盘口不在 core）。

## 7. 验收输出（实跑）

### 7.1 typecheck

```
$ npm run -s typecheck
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
（退出码 0，无 TS 报错输出）

$ npm run -s typecheck:tests
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
（退出码 0，无 TS 报错输出）
```

### 7.2 验收批（SPEC §5 的命令）

```
$ npx jest src/app/__tests__/pack-manifest-loader.test.ts src/app/__tests__/project-context-loader.test.ts \
    src/core/__tests__/project-pack.test.ts src/core/__tests__/dev-pack.test.ts \
    src/architecture/__tests__/architecture-laws.test.ts --silent --maxWorkers=1
Test Suites: 5 passed, 5 total
Tests:       121 passed, 121 total
Snapshots:   0 total
Time:        7.493 s
```

（why 加 `--maxWorkers=1`：CLAUDE.md「硬件保护」要求跑测试限并发；本机 20 核，jest 缺省 2 worker，
全量段用缺省 2 worker 以控时长。）

### 7.3 全量

```
$ npx jest --silent
Test Suites: 1 skipped, 811 passed, 811 of 812 total
Tests:       19 skipped, 12715 passed, 12734 total
Snapshots:   1 passed, 1 total
Time:        209.188 s
（退出码 0；**0 失败**。1 个跳过套件 / 19 条跳过用例是仓里既有的 skip，本单未新增 skip、未删断言）
```

### 7.4 lint（只 lint 本单改动文件，不全量 lint 全仓）

```
$ npx eslint src/app/services/pack-manifest-loader.ts
（无输出，退出码 0）
```

## 8. 如实记录（未做 / 存疑 / 交接）

1. **接线未做（有意）**：`readProjectTypePack` 目前**没有任何生产调用点**（本单只交付读数口）。
   组合根（Electron main / service 进程）何时读、读出来的包投影成什么（建筑 / HUD），是后续单的事。
2. **缓存的真实落点未做（有意）**：见 §4 —— 仓里没有能安全挂包字段的现成持久位，
   本单不发明持久层；缓存以端口形态交付，真实实现由接线单注入。
3. **SPEC 引用的 `OWNER-REVIEW-2026-12-14.md` §十六/十七/十八 在仓里不存在**：
   该文件（`reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md`，168 行）**止于 §十五**，
   全文**不出现「项目类型包 / pack.json」字样**；主检出同路径文件（19585 字节）同样止于 §十五。
   ⇒ 本单改以真正含该口径的权威文档为准：
   `reports/design/task-214/concepts/INTERACTION-LAYER.md` §I.2（:613-627，读取优先级 + version 缓存失效原文）
   + §I.1（:583-611 形状）+ §I.3 ①（:629 起 内置 dev 包表），以及
   `docs/DESIGN-project-map.md` §3.3.4（:962，分层铁律）。**未改任何已合并契约语义。**
4. **§I.2 示例与校验器冲突**：见 §5 —— 已如实记录并给出裁定依据（清单 = 完整包文档）。
5. **未跑 lint**：本单只新增两个文件（测试文件被 `.eslintrc.cjs` 的 `ignorePatterns` 排除），
   且 typecheck + 全量 jest 已过；按 CLAUDE.md「不要全量 lint 整个项目」，未对全仓跑 eslint。
