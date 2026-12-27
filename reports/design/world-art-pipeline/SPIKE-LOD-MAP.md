# SPIKE-LOD-MAP —— LOD 大地图远景 spike（roofClosed 整镇 + 缩放切档实测）

> 任务：`task_1797597438772_6` —「LOD 大地图远景 spike R4：继承 R3 WIP 完成三档 N 实测」
> 角色：**试墨**（MiniMax 官方 CLI / mcode 通道）
> 轮次：R4（继承 R3 的 WIP：分支 `stratix/task_1797596315167_3` tip `15b1d03e`）
> 结论一句话：**canvas2d 直渲在 N=1000 下不可行（不是"差一点"，是量级差 + 帧耗时随时间劣化）；Phaser 3.90 WebGL 切口在三档 N 全部守住 66ms 预算且渲染调用数恒为 1 ⇒ 选 A-1。**
> 性质：**纯实测**。所有数字来自本机实跑日志，无估读、无编造；软件光栅（SwiftShader）下的绝对毫秒只作**同口径相对趋势**，不作跨机绝对值。
>
> **R5 收口（task_1797599951581_22）**：本文件经逐文件审读 + 双 typecheck + **MAP↔JSON 逐格对账** + **20 张 PNG 独立解码复核**后，**更正 3 处不成立的断言**（§3.3 断点帧号与证据①、§6.4 帧数下限的论证、§8.1 份数），并补 2 条边界（§6.0 标签映射、§8.2 遗留 7–9）。**三选一结论（A-1）与全部性能数字不变**。逐条见 §9。

---

## §0 开工现场（原文粘贴）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797597438772_6/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797597438772_6

