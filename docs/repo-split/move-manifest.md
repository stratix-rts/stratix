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

覆盖率自断言的事实源是 **双仓 git 索引并集**（主仓 `git ls-files src` ∪ 对端仓 stratix-world `git ls-files src`），不是生成器自己的扫描结果 —— 漏扫时 manifest 与扫描结果会同样缺，自证查不出来；用双源索引交叉核对才能把「漏文件」变成非零退出。当前主仓跟踪 1702 个、对端仓跟踪 776 个、并集 2448 个；本地未跟踪但已被扫入的 757 个；仅对端仓跟踪、主仓磁盘已物理出树的 746 个（内容从对端仓回读参与 import 解析，跳过主仓磁盘存在性要求）。

## 2. 总量

| 归属值 | 文件数 |
|---|---:|
| `contracts` | 19 |
| `server` | 1773 |
| `stratix-world` | 667 |
| **合计** | **2459** |

## 3. 按目录计数汇总（对照 PLAN §1）

| 目录 | PLAN §1 归属措辞 | PLAN §1 文件数 | 实际文件数 | 差值 | server | stratix-world | contracts |
|---|---|---:|---:|---:|---:|---:|---:|
| `src` | 见上表 | 1792 | 2459 | +667 | 1773 | 667 | 19 |
| `src/agent-platform` | server 留守 | 35 | 35 | 0 | 35 | 0 | 0 |
| `src/app` | **拆分** | 586 | 864 | +278 | 782 | 76 | 6 |
| `src/architecture` | 按被测对象拆分 | 12 | 14 | +2 | 8 | 0 | 6 |
| `src/core` | server 留守 + 契约发包 | 229 | 267 | +38 | 264 | 0 | 3 |
| `src/electron` | World 迁移 | 6 | 7 | +1 | 0 | 7 | 0 |
| `src/hud` | World 迁移 | 293 | 310 | +17 | 0 | 310 | 0 |
| `src/stratix-agent` | server 留守 | 52 | 52 | 0 | 52 | 0 | 0 |
| `src/stratix-core` | server 留守 | 50 | 50 | 0 | 50 | 0 | 0 |
| `src/stratix-data-store` | server 留守 | 8 | 8 | 0 | 8 | 0 | 0 |
| `src/stratix-database` | server 留守 | 11 | 11 | 0 | 11 | 0 | 0 |
| `src/stratix-gateway` | server 留守 + 契约发包 | 265 | 454 | +189 | 452 | 0 | 2 |
| `src/stratix-lra-bridge` | server 留守 | 3 | 0 | -3 | 0 | 0 | 0 |
| `src/stratix-nocodb` | server 留守 | 3 | 3 | 0 | 3 | 0 | 0 |
| `src/stratix-openclaw-adapter` | server 留守 | 10 | 10 | 0 | 10 | 0 | 0 |
| `src/stratix-orchestration` | server 留守 | 16 | 16 | 0 | 16 | 0 | 0 |
| `src/stratix-tailscale` | server 留守 | 6 | 6 | 0 | 6 | 0 | 0 |
| `src/world` | World 迁移 | 207 | 276 | +69 | 0 | 274 | 2 |
| `src/app/main` | World | 11 | 13 | +2 | 0 | 13 | 0 |
| `src/app/dev` | World | 6 | 6 | 0 | 0 | 6 | 0 |
| `src/app/demo` | World | 1 | 1 | 0 | 0 | 1 | 0 |
| `src/app/fx` | World | 3 | 3 | 0 | 0 | 3 | 0 |
| `src/app/services` | 按文件组拆分 | 301 | 490 | +189 | 461 | 29 | 0 |
| `src/app/__tests__` | 按被测对象拆分 | 262 | 349 | +87 | 319 | 24 | 6 |

## 4. contracts 集合展开

### 4.1 PLAN 共享符号的宿主文件

PLAN「共享类型与独立发包策略」列出 **129** 个共享符号。生成器把符号清单从 PLAN.md 解析出来，再沿 `src/core/types.ts` 的 re-export 链解析每个符号的真实落点，得到文件全集：

| 宿主文件 | 宿主来源 | 符号数 |
|---|---|---:|
| `src/core/types.ts` | 仓内定义 | 129 |

结论：**129 个共享符号在被测树 `src/` 内的宿主文件集合为 `src/core/types.ts`**；其余符号的定义随 `@stratix-rts/task-engine` 走，不在 `src/` 扫描面内（PLAN 阶段 1：packages/task-engine 独立构建发包，contracts 以精确版本依赖它）。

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

PLAN 的计数锚定 `origin/master@8987c666`。基线之后 `src/` 新增 **502** 个文件、删除 **592** 个文件，这就是本表计数差的全部来源（逐条归属见下表）。

