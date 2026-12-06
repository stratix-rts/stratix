# task_211_02_01 A/B 界面证据采集报告

- 日期：2026-12-06
- 执行角色：衡镜
- 真实模型：`kimi-code/k3.1-pro`
- 范围：只采集、拼接和核验真实界面证据；未修改产品代码，不作左右胜负或 UI-LENSES 裁决。
- 最终采集结果：**A/B 各 5 场景 × 2 尺寸全部完成，10 张 A 左 B 右拼图已生成。**

## 1. 真实版本与运行环境

- A / 基线：`54a38870c7a2b62d2c337b316be13da9f4ca6cc4`。
- B / 候选：`2e5c517a7460953f0b4466c233eb712f576291de`。
- 最终成功运行：2026-12-06 09:17:13–09:17:41（Asia/Shanghai）；完整事实见 `reports/shots/task-211-02-01/ab/run-metadata.json`。
- Chromium：`/usr/bin/chromium`，`158.0.8127.107 Omarchy`；Playwright 使用 fresh headless browser context。
- Node：`v24.22.1`；Python：`3.14.8`；拼图工具：`/home/hotjp/Work/stratix-docs/scripts/ab-stitch.py`（ImageMagick）。
- 注意：仓库 `package.json` 声明 Node `>=23.11.0 <24`，本机实际为 v24.22.1。这是本次真实环境差异，不声称满足仓库声明的 Node 版本范围。
- A 使用临时 detached worktree；其 `node_modules` 是指向 B worktree 已安装依赖的临时符号链接。指定 A..B  diff 不含依赖、manifest 或 lockfile 改动。

## 2. 隔离数据、端口与进程

| 版本 | Vite | Gateway / world-sync | 旧 StatusSync WS | 独立数据目录（已清理） |
|---|---:|---:|---:|---|
| A | 17681 | 17881 | 17883 | `/tmp/stratix-task-211-02-01-ab-YNNecd/A/data` |
| B | 17682 | 17882 | 17884 | `/tmp/stratix-task-211-02-01-ab-YNNecd/B/data` |

- 两版先后采集，未共享运行中的 service、SQLite、HOME、日志、cache 或 state。`DATA_DIR` 与 `STRATIX_DATA_DIR` 均显式指向对应临时目录，`NOCO_ENABLED=false`。
- A worktree：`/tmp/stratix-task-211-02-01-ab-YNNecd/A-worktree`，结束后已删除；整个 runtime 目录也已删除。
- 最终运行启动的进程及实际停止记录：A Vite PID 3145、A Gateway PID 3086、B Vite PID 3584、B Gateway PID 3525。均由采集器按本次记录的 PID 及后代树回收；Chromium 由 Playwright `browser.close()` 关闭。
- 未读写 owner 或自动驾驶数据库，未重启或停止 owner dev、`stratix-autopilot.service`、`stratix-web-7723.service`，未按进程名扫杀。

## 3. 同数据口径与生产交互路径

- 两版使用同一个 `e2e-tests/demo-flow/fake-claude.mjs` 副本，分别命名为 `claude` 和 `codex`；只替代 CLI 探测末端。PATH 中排除了宿主机其他 agent CLI，避免环境差异进入名册。
- 为真实通过“有可建档 agent 但未勾选时禁止下一步”的现有 Guard，首次 `which claude/codex` 在 empty 截图完成前受临时门控；empty 后放行正在执行的 service 探测。A/B 使用同一机制，没有注入 `detectedAgents`。
- 因为初始没有已安装 agent，首启自动触发器不会自动挂向导；两版都点击生产主屏既有“新建角色”入口，走相同五步建档。空建档为 0 角色。
- empty 后，两版都选择 Claude Code 与 Codex，依次切换到当前 agent 的身份单卡，填写 `衡镜`、`拾薪`，使用默认人设模板并选择 Claude Code 副驾。身份页实际一次只渲染一个 agent，采集器据此补充了真实标签切换。
- B 的 empty → 先去建档 → 五步向导 → TeamPlan → 填目标 → 预览 → 503 流程复用 `reports/shots/task-211-02-01/capture.mjs` 的选择器与生产 UI/client 路径；扩展脚本为 `ab/capture.mjs`，新增 A 分支与 large-roster，不修改原脚本或产品代码。
- large-roster 的前两个角色来自上述生产 UI；随后两版都通过独立 observer 的 world-sync `command.forward` 发送 10 条真实 `character.create`，生成 `角色03` 至 `角色12`。这些仅为 setup；TeamPlan 预览前清空浏览器侧 core 命令观测。

