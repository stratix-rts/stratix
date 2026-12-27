# unitPoseAt 纯投影与 worldAt(t) 当日回放：pinned 仲裁 + 60s 采样

> 任务：mission_1796651148231_9（编组任务）
> 角色：观澜（受控实验执行员）
> 日期：2026-12-13

---

## 0. 起始状态（原始输出，未加工）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797091796106_3/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797091796106_3

$ git log --oneline -1
c4b9d22e fix(gateway): task_list 僵尸残单口径修复——status/cancel 按需收编账本残单（R2）
```

---

## 1. 这一单做了什么（一句话）

**位置收成一份真相**：站位不再是「库里存的 + 广播的」两份状态，而是**当天事件集上的纯投影**（`unitPoseAt` / `worldAt` / `sample60s`）；
只有**用户手动摆位**才落库（`unit_positions.pinned = 1`），仲裁时**手动压过投影**。

---

## 2. SPEC 任务逐条对照

| SPEC 任务 | 交付 | 位置 |
|---|---|---|
| ① 新建 `src/world/objects/pose-projection.ts`（纯函数、node 可单测） | `unitPoseAt` / `worldAt` / `sample60s` 三个入口 + 类型 | `src/world/objects/pose-projection.ts:242 / :293 / :385` |
| ② `unit_positions` 加 pinned 标记 | 两处 CREATE TABLE 各加列 + 老库 ALTER 迁移 + 手动摆位落 pinned=1 + **自动写路径改为不写** | `src/stratix-database/StratixDatabase.ts:966`、`:1888`、`:980-1046`；`src/app/services/persistence/game-save-coordinator.ts:228-268`；`src/electron/main.ts:561` |
| ③ 接线：hud 回放模式喂 `worldAt(t)` / 采样结果 | 回放控制器接投影口（可选注入）；组合根把 world 的实现接进来 | `src/hud/components/replay/replay-projection.ts:29`；`src/hud/components/replay/replay-controller.ts:94,199,223`；`src/app/main/main-entry.ts:1089-1099` |
| ③（续）战场实时侧接 `unitPoseAt` | **没接**（接不干净，理由见 §7 接缝 ①），函数已导出留给下一单 | `src/world/objects/pose-projection.ts:242` |
| ④ 单测 | 16 条用例（pinned 优先 / 投影随事件变化 / 刷新幂等 / 60s 采样压缩 / pinned 列迁移） | `src/world/objects/__tests__/pose-projection.test.ts` |

---

## 3. 关键决定与理由

### 3.1 投影是纯函数 ⇒ 位置只有一个来源

```
dayEvents(当天节拍) ─┐
manualPlacements ────┼─→ unitPoseAt(characterId, t) ─→ {x, y, source, phase}
buildings(锚点) ─────┘
```

- **不落库**：投影算出来的东西不存 ⇒ 没有「库里说他在哪、战场说他在哪」的两份状态。
- **幂等**：同输入必同输出 ⇒ 刷新 / 重算不漂（`unitPoseAt` / `worldAt` / `sample60s` 都不看时钟、不读库）。
- **pinned 仲裁**：`pinned=1` 的手动摆位压过投影；**相位不受影响**（手动摆位说的是「站哪」，不是「在干什么」）。

### 3.2 不发明第二份布局 / 相位词表 / 哈希

| 需要的东西 | 复用的既有事实源 |
|---|---|
| 建筑锚点 | `objects/task-building` 的 `MapBuilding.x/y`（同一套建筑落位） |
| 建筑三态 | `appearance/phase-animation` 的六相位规格表 `phaseSpec(phase).building` |
| 稳定散列 | `objects/replay-board` 的 `stableHash`（待命位按角色散开） |
| 相位词表 | core 的 `TaskStatus` 六值（拍 `ReplayBeatKind` → 相位的映射在 `phaseForBeatKind`） |

### 3.3 60 秒采样的压缩规则（写进了 JSDoc：`pose-projection.ts:352-384`）

1. **网格**：窗口按 `POSE_SAMPLE_GRID_MS = 60_000` 切格，一格 = 真实时间一分钟；
2. **帧**：一格 = 一帧（帧里是该格的事件，按时刻升序）；
3. **压缩**：**跳过与前一帧全同的帧** —— 判据是**状态指纹**（每个角色的相位 + 当前派发落在哪张单子上）逐字相同；
   判据用「状态」而不是「事件条数」：一整段没人干活的时间事件集是空的，但**画面不变**才是压缩的真正理由；
   指纹里带 taskId：角色换单子干 ⇒ 相位可能不变（都在 running），但人已经挪到另一座设施上了 ⇒ 那不是同一帧；
4. **首帧必留**（起幅）；**空帧只在状态真变了时留**。

### 3.4 架构：hud 不能 import world（LAW-1）⇒ 契约落 core、实现落 world、组合根接线

`hud` 与 `world` 不许互相 import（`src/architecture/law-scanner.ts` 的 LAW-1，且 hud 自己的文件头也写着这条铁律）。
于是：

```
core/types.ts        —— 跨层契约（UnitPose / CharacterPose / ReplayPoseSnapshot / ReplaySampleFrame / ReplayBeat.pose）
hud/…/replay-projection.ts —— 端口形状（只声明方法签名，不重定义载荷）
world/objects/pose-projection.ts —— 唯一实现
app/main/main-entry.ts —— 组合根：把 world 的实现接给 hud 的控制器
```

站位随拍过总线（`ReplayBeat.pose`）⇒ 世界侧 `ReplayBoard` 存下投影，`BattlefieldScene` 让化身站到投影位置。

### 3.5 改了哪条写路径（SPEC 明写要交代）

| 路径 | 改前 | 改后 |
|---|---|---|
| `game-save-coordinator` 的 `unit.position` 订阅 | **每条站位广播都防抖落库**（自动站位进 `unit_positions`） | **不再落库**（投影不落库）；只订阅 `unit.move`（右击移动 = 用户显式指定站位），用**同一个** `computeFormationSlots`（runtime 的 `applyUnitMove` 用的就是它）算出终值后落库 |
| 落库通道 `game:saveUnitPositions`（主进程） | 只写坐标 | 通道**只走手动摆位** ⇒ 主进程把落库的行标成 `pinned = 1`（`StratixDatabase.markManualUnitPositions`） |

载荷形状**没变**（仍是 `{characterId, x, y, instanceId?}`）⇒ 老渲染层 / 老用例不受影响；
「这条通道只走手动摆位」是**通道级**事实，由通道属主（主进程）声明。

---

## 4. 接线后的数据流

```
回放（60 秒模式 / 拖动定位）
  hud 控制器  ──读当天条目──→ DayReplayPort
       │  projection.worldAt(t, beats) / projection.sample60s(beats, from, to)
       ↓（组合根接的是 world 的实现）
  world/objects/pose-projection  ──→  {x, y, source, phase}（+ 建筑相位）
       ↓ 站位随拍过总线（core: ReplayBeat.pose）
  world/bridge → BattlefieldScene.syncReplayBeat → ReplayBoard.apply（存 pose）
       ↓
  回放化身站到投影位置（手动摆位 > 设施锚点 > 基地待命位）
