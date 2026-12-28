/**
 * 文件职责：**复活前 WIP 快照**（revive WIP snapshot · OOM 复活安全 · @since task_1798371242031_11）
 *   ＋ **进程内续跑前的同款快照**（@since task_1798465944196_9 · R3）——
 *   网关复活 run（重启后 re-accept / revive）把任务接回来续跑之前，或**同进程内**任何一次
 *   续跑（追加指令重发 / 审批续段 / 超时重试）重新拉起 worker 之前，若该任务的托管工作区压着
 *   未提交改动 / 未跟踪文件，先自动落一条 WIP 快照提交（主题沿用派单管线契约
 *   `wipCommitSubject(taskId)`，锚定任务 id），再放行 spawn / 续跑；干净工作区行为不变。
 *
 * ============ 为什么要有这一件（事故实证） ============
 * 2026-12-27，task_1798366969699_57：R1 被 systemd-oomd 中途击杀，托管工作区压着 9 文件脏改
 *   （引擎判据 + 接线 + 测试件）；复活 run 只会 restore 租约然后直接 spawn —— 脏改动**没有**先入册。
 *   要不是父会话人工代落快照（50605c1e `chore(stratix): WIP snapshot task_1798366969699_57 …`）
 *   再走续 WIP 派单，那批改动就悬在无人认领的工作区里：续 WIP 基点解析（登记处 WIP 快照）
 *   无账可查，continue-from 链断头。本模块把「人工代落」变成机制自动：**复活即快照，脏必入册**。
 *
 * ============ 挂点（两条缝，共用一份判据） ============
 * ① **复活接缝**（跨重启）：开机对账把带 restartResume 标记的 running 行转 queued（task_meta 里带
 *   `workspaceLeaseRef`）→ task-service 续跑时 `lifecycle.restore(ref)` 从登记处找回**同一个
 *   active 租约** → 之后才 spawn。restore 成功之后、返回租约之前 = spawn 之前 ⇒ 在这里快照
 *   天然满足「先快照再续跑」。
 *   restore 是可选方法且只在**跨重启续接**（复活 run / 跨重启审批续段）时被调 —— 同进程审批
 *   续段走内存租约、不经 restore。
 * ② **spawn 接缝**（@since task_1798465944196_9 · R3 · 进程内续跑）：同进程内的续跑**不经 restore**
 *   —— 追加指令重发（steer `mode=restart`：中止当前轮后重发原合同续一轮）、审批续段、模型请求级 /
 *   受理段超时重试，全部**重新经过传输层的 spawn**（`SpawnOptions.workspace` 带同一份租约的
 *   `path/branch/baseCommit`）。本模块在 spawn 之前把该工作区压着的脏改动先入册 ⇒
 *   续跑 worker 不再裸看未入册的改动。
 *
 * ============ 续跑覆盖口径（判定口径 · @since task_1798465944196_9） ============
 * **口径**：一次续跑能被「复活即快照」覆盖，**当且仅当**它在 Stratix 侧重新经过 spawn 缝
 *   （或经复活链的 restore 缝）。据此分两类：
 *   - **Stratix 侧可达**（spawn / restore 缝）⇒ 本模块的快照机制覆盖它（**已实现**）；
 *   - **Stratix 侧不可达**（openclaw 网关形态 = 会话层内部续跑：真正干活的 agent run 在
 *     openclaw 网关服务里，Stratix 侧只有客户端进程 ⇒ 客户端全程存活、Stratix 侧零新 spawn）
 *     ⇒ 任何 spawn / restore 缝的快照都**够不着**它 ⇒ 只能走 hold 兜底口径
 *     （收尾快照照旧入册 + **收尾审计不放宽** + 失联判死走 hold 档不连坐编组）。
 *   判据实现见 {@link continuationCoverageVerdict}（纯函数 + 钉子 ⇒ 口径不会退化成散文）。
 *
 * ============ 口径 ============
 *   ① 判脏 = `git status --porcelain -z`（吃 .gitignore：node_modules 软链 / `.stratix-scratch/`
 *      本就被忽略，不会混入）；空 ⇒ 零提交（返回路径逐字不变）。
 *   ② node_modules 若仍混进脏清单（依赖面演化成实目录且基点太老没有忽略规则）⇒
 *      **跳过本轮快照不硬写**：环境伪影不是 worker 产出，记日志留痕即可。
 *   ③ 暂存 = `add -A`（续跑相位没有交付合同上下文，快照收全部脏改动含 untracked；
 *      写范围的收敛仍由收尾快照按交付合同裁决，G2 审计口径一字不变）；暂存为空（竞态脏
 *      消失）⇒ 不产空提交。
 *   ④ 提交身份与主题 = 收尾快照同款（`-c user.name=Stratix -c user.email=stratix@localhost`
 *      + `wipCommitSubject(taskId)`）—— 续 WIP 基点解析口（service/wip-base.ts）按主题认提交，
 *      写口与读口必须同一事实源。
 *   ⑤ **全程 no-throw（fail-open）**：快照任何一步失败只记日志、租约 / spawn 照常走 —— 续跑
 *      不被快照卡死（与墙钟复核「落账失败不挡 boot」同一纪律）。
 *   ⑥ **index.lock 退避重试**（@since task_1798465944196_9 · 收尾环同款参数）：进程内续跑时
 *      前一轮的执行体可能**还活着**（openclaw 网关形态：杀客户端不等于杀网关侧的 worker）
 *      ⇒ 索引可能被对方占着 ⇒ 退避重试而不是一次失败就放弃入册。
 *
 * 禁止事项：不包 prepare（首轮装配链逐字透传，凭据预置包裹器照旧在外层）；不碰主检出
 *   （只在租约目录内 add/commit）；不发明新提交主题（单一事实源 `wipCommitSubject`）；
 *   不写登记处（快照证据由收尾管线落）；base.restore 抛错 / 返回 null 原样上抛透传
 *   （复活本就失败，不追加动作）；spawn 缝**不挂合同回放**（登记处 87MB 全量读写在续跑拍上
 *   是内存/耗时雷区，且同进程内登记处合同与任务行原合同同源、扩域走补授权账合并 ⇒ 无漂移可回放）。
 *
 * @since task_1798371242031_11
 * @since task_1798465944196_9 追加 spawn 缝（进程内续跑）+ 续跑覆盖口径判定件
 */

