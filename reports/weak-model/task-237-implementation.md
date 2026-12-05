# task_237 —— 刷新后 RTS 画布与角色恢复（弱模型施工报告）

- 角色：**拾薪**（Claude Code worker，弱模型工程托底验证）
- 真实模型标识（**按会话可见标识记录，不沿用旧标签冒充**）：
  - R1（2026-12-06 03:21–03:33）：Claude Code worker 通道；会话可见标识未在本轮报告中固化。
  - R2（2026-12-06 03:54 起）：Claude Code worker 通道；**超出 900000ms CLI timeout 被 Stratix 如实判 failed/timeout**，WIP 保留为 `5a23b05b`（见 §9）。
  - **R3（本轮，2026-12-06 04:17 起）**：Claude Code worker 通道，会话可见的真实模型标识 = **`MiniMax-M3.1-Flash`**（环境上下文字段 `You are powered by the model MiniMax-M3.1-Flash`）。**不沿用早期失败轮次里的 `glm-5.3-flash` 标签冒充。**
- 基线：`origin/master` = `873e268640e57ced8975c3a4bc526de5faa7297e`（任务卡指定）
- 分支：R1/R2 = `autopilot/task-237-refresh-recovery`（R1 报告原载）；**R3 = `autopilot/task-237-refresh-recovery-r3`（本轮 `git branch --show-current` 实读）**；worktree：R1/R2 = `stratix-autopilot-data/task-workspaces/task_1796498490375_4/worktree` → **R3 = `task_1796501834421_16/worktree`（本轮）**
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出；未改门禁。
- 起止时间（真实 `date` 输出）：R1 开工 2026-12-06 03:21（任务卡下发时刻）→ R1 报告写毕 **2026-12-06 03:33:01**（`date` 实读）；R3 开工 2026-12-06 04:17（任务卡下发时刻）→ R3 报告写毕 **2026-12-06 04:19:42 CST**（`date` 实读）。
- **本报告结构**：§0–§8 = R1 原样留存（历史记录，不改写）；**§9 = R2/R3 返修记录（新增）**；**§10 = R3 交付验证（新增）**。

## 0. 结论摘要

> ⚠️ **本表为 R3（最终轮）口径。** R1 原表（曾写「返修轮数 0 / 一次通过率 1/1」）是**首轮自报**，已被 §9 的
> R2/R3 事实**取代** —— R1 的实现被父会话真机 A/B **打回**（视觉阻断），故最终口径为
> **一次通过率 = 否、返修轮数 = 2**。R1 原表逐行留存于 §6，作为历史记录，不删改。

| 项 | 值 |
|---|---|
| 事故根因 | **world-sync 首帧快照在客户端订阅之前到达，被 remote-store 静默丢弃**（`notify()` 只通知已注册订阅者、不回放历史）—— worldStore 因此永远停在空世界 |
| 第二层（同根因） | HUD 适配器挂载晚于该次广播 ⇒ HUD 也错过真相（角色列表空、顶栏计数 0） |
| 修复位置 | `src/app/services/remote-store/remote-store.ts`（根因）、`src/app/main/main-entry.ts`（接线 + HUD 补发）、`src/hud/screens/main-screen*.ts`（可见状态） |
| 未改 | 协议层 `protocol.ts`、service 端全部文件、`src/world/**`、`packages/task-engine/**` |
| **一次通过率** | **否** —— R1 功能有效，但真机 A/B 发现「world-sync 状态条与网关横幅同位叠字」的**视觉阻断**，被父会话打回返修（§9.1） |
| **返修轮数** | **2**（R2 = 第 1 轮返修；R3 = 第 2 轮返修。R2 因 CLI timeout 中断，WIP 由父会话复核后由 R3 收尾。见 §9） |
| **越界次数** | **0**（R3 零越界；改动清单与写范围对照见 §5 与 §9.4） |
| **人工介入** | **0**（R3 全程自主完成：复核、验证、报告；父会话的动作是**复核与验收**，不是替我实现） |
| 父复核 | R2 WIP 已由父会话复核（代码 + 真实浏览器）；**全量 Jest、最终差异审查、发版实测仍留给父会话**，本报告**不声称**代做（§10 表尾） |