| 新增文件 | 本 manifest 归属 |
|---|---|
| `src/__tests__/openclaw-run-event-stream.test.ts` | `server` |
| `src/app/__tests__/agent-detector-fixture-contract.test.ts` | `server` |
| `src/app/__tests__/agent-omarchy-probe-e2e.test.ts` | `server` |
| `src/app/__tests__/boot-crash-retry.test.ts` | `server` |
| `src/app/__tests__/channel-heartbeat.test.ts` | `server` |
| `src/app/__tests__/cli-transport-claude-mcp-client.test.ts` | `server` |
| `src/app/__tests__/cli-transport-dsh-mcp-client.test.ts` | `server` |
| `src/app/__tests__/cli-transport-heap-budget.test.ts` | `server` |
| `src/app/__tests__/cli-transport-secretref.test.ts` | `server` |
| `src/app/__tests__/cli-transport-world-path.test.ts` | `server` |
| `src/app/__tests__/delivery-gate-env-injection.test.ts` | `server` |
| `src/app/__tests__/delivery-gate-memory-budget.test.ts` | `server` |
| `src/app/__tests__/delivery-gate-world-path.test.ts` | `server` |
| `src/app/__tests__/dispatch-contract-question-rejection.test.ts` | `server` |
| `src/app/__tests__/dispatch-contract-question.test.ts` | `server` |
| `src/app/__tests__/dispatch-pump-contract-question.test.ts` | `server` |
| `src/app/__tests__/dispatch-pump-pool-wake.test.ts` | `server` |
| `src/app/__tests__/engines-relaxation-gate.test.ts` | `server` |
| `src/app/__tests__/failed-delivery-mission-phase.test.ts` | `server` |
| `src/app/__tests__/helpers/gateway-boot-probe.ts` | `server` |
| `src/app/__tests__/helpers/load-budget.ts` | `server` |
| `src/app/__tests__/helpers/native-preflight-stub.ts` | `server` |
| `src/app/__tests__/idle-busy-deferral.test.ts` | `server` |
| `src/app/__tests__/idle-zero-production-activity.test.ts` | `server` |
| `src/app/__tests__/load-false-red-isolation-protocol.test.ts` | `server` |
| `src/app/__tests__/materialized-owned-files.test.ts` | `server` |
| `src/app/__tests__/mission-failed-cancelled-phase.test.ts` | `server` |
| `src/app/__tests__/mission-rollback-phase-consistency.test.ts` | `server` |
| `src/app/__tests__/mission-settlement-ledger-reseed.test.ts` | `server` |
| `src/app/__tests__/model-panel-same-source.test.ts` | `server` |
| `src/app/__tests__/npm-publish-bundle-gate.test.ts` | `server` |
| `src/app/__tests__/npm-publish-electron-shell-gate.test.ts` | `server` |
| `src/app/__tests__/persistence/mission-settlement-ledger-node.test.ts` | `server` |
| `src/app/__tests__/persistence/task-workspace-push-persist.test.ts` | `server` |
| `src/app/__tests__/pipeline-repo-routing.test.ts` | `server` |
| `src/app/__tests__/preheat-degrade-wiring.test.ts` | `server` |
| `src/app/__tests__/publish-face-unified-gate.test.ts` | `server` |
| `src/app/__tests__/rate-limit-breaker-window.test.ts` | `server` |
| `src/app/__tests__/rate-limit-library-default-cooldown.test.ts` | `server` |
| `src/app/__tests__/rate-limit-quota-cooldown-env.test.ts` | `server` |
| `src/app/__tests__/sandbox-extra-writable-paths.test.ts` | `server` |
| `src/app/__tests__/secretref-guard.test.ts` | `server` |
| `src/app/__tests__/secretref-resolver.test.ts` | `server` |
| `src/app/__tests__/secretref-store-registration.test.ts` | `server` |
| `src/app/__tests__/task-delivery-authorization-merge.test.ts` | `server` |
| `src/app/__tests__/task-delivery-base-nonmaster-lineage.test.ts` | `server` |
| `src/app/__tests__/task-delivery-base-stale-disk.test.ts` | `server` |
| `src/app/__tests__/task-delivery-base-stale.test.ts` | `server` |
| `src/app/__tests__/task-delivery-inherited-base.test.ts` | `server` |
| `src/app/__tests__/task-delivery-preset-paths.test.ts` | `server` |
| `src/app/__tests__/task-delivery-scope-decision.test.ts` | `server` |
| `src/app/__tests__/task-delivery-side-effect-exempt.test.ts` | `server` |
| `src/app/__tests__/task-delivery-verification-environment.test.ts` | `server` |
| `src/app/__tests__/task-delivery-verification-race.test.ts` | `server` |
| `src/app/__tests__/task-delivery-whitespace-exempt.test.ts` | `server` |
| `src/app/__tests__/task-delivery-whitespace-failure-hint.test.ts` | `server` |
| `src/app/__tests__/task-delivery-whitespace-merge-domain.test.ts` | `server` |
| `src/app/__tests__/task-derived-scope.test.ts` | `server` |
| `src/app/__tests__/task-engine-package-dir.test.ts` | `server` |
| `src/app/__tests__/task-engine-source-resolution.test.ts` | `server` |
| `src/app/__tests__/task-envelope-phase-fidelity.test.ts` | `server` |
| `src/app/__tests__/task-failure-three-state.test.ts` | `server` |
| `src/app/__tests__/task-output-progress.test.ts` | `server` |
| `src/app/__tests__/task-parent-cancel-wiring.test.ts` | `server` |
| `src/app/__tests__/task-result-links-rest.test.ts` | `server` |
| `src/app/__tests__/task-scratch-archive.test.ts` | `server` |
| `src/app/__tests__/task-service-deliverable-checkpoint.test.ts` | `server` |
| `src/app/__tests__/task-service-delivery-lineage-rebase-writeback.test.ts` | `server` |
| `src/app/__tests__/task-service-extra-repo-lineage.test.ts` | `server` |
| `src/app/__tests__/task-service-extra-repo-worktree-discovery.test.ts` | `server` |
| `src/app/__tests__/task-service-informative-output-activity.test.ts` | `server` |
| `src/app/__tests__/task-service-lane-failover.test.ts` | `server` |
| `src/app/__tests__/task-service-lane.test.ts` | `server` |
| `src/app/__tests__/task-service-mission-deferral.test.ts` | `server` |
| `src/app/__tests__/task-service-mission-deferred-reroute.test.ts` | `server` |
| `src/app/__tests__/task-service-output-budget.test.ts` | `server` |
| `src/app/__tests__/task-service-report-gate.test.ts` | `server` |
| `src/app/__tests__/task-service-settlement-wiring.test.ts` | `server` |
| `src/app/__tests__/task-service-wall-clock-renewal.test.ts` | `server` |
| `src/app/__tests__/task-workspace-stratix-link-family-unlink-window.test.ts` | `server` |
| `src/app/__tests__/task-workspace-stratix-link-family.test.ts` | `server` |
| `src/app/__tests__/team-confirm-autostart.test.ts` | `server` |
| `src/app/__tests__/team-guardrail-contract.test.ts` | `server` |
| `src/app/__tests__/team-preview-headcount-duty.test.ts` | `server` |
| `src/app/__tests__/transient-overload-retry.test.ts` | `server` |
| `src/app/__tests__/unit-balance-pinned-only.test.ts` | `server` |
| `src/app/__tests__/verdict-stop-after-fail.test.ts` | `server` |
| `src/app/__tests__/workspace-progress-probe.test.ts` | `server` |
| `src/app/__tests__/zero-event-terminal-cause.test.ts` | `server` |
| `src/app/main/team-formation-alignment.ts` | `stratix-world` |
| `src/app/services/__tests__/contract-question-read-surface.test.ts` | `server` |
| `src/app/services/__tests__/dispatch-policy-preheat-section.test.ts` | `server` |
| `src/app/services/__tests__/session-tail-old-reader.test.ts` | `server` |
| `src/app/services/__tests__/task-continue-from-wip-lifecycle.test.ts` | `server` |
| `src/app/services/__tests__/task-delivery-extra-rw-zero-change.test.ts` | `server` |
| `src/app/services/__tests__/task-delivery-extra-rw.test.ts` | `server` |
| `src/app/services/__tests__/task-service-preheat-failfast.test.ts` | `server` |
| `src/app/services/__tests__/task-timeout-extension.test.ts` | `server` |
| `src/app/services/__tests__/task-timeout-renewal.test.ts` | `server` |
| `src/app/services/__tests__/task-verdict-stop-final-wip.test.ts` | `server` |
| `src/app/services/__tests__/task-workspace-docs-line.test.ts` | `server` |
| `src/app/services/__tests__/task-workspace-world-path.test.ts` | `server` |
| `src/app/services/__tests__/world-manifest.test.ts` | `server` |
| `src/app/services/__tests__/world-path.test.ts` | `server` |
| `src/app/services/channel-heartbeat.ts` | `server` |
| `src/app/services/cli-transport/__tests__/budget-overflow-grace-window.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/budget-overflow-graceful.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/cc-channel-idle-evidence.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/cgroup-limit-guard.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/claude-add-dir-args.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/count-active-child-processes.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/custom-p1-4-wiring.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/dsh-add-dir-args.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/dsh-direct-launch.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/dsh-endpoint-parse-registration.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/dsh-node-probe-selfheal.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/dsh-sandbox-patch-wiring.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/executor-capability-contract.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-lane-budget.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-progress-point.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-thinking-grace.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/idle-zero-output-hardcap.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-idle-profile-wiring.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-warmup-failfast.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-warmup-failover.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-warmup-retry.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/lane-warmup.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/launch-session-id-receipt.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/minimax-node-legs-unified.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/model-switch-event.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/native-preflight.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/oomd-evidence.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/openclaw-session-event-liveness.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/openclaw-worker-cgroup-guard.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/output-informative.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/quota-probe-jsonl-budget.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/rate-limit-probe.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts` | `server` |
| `src/app/services/cli-transport/__tests__/transient-overload-recognition.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/mission-1796622577507-9/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-controlled-json-ack.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-exitcode.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-stdout.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797539918077_27/README.md` | `server` |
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
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/argv-echo.js` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/manifest.json` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/permission-probe.js` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/schema-target.js` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/stdin-json-echo.js` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797896389145_18/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797896389145_18/omarchy-install-source-paths.json` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797896389145_18/omarchy-probe-trace.json` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-argv.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-resume-argv.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-resume-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-reviewer-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/review-response.schema.json` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-argv.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-missing-file-stderr.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/review-response.schema.json` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797964724440_7/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-1797964724440_7/dsh-0.3.0-rc.4-headless-help.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-217-01/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-219/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task-253/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1797973256428_18/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1797973256428_18/dsh-headless-0.3.0-rc.4-sandbox-policy-row.yml` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/README.md` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/aider-0.86.2-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/aider-0.86.2-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/claude-code-2.1.358-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/claude-code-2.1.358-version-stderr.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/claude-code-2.1.358-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/codex-0.180.0-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/codex-0.180.0-version-stderr.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/codex-0.180.0-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/copilot-1.0.129-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/copilot-1.0.129-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/crush-1.2.1-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/crush-1.2.1-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/dsh-0.3.0-rc.4-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/dsh-0.3.0-rc.4-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/gemini-0.73.0-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/gemini-0.73.0-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/goose-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/kimi-2.11.0-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/kimi-2.11.0-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/minimax-0.8.3-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/minimax-0.8.3-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/openclaw-2026.12.1-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/openclaw-2026.12.1-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/opencode-2.6.4-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/opencode-2.6.4-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/qwen-0.31.1-probe.jsonl` | `server` |
| `src/app/services/cli-transport/adapters/__fixtures__/task_1798259250707_30/qwen-0.31.1-version.txt` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/aider-parse-guard.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/aider.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/custom-dialect.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/custom-p1-four-faces.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/__tests__/opencode-e2e-fixtures.test.ts` | `server` |
| `src/app/services/cli-transport/adapters/aider.ts` | `server` |
| `src/app/services/cli-transport/adapters/dsh-probe.ts` | `server` |
| `src/app/services/cli-transport/cgroup-limit.ts` | `server` |
| `src/app/services/cli-transport/claude-mcp-client-node.ts` | `server` |
| `src/app/services/cli-transport/claude-mcp-client.ts` | `server` |
| `src/app/services/cli-transport/delivery-form-probe.ts` | `server` |
| `src/app/services/cli-transport/dsh-entry.ts` | `server` |
| `src/app/services/cli-transport/dsh-mcp-client-patch-node.ts` | `server` |
| `src/app/services/cli-transport/dsh-mcp-client.ts` | `server` |
| `src/app/services/cli-transport/dsh-sandbox-patch.ts` | `server` |
| `src/app/services/cli-transport/executor-capabilities.ts` | `server` |
| `src/app/services/cli-transport/heap-budget.ts` | `server` |
| `src/app/services/cli-transport/lane-warmup.ts` | `server` |
| `src/app/services/cli-transport/native-preflight.ts` | `server` |
| `src/app/services/cli-transport/oomd-exemption.ts` | `server` |
| `src/app/services/cli-transport/oomd-kill-evidence.ts` | `server` |
| `src/app/services/cli-transport/openclaw-session-events.ts` | `server` |
| `src/app/services/cli-transport/output-informative.ts` | `server` |
| `src/app/services/cli-transport/proc-residue-facts.ts` | `server` |
| `src/app/services/cli-transport/rate-limit-probe.ts` | `server` |
| `src/app/services/cli-transport/schema-file.ts` | `server` |
| `src/app/services/cli-transport/timeout-reason.ts` | `server` |
| `src/app/services/cli-transport/worker-cgroup-scope.ts` | `server` |
| `src/app/services/cli-transport/workspace-activity-contract.ts` | `server` |
| `src/app/services/cli-transport/workspace-progress.ts` | `server` |
| `src/app/services/dispatch-contract-question-node.ts` | `server` |
| `src/app/services/dispatch-contract-question.ts` | `server` |
| `src/app/services/docs-line-path.ts` | `server` |
| `src/app/services/idle-timeout-default.ts` | `server` |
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
| `src/app/services/task-delivery-base-stale-disk.ts` | `server` |
| `src/app/services/task-delivery-base-stale-node.ts` | `server` |
| `src/app/services/task-delivery-base-stale.ts` | `server` |
| `src/app/services/task-delivery-whitespace.ts` | `server` |
| `src/app/services/task-derived-scope-node.ts` | `server` |
| `src/app/services/task-derived-scope.ts` | `server` |
| `src/app/services/task-engine-source-fingerprint-node.ts` | `server` |
| `src/app/services/task-path-authorization-ledger.ts` | `server` |
| `src/app/services/task-scratch-archive.ts` | `server` |
| `src/app/services/task-shell-ledger.ts` | `server` |
| `src/app/services/task-timeout-renewal-port.ts` | `server` |
| `src/app/services/task-workspace-stratix-links-node.ts` | `server` |
| `src/app/services/team-guardrail-contract.ts` | `server` |
| `src/app/services/workspace-lifecycle-sweep.ts` | `server` |
| `src/app/services/world-manifest.ts` | `server` |
| `src/app/services/world-path.ts` | `server` |
| `src/architecture/contract-source.ts` | `server` |
| `src/architecture/law-waiver-audit.ts` | `server` |
| `src/core/__tests__/delivery-contract-scope-decision.test.ts` | `server` |
| `src/core/capability/__tests__/pool-routing.test.ts` | `server` |
| `src/core/capability/pool-routing.ts` | `server` |
| `src/core/character/__tests__/delete-guard.test.ts` | `server` |
| `src/core/dispatch-policy/__tests__/usage-class.test.ts` | `server` |
| `src/core/dispatch-policy/pull-reserve.ts` | `server` |
| `src/core/dispatch-policy/usage-class.ts` | `server` |
| `src/core/dispatch/__tests__/delivery-contract.test.ts` | `server` |
| `src/core/dispatch/__tests__/extra-repo-audit.test.ts` | `server` |
| `src/core/dispatch/__tests__/match-pull-reserve.test.ts` | `server` |
| `src/core/dispatch/extra-repo-audit.ts` | `server` |
| `src/core/dispatch/target-repo.ts` | `server` |
| `src/core/mission/__tests__/failed-delivery-disposition.test.ts` | `server` |
| `src/core/mission/__tests__/failed-delivery-envelope.test.ts` | `server` |
| `src/core/mission/__tests__/mission-asset-landing-lineage.test.ts` | `server` |
| `src/core/mission/__tests__/mission-external-home.test.ts` | `server` |
| `src/core/mission/__tests__/mission-harvest.test.ts` | `server` |
| `src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts` | `server` |
| `src/core/mission/__tests__/mission-pipeline.test.ts` | `server` |
| `src/core/mission/__tests__/mission-settle-evidence.test.ts` | `server` |
| `src/core/mission/__tests__/mission-settlement-ledger.test.ts` | `server` |
| `src/core/mission/__tests__/mission-settlement-ruling.test.ts` | `server` |
| `src/core/mission/__tests__/mission-wip-gate.test.ts` | `server` |
| `src/core/mission/__tests__/mission-withdraw-phase-trace.test.ts` | `server` |
| `src/core/mission/__tests__/operational-failure-codes-contract.test.ts` | `server` |
| `src/core/mission/failed-delivery-disposition.ts` | `server` |
| `src/core/mission/failed-delivery-envelope.ts` | `server` |
| `src/core/mission/mission-pipeline.ts` | `server` |
| `src/core/mission/settlement.ts` | `server` |
| `src/core/mission/wip-gate.ts` | `server` |
| `src/core/needs-you/__tests__/report-checklist.test.ts` | `server` |
| `src/core/needs-you/report-checklist.ts` | `server` |
| `src/core/session/__tests__/executor-capabilities.test.ts` | `server` |
| `src/core/session/__tests__/session-tail.test.ts` | `server` |
| `src/core/session/executor-capabilities.ts` | `server` |
| `src/core/session/session-tail.ts` | `server` |
| `src/core/task/run-policy.ts` | `server` |
| `src/core/theme/__tests__/demo-render-budget.test.ts` | `server` |
| `src/core/theme/demo-render-budget.ts` | `server` |
| `src/core/usage/fanout-cost.ts` | `server` |
| `src/core/usage/model-switch.ts` | `server` |
| `src/stratix-gateway/__tests__/agent-detection-probe-record.test.ts` | `server` |
| `src/stratix-gateway/__tests__/credential-preset.test.ts` | `server` |
| `src/stratix-gateway/__tests__/delivery-merge-failed.test.ts` | `server` |
| `src/stratix-gateway/__tests__/health-response-protocol-exposure.test.ts` | `server` |
| `src/stratix-gateway/api/routes/__tests__/team-guardrails.test.ts` | `server` |
| `src/stratix-gateway/api/routes/__tests__/team-previews.test.ts` | `server` |
| `src/stratix-gateway/api/routes/team-guardrails.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/arg-spelling.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/ask-progress.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/assign-failure-rollback-classification.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/assign-mission-rollback-reroute.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/assign-reroute-guard.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/cross-lane-mission-assign.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/delivery-merge-dirty-tree.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/domain-tools-s2b.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/domain-tools-s2c.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/domain-tools.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/envelope-v3.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/failed-delivery-merge.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/failed-rescue-fixture.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-aggregate-settle.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-exempt-settle.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/mission-units-update.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/pipeline.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/queue-observability.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/release-drift.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/run-receipt-wiring.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/s3-t1-wiring.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/s3-t2-wiring.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/s3-t3-wiring.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/s3-t4-wiring.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/session-archive-readback.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/stratix-worker-cli.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-cancel-orphan-exit.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-gitignore-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-intent-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-deliverable-scope-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-dispatch-precheck-exemptions.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-events-notfound.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-links.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-node-modules-dependency.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-preset-paths-assign.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-proxy-reject.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-target-repo.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/task-whitespace-exempt-assign.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/team-bootstrap.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/team-build.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/team-wizard.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/unit-balance-policy-order.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/unit-balance.test.ts` | `server` |
| `src/stratix-gateway/mcp/__tests__/unmerged-deliveries-convergence.test.ts` | `server` |
| `src/stratix-gateway/mcp/arg-spelling.ts` | `server` |
| `src/stratix-gateway/mcp/envelope-v3.ts` | `server` |
| `src/stratix-gateway/mcp/hold-writer.ts` | `server` |
| `src/stratix-gateway/mcp/surface-model.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/delivery-convergence.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/fanout-cost-preflight.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/lost-session-im-stop.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/mission-pending-question.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/mission-wip-dispatch-class.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-continue-from-wip.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-citation-intent.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-negative-prohibition.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-noise-reduction.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-read-intent.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-readonly-annotation.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-readonly-reference.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-extra-rw-scope.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-extra-writable-paths.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-output-budget-floor.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-status-blocked-question.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-status-output-activity.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-status-pending-questions.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-verification-output-scope.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/task-workspace-retain-explicit.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/__tests__/unmerged-deliveries-recheck.test.ts` | `server` |
| `src/stratix-gateway/mcp/tools/append-only-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/ask-progress.ts` | `server` |
| `src/stratix-gateway/mcp/tools/assign-mission-rollback.ts` | `server` |
| `src/stratix-gateway/mcp/tools/contract-consistency.ts` | `server` |
| `src/stratix-gateway/mcp/tools/contract-mismatch-audit.ts` | `server` |
| `src/stratix-gateway/mcp/tools/delivery-convergence.ts` | `server` |
| `src/stratix-gateway/mcp/tools/delivery-merge-failed-default.ts` | `server` |
| `src/stratix-gateway/mcp/tools/delivery-merge-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/domain.ts` | `server` |
| `src/stratix-gateway/mcp/tools/escalate-s3.ts` | `server` |
| `src/stratix-gateway/mcp/tools/executor-probe.ts` | `server` |
| `src/stratix-gateway/mcp/tools/executor-verify.ts` | `server` |
| `src/stratix-gateway/mcp/tools/fanout-cost-preflight.ts` | `server` |
| `src/stratix-gateway/mcp/tools/goal-links-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/goal-s3.ts` | `server` |
| `src/stratix-gateway/mcp/tools/mission-exempt-settle.ts` | `server` |
| `src/stratix-gateway/mcp/tools/mission-s3-t4.ts` | `server` |
| `src/stratix-gateway/mcp/tools/mission-suspend.ts` | `server` |
| `src/stratix-gateway/mcp/tools/orphan-settle.ts` | `server` |
| `src/stratix-gateway/mcp/tools/output-budget.ts` | `server` |
| `src/stratix-gateway/mcp/tools/pipeline-s3.ts` | `server` |
| `src/stratix-gateway/mcp/tools/pipeline.ts` | `server` |
| `src/stratix-gateway/mcp/tools/queue.ts` | `server` |
| `src/stratix-gateway/mcp/tools/release.ts` | `server` |
| `src/stratix-gateway/mcp/tools/s3-shared.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-checkpoint-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-links.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-progress-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-reopen-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-retry-ledger.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-s3-t2.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-s3-t3.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-s3-t4.ts` | `server` |
| `src/stratix-gateway/mcp/tools/task-s3.ts` | `server` |
| `src/stratix-gateway/mcp/tools/team-bootstrap-guardrails.ts` | `server` |
| `src/stratix-gateway/mcp/tools/team-bootstrap.ts` | `server` |
| `src/stratix-gateway/mcp/tools/team-wizard.ts` | `server` |
| `src/stratix-gateway/mcp/tools/team.ts` | `server` |
| `src/stratix-gateway/mcp/tools/unit-balance.ts` | `server` |
| `src/stratix-gateway/mcp/tools/verification-output-scope.ts` | `server` |
| `src/stratix-gateway/mcp/tools/wip-facts.ts` | `server` |
| `src/stratix-gateway/service/__tests__/boot-lost-contact-last-activity.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/boot-lost-contact-verdict-stop.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/branch-sweep.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/contract-question-loop-e2e.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/default-wiring-scope.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-gate-uncommitted.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-merge-docs-line.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-merge-guards.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/delivery-merge-line-routing.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/extra-repo-audit.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/log-noise-guard.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/memory-telemetry.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/minimax-lane-node-legs.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/mission-report-delivery-failure.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/model-request-timeout.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/probe-dispatch-disposition.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/probe-dispatch.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/probe-disposition-delivery-facts.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/process-death-watchdog.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/provision-timeout.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/release-drift-node.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/repo-ownership.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/revive-contract-replay.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/revive-wip-snapshot.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/root-discovery-routes.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/run-tool-policy-boot.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/secretref-store-boot.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/session-event-archive-readback.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/task-execution-settlement-wiring.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/task-output-activity-wiring.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/task-output-activity.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/task-path-authorization-timeout-renewal.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/verdict-execution-stopper.test.ts` | `server` |
| `src/stratix-gateway/service/__tests__/wip-snapshot-materialized-normalization.test.ts` | `server` |
| `src/stratix-gateway/service/branch-sweep.ts` | `server` |
| `src/stratix-gateway/service/delivery-commit-gate.ts` | `server` |
| `src/stratix-gateway/service/extra-repo-audit.ts` | `server` |
| `src/stratix-gateway/service/log-noise.ts` | `server` |
| `src/stratix-gateway/service/lost-session-residue.ts` | `server` |
| `src/stratix-gateway/service/memory-telemetry.ts` | `server` |
| `src/stratix-gateway/service/model-request-timeout.ts` | `server` |
| `src/stratix-gateway/service/orphan-task-reconcile.ts` | `server` |
| `src/stratix-gateway/service/probe-dispatch-config.ts` | `server` |
| `src/stratix-gateway/service/probe-dispatch-disposition.ts` | `server` |
| `src/stratix-gateway/service/probe-dispatch.ts` | `server` |
| `src/stratix-gateway/service/process-death-watchdog.ts` | `server` |
| `src/stratix-gateway/service/provision-timeout.ts` | `server` |
| `src/stratix-gateway/service/release-drift-node.ts` | `server` |
| `src/stratix-gateway/service/repo-ownership.ts` | `server` |
| `src/stratix-gateway/service/retained-workspace-reclaim-config.ts` | `server` |
| `src/stratix-gateway/service/revive-contract-replay.ts` | `server` |
| `src/stratix-gateway/service/revive-wip-snapshot.ts` | `server` |
| `src/stratix-gateway/service/root-discovery-routes.ts` | `server` |
| `src/stratix-gateway/service/task-engine-package-dir.ts` | `server` |
| `src/stratix-gateway/service/task-output-activity.ts` | `server` |
| `src/stratix-gateway/service/wip-base.ts` | `server` |

基线之后删除的文件：`src/app/__tests__/agent-manifest-client.test.ts`、`src/app/__tests__/appearance-preview-service.test.ts`、`src/app/__tests__/atlas-gateway-port.test.ts`、`src/app/__tests__/battlefield-play-layer.e2e.test.ts`、`src/app/__tests__/browser-node-build-gate.test.ts`、`src/app/__tests__/camera-view-port.test.ts`、`src/app/__tests__/camera-view-wiring.test.ts`、`src/app/__tests__/character-bake-degrade.test.ts`、`src/app/__tests__/character-bake-fixture.test.ts`、`src/app/__tests__/character-bake-service.test.ts`、`src/app/__tests__/character-creation-entry.test.ts`、`src/app/__tests__/character-creation-regression-entry.test.ts`、`src/app/__tests__/code-fx-sources.test.ts`、`src/app/__tests__/copilot-agent-choice.test.ts`、`src/app/__tests__/day-replay.test.ts`、`src/app/__tests__/demo-task-port.test.ts`、`src/app/__tests__/dev-flags-remote.test.ts`、`src/app/__tests__/gateway-link.test.ts`、`src/app/__tests__/hello-loop.test.ts`、`src/app/__tests__/helpers/creation-assembly.ts`、`src/app/__tests__/input-focus.test.ts`、`src/app/__tests__/m2-12-lobby-card.test.ts`、`src/app/__tests__/needs-you-port.test.ts`、`src/app/__tests__/onboarding-host.test.ts`、`src/app/__tests__/onboarding-tour-launch.test.ts`、`src/app/__tests__/onboarding-trigger.test.ts`、`src/app/__tests__/peer-turn-timeout.test.ts`、`src/app/__tests__/persistence/character-schema-v9.test.ts`、`src/app/__tests__/persistence/chat-service-client.test.ts`、`src/app/__tests__/persistence/exp-service-client.test.ts`、`src/app/__tests__/persistence/game-save-coordinator.test.ts`、`src/app/__tests__/persistence/pipeline-stamp-service-write.test.ts`、`src/app/__tests__/persistence/position-seed-owner.test.ts`、`src/app/__tests__/persistence/task-instance-read-wiring.test.ts`、`src/app/__tests__/persistence/unit-position-instance-id.test.ts`、`src/app/__tests__/pipeline-stamp-wiring.test.ts`、`src/app/__tests__/project-drawer-wiring.test.ts`、`src/app/__tests__/project-overview-click.test.ts`、`src/app/__tests__/remote-scene-state-replay.test.ts`、`src/app/__tests__/rts-focus-search.test.ts`、`src/app/__tests__/rts-overview-chrome.test.ts`、`src/app/__tests__/session-compress-config.test.ts`、`src/app/__tests__/session-history.test.ts`、`src/app/__tests__/task-214-closed-loop.test.ts`、`src/app/__tests__/task-board-client.test.ts`、`src/app/__tests__/team-plan-client.test.ts`、`src/app/__tests__/team-preview-guard.test.ts`、`src/app/__tests__/title-provider.test.ts`、`src/app/__tests__/unit-sprite-source.test.ts`、`src/app/__tests__/world-focus-navigation-instance-gate.test.ts`、`src/app/__tests__/world-navigation-preferences.test.ts`、`src/app/dev/fx-code-dev-main.ts`、`src/app/dev/hello-loop-entry.ts`、`src/app/dev/hello-loop-panel.ts`、`src/app/fx/code-fx-sources.ts`、`src/app/fx/fx-code-pixelfx.ts`、`src/app/main/__tests__/client-import-graph.test.ts`、`src/app/main/camera-view-port.ts`、`src/app/main/day-night-preference.ts`、`src/app/main/dev-flags.ts`、`src/app/main/input-focus.ts`、`src/app/main/main-entry.ts`、`src/app/main/onboarding-host.ts`、`src/app/main/onboarding-trigger.ts`、`src/app/services/__tests__/world-focus-navigation.test.ts`、`src/app/services/appearance-environment.ts`、`src/app/services/appearance-preview-game.ts`、`src/app/services/appearance-preview-service.ts`、`src/app/services/character-bake-service.ts`、`src/app/services/character-bake-store.ts`、`src/app/services/gateway-link.ts`、`src/app/services/remote-store/__tests__/m1-15-missing-project-instances.test.ts`、`src/app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts`、`src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts`、`src/app/services/remote-store/__tests__/remote-store.test.ts`、`src/app/services/unit-sprite-source.ts`、`src/app/services/world-focus-navigation.ts`、`src/app/services/world-navigation-preferences.ts`、`src/core/__tests__/task-pipeline.test.ts`、`src/core/task/__tests__/claim.test.ts`、`src/core/task/__tests__/wake-ticket.test.ts`、`src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts`、`src/electron/__tests__/chat-run-pid-namespace.test.ts`、`src/electron/__tests__/preload-read-channels-kept.test.ts`、`src/electron/__tests__/preload-retired-channels.test.ts`、`src/electron/main.ts`、`src/electron/preload.ts`、`src/hud/README.md`、`src/hud/__tests__/agent-catalog.test.ts`、`src/hud/__tests__/agent-panel-pipeline.test.ts`、`src/hud/__tests__/agent-panel.test.ts`、`src/hud/__tests__/appearance-unlock-catalog.test.ts`、`src/hud/__tests__/approval-tray-catalog.test.ts`、`src/hud/__tests__/battle-report.test.ts`、`src/hud/__tests__/battle-reserve-band.test.ts`、`src/hud/__tests__/battlefield-approval-tray.e2e.test.ts`、`src/hud/__tests__/battlefield-approval-tray.test.ts`、`src/hud/__tests__/battlefield-dispatch-dialog.test.ts`、`src/hud/__tests__/battlefield-task-dialog.cooldown.test.ts`、`src/hud/__tests__/bus-adapter.test.ts`、`src/hud/__tests__/character-appearance-edit.test.ts`、`src/hud/__tests__/character-capabilities.test.ts`、`src/hud/__tests__/character-chat-drawer.test.ts`、`src/hud/__tests__/character-creation-regression-wizard.test.ts`、`src/hud/__tests__/character-editor-tabs.test.ts`、`src/hud/__tests__/character-growth-tab.test.ts`、`src/hud/__tests__/character-screen.test.ts`、`src/hud/__tests__/click-health.test.ts`、`src/hud/__tests__/command-catalog.test.ts`、`src/hud/__tests__/command-line.test.ts`、`src/hud/__tests__/command-palette.test.ts`、`src/hud/__tests__/command-panel-copilot.test.ts`、`src/hud/__tests__/command-panel.test.ts`、`src/hud/__tests__/control-island.test.ts`、`src/hud/__tests__/copilot-toolbar-model.test.ts`、`src/hud/__tests__/current-task-projection.test.ts`、`src/hud/__tests__/day-replay.test.ts`、`src/hud/__tests__/demo-candidate-lister-wiring.test.ts`、`src/hud/__tests__/demo-candidates.test.ts`、`src/hud/__tests__/demo-panel-readability.test.ts`、`src/hud/__tests__/demo-playback.test.ts`、`src/hud/__tests__/demo-scenario.test.ts`、`src/hud/__tests__/demo-session.test.ts`、`src/hud/__tests__/demo-task-replay.test.ts`、`src/hud/__tests__/director-toggle.test.ts`、`src/hud/__tests__/empty-state.test.ts`、`src/hud/__tests__/error-glow.test.ts`、`src/hud/__tests__/focus-fire-cooldown.test.ts`、`src/hud/__tests__/gateway-banner.test.ts`、`src/hud/__tests__/growth-catalog.test.ts`、`src/hud/__tests__/growth-chart.test.ts`、`src/hud/__tests__/helpers/jsdom-styles.ts`、`src/hud/__tests__/helpers/shadow-widget.ts`、`src/hud/__tests__/hud-accepted-receipt-guard.test.ts`、`src/hud/__tests__/hud-layout.test.ts`、`src/hud/__tests__/icon-system.test.ts`、`src/hud/__tests__/immersive-layer.test.ts`、`src/hud/__tests__/interaction-matrix.test.ts`、`src/hud/__tests__/interaction-occlusion.test.ts`、`src/hud/__tests__/lobby-panel.test.ts`、`src/hud/__tests__/log-catalog.test.ts`、`src/hud/__tests__/log-drawer.test.ts`、`src/hud/__tests__/main-screen-narrow-rail-height.test.ts`、`src/hud/__tests__/main-screen-world-sync-status.test.ts`、`src/hud/__tests__/main-screen.test.ts`、`src/hud/__tests__/markdown.test.ts`、`src/hud/__tests__/marquee.test.ts`、`src/hud/__tests__/milestone.test.ts`、`src/hud/__tests__/minimap.test.ts`、`src/hud/__tests__/mission-confirm.test.ts`、`src/hud/__tests__/mission-detail.test.ts`、`src/hud/__tests__/mode-strip.test.ts`、`src/hud/__tests__/motion-signature.test.ts`、`src/hud/__tests__/motion-token-guard.test.ts`、`src/hud/__tests__/narrow-panel-collapse.test.ts`、`src/hud/__tests__/needs-you-catalog.test.ts`、`src/hud/__tests__/needs-you-inbox.test.ts`、`src/hud/__tests__/needs-you-mount.test.ts`、`src/hud/__tests__/new-task-dialog.test.ts`、`src/hud/__tests__/onboarding-appearance.test.ts`、`src/hud/__tests__/onboarding-custom-agent.test.ts`、`src/hud/__tests__/onboarding-screen.test.ts`、`src/hud/__tests__/onboarding-tour-backend.test.ts`、`src/hud/__tests__/onboarding-tour-narrow-geometry.test.ts`、`src/hud/__tests__/onboarding-tour.test.ts`、`src/hud/__tests__/onboarding-wizard-state.test.ts`、`src/hud/__tests__/pipeline-catalog.test.ts`、`src/hud/__tests__/pixel-icon-set.test.ts`、`src/hud/__tests__/project-drawer-catalog.test.ts`、`src/hud/__tests__/project-drawer-polish.test.ts`、`src/hud/__tests__/project-drawer.test.ts`、`src/hud/__tests__/prompt-composer.test.ts`、`src/hud/__tests__/replay-clock.test.ts`、`src/hud/__tests__/scan-band.test.ts`、`src/hud/__tests__/session-catalog-rows.test.ts`、`src/hud/__tests__/session-panel-drawer-layer.test.ts`、`src/hud/__tests__/session-panel-reading-column.test.ts`、`src/hud/__tests__/session-panel.test.ts`、`src/hud/__tests__/settings-screen.test.ts`、`src/hud/__tests__/sfx-service.test.ts`、`src/hud/__tests__/shortcut-catalog.test.ts`、`src/hud/__tests__/shortcut-help.test.ts`、`src/hud/__tests__/shortcut-manager.test.ts`、`src/hud/__tests__/shortcut-matrix.test.ts`、`src/hud/__tests__/skin-switch.test.ts`、`src/hud/__tests__/sound-engine.test.ts`、`src/hud/__tests__/sound-id-contract.test.ts`、`src/hud/__tests__/sound-sync.test.ts`、`src/hud/__tests__/state-view-current-only.test.ts`、`src/hud/__tests__/status-screen.test.ts`、`src/hud/__tests__/strat-button-aria-expanded.test.ts`、`src/hud/__tests__/swimlane-axis-rework.test.ts`、`src/hud/__tests__/swimlane-catalog.test.ts`、`src/hud/__tests__/swimlane-timeline.test.ts`、`src/hud/__tests__/swimlane.test.ts`、`src/hud/__tests__/task-assign-catalog.test.ts`、`src/hud/__tests__/task-board-catalog-backlog.test.ts`、`src/hud/__tests__/task-board-filter.test.ts`、`src/hud/__tests__/task-board-real-data.test.ts`、`src/hud/__tests__/task-board-recovery.test.ts`、`src/hud/__tests__/task-board.test.ts`、`src/hud/__tests__/task-output-catalog.test.ts`、`src/hud/__tests__/task-output-panel.test.ts`、`src/hud/__tests__/team-builder.test.ts`、`src/hud/__tests__/team-command.test.ts`、`src/hud/__tests__/team-onboarding.test.ts`、`src/hud/__tests__/team-wizard.test.ts`、`src/hud/__tests__/toast-host.test.ts`、`src/hud/__tests__/topbar-capsule-anchor.test.ts`、`src/hud/__tests__/topbar-task-shrink.test.ts`、`src/hud/__tests__/trophy-wall.test.ts`、`src/hud/__tests__/v34-feature-matrix.test.ts`、`src/hud/bridge/bus-adapter.ts`、`src/hud/bridge/gateway-link-port.ts`、`src/hud/bridge/team-preview-client.ts`、`src/hud/components/battlefield-approval-tray/approval-tray-catalog.ts`、`src/hud/components/battlefield-approval-tray/battlefield-approval-tray.ts`、`src/hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts`、`src/hud/components/battlefield-empty/battlefield-empty.ts`、`src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts`、`src/hud/components/chat-drawer/chat-catalog.ts`、`src/hud/components/chat-drawer/chat-drawer.ts`、`src/hud/components/chat-drawer/demo-fake-stream.ts`、`src/hud/components/command-palette/command-palette.ts`、`src/hud/components/demo-mode/battle-report.test.ts`、`src/hud/components/demo-mode/battle-report.ts`、`src/hud/components/demo-mode/demo-candidates.ts`、`src/hud/components/demo-mode/demo-playback.ts`、`src/hud/components/demo-mode/demo-registry.ts`、`src/hud/components/demo-mode/demo-replay-controller.ts`、`src/hud/components/demo-mode/demo-scenario.ts`、`src/hud/components/demo-mode/demo-session.ts`、`src/hud/components/demo-mode/demo-task-replay.ts`、`src/hud/components/empty-state/empty-state.ts`、`src/hud/components/gateway-banner/gateway-banner.ts`、`src/hud/components/growth-chart/growth-chart.ts`、`src/hud/components/marquee/marquee-catalog.ts`、`src/hud/components/marquee/marquee.ts`、`src/hud/components/marquee/milestone.ts`、`src/hud/components/minimap/minimap-projection.ts`、`src/hud/components/minimap/minimap.ts`、`src/hud/components/mode-strip/mode-strip.ts`、`src/hud/components/new-task-dialog/dispatch-budget.ts`、`src/hud/components/new-task-dialog/new-task-dialog.ts`、`src/hud/components/onboarding-tour/onboarding-tour-catalog.ts`、`src/hud/components/onboarding-tour/onboarding-tour.ts`、`src/hud/components/reading-column/__tests__/reading-column.test.ts`、`src/hud/components/reading-column/reading-column.ts`、`src/hud/components/reading-column/reading-logic.ts`、`src/hud/components/replay/day-replay.ts`、`src/hud/components/replay/replay-catalog.ts`、`src/hud/components/replay/replay-clock.ts`、`src/hud/components/replay/replay-controller.ts`、`src/hud/components/replay/replay-projection.ts`、`src/hud/components/rts-focus-search/rts-focus-search.test.ts`、`src/hud/components/rts-focus-search/rts-focus-search.ts`、`src/hud/components/screen-fx/error-glow.ts`、`src/hud/components/screen-fx/scan-band.ts`、`src/hud/components/screen-fx/screen-fx-catalog.ts`、`src/hud/components/sfx/sfx-service.ts`、`src/hud/components/shortcuts/shortcut-catalog.ts`、`src/hud/components/shortcuts/shortcut-help.ts`、`src/hud/components/shortcuts/shortcut-manager.ts`、`src/hud/components/task-output/task-output-catalog.ts`、`src/hud/components/task-output/task-output-panel.ts`、`src/hud/components/team-onboarding/team-onboarding.ts`、`src/hud/components/team-wizard/team-wizard-port.ts`、`src/hud/components/team-wizard/team-wizard.ts`、`src/hud/components/toast/toast-host.ts`、`src/hud/dev/hud-dev-entry.ts`、`src/hud/dev/hud-dev.html`、`src/hud/global.d.ts`、`src/hud/layers/__tests__/info-layer.test.ts`、`src/hud/layers/__tests__/layer-switch.test.ts`、`src/hud/layers/__tests__/occlusion.test.ts`、`src/hud/layers/info-layer.ts`、`src/hud/layers/layer-switch.ts`、`src/hud/layers/occlusion.ts`、`src/hud/layout/battle-reserve.ts`、`src/hud/layout/hud-layout.ts`、`src/hud/layout/narrow-viewport.ts`、`src/hud/lib/app-actions.ts`、`src/hud/lib/atlas-focus-event.ts`、`src/hud/lib/atlas-move-command.ts`、`src/hud/lib/command-registry.ts`、`src/hud/lib/draft-store.ts`、`src/hud/lib/markdown.ts`、`src/hud/lib/recent-commands.ts`、`src/hud/lib/team-builder.ts`、`src/hud/panels/agent-catalog.ts`、`src/hud/panels/agent-panel.ts`、`src/hud/panels/atlas-catalog.ts`、`src/hud/panels/command-catalog.ts`、`src/hud/panels/command-panel.ts`、`src/hud/panels/command-registry.ts`、`src/hud/panels/copilot-toolbar-model.ts`、`src/hud/panels/focus-fire-cooldown.ts`、`src/hud/panels/log-catalog.ts`、`src/hud/panels/log-drawer.ts`、`src/hud/panels/mission-confirm.ts`、`src/hud/panels/needs-you-catalog.ts`、`src/hud/panels/needs-you-inbox.ts`、`src/hud/panels/pipeline-catalog.ts`、`src/hud/panels/project-drawer-catalog.ts`、`src/hud/panels/project-drawer.ts`、`src/hud/panels/prompt-composer.ts`、`src/hud/panels/session-catalog.ts`、`src/hud/panels/session-panel.ts`、`src/hud/panels/swimlane-catalog.ts`、`src/hud/panels/swimlane-timeline.ts`、`src/hud/panels/swimlane.ts`、`src/hud/panels/task-assign-catalog.ts`、`src/hud/panels/task-board-catalog.ts`、`src/hud/panels/task-board.ts`、`src/hud/panels/trophy-catalog.ts`、`src/hud/panels/trophy-wall.ts`、`src/hud/screens/agent-manifest-port.ts`、`src/hud/screens/appearance-preview-port.ts`、`src/hud/screens/appearance-unlock-catalog.ts`、`src/hud/screens/backend-preferences-port.ts`、`src/hud/screens/character-catalog.ts`、`src/hud/screens/character-experience.ts`、`src/hud/screens/character-growth-data.ts`、`src/hud/screens/character-screen-chrome.ts`、`src/hud/screens/character-screen-events.ts`、`src/hud/screens/character-screen-templates.ts`、`src/hud/screens/character-screen.ts`、`src/hud/screens/copilot-agent-port.ts`、`src/hud/screens/custom-agents-port.ts`、`src/hud/screens/growth-catalog.ts`、`src/hud/screens/lobby-catalog.ts`、`src/hud/screens/lobby-panel.ts`、`src/hud/screens/main-screen-controls.ts`、`src/hud/screens/main-screen-layout.ts`、`src/hud/screens/main-screen-panels.ts`、`src/hud/screens/main-screen-style.ts`、`src/hud/screens/main-screen-view.ts`、`src/hud/screens/main-screen.ts`、`src/hud/screens/onboarding-catalog.ts`、`src/hud/screens/onboarding-screen.ts`、`src/hud/screens/persona-presets.ts`、`src/hud/screens/settings-screen.ts`、`src/hud/screens/status-catalog.ts`、`src/hud/screens/status-screen.ts`、`src/hud/sound-engine.ts`、`src/hud/theme/__tests__/css-token-parser.ts`、`src/hud/theme/__tests__/demo-mode.test.ts`、`src/hud/theme/__tests__/demo-readonly.test.ts`、`src/hud/theme/__tests__/fx-palette-reader.test.ts`、`src/hud/theme/__tests__/layer-tokens.test.ts`、`src/hud/theme/__tests__/pixel-font.test.ts`、`src/hud/theme/__tests__/playwright.config.ts`、`src/hud/theme/__tests__/skin-tokens.test.ts`、`src/hud/theme/__tests__/surface-token-cases.ts`、`src/hud/theme/__tests__/surface-tokens.browser.spec.ts`、`src/hud/theme/__tests__/surface-tokens.test.ts`、`src/hud/theme/__tests__/theme-controller.test.ts`、`src/hud/theme/__tests__/visual-tokens.test.ts`、`src/hud/theme/demo-mode.ts`、`src/hud/theme/demo-readonly.ts`、`src/hud/theme/fx-palette-reader.ts`、`src/hud/theme/layer-tokens.ts`、`src/hud/theme/motion-tokens.ts`、`src/hud/theme/pixel-font.ts`、`src/hud/theme/skin-icons.ts`、`src/hud/theme/skin-pixel-layer.css`、`src/hud/theme/surface-tokens.ts`、`src/hud/theme/theme-controller.ts`、`src/hud/theme/tokens-aurora.css`、`src/hud/theme/tokens-crimson.css`、`src/hud/theme/tokens-default.css`、`src/hud/theme/tokens-forest.css`、`src/hud/theme/tokens-mono.css`、`src/hud/theme/tokens-ocean.css`、`src/hud/theme/tokens-pixel.css`、`src/hud/theme/tokens-sunset.css`、`src/hud/theme/type-scale.ts`、`src/hud/theme/visual-tokens.ts`、`src/hud/widgets/icon-set.ts`、`src/hud/widgets/strat-button.ts`、`src/stratix-gateway/api/routes/lra.ts`、`src/stratix-gateway/lra/LRAService.ts`、`src/stratix-lra-bridge/LRAClient.ts`、`src/stratix-lra-bridge/LRAWatcher.ts`、`src/stratix-lra-bridge/types.ts`、`src/world/README.md`、`src/world/__tests__/ambience-layout.test.ts`、`src/world/__tests__/battlefield-initial-camera.test.ts`、`src/world/__tests__/battlefield-scene-reset.test.ts`、`src/world/__tests__/battlefield-state-refresh.test.ts`、`src/world/__tests__/bus-adapter.test.ts`、`src/world/__tests__/camera-nav.test.ts`、`src/world/__tests__/camera-overview.test.ts`、`src/world/__tests__/camera-shake.test.ts`、`src/world/__tests__/camera.test.ts`、`src/world/__tests__/click-semantics.test.ts`、`src/world/__tests__/code-fx-production-wiring.test.ts`、`src/world/__tests__/director-frame.test.ts`、`src/world/__tests__/director.test.ts`、`src/world/__tests__/exp-gain-flow.e2e.test.ts`、`src/world/__tests__/focus-link.test.ts`、`src/world/__tests__/focus-unit-wiring.test.ts`、`src/world/__tests__/ground-layout.test.ts`、`src/world/__tests__/info-layer.test.ts`、`src/world/__tests__/input-focus.test.ts`、`src/world/__tests__/instance-ceremony.test.ts`、`src/world/__tests__/interaction-fx.test.ts`、`src/world/__tests__/interaction-matrix.test.ts`、`src/world/__tests__/keyboard-priority.test.ts`、`src/world/__tests__/lobby-scene.test.ts`、`src/world/__tests__/motion.test.ts`、`src/world/__tests__/personality-cue.test.ts`、`src/world/__tests__/personality-index.test.ts`、`src/world/__tests__/personality-wiring.test.ts`、`src/world/__tests__/pixel-constitution.test.ts`、`src/world/__tests__/pixel-palette.test.ts`、`src/world/__tests__/progression-unlocks.test.ts`、`src/world/__tests__/project-overview-wiring.test.ts`、`src/world/__tests__/replay-board.test.ts`、`src/world/__tests__/replay-playback-control.test.ts`、`src/world/__tests__/scene-switch.test.ts`、`src/world/__tests__/spawn-camera-alignment.test.ts`、`src/world/__tests__/speech-bubble.test.ts`、`src/world/__tests__/speech-trigger.test.ts`、`src/world/__tests__/speech-wiring.test.ts`、`src/world/__tests__/task-building-layout-bounds.test.ts`、`src/world/__tests__/task-building-layout-plan.test.ts`、`src/world/__tests__/task-building.test.ts`、`src/world/__tests__/task-fx.test.ts`、`src/world/__tests__/task-queued-badge.test.ts`、`src/world/__tests__/task-speech-snapshot-wiring.test.ts`、`src/world/__tests__/time-mode.test.ts`、`src/world/__tests__/unit-color.test.ts`、`src/world/__tests__/unit-entrance.test.ts`、`src/world/__tests__/unit-position-seed.test.ts`、`src/world/__tests__/unit-presence.test.ts`、`src/world/__tests__/unit-registry.test.ts`、`src/world/__tests__/unit-sprite-sheet.test.ts`、`src/world/__tests__/unit-task-position-wiring.test.ts`、`src/world/__tests__/v34-feature-matrix.test.ts`、`src/world/__tests__/visual-spec.test.ts`、`src/world/appearance/__tests__/appearance-randomizer.test.ts`、`src/world/appearance/__tests__/bake-cache-key.test.ts`、`src/world/appearance/__tests__/brand-presets.test.ts`、`src/world/appearance/__tests__/building-bake-cache-key.test.ts`、`src/world/appearance/__tests__/building-composer-version.test.ts`、`src/world/appearance/__tests__/building-composer.test.ts`、`src/world/appearance/__tests__/building-part-registry.test.ts`、`src/world/appearance/__tests__/building-recipe-schema.test.ts`、`src/world/appearance/__tests__/building-render-pipeline.test.ts`、`src/world/appearance/__tests__/character-bake-fixture.test.ts`、`src/world/appearance/__tests__/character-composer.test.ts`、`src/world/appearance/__tests__/character-look.test.ts`、`src/world/appearance/__tests__/code-fx-policy.test.ts`、`src/world/appearance/__tests__/code-fx-routing.test.ts`、`src/world/appearance/__tests__/composer-version.test.ts`、`src/world/appearance/__tests__/fx-atlas.test.ts`、`src/world/appearance/__tests__/fx-palette.test.ts`、`src/world/appearance/__tests__/fx-variants.test.ts`、`src/world/appearance/__tests__/helpers/bake-fixture.ts`、`src/world/appearance/__tests__/helpers/building-sample-recipes.ts`、`src/world/appearance/__tests__/helpers/building-sample-writer.ts`、`src/world/appearance/__tests__/helpers/composer-version-hash.ts`、`src/world/appearance/__tests__/helpers/fakes.ts`、`src/world/appearance/__tests__/lpc-node-canvas.test.ts`、`src/world/appearance/__tests__/lpc-real-assets.test.ts`、`src/world/appearance/__tests__/part-registry.test.ts`、`src/world/appearance/__tests__/personality-gesture.test.ts`、`src/world/appearance/__tests__/phase-animation.test.ts`、`src/world/appearance/__tests__/spritesheet-path.test.ts`、`src/world/appearance/__tests__/task-animation.test.ts`、`src/world/appearance/__tests__/unit-animation.test.ts`、`src/world/appearance/appearance-randomizer.ts`、`src/world/appearance/bake-cache-key.ts`、`src/world/appearance/bake-sheet-meta.ts`、`src/world/appearance/brand-presets.ts`、`src/world/appearance/building-bake-cache-key.ts`、`src/world/appearance/building-composer-version.ts`、`src/world/appearance/building-composer.ts`、`src/world/appearance/building-part-registry.ts`、`src/world/appearance/building-recipe-schema.ts`、`src/world/appearance/building-render-pipeline.ts`、`src/world/appearance/building-sprite-png.ts`、`src/world/appearance/building-sprite-raster.ts`、`src/world/appearance/character-composer.ts`、`src/world/appearance/character-look.ts`、`src/world/appearance/code-fx-policy.ts`、`src/world/appearance/code-fx-routing.ts`、`src/world/appearance/code-fx-sources.ts`、`src/world/appearance/composer-version.ts`、`src/world/appearance/constants.ts`、`src/world/appearance/fx-asset-path.ts`、`src/world/appearance/fx-atlas.ts`、`src/world/appearance/fx-palette.ts`、`src/world/appearance/fx-sources.generated.ts`、`src/world/appearance/fx-variants.ts`、`src/world/appearance/image-cache.ts`、`src/world/appearance/part-config.ts`、`src/world/appearance/part-registry.ts`、`src/world/appearance/phase-animation.ts`、`src/world/appearance/spritesheet-path.ts`、`src/world/appearance/task-animation.ts`、`src/world/appearance/types.ts`、`src/world/appearance/unit-animation.ts`、`src/world/bridge/bus-adapter.ts`、`src/world/bridge/personality-index.ts`、`src/world/camera/__tests__/project-overview-layout.test.ts`、`src/world/camera/__tests__/project-overview-marker.test.ts`、`src/world/camera/camera-controller.ts`、`src/world/camera/camera-math.ts`、`src/world/camera/camera-nav.ts`、`src/world/camera/director-policy.ts`、`src/world/camera/director.ts`、`src/world/camera/index.ts`、`src/world/camera/project-overview-layout.ts`、`src/world/camera/project-overview-marker.ts`、`src/world/click-semantics.ts`、`src/world/dev/animation-dev-scene.ts`、`src/world/dev/animation-dev.html`、`src/world/dev/animation-main.ts`、`src/world/dev/fx-dev-main.ts`、`src/world/dev/fx-dev.html`、`src/world/dev/main.ts`、`src/world/dev/speech-dev-scene.ts`、`src/world/dev/speech-dev.html`、`src/world/dev/speech-main.ts`、`src/world/dev/world-dev.html`、`src/world/input-focus.ts`、`src/world/keyboard-priority.ts`、`src/world/motion.ts`、`src/world/objects/__tests__/building-layer.test.ts`、`src/world/objects/__tests__/code-fx-layer.test.ts`、`src/world/objects/__tests__/dependency-flow-layer.test.ts`、`src/world/objects/__tests__/dependency-flow.test.ts`、`src/world/objects/__tests__/fx-router.test.ts`、`src/world/objects/__tests__/pose-projection.test.ts`、`src/world/objects/__tests__/project-overview-layer.test.ts`、`src/world/objects/__tests__/projection-replay-consistency.test.ts`、`src/world/objects/__tests__/replay-pose.test.ts`、`src/world/objects/__tests__/replay-priority.test.ts`、`src/world/objects/__tests__/sprite-fx-touchpoints.test.ts`、`src/world/objects/__tests__/task-building-terminal-split.test.ts`、`src/world/objects/__tests__/task-building-visual-state.test.ts`、`src/world/objects/__tests__/timeline-replay.test.ts`、`src/world/objects/__tests__/unit-frame-runner.test.ts`、`src/world/objects/__tests__/window-light.test.ts`、`src/world/objects/ambience-layout.ts`、`src/world/objects/building-layer.ts`、`src/world/objects/cloud-layer.ts`、`src/world/objects/code-fx-layer.ts`、`src/world/objects/dependency-flow-layer.ts`、`src/world/objects/dependency-flow.ts`、`src/world/objects/director-frame-layer.ts`、`src/world/objects/director-frame.ts`、`src/world/objects/focus-link-layer.ts`、`src/world/objects/focus-link.ts`、`src/world/objects/fx-router.ts`、`src/world/objects/ground-layer.ts`、`src/world/objects/ground-layout.ts`、`src/world/objects/instance-nameplate.ts`、`src/world/objects/personality-cue.ts`、`src/world/objects/pose-projection.ts`、`src/world/objects/project-overview-layer.ts`、`src/world/objects/replay-board.ts`、`src/world/objects/replay-layer.ts`、`src/world/objects/replay-priority.ts`、`src/world/objects/selection-box.ts`、`src/world/objects/speech-bubble-layer.ts`、`src/world/objects/speech-bubble.ts`、`src/world/objects/speech-trigger.ts`、`src/world/objects/sprite-fx-layer.ts`、`src/world/objects/task-building.ts`、`src/world/objects/task-fx-layer.ts`、`src/world/objects/task-fx.ts`、`src/world/objects/timeline-replay.ts`、`src/world/objects/unit-entrance.ts`、`src/world/objects/unit-frame-runner.ts`、`src/world/objects/unit-layer.ts`、`src/world/objects/unit-object.ts`、`src/world/objects/unit-presence.ts`、`src/world/objects/unit-registry.ts`、`src/world/objects/unit-sprite-sheet.ts`、`src/world/objects/unit-sprite-source.ts`、`src/world/pixel-constitution.ts`、`src/world/scenes/BattlefieldScene.ts`、`src/world/scenes/LobbyScene.ts`、`src/world/scenes/fx-asset-scene.ts`、`src/world/scenes/scene-switch.ts`、`src/world/speech-spec.ts`、`src/world/theme.ts`、`src/world/time-mode.ts`、`src/world/visual-spec.ts`

### 5.2 PLAN 子行未覆盖的文件

下列文件落在 PLAN 的父行计数里，但不属于任何一行子目录归属，需要 PLAN 补一行才算齐（**本 manifest 不自行改判**）：

| 文件 | 本 manifest 归属 | 说明 |
|---|---|---|
| `src/__tests__/openclaw-run-event-stream.test.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/app/README.md` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/app/entry-paths.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/README.md` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/artifacts/doubao-stack-slices.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/artifacts/doubao-stack.manifest.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/artifacts/provenance.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/assets.d.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/index.html` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/main.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/run-carve.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/run-verify.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/screens/carve-stack-default.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/screens/carve-stack-pitch.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/screens/carve-stack-side.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/carve-stack/verification.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/README.md` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/VERDICT.md` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/catalog.html` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/catalog.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/frame.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/index.html` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/artifacts/interaction-loop.mp4` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/artifacts/npc-card.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/artifacts/validation.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/demo-data.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/index.html` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/main.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/orbit-flight.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/interaction-loop/run-video.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/lod.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/main.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/palette.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/perf-results.json` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/pipeline-canvas2d.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/pipeline-ply2d.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/pipeline.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/planet-field.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/run-catalog.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/run-perf.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/run-video.mjs` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L0-left-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L0-right-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L1-left-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L1-right-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L2-left-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/AB-L2-right-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-day-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-dusk-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-dusk-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-handoff1-mid-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-handoff1-mid-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L0-night-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-day-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-handoff2-mid-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-handoff2-mid-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L1-night-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L2-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L2-day-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L2-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/L2-night-ply2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-AB-L0-day.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-AB-L0-dusk.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-AB-L0-night.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L0-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L0-dusk-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L0-handoff1-mid-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L0-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L1-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L1-handoff2-mid-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L1-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L2-day-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/screens/recal-L2-night-canvas2d.png` | `server` | PLAN `src/app` 子目录表未列该文件 |
| `src/spike/planet-lod/volumes.ts` | `server` | PLAN `src/app` 子目录表未列该文件 |