import { execFile } from 'child_process';

import type {
  SpawnOptions,
  TransportEvent,
} from '../../app/services/cli-transport/transport';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../app/services/task-workspace-lifecycle';
import {
  normalizeMaterializedOwnedFiles,
  wipCommitSubject,
} from '../../app/services/task-workspace-lifecycle-node';

/** 单次 git 调用缺省超时 —— 与收尾快照（task-workspace-lifecycle-node）同值。 */
const DEFAULT_GIT_TIMEOUT_MS = 10_000;
/** 单次 git 调用缺省输出上限 —— 与收尾快照同源口径（复活快照只读 porcelain / rev-parse，用不到大缓冲）。 */
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
/** 依赖目录名：混进脏清单 ⇒ 环境伪影，跳过本轮快照不硬写。 */
const NODE_MODULES_DIR = 'node_modules';
/** index.lock 退避重试上限 —— 与收尾快照（task-workspace-lifecycle-node）同值。 */
const WIP_INDEX_LOCK_MAX_ATTEMPTS = 5;
/** index.lock 退避基数（第 n 次等 n × 该值）—— 与收尾快照同值。 */
const WIP_INDEX_LOCK_RETRY_BASE_MS = 500;

/** 一次 git 运行的结果（status null = 没跑成：spawn 失败 / 超时被杀 / 非数值退出码）。 */
export interface ReviveGitRunResult {
  readonly status: number | null;
  readonly stdout: string;
}

/**
 * 可注入的 git 运行口（测试用假替身钉竞态分支，不碰真仓）。
 * 缺省实现：execFile 真 git。永远 resolve（不 reject）—— 失败用 status=null 表达，
 * 由快照逻辑统一判失败走 fail-open。
 */
