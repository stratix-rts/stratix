# 拆仓 move manifest（src/ 归属清单）

> 生成器：`scripts/repo-split/gen-manifest.mjs`（`node scripts/repo-split/gen-manifest.mjs`）。
> 事实源：`reports/design/repo-split/PLAN.md`（只读）——「归属盘点」与「阶段 1：机械搬移」。
> 数据产物：`scripts/repo-split/manifest.json`（纯数据，按路径字典序稳定排序，两次生成逐字节一致）。
> 本文件与 manifest.json 同源同规则；本文件只做汇总与差异说明，**不自行改判 PLAN 归属**。

## 1. 归属词表

| 归属值 | 含义 | PLAN 口径 |
|---|---|---|
| `server` | 留守原仓（stratix server） | PLAN「归属盘点」server 留守 + 阶段 1 整目录保留 |
| `stratix-world` | 迁移到 Stratix World 新仓 | PLAN「归属盘点」World 迁移 + 阶段 1 整目录迁移/客户端文件 |
| `contracts` | 进入 `@stratix/contracts` 共享契约包（源码在 server，发布产物供两仓） | PLAN「归属盘点」契约发包 + 阶段 1 contracts 段 |

三值互斥、全覆盖：`src/` 每一个文件恰有一个归属值。

覆盖率自断言的事实源是 **git 索引**（`git ls-files src`），不是生成器自己的扫描结果 —— 漏扫时 manifest 与扫描结果会同样缺，自证查不出来；用 git 交叉核对才能把「漏文件」变成非零退出。当前 git 跟踪 1944 个文件，本地未跟踪但已被扫入的 0 个。

## 2. 总量

| 归属值 | 文件数 |
|---|---:|
| `contracts` | 13 |
| `server` | 1313 |
| `stratix-world` | 618 |
| **合计** | **1944** |

## 3. 按目录计数汇总（对照 PLAN §1）

| 目录 | PLAN §1 归属措辞 | PLAN §1 文件数 | 实际文件数 | 差值 | server | stratix-world | contracts |
|---|---|---:|---:|---:|---:|---:|---:|
| `src` | 见上表 | 1792 | 1944 | +152 | 1313 | 618 | 13 |
| `src/agent-platform` | server 留守 | 35 | 35 | 0 | 35 | 0 | 0 |
| `src/app` | **拆分** | 586 | 665 | +79 | 578 | 87 | 0 |
| `src/architecture` | 按被测对象拆分 | 12 | 13 | +1 | 7 | 0 | 6 |
| `src/core` | server 留守 + 契约发包 | 229 | 234 | +5 | 231 | 0 | 3 |
| `src/electron` | World 迁移 | 6 | 7 | +1 | 0 | 7 | 0 |
| `src/hud` | World 迁移 | 293 | 298 | +5 | 0 | 298 | 0 |
| `src/stratix-agent` | server 留守 | 52 | 52 | 0 | 52 | 0 | 0 |
| `src/stratix-core` | server 留守 | 50 | 50 | 0 | 50 | 0 | 0 |
| `src/stratix-data-store` | server 留守 | 8 | 8 | 0 | 8 | 0 | 0 |
| `src/stratix-database` | server 留守 | 11 | 11 | 0 | 11 | 0 | 0 |
| `src/stratix-gateway` | server 留守 + 契约发包 | 265 | 305 | +40 | 303 | 0 | 2 |
| `src/stratix-lra-bridge` | server 留守 | 3 | 3 | 0 | 3 | 0 | 0 |
| `src/stratix-nocodb` | server 留守 | 3 | 3 | 0 | 3 | 0 | 0 |
| `src/stratix-openclaw-adapter` | server 留守 | 10 | 10 | 0 | 10 | 0 | 0 |
| `src/stratix-orchestration` | server 留守 | 16 | 16 | 0 | 16 | 0 | 0 |
| `src/stratix-tailscale` | server 留守 | 6 | 6 | 0 | 6 | 0 | 0 |
| `src/world` | World 迁移 | 207 | 228 | +21 | 0 | 226 | 2 |
| `src/app/main` | World | 11 | 12 | +1 | 0 | 12 | 0 |
| `src/app/dev` | World | 6 | 6 | 0 | 0 | 6 | 0 |
| `src/app/demo` | World | 1 | 1 | 0 | 0 | 1 | 0 |
| `src/app/fx` | World | 3 | 3 | 0 | 0 | 3 | 0 |
| `src/app/services` | 按文件组拆分 | 301 | 359 | +58 | 329 | 30 | 0 |
| `src/app/__tests__` | 按被测对象拆分 | 262 | 282 | +20 | 247 | 35 | 0 |