### 5.3 PLAN 归属与现实冲突（单独列出，不自行改判）

| # | 条目 | PLAN 两处表述 | 本 manifest 的处置 |
|---|---|---|---|
| 1 | `src/core/store.ts` | 归属盘点写「runtime/store/managers 留 server」；契约化方案写 `@stratix/contracts` 收录「`CoreStore`/`StateListener` 等接口、无 IO 的初始状态」 | 按归属盘点判 `server`；接口与初始状态的抽取件留给 M1 单独立项 |
| 2 | `src/core/bus.ts` | 归属盘点只点名 `types.ts 等纯契约`；契约化方案把「本地 bus 小运行件」写进 `@stratix/contracts` | 按「等纯契约」并入 `contracts`（零 IO、零禁用依赖） |
| 3 | `src/app/__tests__` 内同时直引 World 与 server 模块的集成测试（**144** 个） | 阶段 1 写「同时 import server 内部实现的集成测试移到跨仓 e2e，不复制 server 源码进 World 单测」 | 跨仓 e2e 在双仓内没有落点，三值词表装不下；本 manifest 仍按被测对象归属，逐条列在 §5.4，跨仓剧本落地后需改判 |
| 4 | `src/architecture` 的 6 个跨仓规则文件 | 归属盘点写「架构测试随被测模块走；跨仓规则进契约 CI」 | 判 `contracts`（跨仓规则进契约 CI） |

