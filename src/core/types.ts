/**
 * 文件职责：世界层(world) 与 HUD 层(hud) 之间全部通信类型的兼容契约面。
 *   来源：docs/REFACTOR_PLAN_V3.md §5「总线契约草案」（V3.1 冻结版）。
 *   task / mission 域类型与常量由 @stratix-rts/task-engine 持有，此处原样再导出。
 * 输入：无（纯类型 + 冻结常量）。
 * 输出：WorldState（core → 两层广播）、HudCommand（hud → core）、WorldEvent（world → core）。
 * 禁止事项：
 *   1. 引入 IO 或运行时层依赖 —— 只允许再导出纯任务域包；
 *   2. 出现 any —— 契约类型必须可静态穷尽，any 会让调用方绕过总线铁律（编译期即失效）；
 *   3. 引用 Phaser / DOM / Vue 类型 —— 形状类型（Point/Bounds）在本文件自定义；
 *   4. 写业务逻辑或状态机 —— task/mission 状态机在 @stratix-rts/task-engine，本文件只描述"长什么样"。
 *
 * 通信铁律（P3）：
 *   hud → core  只允许 HudCommand；world → core 只允许 WorldEvent；core → 两层 只广播 WorldState。
 *   任何 hud ↔ world 的直接调用都是架构违规。
 *
 * 版本约定：新增字段走 `@since v3.x` 注释，不改已有字段语义，保证 world/hud 两层可并行开发。
 */

/**
 * M1-a 兼容 shim：本文件的全部契约面已抽到 @stratix/contracts（拷贝语义副本），
 * 这里原样再导出，hud / world / gateway / 测试的旧 import 路径不受影响。
 *
 * 出口只留这一条：@stratix/contracts 已经逐名再导出了 @stratix-rts/task-engine 持有的
 * task / mission 域类型与常量（同一份声明、同一批符号），本文件若再逐名补一遍
 * `export ... from '@stratix-rts/task-engine'`，同一名字就会被本模块导出两次
 * （eslint-plugin-import 的 import/export 规则报 "Multiple exports of name"）。
 * 显式那份与 export * 指向的是同一份声明 ⇒ 删掉显式那份，导出面逐名不变（零行为变化）。
 */
export * from '@stratix/contracts';