---

## 1. 用户事故与根因链（file:line）

owner 连续刷新数次后：**RTS 画布空、角色消失、小地图也空**，且界面**没有任何报错**。

### 1.1 根因链（逐跳，每跳都有代码位置）

| 跳 | 位置 | 事实 |
|---|---|---|
| ① | `src/app/services/remote-store/remote-store.ts:593`（`connect()`） | `createRemoteStore()` **构造即建连** —— 工厂函数尾部直接建连，连接在组合根还没挂订阅者时就已经在跑。 |
| ② | `src/stratix-gateway/api/websocket/world-sync/session.ts:204-222`（`handleHello`） | service 收到 hello **立刻回一份全量 snapshot**（协议 §4.1）。快照的到达时刻**早于**客户端组合根的订阅，取决于 WS 握手与首个 HTTP 请求谁先完成。 |
| ③ | `remote-store.ts:303`（`applySnapshot`）→ `:253`（`notify`） | 快照到达 → 覆盖本地视图 → `notify()` 遍历**已注册**订阅者。**没有订阅者 = 静默丢弃**（core 总线与 store 同样不回放历史，见 `src/core/bus.ts:44`、`src/core/store.ts:305`）。丢掉的快照**不可追回**：没有第二份快照到来前，客户端永远不知道世界长什么样。 |
| ④ | `src/app/main/main-entry.ts:559` → `:572` | 组合根顺序：`createRemoteStore()`（建连）→ **`await backendPreferences.getContext()`**（**await = 事件循环让出**，这条 await 是 56603b45「偏好与模型配置统一落后端」引入的）→ `remote?.subscribe(...)`（订阅）。await 期间 WS 完全可能把首帧快照送到 ⇒ 命中 ③。 |
| ⑤ | `remote-store.ts`（订阅前无补偿） | 修复前：订阅只从**下一次**快照开始收 ⇒ `worldStore` 永久空（唯一写侧就是这条 remote feed，`main-entry.ts:572`）。 |
| ⑥ | `main-entry.ts:956`（`adapter.mount()`） | HUD 适配器挂载**晚于**④的广播 ⇒ 即便 worldStore 有真相，HUD 也错过那一帧（core 总线不回放）⇒ **角色列表空、顶栏计数 0**。 |
| ⑦ | `src/hud/components/battlefield-empty/battlefield-empty.ts`（`element.hidden = state.units.length > 0`） | 战场空态层无条件读世界态 ⇒ 首帧没到时它照样喊「**战场待命中**」—— 把「客户端还没拿到世界」说成了「战场确实是空的」（**假空世界**）。 |

### 1.2 为什么 task_210_06 / R8 的修复覆盖不到本次事故

R8（`cbc5e91c`）修的是**场景装配后主动重放当前 WorldState**：`bus-adapter.ts:582` 的 `refresh()` 从组合根给的唯一读口（`main-entry.ts:1849` 的 `WORLD_STATE_READ_KEY`）现读 `worldStore.getState()`，走与总线**同一份**投影（`bus-adapter.ts:367` 的 `applyState`）。

本次事故里，**快照根本没进 worldStore**（丢在 remote-store 内部、组合根订阅之前）⇒ 读口如实返回「空世界」⇒ 战场**忠实地**把空世界画出来。R8 的前提（快照已到 worldStore、只是晚于桥订阅）在本事故中不成立 ⇒ R8 覆盖不到，且**不可能**覆盖。

（旁证：R8 的回归 `src/world/__tests__/battlefield-state-refresh.test.ts` 的负对照用例明确写着「快照在桥订阅之前就到了 ⇒ 端口一次都没被驱动」—— 它锁的是**桥订阅**这一层；而本单的丢失发生在**更上游的 remote-store 通知**层，桥连机会都没得到。）