export type ReviveGitRunner = (
  args: readonly string[],
  cwd: string
) => Promise<ReviveGitRunResult>;

function defaultGitRunner(args: readonly string[], cwd: string): Promise<ReviveGitRunResult> {
  return new Promise((resolve) => {
    execFile('git', [...args], {
      cwd,
      timeout: DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: DEFAULT_MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => {
      const code = (error as (NodeJS.ErrnoException & { code?: number | string }) | null)?.code;
      resolve({
        status: typeof code === 'number' ? code : error ? null : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
      });
    });
  });
}

/** 缺省等待口（index.lock 退避用；测试可注入假件，不真睡）。 */
function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ReviveWipSnapshotOptions {
  /** 结构化日志（快照落账 / 跳过 / 失败留痕用；缺省静默 —— 复活快照不吵日志）。 */
  readonly logger?: (line: string) => void;
  /** 测试注入的 git 运行替身（不给 = 真 execFile git）。 */
  readonly gitRunner?: ReviveGitRunner;
  /** index.lock 退避的等待口（测试注入假件；缺省真 setTimeout）。 */
  readonly wait?: (ms: number) => Promise<void>;
}

/** git 竞态 / 环境失败统一抛成 Error（由外层 no-try 捕获留痕）。 */
class ReviveGitError extends Error {}

async function runGitOrThrow(
  runner: ReviveGitRunner,
  cwd: string,
  args: readonly string[]
): Promise<string> {
  const result = await runner(args, cwd);
  if (result.status === null) {
    throw new ReviveGitError(`git ${args.join(' ')} 没跑成（spawn 失败或超时）`);
  }
  if (result.status !== 0) {
    throw new ReviveGitError(`git ${args.join(' ')} 退出码 ${result.status}`);
  }
  return result.stdout;
}

/** porcelain -z 记录里的路径段（`XY path` 固定 3 字节头，状态码可以是空格，如 ` M `；rename 第二段没有头，原样返回）。 */
function porcelainPath(record: string): string {
  return record.length >= 3 && record[2] === ' ' ? record.slice(3) : record;
}

/** index.lock 占用的判据 —— 与收尾环 isIndexLockOccupied 逐字同形（那边是私有函数，不越界导出）。 */
function isIndexLockOccupied(error: unknown): boolean {
  const text = describe(error);
  return text.includes('index.lock') && /File exists|already exists|EEXIST|文件已存在/i.test(text);
}

// ============================================================================
// 快照核心（复活接缝与 spawn 接缝共用同一份判据）
// ============================================================================

/**
 * 快照场景词表：决定日志措辞。
 * 复活场景沿用既有措辞**逐字不变**（既有钉子按字面钉住）；续跑场景同款句式另起措辞。
 */
const SCENE_LABELS: Record<
  ReviveWipSnapshotScene,
  {
    readonly committed: string;
    readonly failed: string;
    readonly skipped: string;
    readonly empty: string;
  }
> = {
  revive: {
    committed: '复活前 WIP 快照已落',
    failed: '复活前 WIP 快照失败，续跑继续',
    skipped: '复活快照跳过',
    empty: '复活快照无已暂存改动',
  },
  continuation: {
    committed: '续跑前 WIP 快照已落',
    failed: '续跑前 WIP 快照失败，续跑继续',
    skipped: '续跑快照跳过',
    empty: '续跑快照无已暂存改动',
  },
};

/** 快照场景：`revive` = 复活接缝（跨重启 restore）；`continuation` = spawn 接缝（进程内续跑）。 */
export type ReviveWipSnapshotScene = 'revive' | 'continuation';

/** 一次工作区 WIP 快照的结论（四态）。 */
export type ReviveWipSnapshotOutcomeKind = 'committed' | 'clean' | 'skipped' | 'failed';

/** 一次工作区 WIP 快照的结论（快照本体永不抛错 ⇒ 结论只表达成败）。 */
export interface ReviveWipSnapshotOutcome {
  readonly kind: ReviveWipSnapshotOutcomeKind;
  readonly taskId: string;
  /** 仅 committed：落成的 WIP 快照提交（完整 sha）。 */
  readonly commit?: string;
  /** 仅 committed：入册前的脏路径数（`status --porcelain` 条目数）。 */
  readonly dirtyPathCount?: number;
  /** 仅 skipped / failed：人话细节（跳过原因 / 失败消息）。 */
  readonly detail?: string;
}

/** 一次快照的输入（租约三件套的最小投影：任务号 + 目录 + 分支）。 */
export interface ReviveWipSnapshotInput {
  readonly taskId: string;
  /** 托管 worktree 的绝对路径（= 租约的 cwd）。 */
  readonly directory: string;
  /** 分支名（留痕用；缺省 = 不写）。 */
  readonly branch?: string | null;
}

/**
 * 复活前 / 续跑前 WIP 快照本体：脏工作区 ⇒ 一条 WIP 快照提交；干净 / 环境伪影 / 任何失败 ⇒ 零动作。
 * **永不抛错**：返回值只表达「脏改动有没有入册」，失败只进日志（fail-open）。
 */
export async function snapshotWorkspaceWip(
  input: ReviveWipSnapshotInput,
  scene: ReviveWipSnapshotScene,
  options: ReviveWipSnapshotOptions = {},
): Promise<ReviveWipSnapshotOutcome> {
  const logger = options.logger;
  const runner = options.gitRunner ?? defaultGitRunner;
  const wait = options.wait ?? defaultWait;
  const directory = input.directory;
  const taskId = input.taskId;
  const where = input.branch ? `${taskId} @ ${input.branch}` : taskId;
  const labels = SCENE_LABELS[scene];
  try {
    // 物化拥有面归一化（@since task_1798371242031_11）：复活 run 常伴随门禁复跑
    //   （typecheck ⇒ pretypecheck ⇒ 物化重写 dev-fallback-manifest.json），那份**已跟踪**
    //   的物化清单若以本机形态混进快照，就是 R1 被判死的同款环境伪影。先跑归一化：
    //   摘要恒等的纯物化改写打 skip-worktree 对 git 隐形（不进判脏、不进快照）；
    //   摘要失配（worker 真改过）⇒ 恢复可见照常入册。非物化仓（清单读不到）零动作。
    //   why 挂在判脏之前：skip-worktree 是索引状态，物化重写工作树不清掉它 ⇒ 判脏
    //   （status --porcelain）天然看不见该路径；索引标记失败时该口自己 fail-open 不动。
    //   成本有界：物化拥有面只有清单自身一个 owned 路径（scripts/sync-dev-fallback.mjs
    //   的 ownedTrackedFiles = [清单自身]）⇒ 每次归一化 = 1 次文件读 + 1 次 git 调用。
    await normalizeMaterializedOwnedFiles({
      directory,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    const porcelain = await runGitOrThrow(runner, directory, ['status', '--porcelain', '-z']);
    const records = porcelain.split('\0').filter((record) => record.length > 0);
    if (records.length === 0) return { kind: 'clean', taskId }; // 干净 ⇒ 零提交（返回路径逐字不变）。

    // 依赖面伪影守卫：node_modules 混进脏清单 ⇒ 跳过本轮快照不硬写（环境伪影不是 worker 产出）。
    const dependencyDirt = records.some((record) => {
      const entryPath = porcelainPath(record);
      return entryPath === NODE_MODULES_DIR || entryPath.startsWith(`${NODE_MODULES_DIR}/`);
    });
    if (dependencyDirt) {
      logger?.(
        `[revive-wip-snapshot] ${labels.skipped}：脏清单混入 node_modules 依赖面（${where}），`
        + '环境伪影不硬写，收尾快照按合同裁决'
      );
      return { kind: 'skipped', taskId, detail: '脏清单混入 node_modules 依赖面' };
    }

    // 暂存 → 暂存判定 → 提交（index.lock 退避重试：进程内续跑时前一轮的执行体可能还活着）。
    for (let attempt = 1; attempt <= WIP_INDEX_LOCK_MAX_ATTEMPTS; attempt += 1) {
      try {
        await runGitOrThrow(runner, directory, ['add', '-A']);
        // 暂存判定与收尾快照同款：`diff --cached --quiet` 的退出码 1 = 有已暂存改动。
        const staged = await runner(['diff', '--cached', '--quiet'], directory);
        if (staged.status !== 1) {
          if (staged.status === 0) {
            logger?.(
              `[revive-wip-snapshot] ${labels.empty}（${where}），不产空提交`
            );
            return { kind: 'skipped', taskId, detail: '暂存区为空（竞态脏消失）' };
          }
          throw new ReviveGitError('diff --cached --quiet 没跑成');
        }
        await runGitOrThrow(runner, directory, [
          '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
          'commit', '-m', wipCommitSubject(taskId),
        ]);
        const head = (await runGitOrThrow(runner, directory, ['rev-parse', 'HEAD'])).trim();
        logger?.(
          `[revive-wip-snapshot] ${labels.committed}（${where}）：`
          + `${records.length} 处脏改 → ${head.slice(0, 12)}（${wipCommitSubject(taskId)}）`
        );
        return { kind: 'committed', taskId, commit: head, dirtyPathCount: records.length };
      } catch (error) {
        if (!isIndexLockOccupied(error) || attempt === WIP_INDEX_LOCK_MAX_ATTEMPTS) {
          // fail-open：快照失败不挡续跑（与墙钟复核「落账失败不挡 boot」同一纪律）。
          logger?.(
            `[revive-wip-snapshot] ${labels.failed}（${taskId} @ ${directory}）：${describe(error)}`
          );
          return { kind: 'failed', taskId, detail: describe(error) };
        }
        const delayMs = attempt * WIP_INDEX_LOCK_RETRY_BASE_MS;
        logger?.(
          `[revive-wip-snapshot] 遇到 index.lock（${taskId}），${delayMs}ms 后第 ${attempt} 次重试`
        );
        await wait(delayMs);
      }
    }
    return { kind: 'failed', taskId, detail: 'index.lock 退避重试到顶' };
  } catch (error) {
    // fail-open：快照失败不挡复活 / 续跑（与墙钟复核「落账失败不挡 boot」同一纪律）。
    logger?.(
      `[revive-wip-snapshot] ${labels.failed}（${taskId} @ ${directory}）：${describe(error)}`
    );
    return { kind: 'failed', taskId, detail: describe(error) };
  }
}

/**
 * 给工作区托管器套一层**复活前 WIP 快照**：restore 成功找回租约之后、返回给续跑链之前，
 * 若工作区压着脏改动先落一条 WIP 快照提交。
 *
 * why 包在 restore 而不是 prepare：复活 run 不经过 prepare（worktree 已存在），restore
 *   是复活链上「登记处租约 → 续跑」的必经窄口，且只在跨重启时被调 —— 在这里动手，
 *   「先快照再 spawn」是结构保证，不靠调用方自觉。
 * why 不进 app 层托管器内部：本单写范围在网关层，手法与 withCredentialPresetLifecycle
 *   （prepare 的包裹先例）同款 —— 组合根装配处套闸，语义与「在 restore 相位里做」逐字一致。
 */
export function withReviveWipSnapshotLifecycle(
  base: TaskWorkspaceLifecycle,
  options: ReviveWipSnapshotOptions = {},
): TaskWorkspaceLifecycle {
  const baseRestore = base.restore;
  return {
    prepare: (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => base.prepare(input),
    ...(baseRestore
      ? {
          restore: async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => {
            const lease = await baseRestore.call(base, ref);
            if (!lease) return null; // 登记不一致 / 已回收：原样透传，复活链照旧诚实失败。
            await snapshotWorkspaceWip(
              { taskId: ref.taskId, directory: lease.cwd, branch: lease.branch },
              'revive',
              options,
            );
            return lease;
          },
        }
      : {}),
  };
}

// ============================================================================
// spawn 接缝（进程内续跑）
// ============================================================================

/**
 * 传输层的**最小形状**（本地结构化类型，不 import app 层的大模块）。
 * why 不直接引 `app/services/task-service` 的 TaskTransportPort：那份模块把整个执行环
 *   （core 任务域 / 总线 / 轮次台账）拖进依赖图，而本模块只需要「能跑一轮对话」这一个口
 *   ⇒ 形状照抄（`{ spawn(prompt, options?) ⇒ AsyncIterable<TransportEvent> }`），
 *   结构类型天然兼容（调用方传真 transport 时 T 就是那条 transport 的原类型）。
 */
export interface ReviveSnapshotTransport {
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}

/** spawn 接缝的装配选项。 */
export interface ReviveWipSnapshotSpawnOptions {
  /** 结构化日志（快照落账 / 跳过 / 失败留痕用；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 测试注入的 git 运行替身（不给 = 真 execFile git）。 */
  readonly gitRunner?: ReviveGitRunner;
  /** index.lock 退避的等待口（测试注入假件；缺省真 setTimeout）。 */
  readonly wait?: (ms: number) => Promise<void>;
  /**
   * 工作区路径 ⇒ 任务号（**由调用方给**：路径形状是 app 层事实，传输层不猜）。
   * 返回 null ⇒ 这一轮没有可认领的任务工作区 ⇒ 零动作（fail closed：宁可不登记，不张冠李戴）。
   */
  readonly taskIdOf: (workspacePath: string) => string | null;
}

/**
 * 给一条 transport 包一层**续跑前 WIP 快照**：每一轮 spawn 之前，若该轮挂着托管工作区
 * 且工作区压着脏改动，先落一条 WIP 快照提交，再把这一轮放出去。
 *
 * why 挂 spawn 而不是「续跑的几个语义点」（steer 重发 / 审批续段 / 超时重试）：
 *   那三个点各写一套快照口径必然漂（同一个机制三份判据 ⇒ 迟早对不上）；
 *   而它们**全部**重新经过传输层的 spawn ⇒ 一道闸覆盖全部续跑形态，且「先快照后 spawn」
 *   是结构保证（顺序写在包装层里，不靠调用方自觉）。
 * why 不覆盖「不经 spawn 的续跑」（openclaw 网关形态 = 会话层内部续跑）：那条缝在 Stratix
 *   不可达层 ⇒ 见 {@link continuationCoverageVerdict} 的口径说明 + hold 兜底。
 * why fail-open：快照失败只留日志，续跑照常（与复活接缝同一纪律 —— 快照不卡死执行面）。
 */
export function withReviveWipSnapshotBeforeSpawn<T extends ReviveSnapshotTransport>(
  transport: T,
  options: ReviveWipSnapshotSpawnOptions,
): T {
  // 同原型 + 拷自有属性（与 cgroup 限额包装层同款纪律）：只换 spawn，
  //   其余成员（kind / binary / buildArgs）原样带过去 ⇒ argv 合同与预演口逐字不变。
  const wrapped = Object.create(Object.getPrototypeOf(transport)) as T;
  Object.assign(wrapped, transport);
  (wrapped as ReviveSnapshotTransport).spawn = (
    prompt: string,
    spawnOptions?: SpawnOptions,
  ): AsyncIterable<TransportEvent> => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const workspace = spawnOptions?.workspace ?? null;
      if (workspace !== null) {
        try {
          const taskId = options.taskIdOf(workspace.path);
          if (taskId !== null) {
            await snapshotWorkspaceWip(
              { taskId, directory: workspace.path, branch: workspace.branch },
              'continuation',
              {
                ...(options.logger ? { logger: options.logger } : {}),
                ...(options.gitRunner ? { gitRunner: options.gitRunner } : {}),
                ...(options.wait ? { wait: options.wait } : {}),
              },
            );
          }
        } catch (error) {
          // 双保险：快照本体已 no-throw，这里兜住未来改动抛错的口子 —— 快照失败不挡续跑。
          options.logger?.(
            `[revive-wip-snapshot] 续跑前快照异常，续跑继续：${describe(error)}`
          );
        }
      }
      yield* transport.spawn(prompt, spawnOptions);
    },
  });
  return wrapped;
}

// ============================================================================
// 续跑覆盖口径（判定口径 · 纯函数 + 钉子）
// ============================================================================

/** 续跑覆盖口径的结论：覆盖 / 不可达。 */
export type ContinuationCoverageVerdict = 'spawn-seam-covered' | 'external-unreachable';

/** 不可达层的唯一合法兜底口径 = hold（收尾审计不放宽 + 脏改动照旧入册 + 失联判死不连坐）。 */
export type ContinuationCoverageFallback = 'hold';

/** 判定续跑是否落在 Stratix 可达层所需的现场事实（一次续跑一份）。 */
export interface ContinuationCoverageFacts {
  /** 服务进程是否重启过（重启 ⇒ 复活链必经 restore 接缝 ⇒ 已被覆盖）。 */
  readonly serviceRestarted: boolean;
  /** Stratix 侧是否观测到新的 spawn（新会话 / 新工作区 / 新 worker 组任一命中即算）。 */
  readonly stratixSpawnObserved: boolean;
  /** 同一工作区是否仍有成果提交（⇒ 续跑落在原工作区，但入口不在 Stratix）。 */
  readonly workspaceOutcomeObserved: boolean;
}

/** 一次覆盖口径判定的结论。 */
export interface ContinuationCoverageAssessment {
  readonly verdict: ContinuationCoverageVerdict;
  /** 仅不可达时给出：必须走的兜底口径（唯一合法值 = hold）。 */
  readonly fallback: ContinuationCoverageFallback | null;
  /** 人话依据（复盘口径用；不许只给结论不给依据）。 */
  readonly reason: string;
}

/**
 * **续跑覆盖口径判定**（纯函数）：给一次续跑的现场事实 ⇒ 判「快照机制够得着吗」。
 *
 * why 落成纯函数而不是散文：口径一旦只活在文档里就会漂（下一单的人看不到那句「够不着」）
 *   ⇒ 把它钉成函数 + 钉子，**口径成立性**本身可回归。
 *
 * 判据（why 这样切）：
 *   - 服务重启过 ⇒ 复活链必经 restore 接缝 ⇒ 快照在 spawn 前已落 ⇒ **够得着**；
 *   - Stratix 侧观测到新的 spawn ⇒ 续跑重新经过 spawn 接缝 ⇒ 快照在 spawn 前已落 ⇒ **够得着**；
 *   - 否则（服务没重启 + Stratix 侧零新 spawn）⇒ 续跑发生在 Stratix 侧够不着的层
 *     （openclaw 网关形态：真正干活的 agent run 在 openclaw 网关服务里，Stratix 侧只有客户端）
 *     ⇒ 快照机制**够不着** ⇒ 只能走 hold 兜底（收尾快照照旧入册 + 收尾审计不放宽
 *     + 失联判死走 hold 档不连坐编组）⇒ 结论里把 fallback 写死，不给「看起来覆盖了」的错觉。
 */
export function continuationCoverageVerdict(
  facts: ContinuationCoverageFacts,
): ContinuationCoverageAssessment {
  if (facts.serviceRestarted) {
    return {
      verdict: 'spawn-seam-covered',
      fallback: null,
      reason: '服务重启过 ⇒ 复活链必经 restore 接缝 ⇒ 快照在 spawn 前已落账',
    };
  }
  if (facts.stratixSpawnObserved) {
    return {
      verdict: 'spawn-seam-covered',
      fallback: null,
      reason: 'Stratix 侧观测到新的 spawn ⇒ 续跑重新经过 spawn 接缝 ⇒ 快照在 spawn 前已落账',
    };
  }
  return {
    verdict: 'external-unreachable',
    fallback: 'hold',
    reason:
      '入口在 Stratix 不可达层（openclaw 网关形态 = 会话层内部续跑）：'
      + '服务未重启 + Stratix 侧零新 spawn'
      + (facts.workspaceOutcomeObserved ? ' + 同一工作区仍有成果提交' : '')
      + ' ⇒ 快照机制够不着 ⇒ 兜底口径 = hold（收尾快照照旧入册 + 收尾审计不放宽 + 失联判死走 hold 档不连坐）',
  };
}
