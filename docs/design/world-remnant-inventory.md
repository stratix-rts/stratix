# world 残留全量清点与去向裁决（gateway 内 world-* 残留）

> **状态**：盘点单产出（**只裁决不执行**；执行另拆单）。
> **任务**：task_1798397124411_11 ｜ SPEC m5「拆仓收尾盘点」
> **基线 commit**：`bf1a0f7bf375141849a47deb57bcdab50be30246`（= 派单时刻 `origin/master` HEAD）
> **对端仓**：`/home/hotjp/Work/stratix-world`（`github.com/stratix-rts/stratix-world`，master `973d898`）
> **口径来源**：`docs/design/mcp-cli-surface-v2-design.md`（拆仓口径）、`scripts/repo-split/manifest.json`（归属事实源）、`docs/UBIQUITOUS-LANGUAGE.md`（术语）
> **零代码改动**：本单只新增本文件与战报，不碰 `src/**`、`packages/**`、`scripts/**`。

---

## 0. 一句话结论

**主仓里真正"该走的 world 代码"早就走了 —— 走的是物理出树（`src/{electron,hud,world,spike}` 已从 git 删除），但"渲染侧组合根 + world 客户端面"这一层的 50 个文件，world 仓已有逐字相同正本、主仓这份却是重复副本，manifest 早就判它们归 `stratix-world`。也就是说：迁移动作做完了，只差主仓侧删副本。**

- 派单 grep 清单命中 **188** 个文件，逐条归入六类：A 迁 world 仓 **10**、B 退役删除 **29**、C 保留为契约端点 **7**、D 保留在主仓 **139**、E 待裁决 **2**、X 误命中 **1**。
- 按归属事实源（manifest.json，2361 条）反查：**672 条判归 `stratix-world` 的文件里，622 条已不在主仓，50 条仍 tracked 留在主仓**；这 50 条中 **49 条在 world 仓有逐字相同正本**（⇒ 主仓那份是重复副本），**1 条已分叉**（`src/app/services/session-history/session-history.ts`，主仓多出 `session_tail` 段 10 行）。
- **gateway 侧的三件 `world-*`（`world-persist.ts` / `world-restore.ts` / `world-snapshot.ts`）不是 world 仓实体** —— 它们持久化的是 service 自己的 core 世界态（missions + 角色名册 + 管线），服务对象是"service 重启后恢复自己"，调用方是 `service/boot.ts`（活代码）。留着，但**名字该改**（见 §3.5-4）。
- **最容易误伤的一类**：`stratix_world_snapshot` 这个 MCP 工具（`mcp/tools/world.ts`）是**战场态势投影**，与 stratix-world 仓无关 —— 拆仓口径文档 §3.2 已写明"旧名 `world_snapshot` 系「战场」隐喻撞名，v2 弃用旧名"。本单不碰它。

---

## 1. 口径与边界：两个 world 必须分清

本单范围里存在两类同名不同物的 "world"，混判就会误伤。

| 名称 | 是什么 | 本单是否盘点 | 判别依据 |
|---|---|---|---|
| **战场隐喻 world** | 编排态势读数。`WorldState` / `WorldEvent` / `stratix_world_snapshot` / `world.state.missions` —— core 广播给视图壳的**世界状态** | **不在盘点范围** | 术语表称"世界状态"；`docs/design/mcp-cli-surface-v2-design.md` §3.2 明写"battlefield_snapshot……注意与 stratix-world 仓无关——旧名 world_snapshot 系「战场」隐喻撞名" |
| **world 仓实体** | 游戏世界代码与其协议：`src/world/**`（appearance / camera / objects / scenes）、`src/hud/**`、`src/electron/**`、`src/app/{main,dev,demo,fx}`、world 客户端服务（remote-store / session-history / 焦点导航）、world DTO 契约 | **盘点对象** | `scripts/repo-split/manifest.json` 的 `ownership === "stratix-world"`（机器可复算，2361 条逐文件事实） |

术语一律按 `docs/UBIQUITOUS-LANGUAGE.md`：**契约面**（core/types.ts + `@stratix/contracts`）、**WorldState**、**WorldEvent**、**通信铁律**、**附加可写仓**（world 仓 / LPC 素材仓）。

---

## 2. 自证清单与机器事实源

### 2.1 派单清单（188 命中，本单全覆盖）

```bash
cd /home/hotjp/Work/stratix
grep -rliE 'world' src/stratix-gateway src/app packages/contracts scripts \
  --include='*.ts' --include='*.mjs' -l | grep -viE '__tests__|\.test\.'
```

本工作区实测 **188** 行（落盘排序清单 `.stratix-scratch/canonical-hits.txt`，收尾自动清理）。逐条归档见 §5 覆盖表（188 行，一行一条，处置与理由均机器判据）。

按 manifest 归属交叉核对：

| manifest 归属 | 命中文件数 |
|---|---:|
| `server` | 111 |
| `(未列入清单)` | 50 |
| `stratix-world` | 26 |
| `contracts` | 1 |
| **合计** | **188** |

> "未列入清单" 50 条 = manifest 生成之后新增的文件（契约面抽离后新建的 `packages/contracts/src/**`、`src/architecture/**` 等）。manifest 的归属判定对本单是**只读参考**（`service/repo-ownership.ts` 对清单外路径一律 fail-open 放行），本单不据此判死任何文件。

### 2.2 归属事实源对账（谁该走、谁没走）

```bash
python3 -c "import json; m=json.load(open('scripts/repo-split/manifest.json'));
print(m['counts']); ..."
```

输出摘要：

```
counts = {total: 2361, server: 1675, stratix-world: 672, contracts: 14}
stratix-world 672 条中：已不在主仓 622 条 / 仍 tracked 留在主仓 50 条
contracts 14 条中：仍在主仓 11 条
server 1675 条中：仍在主仓 1581 条
```

**那 50 条残留**（`ownership=stratix-world` 且 `git ls-files` 命中）全在 `src/app/**`：

- `src/app/main/**`（11）、`src/app/dev/**`（6）、`src/app/demo/**`（1）、`src/app/fx/**`（3）—— 渲染侧组合根 + dev 玩具入口；
- `src/app/services/` 下 21 个客户端服务（appearance-*、character-bake-*、chat-transport-bridge、copilot-agent-client、day-replay、gateway-link、agent-manifest-client、atlas-gateway-port、task-board-client、team-plan-client、unit-sprite-source、persistence/{agent-health-record, chat-history, exp-record, game-save-coordinator, pipeline-record, session-external-ref-client}）+`remote-store/{index,remote-store}.ts` + `session-history/session-history.ts`；
- `src/app/services/world-focus-navigation.ts`、`src/app/services/world-navigation-preferences.ts`；
- 4 个用例/夹具（`src/app/__tests__/chat-transport-bridge.test.ts`、`helpers/creation-assembly.ts`、`persistence/chat-history.test.ts`、`persistence/exp-record.test.ts`）。

