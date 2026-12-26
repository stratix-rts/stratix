/**
 * 单测（新建文件，不改既有钉）：流水线站派发的**按仓路由**（mission_1798216997307_34 ·
 * 跨仓长链 R1）—— 编排器派发处调用 resolvePipelineStepCharacterForRepo 的行为钉。
 *
 * 覆盖（brief.acceptance ②③）：
 *   ① 主仓段 → 任务落在主仓实例角色名下；
 *   ② world 段 → 任务落在 world 实例角色名下；
 *   ③ 未声明 repo → 主仓缺省（向后兼容：既有单实例派发路径零回归）；
 *   ④ world 段在 world 实例无人可承接 → 该站 skipped、整线继续（不跨实例兜底）；
 *   ⑤ 非法 repo 值在规格校验被拒：整线 failed，看得见。
 *
 * 驱动说明：与 pipeline-service.test.ts 同一策略 —— 真实 bus（resetBus 隔离）+ 真实
 * task manager（六态相位真相不 mock）；持久化回调用录制数组。
 */

import { beforeEach, describe, expect, it } from '@jest/globals';

import { resetBus } from '../../core/bus';
import { createTaskManager } from '../../core/task';
import { createStore as createCoreStore } from '../../core/store';
import type { AgentKind, CharacterView, WorldState } from '../../core/types';
import {
  DEFAULT_PIPELINE_REPO_ID,
  WORLD_PIPELINE_REPO_ID,
  type PipelineSpec,
} from '../../core/task';
import { createPipelineService } from '../services/pipeline-service';

// ============================================================================
// 夹具（与 pipeline-service.test.ts 同构；本单多一个 instanceId 维度）
// ============================================================================

function makeCharacter(
  id: string,
  name: string,
  agentKind: AgentKind,
  instanceId?: string | null
): CharacterView {
  return {
    id,
    name,
    persona: '',
    level: 1,
    experience: 0,
    agentKind,
    skinId: null,
    externalSessionId: null,
    ...(instanceId !== undefined ? { instanceId } : {}),
  };
}

/** 未标注归属的老角色（instanceId 缺省）—— 主仓段把它读作默认沙盒实例。 */
const legacyMain = makeCharacter('ch-main', '主仓实现者', 'claude-code');
const worldWorker = makeCharacter('ch-world', 'world 执行者', 'claude-code', 'wsp_world');

function makeState(characters: readonly CharacterView[]): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [...characters],
    notices: [],
    links: [],
    messages: [],
  };
}

interface SpecStep {
  kind?: AgentKind;
  characterId?: string;
  repo?: string;
  promptTemplate: string;
}

interface Harness {
  run(name: string, issue: string, steps: readonly SpecStep[]): string | null;
  /** 指定角色当前在途（非终态）任务 —— 六态相位真相面，不 mock。 */
  taskOf(characterId: string): { id: string; prompt: string; status: string } | null;
  feed(): ReturnType<ReturnType<typeof createPipelineService>['feed']['snapshot']>;
}

