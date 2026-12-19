# G3 跨依赖裁决建议清单（只报不改）

> 任务：npm 发包准备（task_1797662286872_1）　来源：`reports/design/split-m2/build-face.md` §3.4
> 事实基线：`dist/stratix-gateway/index.js` 静态 require 闭包 556 文件 = server 546 + contracts 3 + **stratix-world 7**。
> 7 个 world 归属文件已逐一核对 importer 与 import 符号（本单全部只读取证，未改 src 与 manifest）。

## 总原则

- **改判 server**：把文件从 world 仓移到 server 仓。代价 = world 侧既有 importer 断链（需跨仓依赖或跟随迁移）。
- **断边**：把被服务端引用的那部分（常量 / 纯函数 / schema）抽到 server 侧或共享包（contracts）。代价 = 抽取重构 + 双侧 import 路径改动。
- 本清单按「断边代价从低到高 / 改判代价从高到低」排序，供 M2 过滤前逐条裁决。

## 逐条裁决建议

### 1. `src/world/objects/replay-priority.ts`（world W1）→ **建议断边（代价最低）**

- 服务端依赖对象：`stratix-gateway/service/storage.ts:131` 仅 import **一个纯函数** `withTimelineVersionFields`。
- world 侧消费者：`timeline-replay.ts` / `pose-projection.ts` / `app/main/main-entry.ts` + 3 个测试（world 侧生态完整）。
- 代价对比：改判 server ⇒ world 侧 4 个运行时文件全部断链，代价高；断边 ⇒ `withTimelineVersionFields`
  是无状态纯函数（时间戳版本字段），搬入 server 侧小模块或内联进 storage，一个函数的搬家量。

### 2. `src/world/appearance/building-composer-version.ts`（world W1）→ **随第 1 条自动出闭环（零单独处置）**

- 服务端闭包里的边是**传递边**：`replay-priority.ts:36` import `BUILDING_COMPOSER_VERSION`；服务端无直接 importer。
- 代价对比：第 1 条断边后此文件自动离开服务端闭包；若单独改判 server 反而要断 world/appearance
  三个真实消费者（building-bake-cache-key / building-render-pipeline / scenery-generators 测试），纯亏。

### 3. `src/app/services/task-report.ts`（world W2）→ **建议断边（代价低）**

- 服务端依赖对象：`stratix-gateway/service/stratix-service.ts:96` 仅 import 工厂 `createTaskReportHandler`
  （注释明说「复用渲染侧同一份报告文案，不另造一套格式」）。
- world 侧消费者：`app/main/main-entry.ts`。
- 代价对比：改判 server ⇒ 渲染侧入口断链；断边 ⇒ handler 工厂搬 server 侧（或 contracts 导出），
  文案生成部分保留共享，一个工厂函数的搬家量。

### 4. `src/app/services/team-request-parser.ts`（world W2）→ **建议改判 server（代价最低的改判项）**

- 服务端闭包消费者：`team-preview-service.ts:76` / `team-intent-matcher.ts`（两者本身 server 归属）。
- world 侧运行时消费者：**零**（只有两个测试文件；测试按 T1「随被测对象」跟随改 server 即可）。
- 代价对比：改判 server ⇒ 无运行时断链，只挪两个测试；断边 ⇒ 反而要拆解析层接口，纯亏。

### 5. `src/app/services/persistence/character-record.ts`（world W3）→ **建议 contracts 下沉（介于改判与断边之间）**

- 服务端依赖对象：boot / stratix-service / world-restore / world-snapshot 四处
  （`recordToCharacterView` / `characterViewToRecord` / `buildRestoreInjection` 等 schema 转换面）。
- world 侧消费者：`main-entry` / `game-save-coordinator` / `project-role-materializer` / `atlas-projection-source-node`。
- 代价对比：双侧都是真实运行时消费（记录 schema 的典型双侧共用）⇒ 改判 server 或断边单边都会断另一侧；
  schema + 转换函数下沉 **contracts 包**（server 仓与 world 仓都依赖 contracts，依赖方向合法）是唯一不破坏任何一侧的解。

### 6. `src/app/services/persistence/task-record.ts`（world W3）→ **建议 contracts 下沉（同 5）**

- 服务端依赖对象：`instance-loader-node.ts:85` import 常量 `TASK_HISTORY_LOAD_LIMIT`（闭包边的实际来源）。
- world 侧消费者：`exp-record.ts` / `task-service-client.ts` / `main-entry` 等。
- 代价对比：与 5 同构——schema+常量双侧共用；contracts 下沉零断链；改判 server 会断 app 侧 persistence 链。

### 7. `src/app/services/backend-preferences.ts`（world W2）→ **三案并陈，倾向 contracts 下沉**

- 服务端依赖对象：`preferences.ts`（API 路由）+ `boot.ts`（两处，import 符号一串，含 store 构造面）。
- world 侧消费者：`atlas-copilot-session` / `copilot-model-service`（渲染端 AI 会话面）+ `backend-preferences-node`（server 归属的 node 适配器）。
- 代价对比：双侧消费面最宽的文件。改判 server ⇒ 渲染端 AI 会话断链；断边 ⇒ 要抽「偏好存取接口 +
  node 实现注入」，接口面不小；contracts 下沉共享 schema/常量 + server 侧保留 store 实现，改动最聚焦。
  该文件两侧语义耦合最深，建议 M2 前单独开小单裁决。

## 汇总

| # | 文件 | 现归属 | 建议 | 断链风险 |
|---|---|---|---|---|
| 1 | world/objects/replay-priority.ts | stratix-world | 断边（单函数搬家） | 无（world 侧保留原模块） |
| 2 | world/appearance/building-composer-version.ts | stratix-world | 随 1 自动出闭环 | 无 |
| 3 | app/services/task-report.ts | stratix-world | 断边（工厂搬家） | 无 |
| 4 | app/services/team-request-parser.ts | stratix-world | 改判 server | 无（world 侧零运行时消费） |
| 5 | app/services/persistence/character-record.ts | stratix-world | contracts 下沉 | 无（双侧依赖 contracts） |
| 6 | app/services/persistence/task-record.ts | stratix-world | contracts 下沉 | 无（双侧依赖 contracts） |
| 7 | app/services/backend-preferences.ts | stratix-world | contracts 下沉（需小单细裁） | 低 |

> 本清单是**建议**而非改动：M2 过滤实施前由 owner 按 1→4（低风险）→ 5/6 → 7（需细裁）顺序裁决。
> 裁决落定后重跑 `node scripts/repo-split/gen-manifest.mjs && node scripts/repo-split/verify-move-manifest.mjs`
> 复核盘面与零漂移，再重跑 build-face §3.4 的闭包核对确认 stratix-world 计数归零。
