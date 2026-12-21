# 快赢轮：前后 RSS 与回滚点

统一口径：Node `v23.11.1`、Linux `/proc/<pid>/smaps_rollup` RSS、生产 dist、空数据目录、健康检查预热后采样。稳态取末点；启动期 agent 探测可能短暂出现额外进程，不计入常驻稳态。

| 步骤 | 提交 | 常驻进程 | 稳态树 RSS | 相对原始基线 | 行为验证 |
|---|---|---:|---:|---:|---|
| 原始基线 | `113ace5e`（源码基点） | 2 | 182.8 MiB | — | 健康检查与生产进程断言通过 |
| `start` 同进程薄壳 | `7e9057bd` | 1 | **126.4 MiB** | **-56.4 MiB** | 6 点采样；SIGTERM 退出码 0；残留 0 |
| 模型 SDK 按需 import | `b3aedd43` | 1 | **126.4 MiB** | **-56.4 MiB** | 原套件 24/24；两种 SDK 本地真实 HTTP 调用通过 |

**交付结果：生产 CLI 常驻树 182.8 → 126.4 MiB，合计 -56.4 MiB，超过 -30 MiB 目标。** gateway 单项约 131.8 → 126.4 MiB；50 MiB 目标见 `reachability.md`。

## 1. bin 壳薄化

- 改动：`bin/stratix.js start` 在原进程 `require` gateway，不再 spawn 一个常驻 Node 子进程。
- 证据：`quickwin-bin/perf-baseline-prod-cli-20261221T151659/`。
- 信号语义：gateway 自己注册 SIGINT/SIGTERM；测量驱动直接向原 CLI PID 发 SIGTERM，日志为 `[exit] worker-cli … code=0 signal=null`， teardown 残留 0。
- 回滚：`git revert 7e9057bd`。

## 2. 模型 SDK 按需 import

- 改动：`src/stratix-agent/core/LLMConnector.ts` 只保留 SDK 类型 import；第一次实际调用 provider 时才动态加载。加载 Promise 有缓存，失败可重试，并发首调不会重复初始化 client。
- 模块证据：`baseline/loaded-modules.txt` 与 `lazy-sdk/loaded-modules.txt`；空载模块 **1,145 → 978**，OpenAI 115 个与 Anthropic 52 个模块均不再空载。
- 堆证据：快照轮 heapUsed 约 42.7 → 42.2 MiB；同口径 RSS 在 0.1 MiB 报表精度下为 126.4 → 126.4 MiB，故 RSS 收益记为 **未分辨出**，不记 0.5 MiB RSS。
- 行为证据：`verify-lazy-sdk.json`。调用前两个 SDK 都未加载；OpenAI 并发两次 `/v1/chat/completions` 成功后只加载 OpenAI；随后 `/v1/messages` 成功才加载 Anthropic。
- 回滚：`git revert b3aedd43`。

## 3. V8 旗标：实验，不设默认

- 32 MiB old-space：启动 OOM，原始摘录 `v8-flags-32-oom.txt`。
- 48 MiB old-space + 1 MiB semi-space：最终单进程两轮稳态 **122.3 / 132.9 MiB**，见 `v8-flags-48-final/`；波动大，且没有真实 WorldState/任务输出的堆余量证明。
- 结论：不把这组旗标写进默认启动路径。若运维显式使用 `NODE_OPTIONS`，需另做持久世界态、长会话与并发任务压测；不得拿空载最好值作容量承诺。

## 4. Source map：无默认 RSS 收益

- 默认 Node 未启用 `--enable-source-maps`，外置 `.map` 不在正常请求路径读取。
- 发布 `package.json` 的 `files` 已排除 `dist/**/*.map`，无需为本任务改发布清单。
- 快照里的依赖内联 source map 是第三方 JS 自身字符串；真剥离需要改第三方产物或构建供应链，不属于零风险源码快赢。本轮不制造“删除外置 map 就降低 RSS”的假对照。

## 5. 依赖裁剪：不改清单

- 未改 `package.json` / `package-lock.json`，未运行 `npm install` / `npm ci`。
- 当前确定的空载冗余已通过按需 import 处理。SQL.js 是真实数据库运行时，直接删依赖会破坏持久化；native SQLite 替换属于深水方案，需要 ABI、Electron 兼容与数据迁移验收，不能伪装成删包。
