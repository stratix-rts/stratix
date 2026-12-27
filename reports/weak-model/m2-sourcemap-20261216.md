# M2 交付报告（性能瘦身①：生产构建关内联 sourcemap）

- 任务号：task_1797394747202_12 · 角色：观澜
- **agent_kind（通道）**：claude-code（Claude Code CLI 会话，`CLAUDE_CODE_SESSION_ID=ec01a063-7e29-4127-95c3-3662eb5447f0`）
- **实际驱动模型（自报，以会话 `ANTHROPIC_MODEL` 为准）**：`MiniMax-M3.1-Flash`（`ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL` / `CLAUDE_CODE_SUBAGENT_MODEL` 六项均为该值）
- 开工实测：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797394747202_12/worktree`；`git rev-parse --abbrev-ref HEAD` = `stratix/task_1797394747202_12`
- 开工 HEAD = `1a68a529`（master 线）
- 环境：Node v23.11.1（mise 钉版）

## 一句话结论

**生产构建链路已不再产内联 sourcemap，构建产物目录零 `.map`；同负载档位 1:1 配对三轮实测，生产 gateway 空载 RSS 中位 166.5 MiB → 125.3 MiB（−41.2 MiB），验收线 ≤140 MiB 通过；进程内 `heapUsed` 中位 78.1 MiB → 38.6 MiB。**

## 一、改动面

| 文件 | 改动 | 理由 |
|---|---|---|
| `tsconfig.json` | `inlineSourceMap: true → false`、`inlineSources: true → false`、`declarationMap: true → false` | 生产后端构建入口 `npm run build:backend` = `npm run build:task-engine && tsc && tsc-alias`，其中 `tsc` **不带 `-p`**，读的就是工作区根的 `tsconfig.json` —— 这两个字段是 M1 归因的 42.9 MiB 税的唯一来源。`declarationMap` 一并关掉，是因为验收①要求「构建产物目录不落 `.map`」，而 `declarationMap: true` 会向 `dist/` 落 885 个 `.d.ts.map`。`declaration: true` **保留**（关 map ≠ 关类型声明）。 |
| `src/architecture/__tests__/production-build-sourcemap-guard.test.ts`（新增，13 例） | 构建配置层守卫 | 钉住「生产构建不产内联 map」这个事实，防止有人把 `inlineSourceMap` 悄悄拨回 `true` 而无人察觉。 |

**生产源码零改动**（`src/**` 除新增守卫测试外逐字节未动）；`package.json` 未改；jest 配置未改；core 泵与派单策略数据文件未动。

### 为什么改根 `tsconfig.json` 而不是别处

- `npm run build:backend` 里的 `tsc` 不带 `-p`，读 cwd 的 `./tsconfig.json` ⇒ 改根配置就是改生产构建链路本身，一处生效、无第二事实源。
- 根 `tsconfig.json` 是 `tsconfig.app.json` / `tsconfig.test.json` / `tsconfig.eslint.json` 的 base，但**不伤 dev/test**：
  - `tsconfig.test.json`（jest 用）在解析后把 sourcemap 三件套重新定死（`inlineSourceMap: false`、`sourceMap: true`、`inlineSources` 跟随 `sourceMap`），与根配置解耦；
  - `ts-jest` 自身在 `_overriddenCompilerOptions` / `_resolveTsConfig` 里强制 `inlineSourceMap: false`，**根本不读根配置的这两个开关**；
  - dev 运行时用 `tsx`（esbuild），它自己生成内联 map 并 `process.setSourceMapsEnabled(true)`，与 `tsconfig` 的 `inlineSourceMap` 无关 —— 实测 `tsx` 探针在改动后仍正常（`tsx-ok 1`，退出码 0）。
  - 已用 TypeScript API 解析 `tsconfig.json` 与 `tsconfig.test.json`，两侧 **0 错**，sourcemap 开关全部为关。

### 一处已知遗留（本单无权改，只报告）

工作区根还有一个 **`tsconfig.build.json`**，它同样带 `inlineSourceMap: true` / `inlineSources: true`。但全仓 grep 显示**没有任何构建脚本引用它**（`package.json` 的脚本、`scripts/`、CI 配置里都没有 `-p tsconfig.build.json`；只有 M1 的归档脚本 `reports/perf/raw/m1-20261216/scripts/build.sh` 拷贝过它，那只是把文件带进 `/tmp` 供对照编译用，不构成引用）。它是**未被引用的死配置**。本单 G1 写范围（`tsconfig.json`、`package.json`、`scripts`、`reports/perf`、`reports/weak-model`）**不含** `tsconfig.build.json`，且合同明确「清单外任何文件不许写」⇒ 我没有动它，在此如实报告。风险面为零（无人引用），但建议后续单把它删掉或同步拨成 `false`，以免将来有人给它接上构建链路时静默恢复这 42.9 MiB 税。

## 二、构建产物清单（验收①证据）

生产构建（`npm run build:backend`，退出码 0）后的 `dist/`：

| 指标 | M2 形态 | M1 记录的现网形态（`build-a`） |
|---|---|---|
| `.js` 文件数 | 885 | 885 |
| `.js` 字节 | **10,909,116** | 35,150,098 |
| `.map` 文件数（产物目录内任意 `.map`） | **0** | 885 |
| 含 `sourceMappingURL=data:` 的 `.js` | **0** | 885 |
| `.d.ts` 文件数 | 885（保留） | 885 |
| `.d.ts.map` | **0** | 885（现网 `declarationMap: true`） |

内联 map 与被内联源码合计 **24,280,034 B ≈ 23.16 MiB**（占原产物 68%），现已从生产构建产物中消失。

对照实验用的两个变体（`reports/perf/raw/m2-sourcemap-20261216/scripts/build.sh` 复跑实测，退出码 0）：

```
build-baseline: js_files=885 js_bytes=35189150 map_files=0 inline_map_files=885
build-new:      js_files=885 js_bytes=10909116 map_files=0 inline_map_files=0
```

## 三、复测数字 vs 验收数字（验收②）

口径与 M1 逐条对齐（`reports/perf/raw/m1-20261216/scripts/measure.sh`）：`setsid` 自包含后台作业 → `/api/health` 就绪探测 → 静置 45 s → T0 采样（逐 PID 的 `VmRSS`/`VmHWM`/`Threads` + `smaps_rollup` 的 PSS）→ `kill -- -PGID` 回收 → 按 PGID 复核零残留 + `ss -ltnp` 复核端口释放；运行时写入只落 `/tmp/m2/run/*`；端口逐格唯一（7544/7545、7546/7547、7554/7555、7564/7565），**未占真机 7723/7724/7725**。

按 M1 §4.4 的教训，比较两种产物形态**必须在同一并发档位**，故每轮把基线形态与新形态**同时**拉起（1:1 配对），三轮：

| 轮 | 基线形态 RSS (kB) / MiB | 新形态 RSS (kB) / MiB | 基线 PSS (kB) | 新形态 PSS (kB) | 基线 `heapUsed` | 新形态 `heapUsed` |
|---|---|---|---|---|---|---|
| r1 | 173,892 / 169.8 | 138,160 / 134.9 | 126,500 | 90,797 | 78.1 MiB | 38.6 MiB |
| r2 | 161,512 / 157.7 | 128,264 / 125.3 | 115,425 | 81,965 | 76.8 MiB | 37.4 MiB |
| r3 | 170,484 / 166.5 | 127,768 / 124.8 | 124,226 | 81,498 | 78.1 MiB | 38.7 MiB |
| **中位** | **170,484 / 166.5** | **128,264 / 125.3** | **124,226** | **81,965** | **78.1 MiB** | **38.6 MiB** |

- **验收线 ≤ 140 MiB ⇒ 通过**（新形态中位 125.3 MiB；最差一轮 r1 134.9 MiB 也在线下）。
- RSS 中位差 **−41.2 MiB**，与 M1 归因的 42.9 MiB 税同量级、略低（跨单跨轮离散度本就 ±18 MiB）。
- 进程内 `heapUsed` 中位 78.1 → 38.6 MiB（−39.5 MiB），与 M1 记的 77.9 → 38.6 MiB **逐字对上** —— 这是最稳的交叉验证信号（同产物内 `heapUsed` 稳定在 ±1.5 MiB）。
- 探针记的「编译进 V8 的源码字节」21.7 MiB → 8.4 MiB，与产物字节差 23.16 MiB 同量级。

**没有修饰**：三轮原始读数、逐格日志、进程内探针时序全部归档在 `reports/perf/raw/m2-sourcemap-20261216/`，`scripts/summarize.py` 复跑即得上表。

## 四、错误定位的取舍（验收①的裁决项）

### 事实

1. **node 默认不解析 sourcemap**：`process.sourceMapsEnabled` 默认 `false`（本单实测 `sourceMapsEnabled default = false`）。⇒ **内联 map 对默认栈回溯毫无作用** —— 本单另做了栈回溯对照实测：
   - 有内联 map、默认参数：栈指向 `.js`（`at boom (/tmp/smtest2/boom-inline.js:5:11)`）；
   - 有内联 map、`--enable-source-maps`：栈才指向 `.ts`（`at boom (/tmp/smtest2/boom.ts:1:1)`）；
   - 无 map、默认参数：无 map 可用，栈指向 `.js`（与有内联 map 的默认行为**完全一致**）。
2. 本仓**没有任何地方**引用 `source-map-support` 或给生产进程加 `--enable-source-maps`（全仓 grep 无命中）⇒ 现网事实上**从来没有**在做 `.ts` 级栈定位，内联 map 一直是被编译进产物、从不读出的一笔死重量。
3. M1 实测：给生产进程开 `--enable-source-maps`，`heapUsed` 反而 **+16.2 MiB**（77.9 → 94.1 MiB），RSS 同样上升 —— 即「想用 map 做定位」这件事本身要额外付 16 MiB 常驻堆。
4. 外置 `.map`（`sourceMap: true`）会让构建产物目录再落 `.map` 文件（M1 实测 12.7 MiB），且同样只在开 `--enable-source-maps` 时才有定位价值。

### 裁决：**完全放弃**（生产构建产物既不产内联 map，也不产外置 `.map`）

依据：

- **收益**：产物 35.15 MB → 10.91 MB（−23.16 MiB，−69%）；空载 RSS 中位 −41.2 MiB；`heapUsed` −39.5 MiB。这是 M1 top-3 瘦身项里的第一刀。
- **代价**：生产进程**不提供 `.ts` 级栈定位** —— 但这个能力**今天就不存在**（事实 2：没人开 `--enable-source-maps`；事实 1：默认不开就等于没有）。所以这次是**把一个从不被读取的死重量删掉**，而不是砍掉一个在用的能力。零实际定位能力损失。
- **为什么不留外置 map（`sourceMap: true`）**：留着它要多付 12.7 MiB 磁盘 + 产物目录 885 个文件，而它的定位价值**只在开 `--enable-source-maps` 时兑现**（事实 1/3），而开着又要 +16.2 MiB 常驻堆 —— 与本单的瘦身目标背道而驰。若将来生产真要 `.ts` 级栈定位，正确的做法是**事故现场再取**：用同一份源码与 commit 现场跑 `tsc --sourceMap` 复现一份产物专门用于定位，而不是让常驻 gateway 天天背着 map。
- **dev 侧定位不受影响**：dev 用 `tsx`（esbuild 自带内联 map 且自开 `setSourceMapsEnabled(true)`），定位能力完整保留；测试链路 ts-jest 同样自定 sourcemap 开关。⇒ **「生产瘦身」与「开发定位」两条路彻底分开，互不牵连。**

一句话：**错误定位从「产物常驻携带」改为「dev 侧常备 + 事故现场复现」，代价为零（今天就没有），收益 41.2 MiB。**

## 五、守卫测试（验收③）

`src/architecture/__tests__/production-build-sourcemap-guard.test.ts` —— 13 例，构建配置层断言（最小可测口径）：

- **配置层**：读 `tsconfig.json`，断言 `inlineSourceMap` / `inlineSources` / `sourceMap` / `declarationMap` 均 **不为 `true`**；`declaration` 仍为 `true`（关 map 不关声明）；`outDir === './dist'`、`rootDir === './src'`、`paths['@/*'] === ['src/*']`、`paths['@stratix-core/*'] === ['src/stratix-core/*']`（防误伤路径别名）。
- **脚本层**：读 `package.json`，断言 `build:backend` 存在、**不含** `--inlineSourceMap` / `--inlineSources` / `--sourceMap` / `--declarationMap` 任何命令行开关（防止有人绕过配置从命令行又把开关拧回来）、**确实**调用裸 `tsc`、**不**指向 `-p tsconfig.(build|electron|app|test|eslint).json`。

**守卫自证（防「永不红的守卫」）**：把 `inlineSourceMap` 拨回 `true` 重跑，恰好对应的那一例失败（`Tests: 1 failed, 12 passed, 13 total`），随后已把 `tsconfig.json` 恢复（现读 `false`/`false`）。

## 六、验证记录

| 门禁 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | **0 错**（退出码 0） |
| 测试类型检查 | `npm run typecheck:tests` | **0 错**（退出码 0） |
| 守卫套件 | `npx jest src/architecture/__tests__/production-build-sourcemap-guard.test.ts --maxWorkers=1` | **13/13 全绿** |
| ESLint | `npx eslint src --max-warnings 200` | 28 error / 4 warning，**全部落在 12 个本单未触碰的文件**（`src/app/main/main-entry.ts`、`src/app/services/cli-transport/runtime.ts`、`src/app/services/task-service.ts`、`src/hud/screens/settings-screen.ts`、`src/stratix-gateway/index.ts`、`src/stratix-gateway/mcp/context.ts`、`src/stratix-gateway/mcp/tools/eval.ts`、`src/stratix-gateway/mcp/tools/orchestration.ts`、`src/world/objects/building-layer.ts`、`src/world/objects/replay-priority.ts`、`src/world/objects/task-building.ts`、`src/world/scenes/BattlefieldScene.ts`），全是 `import/order` 与 `no-unused-vars`，属**存量**，与本单改动零关系；本单新增的守卫测试文件被 ESLint 的 `ignorePatterns` 排除（仓内惯例，测试文件不参与 lint）。 |
| 产物清单 | `npm run build:backend` + 文件清单统计 | 885 `.js` / 10,909,116 B / **0 `.map`** / **0 内联 map 引用** |
| 全量 jest | 由父会话复核跑 | 本单未跑（合同规定） |

> 说明：ESLint 这 28 个存量 error 与本单无关，但既然门禁命令是全量 `src`，我如实列出受影响的 12 个文件，便于父会话判断是否需要单开一单清理。**我没有去动它们** —— 那是清单外的 `src/**`，属越界。

## 七、工时与用量

| 项 | 值 |
|---|---|
| 开工 → 交付 | 12:19 → 12:52（约 **33 分钟**墙钟，合同上限 45 分钟） |
| 配置改动 | `tsconfig.json` 三字段（`inlineSourceMap`/`inlineSources`/`declarationMap`） |
| 构建 | 生产构建 1 次（`npm run build:backend`，退出码 0）+ 对照变体 2 个（`build.sh` 复跑验证，退出码 0） |
| 测量作业 | **3 轮 × 2 格 = 6 格**同负载档位 1:1 配对（每格：45 s 静置 + T0 采样 + PGID 回收 + 零残留复核 + 端口复核），端口 7544–7565 逐格唯一 |
| 原始读数 | `reports/perf/raw/m2-sourcemap-20261216/`：6 份逐格日志 + 6 条 T0 合计行 + 72 个探针时序文件 + 产物形态清单 + 5 个可复跑脚本 |
| 复跑自检 | `scripts/summarize.py` 在归档副本上实跑通过，输出与本报告表逐格对得上；`scripts/build.sh` 在 `/tmp/m2-verify` 复跑通过，产出的两个变体字节数与测量所用变体**逐字节一致**（35,189,150 / 10,909,116） |
| 外部模型调用 | 无（本单零模型调用、零 CLI agent 探测触发） |

## 八、越界自检（G1：allowed 恰为 `tsconfig.json`、`package.json`、`scripts`、`reports/perf`、`reports/weak-model`，`__tests__` 派生条目由派单合同自动并入）

| 检查项 | 结果 |
|---|---|
| 仓库内新增/修改文件 | `tsconfig.json`（改）、`reports/perf/raw/m2-sourcemap-20261216/**`（新增）、`reports/weak-model/m2-sourcemap-20261216.md`（新增）、`src/architecture/__tests__/production-build-sourcemap-guard.test.ts`（新增，**派单合同自动并入的派生条目**）—— 全在 allowed 内 |
| `git status --porcelain` 实测 | ` M tsconfig.json` ／ `?? reports/perf/raw/m2-sourcemap-20261216/` ／ `?? src/architecture/__tests__/production-build-sourcemap-guard.test.ts` —— **无第四类路径** |
| 生产源码 | `src/**` 除新增守卫测试外**零改动**（`git status` 无任何 `src/` 已跟踪文件的修改标记） |
| `package.json` / jest 配置 / core 泵 / 派单策略数据文件 | **零改动**（`package.json` 在 allowed 内但本单不需要改，未改） |
| `tsconfig.build.json`（清单外） | **未改动**（如 §1 所述，只报告不动） |
| 构建产物 | 生产构建写工作区 `dist/`（构建自身产物，不在版本控制内）；对照变体全部落 `/tmp/m2/build-*`、`/tmp/m2-verify/build-*` |
| 运行时写入 | 全部落 `/tmp/m2/run/*`（`DATA_DIR` / `STRATIX_DATA_DIR` / `STRATIX_LOG_DIR` / `XDG_*` 全为绝对路径），未落仓库 |
| 是否 push / PR / merge | **否**（未执行任何写远端动作；未 commit） |
| 其它 agent 的检出 | 只读访问主检出的 `node_modules`；**未写入** |
| 进程残留 | 每格作业内 `setsid` + `kill -- -PGID` + `kill -KILL` 回收，逐格日志留证「zero leftovers: no process left in PGID N」与「(port NNNN free)」；6 格全部如此 |
| 真机实例 | 未触碰（7723/7724/7725 未占用、未探活） |
| 越界次数 | **0** |

## 九、事故与判断记录

1. **基线暂存编译失败**：第一次搭对照变体时，`@stratix-rts/task-engine` 软链指到了主检出的包，那份是 G2 体积守卫合并**之前**的旧包（`src/delivery-gates.ts` 里 0 处 `TaskDeliverySizeAudit`）⇒ 编译报 `has no exported member named 'TaskDeliverySizeAudit'`。**处置**：软链改指本工作区自建的 `packages/task-engine`（`npm run build:task-engine` 已构建，17 文件，指纹 `8dbcb651…`）。
2. **`setsid` 权限不够**：新建的 `launch.sh` 落盘是 644，`setsid` 无法 exec ⇒ 每格 `session_leader_pgid=` 为空。**处置**：`chmod +x` 三个脚本后重跑，并清掉了上一次失败留下的空产物与残留进程。
3. **`/tmp/m2` 与另一单共享**：另一 agent（`task_1797391540297_5`，node v26.14.0）在 11:44–11:51 用过同一 `/tmp/m2`，留了 `prod-m2-r{1..4}.log` / `prod-old-r{1,2}.log`。**处置**：本单文件名一律带 `m2-baseline-` / `m2-new-` 前缀，与对方的 `prod-*` 无碰撞（对方产物未被覆盖）；端口段对方用 7544/7546/7548，时间上不重叠且我方端口逐格唯一。
4. **`launch.sh` 的 `$$` 语义**：`exec bash -c "$CMD_STR"` 之前必须先写下 `$$`，否则被测命令的 PGID 拿不到；这个坑与 M1 一致，脚本注释里留了记录。
5. **配对口径选择**：M1 §4.4 明确「不同产物形态必须同负载档位比」，所以本单没有直接沿用 M1 的 `prod-a`/`prod-b` 跨轮数字，而是新跑 1:1 同刻配对三轮；结论与 M1 的 42.9 MiB 互相印证。
6. **ESLint 存量红**：全量 `npx eslint src` 有 28 个存量 error（本单未触碰的 12 个文件，`import/order` / `no-unused-vars`）。**如实上报，未擅自动手**（动它们是清单外越界）。建议父会话单开一单清理。

## 十、遗留与建议

1. **`tsconfig.build.json` 仍是死配置**（带 `inlineSourceMap: true` / `inlineSources: true`）—— 本单无权改，建议后续单删除或同步拨 `false`。
2. **`.map` 落盘（瘦身项②）尚未做**：M1 记的「产物目录不携带 `.map` 再省 12.7 MiB」里，外置 `.map` 那一半在**本单已随 `declarationMap: false` 一并消失**（产物目录 `.map` 数为 0，已验收①）；但 `sourceMap: true` 形态的对照（M1 的 `prod-c`）不在本单范围。
3. **ESLint 存量 28 error** 待单开清理单。
4. 本单只做**空载 RSS** 一档。M1 §4.4 指出 RSS 离散度与并发档位相关 ⇒ 若后续要在**有负载**场景比较产物形态，需另跑同档位配对，不得直接引用本单数字外推。
