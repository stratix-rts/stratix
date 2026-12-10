# mission_34 S3 · Agent 面板 ④ 聚焦：四条 core 转发的视图指令进 world-sync 下行白名单 —— 施工报告

- 任务号：`task_1796739545866_18`（真源：`/home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-34-s3-assign.json` 的 `task_id`；同文件 `mission_id` 为 null，"mission_34 S3" 是派单口径）。轮数：首轮。
- 角色：砌墨（openclaw）｜自报模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）。
- 运行时：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；exec 默认 node 是 v24.22.1，未用）。
- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796739545866_18/worktree`，分支 `autopilot/mission-34-s3-unit-focus-downlink`。
- 时间：以 Stratix 时间戳为准 —— 派单 `queued_at = 1796739545866` = 2026-12-08 22:19:05 +0800；结束时间看交付提交的 git 提交时间与 Stratix 任务记录（本报告不自造起止）。本机 `date -u` 取证点：最终一轮验收开跑前 `2026-12-08T14:41:02Z`。

先把状态画清楚 🫡

## 1. 结论

根因修掉：`unit.focus` / `focus.unit` / `camera.center` / `camera.shake` 进下行白名单后，远程模式下 Agent 面板「聚焦」的命令经真实 core runtime 转发、真实端点下行 `event.push`、真实浏览器里镜头中心落到目标单位上（读数见 §6）。五条验收命令最后一轮全绿，单提交，`git status --short` 为空。

## 2. 改动文件

| 文件 | 改了什么 |
|---|---|
| `src/stratix-gateway/api/websocket/world-sync/protocol.ts` | `PushableWorldEvent` 的 `Extract` 联合（:279）、`PUSHABLE_WORLD_EVENT_FLAGS`（:299）、`PUSHABLE_WORLD_EVENT_TYPES`（:311）加入四条；`isPushableWorldEvent`（:692）补四条形状校验（:714–:721）；注释写明「视图事实下行」口径与多客户端口径（:263）。`UpstreamDownstreamEventOverlap`（:331）未动 |
| `…/world-sync/__tests__/protocol.test.ts` | 白名单清单断言改七条（:386）；新增三条（:398 / :422 / :461） |
| `…/world-sync/__tests__/endpoint.test.ts` | 新增 ⑨（:501）、⑨′（:528）；文件头清单补 ⑧⑨ |
| `src/app/services/remote-store/__tests__/remote-store.test.ts` | 新增 ⑨（:435）、⑨′（:475）；文件头清单补 ⑧ |
| `…/world-sync/__tests__/ix-02-downlink-e2e.test.ts` | 新增一条端到端（:255）：`command.forward` 四条 ⇒ 真实 runtime ⇒ 下行 ⇒ 本地总线 ⇒ world 桥接层转给场景端口 |
| `src/app/services/remote-store/remote-store.ts` | **只改注释**（:33、:374、:379）——逻辑零改动 |
| `docs/WORLD-SYNC.md` | `event.push` 字段行（:203）；新增「下行白名单」七条表 + 由来 + 多客户端口径（:239）+ 兼容性（:242） |
| `reports/ui-ab/agent-focus/focus-gateway.mjs` | 临时 world-sync 网关（真端点 + 真 runtime，夹具种子） |
| `reports/ui-ab/agent-focus/focus-probe.mjs` | playwright 取证探针 |
| `reports/ui-ab/agent-focus/{focus-probe.json,before.png,after.png}` | 取证读数与截图 |
| `reports/weak-model/mission_34_s3_unit_focus_downlink.md` | 本报告 |

`src/core/`、`src/world/`、`src/hud/`、`src/app/main/`、`endpoint.ts`、`session.ts`、`package*.json`、`tsconfig*`、`jest.config*`、`packages/task-engine`、`.long-run-agent/`、`.github/`：零改动。无新依赖。

## 3. 改了哪些既有断言（逐条）

1. `protocol.test.ts:386`（派单写的 `:387`）—— `expect(PUSHABLE_WORLD_EVENT_TYPES).toEqual([...])` 由三条改为七条，顺序：`unit.position` / `camera.overview` / `camera.exit-overview` / `unit.focus` / `focus.unit` / `camera.center` / `camera.shake`。**合同指定**。
2. 其余既有断言：**零改动**。`protocol.test.ts:357–360`（camera.exit-overview / camera.viewmode 不上行）原样保留，「四条不上行」是另立一条新用例补的（:461）；endpoint / remote-store / ix-02 的既有用例逐字未动。

形状校验口径（先读契约再写）：`core/types.ts:2217` 的 `camera.shake` 两个字段类型都是 `number`；`core/camera.ts` 的 `clampShake` 把非有限 / 负值归 0 ⇒ 0 是合法值。所以协议层只要求**有限数**（NaN 会把场景相机的时长算成 NaN，必须在这挡），不加上下界（区间归 core 裁决）。

## 4. 验收（最后一次改动之后的这一轮，按派单顺序）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | — |
| `npm run typecheck:app` | 0 | — |
| `npm run typecheck:tests` | 0 | — |
| `npx jest world-sync remote-store src/app/__tests__/camera-view-port.test.ts src/core/__tests__/camera-overview-runtime.test.ts --runInBand` | 0 | `Test Suites: 13 passed, 13 total`；`Tests: 173 passed, 173 total` |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`；`Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530 total`；`Tests: 19 skipped, 8593 passed, 8612 total`；`Time: 43.63 s`；全量前 `nproc` = 20 |
| `git diff --check` | 0 | 暂存后另跑 `git diff --cached --check` = 0 |

