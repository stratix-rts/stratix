# Gateway 内存剖析（task_1797865388930_53）

## 口径与复现

- Node `v23.11.1`，Linux x64，空数据目录，生产 `dist/stratix-gateway/index.js`。
- 基线对照统一用 `/proc/<pid>/smaps_rollup` 的 `Rss`；树 RSS 是各进程 RSS 求和。快照采集本身会触发 GC，因此 `baseline/` 的快照轮只用于构成分析，不替代前后性能对照。
- `baseline/gateway.heapsnapshot` 是原始 V8 heap snapshot；`heap-summary.json` 只统计 shallow/self size，不宣称 retained size 或模块级 retained 归因。
- 复现：`node reports/design/memory-profile/run-profile.cjs`，再运行 `analyze-snapshot.cjs` 与 `analyze-smaps.cjs`；分层地板由 `runtime-floors.cjs` 复现。

## 1. 同口径基线

证据：`reports/perf/raw/perf-baseline-prod-cli-20261221T150616/`。

| 项目 | RSS MiB | PSS MiB | 说明 |
|---|---:|---:|---|
| bin 壳 | 51.0 | 14.3 | `node bin/stratix.js start` 父进程 |
| gateway | 131.8 | 84.1 | 子进程，稳态末点 134,996 KiB |
| **生产 CLI 树** | **182.8** | **98.4** | 两进程；2026-12-19 基线为 181.1 MiB |

独立生产桌面轮的 gateway 为 131.9 MiB（`reports/perf/raw/perf-baseline-prod-20261221T150539/`），与 CLI 子进程一致。

## 2. Gateway 内存构成

快照前运行时数据见 `baseline/runtime-metrics.json`，proc 数据见 `baseline/proc-{status,smaps_rollup,smaps}.txt`。

| 构成 | 实测 | 解释 |
|---|---:|---|
| gateway RSS | 117.1 MiB（快照轮 VmRSS） | 快照触发 GC 后低于常规稳态 131.8 MiB |
| V8 heap total | 45.3 MiB | `heapTotal=47,497,216` bytes |
| V8 heap used | 42.7 MiB | 以模块源码字符串、编译产物、对象为主 |
| external | 25.1 MiB | `external=26,340,311` bytes |
| arrayBuffers | 0.69 MiB | 不等同全部 external；WASM 等有独立 native 记账 |
| heap snapshot self size | 61.2 MiB | 快照后 GC 口径，不能与 heapUsed 直接逐项对账 |
| snapshot native/ArrayBufferData | 22.0 MiB | native 类合计 23,082,410 bytes，其中 ArrayBufferData 占绝大多数 |
| snapshot string | 20.7 MiB | 含编译后 JS 源文本与依赖内联 source map 文本 |
| snapshot code | 6.8 MiB | BytecodeArray、TrustedByteArray、ScopeInfo 等 |
| WorldState JSON | 2.8 KiB | 空世界；13 条 agent 探测结果占约 2.0 KiB |
| WorldState sessions | 0 条 | 会话摘要有界；事件本体在 SQLite，不堆在 WorldState |

`baseline/proc-smaps-summary.json` 将文件映射与匿名页拆开。Node 二进制映射约占 51.4 MiB RSS、但 PSS 仅约 4.9 MiB，体现大量共享页；匿名/特殊映射承载 V8/WASM/native 私有页。单用 smaps 不能把匿名页精确归给某个 JS 模块。

### 模块清单与贡献代理

共加载 **1,145** 个 JS 模块，完整路径在 `baseline/loaded-modules.txt`。下表的 source bytes 是已加载文件的磁盘字节和，只作模块规模代理，**不是 RSS 贡献值**；实际 RSS 由源码字符串、字节码、对象、JIT 与运行时共享页共同形成。

| 模块组 | 文件数 | source MiB |
|---|---:|---:|
| `dist/app` | 212 | 3.22 |
| `dist/stratix-gateway` | 130 | 2.44 |
| `dist/core` | 108 | 1.06 |
| contracts 的 `dist/cjs` | 72 | 0.63 |
| `dist/stratix-agent` | 42 | 0.30 |
| OpenAI SDK | 115 | 0.37 |
| Anthropic SDK | 52 | 0.24 |
| Handlebars | 33 | 0.63 |
| zod | 95 | 0.96 |

入口静态 import 把 HTTP、MCP、Atlas、执行环、所有 CLI adapter 和两种模型 SDK 一并装入。OpenAI/Anthropic 只在真正建立对应模型连接时需要，是第一批按需 import 候选。

## 3. 运行时地板

证据：`runtime-floors.json`；每个独立进程均在显式 GC 后读取 VmRSS 与 smaps RSS。

| 独立进程 | RSS MiB | heapUsed MiB | external MiB |
|---|---:|---:|---:|
| 空 Node | 48.5 | 3.7 | 1.4 |
| Express 已加载 | 67.7 | 7.4 | 1.8 |
| SQL.js 空库 | 53.4 | 4.2 | 22.6 |
| Express + SQL.js | 70.8 | 7.8 | 23.0 |

这些项不能线性相加：共享页、GC 与 WASM 页触碰程度会影响合计。但空 Node 已接近 50 MiB，完整 gateway 在同进程模型下达 50 MiB 没有可用应用余量。

## 4. V8 旗标实验

| 实验 | 结果 | 证据 |
|---|---|---|
| `--max-old-space-size=32 --max-semi-space-size=1` | **启动 OOM / SIGABRT**；存活堆约 29.5 MiB 时撞限 | `v8-flags-baseline/` 与运行日志记录 |
| `--max-old-space-size=48 --max-semi-space-size=1` | CLI 树 **182.8 → 168.1 MiB**（-14.7）；gateway 131.8 → 119.1 MiB | `v8-flags-48/perf-baseline-prod-cli-20261221T151218/` |

48 MiB 是空载可运行点，不给真实 WorldState、会话与任务输出留足堆预算，因此不作为无条件的生产默认值。后续只考虑显式运维配置，并需负载压测。

## 5. 快赢决策

1. `start` 直接在当前进程加载 gateway：去掉 51 MiB 父壳，同时保留原 PID、stdin/stdout 与 SIGINT/SIGTERM 的 gateway 原生处理。
2. 模型 SDK 改成首次使用时动态 import：直接削减空载模块图，实测后再决定保留。
3. SQL.js 是 external/native 的主要确定来源；迁移 native SQLite 或独立存储进程属于深水方案，不能把它当零风险依赖裁剪。
4. 默认 Node 未启用 `--enable-source-maps`，外置 `.map` 不会在正常请求路径载入；发布 `files` 已排除 `dist/**/*.map`。本轮不制造“剥 map 就降 RSS”的假收益。
5. `package.json` / lockfile 保持不动；若后续确需运行时依赖变更，必须走合同提问回执。
