/**
 * 文件职责：**交付门禁的「未提交工作区」前置守卫**（@since task_1797555065214_35）——
 *   在 worker 报交付（`stratix_task_complete`）的那一刻回答一个问题：
 *   「这条任务的工作区里，改动有没有**真正落成提交**？」
 *
 * 事故实证（task_1797552253533_23，2026-12-18 08:17）：
 *   worker 的全部改动留在**未提交工作区**（artifacts/task_1797552253533_23/delivery.json 里
 *   `headCommit == baseCommit`），交付门照样跑完、把**别的**命令的验失败上报成
 *   `failed(verification_failed)`；血统检查随后失真 —— 交付没有可并回的提交，
 *   失败原因还指向了与「没提交」无关的方向。本守卫把这件事挡在交付**入口**：
 *   没有新 commit 且工作区压着未提交改动 ⇒ **拒绝收付**，并给出「如何正确交付」的一行指引。
 *
 * 判据（三条**同时**成立才拒 —— 少一条都放行）：
 *   1. 工作区**有未提交改动**（tracked 的修改 / 删除 / 暂存 + 未跟踪文件）；
 *   2. 工作区 HEAD **等于登记基点**（没有新增 commit）；
 *   3. 合同**没带**豁免（`allowEmptyDelivery` = 调用方显式放行「本单可以不落提交」）。
 *
 * fail-open 三态（照 wip-touched-files.ts 的先例 —— 探针坏掉不能把整条交付链打死）：
 *   - 判不了（工作区不在 / 不是 git 仓 / 读不出基点）⇒ 放行并留原因（**不猜**）；
 *   - 零改动（工作区干净、HEAD == 基点）⇒ 放行 —— 零改动是 `zero_change` 门禁自己的口径，
 *     本守卫**不重复管、不改它的文案**（维持现状）；
 *   - 有新 commit（HEAD != 基点）⇒ 放行。
 *
 * 豁免语义（**复用现有 allow-empty**，不另造旗标）：
 *   `allowEmptyDelivery` 原本只管「零改动交付」（`failed(zero_change)` 的豁免）；
 *   本守卫把同一枚旗标的语义**延伸**为「本单允许没有提交」—— 零改动交付与
 *   「改动留在未提交工作区」的交付都由它豁免。派单脚本的 `--allow-empty-delivery`
 *   透传的就是这一个字段（见 scripts/stratix-dispatch.py）。
 *
 * 禁止事项：**只读** —— 只跑 `rev-parse HEAD` 与 `status --porcelain`；
 *   不 commit、不 add、不 stash、不 checkout、不 reset、不改登记处；
 *   判不了绝不冒充「有提交」（判不了 ≠ 判没了）。
 */

import { spawnSync } from 'child_process';

import { readTaskWorkspaceRegistry } from '../../app/services/task-workspace-lifecycle-node';
import type {
  DeliveryCommitGateReason,
  DeliveryCommitGateVerdict,
  DeliveryCommitGateProbe,
} from '../mcp/types';

/** 单次 git 调用的超时 —— 与工作区生命周期探针同值（10s）。 */
export const DELIVERY_COMMIT_GIT_TIMEOUT_MS = 10_000;
/** git 探针的一次运行结果（status null = 没跑成 = 判不了）。 */
export interface DeliveryCommitGitResult {
  readonly status: number | null;
  readonly stdout: string;
}

/**
 * 可注入的 git 运行口（测试注入替身，不碰真仓）。
 * 形状与 wip-touched-files.ts 的 WipGitRunner 同族：真实现用 spawnSync 同参数表。
 */
export type DeliveryCommitGitRunner = (
  args: readonly string[],
  cwd: string,
) => DeliveryCommitGitResult;

/** 生产探针的创建选项。 */
export interface DeliveryCommitGateOptions {
  /** 工作区登记处所在的数据目录（读 task-workspaces/registry.json 用）。 */
  readonly dataDir: () => string;
  /**
   * 任务合同的豁免位读口（可选注入）：给 true ⇒ 本单允许没有提交。
   * 生产装配给的是**世界态里的活任务合同**（`task.workspace.delivery.allowEmptyDelivery`）；
   * 不给 ⇒ 回落到登记处条目自带的合同（同一份合同的另一份落点）。
   */
  readonly resolveAllowEmptyDelivery?: (taskId: string) => boolean | undefined;
  /** 测试注入的 git 运行替身（不给 = 真 spawnSync）。 */
  readonly gitRunner?: DeliveryCommitGitRunner;
  /** 结构化日志（探针失败留痕用；缺省静默）。 */
  readonly logger?: (message: string) => void;
}

