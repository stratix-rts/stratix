/**
 * 文件职责：**run-scoped tool policy / MCP grant 的推导与票台**（AGENT-COMPAT §8 P1-1）——
 *   每条任务运行（run）按它的**交付合同**（TaskDeliveryContract）推导出最小工具面
 *   （run tool policy）与 MCP grant（worker 可见工具面），run 结束即失效。
 *
 * 输入：合同纯数据（allowedPaths / forbiddenPaths / verificationCommands / instance）
 *   + 显式注入的时钟。输出：policy / grant 快照与「run 是否在册」的判定。
 * 禁止事项：
 *   1. IO —— 票台纯内存、零 IO（core 铁律）。合同 → policy/grant 是**纯函数**，
 *      读文件 / 进程等 IO 留在 gateway 侧（本文件不碰 fs / child_process）；
 *   2. 无界增长 —— 在册 run 有上限（MAX_RUN_POLICIES），每次写入顺带回收终态 run；
 *   3. 跨 run 泄漏 —— 每个 run 的面只由**它自己的合同**推导：同一时刻并发两个 run
 *      （合同不同）互不可见、互不覆盖（票台按 taskId 分桶，查询必须带 taskId）；
 *   4. 缓存目录继承 —— 这里没有「全局当前面」这个概念：不存默认面、不做回落。
 *      新 run 必须从合同重新推导；查一个不在册的 taskId 恒得 null（拿不到旧面）；
 *   5. 起 定时器 —— core 不持长驻资源，失效由终态事件顺带触发（endRun）。
 *
 * ============ 合同 → 工具面的推导口径 ============
 * 合同三件套各有语义（docs/MISSION-GOVERNANCE.md §派单合同一致性预检）：
 *   - allowedPaths（**必填非空**）：worker 可写的仓内路径 —— 推导 policy 的文件面；
 *   - forbiddenPaths（缺省 []）：叠加在 allowed 之上的显式黑名单 —— 推导 policy 的拒绝面；
 *   - verificationCommands（**必填非空**）：门禁要在 worktree 里真实执行的验收命令 ——
 *     推导 grant 的验证面（bash 类工具放行验收命令所需的最小运行面）；
 *   - 实例（instanceId）：副本口径 —— grant 带上，worker 只对**派单时的那个实例**说话。
 * 合同缺席（无 workspace / 无 delivery）⇒ 推导不出最小面 ⇒ **不签发**（null）：
 *   宁可没有工具面，也不按全局兜底放行 —— 那正是「缓存目录继承权限」的反面。
 *
 * ============ policy 与 grant 的分工 ============
 *   - **run tool policy**（RunToolPolicy）：这一轮 run 允许触碰的路径面 ——
 *     allowed / denied 两个清单 + 纯函数判定（isPathAllowed，与 G2 写范围审计同一把尺）。
 *   - **MCP grant**（RunMcpGrant）：worker 会话在这一轮可见 / 可调的 MCP 工具面 ——
 *     静态 worker 白名单（mcp/worker.ts 的十件）为**上界**，合同推导出**验证面**后
 *     逐件按需放行；grant 一次性给出（`grantToken` 一次性回执给签发方），
 *     run 结束（endRun）后 `resolveRunGrant` 恒 null —— 拿不到旧面。
 *
 * 消费方（现状）：组合根（stratix-gateway/service/boot.ts）订阅 task.* 生命周期事件，
 *   running 时推导并登记，终态时失效；执行环 / MCP 面据此按 run 取面。
 *
 * @since AGENT-COMPAT §8 P1-1（task_1797533242832_13）。
 * @since task-engine-extract-s2：本模块自 core/task/run-policy.ts **原样迁入**本包
 *   （合同 → policy/grant 的纯推导 + 纯内存票台；依赖改指向包内模块，判定逻辑逐字未动）。
 */

import { matchesPathPrefix } from './delivery-gates';
import { isTerminalTaskStatus } from './task-machine';
import type { TaskDeliveryContract, TaskStatus } from './types';

/** run tool policy 在册上限（与 task-claim-credential 的 MAX 512 同量级 —— 世界态任务上限是 100）。 */
export const MAX_RUN_POLICIES = 256;
/** 一次性 grant 回执的随机字节数（256 位）。 */
const RUN_GRANT_SECRET_BYTES = 32;

/**
 * worker 会话的 MCP 工具面上界（= mcp/worker.ts 的白名单**语义副本**）。
 *
 * why 抄成语义副本而不是 import：core 零依赖铁律 —— core 不 import gateway 层
 *   （分层方向：gateway → core，反向 import 会把整条 MCP 工具链拖进 core 的依赖图）。
 *   两份清单漂移的防线在**守卫测试**（run-policy.test.ts 钉「上界不许超出 worker 白名单」）
 *   与 worker.ts 装配期断言（白名单里有未注册工具当场抛）—— 三处同一词表、一处测试钉死。
 */
