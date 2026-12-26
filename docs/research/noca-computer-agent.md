# NOCA（NVIDIA Open Computer Agent）调研

> 调研：寻迹，2026-12-26。触发：owner 12:52「大的来了，调研一下这个」。
> 参考检出：`~/Work/reference/noca`（shallow，master 2026-12-26）。

## 元信息

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/NVIDIA/NOCA |
| 定位 | **研究者向 computer-use agent 实验工具箱**：在隔离目标机上跑桌面/浏览器/终端任务，可换模型、审工具、录动作、查结局 |
| 许可 | Apache-2.0（可商用引用） |
| 规模 | 13.0k star；Python（agent）+ Go（CLI）；创建 2026-07-21，活跃（当日有 push） |
| 论文 | arXiv 2612.29645；NVIDIA AI-security blog「five controls」 |
| 组件 | CLI（Go，VM/沙箱供给+模型路由+监控）、agent（Python 3.12+/Pydantic AI）、VM services（computer/browser/terminal controller，Win/Linux）、OpenShell（NVIDIA 沙箱，Docker，文件系统/网络运行时控制） |
| 基准 | OSWorld 1.0 **88.1%**（Claude Opus 5.5，360 任务全成功率）；OSWorld 2.1 44.4%(83.0% 部分分)；WebArena-Verified 76.4% |

## 架构拆解

```
操作者 ── CLI(Go) ──┬─ 供给目标 VM（Multipass 本地 / BYOVM 走 SSH；Win/Linux）
                    ├─ 起 OpenShell 沙箱（Docker；agent 跑在里面）
                    ├─ 模型路由：provider 凭据留在宿主，不进沙箱
                    └─ 监控/日志/审批交互/输入请求
目标 VM ── HTTPS services：computer_controller（屏/鼠/键）、browser、terminal
agent ── plan → act(profile 选工具面) → verify(assessor 逐条核验需求)
```

- **Plan/Act/Verify**：planner 出**带类型的计划**；executor 三 profile（computer/browser/terminal）各配各的模型；assessor 对照原始请求逐条需求核验证据后才判 `succeeded`。
- **状态与恢复**：任务全量落 SQLite（state_dir）；pause/stop/resume/崩溃后恢复；**结局未知的动作先 reconcile 再决定，不盲重**。
- **审批面**：一切可能改目标机的动作默认停等审批；信息不足时**停机提问**（跟我们给 worker 立的「提问后禁静默」纪律同向）。
- **Skills**：`SKILL.md` 文件夹（描述+指令）——与我们技能库**同构**，业界收敛。
- **并发模型**：每目标（沙箱/VM）**单任务车道**，并行=多目标——与 Stratix WIP 守恒/车道模型同构。
- **模型接入**：每角色独立配 OpenAI 兼容端点，不绑权重——与我们「主路 newapi+跨通道兜底」纪律同构。
- **扩展**：MCP 工具接入；`3p_agents/codex` 有第三方 agent 适配先例（harness 不绑单一 agent）；Lite mode 可无模型直驱目标（脚本化 GUI 操作）。
- **依赖**：Docker（沙箱）+ Multipass 或 SSH 目标机；全本地，无云强制。

## 与 Stratix 的关系判定

**错位，不是正面竞品**（内部记录口径，对外物料不提）：

| 维度 | Stratix | NOCA |
|---|---|---|
| 核心域 | 单机编排 **CLI 编码 agent**：编组任务/交付门禁/worktree 隔离/发版 | 隔离机上的 **GUI computer-use**：桌面/浏览器/终端操作研究 |
| 隔离单位 | git worktree + 写面门禁 | VM + OpenShell 沙箱 + 工具审批 |
| 产品形态 | 编排服务+看板+MCP | 研究工具箱+CLI（明确 experimental） |
| 技术栈 | 纯 TS | Python + Go |
| 商业动作 | 产品化 | 研究/评测，无编组/交付/发布概念 |

**互证价值**：状态机、单目标单车道、凭据分离、SKILL.md 技能、审批+停机提问、逐条验收——NVIDIA 独立收敛出与我们高度同构的设计，说明这套架构方向是对的。

**可借鉴（点对点，进 backlog 待 owner 点头）**：
1. **assessor 逐条需求核验**：对照 SPEC 验收标准逐条采证——我们 reviewer 纪律（12-23 逻辑验证四条）的产品化参照；
2. **动作 reconcile**：未知结局的动作先对账再续——对照我们 P0 超时/中断对账，可在任务恢复语义上参考其状态划分；
3. **录制回放**（dashboard/录屏样例）：演示模式 M0（task_32 在跑）的 UI 参照；
4. **五-controls 安全模型**（blog）：沙箱策略/凭据分离/审批三件我们已有对应物，可对照查缺。

**可集成（远期想象，不立项不承诺）**：Stratix 若开 **GUI 车道**（桌面/浏览器类任务：EditHere 截图评审循环、GUI 冒烟、素材 GUI 管线），NOCA agent 可作 external driver——进程外 MCP/HTTP 交互，不违反纯 TS 铁律；代价=Docker+VM 依赖进单机产品，重。先 spike（一条真实 GUI 任务直驱）再决定。

**风险**：experimental 项目、NVIDIA Labs 存续未知；VM 依赖重；需要自备模型端点（与我们现状一致）。

## 建议

1. 收作研究参照：本文档 + `~/Work/reference/noca` 检出留档，盯 CHANGELOG；
2. 不引入为 Stratix 依赖、不接入 OpenShell（单机定位下 VM 依赖过重）；
3. GUI 车道立项前先做 NOCA 直驱 spike，用证据说话；
4. assessor/reconcile 两个概念记入产品设计语汇，后续 SPEC 直接引用。