相同名册（名称与 agent 种类）：`衡镜`、`拾薪`、`角色03`、`角色04`、`角色05`、`角色06`、`角色07`、`角色08`、`角色09`、`角色10`、`角色11`、`角色12`。

相同 B 目标：

- preview：`把登录页报错补齐`。
- long-goal：固定 278 码点，脚本断言长度并检查服务返回全文；完整文本保存在 `B/evidence.json`。
- service-failure：`服务失败仍保留目标`。
- large-roster：`大名册下选择最后一位主控并生成真实 TeamPlan`。

## 4. 场景事实与副作用核验

| 场景 | A 真实记录 | B 真实记录 | core dispatch / Mission / CharacterTask |
|---|---|---|---|
| empty | 0 角色，建档后真实角色中心；**基线无 TeamPlan 预览** | 0 角色 TeamPlan 空态 | 0 / 0 / 0 |
| preview | 2 角色的真实角色中心；无目标输入和 TeamPlan | 真实 `POST /api/team-plans` 草稿，主控 `衡镜` | 0 / 0 / 0 |
| long-goal | 同一真实角色中心；基线不能输入 278 码点目标 | 278 码点目标由真实服务返回并投影 | 0 / 0 / 0 |
| service-failure | 同一真实角色中心；未发 TeamPlan 请求，也未向 A 注入 503 | 仅对浏览器请求拦截为真实 client 的 503 响应，目标与主控保留 | 0 / 0 / 0 |
| large-roster | 当前副本 12 角色、12 可用单位；无 TeamPlan | 12 个可选项，选择器可用；选择末位 `角色12` 并生成草稿，草稿 lead 为 `角色12` | 0 / 0 / 0 |

补充事实：

- B large-roster 的 `optionCount=12`、`disabled=false`；实际选中 `character_1796519855394_12`，生成 `team_plan_1796519855717_3`。
- A 的零 core dispatch 断言指对应截图阶段；A 没有 TeamPlan 预览阶段，不能据此声称 A 具备预览零副作用能力。
- 所有场景均从 service 最新快照读取 Mission/CharacterTask 数量；角色 setup 本身不创建 Mission/CharacterTask。
- 原始 PNG 均未修改 DOM、未拼接假 TeamPlan、未注入 A 的目标或错误文案。A 中可见的新手引导与 toast 也是真实产品状态，未为对比而隐藏。

## 5. 文件清单（全部位于 `reports/shots/task-211-02-01/ab/`）

采集与审计文件：

- `capture.mjs`：A/B 五场景生产 UI 驱动、截图与副作用断言。
- `run-ab.mjs`：临时 A worktree、独立服务/数据、fake CLI、采集、拼图与 PID 级清理。
- `commands.sh`：完整复跑、语法检查、单版本采集及拼图入口。
- `run-metadata.json`：本次真实版本、端口、临时路径、完整启动/采集/拼接/停止命令、PID、时间与清理状态。
- `A/evidence.json`、`B/evidence.json`：逐场景结构化观测、目标、名册、plan/lead 与零副作用结果。
- `A-gateway.log`、`A-vite.log`、`B-gateway.log`、`B-vite.log`：最终成功运行的服务日志。

每个场景的 6 个 PNG（A/B 原始图各 2 张，拼图 2 张）：

