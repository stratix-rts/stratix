# 50 MiB 可达性与替代方案

## 结论

**完整 gateway 在 Node `v23.11.1` 单进程内常驻 RSS ≤50 MiB，本轮判定不可达。** 这是测量边界结论，不是以调低堆上限硬凑数字。

| 边界 | RSS | 含义 |
|---|---:|---|
| 原始生产 CLI 树 | 182.8 MiB | bin 壳 + gateway |
| **本轮默认可交付状态** | **126.4 MiB** | 单进程；真实健康检查、信号与回归验证 |
| 48 MiB 堆上限实验 | 122.3 / 132.9 MiB | 两轮空载；非默认，缺负载余量 |
| 空 Node 进程 | 48.5 MiB | 只有约 1.5 MiB 到 50 MiB 的余量 |
| Express + SQL.js 地板 | 70.8 MiB | 尚未包含 core、MCP、Atlas、执行环与路由 |

默认最终状态 PSS 约 75.8 MiB；PSS 与 RSS 是不同口径，不能用 PSS 数字宣布 RSS 50 MiB 达标。

## 为什么调参不够

1. 空载快照有 42.7 MiB heapUsed、25.1 MiB external；完整模块图即使经过 SDK 按需加载仍有 978 个 JS 模块。
2. SQL.js 必须保留 WASM 与数据库运行时；快照 native/ArrayBufferData 约 22 MiB。
3. Node 二进制映射与基础运行时已经接近目标全集。将 old-space 限到 32 MiB 会在启动时 OOM；48 MiB 也没有把 RSS 压到 50 MiB 附近。
4. WorldState 空载只有约 2.8 KiB，删业务状态不能解决基础运行时与模块图成本。真实数据越大，50 MiB 只会更不可能。

## 现实目标与路线

### 近期：Node 继续承载完整功能

- **已达成**：生产 CLI ≤130 MiB（实测 126.4 MiB）。
- 下一阶段工程目标可设 **100 MiB 量级探索**，不是承诺：评估 native SQLite、服务端 bundle/tree-shaking、MCP/Atlas/模型通道按需装配，并对真实世界态做堆压测。
- native SQLite 必须单独解决 Node/Electron ABI、服务器包运行时依赖、既有 sql.js 原子整库导出语义、迁移与回滚；本任务没有改依赖清单。

### 严格 50 MiB：运行时迁移

若“单个常驻 gateway 进程 RSS ≤50 MiB”是硬合同，推荐做 Go 或 Rust 的最小常驻控制面原型，Node 执行环按需拉起：

1. 先钉兼容面：`/health`、world-sync、MCP 工具合同、SQLite 读写单写者、任务租约与关停语义。
2. 用 Go/Rust 实现 HTTP + WebSocket + SQLite + 调度泵最小闭环，以同一批契约测试对跑；目标预算 30–50 MiB RSS。
3. Node 的 CLI adapter / worker 执行环通过窄口进程协议调用，只派单时启动，空闲退出。
4. 按路由逐步切换并保留 Node 回退，不做一次性全量重写。

主要代价是 590 文件后端入口闭包对应的状态机与集成 parity，迁移成本远高于本轮快赢；应以契约测试通过率、重启恢复、关停和内存四点共同验收。

Bun/Deno/Node SEA 只能作为待测原型：当前没有本机同口径数据，不能预设它们能到 50 MiB。SEA/bundle 主要改善分发与启动，也不自动消除 Node 基础 RSS。

### 进程拆分：只拆 native/按需工作，不叠 Node 壳

- **存储 sidecar**：用小型 native 进程承载 SQLite，可去掉 SQL.js WASM；gateway 仍有 Node 与完整 JS 模块图，单独到 50 MiB 仍缺乏依据。
- **MCP/执行环按需进程**：减少常驻功能面，但要先拆清与 WorldState 单写者、票台和租约的共享状态。
- **每域一个 Node 进程**：每个进程都支付约 48.5 MiB 空 Node 地板，树 RSS 往往更高，不是降总内存路线。

## 口径决策点

- 若目标是“gateway 单进程”而非“含 worker 的全系统”，native 控制面还有工程路径。
- 若目标是“Stratix + 所有 worker 总 RSS ≤50 MiB”，与单个 Claude Code 空闲 300+ MiB 的现况冲突，需改产品目标。
- 若接受 PSS，应另立 PSS 门槛与共享页口径；本轮默认最终 PSS 75.8 MiB，同样尚未到 50 MiB。