## 4. contracts 集合展开

### 4.1 PLAN 共享符号的宿主文件

PLAN「共享类型与独立发包策略」列出 **129** 个共享符号。生成器把符号清单从 PLAN.md 解析出来，再沿 `src/core/types.ts` 的 re-export 链解析每个符号的真实落点，得到文件全集：

| 宿主文件 | 宿主来源 | 符号数 |
|---|---|---:|
| `src/core/types.ts` | 仓内再导出面（40 个符号的真正定义在仓外 npm 包 `@stratix/task-engine`，源码在 `packages/task-engine/`） | 129 |

结论：**129 个共享符号在被测树 `src/` 内的宿主文件集合为 `src/core/types.ts`**；其余符号的定义随 `@stratix/task-engine` 走，不在 `src/` 扫描面内（PLAN 阶段 1：packages/task-engine 独立构建发包，contracts 以精确版本依赖它）。

### 4.2 PLAN 阶段 1 直接点名进 contracts 的文件

| 文件 | 归属 | PLAN 出处 |
|---|---|---|
| `src/core/bus.ts` | `contracts` | PLAN 契约化方案：@stratix/contracts 收录「本地 bus 小运行件」 |
| `src/stratix-gateway/api/websocket/world-sync/protocol.ts` | `contracts` | PLAN 阶段 1：world-sync 协议移为包内 world-sync 子路径，gateway 保留 re-export |
| `src/architecture/law-scanner.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |
| `src/architecture/law-waivers.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |
| `src/architecture/__tests__/architecture-laws.test.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |
| `src/architecture/command-parity.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |
| `src/architecture/command-parity-ledger.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |
| `src/architecture/__tests__/command-parity.test.ts` | `contracts` | PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI |

## 5. 与 PLAN §1 归属的差异说明

### 5.1 文件数漂移

PLAN 的计数锚定 `origin/master@8987c666`。基线之后 `src/` 新增 **155** 个文件、删除 **3** 个文件，这就是本表计数差的全部来源（逐条归属见下表）。

| 新增文件 | 本 manifest 归属 |
|---|---|
| `src/app/__tests__/cli-transport-dsh-mcp-client.test.ts` | `server` |
| `src/app/__tests__/cli-transport-secretref.test.ts` | `server` |
| `src/app/__tests__/helpers/gateway-boot-probe.ts` | `server` |
| `src/app/__tests__/helpers/native-preflight-stub.ts` | `server` |
| `src/app/__tests__/mission-settlement-ledger-reseed.test.ts` | `server` |
| `src/app/__tests__/persistence/mission-settlement-ledger-node.test.ts` | `server` |
| `src/app/__tests__/secretref-guard.test.ts` | `server` |
| `src/app/__tests__/secretref-resolver.test.ts` | `server` |
| `src/app/__tests__/secretref-store-registration.test.ts` | `server` |
| `src/app/__tests__/task-delivery-base-stale.test.ts` | `server` |
| `src/app/__tests__/task-envelope-phase-fidelity.test.ts` | `server` |
| `src/app/__tests__/task-output-progress.test.ts` | `server` |
| `src/app/__tests__/task-service-lane.test.ts` | `server` |
| `src/app/__tests__/task-service-settlement-wiring.test.ts` | `server` |
| `src/app/__tests__/task-shell-ledger.test.ts` | `server` |
| `src/app/__tests__/task-workspace-stratix-link-family.test.ts` | `server` |
| `src/app/__tests__/team-confirm-autostart.test.ts` | `server` |
| `src/app/__tests__/team-guardrail-contract.test.ts` | `server` |
| `src/app/__tests__/team-preview-headcount-duty.test.ts` | `server` |
| `src/app/__tests__/transient-overload-retry.test.ts` | `server` |
| `src/app/main/team-formation-alignment.ts` | `stratix-world` |
| `src/app/services/cli-transport/__tests__/cc-channel-idle-evidence.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/cgroup-limit-guard.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/custom-p1-4-wiring.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-lane-budget.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-idle-profile-wiring.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-warmup.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/native-preflight.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/openclaw-session-event-liveness.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/openclaw-worker-cgroup-guard.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/transient-overload-recognition.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-controlled-json-ack.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-exitcode.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-stdout.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797539918077_27/stdin-echo.js` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-auth-list.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-exec-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-free-model-exec-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-standalone-exec-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-server-bus-events.sse.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/aider-parse-guard.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/aider.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/custom-dialect.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/opencode-e2e-fixtures.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/aider.ts` | `server` |
| `src/app/services/cli-transport/cgroup-limit.ts` | `server` |
| `src/app/services/cli-transport/dsh-mcp-client-patch-node.ts` | `server` |
| `src/app/services/cli-transport/dsh-mcp-client.ts` | `server` |
| `src/app/services/cli-transport/lane-warmup.ts` | `server` |
| `src/app/services/cli-transport/native-preflight.ts` | `server` |
| `src/app/services/cli-transport/openclaw-session-events.ts` | `server` |
| `src/app/services/cli-transport/timeout-reason.ts` | `server` |
| `src/app/services/cli-transport/worker-cgroup-scope.ts` | `server` |
| `src/app/services/mission-settlement-ledger-reseed.ts` | `server` |
| `src/app/services/mission-settlement-ledger.ts` | `server` |
| `src/app/services/persistence/mission-settlement-ledger-node.ts` | `server` |
| `src/app/services/secretref/index.ts` | `server` |
| `src/app/services/secretref/node-io.ts` | `server` |
| `src/app/services/secretref/node.ts` | `server` |
| `src/app/services/secretref/parse.ts` | `server` |
| `src/app/services/secretref/resolve.ts` | `server` |
| `src/app/services/secretref/store-registration.ts` | `server` |
| `src/app/services/secretref/store.ts` | `server` |
| `src/app/services/secretref/target-env.ts` | `server` |
| `src/app/services/secretref/types.ts` | `server` |
| `src/app/services/task-delivery-base-stale-node.ts` | `server` |
| `src/app/services/task-delivery-base-stale.ts` | `server` |
| `src/app/services/task-shell-ledger.ts` | `server` |
| `src/app/services/task-workspace-stratix-links-node.ts` | `server` |
| `src/app/services/team-guardrail-contract.ts` | `server` |
| `src/architecture/contract-source.ts` | `server` |
| `src/core/dispatch/__tests__/delivery-contract.test.ts` | `server` |
| `src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts` | `server` |
| `src/core/mission/__tests__/mission-settlement-ledger.test.ts` | `server` |
| `src/core/mission/__tests__/mission-settlement-ruling.test.ts` | `server` |
| `src/core/mission/settlement.ts` | `server` |
| `src/core/needs-you/__tests__/report-checklist.test.ts` | `server` |
| `src/core/needs-you/report-checklist.ts` | `server` |
| `src/core/task/run-policy.ts` | `server` |
| `src/electron/__tests__/custom-agent-capability-wiring.test.ts` | `stratix-world` |
| `src/hud/__tests__/task-status-line.test.ts` | `stratix-world` |
| `src/hud/__tests__/team-entry-convergence.test.ts` | `stratix-world` |
| `src/hud/__tests__/team-wizard-expired.test.ts` | `stratix-world` |
| `src/hud/panels/__tests__/task-board-mission-progress.test.ts` | `stratix-world` |
| `src/hud/panels/task-status-line.ts` | `stratix-world` |
| `src/stratix-gateway/api/routes/__tests__/team-guardrails.test.ts` | `server` |
| `src/stratix-gateway/api/routes/__tests__/team-previews.test.ts` | `server` |
| `src/stratix-gateway/api/routes/team-guardrails.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/arg-spelling.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/delivery-merge-dirty-tree.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-aggregate-settle.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-gitignore-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-intent-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-scope-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-node-modules-dependency.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/unit-balance.test.ts` | `server` |
| `src/stratix-gateway/mcp/arg-spelling.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-output-budget-floor.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-verification-output-scope.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-workspace-retain-explicit.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/contract-consistency.ts` | `server` |
| `src/stratix-gateway/mcp/tools/contract-mismatch-audit.ts` | `server` |
| `src/stratix-gateway/mcp/tools/output-budget.ts` | `server` |
| `src/stratix-gateway/mcp/tools/unit-balance.ts` | `server` |
| `src/stratix-gateway/mcp/tools/verification-output-scope.ts` | `server` |
| `src/stratix-gateway/service/__tests__/branch-sweep.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/default-wiring-scope.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-gate-uncommitted.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-merge-guards.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/log-noise-guard.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/probe-dispatch.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/run-tool-policy-boot.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/secretref-store-boot.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/task-execution-settlement-wiring.test.ts` | `server` |
| `src/stratix-gateway/service/branch-sweep.ts` | `server` |
| `src/stratix-gateway/service/delivery-commit-gate.ts` | `server` |
| `src/stratix-gateway/service/log-noise.ts` | `server` |
| `src/stratix-gateway/service/probe-dispatch-config.ts` | `server` |
| `src/stratix-gateway/service/probe-dispatch.ts` | `server` |
| `src/stratix-gateway/service/retained-workspace-reclaim-config.ts` | `server` |
| `src/world/appearance/__tests__/helpers/scenery-sample-recipes.ts` | `stratix-world` |
| `src/world/appearance/__tests__/helpers/scenery-sample-writer.ts` | `stratix-world` |
| `src/world/appearance/__tests__/scenery-generators.test.ts` | `stratix-world` |
| `src/world/appearance/scenery-generators.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-atlas.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-canvas2d.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-main.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-map.html` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-palette.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-pixels.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-recipe.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-rng.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-scene.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-town.ts` | `stratix-world` |
| `src/world/scenes/spike/lod/lod-view.ts` | `stratix-world` |
| `src/world/scenes/spike/spike-assets.ts` | `stratix-world` |
| `src/world/scenes/spike/spike-core.ts` | `stratix-world` |
| `src/world/scenes/spike/spike-main.ts` | `stratix-world` |
| `src/world/scenes/spike/spike-measure.ts` | `stratix-world` |
| `src/world/scenes/spike/spike-phaser.html` | `stratix-world` |
| `src/world/scenes/spike/spike-scene.ts` | `stratix-world` |

基线之后删除的文件：`src/core/__tests__/task-pipeline.test.ts`、`src/core/task/__tests__/claim.test.ts`、`src/core/task/__tests__/wake-ticket.test.ts`

### 5.2 PLAN 子行未覆盖的文件

下列文件落在 PLAN 的父行计数里，但不属于任何一行子目录归属，需要 PLAN 补一行才算齐（**本 manifest 不自行改判**）：

| 文件 | 本 manifest 归属 | 说明 |
|---|---|---|
| `src/app/README.md` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/app/entry-paths.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |

### 5.3 PLAN 归属与现实冲突（单独列出，不自行改判）

| # | 条目 | PLAN 两处表述 | 本 manifest 的处置 |
|---|---|---|---|
| 1 | `src/core/store.ts` | 归属盘点写「runtime/store/managers 留 server」；契约化方案写 `@stratix/contracts` 收录「`CoreStore`/`StateListener` 等接口、无 IO 的初始状态」 | 按归属盘点判 `server`；接口与初始状态的抽取件留给 M1 单独立项 |
| 2 | `src/core/bus.ts` | 归属盘点只点名 `types.ts 等纯契约`；契约化方案把「本地 bus 小运行件」写进 `@stratix/contracts` | 按「等纯契约」并入 `contracts`（零 IO、零禁用依赖） |
| 3 | `src/app/__tests__` 内同时直引 World 与 server 模块的集成测试（**150** 个） | 阶段 1 写「同时 import server 内部实现的集成测试移到跨仓 e2e，不复制 server 源码进 World 单测」 | 跨仓 e2e 在双仓内没有落点，三值词表装不下；本 manifest 仍按被测对象归属，逐条列在 §5.4，跨仓剧本落地后需改判 |
| 4 | `src/architecture` 的 6 个跨仓规则文件 | 归属盘点写「架构测试随被测模块走；跨仓规则进契约 CI」 | 判 `contracts`（跨仓规则进契约 CI） |

### 5.4 跨仓 e2e 候选（PLAN 说移到跨仓 e2e，本 manifest 暂记被测对象归属）

| 测试文件 | 本 manifest 归属 | 直引的 server 模块数 | 直引的 World 模块数 |
|---|---|---:|---:|
| `src/app/__tests__/atlas-gateway-port.test.ts` | `stratix-world` | 9 | 1 |
| `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | `server` | 8 | 2 |
| `src/app/__tests__/camera-view-port.test.ts` | `stratix-world` | 1 | 3 |
| `src/app/__tests__/chat-transport-bridge.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/cli-transport-dsh.test.ts` | `server` | 2 | 1 |
| `src/app/__tests__/code-fx-sources.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/copilot-agent-choice.test.ts` | `server` | 6 | 1 |
| `src/app/__tests__/demo-task-port.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/hello-loop.test.ts` | `stratix-world` | 2 | 7 |
| `src/app/__tests__/helpers/creation-assembly.ts` | `stratix-world` | 2 | 7 |
| `src/app/__tests__/m2-12-lobby-card.test.ts` | `server` | 3 | 2 |
| `src/app/__tests__/onboarding-tour-launch.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/__tests__/peer-turn-timeout.test.ts` | `server` | 2 | 1 |
| `src/app/__tests__/persistence/character-schema-v9.test.ts` | `server` | 3 | 1 |
| `src/app/__tests__/persistence/chat-history.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/persistence/chat-service-client.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/persistence/exp-record.test.ts` | `stratix-world` | 2 | 1 |
| `src/app/__tests__/persistence/exp-service-client.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/persistence/game-save-coordinator.test.ts` | `stratix-world` | 2 | 1 |
| `src/app/__tests__/persistence/pipeline-stamp-service-write.test.ts` | `server` | 2 | 1 |
| `src/app/__tests__/persistence/position-seed-owner.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/persistence/unit-position-instance-id.test.ts` | `server` | 5 | 1 |
| `src/app/__tests__/remote-scene-state-replay.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/__tests__/rts-focus-search.test.ts` | `stratix-world` | 1 | 6 |
| `src/app/__tests__/session-compress-config.test.ts` | `server` | 3 | 1 |
| `src/app/__tests__/session-history.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/__tests__/task-214-closed-loop.test.ts` | `stratix-world` | 2 | 3 |
| `src/app/__tests__/task-board-client.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/task-shell-ledger.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/team-plan-client.test.ts` | `stratix-world` | 2 | 1 |
| `src/app/__tests__/team-preview-guard.test.ts` | `server` | 2 | 2 |
| `src/app/__tests__/title-provider.test.ts` | `server` | 4 | 1 |
| `src/app/__tests__/world-focus-navigation-instance-gate.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/world-navigation-preferences.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/services/__tests__/world-focus-navigation.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/services/remote-store/__tests__/m1-15-missing-project-instances.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts` | `stratix-world` | 7 | 3 |
| `src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/services/remote-store/__tests__/remote-store.test.ts` | `stratix-world` | 1 | 1 |
| `src/core/__tests__/facility-vocabulary.test.ts` | `server` | 1 | 1 |
| `src/core/__tests__/task-contract-seven-eight.test.ts` | `server` | 3 | 1 |
| `src/hud/__tests__/agent-panel.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/battlefield-approval-tray.e2e.test.ts` | `stratix-world` | 4 | 1 |
| `src/hud/__tests__/battlefield-dispatch-dialog.test.ts` | `stratix-world` | 4 | 3 |
| `src/hud/__tests__/character-appearance-edit.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/character-capabilities.test.ts` | `stratix-world` | 1 | 6 |
| `src/hud/__tests__/character-creation-regression-wizard.test.ts` | `stratix-world` | 1 | 4 |
| `src/hud/__tests__/character-editor-tabs.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/character-growth-tab.test.ts` | `stratix-world` | 1 | 4 |
| `src/hud/__tests__/character-screen.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/click-health.test.ts` | `stratix-world` | 2 | 11 |
| `src/hud/__tests__/command-panel-copilot.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/control-island.test.ts` | `stratix-world` | 1 | 4 |
| `src/hud/__tests__/copilot-toolbar-model.test.ts` | `stratix-world` | 2 | 1 |
| `src/hud/__tests__/current-task-projection.test.ts` | `stratix-world` | 2 | 6 |
| `src/hud/__tests__/day-replay.test.ts` | `stratix-world` | 1 | 4 |
| `src/hud/__tests__/demo-panel-readability.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/director-toggle.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/empty-state.test.ts` | `stratix-world` | 2 | 2 |
| `src/hud/__tests__/error-glow.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/hud-accepted-receipt-guard.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/hud-layout.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/icon-system.test.ts` | `stratix-world` | 1 | 7 |
| `src/hud/__tests__/immersive-layer.test.ts` | `stratix-world` | 3 | 4 |
| `src/hud/__tests__/interaction-occlusion.test.ts` | `stratix-world` | 2 | 8 |
| `src/hud/__tests__/main-screen-world-sync-status.test.ts` | `stratix-world` | 1 | 7 |
| `src/hud/__tests__/main-screen.test.ts` | `stratix-world` | 2 | 12 |
| `src/hud/__tests__/marquee.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/milestone.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/minimap.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/mission-confirm.test.ts` | `stratix-world` | 2 | 3 |
| `src/hud/__tests__/mission-detail.test.ts` | `stratix-world` | 2 | 3 |
| `src/hud/__tests__/motion-signature.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/needs-you-catalog.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/needs-you-mount.test.ts` | `stratix-world` | 1 | 6 |
| `src/hud/__tests__/onboarding-custom-agent.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/onboarding-screen.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/onboarding-tour-backend.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/onboarding-wizard-state.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/pipeline-catalog.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/project-drawer-catalog.test.ts` | `stratix-world` | 2 | 1 |
| `src/hud/__tests__/project-drawer-polish.test.ts` | `stratix-world` | 2 | 4 |
| `src/hud/__tests__/project-drawer.test.ts` | `stratix-world` | 3 | 5 |
| `src/hud/__tests__/replay-clock.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/scan-band.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/settings-screen.test.ts` | `stratix-world` | 3 | 9 |
| `src/hud/__tests__/skin-switch.test.ts` | `stratix-world` | 3 | 3 |
| `src/hud/__tests__/sound-engine.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/sound-id-contract.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/state-view-current-only.test.ts` | `stratix-world` | 1 | 6 |
| `src/hud/__tests__/swimlane-axis-rework.test.ts` | `stratix-world` | 1 | 4 |
| `src/hud/__tests__/swimlane-catalog.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/swimlane-timeline.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/swimlane.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/task-board-filter.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-board-real-data.test.ts` | `stratix-world` | 7 | 2 |
| `src/hud/__tests__/task-board-recovery.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-board.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-status-line.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/team-entry-convergence.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/team-onboarding.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/trophy-wall.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/v34-feature-matrix.test.ts` | `stratix-world` | 1 | 20 |
| `src/hud/layers/__tests__/info-layer.test.ts` | `stratix-world` | 2 | 1 |
| `src/hud/layers/__tests__/occlusion.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/panels/__tests__/task-board-mission-progress.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/theme/__tests__/fx-palette-reader.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/surface-tokens.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/theme-controller.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/visual-tokens.test.ts` | `stratix-world` | 1 | 1 |
| `src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts` | `server` | 4 | 3 |
| `src/world/__tests__/battlefield-state-refresh.test.ts` | `stratix-world` | 1 | 3 |
| `src/world/__tests__/bus-adapter.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/camera-overview.test.ts` | `stratix-world` | 3 | 8 |
| `src/world/__tests__/exp-gain-flow.e2e.test.ts` | `stratix-world` | 2 | 5 |
| `src/world/__tests__/focus-link.test.ts` | `stratix-world` | 1 | 2 |
| `src/world/__tests__/focus-unit-wiring.test.ts` | `stratix-world` | 2 | 1 |
| `src/world/__tests__/instance-ceremony.test.ts` | `stratix-world` | 1 | 3 |
| `src/world/__tests__/interaction-fx.test.ts` | `stratix-world` | 2 | 1 |
| `src/world/__tests__/interaction-matrix.test.ts` | `stratix-world` | 1 | 3 |
| `src/world/__tests__/personality-cue.test.ts` | `stratix-world` | 1 | 3 |
| `src/world/__tests__/personality-wiring.test.ts` | `stratix-world` | 3 | 6 |
| `src/world/__tests__/pixel-constitution.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/pixel-palette.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/progression-unlocks.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/speech-bubble.test.ts` | `stratix-world` | 2 | 2 |
| `src/world/__tests__/speech-trigger.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/speech-wiring.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/task-fx.test.ts` | `stratix-world` | 2 | 5 |
| `src/world/__tests__/task-queued-badge.test.ts` | `stratix-world` | 1 | 3 |
| `src/world/__tests__/task-speech-snapshot-wiring.test.ts` | `stratix-world` | 2 | 7 |
| `src/world/__tests__/time-mode.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/__tests__/v34-feature-matrix.test.ts` | `stratix-world` | 1 | 9 |
| `src/world/__tests__/visual-spec.test.ts` | `stratix-world` | 1 | 2 |
| `src/world/appearance/__tests__/building-render-pipeline.test.ts` | `stratix-world` | 1 | 5 |
| `src/world/appearance/__tests__/code-fx-policy.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/appearance/__tests__/fx-atlas.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/appearance/__tests__/fx-palette.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/appearance/__tests__/personality-gesture.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/appearance/__tests__/scenery-generators.test.ts` | `stratix-world` | 2 | 6 |
| `src/world/appearance/__tests__/spritesheet-path.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/appearance/__tests__/task-animation.test.ts` | `stratix-world` | 1 | 2 |
| `src/world/appearance/__tests__/unit-animation.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/camera/__tests__/project-overview-marker.test.ts` | `stratix-world` | 2 | 2 |
| `src/world/objects/__tests__/code-fx-layer.test.ts` | `stratix-world` | 1 | 1 |
| `src/world/objects/__tests__/pose-projection.test.ts` | `stratix-world` | 2 | 3 |
| `src/world/objects/__tests__/project-overview-layer.test.ts` | `stratix-world` | 1 | 6 |
| `src/world/objects/__tests__/sprite-fx-touchpoints.test.ts` | `stratix-world` | 1 | 2 |
| `src/world/objects/__tests__/task-building-terminal-split.test.ts` | `stratix-world` | 2 | 1 |
| `src/world/objects/__tests__/window-light.test.ts` | `stratix-world` | 1 | 1 |

