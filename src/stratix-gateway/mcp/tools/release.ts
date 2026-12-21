/**
 * 文件职责：`stratix_release_drift` MCP 工具（@since task_1797886721654_14 · release 域**只读面**）——
 *   运行中实例的提交 vs origin/master 的**落后合并清单**（发版漂移可观测的查询面）。
 *
 * 事故背景（2026-12-22 实证）：04:18 实例重启到 aaa92507 后 30 分钟内 master 又并了
 *   m78-R2.1(078b9a21) 与 m45(5f32c790)，运行实例落后 2 合并；父会话只能手 curl /api/health
 *   对照 git log 才发现 —— 「合并后第一空窗换新版」纪律没有产品支撑。
 *
 * 输入：无参数。数据面 = McpHost 的可选端口 `releaseDrift`（组合根持有的只读 git 探针，
 *   见 src/stratix-gateway/service/release-drift-node.ts）。
 * 输出：统一信封回执（ok.data = ReleaseDriftSnapshot）或 McpToolError（失败信封）。
 * 禁止事项：
 *   1. 新增错误码 —— 附录 A 总表是关死的（§5.4），本工具只复用 invalid_arguments / internal_error；
 *   2. 工具层零 fs / 零子进程 —— git 只读命令在 service 层探针里跑，工具层只投影端口给的快照；
 *   3. **不自动重启、不改任何 git 引用** —— 只读可观测；执行面归 stratix_release_deploy；
 *   4. 不造默认值 —— 端口缺席 / 探针失败 ⇒ 如实报 internal_error，绝不回「清单为空 + 计数 0」
 *      冒充「同步」。
 *
 * why 另立只读面而不是并进既有报告：
 *   - stratix_reconcile_report 是**开机一次性内存快照**（各桶 ≤200 截断），语义是「对账结论书」；
 *     漂移必须**随 origin/master 前移而变**（活事实），快照面不承载；
 *   - /api/health 面有显式 O(1) 承诺（src/stratix-gateway/service/health-routes.ts 文件头：
 *     不跑 git、不进请求热路径），加 git 查询会破该承诺；
 *   - world_snapshot 的 `server` 段语义是「哪个构建 / 何时起 / 几件工具」，塞漂移字段偏离该段定位；
 *   - stratix_release_deploy 是**写面**（readOnly=false），漂移查询必须另立只读面。
 *
 * @since task_1797886721654_14
 */

import { McpToolError, ok, toToolResult } from '../envelope';
import type { ReleaseDriftOutcome, ReleaseDriftSnapshot } from '../../service/release-drift-node';
import type { McpHost, ToolSpec } from '../types';

export const releaseDriftTool: ToolSpec = {
  name: 'stratix_release_drift',
  domain: 'release',
  verb: 'drift',
  order: 33.5,
  readOnly: true,
  errors: ['invalid_arguments', 'internal_error'],
  argumentContract: '无参数。',
  description: [
    '发版漂移只读面：运行中实例的提交（与 GET /api/health 的 health.commit 同源）vs origin/master 的落后合并清单 —— 落后几个合并、分别是谁，一眼看清。',
    '何时用：编排链收尾想确认「跑着的实例是不是已经落后主线了」、或怀疑「派新单时带的还是旧语义」时用它；何时不用：只想知道实例现在跑的是哪个提交（GET /api/health 的 health.commit 就够，不必拉清单）、要真的把实例切到新提交（那是 stratix_release_deploy 的执行面 —— 本工具只读，绝不重启）。',
    '怎么用：无参数，直接调；回执七键恒在：runtime_commit（实例运行提交）/ origin_master_commit（基线提交）/ origin_master_source（基线取自哪条引用：refs/remotes/origin/master 或 refs/heads/master，就新者胜）/ behind_merge_count（落后的合并提交数，全量计数）/ behind_merges（落后合并清单：短 sha + subject 摘要，最多 20 条）/ behind_merges_truncated（清单被上限裁过）/ in_sync（实例提交与基线提交是否逐字相同）。',
    '边界：只读 —— 不 fetch（远端追踪引用保持原样，基线是**本地已知的** origin/master，不是远端实时状态；想要远端实时请人工 fetch）、不重启、不改任何文件与 git 引用；清单口径 = 基线首父链上并进来的合并提交（master 并了谁 —— 发版漂移的计数单位），最多回 20 条，超出置 behind_merges_truncated=true（如实标注残缺，不冒充全景）。',
    '错误：internal_error（本进程没有漂移读口 —— stdio 等宿主；或本仓没有 master 引用、没有可比对的基线；或实例提交不在本仓里 —— 这几种都如实报「算不出」，不回空清单冒充同步）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {},
    required: [],
  },
  async handler(_args, host) {
    const readDrift = host.releaseDrift;
    if (!readDrift) {
      throw new McpToolError('internal_error', '本进程没有发版漂移读口（stdio 等宿主没接 git 探针）', {
        hint: '漂移读口接在带执行环的 service 宿主上；本端点没接这个读口 ⇒ 没有可比对的基线，不冒充同步',
      });
    }
    const outcome = await readDrift();
    if (!outcome.ok) {
      throw new McpToolError('internal_error', outcome.message, {
        retryable: false,
        ...(outcome.hint !== undefined ? { hint: outcome.hint } : {}),
        details: { reason: outcome.reason },
      });
    }
    const snapshot: ReleaseDriftSnapshot = outcome.snapshot;
    return toToolResult(ok(snapshot));
  },
};
