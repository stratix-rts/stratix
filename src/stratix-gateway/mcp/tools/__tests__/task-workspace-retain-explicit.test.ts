/**
 * 文件职责：**派单边界的 retain 语义**（task_1797610162708_9 · mission_1797604994863_1 修法①）。
 *
 * why 有这条守卫：派单边界过去把「缺省保留」一律物化成 `retain: true` 传下去 ⇒
 *   登记处记成 `retainExplicit = true`（人明确说了「别删」）⇒ 回收判据
 *   （`src/stratix-gateway/service/retained-workspace-reclaim.ts` 的 `retain_explicit` 一道）
 *   把整批工作区误伤成「永不动」（实证：真机 465 条 / 478 条被这道挡下，
 *   根因见 reports/ops/workspace-reclaim-stall.md §3）。
 *
 * 三条钉子（缺省 / 显式 true / 显式 false）：
 *   ① 缺省 ⇒ 请求里**不出现** retain ⇒ 落库 spec 里没有这个键 ⇒ 判据可正常考察；
 *   ② 显式 retain:true ⇒ 原样保留 ⇒ 判据永不动（`retain_explicit`）；
 *   ③ 显式 retain:false ⇒ 原样保留 ⇒ 与缺省同义（判据可考察）。
 *
 * 判据侧用的是**生产判据本体**（`decideRetainedWorkspaceReclaim`），不是复算的第二把尺；
 * 「显式」的算法也照抄登记处那一行（`workspace.retain === true`）。
 */

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

import {
  decideRetainedWorkspaceReclaim,
  type RetainedWorkspaceReclaimFacts,
} from '../../../service/retained-workspace-reclaim';

const NOW = Date.parse('2026-12-19T00:00:00.000Z');
/** 生产判据的默认静默期（retained-workspace-reclaim.ts 的 DEFAULT_RECLAIM_GRACE_MS）。 */
const GRACE_MS = 30 * 60 * 1000;

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '只读调研与交付实现',
      level: 6,
      experience: 0,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

/**
 * 判据事实：照抄登记处那一行「显式保留」的算法。
 *
 * why 这里手抄一行而不是 import：登记处那句在 `prepare()` 内联（不是导出函数），
 *   手抄的那一行必须逐字等于 `task-workspace-lifecycle-node.ts` 的
 *   `const retainExplicit = input.workspace.retain === true;` —— 口径变了这条钉子就该红。
 */
function factsOf(retain: boolean | undefined): RetainedWorkspaceReclaimFacts {
  return {
    registryState: 'retained',
    taskStatus: 'completed',
    retainExplicit: retain === true,
    honorExplicitRetain: true,
    missionPhase: null,
    settledAt: NOW - 2 * 60 * 60 * 1000,
    now: NOW,
    graceMs: GRACE_MS,
    directoryExists: true,
    directoryManaged: true,
    evidenceExists: true,
  };
}

describe('taskAssignTool 工作区 retain 语义（缺省不物化）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    host = createCoreMcpHost({
      store,
      dispatch: (command: HudCommand) => emitCommand(command),
    });
  });

  afterEach(() => stopRuntime());

  /** 派一单；`retain` 传 undefined ⇒ 请求里**不带**这个键。 */
  async function assign(retain?: boolean): Promise<{
    readonly specRetain: boolean | undefined;
    readonly hasRetainKey: boolean;
    readonly receiptRetain: boolean;
  }> {
    const result: ToolCallResult = await taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '只读调研，不修改仓库',
      workspace: retain === undefined ? {} : { retain },
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
    }, host);
    const envelope = result.structuredContent as {
      data: { task_id: string; workspace: { retain: boolean } | null };
    };
    const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
    const spec = task?.workspace;
    return {
      specRetain: spec?.retain,
      hasRetainKey: spec !== undefined && Object.prototype.hasOwnProperty.call(spec, 'retain'),
      receiptRetain: envelope.data.workspace?.retain ?? false,
    };
  }

  it('缺省：不物化 retain（请求与落库 spec 里都没有这个键）', async () => {
    const outcome = await assign();

    // 请求里不出现 retain ⇒ 落库的 spec 里也不该有这个键（不是 retain: undefined 的假键）。
    expect(outcome.hasRetainKey).toBe(false);
    expect(outcome.specRetain).toBeUndefined();

    // 收尾行为一点不变：有效缺省仍是「保留目录」（retainRequested = workspace.retain ?? true）。
    expect(outcome.receiptRetain).toBe(true);
  });

  it('缺省 ⇒ 回收判据可正常考察（不被 retain_explicit 挡下）', async () => {
    const outcome = await assign();
    const decision = decideRetainedWorkspaceReclaim(factsOf(outcome.specRetain));

    expect(decision.action).toBe('reclaim_workspace');
    expect(decision.reason).toBe('terminal_and_evidence_on_disk');
  });

  it('显式 retain:true ⇒ 原样保留 ⇒ 判据永不动', async () => {
    const outcome = await assign(true);

    expect(outcome.hasRetainKey).toBe(true);
    expect(outcome.specRetain).toBe(true);
    expect(outcome.receiptRetain).toBe(true);

    const decision = decideRetainedWorkspaceReclaim(factsOf(outcome.specRetain));
    expect(decision.action).toBe('skip');
    expect(decision.reason).toBe('retain_explicit');
  });

  it('显式 retain:false ⇒ 原样保留 ⇒ 与缺省同义（判据可考察）', async () => {
    const outcome = await assign(false);

    expect(outcome.hasRetainKey).toBe(true);
    expect(outcome.specRetain).toBe(false);
    expect(outcome.receiptRetain).toBe(false);

    const decision = decideRetainedWorkspaceReclaim(factsOf(outcome.specRetain));
    expect(decision.action).toBe('reclaim_workspace');
    expect(decision.reason).toBe('terminal_and_evidence_on_disk');
  });

  it('schema 仍声明 retain（有效缺省仍是 true，只是缺省不再被物化成显式）', () => {
    const schema = taskAssignTool.inputSchema.properties?.workspace;
    expect(schema).toMatchObject({ type: 'object' });
    expect(schema?.properties?.retain).toMatchObject({ type: 'boolean', default: true });
  });
});