**与 world 仓逐字比对**（`diff -q` 对 `/home/hotjp/Work/stratix-world`）：

```
SAME  49 条   ← 主仓那份是重复副本，正本已在 world 仓
DIFF   1 条   ← src/app/services/session-history/session-history.ts（主仓多 session_tail 段 10 行）
```

**结论**：这 50 条**不是"漏搬"**（world 仓缺、需要搬过去），而是"**搬走了但主仓侧没删副本**"。

### 2.3 server 构建面（谁是主仓的活代码）

`tsconfig.build-backend.json` 的 `>>> repo-split build face (generated) >>>` 段是 **exclude 段**，机器列了 **46** 条 world 面文件：

```
src/hud/**  src/world/**  src/electron/**  src/app/main/**  src/app/dev/**
src/app/demo/**  src/app/fx/**  src/app/services/remote-store/**
src/app/services/session-history/**  src/app/services/agent-manifest-client.ts
src/app/services/appearance-environment.ts  src/app/services/appearance-preview-game.ts
src/app/services/appearance-preview-service.ts  src/app/services/atlas-gateway-port.ts
src/app/services/character-bake-service.ts  src/app/services/character-bake-store.ts
src/app/services/chat-transport-bridge.ts  src/app/services/copilot-agent-client.ts
src/app/services/day-replay.ts  src/app/services/gateway-link.ts
src/app/services/persistence/agent-health-record.ts
src/app/services/persistence/chat-history.ts
src/app/services/persistence/exp-record.ts
src/app/services/persistence/game-save-coordinator.ts
src/app/services/persistence/pipeline-record.ts
src/app/services/persistence/session-external-ref-client.ts
src/app/services/task-board-client.ts  src/app/services/team-plan-client.ts
src/app/services/unit-sprite-source.ts  src/app/services/world-focus-navigation.ts
src/app/services/world-navigation-preferences.ts
```

⚠️ **exclude 段不等于产物边界**：TypeScript 的 `exclude` 只筛**入口文件**，被 import 的文件仍进程序。按 server 入口（`src/stratix-gateway/index.ts` + `src/stratix-gateway/mcp/bin/stratix-mcp.ts`）正向求闭包 = **683** 个文件；50 条残留里**只有 1 条**（`src/app/services/persistence/chat-history.ts`）在闭包内 —— 它被 `service/storage.ts`、`service/storage-write-routes.ts`、`service/stratix-service.ts` 真引用（见 §3.5-1）。其余 49 条**服务端 import 闭包零命中**。

### 2.4 为什么主仓还"看得见" world 代码（dev 回退物化）

主仓 `src/world/` 在 git 里已不存在，但 `npm run typecheck` 依然绿 —— 因为：

```
package.json: "pretypecheck": "npm run sync:dev-fallback"
                "typecheck":    "npm run build:task-engine && tsc -p tsconfig.typecheck.json --noEmit"
scripts/sync-dev-fallback.mjs: WORLD_DIRS = ['src/electron','src/hud','src/world','src/spike','src/app']
```

物化形态 = 副本镜像进仓根 `.dev-fallback/`（git 整目录忽略）+ 主仓 `src/` 下立 4 条**目录软链**（`src/{electron,hud,world,spike} -> ../.dev-fallback/src/<面>`）。**脚本只读对端仓，物化副本不进 git**；`pretypecheck` 每次 typecheck 前先跑它。

⇒ 推论（对下一单直接有用）：**删掉那 50 条残留 ≠ 可以摘掉 dev 回退**。当前仍有 **55** 个主仓文件以 import 方式指向已出树的 `src/world/**` / `src/hud/**`：

- 50 条残留内：26 条；
- 残留外仍有 **29** 条：`vite.config.ts`、`src/app/services/backend-preferences-client.ts`、`src/app/__tests__/cli-transport-dsh.test.ts`、`tests/asset-pipeline/fx-dev-snapshot.test.ts`、`tests/e2e/session-panel.spec.ts`、`e2e-tests/{m1-instance-switch,perf-baseline,play-layer}/**`、`reports/ui-ab/**`（11 个取证脚本）、`scripts/pose-projection-demo.ts`、`scripts/probe-lpc-composition.ts`。

⇒ dev 回退是**独立的一单**，不能与"删 world 副本"混在一起做。

---

## 3. 逐文件条目（逐条三问）

处置三选一：**A 迁 stratix-world 仓 / B 退役删除 / C 保留为契约端点**。
另设 **D 保留在主仓**（server 面活代码，**本就不是 world 仓实体**，不在三选一内）与 **E 待裁决**（拿不准，单列）。

### 3.1 A 类 — 迁 stratix-world 仓（10 条）

这 10 条服务对象是 **world 仓的资产 / 构建 / 回放**，且 **world 仓无同名文件**（`diff` 判定 ABSENT）⇒ 必须带过去。

| 路径 | 消费者证据（命令 + 输出摘要） | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `scripts/bake-fx-release.ts` | `grep -rn 'bake-fx-release' src scripts` → 仅 `vite.config.ts:6`（主仓过渡件）import | 在（world 仓有 fx 资源管线，但本文件未带过去） | A | 服务对象是 world 仓 fx 资源烘焙；主仓侧只剩"过渡件 vite.config.ts"一个消费者，迁移后该依赖断 |
| `scripts/bench-pixelfx-runtime.mjs` | `grep -rn 'bench-pixelfx-runtime' .` → 无仓内消费者（人工 benchmark 脚本） | 在（pixelfx 素材在 world 仓） | A | benchmark 对象是 world 仓的 pixelfx runtime |
| `scripts/check-hud-feature-matrix-status.mjs` | 脚本内引用 `src/world/__tests__/v34-feature-matrix.test.ts`（world 仓用例） | 在（被断言的用例归 world 仓所有） | A | 断言对象在 world 仓 ⇒ 主仓留着永远断言不到那批用例 |
| `scripts/dead-code-scan.ts` | 脚本内扫描 `src/world/appearance/part-config.ts` | 在 | A | 扫描对象是 world 仓源码树 |
| `scripts/generate-pixelfx-sheets.ts` | 脚本内引用 `src/world/appearance/fx-sources.generated.ts` | 在 | A | 生成物在 world 仓 |
| `scripts/isolate-replay-check.mjs` | 脚本内引用 `src/world/planet-bundle/`、`--world` 开关 | 在 | A | 隔离回放检查针对 world 仓 |
| `scripts/lib/isolation-replay-plan.ts` | `grep -rn 'isolation-replay-plan' scripts` → 仅 `isolate-replay-check.mjs` | 在 | A | 同上，且主仓无其他消费者 |
| `scripts/lib/lpc-assets.ts` | 脚本内引用 `src/world/appearance/types.ts` | 在（LPC 素材随 world 仓） | A | 素材解析属 world 仓 |
| `scripts/pose-projection-demo.ts` | `import { ... } from '../src/world/objects/pose-projection'`（直接 import 已出树路径） | 在 | A | demo 对象是 world 仓的 pose-projection |
| `scripts/probe-lpc-composition.ts` | `import ... from '../src/world/appearance/character-composer'` | 在 | A | 探针对象是 world 仓的合成器 |