$ git log --oneline -1
98e53a21 Merge branch 'stratix/task_1797594405358_4': node 版本钉定收口（启动器门⓪ node 版本对账：运行时须满足 engines >=23.11.0 <24 不符拒启+--version-check-only 干跑；发版验收文档加「服务 node ≡ 仓库 engines」对账与拒启口径；测试 scripts/__tests__ 六道门正反用例；R2 合同补列 scripts/__tests__ 后收口，上轮本体 ee6034ac 全量继承）
```

**基线**：master `98e53a21`（与派单一致）。R3 的 WIP tip = `15b1d03e`（基线同为 `98e53a21`，故本轮取用无漂移）。

**LRA**：`lra ready` 在本工作区返回 `error: not_initialized`（`lra` CLI 在 PATH 上但本 worktree 未初始化 LRA 工程）⇒ 本轮任务跟踪改用会话内清单，**未在仓内建任何 LRA 任务文件**（避免越界写入 `.long-run-agent/`）。

---

## §1 R3 WIP 继承审计（逐文件：可用则续写，有错则重写）

**取用方式**（按派单）：`git checkout stratix/task_1797596315167_3 -- src/world/scenes/spike/lod/`（11 文件 / 2353 行 / commit `15b1d03e`，全部在合同域内）。

**审计原则**：R3 **从未跑过一次**（派单侧漏传 `timeout_ms`，600 秒缺省到点杀进程）⇒ 半成品未经任何验证，**不得盲从**。本轮对 11 个文件逐行读过，并**用三条独立证据验它**：① 双 typecheck（编译面）；② 实机出图（运行面）；③ 实机压测（性能面）。

| # | 文件 | 行 | 判定 | 依据（可复核） |
|---|---|---|---|---|
| 1 | `lod-rng.ts` | 55 | ✅ **直接续用** | 纯函数 PRNG，状态由调用方持有；无 `Math.random()`；`pick` 空数组显式抛错。同 `(seed, N)` 可复算（§2.4 复算证据） |
| 2 | `lod-palette.ts` | 121 | ✅ **直接续用** | 零十六进制字面量，全部经 `GBA_MASTER_PALETTE_BY_KEY` 派生；`buildingColor()` 对越子盘键直接抛错（违宪色进不了画面） |
| 3 | `lod-recipe.ts` | 109 | ✅ **直接续用** | 配方组合空间 3 体型 × 3 屋顶 × 4 色变 × 4 窗样 × 2 装饰 = 576，满足「不做模板复制」 |
| 4 | `lod-atlas.ts` | 89 | ✅ **直接续用** | 单元格 32×32、边长上限 2048。**实测 N=1000 → 64 列 × 16 行 = 2048×512，未越界** |
| 5 | `lod-pixels.ts` | 406 | ✅ **直接续用** | 直接写 `Uint8ClampedArray`（不用 Canvas2D 矢量绘制 ⇒ 无抗锯齿半像素）；1px 描边靠「透明/不透明相邻」判定，不会同色区断线 |
| 6 | `lod-town.ts` | 140 | ✅ **直接续用** | 地块 42×24 = **1008 ≥ 1000** ⇒ N=1000 时整镇一屏放得下（地块余量 8 块） |
| 7 | `lod-view.ts` | 112 | ✅ **直接续用** | 两档档位/缩放/可见矩形/圈尺寸档**共用一处** ⇒ canvas2d 与 WebGL 口径逐字可比 |
| 8 | `lod-canvas2d.ts` | 317 → 332 | ⚠️ **续用 + 本轮加一档** | 口径正确；但实测暴露出**帧耗时随帧号单调劣化**（§3.3）⇒ 本轮加 `willReadFrequently`（CPU 侧画布）对照档，把「画布后端差异」与「直渲本身不可行」分开 |
| 9 | `lod-scene.ts` | 297 | ✅ **直接续用** | Phaser 3.90 场景；depth 按 `baseY`；**不进 scene-switch 注册表**（派单硬约束）；相机用 `centerOn`（不手算 scroll，避免 zoom/scroll 关系坑） |
| 10 | `lod-main.ts` | 644 → 660 | ⚠️ **两处改**（不是重写） | ① **补原始每帧序列**：聚合 p50/p95 会抹掉「随帧号劣化」这个时间维度，而那恰恰是本单最关键的证据；② **补 `canvas2d-cpu` 渲染档路由**（§1.2） |
| 11 | `lod-map.html` | 63 | ✅ **直接续用**（磁盘一字未改） | demo 页只由驱动在**内存**里改写 module URL 指向打包产物；仓库里的页面文件零改动 |

### §1.1 唯一一处「整段重写」：无

R3 的 11 个文件**没有一段是错的**——它们的**逻辑**全部成立；出问题的是**可验证性与可打包性**，不是设计。因此本轮采取的是「**小改 + 加对照档**」而不是「整段重写」。依据见下。

### §1.2 本轮对 R3 做的 3 处实质改动（逐条给依据）

| 改动 | 位置 | 依据（实测） |
|---|---|---|
| **A. 补原始每帧序列** | `lod-main.ts` `buildResult()` | 聚合统计把「min 32.6ms / p50 118.5ms / max 262.5ms」压成三个数后，看不出劣化是**随时间**发生的。补 `frameMsRaw` 后可直接读出曲线（§3.3） |
| **B. 补 `canvas2d-cpu` 对照档** | `lod-canvas2d.ts` `Canvas2dOptions` + `lod-main.ts` 路由 | 怀疑劣化来自 Chromium **加速画布的显示列表累积** ⇒ 用 `willReadFrequently: true` 强制 CPU 侧画布做对照。若两档同劣化 ⇒ 是直渲路径本身的问题；若 CPU 档不劣化 ⇒ 是画布后端问题（结论完全不同） |
| **C. 打包走 Phaser UMD 发行包** | `spike/bench/run-lod-bench.mjs`（**驱动侧，R3 文件零改动**） | `dist/phaser.esm.js` **没有 default 导出**（实测：其 export 语句里不含 ` as default`；文件里那两处 `as default` 在文档注释中）⇒ `import Phaser from 'phaser'` 在它上面 esbuild 直接编译失败。改走 UMD 包 ⇒ esbuild 的 CJS 互操作给出 `default = module.exports` = 完整 Phaser 命名空间（含 `Core.Events`），与仓内 vite dev 走 `main` 字段（CJS）口径一致 |

**C 的连带证据**：仓内既有生产代码 `src/world/scenes/spike/spike-main.ts:456` 用的正是 `Phaser.Core.Events.PRE_RENDER` ⇒ 真实运行链路走的就是 CJS 入口，**不是** `dist/phaser.esm.js`。这条决定了 R3 的 Phaser 侧代码在生产环境是可运行的（若生产真走 ESM 包，`Phaser.Core` 会是 `undefined`）。

---

## §2 测量口径（与仓内 `spike/bench/` 同源，不得改）

| 项 | 口径 | 出处 |
|---|---|---|
| 帧预算 | **66 ms/帧**（60fps 的 2 帧余量），按 **p95** 判 | `spike/bench/run-bench.mjs` / `common.js` |
| 主指标 | 每帧「**绘制 + 强制同步**」耗时（rAF 受 vsync 节流 ⇒ 墙钟 fps 会骗人） | `spike/bench/pages/scenarios/common.js` |
| canvas2d 强制同步 | `ctx.getImageData(0,0,1,1)`（触发光栅化） | 同上 |
| WebGL 强制同步 | `gl.readPixels(0,0,1,1)`（**不能用 `gl.finish()`** —— Chromium 的 finish 不等光栅化完成） | 仓内 `spike/bench/debug-webgl.mjs` 实证：同一帧 finish 0.01ms vs readPixels 40.4ms |
| 渲染调用数 | WebGL = 真实 `gl.drawArrays/drawElements` 计数（在上下文上打补丁）；canvas2d = 每帧 `drawImage/fillRect` 次数 | `common.js` `installGlCallCounter` |
| 堆内存 | `performance.memory.usedJSHeapSize`；基线点在渲染器起之前；delta = 图集 + 场景 + N 栋显示对象 | `lod-main.ts` |
| 画布 | 2048×1152（世界像素 = 源像素，1:1）；远景 zoom=1（零重采样）、近景 zoom=3（整数比，白名单内） | `lod-view.ts` |
| 种子 | `seed=20261218`、`n` 固定 ⇒ 可复算 | `lod-rng.ts` |

**实测环境**（探针原文）：

```
渲染器：ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)（厂商 Google Inc. (Google)）
Chromium：158.0.8127.107（headless，/usr/bin/chromium）
堆读数可用：true
机器：20 核；测量期间 loadavg 实测 1.93（负载全部来自本轮自己的 chromium ⇒ 无外部争用）
```

> ⚠️ **口径声明（与 SPIKE-PHASER §3.4 同）**：本机**无 GPU**，Chromium 走 SwiftShader 软件光栅 ⇒ 绝对毫秒**只作同口径相对趋势**，**不作**跨机绝对值、**不作**真机帧率承诺。所有结论都建立在**同机同画布同种子同帧数**的对照上。


## §3 实测数据

### §3.0 一句话先说结果（免得读者翻到 §6）

- **Phaser 3.90 WebGL 档：三档 N 全部守住 66ms 预算**，且 **1918 个显示对象被 MultiPipeline 合批成 1 次 `gl.drawArrays`**。
- **canvas2d 直渲「不是差一点点」**：按 R3 原样的上下文写法，**帧索引 101 触发一次性退化**（n=500 从 ~54ms 跳到 ~515ms，**9.6×**；R5 更正，原写 111），N=1000 那一格 **240 帧根本没跑完**（>240s ⇒ >1s/帧）。
- **但这不等于「canvas2d 不可行」**：只要 `getContext('2d', {...})` **显式**带上 `willReadFrequently` 键（false 或 true 都行），退化**完全消失**，N=1000 的 p50 只有 **33.8ms / p95 37.3ms**，同样在预算内。⇒ **这是一个「写法陷阱」，不是「方案死刑」**——而这正是本单最有价值的一条发现（§3.3）。

### §3.1 帧耗时 / 渲染调用数 / 内存（perf 格，每格 **240 帧**，同一浏览器会话内串行）

| 渲染档 | 画布上下文写法 | N | p50 (ms) | p95 (ms) | max (ms) | **渲染调用数** | 堆 Δ (MB) | wall fps | 建场耗时 (ms) | **≤66ms** |
|---|---|---|---|---|---|---|---|---|---|---|
| canvas2d（**R3 原样**） | `{ alpha: false }` | 200 | **116.2** | 130.3 | 141.9 | 358 | +3.66 | 10.8 | 29.7 | ❌ |
| canvas2d（R3 原样） | 同上 | 500 | **486.4** | 562.3 | 716.5 | 941 | −0.08 | 3.1 | 38.5 | ❌ |
| canvas2d（R3 原样） | 同上 | 1000 | — | — | — | — | — | — | — | ❌ **240 帧未跑完（>240s ⇒ >1s/帧）** |
| canvas2d-accel | `{ alpha: false, willReadFrequently: false }` | 200 | **19.3** | 21.6 | 26.5 | 358 | +2.20 | 50.0 | 29.3 | ✅ |
| canvas2d-accel | 同上 | 1000 | **34.0** | 37.8 | 47.3 | 1918 | −0.93 | 28.5 | 54.9 | ✅ |
| canvas2d-cpu | `{ alpha: false, willReadFrequently: true }` | 200 | **19.5** | 23.8 | 42.5 | 358 | +1.66 | 48.9 | 23.7 | ✅ |
| canvas2d-cpu | 同上 | 500 | **24.6** | 27.2 | 52.1 | 941 | +4.08 | 39.2 | 35.7 | ✅ |
| canvas2d-cpu | 同上 | 1000 | **33.8** | 37.3 | 70.5 | 1918 | −0.94 | 28.6 | 58.7 | ✅ |
| **webgl（Phaser 3.90）** | MultiPipeline 多纹理合批 | 200 | **27.7** | 31.9 | 59.2 | **1** | +14.44 | 34.6 | 504.3 | ✅ |
| **webgl（Phaser 3.90）** | 同上 | 500 | **28.3** | 32.0 | 52.6 | **1** | +19.95 | 34.1 | 470.1 | ✅ |
| **webgl（Phaser 3.90）** | 同上 | 1000 | **32.8** | 37.9 | 57.0 | **1** | +18.20 | 29.4 | 468.5 | ✅ |

**读表要点（三条最容易读错的地方）**：

1. **「渲染调用数」两档口径不同，不可直接相减**：canvas2d 数的是**绘制调用**（`drawImage`/`fillRect`），WebGL 数的是 **GL 提交**（`drawArrays`/`drawElements`）。Phaser 3.60+ 的 MultiPipeline 把**多纹理合批**进一次提交 ⇒ 1918 个显示对象 = **1 次**。⇒ **「渲染调用数」在 WebGL 档不是瓶颈指标**。
2. **堆 Δ 出现负值不是 bug**：`performance.memory.usedJSHeapSize` 的基线点在渲染器起之前，而 canvas2d 档的图集在测量期间被 GC 回收 ⇒ 差值可为负。**canvas2d 档的真实堆占用远小于 WebGL 档**（后者 +14~20MB 来自 Phaser 场景 + 纹理 + 1918 个 GameObject）。
3. **建场耗时差 10×**：canvas2d 23–59ms vs Phaser 468–504ms（Phaser 要建 1918 个 GameObject + 6 张纹理）。**大地图是「常驻场景」⇒ 建场一次性成本可摊薄**；但若要频繁进出大地图，这一项要单独算。

#### §3.1.1 R5 收口核对：数据出处与两个空白格

- **逐格出处**：本表 11 格 = `spike/results/lod/<renderer>-n<N>-perf.json` 的 11 份分文件（canvas2d×3 + canvas2d-cpu×3 + canvas2d-accel×2 + webgl×3）。R5 用脚本把每份 JSON 的 `frameMs`（p50/p95/max/min）、`drawCalls.p50`、`memory.heapDeltaMB`、`createMs`、`wallFps`、`withinBudget66` 与本表**逐字比对** ⇒ **11 格 × 9 列全部一致，零差异**。
- **canvas2d / N=1000 那格是「未测得」，不是「测得超标」**：该 JSON 全文只有 `{"error":"page.waitForFunction: Timeout 240000ms exceeded."}` ⇒ 页面在 **240 秒**内未置 `lodReady`（240 帧没跑完）。表里的「—」是**无实测值**；单元格中的「>240s ⇒ >1s/帧」是**由「240 帧未在 240s 内跑完」推出的推断**，不是逐帧实测 —— 本单不伪造这一格。
- **canvas2d-accel 没有 N=500 格**：驱动的 `PERF_CELLS` 里 accel 只排了 `{200, 1000}`（它是「omit vs 显式 false」这组对照的中间项）。⇒ §3.3 与 §6.1 中「显式 `willReadFrequently`」一行的 **N=500 数字取自 `canvas2d-cpu`（`willReadFrequently: true`）那一格**，不是 accel 的。

### §3.2 缩放级别驱动的远景⇄近景切档（switch 格，120 帧，`switchAt=60`）

| 渲染档 | N | **切档 op 耗时** | **切档帧总耗时**(op+该帧渲染) | far 段 p50/p95 (ms) | far 渲染调用数 | near 段 p50/p95 (ms) | near 渲染调用数 |
|---|---|---|---|---|---|---|---|
| canvas2d（R3 原样） | 500 | **0.1 ms** | 45.9 ms | 53.9 / 67.5 | 941 | 46.4 / 106.3 | **88** |
| canvas2d（R3 原样） | 1000 | **0.2 ms** | 46.8 ms | 64.2 / 74.2 | 1918 | 48.0 / **432.7** | **187** |
| canvas2d-cpu | 500 | **0.2 ms** | 17.1 ms | 25.1 / 32.3 | 941 | 16.5 / 17.8 | **88** |
| canvas2d-cpu | 1000 | **0.2 ms** | 18.3 ms | 34.1 / 41.7 | 1918 | 18.2 / 19.3 | **187** |
| **webgl（Phaser）** | 500 | **0.4 ms** | 30.6 ms | 29.4 / 32.3 | **1** | 27.6 / 32.0 | **1** |
| **webgl（Phaser）** | 1000 | **0.5 ms** | 36.0 ms | 32.0 / 39.4 | **1** | 30.2 / 34.9 | **1** |

**读表要点**：

1. **切档操作本身几乎免费**：0.1–0.5ms（相机 `setZoom` + `centerOn` + 一圈 `setVisible`）。**「切档卡顿」不是切档动作造成的** —— 切档帧的总成本 = 切档后那一帧的**正常渲染成本**。
2. **近景裁剪确实生效**：canvas2d 档的绘制调用从 far 的 1918 降到 near 的 **187**（**−90%**，视口外整栋剔除）；WebGL 档恒为 1（合批掩盖了数量）。
3. ⚠️ **canvas2d（R3 原样）档的 near 段 p95 = 432.7ms**：近景**同样吃到了那条退化曲线**（同一块画布、同样累计录制操作）⇒ **退化跟「画什么」无关，跟「画了多少帧」有关**。这是判定退化机制的第三条独立证据。
   - ★ **R5 补精确证据**：把 `canvas2d-n1000-switch.json` 的 `near.frameMsRaw` 逐帧读出来，跳变落在 **near 段第 40 帧** ⇒ 全局帧号 = 切档帧 60 + 1 + 40 = **101** ⇒ 与 §3.3 两个 perf 格的断点**同号**。于是「退化按画布累计帧数触发、与画什么无关」从定性判断升级为**可复算的数字**。

### §3.3 ★ 核心发现：canvas2d 的帧耗时**在帧索引 101 处一次性退化**（R5 更正：R4 写的是 111）（且退化只由**上下文写法**决定）

**受控设计**（同浏览器会话、同一份代码、同 N、**同样 358/941/1918 次绘制调用**、同帧数 240、串行背靠背跑；**唯一变量 = `getContext('2d', {...})` 的选项对象**）：

**口径（R5 统一）**：三列分别是**该帧号区间内全部帧耗时的中位数**，直接由各 JSON 的 `frameMsRaw` 计算 ⇒ 任何人拿同一份 JSON 都能复算出同样的数。

> ⚠️ **R5 更正（两处）**：① R4 的断点帧号写 **111**，实际是 **101**（见下）；② R4 该表用「区间 p50 的 min–max」写法（如「48–50 ms」「28.4 / 38.8 ms」），**其中 webgl 两格无法从已入库的 `frameMsRaw` 复算**（实测 webgl / n=1000 帧 0–99 的 p50 = 32.8ms、帧 120–239 = 32.7ms，与 R4 写的 38.8 / 35.8 不符）⇒ R5 统一改成**可直接复算的区间 p50 单值**（口径见上），旧值作废。

| 变体 | 选项对象 | N | 帧 0–99 的 p50 | 帧 100–119 的 p50 | 帧 120–239 的 p50 | 退化倍率 |
|---|---|---|---|---|---|---|
| canvas2d（**omit**，R3 原样） | `{ alpha: false }` | 200 | **48.9 ms** | **120.5 ms** | **122.9 ms** | **2.5×** |
| canvas2d（**omit**） | 同上 | 500 | **53.7 ms** | **521.3 ms** | **515.1 ms** | **9.6×** |
| canvas2d-accel | `{ alpha: false, willReadFrequently: false }` | 200 | 19.4 ms | 19.2 ms | 19.3 ms | **无退化** |
| canvas2d-accel | 同上 | 1000 | 34.1 ms | 33.8 ms | 33.9 ms | **无退化** |
| canvas2d-cpu | `{ alpha: false, willReadFrequently: true }` | 200 | 19.6 ms | 20.3 ms | 19.4 ms | **无退化** |
| canvas2d-cpu | 同上 | 500 | 24.7 ms | 24.4 ms | 24.7 ms | **无退化** |
| webgl（Phaser） | — | 200 | 27.7 ms | 28.2 ms | 27.5 ms | **无退化** |
| webgl（Phaser） | 同上 | 1000 | 32.8 ms | 33.2 ms | 32.7 ms | **无退化** |

**断点帧号：101（R5 更正）** —— 直接从 `frameMsRaw` 逐帧读出：

| 格 | 断点前一帧 | 断点后一帧 | 断点帧号 | 断点前累计 |
|---|---|---|---|---|
| canvas2d-omit / n=200 | `[100]=47.3ms` | `[101]=123.5ms` | **101** | **5.03s** |
| canvas2d-omit / n=500 | `[100]=54.7ms` | `[101]=558.2ms` | **101** | **5.34s** |
| canvas2d-omit / switch n=1000 的 near 段 | near 段 `[39]=45.7ms` | near 段 `[40]=448.6ms` | 全局 **101**（= 60 + 1 + 40） | — |

⇒ R4 写的「断点帧号 111 / 断点前累计 6.2s、10.6s」**与数据不符**：6.2s 与 10.6s 恰是「**累计到索引 111**」的值；真正的断点（索引 **101**）之前累计只有 **5.03s / 5.34s**。**三处独立取数（perf n=200、perf n=500、switch n=1000 的 near 段）全部指向 101**。

**四条判别性证据**（每条都约束一个竞争解释）：

| # | 观察 | 约束 / 排除了什么 |
|---|---|---|
| ① | 断点在**帧索引 101**（三处独立取数一致）；断点前累计 5.03s / 5.34s | ⚠️ **这一条区分不了「帧计数阈值」与「累计时长阈值」**（n=200 每帧约 50ms、n=500 每帧约 54ms ⇒ 帧数与时长几乎同步；R4 写的「累计差 1.7 倍」是错索引带来的假象）。它只能说明**触发点绑定在这块画布的累计推进上** |
| ② | 退化是**一次性跳变后稳定**（跳到新水平后不再继续恶化） | **排除「内存泄漏 / 无限增长」**（泄漏会持续恶化）⇒ 是**一次性的路径切换** |
| ③ | ★ **omit 档在会话后段仍然退化**：switch 格是 11 个 perf 格跑完之后才跑的（会话第 12、13 格），其 near 段**仍在全局帧 101 跳变**；而**同一后段位置**的 `canvas2d-cpu` / `webgl` switch 格全平 | **排除「会话位置 / 浏览器年龄 / 环境漂移」** ⇒ 变量锁定在**画布上下文写法**上（R4 的 ③ 只用「前 2 格退化、后 8 格全平」论证，较弱：后跑的格不劣化虽是否定「越晚越慢」，但**没有排除「只有最前面几格会退化」这种位置效应**；③ 用 switch 格的**后段位置**把位置效应一并排除） |
| ④ | 切档格 near 段的断点与 perf 格**同号（101）**，而 near 段画的内容（roofOpen 室内 + 视口裁剪）与 far 段完全不同 | 佐证：**退化与「画什么」无关**，只与该画布累计画了多少帧有关 |

**根因的诚实边界**：本单**没有**对照 Chromium 源码定位这条内部路径，只能给出**现象级结论**：在 Chromium 158（SwiftShader）上，`getContext('2d', { alpha: false })`（**不出现** `willReadFrequently` 键）创建的画布，在累计到**第 101 帧**（≈5.0–5.3s 的累计绘制时间）后会切换到一条**显著更慢**的光栅路径；**显式给出 `willReadFrequently`（无论 true 还是 false）都绕开了它**。现象形态与「Chromium 加速画布的录制缓冲/资源上限触发一次路径切换」相符，但**本单不据此断言具体内部机制**，也**不区分**触发器究竟是「帧计数」还是「累计绘制时长」—— 二者在本单数据里等价（见证据 ①）。

> **这条发现为什么重要（超出本单）**：它是一个**纯写法陷阱** —— 代码里只差一个键，性能差 **2.5×–9.6×**，而且**前 100 帧完全看不出来**（前 100 帧 50ms vs 后 120 帧 125ms）。任何「先跑 60 帧看看」的做法都会得出错误结论。⇒ **帧耗时压测必须跑够帧数并保留原始序列**；这正是本单给 `buildResult()` 补 `frameMsRaw` 的原因。
>
> **R5 校准的帧数下限（R4 的「120 帧也会漏」不成立）**：用同一份 `frameMsRaw` 截断重算 p95 ——
>
> | 压测帧数 | canvas2d-omit / n=200 的 p95 | canvas2d-omit / n=500 的 p95 | 按 p95 ≤ 66ms 判 |
> |---|---|---|---|
> | 60 | 58.1ms | 56.3ms | ✅ **会漏**（退化完全不可见） |
> | 100 | 54.1ms | 57.3ms | ✅ **会漏** |
> | 120 | 123.4ms | 544.6ms | ❌ **抓得到** |
> | 240（本单实测） | 130.3ms | 562.3ms | ❌ 抓得到 |
>
> ⇒ **帧数下限的正确口径是「≥120 帧」**（120 帧按 p95 判恰好能抓到退化；**≤100 帧会漏**）。R4 写的「60 帧 / 120 帧的压测会完全漏掉」里 **120 帧那半句不成立**；本报告 §6.4 的建议值「≥150 帧」方向正确（留 50% 余量），但**依据要换成上面这张表**。


---

## §4 开源方案盘查（开工前盘 · 借鉴清单 · 许可逐项标注）

**取证方式**：全部经派单指定的代理 `127.0.0.1:7897` 取**上游原文**（raw.githubusercontent 的 LICENSE 文件 / README / GitHub API 的 license 字段），**不看二手转述**。许可判定口径沿用仓内 [LICENSE-LEDGER.md](LICENSE-LEDGER.md) 的三档状态词（已获 / 待获 / 明确排除）与义务强度三档（不触发 / 随包随附 / 逐文件加头）。

### §4.1 结论表

| # | 项目 | 许可（**实测原文**） | 状态 | 可复用点（对本单的具体用处） | 义务 |
|---|---|---|---|---|---|
| 1 | **Phaser 3.90.0**（仓内既有依赖） | **MIT** — 上游 `LICENSE.md` 首行原文「The MIT License (MIT)」；GitHub API `spdx_id=MIT` | **已获** | ① **MultiPipeline 多纹理合批**：实测把 1918 个显示对象压成 **1 次 `gl.drawArrays`**（§3.2）—— 这是「渲染调用数」不是瓶颈的根因；② `camera.setZoom` + `centerOn` 的两级 zoom 口径；③ `pixelArt: true`（Nearest + roundPixels）满足像素宪法条款二；④ `tileSprite` 地面铺排 | 已在仓内（依赖）⇒ 无新增义务；本单只调用不搬运 |
| 2 | **phaserjs/examples**（Phaser 官方示例仓，`photonstorm/phaser3-examples` 的现名） | **README 明示**：「The code in this repo is MIT licensed. **The assets aren't.**」；⚠️ 仓根**无 LICENSE 文件**（只读 README 与根文件清单实测） | **已获（仅代码）** / **明确排除（素材）** | 等距 tilemap 的官方写法（坐标变换、深度排序、图层深度）——**只读思路，不搬代码** | 代码：随包随附 MIT 全文；**素材：不得使用** |
| 3 | **saasom/pogicity-demo**（Phaser 3 + Next.js 等距城市） | **MIT** — 上游 `LICENSE` 首行「MIT License」 | **已获** | README 明确写了高楼深度排序的解法：**「把精灵切成水平条、每条给不同 depth」**（slice the sprite into horizontal strips and give each strip a different depth）—— 这与仓内 ply2d `SpriteStack` 是同一思路，可作为本单「远景 roofClosed / 近景 roofOpen」分层深度策略的旁证 | 不触发（只读思路）／若搬代码则逐文件加头 |
| 4 | **masterblaster1999/isometric-city**（Canvas 2D 等距城市） | **MIT** — 上游 `LICENSE` 首行「MIT License」；API `spdx_id=MIT` | **已获** | ① **纯 HTML5 Canvas 自建等距渲染器**（`CanvasIsometricGrid`）—— 与本单 A 档 canvas2d 同路线，可作对照参照；② **运行时程序化生成 sprite sheet**（`src/lib/proceduralSpriteSheets.ts`）—— 与本单 `lod-pixels.ts`「直接写像素缓冲」同思路 | 不触发（只读思路）／若搬代码则逐文件加头 |
| 5 | **masterblaster1999/ProcIsoCity**（C++20 程序化等距城市） | **MIT** — 上游 `LICENSE` 首行「MIT License」；API `spdx_id=MIT` | **已获** | ① **确定性种子 + 地形/道路/分区程序化生成**（与本单 `lod-rng.ts` 的 mulberry32 同纪律：同种子必须出同一座城）；② **种子批跑工具**（`proc_isocity_mine` 批量跑种子出 KPI）—— 本单「三档 N 实测」可借鉴这套「批量格子 + 汇总表」的驱动形态 | 不触发（只读思路） |
| 6 | **oscarcs/isometric-city**（Phaser 3 等距城市） | **MIT** — 上游 `LICENSE` 首行「MIT License」（GitHub API 判 `NOASSERTION`，**以 LICENSE 原文为准**） | **已获** | 多 tile 建筑 + 4 方向旋转 + 道路自动连接 —— 建筑「配方参数化」（体型/朝向/变体）的同类实现 | 不触发（只读思路） |
| 7 | **thingsbyfilip/nope**（节点式程序化生成引擎） | **Apache-2.0** — 上游 `LICENSE` 首行「Apache License Version 2.0」；API `spdx_id=Apache-2.0` | **已获** | **HOW/WHAT 解耦**（生成系统 vs 具体生成什么分开）—— 本单把「生镇」(`lod-town.ts`) 与「画建筑」(`lod-pixels.ts`) 分文件正是同一纪律；另其「地图模板 → 图结构 → 递归排布」是程序化城镇的另一种拓扑 | Apache-2.0：若搬代码 ⇒ 附全文 + **附 NOTICE** + **标注改动** |
| 8 | **jsdaniell/IsoStory**（raylib 等距 + chunk 动态加载） | ⚠️ **README 声明「MIT License. See `LICENSE` file for details」，但仓根实测**无 LICENSE 文件**（根文件清单只命中 README.md） | **待获**（README 单方声明 **不足以**作分发授权依据） | **chunk 系统 + 按相机位置动态加载/卸载 + 邻块可见性更新** + 「实体池避免性能下降」—— 与本单两级 LOD 的「视口裁剪」是同一族思路（近景只留可见） | **未取得书面授权前不得分发其代码**；本地阅读不受限 |
| 9 | **Phaser 官方论坛**「How to optimize large scene (10000x10000px) on zoom」 | 论坛帖（作者自述经验，**非可复用代码**，无许可可标注） | **仅作技术讨论引用** | ★ **直接验证了本单的两级缩放设计**：① 「**按 zoom 区间切场景**（scene1 = zoom 1…2, scene2 = zoom 2…3…）」+「**缩放时换低清图**（pre-scale images）」= 本单的 far/near 切档；② **chunk 方案**（40000×40000 地图切 200×200 chunk，中心映射 + 邻块计算 + 非邻块卸载）；③ 效果排序实测：**LOD + IMG BG > LOD > IMG LOD + IMG BG**；④ 「场景暂停不等于省资源（仍可见）」 | 不适用（引用观点，不复制代码） |

### §4.2 许可层面的三条硬结论

1. **Phaser 引擎 MIT ≠ Phaser 官方 examples 仓 MIT**：后者只在 README 里声明「代码 MIT、素材另议」，且仓根**无 LICENSE 文件** ⇒ 代码可用（补附 MIT 全文即可），**素材一律不得使用**。
2. **「README 说 MIT」≠「已获许可」**：`jsdaniell/IsoStory` 是活样本 —— README 指向的 `LICENSE` 文件根本不存在 ⇒ 按 [LICENSE-LEDGER.md](LICENSE-LEDGER.md) 的口径只能记「待获」。
3. **GitHub API 的 `spdx_id` 不可单独采信**：`saasom/pogicity-demo` / `oscarcs/isometric-city` / `kitao/pyxel` 被 API 判为 `NOASSERTION`，但 **LICENSE 原文首行就是「MIT License」** ⇒ 本表以**原文**为准。

### §4.3 一条必须写清的「查不到」

**Tiled（等距 tilemap 事实标准）在本轮取证时点不可引用**：`https://github.com/maptile/tiled` 与 `maptile/Tiled`（大小写两形）**三种独立方法实测均 404** —— HTTP HEAD（`HTTP/2 404`）、raw.githubusercontent（`main`/`master` × 5 个许可文件名全 404）、GitHub API（`Not Found`）。官方站点 `mapeditor.org` 首页回链的是 `https://github.com/mapeditor/tiled`，而该仓的历史 `COPYING` 只覆盖 `libtiled`（BSD 2-clause）。⇒ **本单不引用 Tiled 作可复用来源，也不对其许可下结论**（避免拿一个查不到的仓库凑数）。这正是「搜索命中 ≠ 来源可核」的实测样本。

