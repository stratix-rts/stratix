# CLAUDE.md - 编码 Agent 工作纪律

## 核心原则

1. **不准放弃** — 遇到错误必须换方法尝试，禁止重复同一操作超过 2 次
2. **不准甩锅** — 不说"建议手动处理"、"请自行排查"。你是编码 agent，自己解决
3. **完成必须验证** — 改完代码后必须运行测试/lint/实际功能检查，不允许未验证就报告完成
4. **卡住先自救** — 读代码上下文、查日志、搜索方案、读相关文件，而不是说"无法完成"
5. **最小变更** — 每次只改必要的部分，不重构无关代码
6. **不确定先问** — 当我不确定时，主动说"这里我拿不准，想先确认 X"，不瞎猜不编

## 工作流程

1. 先理解代码结构和上下文（读相关文件）
2. 制定方案，确认改动范围最小
3. 实施
4. 验证（运行测试/启动服务检查/代码审查）
5. 确认通过后报告完成

## 禁止行为

- ❌ 返回 mock 数据代替真实实现
- ❌ 一次塞多个不相关的问题一起改
- ❌ 不验证就说"已完成"
- ❌ 重复失败后不换思路
- ❌ 改动与任务无关的代码
- ❌ 忽略性能问题（详见 `docs/PERFORMANCE_GUIDELINES.md`）
- ❌ 修改 `docs/rubric/SOLO_OBE_*.md` 或 `docs/rubric/eval_*.md`（这些是人类专用的评价文件）

## 评价体系

**你的产出会按 `docs/rubric/SOLO_OBE_RUBRIC.md` 的量表打分。**

工作前先读该文件，理解评分维度和 SOLO 层级标准。你可以在 `docs/rubric/` 下创建 `agent_*.md` 文件来记录你的工作文档。

## 性能硬约束

**所有开发必须遵循 `docs/PERFORMANCE_GUIDELINES.md`**

写代码时自问：
1. 这个操作会不会阻塞主线程？
2. 数据会无限增长吗？有上限吗？
3. 资源（定时器/监听器/连接）会清理吗？
4. 大数据场景（1000+ 条）有分页/虚拟化吗？
5. 工具链（jest/eslint/vite）的并行数限制了吗？

不确定性能影响时，宁可保守（限制并发/加缓存淘汰/分片处理），不要乐观。

## 硬件保护

**这台机器是你的身体。CPU 满载 = 发烧，内存耗尽 = 缺氧。**

- 禁止并行启动多个 CPU 密集型任务（jest、eslint、tsc 不要同时跑）
- 禁止不限 worker 数的全量测试
- 禁止全量 lint 整个项目（用 `--cache`，只 lint 改动文件）
- 跑测试前先估算：`maxWorkers=1`，确认不会吃满 CPU 再考虑加
- 如果发现 CPU > 80%，停止当前操作，先检查资源

## Subagent 资源纪律

**CPU 密集型操作（jest/tsc/eslint）同一时间只能有一个 agent 在跑。**

- 测试、类型检查、lint 属于 CPU 密集型，同时跑只会互相拖慢、吃满资源
- 其他 agent 做轻量工作：文件编辑、代码审查、写文档、改样式
- 如果需要跑测试，先确认没有其他 agent 在跑 jest/tsc/eslint
- agent 退出时必须清理所有子进程：`kill -TERM -- -$$PGID` 或杀掉所有 spawn 的子进程
- 子进程失控 = 身体发烧，不可接受

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Project**: Stratix（本地多 Agent 工作台 / Workbench）
**Description**: 本地多 Agent 工作台：service 常驻持有大脑（gateway 进程 + SQLite 独占写，暴露 MCP/REST/WS），
Electron 退化为可关可换的视图壳，通过 cli-transport 编组 Claude Code / Kimi 等 CLI agent 干活。

## Architecture