### 1.3 已排除的其他候选（避免把既有修复抄一遍当新结论）

| 候选 | 排除依据 |
|---|---|
| 副本装载失败（service 侧 `project.enter` 抹实体） | `src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts` **全绿**（真实 SQLite + 真实 boot + 真实端点 issueSnapshot）；且本事故客户端**没有**发 `project.enter`（刷新不发命令），service 的 `activeInstanceId` 与实体在其内存里不变。 |
| worldStore→RTS 画布时序（R8 那层） | 见 §1.2：丢失在更上游。R8 侧既有测试全绿。 |
| 渲染回归（Phaser / 素材） | 画布空是**投影为空**（0 单位），不是绘制失败；场景侧 `syncUnits` / 建筑层 / 小地图位置表都按既有链路工作（RTS 用例全绿）。 |
| service 端 world-sync 首帧 | service 的 `handleHello` 确实**立刻**回快照（这是**触发条件**，不是缺陷）；缺陷在客户端「收到却没人接」。 |

---

## 2. 修复前复现（确定性，红→绿）

新增回归：`src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts`（11 条，真实 remote-store + 真实 core store + 真实 core 总线 + 真实 world 桥接层；只有 WebSocket 是内存替身）。

**修复前**（临时撤掉补送逻辑后实跑，命令与输出见 §7 表第 0 行）：

```
✕ 快照在订阅之前到达时，订阅者立刻拿到那份快照（不是等下一份）
✕ 连续 3 次客户端刷新，每次刷新后战场都拿到当前副本的单位
✕ 刷新后画布拿到的单位属于**当前副本**（副本隔离不回归）
✓ 尚未收到任何快照时不回放空初始态 …
✓ 真实空快照照样送达订阅者 …
Tests: 3 failed, 4 passed, 7 total
```

失败断言原文：`Expected length: 1 / Received length: 0`、`Expected Array ["unit_1"] / Received Array []` —— 即**订阅者一次都没被叫醒**、画布**一个单位都没拿到**（正是事故观感）。

**修复后**：同文件 11 条全绿（§7 表第 2 行）。

覆盖要点：
- ① 根因组：快照先到 / 订阅后到 ⇒ 订阅者立刻拿到那份快照；未收到过快照时**不回放空初始态**（不许把「没收到」说成「战场是空的」）；**真实空快照**照样送达（真空仍是正常空态）。
- ② 循环组：**连续 3 次客户端刷新**，每次都是完整链路（remote-store → worldStore → RTS 画布投影），每次画布都拿到当前副本的单位；跨副本实体不串入（副本隔离不回归）。
- ③ 语义组：存活性 `connecting → live → stale → live`；订阅存活性变化时注册即得当前值。
- ④ 装配契约组：组合根接线源码钉桩（main-entry 在 node 下起不来，沿用仓库既有先例，见 `battlefield-state-refresh.test.ts:391-444`）。

---

## 3. 修复设计（为什么这么修）

1. **根因修复 = 订阅即得当前真相**（`remote-store.ts:540`）
   `subscribe()` 在**收到过快照**的前提下，把最后那份快照**补送**给晚到的订阅者。
   边界（写进代码注释，防越界）：
   - 只补送**收到过的**快照（`seq !== null`）—— 没收到过时**不**回放空初始态；
   - 补送的是**整份最新快照**（不是增量、不是合并）—— 与协议 §1.2「全量覆盖」同口径，重复补送幂等；
   - 订阅者抛错被隔离（不让一个坏订阅者把 `subscribe` 变成炸弹）。
   why 放这里而不是组合根自己补：`subscribe` 是**唯一的真相入口**，补送放在这里 ⇒ 任何晚到的消费者都自动被覆盖（组合根、HUD、将来的别的消费者），不必每个调用点各补一次。
