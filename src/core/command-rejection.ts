/**
 * 文件职责：core 命令被拒的结构化事实 —— 管理器在拒绝点上报，组合根决定怎么留痕（core 零 IO）。
 * 输入：被拒的命令类型、core 的拒绝码、被拒的目标 id、当时的活跃实例。
 * 输出：CoreCommandRejection（纯数据）与端口类型 CommandRejectionPort。
 * 禁止事项：
 *   1. 在这里落盘 / 打日志 —— 缺口账本在 app 层，core 只发事实；
 *   2. 放正文 —— prompt / 标题 / 人设一律不进（只有 id 与码）；
 *   3. 把「没注端口」当错误 —— 缺省就是不上报（单测与不接账本的宿主零负担）。
 */

export interface CoreCommandRejection {
  /** 被拒的 HudCommand 类型（mission.confirm / task.assign …）。 */
  readonly command: string;
  /** core 的拒绝码（MissionRejectionCode / TaskRejectionCode，或管理器自己的词表）。 */
  readonly code: string;
  /** 被拒的 missionId / taskId / characterId；拿不到为 null。 */
  readonly targetId: string | null;
  /** 拒绝发生时的活跃项目实例（世界态里的事实；没有为 null）。 */
  readonly instanceId: string | null;
}

/** 拒绝上报端口：由组合根注入（生产 = 缺口账本，见 app/services/gap-ledger-core-bridge.ts）。 */
export type CommandRejectionPort = (rejection: CoreCommandRejection) => void;
