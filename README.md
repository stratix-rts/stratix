<div align="center">

# ⬡ Stratix 星策

### 一人成军，万智听命

**一个本地服务，统一指挥你设备上的所有编码 Agent**

*One local service to command all your coding agents*

[![GitHub Stars](https://img.shields.io/github/stars/stratix-rts/stratix?style=social)](https://github.com/stratix-rts/stratix)
[![Discord](https://img.shields.io/badge/Discord-加入社区-5865F2?logo=discord)](https://discord.gg/3NysCNbe)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[在线演示](https://stratix-rts.github.io/homepage/) · [开发文档](https://github.com/stratix-rts/stratix/blob/master/DEV.md) · [反馈建议](https://github.com/stratix-rts/stratix/issues)

</div>

---

## 📈 工程现状（2026-12-18 复算 @ 98e53a21）

- **3084+ 提交**，近 48 小时 341 提交——由内置多 Agent 管线派单完成
- **946 个测试套件 / 14,416+ 个测试用例**，CI（Linux · node 24）全绿零失败
- **多通道编码 Agent**：claude-code / dsh / minimax / kimi（正式支持）· openclaw / codex（实验性）
- **MIT 开源 · 本地优先**：bwrap 沙箱、cgroup 进程治理、交付门禁

> 以上数据为 2026-12-18 快照（master 98e53a21）；对外引用前请以最新 master 复算。

## 🎯 这是什么？

Stratix 星策是一个跑在本地的**多 Agent 统一编排服务**：把设备上所有编码 Agent 接进同一张网，由一个指挥官 Agent 替你调度。

如果你用过 OpenClaw 或类似的 Agent 框架，你一定经历过这样的场景：

> 开了 10 个 Agent，却不知道谁在干活、谁在摸鱼。切换窗口找消息，比写代码还累。

> AI 一分钟出结果，你却花十分钟在配置、调度、整理。本该释放生产力，反而成了打杂工。

> 每次新建 Agent 都要手动配置 Skills、记忆、模型参数。复制粘贴？那是在浪费生命。

**把散落全机的 Agent 编成一支部队。**你指定一个指挥官 Agent，只对它下达目标：它拆解任务、按角色派单，各 Agent 认领执行（LRA 锁防抢单）、在隔离的 git worktree 里跑活、过交付门禁验收回收。RTS 指挥台让你实时看到这支军团的一举一动。

---

## ✨ 核心特性

### 🌐 统一接入：一个服务管住全部

Stratix 是跑在你机器上的常驻服务：claude-code、OpenClaw、Codex、Kimi、MiniMax、DSH 等编码 Agent 全部接进同一个网关——统一状态、统一指令、统一历史。

| 通道 | 分级 | 说明 |
|------|------|------|
| claude-code | ✅ 正式支持 | Anthropic 官方 CLI |
| dsh | ✅ 正式支持 | DeepSeek Harness |
| minimax | ✅ 正式支持 | MiniMax Agent |
| kimi | ✅ 正式支持 | Kimi Code CLI |
| openclaw | 🧪 实验性 | OpenClaw 实例（本地 / 远程 / 云端），适配器生产使用中、稳定性观察 |
| codex | 🧪 实验性 | OpenAI Codex CLI，待更多生产实证 |

> 分级随版本演进；接入方式详见 docs/AGENT-MATRIX.md。更多方言接入中。

### 🧭 指挥官编排：一个 Agent 指挥所有 Agent

你不再逐个盯窗口——指定一个**指挥官 Agent**，只对它下达目标：

- **任务拆解与派单**：目标 → mission → 角色分工，指挥官自动分发
- **认领锁（LRA）**：Agent 认领任务，防抢单、防重复执行
- **worktree 隔离**：每个 Agent 在独立 git worktree 里干活，互不踩踏
- **验收回收**：交付门禁把关，结果汇总回指挥台

### 🎮 RTS 游戏化界面

不再面对枯燥的命令行和分散的窗口。

```
传统方式：                         Stratix 方式：
┌─────────────────┐               ┌─────────────────────────────┐
│ Terminal 1      │               │    ⬡ 星策指挥中心           │
│ Terminal 2      │    ────►      │  ┌───┐ ┌───┐ ┌───┐        │
│ Terminal 3      │               │  │⚡ │ │✦ │ │◈ │        │
│ VSCode          │               │  └───┘ └───┘ └───┘        │
│ Browser Tab 1   │               │  [框选] [编队] [下达指令]   │
│ Browser Tab 2   │               └─────────────────────────────┘
└─────────────────┘               
```

- **可视化地图**：所有 Agent 一览无余，状态实时同步
- **框选编队**：单击、框选、Ctrl+数字编队，批量操作
- **实时状态**：谁在执行、谁在待命、执行进度，一目了然

### 🦸 英雄设计器

告别手写 JSON 配置文件。

通过可视化界面配置 Agent 的：
- **Soul**：角色定位、系统提示词
- **记忆系统**：短期/长期记忆配置
- **技能树**：可调用的工具和 API
- **模型参数**：Temperature、Max Tokens 等

一键导出配置，或从模板库快速导入专业 Agent（开发战士、文案刺客、数据法师...）。

### 🌐 星策网关

统一的中间件层，连接一切。

```
┌─────────────────────────────────────────────────┐
│                  前端层                          │
│   ┌─────────────┐    ┌─────────────┐           │
│   │  RTS 界面   │    │ 英雄设计器  │           │
│   │  (Phaser 3) │    │  (Vue 3)    │           │
│   └─────────────┘    └─────────────┘           │
└─────────────────────────────────────────────────┘
                      ↓ WebSocket
┌─────────────────────────────────────────────────┐
│              星策网关 (中间件层)                 │
│   · 指令转换与路由                               │
│   · 状态同步与广播                               │
│   · 多实例管理                                   │
└─────────────────────────────────────────────────┘
                      ↓
┌─────────────────────────────────────────────────┐
│                  Agent 层                        │
│   ┌─────────┐  ┌─────────┐  ┌─────────┐        │
│   │OpenClaw │  │OpenClaw │  │OpenClaw │        │
│   │ (本地)  │  │ (远程)  │  │ (云端)  │        │
│   └─────────┘  └─────────┘  └─────────┘        │
└─────────────────────────────────────────────────┘
```

**特性：**
- 支持 claude-code / openclaw / codex / kimi / minimax / dsh 等多通道，本地 / 远程 / 云端实例任意混合（见「统一接入」通道表）
- WebSocket 实时双向通信
- 指令队列管理，支持优先级

### ⚡ 50ms 指令响应

基于 WebSocket 的实时通信，从点击到 Agent 执行，延迟控制在 50ms 以内。

---

## 🏗️ 架构拓扑（前后端分离 · OpenClaw 式）

> **真相源**：[docs/SERVICE-SPLIT-PLAN.md](docs/SERVICE-SPLIT-PLAN.md)（目标拓扑 + 迁移期双模式）
> ｜[docs/WORLD-SYNC.md](docs/WORLD-SYNC.md)（视图侧 WS 协议）
> ｜[docs/MCP-SPEC.md](docs/MCP-SPEC.md)（工具面规范）

一句话：**service 常驻持有大脑，Electron 退化为可关可换的视图壳。**
关掉 Electron，agent 照常干活；关掉 service，什么都停。

### 新拓扑（现行）

```
                    ┌────────────────────────────────────────┐
                    │  Service（gateway 进程，常驻 daemon）    │
                    │  core runtime ── mission/task 状态机    │
                    │  task-service（执行环，直接 spawn CLI）   │
                    │       │                                 │
                    │       ▼                                 │
                    │  cli-transport ──► claude / kimi 子进程 │
                    │  SQLite（独占写）                        │
                    │  ┌──────────┬──────────┬──────────┐     │
                    │  │ MCP      │ REST API │ WS       │     │
                    └──┴────▲─────┴────▲─────┴────▲─────┴─────┘
                           │stdio      │HTTP      │WS (world-sync)
        ┌──────────────────┘           │          └───────────────┐
        ▼                              ▼                          ▼
  外部 MCP client               浏览器/API client          Electron 壳（可选）
  （Claude Code 等）                                        hud/world 纯视图
```

- **三外面**：MCP（stdio + HTTP）给 agent 派单与探查；REST API 给脚本 / 外部 client 读写；WS（world-sync）给视图壳订阅状态、发命令。
- **Electron 是可选的**：它只订阅全量快照 + 发 `HudCommand`，不含真相、不 spawn CLI、不写库。
- **真相唯一**：WorldState 的唯一真相源是 service 进程的 core store（`src/stratix-gateway/service/`）。

### 旧拓扑（改造前 · 已退役）

```
┌──────────────────────── Electron 进程 ────────────────────────┐
│  ┌──────────────────────────────┐                             │
│  │  渲染进程 = 组合根            │                             │
│  │  core runtime（世界态住在渲染里）│                             │
│  │  task-service                 │                             │
│  └───────────┬──────────────────┘                             │
│              │ IPC（chat:run / chat:abort）                   │
│  ┌───────────▼──────────────────┐                             │
│  │  Electron main               │                             │
│  │  CLI spawn（唯一 spawn 点）    │                             │
│  │  SQLite 写（多进程开同一文件） │                             │
│  └──────────────────────────────┘                             │
└───────────────────────────────────────────────────────────────┘
        ▲ 关掉窗口 = 大脑停机（agent 一起死）
        │
   gateway /mcp（挂在空 store 上 → units 恒为 0，看不见战场）
```

旧路径的四处要害：大脑住在渲染进程、spawn 点在 Electron main、SQLite 多进程共写、MCP 与战场不同进程。

### 前后对比

| 维度 | 旧拓扑 | 新拓扑 |
|------|--------|--------|
| 大脑（core runtime） | 渲染进程 | **service 常驻进程** |
| 关掉 Electron | agent 一起停机 | **只丢视图，agent 照跑** |
| CLI spawn 点 | Electron main（经 IPC 中转） | **service 直接 spawn** |
| 存储 | 多进程开同一个 SQLite | **service 独占写，其余经 API 读** |
| MCP 能否见战场 | 看不见（units 恒为 0） | **同进程真态** |
| 视图数据源 | 进程内直连 core store | **WS world-sync 全量快照** |
| 客户端数量 | 一个 Electron | **多客户端（MCP / REST / WS / 多个壳）** |

迁移期开关（远程模式 `STRATIX_REMOTE=1` / 本地回退不设）与「何时禁」见
[docs/SERVICE-SPLIT-PLAN.md §8](docs/SERVICE-SPLIT-PLAN.md#8-收尾节迁移期双模式)。

---

## 🖥️ Stratix World（官方桌面客户端）

Stratix World 是 Stratix 服务端的**官方桌面客户端之一**：把 RTS 指挥台装进 Electron 壳，双击即用。服务端与客户端解耦——你可以用 World，也可以用浏览器，或任何自建前端，连的都是同一个服务。

> World 仓库开发中，暂未公开；首个可运行版发布后补链接。

## 🚀 快速开始

### 无密钥演示（推荐先跑这个）

要求 **Node.js 23.11+（23.x）和 npm 10.9+**。仓库提供 `.nvmrc` 与 `.mise.toml`：

```bash
git clone https://github.com/stratix-rts/stratix.git
cd stratix

nvm use          # 或者：mise install && mise exec -- npm ci
npm ci
npm run doctor
npm run demo
```

`npm run demo` 启动 Electron、前端和后端，但只运行仓库内的离线演示 CLI。它使用独立数据目录，不读取 API Key，也不会调用真实模型。若使用 mise，请将后续 `npm` 命令写成 `mise exec -- npm …`。

### 启动真实 Agent

安装并登录你已有的 Agent CLI（例如 `claude`），然后运行：

```bash
npm run electron:dev   # Electron + 前端 + 后端
# 或仅浏览器开发：npm run dev，访问 http://127.0.0.1:7523/
```

启动器会等待服务就绪，退出时只清理自己启动的进程。端口被占用时会明确报错，不会误杀其他项目。常用端口：前端 **7523**、后端/World Sync **7524**、状态 WebSocket **7525**、Electron CDP **9222**。

### Docker

```bash
docker compose up --build
# 打开 http://127.0.0.1:7524/，健康检查为 /health
# 停止：docker compose down
```

Docker 使用同一份 lockfile 构建，数据保存在 `stratix-data` volume。它运行浏览器版；Electron 桌面壳请使用上面的源码方式。构建镜像不要求本机安装 Node，但需要可访问的 Docker daemon。

完整开发、数据目录、可选模板和故障排查见 [DEV.md](DEV.md)，贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 🧭 v3.3 现状速览（多副本 / 资产管线 / 画布交互 落地后的用法差异）

> 上文讲的是**产品形态**；这一节讲**这一轮实际落地后，怎么用、怎么验**。
> 口径来源：[docs/DESIGN-project-map.md](docs/DESIGN-project-map.md)（多副本）·
> [docs/DESIGN-asset-pipelines.md](docs/DESIGN-asset-pipelines.md)（资产管线）·
> [docs/DESIGN-canvas-interactions.md](docs/DESIGN-canvas-interactions.md)（画布交互）·
> [docs/ARCH-LAWS-STATIC-SCAN.md](docs/ARCH-LAWS-STATIC-SCAN.md)（架构铁律静态扫描）。

### 1. 多副本：项目 = 副本实例（instance）

- **副本的契约面在 `.stratix/`**（`project.json` + `roster/` + `config/stratix.json`）；
  养成数据在落库层，**按副本维度隔离**。
- **落库隔离口径**（唯一事实源：`src/app/services/persistence/instance-scope.ts`）：
  六张表各带 `instance_id` 列（可空）；**旧行 `IS NULL` 记在默认沙盒**（`wsp_sandbox`），
  查询按 `COALESCE(instance_id, 'wsp_sandbox')` 命中 —— **落库不改写存量行**。
- **进一个副本的三步**：新副本要先**物化 roster**（契约 → 运行层的单向 reconcile）；
  存量要迁进某个副本得**带预览、可撤销**；副本内的角色 id 由 `role_id` 列派生，
  **沙盒老行 id 一律不改**。
- **容量上限**（跨副本总量，防无界增长）：每副本 64 角色 / 全局 512 角色；
  `session_events` 每副本每会话 512、每副本总 4096，超出**滚动归档**到 `history/`。
- **怎么验**：`node e2e-tests/m1-instance-switch.e2e.mjs`（切副本零残留、切回数据还在）·
  `node e2e-tests/m2-end-to-end.e2e.mjs`（双副本隔离 + 容量上限 + 回滚矩阵 + 归属迁移闭环）。

### 2. 资产管线：两条管线各自闭环，失败静默降级

- **战场特效（pixelfx，已 vendor 进仓）**：dev 期走**代码路由**动态渲染；
  release 期**构建期烘焙** sheet（含调色板变体与 seed 变体），运行时**只读整图**。
  烘焙 `npm run fx:bake`，校验产物 `npm run fx:bake:verify`。
- **角色立绘（CharacterComposer）**：导入 / 换肤时烘**一张整精灵图**，存**用户本地缓存**
  （不进仓库、不进 `.stratix`）；缓存键 = **agent 标识 + 皮肤 + Composer 版本号**
  （Composer 升级 ⇒ 版本变 ⇒ 旧图自动失效重烘）。
- **两条纪律**：① **烘焙失败静默降级** —— 回落运行时直合成，失败只进内部日志，
  **不弹错、不阻塞**（用户永远看到可用结果）；② **双路由像素一致性** ——
  代码路由现算帧 vs 烘焙帧逐像素 diff，漂移当场报警。
- **铁则**：特效管线与角色管线**禁止互卷**（互不 import，参数面互不借用）。

### 3. 画布交互：单击 / 双击 / 右键 / ESC 的既定口径

| 操作 | 行为 |
|---|---|
| 单击单位 | **选中**（选中是右击移动 / 键盘操作的锚） |
| 双击单位 | 打开该 agent 的**单独聊天框** |
| 右击空地 | **移动**已选单位（上行 `unit.move` → 下行 `event.push(unit.position)`，补间不是瞬移） |
| 一次键击归谁 | 优先级链：**仪式在演 → 输入焦点在输入框 → 画布手势**；ESC 在无输入焦点时 = 镜头归位 |
| 减少动效 | `prefers-reduced-motion` ⇒ 不播代码路由特效 |

- 事件矩阵与冲突对见 [docs/DESIGN-canvas-interactions.md](docs/DESIGN-canvas-interactions.md)；
  回归由**交互矩阵套件**兜底（core / hud / world 三层各一份）。
- **新建角色入口（三处 + 一条捷径，同一条路）**：战场空态「新建角色」/ 顶栏「＋角色」/ ⌘K
  **一律无条件挂向导**（不再要求先探到 agent —— 能不能建由向导内部判定，入口只负责打开面板）；
  角色中心另有**常驻入口**（0 角色空态 CTA「＋ 新建角色」+ 子屏顶栏常驻钮，任何角色数都在），
  接的是同一条路；人设步不想答问卷 ⇒ 点「用默认模板」一步跳过（空人设 = 建档时套默认模板）。
  口径详见 [docs/DESIGN-character-creation.md](docs/DESIGN-character-creation.md)。
- **怎么验**：`node e2e-tests/qa-full-flow.e2e.mjs`（冷启动 → 进副本 → 选中/移动 →
  派单 → 切副本 → 回大厅）·
  `node e2e-tests/character-creation-flow.e2e.mjs`（新建角色 V1/V3/V8 真浏览器回归）。

### 4. QA 轮的命令速查

| 命令 | 作用 |
|---|---|
| `npm run arch:scan` | 架构铁律静态扫描（5 条铁律）；`--strict` = 豁免也不放过 |
| `npm run dead:scan` | 死代码扫描 |
| `npm run test:arch` | 铁律扫描 + 豁免账本的棘轮测试（账实必须一致） |
| `npm run fx:bake` / `npm run fx:bake:verify` | 发布期特效烘焙 / 产物校验 |
| `node e2e-tests/probes/probe.mjs` | 走查探针：连接探测 + 世界状态快照 |
| `node e2e-tests/qa-full-flow.e2e.mjs` | 全流程验收（QA-01） |

> 走查 / 验收脚本的清单与端口纪律见 [e2e-tests/README.md](e2e-tests/README.md)；
> 截图留痕的命名规范见 [reports/README.md](reports/README.md)。

## 🎬 使用场景

### 场景一：个人开发者「一人成军」

你是独立开发者，需要：
- 🤖 开发 Agent：帮你写代码、Review PR
- ✍️ 文案 Agent：写文档、回复邮件
- 📊 数据 Agent：分析日志、生成报告

**传统方式**：开 3 个终端，来回切换，手动分配任务。

**Stratix 方式**：打开指挥中心，框选 3 个 Agent，一键下发「开发新功能」指令。坐等结果。

### 场景二：小团队协作

团队 5 人，需要管理 20+ 个 Agent：

**传统方式**：每个人各自管理自己的 Agent，信息孤岛，难以协调。

**Stratix 方式**：统一的指挥中心，团队共享视野。谁在忙、谁空闲、任务队列如何，全员可见。

### 场景三：企业级 Agent 集群

需要管理 100+ 个 Agent，分布在不同服务器：

**传统方式**：写脚本批量管理，排查问题靠日志搜索。

**Stratix 方式**：星策网关统一接入，实时状态监控，异常自动告警。

---

## 🛠️ 技术栈

| 层级 | 技术 |
|------|------|
| **前端 - RTS 界面** | Phaser 3, TypeScript |
| **前端 - 英雄设计器** | Vue 3, Vite, TailwindCSS |
| **中间件 - 网关** | Node.js, WebSocket, Express |
| **Agent 框架** | OpenClaw (兼容) |
| **数据库** | SQLite (本地) / PostgreSQL (集群) |

---

## 📊 性能指标

| 指标 | 数值 |
|------|------|
| 指令响应延迟 | < 50ms |
| 单网关支持 Agent 数 | 100+ |
| WebSocket 并发连接 | 1000+ |
| 前端首屏加载 | < 1.5s |

---

## 🗺️ 路线图

### MVP（当前）
- [x] 基础 RTS 界面
- [x] OpenClaw 对接
- [x] 英雄设计器（基础版）
- [x] 星策网关

### v1.0
- [ ] Agent 模板市场
- [ ] 任务编排（DAG 工作流）
- [ ] 多人协作（实时同步）
- [ ] 移动端适配

### v2.0
- [ ] AI 自动编排（AI 指挥 AI）
- [ ] 插件系统
- [ ] 企业版（SSO、RBAC）

---

## 🪞 自指开发：这个仓库在开发自己

Stratix 的日常开发由它自己的多 Agent 管线完成：mission 派单 → 角色认领（LRA 锁）→ worktree 隔离 → 交付门禁 → owner 复验。你看到的每笔合并提交，都是这条管线的运行现场：

- 合并提交自带**动机 / 事故号 / 验证声明**，全程可审计
- 每起真机事故都固化为**回归测试钉子**（认领锁、副本公平分配、熔断等待位……）
- 外部 patch 收编实录：[#201](https://github.com/stratix-rts/stratix/issues/201) macOS 平台门控（约 24 小时收编）、[#208](https://github.com/stratix-rts/stratix/issues/208) Linux 平台门控（约 90 分钟收编）——patch 原样采纳，Linux 全量 0 失败

## 🤝 参与贡献

我们欢迎所有形式的贡献！

**适合新手的 Issue：**
- [ ] 完善文档、修正错别字
- [ ] 添加单元测试
- [ ] 优化 UI 细节

**进阶贡献：**
- [ ] 新增 Agent 模板
- [ ] 实现新的 RTS 操作（如巡逻、守护）
- [ ] 性能优化

**如何开始：**
1. Fork 本仓库
2. 创建特性分支：`git checkout -b feature/amazing-feature`
3. 提交更改：`git commit -m 'Add amazing feature'`
4. 推送分支：`git push origin feature/amazing-feature`
5. 提交 Pull Request

---

## 💬 社区

- **Discord**: [https://discord.gg/3NysCNbe](https://discord.gg/3NysCNbe) - 即时讨论、问题解答
- **GitHub Issues**: 功能建议、Bug 报告
- **Twitter**: [@stratix_ai](https://twitter.com/stratix_ai) - 最新动态

---

## 📄 许可证

[MIT License](LICENSE) - 自由使用、修改、分发。

---

> Claude Code、Codex、Kimi、MiniMax、OpenClaw 等为各自所有者的商标，本项目与其无隶属关系。

## 🙏 致谢

- [OpenClaw](https://github.com/openclaw) - 强大的 Agent 框架
- [Phaser](https://phaser.io/) - 优秀的游戏引擎
- 所有贡献者和早期用户

---

<div align="center">

**如果你觉得这个项目有用，请给一个 ⭐ Star！**

Made with ⚡ for AI Commanders

</div>
