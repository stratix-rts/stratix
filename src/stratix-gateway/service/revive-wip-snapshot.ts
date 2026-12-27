/**
 * 文件职责：**复活前 WIP 快照**（revive WIP snapshot · OOM 复活安全 · @since task_1798371242031_11）——
 *   网关复活 run（重启后 re-accept / revive）把任务接回来续跑之前，若该任务的托管工作区压着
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
 * ============ 挂点 ============
 * 复活链的真实路径：开机对账把带 restartResume 标记的 running 行转 queued（task_meta 里带
 *   `workspaceLeaseRef`）→ task-service 续跑时 `lifecycle.restore(ref)` 从登记处找回**同一个
 *   active 租约** → 之后才 spawn。restore 成功之后、返回租约之前 = spawn 之前 ⇒ 在这里快照
 *   天然满足「先快照再续跑」。
 *   restore 是可选方法且只在**跨重启续接**（复活 run / 跨重启审批续段）时被调 —— 同进程审批
 *   续段走内存租约、不经 restore ⇒ 常规首发与同进程续段零行为差异。
 *
 * ============ 口径 ============
 *   ① 判脏 = `git status --porcelain -z`（吃 .gitignore：node_modules 软链 / `.stratix-scratch/`
 *      本就被忽略，不会混入）；空 ⇒ 零提交（返回路径逐字不变）。
 *   ② node_modules 若仍混进脏清单（依赖面演化成实目录且基点太老没有忽略规则）⇒
 *      **跳过本轮快照不硬写**：环境伪影不是 worker 产出，记日志留痕即可。
 *   ③ 暂存 = `add -A`（restore 相位没有交付合同上下文，复活快照收全部脏改动含 untracked；
 *      写范围的收敛仍由收尾快照按交付合同裁决，G2 审计口径一字不变）；暂存为空（竞态脏
 *      消失）⇒ 不产空提交。
 *   ④ 提交身份与主题 = 收尾快照同款（`-c user.name=Stratix -c user.email=stratix@localhost`
 *      + `wipCommitSubject(taskId)`）—— 续 WIP 基点解析口（service/wip-base.ts）按主题认提交，
 *      写口与读口必须同一事实源。
 *   ⑤ **全程 no-throw（fail-open）**：快照任何一步失败只记日志、租约照常返回 —— 复活续跑
 *      不被快照卡死（与墙钟复核「落账失败不挡 boot」同一纪律）。
 *
 * 禁止事项：不包 prepare（首轮装配链逐字透传，凭据预置包裹器照旧在外层）；不碰主检出
 *   （只在租约目录内 add/commit）；不发明新提交主题（单一事实源 `wipCommitSubject`）；
 *   不写登记处（快照证据由收尾管线落）；base.restore 抛错 / 返回 null 原样上抛透传
 *   （复活本就失败，不追加动作）。
 *
 * @since task_1798371242031_11
 */

import { execFile } from 'child_process';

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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ReviveWipSnapshotOptions {
  /** 结构化日志（快照落账 / 跳过 / 失败留痕用；缺省静默 —— 复活快照不吵日志）。 */
  readonly logger?: (line: string) => void;
  /** 测试注入的 git 运行替身（不给 = 真 execFile git）。 */
  readonly gitRunner?: ReviveGitRunner;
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

/**
 * 复活前 WIP 快照本体：脏工作区 ⇒ 一条 WIP 快照提交；干净 / 环境伪影 / 任何失败 ⇒ 零动作。
 * **永不抛错**：调用方（restore 包裹器）拿到的返回值只表达「租约可用」，快照成败只进日志。
 */
async function snapshotReviveWip(
  lease: TaskWorkspaceLease,
  ref: TaskWorkspaceLeaseRef,
  options: ReviveWipSnapshotOptions
): Promise<void> {
  const logger = options.logger;
  const runner = options.gitRunner ?? defaultGitRunner;
  const directory = lease.cwd;
  try {
    // 物化拥有面归一化（@since task_1798371242031_11）：复活 run 常伴随门禁复跑
    //   （typecheck ⇒ pretypecheck ⇒ 物化重写 dev-fallback-manifest.json），那份**已跟踪**
    //   的物化清单若以本机形态混进快照，就是 R1 被判死的同款环境伪影。先跑归一化：
    //   摘要恒等的纯物化改写打 skip-worktree 对 git 隐形（不进判脏、不进快照）；
    //   摘要失配（worker 真改过）⇒ 恢复可见照常入册。非物化仓（清单读不到）零动作。
    //   why 挂在判脏之前：skip-worktree 是索引状态，物化重写工作树不清掉它 ⇒ 判脏
    //   （status --porcelain）天然看不见该路径；索引标记失败时该口自己 fail-open 不动。
    await normalizeMaterializedOwnedFiles({
      directory,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    const porcelain = await runGitOrThrow(runner, directory, ['status', '--porcelain', '-z']);
    const records = porcelain.split('\0').filter((record) => record.length > 0);
    if (records.length === 0) return; // 干净 ⇒ 零提交（返回路径逐字不变）。

    // 依赖面伪影守卫：node_modules 混进脏清单 ⇒ 跳过本轮快照不硬写（环境伪影不是 worker 产出）。
    const dependencyDirt = records.some((record) => {
      const entryPath = porcelainPath(record);
      return entryPath === NODE_MODULES_DIR || entryPath.startsWith(`${NODE_MODULES_DIR}/`);
    });
    if (dependencyDirt) {
      logger?.(
        `[revive-wip-snapshot] 复活快照跳过：脏清单混入 node_modules 依赖面（${ref.taskId} @ ${lease.branch}），`
        + '环境伪影不硬写，收尾快照按合同裁决'
      );
      return;
    }

    await runGitOrThrow(runner, directory, ['add', '-A']);
    // 暂存判定与收尾快照同款：`diff --cached --quiet` 的退出码 1 = 有已暂存改动。
    const staged = await runner(['diff', '--cached', '--quiet'], directory);
    if (staged.status !== 1) {
      if (staged.status === 0) {
        logger?.(
          `[revive-wip-snapshot] 复活快照无已暂存改动（${ref.taskId} @ ${lease.branch}），不产空提交`
        );
        return;
      }
      throw new ReviveGitError('diff --cached --quiet 没跑成');
    }
    await runGitOrThrow(runner, directory, [
      '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
      'commit', '-m', wipCommitSubject(ref.taskId),
    ]);
    const head = (await runGitOrThrow(runner, directory, ['rev-parse', 'HEAD'])).trim();
    logger?.(
      `[revive-wip-snapshot] 复活前 WIP 快照已落（${ref.taskId} @ ${lease.branch}）：`
      + `${records.length} 处脏改 → ${head.slice(0, 12)}（${wipCommitSubject(ref.taskId)}）`
    );
  } catch (error) {
    // fail-open：快照失败不挡复活续跑（与墙钟复核「落账失败不挡 boot」同一纪律）。
    logger?.(
      `[revive-wip-snapshot] 复活前 WIP 快照失败，续跑继续（${ref.taskId} @ ${directory}）：${describe(error)}`
    );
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
            await snapshotReviveWip(lease, ref, options);
            return lease;
          },
        }
      : {}),
  };
}
