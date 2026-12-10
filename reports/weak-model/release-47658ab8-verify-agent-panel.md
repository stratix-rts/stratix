# 发版验收 · Agent 面板读数诚实化（mission_1796731602908_4）在新版专用实例真机实跑

- 角色：验潮（openclaw）｜模型标识：`newapi/glm-5.4`｜开工时间：2026-12-08T12:48:25Z（UTC，派单限时 25 分钟内）
- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796734080255_3/worktree`
- 分支：`autopilot/release-47658ab8-verify-agent-panel`｜HEAD / origin/master 开工时均为 `47658ab899d81957db9227c7ca6333fef8c011d1`（master 无漂移）
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 轮数：发版验收 1 轮（PR #155 是 S1 的 R2 返修）｜一次通过率：待父会话复核

## 结论

| 项 | 结论 |
| --- | --- |
| 1 服务版本 | PASS |
| 2 工具面 | PASS |
| 3 Agent 面板读数（1440×900 与 640×1200 各一轮） | PASS，附 1 个观察项（见 3-③） |
| 3-① 「全局地图 → 点进入项目」这一步 | 真机未验证：首屏直接落在主屏，没出现入口，也没有点（见「偏差」a） |
| 4 偏差（代码已合并但运行实例没有） | 无此迹象，PASS |
| 截图目视复核 | 未做：当前模型无视觉能力，只核对了 PNG 文件头尺寸与面板盒尺寸一致 |

## 1 服务版本 — PASS

```
$ curl -s http://127.0.0.1:7724/health        （采样于 2026-12-08T12:49:00Z，HTTP 200）
{"status":"ok","timestamp":1796734140961,"mode":"standalone",
 "services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},
 "commit":"47658ab899d81957db9227c7ca6333fef8c011d1","startedAt":1796734061338, …}
```

`commit` 与 `47658ab899d81957db9227c7ca6333fef8c011d1` 逐字相同；`startedAt` = 2026-12-08T12:47:41Z（派单前约 1 分钟重启）。

```
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor d4706918 HEAD && echo contains-pr155
contains-pr155
d47069185f14564a147f8d2117bdc30616076e70 Merge pull request #155 from stratix-rts/autopilot/mission-34-r2-s1-panel-readouts
```

## 2 工具面 — PASS

```
$ STRATIX_MCP_URL=http://127.0.0.1:7724/mcp python3 /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py status
# MCP: http://127.0.0.1:7724/mcp
可用工具: stratix_world_snapshot, stratix_driver_status, stratix_driver_claim, stratix_task_assign, stratix_task_status,
stratix_task_result, stratix_task_list, stratix_task_wait, stratix_task_cancel, stratix_mission_create, stratix_mission_decompose,
stratix_mission_status, stratix_mission_checkpoint, stratix_mission_confirm, stratix_mission_cancel, stratix_mission_complete,
stratix_chat_send, stratix_mission_ready, stratix_copilot_status, stratix_registry, stratix_session_list, stratix_session_get,
stratix_session_interrupt, stratix_session_resume, stratix_session_fork, stratix_character_create, stratix_character_delete,
stratix_character_edit, stratix_context_get, stratix_context_append, stratix_context_compact
EXIT=0
```

共 31 个工具；`stratix_task_result` / `stratix_driver_claim` / `stratix_mission_ready` 三个名字各命中 1 次。

## 3 Agent 面板读数 — PASS（两个视口各跑完一整轮 ③④⑤＋还原）

脚本在 `/tmp/rela_verify.cjs`（不入库）：playwright 1.58.2、`executablePath: '/usr/bin/chromium'`（Chromium 158.0.8127.107）、`headless: true`、`args: ['--no-sandbox']`；另开一条 Node 23 全局 `WebSocket` 连 `ws://127.0.0.1:7724/ws/world-sync`。实跑窗口 2026-12-08T12:54:23Z – 12:54:39Z。

### ① 进入主屏

