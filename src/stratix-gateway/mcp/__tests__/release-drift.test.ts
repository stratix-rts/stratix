/**
 * 文件职责：`stratix_release_drift` 发版漂移只读面的契约测试（@since task_1797886721654_14）——
 *   派单目标③「契约测试钉两态形状」：
 *     ① **落后两合并态** —— 回执七键恒在；清单两条（短 sha + subject 摘要）；计数 2；in_sync=false；
 *     ② **完全同步态** —— 清单空数组、计数 0、in_sync=true；**七键形状与落后态逐字同构**（零回归）；
 *     ③ 端口缺席 / 探针失败 ⇒ internal_error（绝不回「清单为空 + 计数 0」冒充同步）；
 *     ④ 只读性守卫 —— readOnly=true、错误码只复用附录 A 既有码、compact 投影后七键一个不少。
 *
 * 输入：假 git 执行器（注入探针）+ 真形状快照夹具；读取走完整工具协议路径
 *   （releaseDriftTool.handler → McpHost 端口 → 结构化信封）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真跑 git（仓库当前状态会随别的 agent 前移 ⇒ 断言会飘）；
 *   2. 不打桩投影 —— 快照投影走真实现（service/release-drift-node.ts）；
 *   3. handler 返回信封一律按结构化信封拆包（structuredContent as …）。
 */

import { compactToolResult } from '../compact';
import { createCoreMcpHost } from '../context';
import type { McpSuccessEnvelope } from '../envelope';
import { buildToolRegistry } from '../registry';
import { DEFAULT_MCP_TOOLS } from '../server';
import { releaseDriftTool } from '../tools/release';
import {
  createReleaseDriftNode,
  type ReleaseDriftGitRunner,
  type ReleaseDriftSnapshot,
} from '../../service/release-drift-node';

const RUNTIME_SHA = '1111111111111111111111111111111111111111';
const ORIGIN_SHA = '2222222222222222222222222222222222222222';

/** 假 git 执行器：只认 rev-parse / merge-base / log 三类只读命令。 */
function fakeGit(state: {
  readonly runtimeSha: string | null;
  readonly originSha: string | null;
  readonly masterSha: string | null;
  readonly merges: string;
}): ReleaseDriftGitRunner {
  return async (args) => {
    const sub = args[0] ?? '';
    if (sub === 'rev-parse') {
      const revision = args[args.length - 1] ?? '';
      let sha: string | null = null;
      if (revision.startsWith('refs/remotes/origin/master')) sha = state.originSha;
      else if (revision.startsWith('refs/heads/master')) sha = state.masterSha;
      else sha = state.runtimeSha;
      return sha === null
        ? { status: 1, stdout: '', stderr: 'fatal: unknown revision' }
        : { status: 0, stdout: `${sha}\n`, stderr: '' };
    }
    if (sub === 'merge-base') return { status: 1, stdout: '', stderr: '' };
    if (sub === 'log') return { status: 0, stdout: state.merges, stderr: '' };
    throw new Error(`假执行器收到未预期的 git 子命令：${sub}`);
  };
}

/** 造一个挂了漂移读口的宿主（读口给的是真探针 —— 投影走真实现）。 */
function makeHost(state: {
  readonly runtimeSha: string | null;
  readonly originSha: string | null;
  readonly masterSha: string | null;
  readonly merges: string;
  readonly runtimeCommit: string | null;
}) {
  const node = createReleaseDriftNode({
    runtimeCommit: state.runtimeCommit,
    runGit: fakeGit(state),
  });
  return createCoreMcpHost({
    releaseDrift: () => node.drift(),
  } as Parameters<typeof createCoreMcpHost>[0]);
}

/** 调工具拆信封（成功信封取 data；失败信封以 McpToolError 抛出）。 */
async function callDrift(
  host: ReturnType<typeof makeHost>,
): Promise<ReleaseDriftSnapshot> {
  const result = (await releaseDriftTool.handler({}, host)) as {
    structuredContent: McpSuccessEnvelope<ReleaseDriftSnapshot>;
  };
  const envelope = result.structuredContent as unknown as {
    ok: boolean;
    data: ReleaseDriftSnapshot;
  };
  return envelope.data;
}

