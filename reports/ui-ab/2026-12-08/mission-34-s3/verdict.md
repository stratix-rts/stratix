# mission_34 S3 · 远程模式下「聚焦」不动的根因修复 —— 父会话复核记录

> **状态：通过，允许合并。** 2026-12-08 22:44–22:50。这是传输层的行为改动（world-sync 下行白名单补四条），不是视觉改版：评审依据是契约用例 + 端到端用例 + 真浏览器取证，合并重启后另派发版验收在专用实例上复测。

## 根因与修法（父会话 20:1x 读源码定位，worker 复核一致）

远程模式下 HUD 命令走 `command.forward` 到 service，core 转发同名 WorldEvent，但下行只走 `event.push`，而下行白名单 `PUSHABLE_WORLD_EVENT_TYPES` 只有 `unit.position` / `camera.overview` / `camera.exit-overview` —— `unit.focus`（Agent 面板「聚焦」）、`focus.unit`（事件轨联动）、`camera.center`（小地图跳转）、`camera.shake`（里程碑震动）在 service 侧发出后无人可收，浏览器里的桥（`syncUnitFocus` 等）永远收不到。本地模式正常、远程模式全哑。修法照 `camera.overview` 的先例把四条补进白名单（类型驱动 + 形状校验），协议版本号不动（没有新增消息型），端点 / core / world / hud 零改动。

## 证据

- 门禁（task_1796739545866_18）：写范围 0 违规；typecheck 三向 0；过滤集 13 套 173 条（基线 165，+8 = 新增用例数）；architecture 5 套 31 条；全量 jest 0；`git diff --check` 0。
- 父会话在 rebase 到当前 master（含 #163）的树上复跑：typecheck 三向 exit 0；全量 jest **529 套通过（1 套既有跳过）/ 8602 条通过 / 19 条既有跳过 / 0 失败**（比 #163 后的 8594 多 8 条 = 本单新增用例数）。
- 真浏览器（隔离临时网关 + vite 远程模式，Chromium headless 1440×900）：点第三个单位「查理」的「聚焦」，镜头中心从 (1600, 1200) 移到 (1696, 1296)，到目标距离 135.76 → 0。读数 `reports/ui-ab/agent-focus/focus-probe.json`；父会话看了 `after.png`。
- worker 变异抽检：4 处形状守卫被杀，2 处触发编译报错（类型驱动纪律生效）。
- 多客户端口径：与 `camera.overview` 同等待遇 —— 广播给全体已注册客户端，本期接受；旧客户端收到不认识的事件型只是忽略、不断连（remote-store 用例钉住）。

## 如实说明

- 那次取证里页面有 1 条 `pageerror`：`fx:bake-manifest` 的请求拿回了 HTML（隔离网关没有这个产物）—— 隔离环境的现象，与本单改动无关；记在这里，不当作「零错误」。
- **连带发现（已立 P2 `mission_1796741176592_20`）**：端点对「不改 WorldState 的纯视图命令」要等 5 秒超时才回 `command.ack ok:false`（`endpoint.ts` 文件头「已知边界 ①」）。S3 的端到端用例为此钉住了现状（ack 是 ok:false）。也就是说镜头现在会动，但 5 秒后会收到一条失败回执 —— 界面上露不露出来，由发版验收 ④′ 真机确认。