> 这 10 条**不在 manifest 清单里**（manifest 生成时它们尚未拆出），因此归属事实源查不到它们 —— 这是 §2.1 里"未列入清单 50 条"的一部分。迁移时需**同时更新 manifest**（`scripts/repo-split/gen-manifest.mjs` 重生成），否则 `service/repo-ownership.ts` 的派单归属校验会漏判。

### 3.2 B 类 — 退役删除（29 条在盘点清单内；另 24 条清单外残留同处置）

**B-1：world 仓已有逐字相同正本（重复副本）** —— 处置是"删主仓这份"，**不是**"再迁一次"（迁移动作早已完成）。

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `src/app/main/main-entry.ts` | `grep -rn 'main-entry' src scripts` → 无仓内 import（渲染进程入口，由 `vite.config.ts` / electron 装载）；它自己 import `../../hud/**`（已出树） | **不在**（world 仓已有逐字相同正本且在那边跑） | B | manifest 判 world；server 闭包零命中；world 仓已有正本 |
| `src/app/main/camera-view-port.ts` | 唯一 importer = `src/app/main/main-entry.ts`（同批删除） | 不在 | B | 同上 |
| `src/app/main/day-night-preference.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/main/dev-flags.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/main/input-focus.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/main/onboarding-host.ts` | importer = `main-entry.ts` + `src/app/__tests__/helpers/creation-assembly.ts`（同批删） | 不在 | B | 同上 |
| `src/app/main/onboarding-trigger.ts` | importer = `onboarding-host.ts`（同批删） | 不在 | B | 同上 |
| `src/app/dev/fx-code-dev-main.ts` | 无仓内 importer（dev 玩具入口，由 vite dev 段装载）；它 import `../../world/**`（已出树） | 不在 | B | manifest 判 world；world 仓已有逐字正本；server 闭包零命中 |
| `src/app/dev/hello-loop-entry.ts` | 无仓内 importer（dev 入口）；它 import `../../hud/**` 与 `../../world/**`（已出树） | 不在 | B | 同上 |
| `src/app/dev/hello-loop-panel.ts` | importer = `hello-loop-entry.ts`（同批删） | 不在 | B | 同上 |
| `src/app/fx/code-fx-sources.ts` | importer = `main-entry.ts`（同批删） | 不在 | B | 同上 |
| `src/app/fx/fx-code-pixelfx.ts` | importer = `main-entry.ts` + `src/app/dev/fx-code-dev-main.ts`（同批删）+ `tests/asset-pipeline/fx-dual-route-consistency.test.ts` | 不在 | B | 同上（该用例在仓外资产管线面，迁走后需一并处置） |
| `src/app/services/appearance-environment.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/services/appearance-preview-game.ts` | importer = `main-entry.ts` + `appearance-preview-service.ts` | 不在 | B | 同上 |
| `src/app/services/appearance-preview-service.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/services/character-bake-service.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/services/character-bake-store.ts` | importer = `main-entry.ts` + `character-bake-service.ts` | 不在 | B | 同上 |
| `src/app/services/gateway-link.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/services/unit-sprite-source.ts` | importer = `main-entry.ts` | 不在 | B | 同上 |
| `src/app/services/world-focus-navigation.ts` | importer = `main-entry.ts`（同批删）；对外只暴露 `createWorldFocusNavigation` | 不在 | B | manifest 判 world；world 仓已有逐字正本；server 闭包零命中 |
| `src/app/services/world-navigation-preferences.ts` | importer = `main-entry.ts`（同批删）；对外只暴露 `createProjectFocusMemory` | 不在 | B | 同上 |
| `src/app/services/remote-store/index.ts` | importer = `main-entry.ts`、`scripts/smoke-remote-store.ts`、`e2e-tests/play-layer/harness.ts` | 不在（world 仓已有逐字正本） | B | world 客户端面；主仓侧唯一真消费者是渲染入口 |
| `src/app/services/remote-store/remote-store.ts` | importer = `remote-store/index.ts` | 不在 | B | 同上 |
| `src/app/services/persistence/game-save-coordinator.ts` | importer = `main-entry.ts`、`e2e-tests/m1-instance-switch/instance-switch-process.ts`、world-sync 用例 | 不在 | B | 渲染侧存档协调；server 侧另有 `game-save-dao.ts` 路径 |
| `src/app/services/persistence/exp-record.ts` | importer = `main-entry.ts`、`exp-service-client.ts` | 不在 | B | world 客户端面 |
| `scripts/lib/fx-pipeline.ts` | `grep -rn 'fx-pipeline' scripts` → 主仓 fx 流水线脚本 | **在**（world 仓已存在**逐字相同**副本） | B | 重复副本，删主仓这份 |
| `scripts/lib/fx-release-bake.ts` | importer = `vite.config.ts:6`（过渡件） | 在（world 仓已有逐字副本） | B | 同上 |
| `scripts/lib/fx-snapshot-manifest.ts` | importer = `vite.config.ts:7`（过渡件） | 在（world 仓已有逐字副本） | B | 同上 |
| `scripts/lib/pixelfx-root.ts` | importer = `scripts/perf/vite-server.mjs`、`generate-pixelfx-sheets.ts` 等 | 在（world 仓已有逐字副本） | B | world 检出解析器，world 仓已有正本 |

**B-2：清单外同处置的 24 条**（manifest 判 `stratix-world`、仍 tracked 在主仓、但**不含 "world" 字面** ⇒ 不在派单 grep 清单内，故 §2.1 的 188 里看不到）：