export const RUN_MCP_GRANT_TOOL_UPPER_BOUND: readonly string[] = [
  'stratix_task_enqueue',
  'stratix_task_claim',
  'stratix_task_heartbeat',
  'stratix_task_status',
  'stratix_task_result',
  'stratix_task_events',
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
  'stratix_context_get',
];

/**
 * 一次 run 的工具面快照（**纯数据**）—— 由合同推导，run 结束即失效。
 */
export interface RunToolPolicy {
  /** 本 run 允许写入的路径前缀（= 合同 allowedPaths 原序原值；缺合同不签发）。 */
  readonly allowedPaths: readonly string[];
  /** 本 run 的显式拒绝前缀（= 合同 forbiddenPaths，缺省 []）。 */
  readonly forbiddenPaths: readonly string[];
  /** 验收命令清单（= 合同 verificationCommands 原序原值）。 */
  readonly verificationCommands: readonly string[];
  /** 派单时的实例（副本口径；无实例为 null）。 */
  readonly instanceId: string | null;
}

/**
 * 一次 run 的 MCP grant（**纯数据** + 一次性回执）—— run 结束即失效。
 */
export interface RunMcpGrant {
  /** 这条 run（taskId 是票台主键；grant 永远只对这一个任务有效）。 */
  readonly taskId: string;
  /** 放行的 MCP 工具名（⊂ worker 白名单；按合同推导，空面 = 合法但零放行）。 */
  readonly tools: readonly string[];
  /** 派单时的实例（副本口径）。 */
  readonly instanceId: string | null;
  /** 签发时刻（epoch ms；注入时钟）。 */
  readonly issuedAt: number;
  /** 一次性回执明文（只在这里出现这一次；票台不留明文）。 */
  readonly grantToken: string;
}

/** 票台在册记录（policy + grant 一条一条；不含明文）。 */
interface RunPolicyRecord {
  readonly taskId: string;
  readonly policy: RunToolPolicy;
  readonly grant: RunMcpGrant;
  /** 终态时刻（endRun 写入）；null = 还在跑。 */
  readonly endedAt: number | null;
}

/** 票台构造入参 —— 只收纯数据与注入时钟，不读环境。 */
export interface RunPolicyRegistryOptions {
  /** 时钟（缺省 Date.now；测试注入定格时钟）。 */
  readonly now?: () => number;
  /** 随机源（缺省 node:crypto randomBytes；测试注入确定序列）。 */
  readonly randomToken?: () => string;
}

/** 合同 → run tool policy 的**纯推导**（不签发、不登记 —— 组合根拆开用）。 */
export function deriveRunToolPolicy(
  contract: TaskDeliveryContract,
  instanceId: string | null = null,
): RunToolPolicy {
  return {
    allowedPaths: [...contract.allowedPaths],
    forbiddenPaths: [...(contract.forbiddenPaths ?? [])],
    verificationCommands: [...contract.verificationCommands],
    instanceId,
  };
}

/** 一份推导好的 policy → MCP grant 的工具面（**纯推导**：验证面按需放行）。 */
export function deriveRunGrantTools(policy: RunToolPolicy): readonly string[] {
  const tools: string[] = [];
  // 结局面三件：worker 报结局的协议工具（worker 协议 = 显式 complete / fail / question）。
  //   为什么不按合同裁它们：worker 没有报结局通道 = 任务永远收不了尾 —— 最小面也必须含这三件，
  //   否则「最小」就变成「不可用」。
  for (const name of ['stratix_task_complete', 'stratix_task_fail', 'stratix_task_question'] as const) {
    tools.push(name);
  }
  // 验证面：合同给了验收命令（门禁要在 worktree 真跑）⇒ worker 需要状态 / 事件面确认门禁结果。
  //   缺合同 / 空命令清单 ⇒ 不放行（与 policy 同一条「宁缺不兜底」口径）。
  if (policy.verificationCommands.length > 0) {
    tools.push('stratix_task_status', 'stratix_task_events');
  }
  // 心跳：续租属于 worker 会话的生存件（与结局三件同理，没有它长任务会被租约过期打断）。
  tools.push('stratix_task_heartbeat');
  return tools;
}

/**
 * 路径判定：候选路径在本 run 的 policy 里**允许**吗？
 * 判据与 G2 写范围审计同一把尺（matchesPathPrefix，段前缀包含或精确相等）：
 *   - 命中 forbiddenPaths ⇒ 拒（黑名单优先于白名单）；
 *   - 命中 allowedPaths ⇒ 许；
 *   - 都不命中 ⇒ 拒（白名单外一律拒 —— 与写范围门禁同一条纪律）。
 * 纯函数：判定只看这份快照，不看票台、不看其它 run —— 两个并发 run 各判各的。
 */
export function isRunPathAllowed(policy: RunToolPolicy, candidate: string): boolean {
  if (policy.forbiddenPaths.some((prefix) => matchesPathPrefix(candidate, prefix))) return false;
  return policy.allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
}