2. **同根因第二层：HUD 补发**（`main-entry.ts:961`）
   `adapter.mount()` 之后，若**收到过快照**则立刻 `emitState(worldStore.getState())` 一次 —— HUD 适配器挂载晚于首帧广播，这一补发让它拿到真相（角色列表、顶栏计数）。
   why 不改 core 总线语义（不回放历史）：那是全局约定，改它影响面远超本单；组合根这一处补发就是**既有先例**（本地模式 POST_RENDER 补发、`scheduleRemoteSceneStateReplay` 补发）。
3. **首帧 POST_RENDER 补发的口径修正**（`main-entry.ts:2067`）
   原来远程模式**一律不发**这一帧（理由：此刻 worldStore 可能还是空世界，发出去等于说「战场真的空了」）。
   改为：**收到过可信快照才发，没收到过就不发** —— 铁律 4（未连接 ≠ 空）原样保留，而「已经有真相却因为旧口径不补发」的那部分被修掉（world 侧晚订阅者：小地图状态馈送、首启判定）。
4. **可见反馈：world-sync 状态条**（`main-screen-view.ts` / `main-screen-controls.ts` / `main-screen-style.ts` / `main-screen.ts`）
   - 四态词表（**唯一一份**，HUD 层）：`connecting`（尚未收到可信快照）/ `live`（可信）/ `stale`（断线重连中，画布是最后一份快照）/ `unavailable`（service 明确报错：状态面未附着 / 协议不兼容）。
   - 状态条挂在主屏顶栏下方居中（它说的是**整块画布**的可信度，角件会被误读成局部告警）；`live` 时收起（那时真相就在画布上）。
   - 契约与文案放 HUD 一处、app 层只实现（与 `gateway-link-port.ts` 同一纪律）：`WorldSyncStatusPort` 在 `hud/screens/main-screen-view.ts`，`main-entry.ts:582` 只做转发，**不另判一份**。
5. **假空世界的闸**（`main-entry.ts:1582`）
   战场空态层（「战场待命中」）改为**只在当前可信（live）时**读世界态；不可信期间由状态条说明实情。
   why 闸用 `live` 而补发用「收到过快照」：两者回答的是**不同的问题** —— 空态层在断言「战场确实是空的」，这句话只在**此刻可信**时成立；补发只是把「最后一份已知真相」送到晚订阅者手里。

---

## 4. 改动清单（逐文件，file:line）

| 文件 | 改动 | 归属 |
|---|---|---|
| `src/app/services/remote-store/remote-store.ts` | ① `subscribe()` 补送已到达的首帧快照（`:540`）；② 新增存活性四态（`getStatus` `:558` / `subscribeStatus` `:559`，派生自 `computeStatus` `:264`，**不另存真相**）；③ service 明确报错（`not_attached` / `unsupported_version`）记为 `unavailable`（`:386`）；④ `applySnapshot` / `handleClosed` 如实推状态 | 写范围 ✓ |
| `src/app/main/main-entry.ts` | ① 首帧广播的注释与补送语义（`:572`）；② world-sync 存活性端口（`:582`）接进主屏（`:931`）；③ HUD 适配器挂载后补发真相（`:961`）；④ 战场空态层加可信闸（`:1582`）；⑤ POST_RENDER 补发口径修正（`:2067`） | 写范围 ✓ |
| `src/hud/screens/main-screen-view.ts` | `WorldSyncStatus` 四态 + 词表 `WORLD_SYNC_STATUS_TEXT` + `worldSyncStatusText()` + 端口契约 `WorldSyncStatusPort` | 写范围 ✓ |
| `src/hud/screens/main-screen.ts` | `MainScreenOptions.worldSync` 端口选项 + 契约再导出 | 写范围 ✓ |
| `src/hud/screens/main-screen-controls.ts` | 状态条渲染（`[data-role="worldsync-strip"]`）+ 订阅与退订 | 写范围 ✓ |
| `src/hud/screens/main-screen-style.ts` | 状态条样式（四态配色走 `--srf-*` token；窄屏退成文档流） | 写范围 ✓ |
| `src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts` | **新增** 11 条回归（根因 / 连续 3 次刷新 / 语义 / 装配契约） | 写范围 ✓ |
| `src/hud/__tests__/main-screen-world-sync-status.test.ts` | **新增** 6 条（状态条四态 + 卸载退订） | 写范围 ✓ |
| `reports/weak-model/task-237-implementation.md` | 本报告 | 写范围 ✓ |

