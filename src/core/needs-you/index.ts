/**
 * 文件职责：core/needs-you 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 needs-you-summary.ts（「需要你」收件箱的纯读投影 + 入参 / 出参形状）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（hud/world/gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：needs-you-summary（纯函数、零 IO）。本模块不订阅总线、不写 store：调用方把真实实体映射成
 * NeedsYouInput 后调 buildNeedsYouSummary，拿回一份快照。
 *
 * @since task_1796774501137_4
 */

export * from './needs-you-summary';

/**
 * 交付血统判定的纯函数（@since task_1797175679268_3）：三态结论（merged / unmerged / unknown）
 * + 可注入探针 + 资格门槛 —— 与收件箱同层、同样纯函数零 IO；上层只认本出口。
 */
export * from './delivery-lineage';

/**
 * 副驾事件包（SAC D11）：五路「叫副驾」出口的内容拼装器 + jsonl 存档的纯逻辑。
 * 与收件箱同层、同样纯函数零 IO；上层只认本出口。
 */
export * from './event-packet';

/**
 * 派单失配（unmatched）清单的进程内收件箱（@since task_1797204510300_27）：
 * 写入方在泵侧（调度泵每拍整份写入），读方是上面的「需要你」投影；上限有界、零落盘。
 */
export * from './unmatched-inbox';

/**
 * 「无运行中任务」汇报的强制查证清单（@since task_1797645452082_19）：两份清单的**命令化**产出
 * （一条命令 ⇒ agent list 快照 + 子进程枚举）、解析（含 `pgrep -f` 自匹配排除），
 * 以及汇报生成层的拒绝闸（缺任一清单 ⇒ 不产出汇报）。纯函数、零 IO。
 */
export * from './report-checklist';