| 读数 | 1440×900 | 640×1200 |
| --- | --- | --- |
| `document.querySelector('strat-agent-panel') !== null` | true | true |
| `#battlefield canvas` 存在 | true | true |
| 顶栏 `[data-role="return-atlas"]`（「Stratix / 返回全局」） | 存在 | 存在 |
| 是否点了「进入项目」 | 否（首屏已是主屏） | 否（首屏已是主屏） |

world-sync 首个快照里 `state.activeInstanceId = "wsp_sandbox"`。入口判据成立；「点进入项目」没复现，见「偏差」a。

### ② 怎么选中单位

- 协议版本：`WORLD_SYNC_PROTOCOL_VERSION = 3`（`src/stratix-gateway/api/websocket/world-sync/protocol.ts:48`）。
- `hello{protocolVersion:3, clientId:"release-verify-agent-panel"}` → 收到 `snapshot`，`seq = 25`。
- **还原前读数**：`state.selection.unitIds = []`（原本为空）。
- `state.units` 共 17 个，`characterId` 非空的也是 17 个。挑中的单位：

| 用途 | 单位 | id |
| --- | --- | --- |
| 单选详情 | 拾薪 | `unit_character_1796478825287_2`（characterId `character_1796478825287_2`） |
| 编组 1/3 | 执矩 | `unit_character_1796478825289_3` |
| 编组 2/3 | 观澜 | `unit_character_1796484736671_1` |
| 编组 3/3 | 衡宇 | `unit_character_1796484736672_2` |

### ③ 详情态读数（单选拾薪，`command.ack` 均 `ok: true`）

| 读数 | 1440×900 | 640×1200 |
| --- | --- | --- |
| `[data-role="power"]` | null | null |
| `.facts dt` 文字 | 任务 / 成长 / 队列 | 任务 / 成长 / 队列 |
| `.facts dd` | 无在办任务 ／ 拾薪 · Lv.6 · EXP 2010 ／ 空闲 | 同左 |
| `[data-role="capabilities"]` | 以「未评估 ——」开头（`data-state="unevaluated"`） | 同左 |
| `button[data-action="remove"]` 文字 | 取消选择（1 个） | 取消选择（1 个） |
| 面板全文含「战力」/「移出选择」/「移出编组」 | 否 / 否 / 否 | 否 / 否 / 否 |
| 横向溢出元素数（`scrollWidth > clientWidth`） | **3** | 0 |
| 面板盒（x, y, w, h） | 12, 52, 320, 399 | 0, 117, 640, 382 |
| 页面级横向溢出（`documentElement.scrollWidth > clientWidth`） | false | false |

能力区全文：「未评估 —— 运行时还没有能力评估结果：能力评估器尚未落地，单位档案里没有能力数据」。

**观察项（不判 FAIL，请父会话裁决）**：1440×900 详情态按派单口径数到 3 个溢出元素，全部是任务列表里的 `span.task-summary`（scrollWidth/clientWidth = 315/225、295/183、340/225，`overflow-x: hidden`）。它们是单行省略号截断的长任务标题，样式来自 `src/hud/panels/agent-panel.ts:391`（`overflow: hidden; text-overflow: ellipsis; white-space: nowrap`），该规则由 2026-10-26 的 `cb0398d7` 引入、PR #155 没碰它；表现是省略号，没有内容外溢或横向滚动条。数量随单位的历史任务标题长度变化，换个单位可能不是 3。

### ④ 页面里点「取消选择」（真实链路）

| 读数 | 1440×900 | 640×1200 |
| --- | --- | --- |
| 点击前按钮文字 | 取消选择 | 取消选择 |
| 点击后 `[data-role="summary"]` | 未选中单位 | 未选中单位 |
| 点击后 world-sync 读回的 `selection.unitIds` | `[]` | `[]` |
| 下一条命令的 `ack.seq`（单选后的快照 seq） | 28（27） | 33（32） |

ack.seq 只比单选后的快照多 1，说明期间只发生了页面点击这一拍状态变更：网页 → 7724 的 core 裁决 → 快照回推，我的独立连接读到了同一结果。

### ⑤ 编组态（三个单位 `mode: "set"`，`ack.ok: true`，快照 seq 29 / 34 的选择集与发去的一致）