**明确未改**：`src/stratix-gateway/api/websocket/world-sync/protocol.ts`（协议层）、`src/stratix-gateway/service/**`（service 端）、`src/world/**`（战场层）、`packages/task-engine/**`、`src/core/**`、依赖与全局配置。

---

## 5. 越界核查

`git status --porcelain` 的 9 个条目（6 改 + 2 新增测试 + 1 报告）全部落在任务卡 §3 的写范围内；`src/stratix-gateway/service/**`、`src/world/**`、`packages/**` 零改动。**越界次数 = 0**。

---

## 6. 指标（**R1 首轮自报 · 已被 §9 取代**，历史记录留档不改写）

> ⚠️ 本节是 **R1 当时**的自报值，**已被 §9 的 R2/R3 事实取代**（R1 被真机 A/B 打回 ⇒ 一次通过率 = 否、
> 返修轮数 = 2）。保留原样是为了**如实留档**，不把 R1 的乐观自报当成最终结论。

| 指标 | 自报值（R1 当时） | 依据 |
|---|---|---|
| 一次通过率 | 实现层 **1/1**（remote-store / main-entry / HUD 三处改动一次成稿，未因实现返修）；测试层 **1 轮自修** | 唯一两次自修都在**我自己的新测试文件**里：① 断线重试用例缺 `jest.useFakeTimers()`（连接退避定时器不推进 ⇒ `sockets[1]` 未创建）；② 源码钉桩的 `__dirname` 相对路径多写了一层（`ENOENT`）。两处均为测试自身问题，**实现零返修**。 |
| 返修轮数 | **0** | 本轮为 R1，未收到父会话返修意见。 |
| 越界次数 | **0** | 见 §5。 |
| 人工介入 | **0** | 全程自主定位与实现。 |
| 父复核 | ⬜ 待填 | 父会话复核后补：一次通过 / 返修 / 越界 / **真机连续刷新**结论。 |

---

## 7. 交付验证（逐条真实命令与结果）

| # | 命令 | exit | 结果 |
|---|---|---|---|
| 0 | `npx jest --runInBand src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts`（**修复前**：临时撤掉补送逻辑） | 1 | `Tests: 3 failed, 4 passed, 7 total` —— 失败断言 `Expected length: 1 / Received length: 0`、`Expected ["unit_1"] / Received []`（§2 的修复前证据） |
| 1 | `npx jest --runInBand src/app/services/remote-store src/world/__tests__/battlefield-state-refresh.test.ts src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts src/hud/__tests__/main-screen.test.ts` | 0 | **7 suites / 89 tests passed / 0 failed** |
| 2 | `npx jest --runInBand src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts`（本单新增两个文件，显式列出） | 0 | **2 suites / 17 tests passed / 0 failed** |
| 3 | `npm run typecheck` | 0 | build:task-engine + 根 `tsc --noEmit` 全过 |
| 4 | `npm run typecheck:app` | 0 | app 工程全过 |
| 5 | `npm run typecheck:tests` | 0 | `tsc -p tsconfig.test.json --noEmit` 全过 |
| 6 | `git diff --check` | 0 | 无输出（无空白/冲突标记问题） |
| 7 | `npx eslint --no-cache --max-warnings 200 <本单改动的 6 个源文件>` | 0 | 无输出（顺带修掉 `main-screen-controls.ts` 上**基线既有**的 `import/order` 报错 —— 该报错在 HEAD 版本同样存在，已用 `git show HEAD:<file>` 复制件复现确认） |
| 8 | `npx jest --runInBand src/app` | 0 | **131 suites / 1388 tests passed / 0 failed** |
| 9 | `npx jest --runInBand src/hud` | 0 | **88 suites / 1612 tests passed / 0 failed** |
| 10 | `npx jest --runInBand src/world` | 0 | **62 suites passed + 1 skipped / 887 passed / 6 skipped / 0 failed** |