## 6. 抽查表（manifest 归属 vs PLAN §1 归属）

| # | 文件 | manifest 归属 | PLAN §1 归属 | 一致 |
|---:|---|---|---|---|
| 1 | `src/hud/screens/lobby-catalog.ts` | `stratix-world` | stratix-world（PLAN 归属盘点：src/hud 整目录迁移 World） | ✅ |
| 2 | `src/world/bridge/bus-adapter.ts` | `stratix-world` | stratix-world（PLAN 归属盘点：src/world 整目录迁移 World） | ✅ |
| 3 | `src/electron/main.ts` | `stratix-world` | stratix-world（PLAN 归属盘点：src/electron 整目录迁移 World） | ✅ |
| 4 | `src/app/main/main-entry.ts` | `stratix-world` | stratix-world（PLAN 归属盘点：src/app/main 归属 World） | ✅ |
| 5 | `src/app/fx/pixelfx.d.ts` | `stratix-world` | stratix-world（PLAN 归属盘点：src/app/fx 归属 World） | ✅ |
| 6 | `src/app/services/remote-store/remote-store.ts` | `stratix-world` | stratix-world（PLAN 阶段 1：src/app/services 中迁移 remote-store/**） | ✅ |
| 7 | `src/app/services/persistence/character-record.ts` | `server` | server（G3 owner 裁决（build-face §3.4）：服务端闭包跨到该文件，改判 server（PLAN 仍写 World，差异只记录）） | ✅ |
| 8 | `src/app/services/task-service.ts` | `server` | server（PLAN 阶段 1：src/app/services/** 默认留 server） | ✅ |
| 9 | `src/stratix-gateway/mcp/tools/task.ts` | `server` | server（PLAN 归属盘点：src/stratix-gateway 留守 server） | ✅ |
| 10 | `src/core/task/manager.ts` | `server` | server（PLAN 归属盘点：src/core runtime/store/managers 留 server） | ✅ |
| 11 | `src/agent-platform/providers/registry.ts` | `server` | server（PLAN 归属盘点：src/agent-platform server 留守） | ✅ |
| 12 | `src/core/types.ts` | `contracts` | contracts（PLAN 归属盘点：src/core 契约发包，types.ts 等纯契约进 @stratix/contracts） | ✅ |
| 13 | `src/app/services/backend-preferences.ts` | `server` | server（G3 owner 裁决（build-face §3.4）：服务端闭包跨到该文件，改判 server（PLAN 仍写 World，差异只记录）） | ✅ |
| 14 | `src/world/objects/replay-priority.ts` | `contracts` | contracts（G2 下沉（task_1797695801906_4）：本体已迁 @stratix/contracts，原路径是兼容 shim） | ✅ |

## 7. 复核命令

```bash
node scripts/repo-split/gen-manifest.mjs && node scripts/repo-split/gen-manifest.mjs
git diff --check origin/master..HEAD
```

生成器自带自断言：manifest 覆盖 `src/` 全部文件零遗漏、零重复、归属值全在三值词表内、contracts 集合非空且含共享符号宿主文件、抽查表逐条一致；任一不成立即非零退出并报出。
