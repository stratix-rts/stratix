# 发版验收 R2 · 远程模式「聚焦」真的动镜头 —— 真机实跑报告

- 任务：`mission_1796745850695_4`（收尾验收 `mission_1796733826738_30`「Agent 面板 ④ 聚焦：远程模式下 core 转发的视图指令不下行」）
- 模型标识：`newapi/glm-5.4`
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 时间：开工 `2026-12-08T16:32:06Z`；真机取证 `2026-12-08T16:41:00Z`–`16:41:26Z`（第一遍，合同全流程）、`16:45:11Z`–`16:45:26Z`（补充遍，只补两项事实，见「偏差」3）
- 工作目录：`task-workspaces/task_1796747521416_12/worktree`，分支 `autopilot/release-a722a291-verify-focus-r2`，HEAD `a722a291` = `origin/master`（`git log a722a291..origin/master` 为空，无漂移）
- 被测实例：API `http://127.0.0.1:7724`，网页 `http://127.0.0.1:7723`；未触碰 7523 / 7524 / 53317

## 结论：PASS

先把状态画清楚：修复在运行实例里，远程模式下点「聚焦」镜头真的动，小地图点击也真的动。

| 验证事实 | 结论 |
| --- | --- |
| 1 服务版本 | PASS |
| 2 修复在运行实例里 | PASS |
| 3 ④ 点「聚焦」镜头移动 | PASS |
| 3 ⑤ 小地图点击镜头移动 | PASS |
| 4 「已合并但运行实例没有」的偏差 | 无 |
| 真机未验证 | `focus.unit` / `camera.shake` 的真机表现（只核对了白名单，不在本单判定范围） |

## 1 服务版本

`curl -s http://127.0.0.1:7724/health`（`2026-12-08T16:32:22Z`，节选）：

```json
{"status":"ok","timestamp":1796747542353,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"a722a291312a90dacc93fe8c9f3d067bdc921b21","startedAt":1796741598860,...}
```

- `commit` = `a722a291312a90dacc93fe8c9f3d067bdc921b21`，与要求的 40 位一致。
- `startedAt` = `2026-12-08T14:53:18.860Z`，晚于合并提交 `a722a291` 的提交时间（`2026-12-08T22:51:49+08:00`）约 1.5 分钟 —— 进程是合并之后起的。
- `git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 7fc1bc7c2db0a49b22de189f4ed6279a2cb9b133 HEAD && echo contains-fix` → 输出 `contains-fix`，退出码 0（任务 worktree 上同样输出 `contains-fix`）。

## 2 修复在运行实例里

`grep -n "PUSHABLE_WORLD_EVENT_TYPES" -A8 .../world-sync/protocol.ts | head -14`（主检出；任务 worktree 输出相同）：

```text
311:export const PUSHABLE_WORLD_EVENT_TYPES: readonly PushableWorldEvent['type'][] = [
312-  'unit.position',
313-  'camera.overview',
314-  'camera.exit-overview',
315-  'unit.focus',
316-  'focus.unit',
317-  'camera.center',
318-  'camera.shake',
319-] as const;
```

四条都在。源码在盘上 ≠ 进程在用，所以再补一条运行时证据：我另开的观测连接在点击之后真的收到了下行事件（见 3），这只有在运行中的进程放行这几条类型时才可能发生。

## 3 真机验证（playwright + `/usr/bin/chromium`，headless，1440×900）

### ① 打开页面

- `http://127.0.0.1:7723/` 直接就是主屏（没点「进入」），标题 `Stratix · 指挥台`。
- `document.querySelector('strat-agent-panel') !== null` → `true`；`#battlefield canvas` 存在 → `true`。
- 页面自报远程模式：`window.__STRATIX_REMOTE__` = `"1"`，`window.__STRATIX_WORLD_SYNC_URL__` = `ws://127.0.0.1:7724/ws/world-sync`。

### ② 选单位（另开一条 world-sync 连接，没点画布）

- 连接 `ws://127.0.0.1:7724/ws/world-sync`，发 `{"type":"hello","protocolVersion":3,"clientId":"release-verify-focus"}`，收到 `snapshot`：`seq` 54，`state.selection.unitIds` = `[]`（**还原目标**），`state.units` 18 个且 18 个 `characterId` 非空，`activeInstanceId` = `wsp_sandbox`。
- 选的单位：`筑衡`（`unit_character_1796731600171_1`，`characterId` = `character_1796731600171_1`），场上位置 (2368, 1968)，是离镜头最远的一个。
- 发 `{"type":"command.forward","commandId":"release-verify-focus-1","command":{"type":"unit.select","unitIds":["unit_character_1796731600171_1"],"mode":"set"}}` → `command.ack`：`{"ok":true,"seq":54}`，往返 14ms。
- 页面面板：`mode` = `single`，详情区按钮 `聚焦`（`data-unit` = 该单位），动作按钮依次为 `聚焦 / 派任务 / 上下文：开 / 取消选择`。

