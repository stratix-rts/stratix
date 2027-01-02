/**
 * 文件职责：一句话建队**幂等账的 MCP 组合面**单测（@since task_1798860272026_1 · mission_1798860184562_1）。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand）+ 真 driver 注册表 + 真 program 服务替身
 *   + **真落盘**的幂等账（临时 dataDir）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建档 / 立编组 / 派工 / 接单必须真的过一遍 core；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不断言具体 id —— 只断言事实（名册里有几个角色、编组任务在哪个相位、回执逐字段一致）。
 *
 * 覆盖的六件（与派单的验收清单一一对应）：
 *   ① bootstrap 跨 host 重建同 key 完整回放
 *   ② wizard 跨 host 重建后 program 与首次逐字段一致且 createProgram 仍只调一次
 *   ③ 不同 instance 同 key 各建各的
 *   ④ pending 写失败 ⇒ 零角色 / 零 mission / 零 program
 *   ⑤ final 写失败后的同 key 不再产生副作用
 *   ⑥ confirm=false 零落账。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { TeamIdempotencyError, type TeamIdempotencyLedger } from '../../../core/team/idempotency';
import { createNodeTeamIdempotencyStore } from '../../../app/services/team-idempotency-store';
import type { CharacterView, WorldState } from '../../../core/types';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { teamBootstrapTool } from '../tools/team-bootstrap';
import { teamWizardTool } from '../tools/team-wizard';
import type { McpHost, ProgramMcpPort } from '../types';

/** 名册里既有的一位（建队的硬前置：名册非空 + 有活跃 driver）。 */
const LEAD: CharacterView = {
  id: 'char_lead',
  name: '老周',
  persona: '资深工程师，负责派工与复核。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: 'default',
  instanceId: 'wsp_sandbox',
};

const INSTANCE_A = 'wsp_sandbox';
const INSTANCE_B = 'wsp_other';

interface BootstrapData {
  readonly status: string;
  readonly mission_id: string | null;
  readonly characters: readonly { readonly id: string; readonly name: string | null; readonly unit_id: string | null }[];
  readonly idempotent_replay: boolean;
  readonly next: { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly hint: string };
  readonly [key: string]: unknown;
}

interface WizardData extends BootstrapData {
  readonly wizard: { readonly template: string; readonly template_source: string };
  readonly program: { readonly id: string; readonly goal_phase: string; readonly round: number; readonly max_rounds: number } | null;
  readonly program_note: string;
}