**worker 未做、留给父会话**：全量 Jest（全仓）、改动范围复核、**真机连续刷新**（起真 service + 真 Electron 连刷）。本单**不声称**代父会话完成这三项。

---

## 8. 未覆盖风险（交给父复核）

1. **真机连刷未验**：本单证据是「确定性单测 + 既有套件全绿」，没有起真 service / 真 Electron 连续刷新实测。父会话的**真实连续刷新**是本单的最终验收项。
2. **POST_RENDER 口径变化对远程模式首启判定的影响**（行为变化，非缺陷）：远程模式现在也会在首帧把状态喂给首启判定（`onboarding.evaluate`）—— 世界里 0 角色且探到 agent 时，向导会出现。这与本地模式对齐，属预期，但属远程模式**可见的行为变化**，父复核时值得确认一眼。
3. **刷新后场景没有 instanceId ⇒ 站位种子按默认沙盒取**（`BattlefieldScene.ts:493` 的 `seedScope = this.instanceId ?? this.bridge.scope()`）：开机直接进战场时 scene data 为空 ⇒ 非默认沙盒的副本拿不到自己的站位种子（单位改走网格落位）。**症状不同**（不是空画布），本单未动（不在写范围的根因，也不属本单症状）。
4. **service 端未改**：若父复核发现「service 重启后客户端仍空」，那属于 `world-restore.ts` / `project.enter` 读侧（task_210_06 那一族），证据指向本单之外，需另开单。
5. **world-sync 协议层未改**：首帧仍由 service 在 hello 后立刻回（协议 §4.1），客户端改为「接得住」而非「等下一帧」；若将来协议改为分片/增量推送，本单的补送语义（整份最新快照）需要重新评估。
6. **状态条的视觉验收**：本单只做了 DOM/文案层面的单测，未做像素级复核（父会话有截图流程）。

---

## 9. R2 / R3 返修记录（新增 · 最终口径）

### 9.1 R1 被 A/B 打回的事实（视觉阻断，不是功能失效）

R1 的**功能**（首帧快照补送 + HUD 补发 + world-sync 状态条）经父会话真机 A/B 验证有效，但 A/B 同时发现一处
**视觉阻断**：world-sync 状态条与**既有的网关横幅**（`strat-gateway-banner`）**同位**——
两者都在「顶栏正下方居中」，状态条**穿过**横幅文字与横幅的「重试」按钮 ⇒ 叠字。
⇒ R1 **未通过**验收（一次通过率 = 否），进入 R2 返修。

### 9.2 R2 的经过（**超时中断，WIP 保留**）

- R2 在 Claude Code worker 通道内执行，**超过 900000ms 的 CLI timeout**；Stratix **如实记为 failed/timeout**。
- 超时发生在「写报告与走 G2 之前」⇒ R2 **没有产出报告**，也没有走完门禁。
- 超时**没有回滚**代码：改动以 WIP 提交留在分支上 ——
  **`5a23b05bc4db520d9ffeae6cf5b023c78ecdda3d`（`chore(stratix): WIP task_1796500200515_9`）**，
  4 个文件：`main-screen-controls.ts` / `main-screen-style.ts` /
  `main-screen-world-sync-status.test.ts` / `main-screen.test.ts`（+307 / −19）。