### ③④ 点「聚焦」前后的 viewport（`strat-minimap.viewport`，世界坐标）

| 读数 | viewport | 中心 (x, y) |
| --- | --- | --- |
| 点之前 · 第一次（已等 2 秒） | `{x:29.714286, y:1294, width:1440, height:900}` | (749.714286, 1744) |
| 点之前 · 第二次（再隔 1 秒） | `{x:29.714286, y:1294, width:1440, height:900}` | (749.714286, 1744) |
| 点之后（+1016ms） | `{x:1648, y:1500, width:1440, height:900}` | (2368, 1950) |
| 停稳后（+3047ms） | `{x:1648, y:1500, width:1440, height:900}` | (2368, 1950) |

- 点之前两次**逐字段相同**；页内另采的 7 个点前样本（覆盖 1.7 秒）也全部相同。
- 中心移动量：Δx = **+1618.286**，Δy = **+206**（判定线 > 1）→ **动了**。
- 停稳后与点之后**逐字段相同**；点后 ≥ 800ms 的全部样本都与「点之后」相同，最后一个样本在 +9047ms。
- 镜头轨迹（页内每 250ms 采样的中心）：+79ms (749.71, 1744) 未动 → +232ms (762.87, 1745.82) → +566ms (2124.64, 1934.31) → +729ms (2366.48, 1950) → +1016ms (2368, 1950)，此后不再变。
- 落点说明：单位在 (2368, 1968)，镜头中心停在 y = 1950 = 2400 − 900/2 —— 视口贴到世界下边界的钳制值，x 与单位一致。不是偏差。
- 观测连接同期收到：`event.push {"type":"unit.focus","unitId":"unit_character_1796731600171_1"}`。
- 点击方式：playwright 真实指针点击 `strat-agent-panel button[data-action="focus"]`。
- 页面状态条显示「演示模式运行中 · 点击退出 · 导演镜头 ON」；观察窗内（点前 ≥ 3 秒、点后 9 秒）镜头没有被导演自动移动。

### ④′ 点「聚焦」后 7 秒内的提示（只记录，不判）

- `document.body.innerText` 差量（每 250ms 读一次，第一遍）：**无任何变化**。补充遍每 500ms 读一次（窗口内 14 个样本，到 +7447ms）：**无任何变化**。
- `document.querySelectorAll('[role="alert"], [role="status"], [role="log"]')`：2 个 `[status]`，文字为空串和「战场服务已连接画布显示的是实时战场」，窗口内无变化。
- console 含 `ack` / `internal_error` / `超时` / `失败` 的消息原文：**无**（窗口内 console 一共 0 条）。
- 穿透 shadow DOM 补读（见「偏差」2）：toast 栈文字 7 秒内恒为空；role 文字恒为 3 条既有状态（「战场服务已连接 | 画布显示的是实时战场」「服务已连接 | 数据和实时消息都正常 | 重试」「演示模式运行中 | · 点击退出 | 导演镜头 ON | · 点击退出」）；`strat-gateway-banner` / `strat-marquee` / `strat-milestone` / `strat-error-glow` / `strat-mode-strip` 的文字全空、无变化。
- **界面没露出来，但回执确实回来了**（补充遍，只读记录页面自己那条连接）：点击后 +594ms 页面发出 `command.forward`（`commandId` = `cmd-1`，`unit.focus`），+5640ms 收到

  ```json
  {"type":"command.ack","commandId":"cmd-1","ok":false,"seq":null,"error":{"code":"internal_error","message":"命令裁决超时（5000ms 内无落点）：无人接管或未落地","hint":"结果未知：不要重发同一条命令（可能已落地）；真相以后续 snapshot 为准"}}
  ```

  与 `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:38`–`39` 的「已知边界 ①」一致（超时 5000ms 见 `protocol.ts:66`）。界面对这条失败回执零表现。
- 代码对照（只读，供裁决）：`src/app/services/remote-store/remote-store.ts:326` 与 `:339` 把回执交给 `options.onCommandResult`，非测试代码里除定义（`:177`）外没有任何注入点（只有单测 `__tests__/remote-store.test.ts:187` 注入过）—— 运行的界面上失败回执无人消费。要不要在界面上处理，留给父会话。

### ⑤ 小地图点击跳转（`camera.center`）

小地图 canvas 200×120，位于页面 (1223, 763)；点击点 `elementFromPoint` 命中宿主 `strat-minimap`、其内为 `canvas`。

| 点击（canvas 百分比 / px） | 换算世界点 | 点击前中心 | 点击后 viewport | 点击后中心 |
| --- | --- | --- | --- | --- |
| (75%, 25%) / (150, 30) | (2600, 600) | (2368, 1950) | `{x:1760, y:150, width:1440, height:900}` | (2480, 600) |
| (25%, 25%) / (50, 30) | (600, 600) | (2480, 600) | `{x:0, y:150, width:1440, height:900}` | (720, 600) |