```
src/app/__tests__/chat-transport-bridge.test.ts
src/app/__tests__/helpers/creation-assembly.ts
src/app/__tests__/persistence/chat-history.test.ts
src/app/__tests__/persistence/exp-record.test.ts
src/app/demo/demo-task-port.ts
src/app/dev/fx-code-dev.html
src/app/dev/global.d.ts
src/app/dev/hello-loop.html
src/app/fx/pixelfx.d.ts
src/app/main/custom-agents-bridge.ts
src/app/main/needs-you-port.ts
src/app/main/onboarding-tour-launch.ts
src/app/main/team-formation-alignment.ts
src/app/services/agent-manifest-client.ts
src/app/services/atlas-gateway-port.ts
src/app/services/chat-transport-bridge.ts
src/app/services/copilot-agent-client.ts
src/app/services/day-replay.ts
src/app/services/persistence/agent-health-record.ts
src/app/services/persistence/chat-history.ts      ← 例外，见 §3.5-1
src/app/services/persistence/pipeline-record.ts
src/app/services/persistence/session-external-ref-client.ts
src/app/services/task-board-client.ts
src/app/services/team-plan-client.ts
```

（其中 23 条 = 逐字重复副本 ⇒ B；`persistence/chat-history.ts` 归 E。）⇒ **B 类合计 49 条（清单内 25 + 清单外 23 + scripts/lib 4 - 1 计入 B-1）** —— 精确口径见 §4。

### 3.3 C 类 — 保留为契约端点（7 条）

**契约面（`@stratix/contracts`）是双仓共享的协议正本**（`packages/contracts/package.json`：`"private": true`，description 明写 "Cross-cutting shared contracts: core types, event bus, world-sync protocol, REST DTOs"）。**它们既不是 world 仓实体，也不是 server 私有件 —— 只能"保留为契约端点"**。

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `packages/contracts/src/world-sync/protocol.ts`（1237 行） | `grep -rn 'world-sync/protocol' src packages scripts` → `gateway/api/websocket/world-sync/{endpoint,session}.ts`、`gateway/index.ts:127`、`app/services/remote-store/remote-store.ts:79`、`scripts/smoke-{world-sync,service,remote-store}.ts` | 在（world 仓前端仍在用这条协议） | C | world-sync 的 wire 协议正本；server 与 world 客户端共用一份 |
| `packages/contracts/src/world/task-building.ts` | `packages/contracts/src/index.ts:23` 导出；文件头注明"取自 `src/world/objects/task-building.ts`" | 在 | C | world DTO 契约（设施落位规则，术语表称"位置即状态"） |
| `packages/contracts/src/world/replay-priority.ts` | `packages/contracts/src/index.ts:20` 导出；对应 world 仓 `src/world/objects/replay-priority.ts` | 在 | C | world DTO 契约 |
| `packages/contracts/src/world/building-composer-version.ts` | `packages/contracts/src/index.ts:21` 导出；对应 world 仓 `src/world/appearance/building-composer-version.ts` | 在 | C | world DTO 契约（合成器版本名单） |
| `packages/contracts/src/index.ts` | `packages/contracts/package.json` 的 `main`/`types` 入口 | 在 | C | 契约包出口 |
| `packages/contracts/src/rest-dto/session-history.ts` | 含 `httpBaseFromWorldSyncUrl`（world-sync ws 地址 → service HTTP 基址换算） | 在 | C | REST DTO 面 |
| `src/stratix-gateway/api/websocket/world-sync/protocol.ts`（**6 行 shim**） | `gateway/index.ts:127`、`app/services/remote-store/remote-store.ts:79`、3 个 smoke 脚本 | 在 | C | 兼容 shim：`export * from '@stratix/contracts'`；manifest 归属就是 `contracts`。**保留即"保留为契约端点"的样板** |

**双仓同源核验**（`diff -q` 对 world 仓）：上述 4 个 `packages/contracts/src/{world/*,world-sync/protocol.ts}` 文件 **逐字相同**（无输出）。契约包在两仓各有一份，是**刻意的同源拷贝**（`src/architecture/contract-source.ts` 头注释："契约声明物理上搬进了 `packages/contracts/src/`"）。

> **不要**把 `packages/contracts/src/world/*` 三个文件当"world 仓实体"搬走：server 侧的 `service/storage.ts:52` 注释写明"拆仓 G3 断边：`src/world/**` 已物理出树到 stratix-world 仓……server 侧不得再 import World 面的模块" —— 断边正是靠"改从 `@stratix/contracts` 取"实现的（`src/world/objects/replay-priority.ts` 的兼容 shim 也在 contracts 侧）。

### 3.4 D 类 — 保留在主仓（server 面活代码，本就不是 world 仓实体；139 条在清单内）

分五组：

**D-1 gateway 的 world-sync WS 传输实现（server 侧，2 条）**

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `src/stratix-gateway/api/websocket/world-sync/endpoint.ts`（728 行） | `src/stratix-gateway/index.ts:126` import、`:1747` `attachWorldSyncEndpoint(server, …)`、`:1760` 打印 `[world-sync] endpoint ready on /ws/world-sync` | **在** | D | server 侧传输中枢（发号 / 节流广播 / 命令回读核对 / 心跳踢死链）。服务对象 = world 仓前端 remote-store（`ws://127.0.0.1:7524/ws/world-sync`）。**server 面实现不能搬走** —— 搬走就没有"大脑在 service"的状态面 |
| `src/stratix-gateway/api/websocket/world-sync/session.ts`（305 行） | importer = `endpoint.ts:65` | 在 | D | 单连接会话，依赖方向只认 `WorldSyncEndpointPort` 窄接口 |

**D-2 service 的 core 世界态落盘件（3 条，撞名但非 world 实体）**

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `src/stratix-gateway/service/world-persist.ts` | `service/boot.ts:242-244` import `createWorldPersister` / `readWorldSnapshotFile` | 在（服务对象 = service 自己） | D（名字待改，见 §3.5-4） | 防抖 + 原子写，把 core 世界态（missions + 角色名册）落成 `<dataDir>/world-snapshot.json` |
| `src/stratix-gateway/service/world-restore.ts` | `service/boot.ts:245` import `restoreWorldFromDatabase`、`service/index.ts:14` 导出 | 在 | D（同上） | 启动恢复：从 SQLite 角色档案投影回 core 世界态；**服务对象是 service 自己重启后恢复**，与 world 仓无关 |
| `src/stratix-gateway/service/world-snapshot.ts` | `service/boot.ts:246` import `restoreWorldFromSnapshot`；`world-persist.ts:30` import `buildWorldSnapshot` | 在 | D（同上） | 快照的**纯翻译**层（WorldState ↔ JSON），不含任何 world 仓依赖 |

> 判别依据：这三个文件 import 的是 `../../core/types`、`../../core/mission`、`../../app/services/persistence/*` —— **零** `src/world/**` 依赖，且服务对象是 service 自身。⇒ 留。

