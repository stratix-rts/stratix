# agentcompat-e2e 通道证据：opencode

> 生成：2026-12-18T22:36:40.867Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：opencode
- adapter 落点：opencode adapter（run 优先 / serve 端口 / --attach 降级）
- 事件形态：`opencode run --format json` NDJSON（两家族事件信封：A 扁平 / B SDK properties.part）
- Manifest 能力位：drivability/machineEvents = documented（降级路径有测试，真实样例不在册）
- 版本证据锚点：
  - docs/AGENT-COMPAT.md §4.2（opencode 已装；探测未覆盖认证）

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