/** 放行原因的口径（人话 + 机器都能读）。 */
export const DELIVERY_COMMIT_GATE_REASONS = {
  /** 有新提交 ⇒ 放行。 */
  committed: 'committed',
  /** 调用方显式豁免（allowEmptyDelivery）⇒ 放行。 */
  exempted: 'exempted',
  /** 工作区干净（零改动）⇒ 放行（zero_change 门禁自己管）。 */
  clean_workspace: 'clean_workspace',
  /** 判不了（探针缺席 / 工作区不在 / 不是 git 仓）⇒ 放行并留原因。 */
  probe_unavailable: 'probe_unavailable',
} as const satisfies Record<string, DeliveryCommitGateReason>;

/** 未提交改动清单的回执封顶（超大清单不能撑爆 MCP 回执）。 */
export const DELIVERY_COMMIT_DIRTY_PATHS_CAP = 50;

/**
 * 纯判定（**无 IO**）：三条判据的裁决只有这一份实现，单测钉死的就是它。
 *
 * why 单独成纯函数：探针那侧要跑 git、要读登记处，单测里替身一多就容易把
 * 「判据」和「取数」搅在一起 —— 判据必须是**读得懂**的一段代码。
 */
export function decideDeliveryCommitGate(input: {
  readonly taskId: string;
  readonly headCommit: string | null;
  readonly baseCommit: string | null;
  readonly dirtyPaths: readonly string[];
  readonly allowEmptyDelivery: boolean;
}): DeliveryCommitGateVerdict {
  const base = {
    headCommit: input.headCommit,
    baseCommit: input.baseCommit,
    dirtyPaths: input.dirtyPaths,
  };
  // 判不了 ⇒ 放行（不猜；后果由既有门禁兜住）。
  if (input.headCommit === null || input.baseCommit === null) {
    return {
      ...base,
      ok: true,
      reason: DELIVERY_COMMIT_GATE_REASONS.probe_unavailable,
      message: null,
      hint: null,
    };
  }
  // 有新提交 ⇒ 放行。
  if (input.headCommit !== input.baseCommit) {
    return {
      ...base,
      ok: true,
      reason: DELIVERY_COMMIT_GATE_REASONS.committed,
      message: null,
      hint: null,
    };
  }
  // 显式豁免 ⇒ 放行（零改动交付与未提交交付都由它豁免）。
  if (input.allowEmptyDelivery) {
    return {
      ...base,
      ok: true,
      reason: DELIVERY_COMMIT_GATE_REASONS.exempted,
      message: null,
      hint: null,
    };
  }
  // 零改动 ⇒ 放行（zero_change 门禁自己的口径，本守卫不重复管）。
  if (input.dirtyPaths.length === 0) {
    return {
      ...base,
      ok: true,
      reason: DELIVERY_COMMIT_GATE_REASONS.clean_workspace,
      message: null,
      hint: null,
    };
  }
  // 三条判据同时成立 ⇒ 拒绝收付。
  const shown = input.dirtyPaths.slice(0, 10);
  const more = input.dirtyPaths.length > shown.length ? ` 等 ${input.dirtyPaths.length} 个文件` : '';
  return {
    ...base,
    ok: false,
    reason: 'uncommitted_workspace',
    message:
      `任务「${input.taskId}」的交付被拒：工作区还压着 ${input.dirtyPaths.length} 个未提交改动` +
      `（${shown.join('、')}${more}），但 HEAD 仍停在登记基点 ${input.baseCommit}（没有新增 commit）`,
    hint:
      '如何正确交付：在任务工作区里 git add <改动> && git commit（改动必须落成提交才算交付），' +
      '然后重新调 stratix_task_complete；若本单确实允许零改动 / 不落提交，让派单方在合同里带 ' +
      'allowEmptyDelivery（派单脚本的 --allow-empty-delivery）显式豁免。',
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGitSync(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number },
): DeliveryCommitGitResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    // 超时被杀时 status 为 null 且 error 非空 ⇒ 统一落成「没跑成」（判不了）。
    if (result.error && result.status === null) return { status: null, stdout: '' };
    return { status: result.status, stdout: result.stdout ?? '' };
  } catch {
    return { status: null, stdout: '' };
  }
}