**D-3 战场隐喻 world（MCP 面，明确不在盘点范围）**

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `src/stratix-gateway/mcp/tools/world.ts`（`stratix_world_snapshot`） | `mcp/server.ts:2` import `worldSnapshotTool`；被 `mcp/context.ts`、`mcp/types.ts`、多处工具文档引用 | 在 | D（不在范围） | 它是 **WorldState 的只读投影**（units / missions / tasks / characters / notices 五段）。拆仓口径文档 §3.2 明写"旧名 world_snapshot 系「战场」隐喻撞名，v2 弃用旧名" ⇒ 改名属 MCP/CLI 面 v2 单，**不在本单** |

**D-4 world 仓的"路径解析 + 交付通道"（server 面，7 条）**

| 路径 | 消费者证据 | 服务对象还在吗 | 处置 | 理由 |
|---|---|---|---|---|
| `src/app/services/world-path.ts`（87 行） | `grep -rn 'world-path' src` → `delivery-gate-service.ts:419-429`、`task-delivery-node.ts:63`、`task-workspace-lifecycle-node.ts:53`、`task-execution-environment.ts:15`、`cli-transport/runtime.ts:80` | 在 | D | **world 仓路径解析的单一事实源**（env `STRATIX_WORLD_PATH` → `<仓>/stratix-world` → `<仓父目录>/stratix-world`，判据 = `src/hud` 在不在）。服务对象 = 附加可写仓（world 仓），属于 server 面 |
| `src/app/services/persistence/task-world-adoption.ts` | `service/boot.ts:158-160` import `adoptResidualTask`、`mcp/types.ts:52` import 类型 | 在 | D | 残单收编（账本在办行 → `WorldState.tasks`），解决"三口径不一致的僵尸排队单"。服务对象 = service 自身三口径一致，**不是** world 仓实体 |
| `src/app/services/delivery-gate-service.ts` | 导入 `./world-path` 的 `resolveGateWorldPath` / `isWorldRepo`（:412-440） | 在 | D | 交付门禁把 world 仓当附加可写仓 |
| `src/app/services/task-delivery-node.ts` | `grep -rn 'resolveWorldPath' src/app` → `task-delivery-node.ts:1350-1351` | 在 | D | worker 交付到 world 仓（clone / 提交） |
| `src/app/services/task-workspace-lifecycle-node.ts` | `:53` import、`:1709` 调 `resolveWorldPath` | 在 | D | 工作区生命周期里的 world 仓副本 + world-handoff 归档 |
| `src/app/services/task-scratch-archive.ts` | `task-workspace-lifecycle-node.ts:1985-1986` 引用 `world-side.patch` / `WORLD-HANDOFF.md` / `world-mirror/` | 在 | D | 非 git 交付物的归档（附加可写仓改动审计） |
| `src/app/services/cli-transport/sandbox-whitelist.ts` / `cli-transport/runtime.ts` | `runtime.ts:80` import `WORLD_PATH_ENV_VAR` | 在 | D | 沙箱只读收口 + 给 worker 注入 `STRATIX_WORLD_PATH`（术语表"附加可写仓"） |

**D-5 拆仓 / 构建 / 验收运维脚本（server 面，保留）**

```
scripts/run-world-build.mjs          前端构建委托器（package.json build:frontend 已指向它）
scripts/smoke-world-sync.ts          world-sync 端点真实端口冒烟（默认 7797，避开在用端口）
scripts/smoke-remote-store.ts        world 客户端 ↔ gateway 冒烟
scripts/smoke-service.ts             service 冒烟（含 world-sync 快照消息）
scripts/sync-dev-fallback.mjs        dev 回退物化器（pretypecheck / pretest / prebuild 都在跑）
scripts/repo-split/**                拆仓运维工具（world-face / gen-manifest / backend-face /
                                     cross-repo-check / contract-parity-check / pack-server /
                                     verify-move-manifest / face-prune / npm-publish-verify）
src/stratix-gateway/service/repo-ownership.ts   派单写范围 × 拆仓归属的受理面校验
```

- **`scripts/run-world-build.mjs`** 消费者证据：`package.json` `"build:frontend": "npm run build:task-engine && node scripts/run-world-build.mjs"`；另 `scripts/check-build-green.mjs:50`、`scripts/dev.mjs:205`、`scripts/perf/vite-server.mjs:28` 复用它的候选链。服务对象 = world 检出。**保留**（它就是"主仓前端构建委托给 world 检出"的正本）。
- **`scripts/repo-split/**`** 服务对象 = 拆仓规划本身（`manifest.json` 是归属事实源）⇒ **保留**。`scripts/repo-split/world-face.mjs` 头注释写明它是"算出 World 面文件全集"的机器口径工具。

### 3.5 E 类 — 待裁决（拿不准的，单列）

**E-1 `src/app/services/persistence/chat-history.ts`（清单外待裁决）**
manifest 判 `stratix-world`，但**server 面真引用**：

```
grep -rn "chat-history'" src/stratix-gateway
→ src/stratix-gateway/service/storage.ts
→ src/stratix-gateway/service/storage-write-routes.ts
→ src/stratix-gateway/service/stratix-service.ts
```

它也在 `tsconfig.build-backend.json` 的 exclude 段里，但**exclude 只筛入口、不筛 import 依赖** ⇒ 它实际进 server 产物。world 仓那份逐字相同（`diff -q` 无输出）。
**裁决待定**：是 (a) 改标 manifest 为 `server`（最省事：主仓留，world 仓那份退役），还是 (b) server 侧换读 `chat-history-dao` 直读、把 `chat-history.ts` 整层留给 world 仓？需要 owner 拍板，因为它牵动 server 的聊天历史读面。

**E-2 `src/app/services/session-history/session-history.ts`（清单内待裁决）**
唯一**已分叉**的一条：world 仓同名文件与主仓差 **10 行** —— 主仓多一段 `case 'session_tail'`（执行体自己会话存储的尾部，与"输出"行分开展示，@since task_1798252386551_8）。
**裁决待定**：这段能力要迁到 world 仓（world 仓补齐），还是它本属 server 面、world 仓那份该退？先定归属再动文件。

**E-3 `src/app/entry-paths.ts`（清单内待裁决）**
manifest 判 `server`，但消费者只有 `src/app/main/main-entry.ts`（B 类）与 `src/app/services/appearance-environment.ts`（B 类）+ `vite.config.ts`（过渡件）⇒ **实际只服务 world 渲染面**。world 仓有逐字相同副本。
**裁决待定**：随 B 类一起迁/删，还是留主仓给 `vite.config.ts` 用？