对账：过滤集基线（动手前）`Tests: 165 passed` → 落盘后 `173`，增量 8 = 新增用例数（protocol 3 + endpoint 2 + remote-store 2 + ix-02 1）。全量 jest **没有留基线**，只报落盘后这一轮。日志：`/tmp/m34s3_5.log` … `/tmp/m34s3_10.log`。

施工中红过一次：ix-02 新用例先按「ack ok」断言，实得 `ok:false` —— 端点以 WorldState 引用变化为落点，纯视图命令不改 store（`endpoint.ts:38–40`「已知边界 ①」），改为钉住现状（见 §7）。

## 5. 变异抽检（提交前，源码已 `cmp` 恢复一致）

| 变异 | 结果 |
|---|---|
| M1 去掉 flags 里的 `'unit.focus': true` | 编译报错（`Record<PushableWorldEvent['type'], true>` 缺键）—— 类型驱动纪律生效；按口径不计入「用例杀死」 |
| M2 / M3 `unit.focus` / `focus.unit` 形状守卫改恒真 | 杀死（protocol :422、endpoint ⑨′ 变红） |
| M4 `camera.center` 形状守卫改恒真 | 杀死（同上两条变红） |
| M5 `camera.shake` 丢掉 `intensity` 校验 | 杀死（protocol :422 变红） |
| M6 `camera.shake` 守卫改恒真 | 杀死（两条变红） |
| M7 把 `camera.center` 从 `Extract` 联合拿掉（模拟 core 改名） | 编译报错 `TS2353` / `TS2322`（`protocol.ts:305`、`:316`）—— 合同要的「core 改事件名这里必须编译报错」成立 |

存活 0。脚本：`/tmp/m34s3_mut.py`（不入库）。

## 6. 真浏览器证据（远程模式，Chromium headless 1440×900）

**跑的是什么**：vite（`STRATIX_REMOTE=1`，world-sync 指向临时网关；复用 `reports/ui-ab/minimap/ab-dev.mjs`）+ `focus-gateway.mjs`（本 worktree 源码经 tsx 直跑的**真** `WorldSyncEndpoint` + **真** `createCoreRuntime` + **真** core 总线，store 用 ab-fixture 同款夹具：3 角色 / 3 单位，三个都选中）。端口：网关 7791、vite 7793；没碰 7723 / 7724 / 7523 / 7524 / 53317。收尾已停：`ss -ltnp` 在 7791 / 7793 上 0 个监听。

**读数**（`strat-minimap.viewport`，世界坐标矩形；单位坐标取 `strat-minimap.scene.units`）：

| 步骤 | 视口（x, y, w, h） | 中心 |
|---|---|---|
| 初始 | −320, 0, 3840, 2400 | 1600, 1200 |
| 画布中心滚轮拉近 6 档后（点之前） | 627.27, 592.04, 1945.46, 1215.91 | 1600, 1200 |
| 点 `button[data-action="focus"]`（`unit_charlie`，世界坐标 1696, 1296）后 2.5 s | 723.27, 688.04, 1945.46, 1215.91 | **1696, 1296** |

目标距离：135.76 → **0**；镜头中心位移 135.76。网关日志（真端点 `pushWorldEvent` 返回 true 才打）：`[event.push] {"type":"unit.focus","unitId":"unit_charlie"}`。

- 截图：`reports/ui-ab/agent-focus/before.png`、`reports/ui-ab/agent-focus/after.png`（sha256 前缀 `7ff0e29d…` / `837b37c3…`，两张不同）。读数全量：`reports/ui-ab/agent-focus/focus-probe.json`。
- **截图我没亲眼看过**（本模型无视觉），结论只来自上面的读数与网关日志，图请父会话用视觉通道核。
- 主屏就位：没点「进入项目」（快照自带激活副本，`#battlefield canvas` 直接存在）；面板上 `button[data-action="focus"]` 共 3 个，探针挑离镜头中心最远的那个。