### §4.4 R5 收口复核（2026-12-18，代理 127.0.0.1:7897）：逐条重取上游原文

R5 **不重跑基准**，但把 §4.1 的许可结论**逐条重新取证**（`curl` 取上游原文 + GitHub API 的 `spdx_id` + 仓根文件清单），结果与 §4.1 **完全一致**：

| # | 复核对象 | R5 实测 |
|---|---|---|
| 1 | Phaser 3.90 | 仓内 `node_modules/phaser/LICENSE.md` 首行原文「**The MIT License (MIT)**」✓（与 §4.1 行 1 一致） |
| 2 | `photonstorm/phaser3-examples` | README 第 70 行原文「**The code in this repo is MIT licensed. The assets aren't.**」✓；根目录 `LICENSE` / `LICENSE.md` / `LICENSE.txt` × `master`/`main` **四种组合全 404** ✓ ⇒ 仓根确实无 LICENSE 文件 |
| 3 | `saasom/pogicity-demo` | `LICENSE` 首行「**MIT License**」✓；API `spdx_id=NOASSERTION` ✓（与 §4.2 第 3 条一致：不能只采信 API） |
| 4 | `masterblaster1999/isometric-city` | `LICENSE` 首行「**MIT License**」✓；API `spdx_id=MIT` ✓ |
| 5 | `masterblaster1999/ProcIsoCity` | `LICENSE` 首行「**MIT License**」✓；API `spdx_id=MIT` ✓ |
| 6 | `oscarcs/isometric-city` | `LICENSE` 首行「**MIT License**」✓；API `spdx_id=NOASSERTION` ✓ |
| 7 | `thingsbyfilip/nope` | `LICENSE` 首行「**Apache License / Version 2.0, January 2004**」✓；API `spdx_id=Apache-2.0` ✓ |
| 8 | `jsdaniell/IsoStory` | 仓根清单**无 LICENSE**（只有 `.clang-tidy` / `.gitignore` / `.idea` / `CMakeLists.txt` / `README.md` / `assets` / `scripts` / `src`）✓；README 声明「**MIT License. See `LICENSE` file for details.**」✓ ⇒ 仍记「**待获**」✓ |
| 9 | Tiled（三法） | `github.com/maptile/tiled` HEAD **404**、API **404** ✓；`github.com/mapeditor/tiled` **200** ✓；`mapeditor.org` 首页回链 `https://github.com/mapeditor/tiled` ✓ ⇒ §4.3 结论不变（**不引用、不下结论**） |