**E-4 三个 `world-*.ts` 的命名**
`service/world-persist.ts` / `world-restore.ts` / `world-snapshot.ts` 服务的是 core 世界态（§3.4-D-2），与 world 仓实体无关；MCP 侧又有个 `stratix_world_snapshot`（战场态势投影）。**三处 world 同名不同物**，是本单最容易误伤的点。
**裁决待定**：是否把 service 侧三个文件改名（如 `core-state-{snapshot,persist,restore}.ts`）以消除撞名？属命名单，本单只裁决不执行。

**E-5 仓根的"零删除红线过渡件"（不在盘点清单内，附带观察）**
`vite.config.ts` / `index.html` / `playwright.config.ts` / `tsconfig.app.json` / `tsconfig.electron.json` / `electron.config.json` / `scripts/bundle-electron.js` / `scripts/fix-electron-require.js` —— 仍在主仓 tracked，但：
- `package.json` 的 `build:frontend` 已委托给 world 检出（`scripts/run-world-build.mjs`），主仓自带的 vite 编排面**只服务 dev**；
- `scripts/run-world-build.mjs` 头注释自陈："主仓留的 tracked 正本只是零删除红线下的过渡件（vite.config.ts:6 还在 import 物化副本，这条耦合就是要切掉的）"；
- `vite.config.ts:6` 仍 import `./src/world/appearance/fx-asset-path` ⇒ **它是 §2.4 那 29 条"清单外仍指向已出树 world"的其中之一**。
**裁决待定**：与 B 类同单删除，还是留到 dev 回退单一起收？建议后者（它们是 dev 回退的宿主）。

---

## 4. 汇总处置清单

### 4.1 三类计数（以派单 grep 清单 188 为口径）

| 处置 | 清单内条数 | 说明 |
|---|---:|---|
| **A 迁 stratix-world 仓** | **10** | world 仓无同名文件、服务对象是 world 资产的脚本 |
| **B 退役删除** | **29** | world 仓已有逐字正本的主仓重复副本（含 4 个 `scripts/lib/*`） |
| **C 保留为契约端点** | **7** | `@stratix/contracts` 契约面 + gateway 侧 6 行 shim |
| D 保留在主仓（server 面活代码 / core 世界态 / 战场隐喻） | 139 | 不属 world 仓实体 |
| E 待裁决 | 2 | `session-history.ts`（分叉）、`entry-paths.ts`（归属与消费面不符） |
| X 误命中 | 1 | `scripts/check-asset-ledger.mjs`：命中来自 URL 文本 `the-mana-world` |
| **合计** | **188** | 与 §2.1 清单条数一致 |

**清单外补充**（不在 188 内、但同属本单结论）：

- 24 条 manifest 判 `stratix-world` 仍 tracked 的残留（无 "world" 字面）：其中 **23 条 = B**（逐字重复副本）、**1 条 = E**（`persistence/chat-history.ts`）。
- ⇒ **B 类总计 29 + 23 = 52 条**；**E 类总计 2 + 1 = 3 条**。

### 4.2 建议执行顺序（下一单拆单用）

依赖是**单向**的：先解决"谁依赖谁"，再删。

| 步骤 | 内容 | 依赖 | 出口条件 |
|---:|---|---|---|
| **0** | **先定 E-1 / E-2 / E-3 三条归属**（owner 拍板） | 无 | manifest 归属与代码现状对齐 |
| **1** | **B-1 组**：删主仓那 29 条重复副本（**先删 26 条 server 闭包零命中的**，含 `src/app/main/**`、`src/app/dev/**`、`src/app/fx/**`、`src/app/demo/**`、渲染侧客户端服务、`scripts/lib/*` 4 条） | 步骤 0 | typecheck 绿 + `git ls-files` 里不再有 `ownership=stratix-world` 的 tracked 文件 |
| **2** | **B-2 组**：删清单外那 23 条重复副本 | 步骤 1 | 同上 |
| **3** | **A 组**：把 10 个 world 面脚本带走（迁 world 仓），并**重生成 `scripts/repo-split/manifest.json`** | 步骤 1（`vite.config.ts` 还 import `fx-release-bake` ⇒ 先迁再删过渡件） | manifest 覆盖新文件；`verify-move-manifest.mjs` 绿 |
| **4** | **dev 回退单**（独立）：处理剩余 29 条"清单外仍 import 已出树 world"的宿主（`vite.config.ts` 等过渡件 + `e2e-tests/` + `reports/ui-ab/` + `tests/`） | 步骤 1-3 | 主仓 typecheck 不再需要 `sync:dev-fallback`（可摘） |
| **5** | **C 组留档**：把 §3.3 的 7 条契约面标成"双仓同源、勿动"，并给 `cross-repo-check.mjs` 补一条 parity 断言（现已逐字相同，防漂移） | 无 | parity 检查进 CI |
| **6** | **E-4 改名单**（service 侧 `world-*.ts` → core 态命名） | 步骤 1 | 撞名消除 |

**依赖关系图（谁卡谁）**：

```
E-1/E-2/E-3 归属裁决
        │
        ▼
B-1 删重复副本 ──(vite.config.ts 仍 import fx-release-bake)──┐
        │                                                       │
        ▼                                                       ▼
B-2 删清单外重复副本 ────────────────────────────────► A 组 迁 10 脚本 + 重生成 manifest
                                                                        │
                                                                        ▼
                                                        dev 回退单（29 条外部引用者）
                                                                        │
                                                                        ▼
                                                        可摘 sync:dev-fallback
```

**不能合并的事**：步骤 4（dev 回退）**不等于**步骤 1-2（删副本）。删完 50 条残留后仍有 29 条主仓文件 import 已出树 world ⇒ dev 回退仍是 typecheck/jest 绿的前提。混做会得到"看起来删干净了、其实 typecheck 靠物化撑着"的假绿。

### 4.3 一句话给 owner 的裁决请求

1. **B 类 52 条**：批了（重复副本，world 仓已有正本）—— 建议一单做完，机械可复算。
2. **A 类 10 条**：批了（迁 world 仓 + 重生成 manifest）。
3. **C 类 7 条**：**永留**（契约面），建议加 parity 门禁防漂移。
4. **E-1 `persistence/chat-history.ts`**：选 (a) 改标 manifest 为 server，还是 (b) server 换读 `chat-history-dao`？
5. **E-2 `session-history.ts`**：那 10 行 `session_tail` 能力归 world 仓还是 server？
6. **E-3 `entry-paths.ts`**：随 B 类走，还是留主仓？
7. **E-4 命名**：service 侧三个 `world-*.ts` 改不改名？

---

## 5. 全量命中覆盖表（188 条，逐条归档）

机器生成，列 = 文件 / manifest 归属 / 处置 / 判据。判据与 §3 一致；"D 保留在主仓"统一指"server 面活代码、core 世界态、战场隐喻或拆仓运维工具"。

