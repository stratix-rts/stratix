/**
 * 文件职责：`stratix_reconcile_report` MCP 工具（task_1797418339990_4 · §6.3② 只读读口）——
 *   跨重启工作区对账（restore 对账）最近一次报告的只读快照读口。
 *
 * 输入：无参数；数据面 = McpHost 的可选端口 `taskReconcileReport`（组合根在 restore 对账后
 *   持有的有界内存快照，mcp/reconcile-report.ts 同一份形状）。
 * 输出：统一信封回执（ok.data = ReconcileReportSnapshot）或 McpToolError（失败信封）。
 * 禁止事项：
 *   1. 新增错误码 —— 附录 A 总表是关死的（§5.4），本工具只复用
 *      invalid_arguments / internal_error 两个既有码；
 *   2. 工具层零 fs —— 读的就是端口给的内存快照（审计 jsonl 是判死通道自己的留痕，不读）；
 *   3. 不造默认值 —— 端口缺席或快照为 null（本进程尚未跑过对账）⇒ 如实报 internal_error，
 *      绝不回一份空报告冒充「对过账且一切一致」。
 *
 * @since task_1797418339990_4
 */

import { McpToolError, ok, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

export const reconcileReportTool: ToolSpec = {
  name: 'stratix_reconcile_report',
  domain: 'task',
  verb: 'report',
  order: 3.46,
  readOnly: true,
  errors: ['invalid_arguments', 'internal_error'],
  description: [
    '跨重启工作区对账（restore 对账）最近一次报告的只读快照：六个判定桶里对外可见的四桶 —— 判死（deaths）/ 打捞（rescues）/ 孤儿（orphans）/ 回收建议（reclaim_suggestions）—— 加统计计数与起止时刻。',
    '何时用：开机对账跑完后想看「谁被判死了 / 谁被打了捞 / 哪些工作区成了孤儿、回收口径给了什么建议」时用它；何时不用：单份任务的判死回执与三方证据用 stratix_task_status 的 reconcile_death 字段（同一批判死在那边有逐条回执），要**现在**重新对一遍账 —— 本工具只回最近一次开机对账的快照，不触发新对账。',
    '怎么用：无参数，直接调；回执是最近一次对账的全景投影（deaths / rescues / orphans / reclaim_suggestions 四桶各 ≤200 条，超出裁最旧并置 truncated=true 如实标注）；本进程从未跑过对账（stdio 等宿主）时如实报 internal_error，不回空报告。',
    '边界：只读 —— 不触发对账、不判死、不回收、不写任何文件；快照是组合根在 restore 对账结束后留下的内存投影，回收建议只是建议（action=skip 照列），真回收仍走既有受控通道，本工具绝不代办。',
    '错误：internal_error（本进程没有对账报告读口或尚未跑过对账 —— stdio 等宿主）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {},
    required: [],
  },
  async handler(_args, host) {
    const readReport = host.taskReconcileReport;
    if (!readReport) {
      throw new McpToolError('internal_error', '本进程没有对账报告读口（stdio 等宿主没接对账通道）', {
        hint: '对账在带执行环的 service 宿主开机时自动跑；本端点没接这个读口 ⇒ 没有可回的报告，不冒充',
      });
    }
    const snapshot = await readReport();
    if (!snapshot) {
      throw new McpToolError('internal_error', '本进程尚未跑过跨重启工作区对账（还没有报告）', {
        hint: 'restore 对账在本进程开机时自动跑一次；还没跑过 ⇒ 没有报告可回，不回空报告冒充对过账',
      });
    }
    return toToolResult(ok(snapshot));
  },
};
