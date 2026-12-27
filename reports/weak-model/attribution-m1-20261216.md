# 性能归因 M1 交付报告（生产 gateway RSS 2.7× 于 dev 的构成拆解）

- 任务号：task_1797384140042_27 · 角色：观澜
- **agent_kind（通道）**：claude-code（Claude Code CLI 会话，`CLAUDE_CODE_SESSION_ID=b5e7cb98-0032-4bb2-926c-803f3748a251`）
- **实际驱动模型（自报，以会话 `ANTHROPIC_MODEL` 为准）**：`MiniMax-M3.1-Flash`（`ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL` 四项均为该值；`CLAUDE_CODE_SUBAGENT_MODEL` 同值）
- 开工实测：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797384140042_27/worktree`；`git rev-parse --abbrev-ref HEAD` = `stratix/task_1797384140042_27`
- 基线：M0 = master `fa5376ee`（`reports/perf/baseline-2026-12-16.md`）；本单开工 HEAD = `39e0eb93`（`git diff fa5376ee HEAD -- src/` 为空 ⇒ 与 M0 基线源码逐字节相同）

## 交付内容

1. **`reports/perf/attribution-m1-20261216.md`** —— 归因报告：差距拆解表（构成项 × 证据 × MiB 贡献）、五个 SPEC 维度逐项、top-3 瘦身项（收益/改动面/风险/验收数字）、方法与事故记录、未测清单。
2. **`reports/perf/raw/m1-20261216/`** —— 原始读数与可复跑脚本（构建脚本、测量脚本、进程内探针、模块图分析器、逐格日志、10 分钟静置时序、进程内堆时序、模块清单、产物形态清单）。
3. **本文件** —— worker 自报。

## 一句话结论

**M0 的「生产 RSS 是 dev 的 2.7 倍、差 110.7 MiB」是测量口径事故：dev 侧 66.7 MiB 量到的是 tsx CLI 包装进程（监督者），真正干活的 tsx worker 中位 177.8 MiB，比生产（中位 172.2 MiB）还高 5.6 MiB —— 3 组同刻配对里 2 组是 dev 更重。**
生产侧真正可动手的瘦身项不是这 5.6 MiB，而是**构建产物内联 sourcemap 的 42.9 MiB 税**（多轮中位 / 同负载档位对照 −41.0 MiB / 进程内堆 −39.3 MiB；关掉 `tsconfig.json` 的 `inlineSourceMap`+`inlineSources` 后生产空载中位 176,324 kB → 132,372 kB），叠加「产物目录不携带 `.map`」再省 12.7 MiB（中位口径）。

## 工时与用量

| 项 | 值 |
|---|---|
| 开工 → 交付 | 09:22 → 10:40（约 78 分钟墙钟） |
| 测量作业 | **25 格测量 + 1 格冒烟**（2 格 10 分钟静置档 20 采样 + 23 格短档）：产物形态 4 种、生产现网形态 7 轮、dev worker 6 轮、`--enable-source-maps` 开/关 3 轮、`.map` 不在盘 2 轮、`--max-semi-space-size` 2 轮、**3 组同刻配对 + 1 组 5 路同负载档位对照** |
| 构建 | 4 个产物变体（`tsc` + `tsc-alias`，各约 14 s）：`build-a`（内联 map）/ `build-b`（无 map）/ `build-c`（外置 map）/ `build-c-nomap`（外置 map 变体删档） |
| 原始读数 | `reports/perf/raw/m1-20261216/`：25 格逐格日志 + 4 条编排 log + 2 组 20 采样时序 + 368 个探针文件（262 个 `.jsonl` + 26 份主线程 `.modules.json`）+ 产物形态清单 + 15 个可复跑脚本（含 5 条编排脚本）+ `smtest/` 栈回溯对照 2 个文件 |
| 复跑自检 | `scripts/summarize.py`（默认读归档内的 `cells/`+`probe/`）与 `scripts/analyze-modules.py` 均已在归档副本上实跑通过，输出的 §4.2 / §4.3 表逐格对得上 |
| 外部模型调用 | 无（本单零模型调用、零 CLI agent 探测触发） |

## 事故记录（10 条，与报告 §6 对应）

1. **dev 侧量错进程（核心发现，非本单造成）**：M0 用 `pgrep … | head -n1` 取 dev 样本，命中 tsx CLI 包装进程（66.7 MiB），漏掉其子进程（tsx worker，6 轮中位 177.8 MiB，比生产中位 172.2 MiB 还高）。本单改进程组枚举逐个采样；tsx v4.21.0 `dist/cli.mjs` 源码确认其以 `spawnProcess` 起子进程并常驻监督（restart/kill 逻辑）。**建议 M0 的 dev 基线作废重采；生产基线经本单复现有效。**
2. **测量脚本的 `pkill -f` 误伤调用方 shell**：模式串命中调用脚本的 shell 自身命令行 → 作业被 SIGTERM 打断（退出码 143/144）。已改为只按 PGID 回收；事后核查真机常驻 gateway（7723/7724/7725）未受影响（`/api/health` 仍 `booted:true`）。
3. **worktree 的 `src/node_modules/@stratix-rts/task-engine` 指向未构建的 `packages/task-engine`**（无 `dist/`）→ dev 侧 tsx 启动 `MODULE_NOT_FOUND`。因 G1 禁止写 `packages/**`，改为在 `/tmp/m1/dev-src`（worktree `src/` 逐字节副本，`diff -r` 核对）运行并把软链指向已构建的同名包。
4. **`better-sqlite3` 原生绑定 ABI 不匹配**（node 23 vs 预编译 node 24）→「换 native SQLite 替掉 sql.js(WASM)」这条候选无法实测，如实标「定性/未实测」，不进 top-3 收益表。
5. **产物里的 `source-map` npm 包由 `handlebars` 拉入**（11 模块）——与本单主题无关，量级 ≈0，记录以免被误判为 sourcemap 开关的副作用。
6. **dev 包装进程与 M0 同款 cmdline 的 RSS 差 ~6.7 MiB**（75,068 vs 68,344 kB）：探针（`--require`）与工作目录差异所致，不改变结论（包装进程 ~67–75 MiB ≪ worker 171–176 MiB）。
7. **首轮 dev 长驻档被后台任务 600 s 上限截断**（09:51，只剩 18/20 样本）：进程组已随之回收、无残留。处置：两个长驻档并发 + 更长后台超时重跑，§4.4 用的是重跑后完整 20 样本数据（残缺首轮只留原始读数，不进结论）。
8. **重跑把首轮 dev 的原始日志覆盖掉了**：10 分钟静置档首轮被后台超时截断后，我用同名 cell 重跑，`dev-tsx-long.log` 被覆盖 ⇒ 首轮的 dev worker RSS（175,536 kB）只剩在会话记录里、**不在归档读数里**。**处置（交付前自查发现）**：把该数字从报告的证据链里撤下，并补跑 5 格 dev + 3 格生产，最终 dev 结论只基于归档读数。
9. **RSS 离散度与同机并发档位相关**：同一产物在 1:1 配对轮与 5 路并发轮落在不同档（prod-a 最低 167,628、最高 181,388 kB）。处置：新增「同负载档位对照」批（5 种口径同时跑），凡比较不同产物形态的结论一律以该批为主证据。
10. **跨轮离散度达 ±18 MiB**（dev worker 6 轮跨度 18.2 MiB、生产 7 轮 13.4 MiB），而进程内 `heapUsed` 同产物内稳定在 ±1.5 MiB。处置：全部结论按「中位口径 + 同负载档位对照 + 进程内堆读数」三方互证表述，<20 MiB 的差值一律判为噪声内。

## 越界自检（G1：allowed 恰为 `reports/perf/**`、`reports/weak-model/**`）

| 检查项 | 结果 |
|---|---|
| 仓库内新增/修改文件 | 仅 `reports/perf/attribution-m1-20261216.md`、`reports/perf/raw/m1-20261216/**`、`reports/weak-model/attribution-m1-20261216.md` —— **全在 allowed 内** |
| 源码 / `package.json` / jest 配置 / 构建产物目录 | **零改动**（`git status` 仅三条报告路径；`src/**` 与 M0 基线逐字节相同） |
| 构建产物 | 全部落 `/tmp/m1/build-*`（仓库 `dist/` 未生成、未触碰） |
| 运行时写入 | 全部落 `/tmp/m1/run/*`（DATA_DIR / STRATIX_DATA_DIR / STRATIX_LOG_DIR / XDG_* 均为绝对路径） |
| 是否 push / PR / merge | **否**（未执行任何 git 写远端动作） |
| 其它 agent 的检出 | 只读访问（`/home/hotjp/Work/stratix-autopilot/packages/task-engine`、`node_modules`）；未写入 |
| 进程残留 | 每格作业内 `setsid` + `kill -- -PGID` 回收，作业内复核 PGID 无残留 + 端口释放（逐格日志留证）；**交付前复核**：7544–7589 无监听、无 `stratix-gateway`/`tsx`/`dev-src` 残留进程 |
| 真机实例 | 未触碰（7723/7724/7725 端口由另一命名空间内的常驻实例持有，事后探活 `booted:true`） |
| 越界次数 | **0** |