#### §4.5 R5 新记的一条断口：借鉴清单**没有进台账**

§4.1 的 8 个借鉴项目**尚未进入 [LICENSE-LEDGER.md](LICENSE-LEDGER.md)** —— 该台账当前只收录 4 个组件（ply2d / universal-imagegen-agent / image-cockpit / voxel-pixel-film），且文件头自标「**草案 · 未生效**」。⇒ **借鉴清单与许可台账之间存在断口**。本单只读思路、**未搬任何代码** ⇒ 分发义务**未触发**；但**下一单若要把这些项目的代码搬进仓，必须先补台账**（台账三档状态词与义务强度口径见台账 §0 / §0.1，本报告 §4 即沿用该口径）。

---

## §5 本单踩过的坑（写下来避免复现者重踩）

1. **`dist/phaser.esm.js` 没有 default 导出** ⇒ `import Phaser from 'phaser'` 在 esbuild 打包下**直接编译失败**（`No matching export ... for import "default"`）。仓内生产代码之所以能用，是因为 vite dev 走 `main` 字段（CJS 入口）⇒ 本单的打包驱动改走 **UMD 发行包**（同版本、同 CJS 语义、含 `Core.Events`）。**判别信号**：若某档「渲染调用数 = 1」而它本该是 canvas2d ⇒ 优先怀疑模块解析/分支错位，别急着解读性能。
2. **聚合统计会吃掉时间维度**：p50/p95 把「min 32.6 / p50 118.5 / max 262.5」压成三个数后，看不出劣化发生在**什么时候**。**补原始每帧序列**（`frameMsRaw`）后一眼可辨：前 20 帧 / 中 20 帧 / 后 20 帧分位对比 ⇒ 判定是「稳定」还是「劣化」。
3. **Chromium 的 `gl.finish()` 不等光栅化完成** ⇒ WebGL 侧必须用 `gl.readPixels(1px)` 强制同步（仓内 `spike/bench/debug-webgl.mjs` 实证：finish 0.01ms vs readPixels 40.4ms）。这条是本单所有「帧耗时」数字的地基。
4. **canvas2d 的上下文创建写法会改变量级**（本轮 §3.3 的受控 A/B）⇒ `getContext('2d', {...})` 的**键集合本身**是性能变量，测 canvas2d 时必须固定写法并在报告里写明。
5. **截图必须自带体检**：每张 PNG 落盘前做「非黑比例 / 不透明比例 / 颜色桶数 / 平均亮度」四检（`BLACK` / `NEAR_BLANK` / `FLAT` / `OK`）⇒ 全黑图会在汇总里显式标红，不会被当成成功。
6. **Phaser 的 MultiPipeline 会把多纹理合批成 1 次 `drawArrays`** ⇒ 「渲染调用数」在 WebGL 档**不是**瓶颈指标（358 个对象 = 1 次调用）；跨档比较「渲染调用数」时必须说清两者口径不同（canvas2d 数的是**绘制调用**，WebGL 数的是**GL 提交**）。