| 读数 | 1440×900 | 640×1200 |
| --- | --- | --- |
| 摘要 | 已选中 3 个单位 | 已选中 3 个单位 |
| 行 1 | 空闲 执矩 聚焦 取消选择 | 同左 |
| 行 2 | 空闲 观澜 聚焦 取消选择 | 同左 |
| 行 3 | 空闲 衡宇 聚焦 取消选择 | 同左 |
| 任一行含「战力」 | 否 | 否 |
| 每行 `button[data-action="remove"]` 文字 | 取消选择 ×3 | 取消选择 ×3 |
| 面板全文含「移出选择」/「移出编组」 | 否 / 否 | 否 / 否 |
| 横向溢出元素数 | 0 | 0 |

### ⑥ 还原

| 读数 | 1440×900 轮末 | 640×1200 轮末（最终） |
| --- | --- | --- |
| 发回去的 `unitIds` | `[]`（`mode: "set"`） | `[]`（`mode: "set"`） |
| `command.ack` | `ok: true` | `ok: true` |
| 读回 `selection.unitIds` | `[]` | `[]` |

还原前 `[]`，还原后 `[]`，一致。两轮跑完后再读一次：`[]`，`seq = 35`。world-sync 连接已关闭（close code 1005，`wasClean: true`）。

### 全程 pageerror

两个页面 `pageerror` 均为 0 条。console error 只有 1440 那页 1 条 `Failed to load resource: the server responded with a status of 404 (Not Found)`（没抓到资源 URL，不是 pageerror）。

## 4 偏差

**「代码已合并但运行实例没有」：无。** health.commit 相符、PR #155 是 HEAD 的祖先、`[data-role="power"]` 已不在、按钮已是「取消选择」、能力区带原因。

与派单文本对不上的地方（都不是产品缺陷，留给父会话裁决）：

- **a. 首屏不是全局地图。** 派单写「重启后首屏落在全局地图，要点进入项目才到主屏」；真机两个视口打开就是主屏，服务端 `activeInstanceId` 已是 `wsp_sandbox`。我没有去点「返回全局」复现这条路：实例是共享的，同一场里 `release-47658ab8-verify-session-panel` 正在并行验收，切回全局会把它那边的页面一起带走。另外源码里没有字面为「进入项目」的界面文案（只出现在注释里），大厅卡片上的按钮是「进入」（`src/hud/screens/lobby-catalog.ts:61`）；启动时服务端没有活动项目才自动进入（`src/app/services/world-navigation-preferences.ts:120`、`:124`）。
- **b. 步骤顺序。** 派单是 ③ 两个尺寸量完再 ④⑤⑥；我按视口各跑一整轮「③ → ④ → ⑤ → 还原」，共还原两次，覆盖面是派单的超集。
- **c. 截图目录多一层视口子目录。** 见下。
- **d. 截图没做目视复核。** 当前模型看不了图；只核对了 4 个文件的 PNG 头尺寸与读数时的面板盒尺寸一致。
- **e. 并行的兄弟任务共用同一实例。** 每次读面板时都同时记了服务端选择集，始终与我发去的一致，没观察到互相干扰；但它那边收尾时读到的选择集可能曾被我这轮临时改过（已还原成空）。

## 截图（只截面板元素）

```
reports/ui-ab/2026-12-08/release-agent-panel/1440x900/agent-panel-detail.png   320×399  42251 bytes
reports/ui-ab/2026-12-08/release-agent-panel/1440x900/agent-panel-group.png    320×193  16108 bytes
reports/ui-ab/2026-12-08/release-agent-panel/640x1200/agent-panel-detail.png   640×383  58601 bytes
reports/ui-ab/2026-12-08/release-agent-panel/640x1200/agent-panel-group.png    640×193  20941 bytes
```

## 写范围自检

只新增了本报告与上面 4 张截图；源码、测试、文档没动，没 push / 开 PR / merge / rebase / amend，没碰 7523 / 7524 与 53317。验收通过。转圈。