/**
 * 解析 `git status --porcelain -z` 的输出 → 未提交改动的文件清单。
 *
 * why 用 `-z`：NUL 分隔的路径不走 core.quotePath 的转义（非 ASCII 文件名原样出来，
 * 人能直接看懂是哪几个文件）。改名 / 复制条目（X 或 Y 是 R / C）在 `-z` 下多跟一个
 * NUL 结尾的**原路径**，这里成对吃掉，只留新路径。
 */
export function parsePorcelainDirtyPaths(stdout: string): readonly string[] {
  const tokens = stdout.split('\0').filter((token) => token.length > 0);
  const paths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    // 条目形状：XY<空格><路径>；路径从第 3 个字符起。
    const status = token.slice(0, 2);
    const path = token.slice(3).trim();
    if (path.length > 0) paths.push(path);
    // 改名 / 复制：下一个 token 是原路径（`-z` 下 NUL 分隔），成对吃掉。
    if (status.includes('R') || status.includes('C')) index += 1;
  }
  return paths;
}

/**
 * 造一个生产探针（组合根用）。契约：
 *   - **只读**：全部 git 调用都是问询（rev-parse / status），零写入零引用变更；
 *   - **fail-open**：判不出一律放行并留原因（不猜，也不因为探针坏把交付链打死）；
 *   - **零改动不改口径**：零改动放行（zero_change 门禁自己判），本守卫只管
 *     「有未提交改动却没有任何新 commit」这一种形状。
 */
export function createDeliveryCommitGateNode(
  options: DeliveryCommitGateOptions,
): DeliveryCommitGateProbe {
  const gitOptions = {
    timeoutMs: DELIVERY_COMMIT_GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  };
  const log = options.logger ?? (() => undefined);
  const runGit = options.gitRunner ?? ((args: readonly string[], cwd: string) => runGitSync(cwd, args, gitOptions));

  const unavailable = (
    taskId: string,
    reason: string,
    headCommit: string | null = null,
    baseCommit: string | null = null,
  ): DeliveryCommitGateVerdict => {
    log(`[delivery-commit-gate] ${taskId}：${reason} —— 判不了，放行（不猜）`);
    return {
      ok: true,
      reason: DELIVERY_COMMIT_GATE_REASONS.probe_unavailable,
      message: null,
      hint: null,
      headCommit,
      baseCommit,
      dirtyPaths: [],
    };
  };

  return async (input: { readonly taskId: string }): Promise<DeliveryCommitGateVerdict> => {
    let entry: Awaited<ReturnType<typeof readTaskWorkspaceRegistry>>[number] | undefined;
    try {
      const registry = await readTaskWorkspaceRegistry(options.dataDir());
      entry = registry.find((item) => item.taskId === input.taskId);
    } catch (error) {
      return unavailable(input.taskId, `登记处读取失败：${describe(error)}`);
    }
    if (!entry) return unavailable(input.taskId, '登记处里没有这条任务的工作区条目');
    if (!entry.directory) return unavailable(input.taskId, '登记条目没有工作区目录');
    if (!entry.baseCommit) return unavailable(input.taskId, '登记条目没有基点提交');

    // 豁免位：世界态的活合同（注入读口）优先，登记条目自带的合同兜底 ——
    // 两者都是**同一份派单合同**的两份落点，任一为真都算调用方显式放行。
    const injected = options.resolveAllowEmptyDelivery?.(input.taskId);
    const allowEmptyDelivery =
      injected === true || entry.delivery?.allowEmptyDelivery === true;

    const head = runGit(['rev-parse', 'HEAD'], entry.directory);
    if (head.status !== 0) {
      return unavailable(
        input.taskId,
        `读不出工作区 HEAD（git 退出码 ${head.status}）`,
        null,
        entry.baseCommit,
      );
    }
    const headCommit = head.stdout.trim();
    if (headCommit.length === 0) {
      return unavailable(input.taskId, '工作区 HEAD 是空串', null, entry.baseCommit);
    }

    const status = runGit(['status', '--porcelain', '-z'], entry.directory);
    if (status.status !== 0) {
      return unavailable(
        input.taskId,
        `读不出工作区状态（git 退出码 ${status.status}）`,
        headCommit,
        entry.baseCommit,
      );
    }
    const dirtyPaths = parsePorcelainDirtyPaths(status.stdout);

    return decideDeliveryCommitGate({
      taskId: input.taskId,
      headCommit,
      baseCommit: entry.baseCommit,
      dirtyPaths: dirtyPaths.slice(0, DELIVERY_COMMIT_DIRTY_PATHS_CAP),
      allowEmptyDelivery,
    });
  };
}
