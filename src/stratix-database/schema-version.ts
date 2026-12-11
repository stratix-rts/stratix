/**
 * 文件职责：库 schema 的目标版本号 —— **唯一事实源**（SAC D12 前置件）。
 * 输入：无（纯常量，零依赖、零 IO）。
 * 输出：`TARGET_SCHEMA_VERSION`（engine 迁移的终点 = doctor 自检「库 schema 版本 = 当前」的基准）。
 * 禁止事项：
 *   1. 在第二处再写这个数字 —— StratixDatabase.ts 的迁移逻辑从这里 import（原来它把数字
 *      捏在自己手里，外部自检只能去正则源码或再抄一份，两处迟早漂移）；
 *   2. 在本文件加任何逻辑 —— 它存在的原因就是「零依赖 leaf」：doctor 这类 node 直载的
 *      脚本只 import 得动没有相对依赖的模块（带 extensionless import 的文件
 *      node 类型剥离解析不了，见 scripts/sac-doctor.mjs 文件头说明）。
 *
 * @since SAC D12（合同 designs-2026-12-09/sac/specs/D12-capability-doctor.md 检查 1；
 *        版本历史见 StratixDatabase.ts 文件头注释）。
 */

export const TARGET_SCHEMA_VERSION = 22;