async function callBootstrap(host: McpHost, args: Record<string, unknown>): Promise<BootstrapData> {
  const result = await teamBootstrapTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: BootstrapData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callWizard(host: McpHost, args: Record<string, unknown>): Promise<WizardData> {
  const result = await teamWizardTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: WizardData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function expectToolError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await teamBootstrapTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

async function expectWizardToolError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await teamWizardTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

/** program 服务替身：记录 create 入参（回放用例要数它被调了几次）。 */
function stubProgramService(): ProgramMcpPort & { readonly created: ReadonlyArray<{ readonly goalText: string }> } {
  const created: Array<{ goalText: string }> = [];
  return {
    created,
    createProgram: async (goalText) => {
      created.push({ goalText });
      return {
        ok: true,
        program: {
          id: `program_${created.length}`,
          goalText: goalText.trim(),
          goalVersion: 1,
          goalPhase: 'climbing',
          maxRounds: 5,
          round: 0,
          scoreHistory: [],
          humanReview: { passed: false },
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      };
    },
    describeProgram: async () => {
      throw new Error('本用例面不调 describeProgram');
    },
    advanceProgram: async () => {
      throw new Error('本用例面不调 advanceProgram');
    },
  };
}

/**
 * 注入失败的账（pending 写失败 / 完成写失败）。
 *
 * why 内层是**真落盘账**而不是内存替身：pending 意图必须真的落在盘上，
 *   「跨 host 重建后同键仍然 fail-closed」才验得到（内存替身换个宿主就没了）。
 */
function failingLedger(dataDir: string, failOn: 'begin' | 'finalize'): TeamIdempotencyLedger {
  const inner = createNodeTeamIdempotencyStore({ dataDir });
  return {
    read: (scope) => inner.read(scope),
    begin: (scope, intent) => {
      if (failOn === 'begin') throw new TeamIdempotencyError('注入的 pending 写失败');
      return inner.begin(scope, intent);
    },
    finalize: (scope, data) => {
      if (failOn === 'finalize') throw new TeamIdempotencyError('注入的完成写失败');
      return inner.finalize(scope, data);
    },
  };
}

/** 去掉回放标记（回放回执与首次回执的逐字段对比用）。 */
function withoutReplay(data: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { idempotent_replay: _ignored, ...rest } = data as Record<string, unknown>;
  return rest;
}

describe('一句话建队 · 幂等账的 MCP 组合面', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dataDir: string;

  beforeEach(() => {
    store = createStore({
      characters: [LEAD],
      detectedAgents: [],
      units: [],
      missions: [],
      tasks: [],
    });
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-team-idem-mcp-'));
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      // driver 注册表：没登记的项目回落内置副驾（ui-copilot）——与生产同口径。
      drivers: createTaskDriverService(),
      // 落盘目录：显式给 ⇒ 幂等账走**真落盘**那份（生产同款路径）。
      dataDir,
      ...overrides,
    });

  // ==========================================================================
  // ① bootstrap 跨 host 重建 ⇒ 同 key 完整回放
  // ==========================================================================

  it('① bootstrap 跨 host 重建：同一个 key 回放首次的完整终回执，不再建第二支队', async () => {
    const host = makeHost();
    const first = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-1',
    });
    expect(first.idempotent_replay).toBe(false);
    expect(first.status).toBe('succeeded');

    // 重建宿主（进程重启的等价物：内存里啥都没了，账在盘上）。
    const rebuilt = makeHost();
    const second = await callBootstrap(rebuilt, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-1',
    });

    expect(second.idempotent_replay).toBe(true);
    // 终回执**逐字段一致**（只差回放标记）。
    expect(withoutReplay(second)).toEqual(withoutReplay(first));
    expect(second.mission_id).toBe(first.mission_id);
    expect(second.characters.map((character) => character.id))
      .toEqual(first.characters.map((character) => character.id));
    // 名册没有多出一支队（既有 1 位 + 一次建队的 4 位）。
    expect(rebuilt.getWorldState().characters).toHaveLength(5);
    expect(rebuilt.getWorldState().missions ?? []).toHaveLength(1);
  });

  it('①-补：跨 host 重建时换一个 key ⇒ 照旧建新队（幂等是按键的，不是按目标的）', async () => {
    const host = makeHost();
    await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工', idempotencyKey: 'boot-key-a' });
    const rebuilt = makeHost();
    const other = await callBootstrap(rebuilt, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-b',
    });
    expect(other.idempotent_replay).toBe(false);
    expect(rebuilt.getWorldState().characters).toHaveLength(9);
  });

  // ==========================================================================
  // ② wizard 跨 host 重建 ⇒ program 逐字段一致、createProgram 只调一次
  // ==========================================================================

  it('② wizard 跨 host 重建：program 与首次逐字段一致，createProgram 仍只调一次', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService });
    const first = await callWizard(host, { goal: '做一个像素风平台跳跃游戏', idempotencyKey: 'wiz-key-1' });

    expect(first.status).toBe('succeeded');
    expect(first.program).not.toBeNull();
    expect(first.program?.id).toBe('program_1');
    expect(programService.created).toHaveLength(1);

    // 重建宿主（同一个落盘目录 ⇒ 幂等账从盘上读回来）。
    const rebuilt = makeHost({ programService });
    const second = await callWizard(rebuilt, { goal: '做一个像素风平台跳跃游戏', idempotencyKey: 'wiz-key-1' });

    // 回放：回执逐字段一致 —— **program 原样带回**（不再写「回放所以 program=null」）。
    expect(second.idempotent_replay).toBe(true);
    expect(second.program).toEqual(first.program);
    expect(second.program_note).toBe(first.program_note);
    expect(withoutReplay(second)).toEqual(withoutReplay(first));
    // program **没有**被再建一次。
    expect(programService.created).toHaveLength(1);
    // 名册没有多出一支队。
    expect(rebuilt.getWorldState().characters).toHaveLength(5);
  });

  // ==========================================================================
  // ③ 不同 instance 同 key ⇒ 各建各的
  // ==========================================================================

  it('③ 不同 instance 用同一个 key ⇒ 各建各的，互不串回执', async () => {
    // 一份 store 两本副本（core 命令总线是**进程级**单例 ⇒ 两份 store 会互相串命令，
    //   这里用一份 store + 两个副本归属来表达「两本副本」）。
    const twoInstanceStore = createStore({
      characters: [
        { ...LEAD, id: 'char_a', name: '甲同学', instanceId: INSTANCE_A },
        { ...LEAD, id: 'char_b', name: '乙同学', instanceId: INSTANCE_B },
      ],
      detectedAgents: [], units: [], missions: [], tasks: [],
    });
    const stopTwo = createCoreRuntime({ store: twoInstanceStore }).start();
    try {
      const hostA = createCoreMcpHost({
        store: twoInstanceStore, dispatch: emitCommand, drivers: createTaskDriverService(), dataDir,
      });
      const hostB = createCoreMcpHost({
        store: twoInstanceStore, dispatch: emitCommand, drivers: createTaskDriverService(), dataDir,
      });

      // 同一个 key，两个实例（目标不同 ⇒ 拟名不撞；键相同 ⇒ 只考作用域隔离）。
      const a = await callBootstrap(hostA, { goal: '修掉登录页的崩溃', instanceId: INSTANCE_A, idempotencyKey: 'shared-key' });
      const b = await callBootstrap(hostB, { goal: '整理周会纪要', instanceId: INSTANCE_B, idempotencyKey: 'shared-key' });

      // 两边都真建了队（同键但不同实例 ⇒ 不是重复调用）。
      expect(a.idempotent_replay).toBe(false);
      expect(b.idempotent_replay).toBe(false);
      expect(a.status).toBe('succeeded');
      expect(b.status).toBe('succeeded');
      expect(a.mission_id).not.toBe(b.mission_id);
      // 两支队各 4 位 + 既有 2 位。
      expect(twoInstanceStore.getState().characters).toHaveLength(10);
      expect(twoInstanceStore.getState().missions ?? []).toHaveLength(2);
    } finally {
      stopTwo();
    }
  });

  // ==========================================================================
  // ④ pending 写失败 ⇒ 零角色 / 零 mission / 零 program
  // ==========================================================================

  it('④ pending 写失败：零角色 / 零 mission / 零 program（一条命令都没发出去）', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService, teamIdempotency: failingLedger(dataDir, 'begin') });

    const error = await expectToolError(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-fail-begin',
    });
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('零副作用拒收');

    // 零副作用：名册没多出人、没立编组任务、没建 program。
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(programService.created).toHaveLength(0);
  });

  it('④-补：wizard 的 pending 写失败同样零 program', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService, teamIdempotency: failingLedger(dataDir, 'begin') });

    const error = await expectWizardToolError(host, {
      goal: '做一个像素风平台跳跃游戏',
      idempotencyKey: 'wiz-key-fail-begin',
    });
    expect(error.code).toBe('internal_error');
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(programService.created).toHaveLength(0);
  });

  // ==========================================================================
  // ⑤ final 写失败 ⇒ 同键后续调用不再产生副作用
  // ==========================================================================

  it('⑤ 完成写失败：同 key 的后续调用 fail-closed，不再建第二支队', async () => {
    const host = makeHost({ teamIdempotency: failingLedger(dataDir, 'finalize') });

    // 第一次：队建成了（写面走完），但终回执没落盘 ⇒ internal_error。
    const error = await expectToolError(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-fail-final',
    });
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('pending 保留');
    // 队是真的建出来了（写面已走完）—— 如实说清，不假装没建。
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(host.getWorldState().missions ?? []).toHaveLength(1);

    // 第二次：同键 ⇒ 台账里是未决记录 ⇒ fail-closed（**不再建一队**）。
    const second = await expectToolError(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-fail-final',
    });
    expect(second.code).toBe('internal_error');
    expect(second.message).toContain('未决记录');
    // 名册没有多出一支队。
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(host.getWorldState().missions ?? []).toHaveLength(1);
  });

  // ==========================================================================
  // ⑥ confirm=false ⇒ 零落账
  // ==========================================================================

  it('⑥ confirm=false：零写且完全不落幂等账（账本文件都不该出现）', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService });
    const data = await callWizard(host, {
      goal: '做一个像素风平台跳跃游戏',
      confirm: false,
      idempotencyKey: 'wiz-key-plan',
    });

    expect(data.status).toBe('planned');
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(programService.created).toHaveLength(0);
    // 幂等账**一个字节都没落**。
    expect(fs.existsSync(path.join(dataDir, 'team-idempotency.json'))).toBe(false);

    // 同一个键随后真建 ⇒ 不受计划面影响（计划面不占键）。
    const built = await callWizard(host, {
      goal: '做一个像素风平台跳跃游戏',
      idempotencyKey: 'wiz-key-plan',
    });
    expect(built.idempotent_replay).toBe(false);
    expect(built.status).toBe('succeeded');
  });

  it('⑥-补：audit 干跑不读台账也不落台账', async () => {
    const host = makeHost();
    await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      audit: true,
      idempotencyKey: 'boot-key-audit',
    });
    expect(fs.existsSync(path.join(dataDir, 'team-idempotency.json'))).toBe(false);
  });

  // ==========================================================================
  // 未决记录 fail-closed（跨 host 重建也读得到未决）
  // ==========================================================================

  it('未决记录跨 host 重建也读得到 ⇒ 同键 fail-closed（不再建一队）', async () => {
    const host = makeHost({ teamIdempotency: failingLedger(dataDir, 'finalize') });
    await expectToolError(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-pending',
    });

    // 换一个宿主（同一个落盘目录）—— 未决记录在盘上 ⇒ 同键仍然 fail-closed。
    const rebuilt = makeHost({ teamIdempotency: failingLedger(dataDir, 'finalize') });
    const error = await expectToolError(rebuilt, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'boot-key-pending',
    });
    expect(error.code).toBe('internal_error');
    // 首次调用已经把队建出来了（写面走完，只是终回执没落盘）⇒ 名册 5 位；
    // 重建后的同键调用 fail-closed ⇒ **没有**第二支队（还是 5 位，不是 9 位）。
    expect(rebuilt.getWorldState().characters).toHaveLength(5);
    expect(rebuilt.getWorldState().missions ?? []).toHaveLength(1);
  });
});