```

---

## 5. 验收结果（本机实测，原样贴）

```
$ npm run typecheck          # = build:task-engine && tsc --noEmit
（无输出 ⇒ 0 错误）

$ npx jest --silent --maxWorkers=2
Test Suites: 1 skipped, 668 passed, 668 of 669 total
Tests:       19 skipped, 11135 passed, 11154 total
Snapshots:   1 passed, 1 total

$ npm run arch:scan
合计：8 条违规（未豁免 0 / 已豁免 8）
架构铁律全部通过（未豁免违规 0 条）⇒ 退出码 0

$ npx eslint --cache --max-warnings 200 <改动文件>
（无输出 ⇒ 0 问题；scripts/ 下的演示脚本按仓规被 eslint 忽略）
```

> 注：仓内 `node_modules/@stratix-rts/task-engine` 的软链原本指向**别的任务工作区**，
> 按惯例重指到本检出并重建（`ln -sfn … && npm --prefix packages/task-engine run build`）后才跑的验收。

---

## 6. 演示件（看得见的证据）

| 件 | 路径 |
|---|---|
| 演示脚本（node/tsx 跑，渲染 ASCII + SVG） | `scripts/pose-projection-demo.ts` |
| ASCII 帧 | `reports/weak-model/pose-projection-20261213-frame.txt` |
| SVG 帧 | `reports/weak-model/pose-projection-20261213-frame.svg` |
| PNG 截图（headless chromium 渲染 SVG） | `reports/weak-model/pose-projection-20261213-frame.png` |

跑法：`npx tsx scripts/pose-projection-demo.ts`

帧里能一眼看出的三件事：

1. `ch_a` 站在 **t1 的锚点**上（橙框 = 施工工地，红点 = 投影站位）—— 投影跟着事件走；
2. `ch_b` 在**手动摆位**处（蓝点 = `source=pinned`）—— 手动压过设施锚点；
3. `ch_c` 在事件发生前不存在于帧里；它的**基地待命位**由 `baseStandbyPosition` 按角色哈希给出。

脚本同时打出采样压缩结果：`180 秒窗口按 60 秒网格切 3 格 → 保留 2 帧（压掉 1 格静止）`。

---

## 7. 剩余接缝（下一单能直接接上的口子）

① **战场实时侧没接 `unitPoseAt`**（SPEC 允许「接不干净就导出 + 写明理由」）
   - 接缝位置（实时坐标进画面的那一步）：
     `src/world/bridge/bus-adapter.ts:597`（把 world 通道的 `unit.position` 转给场景）
     → `src/world/scenes/BattlefieldScene.ts:906`（`syncUnitPosition`）
     → `src/world/objects/unit-layer.ts:754`（`object.setPosition` 落终值）。
   - 为什么现在接不干净：实时侧要投影，得同时有 ①当天的**事件集**（现在只有回放模式才有 `replay.beat` 流）、②手动摆位（读口缺 `pinned`，见 ③）、③建筑锚点（场景里有 `MapBoard` ✔）。缺 ① 与 ② ⇒ 现在接上去只能造第二份事件源 ⇒ 反而是第二份状态。
   - 已就绪的部分：投影函数已导出且纯；场景侧只差「把实时事件流喂进去」这一步。

② **60 秒模式的拍数变少了**（压缩的必然结果）
   - 采样会跳过画面不变的帧 ⇒ 60 秒模式演的拍数 < 当天条目数（老的 `replayGapMs` 仍按步数摊间隔，节奏不变）。
   - 若产品要「条目一件不落」，把 `replay-controller.ts:223` 的 `playbackSteps()` 退回逐条即可（端口不接就是老口径）。

③ **手动摆位的读口还没带 `pinned`**（边界外）
   - `app/services/persistence/game-save-dao.ts` 的 `loadUnitPositions` 只 SELECT `character_id, x, y, instance_id` ⇒ 渲染侧分不出「手动摆的」与「老口径自动写的」。
   - 当前口径：**保守** —— 渲染侧恢复的站位一律按**非手动**处理（宁可不压投影，也不拿陈旧的自动站位压住投影），见 `src/app/main/main-entry.ts:1046-1066`。
   - 下一单补法：DAO 的 SELECT 带上 `pinned` ⇒ 渲染侧按标记过滤 ⇒ `replayManualPlacements()` 只喂 `pinned=1` 的行 ⇒ 手动摆位在回放里真正压过投影（现在压过的是**仲裁函数**与**单测**，运行时的读口还差这一列）。
   - 存档层的读口已立住：`StratixDatabase.loadManualUnitPositions()`（`StratixDatabase.ts:1028`）。

④ **回放化身落位的优先级变了**
   - 改前：建筑锚点 → 真实单位位置 → 稳定槽位；改后：**站位投影** → 建筑锚点 → 真实单位位置 → 稳定槽位（`replay-board.ts:111`、`BattlefieldScene.ts:1284`）。
   - 理由：回放演的是**历史站位**，拿「当下」的单位位置顶替等于讲另一段故事；没接投影口的老路径行为不变。

---

## 8. 边界外改动清单（3 个文件，逐条说明）

SPEC 的「allowed」清单里没有这三处，但不做就有一环断掉；**没有碰 forbidden 清单**（`cli-transport` / `persistence 其它文件` / `stratix-gateway` / `packages` / `docs` / 主检出与其它工作区一律未动）。

| 文件 | 改了什么 | 为什么必须 |
|---|---|---|
| `src/core/types.ts`（+`UnitPose` 等契约、+`ReplayBeat.pose`） | 跨层契约 | hud 不能 import world（LAW-1）⇒ 站位要过总线 ⇒ 契约必须落 core（跨层契约的唯一事实源，LAW-5）。**只加不改**既有契约。 |
| `src/app/main/main-entry.ts`（组合根接线） | 把 world 的投影实现接给 hud 控制器 | 组合根就是干这个的（仓内既有口径：hud 端口由组合根注入）。别处接 ⇒ 要么 hud import world（犯 LAW-1），要么全局注册表（多一份隐式状态）。 |
| `src/electron/main.ts`（IPC 落 pinned 列） | 落库后把行标成 `pinned = 1` | `pinned` 是 `unit_positions` 的**表结构**语义，落库语句归表结构属主（`StratixDatabase`）；DAO 那层不在本单改动面内。改动 = 2 行 + 注释。 |

---

## 9. 自查：有没有踩自己的纪律

- **不放弃**：pinned 落库最初走「载荷带 pinned 标记」，结果撞上 `src/stratix-gateway/.../ix-02-downlink-e2e.test.ts`（forbidden 路径，不能改它的期望）⇒ 换口径成「通道级只走手动摆位 ⇒ 主进程统一标 pinned」，载荷形状不变 ⇒ 两个用例同时绿。
- **不甩锅**：接缝①②③都写了「为什么现在接不干净 + 下一单怎么接」的具体位置与口径，不是「建议手动处理」。
- **完成必须验证**：typecheck / 全量 jest / eslint / arch:scan 全跑过并贴了原始输出；演示脚本跑过并出了图。
- **最小变更**：没改任何无关模块；不顺手重构 `MapBoard`、`ReplayBoard`、DAO。
- **性能**：投影是纯计算、无 IO；采样是一趟扫描 + 一趟分桶（O(事件数 + 格数)）；回放条目仍受 `capReplayEntries`（600 条）封顶 ⇒ 数据不会无限涨。