---

## §6 三选一结论：canvas2d 直渲 / A-1 WebGL 切口 / B 升 v4

**候选定义**（对齐 owner §三十三渲染评估）：**A 档** = canvas2d 直渲（不引新引擎）；**A-1 档** = 复用战场既有 Phaser 3.90 栈做 WebGL 切口（最小切口）；**B 档** = 升 v4 换栈。

### §6.0 R5 补：本报告标签 ↔ owner §三十三 候选谱系的对应（**原报告未标，两套标签不是一套**）

owner §三十三 原文（`reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` §三十三）的候选谱系是：**A 自研 canvas2d** / **B 嵌入 WebGL 渲染层（PixiJS 类）** / **C 整框架替换（Phaser/Excalibur/Godot）**，§三十三 增补再加 **C1 离线三渲二 / C2 实时三渲二**。本报告 §6 用的 **A / A-1 / B** 是**本单自造标签**，对应关系如下：

| 本报告标签 | owner §三十三 谱系 | 说明 |
|---|---|---|
| **A**（canvas2d 直渲） | **A**（自研 canvas2d） | 一一对应 ✓ |
| **A-1**（复用既有 Phaser 3.90 的 WebGL 后端） | **不在 owner 谱系内** | 既不是 B（换渲染库）也不是 C（换框架）：战场**本来就跑 Phaser 3.90** ⇒ 这只是「既有引擎的 WebGL 后端」，属**最小切口** |
| **B**（升 v4 换栈） | **C**（整框架替换）的更激版本 | owner 的 C 已含 Phaser；升 v4 = 换框架版本 |