### 5.4 跨仓 e2e 候选（PLAN 说移到跨仓 e2e，本 manifest 暂记被测对象归属）

| 测试文件 | 本 manifest 归属 | 直引的 server 模块数 | 直引的 World 模块数 |
|---|---|---:|---:|
| `src/app/__tests__/atlas-gateway-port.test.ts` | `stratix-world` | 9 | 1 |
| `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | `server` | 8 | 2 |
| `src/app/__tests__/camera-view-port.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/__tests__/chat-transport-bridge.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/cli-transport-dsh.test.ts` | `server` | 2 | 1 |
| `src/app/__tests__/copilot-agent-choice.test.ts` | `server` | 6 | 1 |
| `src/app/__tests__/demo-task-port.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/hello-loop.test.ts` | `stratix-world` | 2 | 6 |
| `src/app/__tests__/helpers/creation-assembly.ts` | `stratix-world` | 2 | 6 |
| `src/app/__tests__/m2-12-lobby-card.test.ts` | `server` | 3 | 2 |
| `src/app/__tests__/onboarding-tour-launch.test.ts` | `stratix-world` | 1 | 2 |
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
| `src/app/__tests__/rts-focus-search.test.ts` | `stratix-world` | 1 | 5 |
| `src/app/__tests__/session-history.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/__tests__/task-214-closed-loop.test.ts` | `stratix-world` | 2 | 3 |
| `src/app/__tests__/task-board-client.test.ts` | `stratix-world` | 1 | 1 |
| `src/app/__tests__/task-shell-ledger.test.ts` | `server` | 1 | 1 |
| `src/app/__tests__/team-plan-client.test.ts` | `stratix-world` | 2 | 1 |
| `src/app/__tests__/team-preview-guard.test.ts` | `server` | 2 | 2 |
| `src/app/services/__tests__/session-tail-old-reader.test.ts` | `server` | 3 | 2 |
| `src/app/services/remote-store/__tests__/m1-15-missing-project-instances.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts` | `stratix-world` | 7 | 3 |
| `src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts` | `stratix-world` | 1 | 2 |
| `src/app/services/remote-store/__tests__/remote-store.test.ts` | `stratix-world` | 1 | 1 |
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
| `src/hud/__tests__/task-board-r4.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-board-real-data.test.ts` | `stratix-world` | 7 | 2 |
| `src/hud/__tests__/task-board-recovery.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-board.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/task-status-line.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/team-entry-convergence.test.ts` | `stratix-world` | 1 | 3 |
| `src/hud/__tests__/team-onboarding.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/trophy-wall-pr.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/__tests__/trophy-wall.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/__tests__/v34-feature-matrix.test.ts` | `stratix-world` | 1 | 20 |
| `src/hud/layers/__tests__/info-layer.test.ts` | `stratix-world` | 2 | 1 |
| `src/hud/layers/__tests__/occlusion.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/panels/__tests__/task-board-mission-progress.test.ts` | `stratix-world` | 1 | 2 |
| `src/hud/theme/__tests__/fx-palette-reader.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/surface-tokens.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/theme-controller.test.ts` | `stratix-world` | 1 | 1 |
| `src/hud/theme/__tests__/visual-tokens.test.ts` | `stratix-world` | 1 | 1 |
| `src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts` | `server` | 4 | 2 |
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