- empty：`A/empty-1440x900.png`、`A/empty-640x900.png`、`B/empty-1440x900.png`、`B/empty-640x900.png`、`empty-1440x900.png`、`empty-640x900.png`。
- preview：`A/preview-1440x900.png`、`A/preview-640x900.png`、`B/preview-1440x900.png`、`B/preview-640x900.png`、`preview-1440x900.png`、`preview-640x900.png`。
- long-goal：`A/long-goal-1440x900.png`、`A/long-goal-640x900.png`、`B/long-goal-1440x900.png`、`B/long-goal-640x900.png`、`long-goal-1440x900.png`、`long-goal-640x900.png`。
- service-failure：`A/service-failure-1440x900.png`、`A/service-failure-640x900.png`、`B/service-failure-1440x900.png`、`B/service-failure-640x900.png`、`service-failure-1440x900.png`、`service-failure-640x900.png`。
- large-roster：`A/large-roster-1440x900.png`、`A/large-roster-640x900.png`、`B/large-roster-1440x900.png`、`B/large-roster-640x900.png`、`large-roster-1440x900.png`、`large-roster-640x900.png`。

原始图均为精确的 1440×900 或 640×900；拼图由指定 `ab-stitch.py` 生成，分别为 2880×940 或 1280×940（顶部 40px 标注条），A 左 B 右。标注为 `A 54a38870 baseline - no TeamPlan preview` 与 `B 2e5c517a candidate`。采集 worker 已打开全部 10 张拼图核对版本、左右顺序和场景存在性；未作视觉胜负判断。

## 6. 复跑与停止命令

在 B worktree 根目录执行：

```bash
bash reports/shots/task-211-02-01/ab/commands.sh check
bash reports/shots/task-211-02-01/ab/commands.sh all
```

`all` 会自行创建临时 detached A worktree，启动隔离 Gateway/Vite，采集并拼图，然后只停止本次记录的 PID 树并清理临时 worktree/data。每个实际命令及停止记录均落在 `ab/run-metadata.json`；不以 `pkill`、进程名或 owner 端口做清理。

已有隔离服务时，可单独执行：

```bash
bash reports/shots/task-211-02-01/ab/commands.sh capture-a
bash reports/shots/task-211-02-01/ab/commands.sh capture-b
bash reports/shots/task-211-02-01/ab/commands.sh stitch
```

单版本入口要求服务由本次 `run-ab.mjs` 准备，因为采集还依赖其临时 fake-CLI gate；不要对 owner 服务运行这些命令。

## 7. 无法完全对齐的限制

1. A 没有 TeamPlan 功能，preview、long-goal、service-failure、large-roster 只能记录相同建档 setup 后的真实角色中心；不能执行 B 的目标输入、预览、503 或主控生成操作。所有 A 拼图均标注 `no TeamPlan preview`，不是伪造的对应界面。
2. 两版使用独立 fresh 数据库，而非同一 SQLite 文件；名称、agent 种类、目标和操作语义一致，但 core 生成的角色/plan ID 不同，随机外观不承诺逐像素一致。
3. 为满足真实空态 Guard，empty 前暂停 fake CLI 的首次 `which` 发现，empty 后放行；这与 R1 依赖扫描时序的做法不完全相同，但 A/B 完全一致且没有虚构探测状态。
4. B 的 503 是 Playwright 对同一生产 UI/client 请求的显式网络拦截，不是 Gateway 真实崩溃；A 不发起该请求，因此没有对应 503。
5. 截图是 1440×900 / 640×900 视口，`fullPage=false`；长目标和大名册超过首屏的部分需由父会话结合真实交互判断，不能由这些 PNG 推断全部滚动内容。
6. 采集工具前置调试经历 6 次失败，分别涉及空态 Guard、无已安装 agent 时不自动挂向导、A 落点判断及身份单卡切换；均发生在最终成功运行之前。最终运行从全新临时数据完整重采，没有把失败运行的 PNG 混入最终拼图。
7. 本报告只证明采集路径和结构化断言成立，不声称左/右胜出、UI-LENSES 通过或父会话终审通过；真看图裁决归父会话。