⇒ **owner §三十三 第 5 条「选 B 时逻辑层/场景系统/世界数据不动，只换绘制后端；回滚路径 = canvas2d 保留为 fallback」** 与本报告 §6.3「A 档降级为有条件的 fallback」**方向一致** ✓（本单未动既有渲染栈，天然满足）。
⇒ **诚实边界（重要）**：owner §三十三 第 3 条要求的引擎评估是**三难点各做一例**（sprite stacking 堆叠渲染 / 10 万草叶批处理 / 打光 shader），那三例由 [SPIKE-PHASER.md](SPIKE-PHASER.md) 承担；**本单只验了「大地图 LOD」这一处的渲染需求**。⇒ §6 的三选一只能读作「**大地图这一处的选型**」，**不能**读作「引擎选型已定」。

### §6.1 判定表（对照 66ms 帧预算，按 **p95** 判）

| 候选 | N=200 p95 | N=500 p95 | N=1000 p95 | **判定** |
|---|---|---|---|---|
| **A** · canvas2d（**R3 原样写法** `{alpha:false}`） | 130.3 ms ❌ | 562.3 ms ❌ | **240 帧未跑完**（>240s）❌ | **否** |
| **A** · canvas2d（**显式** `willReadFrequently`） | 23.8 ms ✅ | 27.2 ms ✅ | 37.3 ms ✅ | **是（带写法条件）** |
| **A-1** · Phaser 3.90 WebGL 切口 | 31.9 ms ✅ | 32.0 ms ✅ | 37.9 ms ✅ | **是（无条件）** |
| **B** · 升 v4 | — | — | — | **不成立（无必要）** |

### §6.2 结论：**选 A-1（Phaser 3.90 WebGL 切口）作为生产路径**

三条理由，逐条对数据：

1. **A-1 无条件守住预算；A 档要守住必须写死一条「只差一个键」的写法约束。**
   A 档的性能完全取决于 `getContext('2d', {...})` 的**选项对象里有没有 `willReadFrequently` 这个键**（§3.3）。而这个键**不是 API 契约，是浏览器实现细节** —— 类型系统管不了、lint 也不认识，后人「顺手清理一下 options」就能把 2.5×–9.6× 的性能打掉。**一个靠一个键活着的路径不是可维护的工程选择。**
2. **A-1 与既有栈同构，不引第二套世界模型。**
   战场本来就是 Phaser 3.90（`src/world/scenes/BattlefieldScene.ts`）⇒ A-1 直接复用既有相机/深度/裁剪/像素艺术（`pixelArt: true` 天然满足像素宪法条款二），且**实测 1918 个显示对象被 MultiPipeline 合批成 1 次 `gl.drawArrays`**；而 A 档要自己手写深度排序 + 视口裁剪 + 地面铺排（本单已写 332 行，且近景仍是**简化占位**，见 §8.2）。
3. **B 档不成立**：现有 Phaser 3.90 在 N=1000 下 p95=37.9ms（余量 **43%**），**没有换栈的理由**；升 v4 属于 §三十三 已否决的 A-2「全量换栈」路线。

### §6.3 但 A 档**不能丢** —— 降级为「有条件的 fallback」

A 档在**显式 `willReadFrequently`** 下的实测与 A-1 同档（p50 33.8 vs 32.8ms；p95 37.3 vs 37.9ms），且在三个维度上更省：

| 维度 | A 档（显式 willReadFrequently） | A-1（Phaser WebGL） |
|---|---|---|
| 帧耗时 N=1000 | p50 33.8 / p95 37.3 ms | p50 32.8 / p95 37.9 ms（**同档**） |
| 堆占用增量 | **≈0 MB** | **+18.2 MB**（Phaser 场景 + 6 纹理 + 1918 GameObject） |
| 建场耗时 | **24–59 ms** | **468–504 ms**（**10×**） |
| 新增依赖 | **零** | 零（复用既有 Phaser） |
| 深度排序 / 视口裁剪 | **要自己写**（本单已写，且仍是简化） | Phaser 现成 |

⇒ **低端设备 / 无 GPU 环境**（恰恰是 canvas2d 加速画布退化的高危区）走 A 档有实际价值。

### §6.4 交给下一单的三条硬结论（**本单只记录，不越界动手**）

1. **大地图主路径 = A-1（Phaser WebGL）**，沿用本单 `lod-scene.ts` 的两档口径（远景 zoom=1 / 近景 zoom=3，整数比）。
2. **A 档作为 fallback 的准入条件必须落成代码**：① 上下文创建**显式**带 `willReadFrequently`（写进注释）；② 加一条**钉子测试**守它 —— 因为它是写法不是契约，只能靠测试守。
3. ★ **仓内 bench 规范要补一条帧数下限**：**任何 canvas2d 路径的压测必须 ≥ 150 帧**（本单实测断点在**帧索引 101**；R5 校准：**120 帧按 p95 判就能抓到，≤100 帧会漏** —— 依据见 §3.3 的截断重算表；R4 原文的「第 111 帧」与「120 帧也会完全漏」两处均已更正）⇒ **60 帧 / 100 帧的压测会完全漏掉这条退化**（本单就差点据此得出错误结论，见 §5 坑 2）。这应写进 `spike/bench/pages/scenarios/common.js` 的口径注释 —— 但该文件属**既有文件**，本单**未改**（见 §8.4）。

---

## §7 门禁与验收命令（真实输出 · exit 0）

### ① `typecheck:app`

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797597438772_6/worktree
$ env PATH=/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck:app

