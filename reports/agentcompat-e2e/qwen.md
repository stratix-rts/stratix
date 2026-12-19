# agentcompat-e2e 通道证据：qwen

> 生成：2026-12-18T22:36:40.867Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：qwen
- adapter 落点：探测目标在册（AGENT_DETECTION_TARGETS tier T2），无内置 CliAdapter
- 事件形态：无（无内置 adapter，无底账运行）
- Manifest 能力位：无 ADAPTER_MANIFEST_EVIDENCE 条目（内置七家之外）
- 版本证据锚点：
  - src/app/services/agent-detector.ts（{ kind: qwen, tier: T2 } 探测登记）
  - docs/AGENT-COMPAT.md §9（Gemini CLI、Aider 未装未验证；qwen 不在内置七家词表）

## 底账样本总览

**无底账样本** —— 任务账本（character_tasks × characters.kind / character_id_map / 别名表）里没有该通道的任何真实任务运行记录。本报告不编造样例。

## 流式事件形状样例

无（无底账样本）。

## 错误帧 / 死因样例

无（无底账样本）。

## 取消 / 超时样例

无（无底账样本）。

## 会话恢复证据

无（无底账样本）。