/**
 * 一次任务运行的工具面票台（纯内存、零 IO）。
 *
 * 生命周期：`beginRun`（任务进 running）登记 → 并发期间 `resolveRunPolicy` /
 *   `resolveRunGrant` 只对在册 run 给面 → `endRun`（终态）失效 → 之后查询恒 null。
 * `sweep`：回收已终态的记录（超出上限时先从最旧的丢起）—— 调用方顺带触发，
 *   票台自己不起定时器（core 铁律）。
 */
export interface RunPolicyRegistry {
  /** 登记（或覆盖）一个 run 的工具面；返回一次性 grant。 */
  beginRun(input: {
    readonly taskId: string;
    readonly policy: RunToolPolicy;
    readonly grantTools?: readonly string[];
  }): RunMcpGrant;
  /** run 结束：失效（在册记录标记终态并被下一次 sweep 回收）。返回是否真的有在册记录。 */
  endRun(taskId: string): boolean;
  /** 查询在册 run 的 policy；不在册 / 已失效 ⇒ null（**拿不到旧面**）。 */
  resolveRunPolicy(taskId: string): RunToolPolicy | null;
  /** 查询在册 run 的 grant；不在册 / 已失效 ⇒ null。 */
  resolveRunGrant(taskId: string): RunMcpGrant | null;
  /** 判定某路径在某 run 下是否允许（不在册 ⇒ false —— 没有面就是全拒）。 */
  isPathAllowed(taskId: string, candidate: string): boolean;
  /** 在册 run 数（运维观测 / 测试断言用）。 */
  size(): number;
  /** 回收已终态的记录；返回本次回收条数。 */
  sweep(): number;
}

/** 缺省随机源（node:crypto；core 零 IO 指的是业务 IO，凭据随机源是标准库内存操作）。 */
function defaultRandomToken(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- core 不走顶层 import node:*，按需取（同 wake-ticket 口径）
  const { randomBytes } = require('node:crypto') as { randomBytes: (n: number) => { toString(encoding: string): string } };
  return randomBytes(RUN_GRANT_SECRET_BYTES).toString('hex');
}

export function createRunPolicyRegistry(options: RunPolicyRegistryOptions = {}): RunPolicyRegistry {
  const now = options.now ?? (() => Date.now());
  const randomToken = options.randomToken ?? defaultRandomToken;
  /** 票台：taskId → 在册记录。按 taskId 分桶 ⇒ 并发 run 互不可见、互不覆盖。 */
  const records = new Map<string, RunPolicyRecord>();

  const sweepExpired = (): void => {
    for (const [taskId, record] of records) {
      if (record.endedAt !== null) records.delete(taskId);
    }
  };

  const evictOldestIfNeeded = (): void => {
    if (records.size < MAX_RUN_POLICIES) return;
    // 上限：从**最旧签发**的丢起（Map 迭代序 = 插入序）。丢在册未终态的 run 是极端 churn 下
    //   的自保（MAX_TASKS = 100 < 上限 256，正常运行到不了这里）。
    const oldest = records.keys().next();
    if (!oldest.done) records.delete(oldest.value);
  };

  return {
    beginRun(input) {
      sweepExpired();
      evictOldestIfNeeded();
      const issuedAt = now();
      const grant: RunMcpGrant = {
        taskId: input.taskId,
        tools: [...(input.grantTools ?? deriveRunGrantTools(input.policy))],
        instanceId: input.policy.instanceId,
        issuedAt,
        grantToken: randomToken(),
      };
      // 覆盖写：同 taskId 重派（返修重开）⇒ 新面替换旧面 —— 旧面即刻消失，不叠加。
      records.set(input.taskId, { taskId: input.taskId, policy: input.policy, grant, endedAt: null });
      return grant;
    },

    endRun(taskId) {
      const record = records.get(taskId);
      if (!record || record.endedAt !== null) return false;
      records.set(taskId, { ...record, endedAt: now() });
      return true;
    },

    resolveRunPolicy(taskId) {
      const record = records.get(taskId);
      return record && record.endedAt === null ? record.policy : null;
    },

    resolveRunGrant(taskId) {
      const record = records.get(taskId);
      return record && record.endedAt === null ? record.grant : null;
    },

    isPathAllowed(taskId, candidate) {
      const policy = this.resolveRunPolicy(taskId);
      return policy !== null && isRunPathAllowed(policy, candidate);
    },

    size() {
      return records.size;
    },

    sweep() {
      const before = records.size;
      sweepExpired();
      return before - records.size;
    },
  };
}

/**
 * 任务相位是否应**触发 run 结束**（终态：completed / failed / cancelled）。
 * 纯函数；组合根在 task.* 终态事件上用它判（不自己抄词表）。
 */
export function isRunEndingStatus(status: TaskStatus): boolean {
  return isTerminalTaskStatus(status);
}