function makeHarness(characters: readonly CharacterView[]): Harness {
  const store = createCoreStore();
  store.setState(() => makeState(characters));
  const taskManager = createTaskManager({ store });
  const service = createPipelineService({
    getState: () => store.getState(),
    taskManager,
    persistPipeline: () => {},
    stampTask: () => {},
    createId: (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`,
    now: () => 1_700_000_000_000,
  });
  service.start();
  const state = (): WorldState => store.getState();
  return {
    // steps 以 gateway 侧原始规格的姿态进（repo 是裸 string）：运行期白名单校验正是被测对象。
    run: (name, issue, steps) =>
      service.runPipeline({ name, steps: [...steps] as PipelineSpec['steps'] }, issue),
    taskOf: (characterId) => {
      const tasks = state().tasks ?? [];
      const task = tasks.find(
        (entry) =>
          entry.characterId === characterId &&
          entry.status !== 'completed' &&
          entry.status !== 'failed' &&
          entry.status !== 'cancelled'
      );
      return task ? { id: task.id, prompt: task.prompt, status: task.status } : null;
    },
    feed: () => service.feed.snapshot(),
  };
}

function stepOf(partial: Omit<SpecStep, 'promptTemplate'> & { promptTemplate?: string }): SpecStep {
  return {
    ...(partial.kind !== undefined ? { kind: partial.kind } : {}),
    ...(partial.characterId !== undefined ? { characterId: partial.characterId } : {}),
    ...(partial.repo !== undefined ? { repo: partial.repo } : {}),
    promptTemplate: partial.promptTemplate ?? 'a {{task}}',
  };
}

describe('流水线站派发的按仓路由（mission_1798216997307_34 · R1）', () => {
  beforeEach(() => {
    resetBus();
  });

  it('① 主仓段：任务落在主仓实例角色名下', () => {
    const h = makeHarness([legacyMain, worldWorker]);
    const id = h.run('主仓单', '议题', [
      stepOf({ kind: 'claude-code', repo: DEFAULT_PIPELINE_REPO_ID }),
    ]);
    expect(id).toBeTruthy();
    expect(h.taskOf('ch-main')).not.toBeNull();
    expect(h.taskOf('ch-world')).toBeNull();
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.steps[0].characterId).toBe('ch-main');
    expect(view.steps[0].phase).toBe('queued');
  });

  it('② world 段：任务落在 world 实例角色名下', () => {
    const h = makeHarness([legacyMain, worldWorker]);
    const id = h.run('world 单', '议题', [
      stepOf({ kind: 'claude-code', repo: WORLD_PIPELINE_REPO_ID }),
    ]);
    expect(id).toBeTruthy();
    expect(h.taskOf('ch-world')).not.toBeNull();
    expect(h.taskOf('ch-main')).toBeNull();
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.steps[0].characterId).toBe('ch-world');
    expect(view.steps[0].phase).toBe('queued');
  });

  it('③ 未声明 repo：主仓缺省 —— 既有单实例派发路径零回归（老角色承接）', () => {
    const h = makeHarness([legacyMain, worldWorker]);
    const id = h.run('向后兼容', '议题', [stepOf({ kind: 'claude-code' })]);
    expect(id).toBeTruthy();
    expect(h.taskOf('ch-main')).not.toBeNull();
    expect(h.taskOf('ch-world')).toBeNull();
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.steps[0].characterId).toBe('ch-main');
  });

  it('④ world 段在 world 实例无人可承接 → 该站 skipped、整线继续（不跨实例兜底）', () => {
    const h = makeHarness([legacyMain]);
    const id = h.run('跨仓缺人', '议题', [
      stepOf({ kind: 'claude-code', repo: WORLD_PIPELINE_REPO_ID }),
      stepOf({ kind: 'claude-code' }),
    ]);
    expect(id).toBeTruthy();
    // 站 1 skipped（world 实例无候选，不跨实例兜底），站 2 正常派发到主仓角色 —— 缺人不缺流程。
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.steps.map((step) => step.phase)).toEqual(['skipped', 'queued']);
    expect(h.taskOf('ch-main')).not.toBeNull();
  });

  it('⑤ 非法 repo 值在规格校验被拒：整线 failed，看得见', () => {
    const h = makeHarness([legacyMain, worldWorker]);
    const id = h.run('坏仓值', '议题', [
      stepOf({ kind: 'claude-code', repo: 'wsp_world' }),
    ]);
    expect(id).toBeTruthy();
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.status).toBe('failed');
    // 编排器断链口径：整线 failed 时未到站的 pending 全记 skipped（历史可见）。
    expect(view.steps[0].phase).toBe('skipped');
    expect(view.steps[0].characterId).toBeNull();
    expect(h.taskOf('ch-main')).toBeNull();
    expect(h.taskOf('ch-world')).toBeNull();
  });

  it('⑥ world 段用显式 characterId 指到主仓角色 → skipped（不跨实例兜底，规则统一）', () => {
    const h = makeHarness([legacyMain, worldWorker]);
    const id = h.run('显式指错仓', '议题', [
      stepOf({ characterId: 'ch-main', repo: WORLD_PIPELINE_REPO_ID }),
    ]);
    expect(id).toBeTruthy();
    expect(h.taskOf('ch-main')).toBeNull();
    const view = h.feed()!.find((run) => run.id === id)!;
    expect(view.steps[0].phase).toBe('skipped');
  });
});