| # | 文件 | manifest 归属 | 处置 | 理由（机器判据） |
|---:|---|---|---|---|
| 1 | `packages/contracts/src/core/bus.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 2 | `packages/contracts/src/core/types.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 3 | `packages/contracts/src/index.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 4 | `packages/contracts/src/rest-dto/session-history.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 5 | `packages/contracts/src/world/building-composer-version.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 6 | `packages/contracts/src/world/replay-priority.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 7 | `packages/contracts/src/world-sync/protocol.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 8 | `packages/contracts/src/world/task-building.ts` | (未列入清单) | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 9 | `scripts/bake-fx-release.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 10 | `scripts/bench-pixelfx-runtime.mjs` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 11 | `scripts/bulk-reclaim-run.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 12 | `scripts/check-asset-ledger.mjs` | (未列入清单) | X 误命中 | 命中来自 URL 文本（the-mana-world），与 world 仓无关 |
| 13 | `scripts/check-build-green.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 14 | `scripts/check-hud-feature-matrix-status.mjs` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 15 | `scripts/check-no-src-artifacts.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 16 | `scripts/dead-code-scan.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 17 | `scripts/demo-mode-m0-acceptance.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 18 | `scripts/design/compat-matrix-check.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 19 | `scripts/dev.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 20 | `scripts/generate-pixelfx-sheets.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 21 | `scripts/isolate-replay-check.mjs` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 22 | `scripts/lib/backend-face-classify.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 23 | `scripts/lib/fx-pipeline.ts` | (未列入清单) | B 退役删除 | world 仓已存在逐字相同正本 |
| 24 | `scripts/lib/fx-release-bake.ts` | (未列入清单) | B 退役删除 | world 仓已存在逐字相同正本 |
| 25 | `scripts/lib/fx-snapshot-manifest.ts` | (未列入清单) | B 退役删除 | world 仓已存在逐字相同正本 |
| 26 | `scripts/lib/isolation-replay-plan.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 27 | `scripts/lib/lpc-assets.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 28 | `scripts/lib/pixelfx-root.ts` | (未列入清单) | B 退役删除 | world 仓已存在逐字相同正本 |
| 29 | `scripts/perf/vite-server.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 30 | `scripts/pose-projection-demo.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 31 | `scripts/probe-lpc-composition.ts` | (未列入清单) | A 迁 stratix-world 仓 | world 仓无同名文件，服务对象是 world 仓资产/构建/回放 |
| 32 | `scripts/repo-split/backend-face.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 33 | `scripts/repo-split/contract-parity-check.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 34 | `scripts/repo-split/cross-repo-check.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 35 | `scripts/repo-split/face-prune.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 36 | `scripts/repo-split/gen-manifest.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 37 | `scripts/repo-split/pack-server.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 38 | `scripts/repo-split/verify-move-manifest.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 39 | `scripts/repo-split/world-face.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 40 | `scripts/run-world-build.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 41 | `scripts/smoke-agent-link.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 42 | `scripts/smoke-remote-store.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 43 | `scripts/smoke-service.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 44 | `scripts/smoke-world-sync.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 45 | `scripts/stratix-goal.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 46 | `scripts/sync-dev-fallback.mjs` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 47 | `scripts/unmerged-branch-triage.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 48 | `scripts/workspace-reclaim-probe.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 49 | `src/app/dev/fx-code-dev-main.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 50 | `src/app/dev/hello-loop-entry.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 51 | `src/app/dev/hello-loop-panel.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 52 | `src/app/entry-paths.ts` | server | E 待裁决 | manifest 归属与实际消费面不一致 |
| 53 | `src/app/fx/code-fx-sources.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 54 | `src/app/fx/fx-code-pixelfx.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 55 | `src/app/main/camera-view-port.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 56 | `src/app/main/day-night-preference.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 57 | `src/app/main/dev-flags.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 58 | `src/app/main/input-focus.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 59 | `src/app/main/main-entry.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 60 | `src/app/main/onboarding-host.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 61 | `src/app/main/onboarding-trigger.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 62 | `src/app/services/agent-chat-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 63 | `src/app/services/agent-detector.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 64 | `src/app/services/appearance-environment.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 65 | `src/app/services/appearance-preview-game.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 66 | `src/app/services/appearance-preview-service.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 67 | `src/app/services/atlas-copilot-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 68 | `src/app/services/atlas-instance-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 69 | `src/app/services/atlas-joint-debug-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 70 | `src/app/services/atlas-projection-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 71 | `src/app/services/character-bake-service.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 72 | `src/app/services/character-bake-store.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 73 | `src/app/services/chat-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 74 | `src/app/services/cli-transport/runtime.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 75 | `src/app/services/cli-transport/sandbox-whitelist.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 76 | `src/app/services/cli-transport/transport.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 77 | `src/app/services/delivery-gate-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 78 | `src/app/services/dispatch-pump-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 79 | `src/app/services/gateway-link.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 80 | `src/app/services/goal-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 81 | `src/app/services/health-monitor.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 82 | `src/app/services/llm-title-provider.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 83 | `src/app/services/mission-settlement-ledger-reseed.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 84 | `src/app/services/pack-manifest-loader.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 85 | `src/app/services/persistence/atlas-copilot-session-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 86 | `src/app/services/persistence/character-record.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 87 | `src/app/services/persistence/chat-service-client.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 88 | `src/app/services/persistence/default-sandbox.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 89 | `src/app/services/persistence/exp-record.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 90 | `src/app/services/persistence/game-save-coordinator.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 91 | `src/app/services/persistence/instance-loader-mirror.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 92 | `src/app/services/persistence/instance-loader-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 93 | `src/app/services/persistence/instance-loader.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 94 | `src/app/services/persistence/manual-placement-dao.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 95 | `src/app/services/persistence/mission-settlement-ledger-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 96 | `src/app/services/persistence/session-persister.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 97 | `src/app/services/persistence/task-timeline-dao.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 98 | `src/app/services/persistence/task-world-adoption.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 99 | `src/app/services/pipeline-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 100 | `src/app/services/program-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 101 | `src/app/services/progression-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 102 | `src/app/services/project-context-loader.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 103 | `src/app/services/remote-store/index.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 104 | `src/app/services/remote-store/remote-store.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 105 | `src/app/services/review-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 106 | `src/app/services/session-event-log.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 107 | `src/app/services/session-history/session-history.ts` | stratix-world | E 待裁决 | world 仓同名文件已分叉（session-history.ts：主仓多 session_tail 段 10 行） |
| 108 | `src/app/services/session-title.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 109 | `src/app/services/stratix-context.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 110 | `src/app/services/task-delivery-base-stale-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 111 | `src/app/services/task-delivery-base-stale.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 112 | `src/app/services/task-delivery-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 113 | `src/app/services/task-execution-environment.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 114 | `src/app/services/task-report.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 115 | `src/app/services/task-result-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 116 | `src/app/services/task-retry.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 117 | `src/app/services/task-scratch-archive.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 118 | `src/app/services/task-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 119 | `src/app/services/task-session-recorder.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 120 | `src/app/services/task-workspace-lifecycle-node.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 121 | `src/app/services/team-guardrail-contract.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 122 | `src/app/services/team-plan-execution.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 123 | `src/app/services/unit-sprite-source.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 124 | `src/app/services/worker-record-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 125 | `src/app/services/world-focus-navigation.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 126 | `src/app/services/world-navigation-preferences.ts` | stratix-world | B 退役删除 | world 仓已存在逐字相同正本（双仓重复副本） |
| 127 | `src/app/services/world-path.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 128 | `src/stratix-gateway/api/routes/needs-you.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 129 | `src/stratix-gateway/api/routes/team-guardrails.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 130 | `src/stratix-gateway/api/websocket/world-sync/endpoint.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 131 | `src/stratix-gateway/api/websocket/world-sync/protocol.ts` | contracts | C 保留为契约端点 | 跨仓共享契约正本（@stratix/contracts） |
| 132 | `src/stratix-gateway/api/websocket/world-sync/session.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 133 | `src/stratix-gateway/index.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 134 | `src/stratix-gateway/mcp/bin/stratix-mcp.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 135 | `src/stratix-gateway/mcp/context.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 136 | `src/stratix-gateway/mcp/copilot.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 137 | `src/stratix-gateway/mcp/envelope.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 138 | `src/stratix-gateway/mcp/server.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 139 | `src/stratix-gateway/mcp/tools/ask-progress.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 140 | `src/stratix-gateway/mcp/tools/assign-mission-rollback.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 141 | `src/stratix-gateway/mcp/tools/camera.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 142 | `src/stratix-gateway/mcp/tools/character.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 143 | `src/stratix-gateway/mcp/tools/chat.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 144 | `src/stratix-gateway/mcp/tools/common.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 145 | `src/stratix-gateway/mcp/tools/contract-consistency.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 146 | `src/stratix-gateway/mcp/tools/delivery-merge-failed-default.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 147 | `src/stratix-gateway/mcp/tools/governance.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 148 | `src/stratix-gateway/mcp/tools/mission-exempt-settle.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 149 | `src/stratix-gateway/mcp/tools/mission.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 150 | `src/stratix-gateway/mcp/tools/orchestration.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 151 | `src/stratix-gateway/mcp/tools/orphan-settle.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 152 | `src/stratix-gateway/mcp/tools/pull.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 153 | `src/stratix-gateway/mcp/tools/queue.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 154 | `src/stratix-gateway/mcp/tools/registry.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 155 | `src/stratix-gateway/mcp/tools/release.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 156 | `src/stratix-gateway/mcp/tools/session.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 157 | `src/stratix-gateway/mcp/tools/task.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 158 | `src/stratix-gateway/mcp/tools/team-bootstrap.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 159 | `src/stratix-gateway/mcp/tools/team.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 160 | `src/stratix-gateway/mcp/tools/unit-balance.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 161 | `src/stratix-gateway/mcp/tools/unit-roster.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 162 | `src/stratix-gateway/mcp/tools/vision.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 163 | `src/stratix-gateway/mcp/tools/wip-facts.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 164 | `src/stratix-gateway/mcp/tools/world.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 165 | `src/stratix-gateway/mcp/types.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 166 | `src/stratix-gateway/mcp/validation.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 167 | `src/stratix-gateway/mcp/worker.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 168 | `src/stratix-gateway/service/agent-detection.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 169 | `src/stratix-gateway/service/boot.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 170 | `src/stratix-gateway/service/escalation-chain.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 171 | `src/stratix-gateway/service/extra-repo-audit.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 172 | `src/stratix-gateway/service/index.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 173 | `src/stratix-gateway/service/log-noise.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 174 | `src/stratix-gateway/service/lost-session-residue.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 175 | `src/stratix-gateway/service/mission-report.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 176 | `src/stratix-gateway/service/orphan-task-reconcile.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 177 | `src/stratix-gateway/service/probe-dispatch-disposition.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 178 | `src/stratix-gateway/service/probe-dispatch.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 179 | `src/stratix-gateway/service/reconcile-death-channel.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 180 | `src/stratix-gateway/service/repo-ownership.ts` | (未列入清单) | D 保留在主仓 | 清单外新增文件（manifest 生成后新增） |
| 181 | `src/stratix-gateway/service/retained-workspace-reclaim.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 182 | `src/stratix-gateway/service/root-discovery-routes.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 183 | `src/stratix-gateway/service/storage.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 184 | `src/stratix-gateway/service/stratix-service.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 185 | `src/stratix-gateway/service/task-execution.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 186 | `src/stratix-gateway/service/world-persist.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 187 | `src/stratix-gateway/service/world-restore.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |
| 188 | `src/stratix-gateway/service/world-snapshot.ts` | server | D 保留在主仓 | server 面活代码 / core 世界态，非 world 仓实体 |

---

## 6. 本单的边界（做了什么 / 没做什么）

**做了**：跑通派单自证清单（188 条全覆盖）、用 `scripts/repo-split/manifest.json` 做机器归属对账（50 条漏搬残留）、逐条核对 consumer（grep + import 闭包 + 双仓 diff）、给出 A/B/C 三选一的逐条裁决与理由、给出汇总清单与执行顺序。

**没做（刻意不做）**：

- **零代码改动** —— 不删任何文件、不改任何 `src/**`、`packages/**`、`scripts/**`；本单只写本文件与战报。
- **不执行迁移** —— 派单明写"只裁决不执行"，B/A 类的实际删除与迁移另拆单。
- **不跑全量 jest** —— 父会话复核后另跑作基线证据；本单只跑了 typecheck 门禁（见战报）。
- **不改 manifest** —— manifest 重生成属步骤 3（迁移单）。
- **不删 `.stratix-scratch/`** —— 收尾自动清理。

**未验证 / 待确认**：

- **E-1 / E-2 / E-3 / E-4 四条待 owner 拍板**（归属与命名），本单只列事实与两条候选路径。
- **"world 仓已有逐字正本"这一判定基于 2026-12-27 的 world 仓 master（`973d898`）**；若 world 仓后续有改动，本单的"重复副本"判定需重跑 `diff -q` 复核。
- **`manifest.json` 有 2361 条但主仓 `git ls-files` 是 8124 个文件** —— manifest 只覆盖拆仓相关的 2361 条；本单对清单外文件一律 fail-open，不据此判死。