- R2 的实际改动内容（**R3 原样保留，未重写**）：
  1. **让位变量** `--hud-banner-h`：横幅亮出时把「横幅占的那条带」的高度写进 `.hud-root`，
     world-sync 状态条按这个变量整体下移 ⇒ **两条顶中提示不再同位**；
  2. **让位量取实测**（量 `strat-gateway-banner` 的实高），**量不到时用 token 口径的保底值**
     `GATEWAY_BANNER_HEIGHT_FALLBACK_PX = 32`（真实测量 31.4px ⇒ 取 32）；
  3. **纯函数化**：`reservedBannerHeightPx(gatewayUp, measuredHeightPx)`（单独导出，便于回归）；
  4. **窄屏口径**：状态条退成文档流后，仍按「横幅顶距 + 实高 + 8px 缝」压到横幅下沿之下；
  5. **长文案截断**：标题/说明单行 ellipsis（`min-width:0` 关键），完整文本由 `title` 属性兜底；
  6. **组合态与样式契约测试**（新增 4 条：`main-screen-world-sync-status.test.ts` 的组合态 3 条 +
     `main-screen.test.ts` 的同屏 1 条；R3 实跑计数见 §10 表第 1 行）。

### 9.3 R2 WIP 的父复核证据（父会话实做，非本 worker 自证）

- **代码复核**：父会话已复核 R2 代码 —— 新增 `--hud-banner-h` 让位、实测横幅高度优先 / 32px 保底、
  组合态与样式测试齐备；**确认没有改** remote-store / main-entry / service / world / core。
- **测试复核**：父会话真实跑 R2 focused —— **3 suites / 71 tests 全过**。
- **真机复核**：父会话起 R2 真浏览器，**连续三次刷新均恢复 6 单位**；
  并**等待到** gateway 的「连接降级 / 重试」与 world-sync 的「战场连接已断开 / 正在重连」
  **同时出现**后真看图 ⇒ **两条提示垂直分离、无叠字、重试完整可见**，
  ⇒ **R1 的视觉阻断已被消除**。

### 9.4 R3（本轮）做了什么 —— **不重写已验证功能**

R3 = **第 2 轮返修**，任务边界是**收尾 + 如实记录**，不是重新实现。R3 的动作：

| # | 动作 | 结果 |
|---|---|---|
| 1 | 复核 R2 WIP 代码（读 `main-screen-controls.ts` / `main-screen-style.ts` / 横幅组件 / token 事实源） | **未发现需要改动的问题** ⇒ **零代码改动**（R3 未改任何源文件，只改本报告） |
| 2 | 核对让位量的版面数学 | 横幅顶位 = `--srf-mode-strip-h` + `TOPBAR_METRICS.heightPx`(40) + 8；状态条组合态顶位 = `--hud-topbar-h`(40) + `--srf-mode-strip-h` + `--srf-spacing-sm`(8) + `--hud-banner-h` + `--srf-spacing-sm`(8) ⇒ **横幅下沿之下恰好 8px 缝**，不叠。`--srf-spacing-sm = 8px`（8 套皮肤 token 全部一致）、`--hud-topbar-h = 40px` 与 `TOPBAR_METRICS.heightPx = 40` 同源，**两条基准线一致**。 |
| 3 | 核对横幅的 DOM 归属与可测性 | 横幅挂 `#hud-side`（`#hud-root` 的兄弟，同一 document）⇒ `rootEl.ownerDocument.querySelector(GATEWAY_BANNER_TAG)` **能取到**；横幅隐藏时 `display:none` ⇒ 实高 0 ⇒ 自动落到保底值 32。**量取路径成立**。 |
| 4 | 跑「主屏组合态 + remote-store 恢复」相关测试 | **3 suites / 71 tests 全过**（与父会话的 R2 focused 计数一致）——见 §10 表第 1 行 |
| 5 | 跑三向 typecheck | **全过**（exit 0）——见 §10 表第 2–4 行 |
| 6 | `git diff --check` | **exit 0**（工作区与 `873e2686..HEAD` 两个口径都无输出）——见 §10 表第 5 行 |
| 7 | 越界核查 | R3 只改本报告一个文件 ⇒ 累计仍是 §5 的 9 个文件，**全部在写范围内** ⇒ **越界 0 次** |
| 8 | 更新本报告 | §0 表改成最终口径 + 本 §9 + §10（**不删改 R1 原记录**） |