- 两次点击各等 1000ms，中心都移动了。x 落在 2480 / 720 是世界左右边界的钳制值（3200 − 720 / 720）。
- 观测连接同期收到：`event.push {"type":"camera.center","x":2600,"y":600}`、`event.push {"type":"camera.center","x":600,"y":600}`。
- 观测连接全程计数：`snapshot` 2、`command.ack` 2、`event.push` 3（`unit.focus` × 1、`camera.center` × 2）。

### ⑥ 还原选择集

- 发 `{"type":"unit.select","unitIds":[],"mode":"set"}` → `command.ack {"ok":true,"seq":55}`。
- 读回：新开一条连接 `hello` → `snapshot` `seq` 56，`selection.unitIds` = `[]`，与点之前**一致**（顺序敏感比较也一致）。连接已关闭。
- 界面确认：之后新开页面，面板为 `empty` /「未选中单位」；补充遍同样还原（`ack ok seq 60`，读回 `seq 62` → `[]`），等 1.5 秒后面板回到 `empty` /「未选中单位」。
- 如实记一笔：第一遍还原后立刻（约 50ms 内）读面板仍是 `single`，那一刻广播快照还没到页面；以 1.5 秒后与新开页面的读数为准。

### pageerror

两遍全程 `pageerror` 均为 **0**。

## 4 偏差（「代码已合并但运行实例没有」）

无。health 的 `commit` 对、白名单里四条都在、点「聚焦」镜头动、小地图点击镜头动。

## 截图

目录 `reports/ui-ab/2026-12-08/release-focus-r2/`，4 张，合计 101,685 字节（≤ 2MB）：

- `minimap-before-focus.png`（202×142，12,530 字节）—— 点「聚焦」前
- `minimap-after-focus.png`（202×142，12,147 字节）—— 点「聚焦」后
- `agent-panel-detail.png`（320×469，64,374 字节）—— Agent 面板详情，含「聚焦」按钮
- `minimap-after-minimap-click.png`（202×142，12,634 字节）—— 小地图第二次点击后（额外一张）

**这几张图没做过视觉判断**：当前模型不支持看图（`read` PNG 返回「Current model does not support images」），请父会话真看图。作为替代，我用像素解码找了近白像素（视野框是纯白描边）的位置：点前 `[22,85]–[94,130]`、点后 `[103,96]–[175,138]`、小地图点击后 `[21,28]–[93,73]`，与上表 viewport 读数按画布 0.05 缩放换算的位置一致。

## 偏差（做法层面，留父会话裁决）

1. **小地图点击点没照合同举例的 (25%, 75%)**。原条款：「点一个偏离中心的点（例如 canvas 的 25% / 75% 位置）」。该点离最近的单位点只有 10.8px（命中半径 8px，`src/hud/components/minimap/minimap.ts:380`–`389`：按下时命中单位会顺手发 `unit.select`），容易把选择集改掉。做法：跳过它，改点 (75%, 25%) 与 (25%, 25%)，离最近单位点 56.6px / 53.2px。两次点击后选择集未变。
2. **④′ 多读了两样合同没写的**。原条款只读 `document.body.innerText` 与 `document.querySelectorAll('[role=…]')`，这两样都读不到 shadow root 里的 toast。做法：加一遍穿透 shadow 的文字读取（剔除 `<style>` 文本）；并给页面自己的 `WebSocket` 包一层只读记录，拿到 `command.ack` 原文 —— 「界面没露出来」只有在失败回执确实到达时才算事实。两者都只观察，不改页面行为。
3. **跑了两遍**。第一遍是合同全流程；第二遍只为补上第 2 条的两样。第一遍结果里有个 `toastDeep` 字段因为我的采样函数写错恒为空，**不作为证据**。
4. **我的取证脚本红过一次**（不是产品问题）：第二遍首跑时我把 `WebSocket` 子类的字段起名叫 `url`（原生只读 getter），页面 `remote-store` 报「建连失败：Cannot set property url of #<WebSocket> which has only a getter」并退避重连，等 12 秒超时。改名为 `__relfUrl` 后通过。副产品：页面在连不上时如实显示「正在连接战场服务 · 还没收到第一份战场快照 —— 画布暂时不代表真实状态」。

## 未验证项

- `focus.unit` / `camera.shake` 只在白名单与 `src/core/runtime.ts:689`、`:737` 的转发分支上核对，真机表现没验（不在本单判定范围）。
- 只验了 1 个单位、1 种分辨率（1440×900）、headless Chromium 软件渲染；真实 GPU、其它分辨率、reduced-motion 降级没验。
- 下行事件是**广播**（`protocol.ts:349` 的口径）：我的 2 次「聚焦」与 2 次小地图点击会让当时在线的其它客户端镜头一起动。镜头位姿不属于 WorldState，这部分没有还原。
- 一次通过率：待父会话复核。