**没做到的那一截**（如实）：没有起完整网关进程 `src/stratix-gateway/index.ts`。原因：空数据目录（`/tmp/m34s3-data`）里没有角色 / 单位，Agent 面板没有「聚焦」可点；给完整网关的库播种不在 30 分钟预算内。差的是 HTTP 读面与落库，不在聚焦链路上；完整实例的那一次留给父会话合并后验。

## 7. 已知限制

1. **「一屏看全世界」时聚焦看不出动静**。第一次实跑（未拉近）网关确实下行了 `unit.focus`，但镜头中心 1600,1200 → 1600,1200 不动：`BattlefieldScene.ts:1190–1193` 的聚焦保留当前缩放，视口比世界还大时相机被世界边界钳死。这是 `src/world` 的既有行为（本地模式一样），不在本单写范围 —— 要不要「目标已在屏内 / 全景档时聚焦顺带拉近」请父会话裁决。
2. **回执是假失败**。远程模式下这四条命令的 `command.ack` 在 5 s 后回 `internal_error`「无落点」（`endpoint.ts:38–40` 已知边界 ①、`:453`）。当前组合根没传 `onCommandResult`，失败回执被静默丢弃；哪天给失败回执接了提示，点「聚焦」会弹出假错误。ix-02 新用例的断言 ①（`:304`）钉的是这个现状，端点修好时它会红、届时改断言。
3. **多客户端**：与 `camera.overview` 一样广播给全体已注册客户端，不分发起方 —— 任一客户端点「聚焦」/ 小地图跳转 / 触发震动，其它客户端镜头一样动（本期接受，合同口径）。endpoint ⑨ 用两个客户端钉住了这一条。
4. 旧客户端兼容的依据是源码阅读 + 用例，不是拿旧构建连新 service 实跑：`remote-store.ts:360` 的 `!decoded.ok` 分支只记日志就返回；`git diff fa10734b..HEAD -- remote-store.ts endpoint.ts protocol.ts` 为空（旧客户端这段代码与我读到的逐字相同）；remote-store ⑨′ 钉住「不认识的事件型 ⇒ 忽略、不断连、不标 stale」。
5. `camera.shake` / `focus.unit` / `camera.center` 的真浏览器只验到网关日志与单测层（探针只点了「聚焦」）。

## 8. 协议版本号不动的依据

`protocol.ts:37`、`:44` 与 `docs/WORLD-SYNC.md:555–559`（§7.4）：**新增消息型**才是破坏性变更。本单没有新增消息型（仍是 `event.push`），只在既有信封的事件白名单里加成员；旧客户端收到不认识的事件型只是解码失败后忽略（§7 第 4 条）。`WORLD_SYNC_PROTOCOL_VERSION` 仍为 3。

## 9. 偏差（原条款 → 做法 → 理由）

1. **基线漂移**：派单写 `origin/master = fa10734b`，实际 `origin/master = b62a4a1d`，相差 21 个提交；`git diff fa10734b..origin/master --stat -- <写范围文件>` 为空，分支 HEAD 就是 `b62a4a1d`（无合并冲突）。未 rebase、未改基线。
2. **行号**：派单 `agent-catalog.ts:499` → 实际 `:520`；`bus-adapter.ts` 四条在 `:596` / `:607` / `:631` / `:635`（派单只给了 635 附近）；其余所列行号与源码一致。
3. **「同 `unit.chat.open` 的先例」没核实**：它在 `protocol.ts` 里是**上行**白名单成员（`docs/WORLD-SYNC.md:187`），我没找到它作为「多客户端广播」先例的依据；注释与文档只引了能读到的 `camera.overview` 先例（`endpoint.ts` 的 `pushWorldEvent` 遍历全体已注册会话）。
4. **真浏览器证据换了网关形态**：见 §6「没做到的那一截」。
5. **验收第 4 条**按派单正文带 `--maxWorkers=4` 跑；dispatch-spec 里写的是不带参数的 `npx jest`。
6. **比合同多写的用例**：endpoint ⑨′（形状不对不推）、remote-store ⑨′（兼容）、ix-02 一条覆盖四条命令并断言 world 桥接层转给场景端口（合同只要求 `unit.focus` 一条到本地总线）。既有断言没有因此放宽。
7. `remote-store.ts` 合同没要求改，我只更新了两处过时的注释（列举下行白名单的那两行），逻辑零改动。

## 10. 未验证项

- 完整网关进程上的真浏览器一次（§6）。
- 截图的肉眼核对（§6）。
- 一次通过率：待父会话复核。