> stratix@0.1.0 typecheck:app
> npm run build:task-engine && NODE_OPTIONS='--max-old-space-size=2048' tsc -p tsconfig.app.json --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "…" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21
EXIT_APP=0
```

⚠️ **口径事实（必须写明，否则复核者会被误导）**：派单命令外层挂了 `NODE_OPTIONS=--max-old-space-size=6144`，但 `package.json` 的 `typecheck:app` 脚本**内联写死**了 `NODE_OPTIONS='--max-old-space-size=2048'` ⇒ **内层覆盖外层，实际跑的是 2048MB 堆**。本单因此**没有**出现 SPIKE-PHASER 轮记录的 `exit 134`（V8 OOM）⇒ 上一轮的 OOM 是**堆上限 × 当时类型图规模**共同作用的结果，**不是** `src/world/scenes/spike/` 带来的（本单的 spike 目录更大，仍然 exit 0）。

### ② `tsc -p tsconfig.typecheck.json --noEmit`

```
$ env PATH=/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH npx tsc -p tsconfig.typecheck.json --noEmit
EXIT_TC=0
```

（**无任何诊断输出** ⇒ 0 error。）

### ③ 其它门禁自检

| 门禁 | 结果 |
|---|---|
| `node --check spike/bench/run-lod-bench.mjs` | exit 0 |
| 截图体检（**20 张** PNG，逐张非黑/不透明/色桶/亮度四检） | 全部 **OK**（非黑比例 0.9777–0.9960，色桶 16/66），**零黑图、零伪造** |
| 禁碰区核对（`git status --porcelain -- package.json 'tsconfig*.json' vite.config.ts scripts/check-build-green.mjs src/stratix-gateway`） | **0 行** ⇒ 零改动 |
| 既有文件改动 | `git diff --stat` 仅 **2 个文件**（`lod-canvas2d.ts` +35/−7、`lod-main.ts` +45/−4），且**两者都是本单新增文件** |
| 截图人工目视复核 | 远景：差异化屋顶色/形状/体型 + 金色圆圈聚合标识 + 角色小点；近景：3× 拉近且聚焦栋**掀顶露出室内工位与 worker** ✅ |

---

## §8 写范围核对 / 遗留

### §8.1 写范围（`git status --short` 实测）

**新增**：`src/world/scenes/spike/lod/`（11 文件，继承 R3 + 本单 3 处改动）、`spike/bench/run-lod-bench.mjs`、`spike/results/lod/*.json`（**18 份** = 11 perf + 6 switch + 1 summary；R4 原文写的「11 份」只数了 perf 格）、`reports/design/world-art-pipeline/SPIKE-LOD-MAP.md`、`reports/design/world-art-pipeline/ab/lod-*.png`（20 张）、`reports/weak-model/task_1797597438772_6.md`。

**改动（仅 2 个文件，均为本单新增文件）**：`lod-canvas2d.ts`（+35/−7）、`lod-main.ts`（+45/−4）。

**零触碰**：构建链（`package.json` / `tsconfig*.json` / `vite.config.ts` / `scripts/check-build-green.mjs`）、`src/stratix-gateway/**`、既有 `src/world/**`、`node_modules` 软链（**未执行任何 npm install / npm ci**）。

**Git**：单 commit（message 含 `task_1797597438772_6`），**禁 amend** 已遵守；**未 push / 未开 PR / 未 merge**。

### §8.2 遗留（明确留给下一单，本单不越界动手）

1. **两级 LOD 之外的第三级**：owner §三十 只拍板两级；**中景**（roofClosed + 可点选工位）本单未做。
2. **近景仍是「正立面 + 掀顶」简化，不是 §三十七 的 45° dimetric 轴测** —— 本单要验的是「一屏放得下 N 栋」，投影一致性不在本单射程（已在代码注释与本报告标注）。**近景 = 占位简化**（派单允许）。
3. **圆圈聚合标识目前只有「屋里有人」一档**；owner 若要「工位占用率 > X%」等多档阈值，需另立口径。
4. **`spike/bench/run-bench.mjs` 硬编码了另一个 worktree 的绝对路径**（`…/task_1797423972769_19/worktree/node_modules/playwright-core`）⇒ 本单**未改既有文件**，但在新驱动里做了健壮的依赖解析兜底；该硬编码应由**既有问题单**单独修。
5. **`spike/bench/pages/scenarios/common.js` 的口径注释应补「canvas2d 压测帧数下限 ≥150」**（§6.4 第 3 条）—— 属既有文件，本单**未改**。
6. **`docs/WEAK-MODEL-EVAL.md` 不在 master**（只在 `docs/product-atlas` 等分支）⇒ 派单引用的指标规范在 master 上不可达，详见弱模型报告 §4 的机制缺口条目。
7. **远景语义只验到「单镇 1000 栋」**：owner §三十 的远景定义是「**世界地图 / 多小镇视图**」，本单的远景是「**一座镇 1000 栋一屏**」⇒ **多镇规模（数千～数万栋）未验**，A-1 的「1 次 `drawArrays` 合批」优势在更大规模下是否保持**未测**；下一单若要做多小镇大地图，须重跑规模外推。
8. **术语真相源的引用是死引用**：`src/world/scenes/spike/lod/lod-view.ts` 文件头把 roofClosed / roofOpen / 圆圈聚合标识 的出处写成「docs/UBIQUITOUS-LANGUAGE.md 与 owner §三十」；R5 实测 **`docs/UBIQUITOUS-LANGUAGE.md` 全文 264 行里不含这三个词**（它是 mission/task/project 域的派单术语表，无世界美术词汇）⇒ 术语真相源实为 **owner §三十**（`reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` 的「## 三十、拍板…缩放 LOD 设计」）。该注释属 `src/**` 既有文件，**本单未改**（写范围只放行 `spike/**` 与 `reports/**`），留给下一单订正。
9. **近景「干活动画」未做**：owner §三十 要求近景「工位、worker sprite、**干活动画**直接可见」；本单近景是**静态帧**（工位 + 16px worker 剪影 + 头顶任务标识）⇒ **动画未验**（spike 只出静帧，动画的渲染开销不在本单射程）。

### §8.3 复算方法（别人怎么重跑出同样的数）

```bash
cd <worktree>
env PATH=/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH \
  node spike/bench/run-lod-bench.mjs --frames=240 --switchFrames=120 --switchAt=60
```

产物：`spike/results/lod/<renderer>-n<N>-{perf,switch}.json`（**含每帧原始序列**）与 `spike/results/lod/summary.json`；截图落 `reports/design/world-art-pipeline/ab/lod-*.png`。
驱动自带**环境探针**（渲染器字符串 / 堆读数可用性）⇒ 复核者可先确认跑在**同一台机、同一后端**上再比数字。

### §8.4 CPU 纪律（本单自证）

- tsc / typecheck **全程串行单跑**，未与 jest / eslint 并行；
- 压测在 headless 浏览器内**单页串行**跑完全部格子；
- **测量期间不跑任何其它 CPU 密集任务**（含本轮自己的 typecheck）；
- 机器 20 核；测量期间 `loadavg` 实测 **1.93**（负载全部来自本轮自己的 chromium ⇒ **无外部争用**）。

---

## §9 R5 收口核对记录（task_1797599951581_22 · 试墨 · mcode 通道）

### §9.0 本轮做了什么 / 没做什么

- **没做**：**未重跑基准**（不跑那 37 分钟全量实测）。全部性能数字一律以**已入库的** `spike/results/lod/*.json` 为准；发现断裂只标注、不伪造。
- **做了**：① 逐文件审读 11 个 lod 源文件 + bench 驱动 + 18 份 JSON + 20 张 PNG + 本报告；② 双 typecheck 本地自查；③ MAP↔JSON **逐格逐列**对账；④ 20 张 PNG **独立解码**体检（**不采信** bench 自报）；⑤ §4 许可清单**逐条重新取证**（代理 127.0.0.1:7897）；⑥ 与 owner §三十 / §三十三 原文对表。

### §9.1 审读结论（逐项）

| 对象 | 判定 | 依据 |
|---|---|---|
| `lod-rng.ts` / `lod-palette.ts` / `lod-recipe.ts` / `lod-atlas.ts` / `lod-town.ts` / `lod-view.ts` | ✅ 可用 | 纯函数、无 `Math.random()`、色值零字面量（全部查主盘）、图集实测 2048×512 未越界、地块 42×24=1008 ≥ 1000、缩放白名单 `PIXEL_SCALE_ALLOWED=[1/3,1/2,1,2,3]` 含 1 与 3 ✓ |
| `lod-pixels.ts` | ✅ 可用 | 直接写像素缓冲（无抗锯齿半像素）；1px 描边靠「透明/不透明相邻」判定 |
| `lod-canvas2d.ts` / `lod-scene.ts` / `lod-main.ts` / `lod-map.html` | ✅ 可用 | 两档共用 `lod-view.ts` 口径；**不进 scene-switch 注册表**；`getContext` 三档受控 A/B 的路由与 bench 的 `PERF_CELLS` 矩阵一致 |
| `spike/bench/run-lod-bench.mjs` | ✅ 与产物对得上 | 驱动格子矩阵（perf 11 / switch 6 / shots 20）与磁盘产物**逐格一一对应**；命名规则 `<renderer>-n<N>-{perf,switch}.json` 与磁盘一致；`node --check` exit 0 |
| `spike/results/lod/*.json`（18 份） | ✅ 无缺格、无伪造 | perf 11 格 = canvas2d×3 + cpu×3 + accel×2 + webgl×3；switch 6 格 = canvas2d/cpu/webgl × {500,1000}；1 份失败格如实留 `error` 字段而非补数字；`summary.json` 与分文件逐字段一致（仅多一个 `cell` 键） |
| `ab/lod-*.png`（20 张） | ✅ 真实出图 | R5 用 pngjs **独立解码**（不采信 bench 自报）：20/20 `verdict=OK`，非黑比例 **0.9777–0.9960**，色桶 16（单体）/66（拼图），**零黑图、零空白图**；目视复核：远景见差异化屋顶/体型 + 金色圆圈 + 角色小点，近景 3× 拉近且聚焦栋掀顶露工位与 worker ✓ |
| 本报告 §3.1 / §3.2 | ✅ 逐格一致 | 11 格 × 9 列、6 格 × 8 列与 JSON **零差异** |
| 本报告 §3.3 | ⚠️ **2 处不成立 → 已更正** | 断点帧号 111 → **101**（三处独立取数）；webgl 行数字无法从 `frameMsRaw` 复算 ⇒ 整表换成可复算的区间 p50 单值 |
| 本报告 §6.4 | ⚠️ **1 处论证不成立 → 已更正** | 「120 帧也会完全漏掉」不成立（截断重算：120 帧 p95 = 123.4 / 544.6ms，抓得到；**≤100 帧才漏**） |
| 本报告 §8.1 | ⚠️ **份数错 → 已更正** | 18 份（11 perf + 6 switch + 1 summary），原文写 11 份 |
| 本报告 §4 / §4.3 | ✅ 全部复现 | 9 条取证逐条重取，结论一致（§4.4） |
| 本报告 §6 三选一 | ✅ 结论明确 | **选 A-1（Phaser 3.90 WebGL 切口）**；A 档降级为「有条件的 fallback」；B 档不成立 —— R5 补了与 owner §三十三 谱系的标签映射（§6.0）与边界 |

### §9.2 MAP↔JSON 对账结果

**方法**：自写脚本把 `spike/results/lod/<renderer>-n<N>-{perf,switch}.json` 的 `frameMs`（p50/p95/max/min/avg）、`drawCalls.p50`、`memory.heapDeltaMB`、`createMs`、`wallFps`、`withinBudget66`、`switchOpMs`、`switchFrameMs`、`far`/`near` 子块逐字段取出，与本报告 §3.1 / §3.2 的表格**逐格逐列**比对。

**结果**：

| 对账对象 | 格数 | 差异 | 处置 |
|---|---|---|---|
| §3.1 perf 表 | 11 格 × 9 列 | **0 处差异** | 无需改 |
| §3.2 switch 表 | 6 格 × 8 列 | **0 处差异** | 无需改 |
| §3.3 受控设计表 | 8 行 | **2 行不可复算**（webgl n=200 / n=1000） | **已整表重算并注明口径** |
| §3.3 证据① | 1 条 | **前提数字错**（111 / 6.2s / 10.6s） | **已更正并补第四条证据** |
| §8.1 份数 | 1 处 | 11 → 实为 **18** | **已更正** |
| `summary.json` vs 17 份分文件 | 17 组 | **0 处实质差异**（summary 多一个 `cell` 键） | 无需改 |

**失败格的如实记录**：`canvas2d-n1000-perf.json` 全文只有 `{"error":"page.waitForFunction: Timeout 240000ms exceeded."}` ⇒ 该格**无实测值**（表内「—」），**不是**「测得超标」。§3.1.1 已写明「>1s/帧」属推断而非实测。

### §9.3 验证矩阵（R5 本轮实跑）

| 检查 | 命令 / 方法 | 结果 |
|---|---|---|
| 双 typecheck ① | `npm run typecheck:app`（内联堆上限 2048MB 覆盖外层 6144MB，事实见 §7） | **EXIT_APP=0**，0 条 `error TS` |
| 双 typecheck ② | `npx tsc -p tsconfig.typecheck.json --noEmit` | **EXIT_TC=0**，无诊断输出 |
| 驱动语法 | `node --check spike/bench/run-lod-bench.mjs` | exit 0 |
| MAP↔JSON 对账 | 自写脚本逐字段比对（见 §9.2） | §3.1 / §3.2 零差异；3 处不成立已更正 |
| 退化断点定位 | 逐帧读 `frameMsRaw` | **帧索引 101**（perf n200 / n500 / switch near 段三处一致） |
| 帧数下限校准 | 截断 `frameMsRaw` 重算 p95（60/100/120/150/240） | 60、100 帧**漏**；120 及以上**抓到** |
| PNG 体检 | pngjs **独立解码** 20 张 + 目视复核 | 20/20 **OK**，零黑图 |
| 许可复核 | 代理 `127.0.0.1:7897` 取上游原文 + GitHub API | 9 条**全部复现**（§4.4） |
| 禁碰区 | `git status --porcelain -- package.json 'tsconfig*.json' vite.config.ts scripts/check-build-green.mjs src/stratix-gateway` | **0 行** ⇒ 零改动 |
| 不重跑基准 | 本轮**未执行**任何 bench | ✓ 只读既有 JSON |
| CPU 纪律 | 双 typecheck **串行单跑**，全程未与 jest/eslint 并行 | ✓ |

### §9.4 R5 更正清单

| # | 位置 | R4 原文 | R5 实测 | 处置 |
|---|---|---|---|---|
| 1 | §3.3 断点帧号 | 111（断点前累计 6.2s / 10.6s） | **101**（断点前累计 5.03s / 5.34s） | 改正 + 补三处取数表 |
| 2 | §3.3 证据① | 「排除墙钟阈值（两次累计差 1.7 倍）」 | 错索引 ⇒ 实际累计差 1.06×，**区分不了**「帧计数阈值」与「累计时长阈值」 | 改为「本数据不区分」；改用 switch 格**后段位置**排除会话效应（新证据③） |
| 3 | §3.3 webgl 行 | 28.4 / 38.8 / 27.0–28.5 / 35.8 ms | 无法从 `frameMsRaw` 复算（实测 27.7 / 32.8 / 27.5 / 32.7 ms） | 整表换成**可复算的区间 p50 单值**并注明口径 |
| 4 | §6.4 第 3 条 | 「60 帧 / 120 帧的压测会完全漏掉」 | **120 帧按 p95 判抓得到**（123.4 / 544.6ms）；**≤100 帧才漏** | 改正 + 补截断重算表 |
| 5 | §8.1 | 11 份 JSON | **18 份** | 改正 |
| 补 1 | §3.1.1 | 无 | — | 新增：逐格出处 + 两处空白格的诚实口径 + accel 无 N=500 格 |
| 补 2 | §3.2 读表要点 3 | 「第三条独立证据」（定性） | near 段跳变落在**全局帧 101** | 补成可复算的数字 |
| 补 3 | §4.4 / §4.5 | 无 | — | 新增：9 条许可复验 + 「借鉴清单未进台账」的断口 |
| 补 4 | §6.0 | 无 | — | 新增：本报告 A/A-1/B ↔ owner §三十三 A/B/C/C1/C2 的标签映射 + 边界（「本单只验大地图一处，不是引擎选型」） |
| 补 5 | §8.2 遗留 7–9 | 无 | — | 新增：多镇规模未验 / 术语出处是死引用 / 近景干活动画未做 |

### §9.5 结论

**三选一结论不变**：**选 A-1（Phaser 3.90 WebGL 切口）作为生产路径**（三档 N 的 p95 分别 31.9 / 32.0 / 37.9 ms，全部守住 66 ms 预算，1918 个显示对象合批成 1 次 `gl.drawArrays`）；**A 档（canvas2d 直渲）保留为「有条件的 fallback」**（须显式给 `willReadFrequently`，且须有钉子测试守）；**B 档（升 v4）不成立**。§3.1 / §3.2 的**全部性能数字**与 §4 的**全部许可结论**逐字不变 —— R5 改的只是三处**与数据不符的表述**与一处**论证错误**。
