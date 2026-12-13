/**
 * 终态工作区回收策略（纯函数层；IO 全在 node 侧）。
 *
 * why 是纯函数：回收的判据（任务是否终态 / 信封是否被读走 / 是否超保留期 / 分支是否已并进 base）
 *   是一份**策略**，必须只有一份实现 —— node 侧只负责把事实查出来喂进来，判定本身不碰 IO，
 *   于是「dry-run 清单」与「真执行」走的是同一条判定路径（不可能漂移）。
 *
 * why 单独住在包里（@since task_1797157995728_13）：SPEC 要求「涉及状态机的纯函数移植进
 *   packages/task-engine」—— 回收是工作区生命周期状态机上的一个相位判定，与 core / app 同源。
 *
 * 口径（与 SPEC「终态回收策略」逐条对应）：
 *   ① 任务进终态（completed / failed / cancelled）；
 *   ② 且「结果信封已被读走」**或**「超过保留期」——两者任一成立即可回收；
 *   ③ 显式 retain 的任务工作区永不被回收（人工保留优先于一切自动策略）；
 *   ④ 分支删不删按「是否已合并进 base」决定：已合并 ⇒ 连分支一起删；未合并 ⇒ 只删工作区，
 *      分支留着（那是没合并的工作成果，删了就没了）。
 */
import type { TaskStatus } from './types';
/** 回收动作：删工作区 / 连分支一起删 / 只删分支 / 跳过。 */
export type WorkspaceReclaimAction = 'reclaim_workspace' | 'reclaim_workspace_and_branch' | 'delete_branch' | 'skip';
/** 跳过的原因词表（机器可读；人话在 detail 里）。 */
export type WorkspaceReclaimSkipReason = 'task_not_found' | 'task_not_terminal' | 'retain_requested' | 'active_lease' | 'envelope_not_read' | 'already_reclaimed' | 'branch_not_merged' | 'unsafe_directory';
/** 判定所需的事实（由 node 侧查出来喂进来；本函数自己不查任何东西）。 */
export interface WorkspaceReclaimFacts {
    /** 任务真相源读到的相位；null/undefined = 查不到（不是「非终态」）。 */
    readonly taskStatus: TaskStatus | string | null | undefined;
    /** 任务**显式**要求保留工作区（人工保留 ⇒ 永不被回收）。 */
    readonly retainExplicit: boolean;
    /** 结果信封已被读走（读口消费过这条任务的信封）。 */
    readonly envelopeRead: boolean;
    /** 任务终态时刻已超过保留期。 */
    readonly retentionExpired: boolean;
    /** 执行环还持有在途租约（这一轮还没收干净）。 */
    readonly activeLease: boolean;
    /** 工作区目录还在盘上。 */
    readonly workspaceExists: boolean;
    /** 分支还在（refs/heads/<branch> 可解析）。 */
    readonly branchExists: boolean;
    /** 分支是否已合并进 base；null = 判不出来（保守起见按「未合并」处理）。 */
    readonly branchMerged: boolean | null;
    /** 分支是否被**别的**工作区占着（占着就不许删）。 */
    readonly branchInUse: boolean;
    /**
     * 工作区目录存在，但**形状不合规**（不在托管根之内 / 名字不是 worktree*）。
     *
     * why 是事实而不是异常：节点层有删盘防线（登记损坏也不得删根外任何东西），
     *   形状不合规的目录只能「如实跳过」，不能当成「目录不在」。
     */
    readonly workspaceUnsafe?: boolean;
}
/** 判定结果。 */
export interface WorkspaceReclaimDecision {
    readonly action: WorkspaceReclaimAction;
    /** 是否要删分支（只有 action 含分支时为 true）。 */
    readonly deleteBranch: boolean;
    /** 机器可读的原因码。 */
    readonly reason: string;
    /** 人话补充（跳过时说明为什么）。 */
    readonly detail?: string;
}
/** 终态口径复用任务状态机那一份（不另抄一份终态词表）。 */
export declare function isTerminalReclaimStatus(status: TaskStatus | string | null | undefined): boolean;
/**
 * 终态工作区回收的唯一判据。
 *
 * why 顺序是「便宜的否定判据在前」：查不到任务 / 非终态 / 显式保留 / 在途租约这四种
 *   都在任何 IO 之前就能否掉 —— 存量扫描里绝大多数条目死在第一条或第三条，
 *   跑完整轮扫描不该为它们付 git 调用的钱。
 */
export declare function decideWorkspaceReclaim(facts: WorkspaceReclaimFacts): WorkspaceReclaimDecision;
//# sourceMappingURL=workspace-reclaim.d.ts.map