describe('stratix_release_drift：两态形状（task_1797886721654_14）', () => {
  it('① 落后两合并态：七键恒在；清单两条（短 sha + subject）；计数 2；in_sync=false', async () => {
    const host = makeHost({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      runtimeCommit: RUNTIME_SHA,
      merges: 'aaaa1111\tmerge(m78-R2.1): 并入 m78 返修\nbbbb2222\tmerge(m45): 并入 m45 入口\n',
    });
    const data = await callDrift(host);
    expect(data).toEqual({
      runtime_commit: RUNTIME_SHA,
      origin_master_commit: ORIGIN_SHA,
      origin_master_source: 'refs/remotes/origin/master',
      behind_merge_count: 2,
      behind_merges: [
        { sha: 'aaaa1111', subject: 'merge(m78-R2.1): 并入 m78 返修' },
        { sha: 'bbbb2222', subject: 'merge(m45): 并入 m45 入口' },
      ],
      behind_merges_truncated: false,
      in_sync: false,
    });
  });

  it('② 完全同步态：清单空数组、计数 0、in_sync=true；键集与落后态逐字同构（零回归）', async () => {
    const behind = await callDrift(makeHost({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      runtimeCommit: RUNTIME_SHA,
      merges: 'aaaa1111\tmerge(m78-R2.1): 并入 m78 返修\n',
    }));
    const synced = await callDrift(makeHost({
      runtimeSha: ORIGIN_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      runtimeCommit: ORIGIN_SHA,
      merges: '',
    }));
    expect(synced.behind_merges).toEqual([]);
    expect(synced.behind_merge_count).toBe(0);
    expect(synced.behind_merges_truncated).toBe(false);
    expect(synced.in_sync).toBe(true);
    expect(Object.keys(synced).sort()).toEqual(Object.keys(behind).sort());
    expect(Object.keys(synced).sort()).toEqual([
      'behind_merge_count',
      'behind_merges',
      'behind_merges_truncated',
      'in_sync',
      'origin_master_commit',
      'origin_master_source',
      'runtime_commit',
    ]);
  });

  it('③ 端口缺席（stdio 等宿主）⇒ internal_error，不回空清单冒充同步', async () => {
    const host = createCoreMcpHost();
    await expect(releaseDriftTool.handler({}, host)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('③ 探针失败（没有可比对基线）⇒ internal_error，不回「清单为空 + 计数 0」', async () => {
    const host = makeHost({
      runtimeSha: null,
      originSha: null,
      masterSha: null,
      runtimeCommit: null,
      merges: '',
    });
    await expect(releaseDriftTool.handler({}, host)).rejects.toMatchObject({
      code: 'internal_error',
      details: { reason: 'runtime_commit_unknown' },
    });
  });

  it('④ 只读性守卫：readOnly=true、错误码只复用附录 A 既有码、注册表可取到', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const tool = registry.getTool('stratix_release_drift');
    expect(tool).toBeDefined();
    expect(tool?.domain).toBe('release');
    expect(tool?.verb).toBe('drift');
    expect(tool?.order).toBe(33.5);
    expect(tool?.readOnly).toBe(true);
    expect(tool?.errors).toEqual(['invalid_arguments', 'internal_error']);
    // 回执键方言：返回键 snake_case（docs/MCP-SPEC.md §2.0.1 口径）。
    expect(tool?.name).toBe('stratix_release_drift');
  });

  it('④ compact 投影后七键一个不少（成功路径无可空键 —— 投影不丢键）', async () => {
    const host = makeHost({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      runtimeCommit: RUNTIME_SHA,
      merges: 'aaaa1111\tmerge(m78-R2.1): 并入 m78 返修\n',
    });
    const result = await releaseDriftTool.handler({}, host);
    const compacted = compactToolResult(result);
    const envelope = compacted.structuredContent as unknown as {
      ok: boolean;
      data: Record<string, unknown>;
    };
    expect(Object.keys(envelope.data).sort()).toEqual([
      'behind_merge_count',
      'behind_merges',
      'behind_merges_truncated',
      'in_sync',
      'origin_master_commit',
      'origin_master_source',
      'runtime_commit',
    ]);
  });
});
