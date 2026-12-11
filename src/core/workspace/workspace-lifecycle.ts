/**
 * 文件职责：**工作区生命周期纯模块**（SAC W2，PLATFORM-DESIGN §5.3）—— worktree 在任务结束后的
 *   去留收敛到这里的四态状态机：`active → archived → restored → destroyed`。
 *   门禁 / 评审 / 泵都是**消费者**：它们只在既有路径上挂最小钩子把迁移落账（见
 *   `src/app/services/workspace-lifecycle-ledger-node.ts`），不另造第二套状态词表；
 *   `destroyed` 才删盘；孤儿清理由 `scripts/sac-workspace-gc.mjs` 按落账 + 磁盘实况裁决。
 *
 * 合法迁移（合同逐字）：
 *   active→archived、archived→restored、restored→archived、archived→destroyed、
 *   active→destroyed（直接放弃）；其余迁移返回 null（非法）。
 *
 * 禁止事项：
 *   1. LAW-2 —— core 零 IO：本模块不 import fs / 进程环境 / 网络，只做纯函数与纯类型；
 *   2. 在这里做任何落盘决策 —— 删盘只发生在「记录已是 destroyed」之后（gc ①类），
 *      迁移合法性之外的策略（什么时候归档、什么时候销毁）都在 app 层钩子里。
 *
 * @since SAC W2（工作区生命周期四态模块化 + workspace gc）。
 */

/** 工作区四态。 */
export type WorkspaceState = 'active' | 'archived' | 'restored' | 'destroyed';

/** 一条工作区落账记录（账本里每 taskId 至多一条；`state` 是当前态）。 */
export interface WorkspaceRecord {
  readonly taskId: string;
  readonly path: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly state: WorkspaceState;
  readonly updatedAt: number;
}

/** 每个态的合法去向（单一事实源：transitionWorkspace 与测试都读这一张表）。 */
export const WORKSPACE_TRANSITIONS: Readonly<
  Record<WorkspaceState, readonly WorkspaceState[]>
> = {
  active: ['archived', 'destroyed'],
  archived: ['restored', 'destroyed'],
  restored: ['archived'],
  destroyed: [],
};

/**
 * 工作区状态迁移（合同签名逐字）：合法迁移返回**新记录**（不改入参；updatedAt 刷成当前时刻），
 * 非法迁移返回 null —— 调用方（落账钩子）据此如实拒绝，不得伪造第二套合法性口径。
 */
export const transitionWorkspace = (
  rec: WorkspaceRecord,
  to: WorkspaceState,
): WorkspaceRecord | null => {
  const legal = WORKSPACE_TRANSITIONS[rec.state];
  if (!legal.includes(to)) return null;
  return { ...rec, state: to, updatedAt: Date.now() };
};