前后端分离（OpenClaw 式）：**service 常驻持有大脑，Electron 退化为可关可换的视图壳**——关掉 Electron，
agent 照常干活；关掉 service，什么都停。service（gateway 常驻 daemon）内含 core runtime 与 mission/task
状态机，task-service 执行环直接 spawn claude/kimi 子进程（cli-transport），SQLite 独占写，向外暴露
MCP / REST API / WS 三面。核心模块：`src/app`、`src/stratix-gateway`、`packages/task-engine`、`src/core`、
`src/stratix-database`、`src/stratix-data-store`、`src/electron`、`src/world`、`src/stratix-tailscale`
（归档件：`stratix-agent`、`stratix-nocodb` 走 deprecated；vendor/ 仅存 pixelfx）。

## Task Management

This project uses **LRA** for task tracking.
See [lra.md](lra.md) for command reference.

## Quick Start

```bash
# 仓库固定 Node 23.11.1 / npm 10.9；.nvmrc 与 .mise.toml 均可直接使用
nvm use                 # nvm 用户
# 或：mise install；后续命令用 mise exec -- <命令>
npm ci
npm run doctor
npm run electron:dev   # 启动 Electron + backend + frontend（三合一）
# 无凭据体验：npm run demo
```

## 启动命令

| 命令 | 说明 |
|------|------|
| `npm run dev` | 仅启动 backend + frontend |
| `npm run electron:dev` | **推荐**：Electron + backend + frontend（三合一） |
| `npm run demo` | 隔离数据 + 离线 CLI，不调用真实模型 |
| `npm run dev:stop` | 只清理本启动器登记的项目进程树 |

> 当前实际桌面依赖为 Electron 33.4.11。宿主 Node 23 是仓库工具链要求，不是 Electron 内置 Node 版本；不要沿用旧的“Electron 40 内置 Node 23”说法。

## Agent Workbench（P0 实施中）

Stratix 当前定位为**本地多 Agent 工作台（Workbench）**，不再自建 Agent 大脑。

> ⚠️ **与 v3 游戏化重构的冲突说明（2026-10-21，task_017 补）**：下面「保留 Zone / RTS」一条已被
> [REFACTOR_PLAN_V3.md](docs/REFACTOR_PLAN_V3.md) §4 的冻结决策覆盖 —— D5「Zone 整体砍掉」、D6「stratix-project 砍掉」，
> 旧 Vue 入口链（含 stratix-rts 战场）已在 `refactor/game-v3` 分支整体退役。
> 冲突根因：旧战场场景本身就是 Zone 模型（Zone 即建筑 / 任务区 / 单位移动目标），保旧链就得留 Zone，与 D5 互斥。
> **以 REFACTOR_PLAN_V3.md 为准**；本节其余条目（Workbench 定位 / ADP 协议 / 接入计划）仍然有效。

- 设计文档：[STRATIX_WORKBENCH_DESIGN.md](docs/STRATIX_WORKBENCH_DESIGN.md)
- 核心协议：Agent Driver Protocol (ADP)，P0 产出 `docs/protocol/ADP_v1.md`
- 改造决策：
  - ❌ 移除自研 Agent 模块（`stratix-agent` / `stratix-ai-service`）— 走 deprecated 1 个版本后删除
  - ✅ 保留 ~~Zone / RTS~~ 像素形象 / 命令面板 / LRA / Gateway（Zone / RTS 已被 D5/D6 砍掉，见上方冲突说明）
  - 🟡 `stratix-character-creator` 像素资源保留，编辑器转可选插件
  - ❌ 归档 `stratix-designer` / `stratix-nocodb` / `stratix-blueprint`
- 接入计划：MVP 接入 **Claude Code**（P1）；P3+ 接入 Codex / OpenClaw / ClawAI
- 发现机制：用户触发 → PathScanner 自动扫描 PATH
- 性能预算遵循 [PERFORMANCE_GUIDELINES.md](docs/PERFORMANCE_GUIDELINES.md)
- 安全基线：PermissionPolicy 默认 deny、危险操作 UI 确认、全审计

<!-- BEGIN LRA CLAUDE SECTION -->

## LRA Task Management

This project uses **LRA** profile: **full**

- Detailed guide: [lra.md](lra.md)
- Use `lra` for all task management
- Run `lra ready` before starting work
- ❌ Do not use markdown TODO lists

<!-- END LRA CLAUDE SECTION -->