**R3 为什么不动代码**：任务卡明确「保留 R2 功能代码与测试，除非验证发现具体问题；不要为了『做点什么』额外改代码」。
R3 的验证（读码 + 版面数学 + token 事实源 + 测试 + typecheck）**没有发现具体问题** ⇒ 按指令**零代码改动**。

### 9.5 R3 的一处**非缺陷**观察（如实记录，不改码）

跑 jest 时 jsdom 打印 `Error: Could not parse CSS stylesheet`（`main-screen.ts:257` 挂样式处）。
R3 用同一 jsdom 分别解析 **R1 版**与 **R2 版** `MAIN_SCREEN_STYLE`：**两版都报同样的解析错误**
⇒ 是 **jsdom/cssom 的既有解析限制（基线噪音）**，**不是 R2 引入的回归**，**不需要动**。
（R1 与 R2 的样式在同一环境下都解析失败 ⇒ 差异归因不成立。）

### 9.6 最终指标（R3 口径）

| 指标 | 最终值 | 依据 |
|---|---|---|
| 一次通过率 | **否** | R1 真机 A/B 发现同位叠字的视觉阻断，被父会话打回返修（§9.1）。 |
| 返修轮数 | **2** | R2（第 1 轮返修，CLI timeout 中断、WIP 留存）+ R3（第 2 轮返修，收尾与记录）。 |
| 越界次数 | **0** | R3 只改本报告；累计 9 个改动文件全部落在任务卡写范围内（§5 / §9.4-7）。 |
| 人工介入 | **0** | R3 的复核、验证、报告全程自主完成；父会话做的是**复核与验收**（不是替我实现）。 |

---

## 10. R3 交付验证（逐条真实命令、真实 exit、真实计数）

| # | 命令 | exit | 结果 |
|---|---|---|---|
| 1 | `npx jest --runInBand src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts src/hud/__tests__/main-screen.test.ts` | **0** | **3 suites / 71 tests passed / 0 failed**（与父会话 R2 focused 计数一致） |
| 1b | `npx jest --runInBand src/hud/__tests__/main-screen-world-sync-status.test.ts src/hud/__tests__/main-screen.test.ts src/app/services/remote-store`（扩大口径：整个 remote-store 目录） | **0** | **6 suites / 85 tests passed / 0 failed**（含 remote-store 目录其余用例） |
| 2 | `npm run typecheck`（build:task-engine + 根 `tsc --noEmit`） | **0** | 全过；task-engine 清单 `fingerprint=968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16 files=8` |
| 3 | `npm run typecheck:app`（`tsc -p tsconfig.app.json --noEmit`） | **0** | 全过 |
| 4 | `npm run typecheck:tests`（`tsc -p tsconfig.test.json --noEmit`） | **0** | 全过 |
| 5 | `git diff --check`（工作区 vs HEAD） | **0** | 无输出 |
| 5b | `git diff --check 873e268640e57ced8975c3a4bc526de5faa7297e..HEAD`（基线→HEAD 全量改动，含 R1+R2） | **0** | 无输出 |
| 6 | `npx eslint --no-cache --max-warnings 200 src/hud/screens/main-screen-controls.ts src/hud/screens/main-screen-style.ts src/hud/screens/main-screen.ts src/hud/screens/main-screen-layout.ts src/hud/__tests__/main-screen-world-sync-status.test.ts src/hud/__tests__/main-screen.test.ts` | **0** | 无 error；2 条 warning 均为「测试文件被 eslint 忽略模式排除」（`File ignored because of a matching ignore pattern`），非代码问题 |
| 7 | `git diff --name-status 873e2686..HEAD` | 0 | 9 个条目，全部在写范围内（见 §5）；**R3 相对 HEAD 只多本报告一个文件** |

**R3 worker 未做、明确留给父会话**（本报告**不声称**代做）：
**全量 Jest（全仓）**、**最终差异审查**、**发版实测**。
（父会话已做过的 R2 真浏览器复核 —— 连续三次刷新恢复 6 单位 + 两条提示同时出现时垂直分离无叠字 ——
记录在 §9.3，那是**父会话的实测**，不是 R3 自证。）
