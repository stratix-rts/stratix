/**
 * 文件职责：`stratix_team_bootstrap`（一句话建队向导 M2）的单测 ——
 *   三个真实用例端到端建队 / 队形与模板匹配 / 护栏默认值生效 / **建队事件序列** /
 *   零写面 / 错误路径 / 幂等回放 / 角色职责句漂移守卫。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建档 / 立编组 / 派工 / 接单必须真的过一遍 core
 *      （否则测的是「回执长得对」，不是「队伍真的建出来并上了战场」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不断言具体 id —— 只断言事实（名册里有几个角色、编组任务在哪个相位、
 *      护栏读不读得回、事件序列长什么样）。
 */

import { DEFAULT_MISSION_TOKEN_BUDGET_TOKENS } from '@stratix-rts/task-engine';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createTaskDriverService } from '../../../app/services/task-driver';
import { DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS } from '../../../app/services/eval-optimize-loop';
import {
  parseTeamBootstrapGuardrailBlock,
  TEAM_BOOTSTRAP_APPROVAL_CHECKPOINTS,
} from '../tools/team-bootstrap-guardrails';
import type { CharacterView, WorldState } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { teamBootstrapTool } from '../tools/team-bootstrap';
import type { McpHost } from '../types';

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

const INSTANCE_ID = 'wsp_sandbox';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [LEAD],
    detectedAgents: [],
    units: [],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

/** 回执的数据段（只取本用例要断言的字段；其余字段不钉死，避免契约无谓抖动）。 */
interface BootstrapData {
  readonly status: string;
  readonly goal: string;
  readonly template: string;
  readonly template_label: string;
  readonly template_source: string;
  readonly formation: {
    readonly size: number;
    readonly summary: string;
    readonly seats: readonly { readonly role: string; readonly role_label: string; readonly count: number }[];
  };
  readonly members: readonly {
    readonly role: string;
    readonly role_label: string;
    readonly name: string;
    readonly persona: string;
    readonly duty: string | null;
  }[];
  readonly guardrails: {
    readonly timeout_ms: number;
    readonly budget_tokens: number;
    readonly max_rework_rounds: number;
    readonly max_output_events: number;
    readonly wip_limit: number;
    readonly approval: {
      readonly decided_by: string;
      readonly checkpoints: readonly string[];
      readonly escalation: string;
    };
    readonly template_extras: Readonly<Record<string, string | number>>;
    readonly verification_commands: readonly { readonly name: string; readonly command: string }[];
    readonly write_scope: {
      readonly allowed_paths: readonly string[];
      readonly forbidden_paths: readonly string[];
    };
  };
  readonly characters: readonly { readonly id: string; readonly name: string | null; readonly unit_id: string | null }[];
  readonly mission_id: string | null;
  readonly mission_phase: string | null;
  readonly events: readonly { readonly step: string; readonly detail: string }[];
  readonly failed_step: string | null;
  readonly error: string | null;
  readonly idempotent_replay: boolean;
}

async function callBootstrap(host: McpHost, args: Record<string, unknown>): Promise<BootstrapData> {
  const result = await teamBootstrapTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: BootstrapData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调工具并把抛出的业务失败收敛成 McpToolError（没抛就是用例失败）。 */
async function expectToolError(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpToolError> {
  try {
    await teamBootstrapTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

/**
 * 角色职责句的**钉住字面量**（漂移守卫的锚）。
 *
 * why 钉在这里：向导面与既有生成链各存一份职责句（既有链那份是模块私有常量）——
 *   没有守卫的话，任一边改了职责句都不会被发现（那正是「说了不算」的缺口）。
 */
const PINNED_ROLE_DUTY = Object.freeze({
  orchestrator: '负责拆解目标、派工与汇总',
  worker: '负责执行分配的子工作',
  reviewer: '负责按验收标准独立复核产出',
} as const);

/** 从 persona 里抽出角色职责句（persona 模板形状固定）。 */
function dutySentenceOf(persona: string): string {
  const matched = /模板协作：(.+?)。队形：/u.exec(persona);
  return matched?.[1] ?? '';
}

describe('stratix_team_bootstrap', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  /** 落盘目录（幂等账落在这儿）—— 每例一份临时目录，跑完即清。 */
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-team-bootstrap-'));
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
      // 落盘目录：显式给 ⇒ 幂等账走真落盘那份（生产同款路径；不给就回落进程级内存账）。
      dataDir,
      ...overrides,
    });

  /** 编组任务上的检查点序列（= 建队事件流；看板读的就是它）。 */
  const checkpointsOf = (host: McpHost, missionId: string): readonly string[] =>
    (host.getWorldState().missions ?? [])
      .find((mission) => mission.id === missionId)
      ?.checkpoints?.map((checkpoint) => checkpoint.note) ?? [];

  // ==========================================================================
  // 三个真实用例（端到端）：修 bug / 写文档 / 多段联调
  // ==========================================================================

  it('真实用例一（修 bug）：「修掉登录页的崩溃，你看着分工」⇒ 编排者-工人队 + 复核者位，队建起来并开工', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工' });

    // 队形来源：句子里认出了「你看着分工」⇒ 编排者-工人模板。
    expect(data.template).toBe('orchestrator-workers');
    expect(data.template_source).toBe('goal-signal');
    // 组合队形：1 编排者 + 2 工人 + 1 复核者（评估-优化循环 graft 在复核者位上）。
    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 2 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
    expect(data.formation.size).toBe(4);
    expect(data.members.map((member) => member.role)).toEqual([
      'orchestrator',
      'worker',
      'worker',
      'reviewer',
    ]);

    // 端到端：角色进名册并上场、编组任务立起来且已开工。
    expect(data.status).toBe('succeeded');
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(data.characters).toHaveLength(4);
    for (const character of data.characters) {
      expect(character.unit_id).toBe(`unit_${character.id}`);
    }
    expect(data.mission_id).not.toBeNull();
    expect(data.mission_phase).toBe('running');
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    expect(mission?.phase).toBe('running');
    expect(mission?.unitIds).toHaveLength(4);
  });

  it('真实用例二（写文档）：句子里认不出建队方式 ⇒ 默认组合（编排者-工人 + 评估-优化），来源如实标出来', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '把部署文档写清楚' });

    // 认不出 ⇒ 默认组合，来源不装作「认出来了」。
    expect(data.template).toBe('orchestrator-workers');
    expect(data.template_source).toBe('default-combined');
    // 组合队形不变：编排者位 + 工人位 + 复核者位恒在。
    expect(data.members.map((member) => member.role)).toEqual([
      'orchestrator',
      'worker',
      'worker',
      'reviewer',
    ]);
    // 点名的职责（「部署」⇒ 运维、「文档」⇒ 文档）落在工人位上。
    const workerDuties = data.members
      .filter((member) => member.role === 'worker')
      .map((member) => member.duty);
    expect(workerDuties).toEqual(['运维', '文档']);
    // 端到端：队伍建起来了。
    expect(data.status).toBe('succeeded');
    expect(data.mission_id).not.toBeNull();
    expect(data.mission_phase).toBe('running');
  });

  it('真实用例三（多段联调）：「几件事一起干」⇒ 并行模板，同批并行护栏条目跟着模板走', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '几件事一起干：前端与后端同时联调' });

    expect(data.template).toBe('parallel');
    expect(data.template_source).toBe('goal-signal');
    // 句子里点了两项职责（前端 / 后端）⇒ 工人位 = 2（人数按用户说的来，不按模板缺省）。
    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 2 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
    // 模板特有护栏条目随模板变（并行 ⇒ 同批并行上限；不再是编排者的派工策略）。
    expect(data.guardrails.template_extras.parallelBatchLimit).toBe(3);
    expect(data.guardrails.template_extras.dispatchPolicy).toBeUndefined();
    // 端到端。
    expect(data.status).toBe('succeeded');
    expect(data.mission_phase).toBe('running');
    expect(data.members).toHaveLength(4);
  });

  it('显式 template 在句中无信号时生效（来源标「调用方指定」）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, {
      goal: '修掉登录页的崩溃',
      template: 'parallel',
    });

    expect(data.template).toBe('parallel');
    expect(data.template_source).toBe('explicit');
    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 3 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
  });

  it('显式 worker_count 覆盖一切推导（优先于句中人数与模板缺省）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, {
      goal: '五人队：修掉登录页的崩溃',
      workerCount: 4,
    });

    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 4 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
    expect(data.members).toHaveLength(6);
  });

  it('人数规则：句子里没点名职责 ⇒ 工人数取模板缺省（并行模板 = 3 名工人）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '几件事一起干：把仓库里的杂事清一遍' });

    expect(data.template).toBe('parallel');
    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 3 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
    expect(data.members).toHaveLength(5);
  });

  it('人数规则：句子里明说的人数 ⇒ 工人数 = 总人数 − 2（编排者 1 + 复核者 1）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '五人队：修掉登录页的崩溃' });

    expect(data.formation.seats).toEqual([
      { role: 'orchestrator', role_label: '编排者', count: 1 },
      { role: 'worker', role_label: '工人', count: 3 },
      { role: 'reviewer', role_label: '复核者', count: 1 },
    ]);
    expect(data.members).toHaveLength(5);
  });

  // ==========================================================================
  // 护栏默认值（超时 / 预算 / 审批）
  // ==========================================================================

  it('护栏默认值：超时 / 预算 / 审批三档都引用既有事实源，随编组任务落库且读得回', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工' });

    // 缺省值 = 既有事实源（评估-优化自循环的超时口径 / 编组任务 token 预算缺省）。
    expect(data.guardrails.timeout_ms).toBe(DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS);
    expect(data.guardrails.budget_tokens).toBe(DEFAULT_MISSION_TOKEN_BUDGET_TOKENS);
    expect(data.guardrails.max_rework_rounds).toBeGreaterThan(0);
    expect(data.guardrails.max_output_events).toBeGreaterThan(0);
    expect(data.guardrails.wip_limit).toBeGreaterThan(0);

    // 审批：§3.5 确认者恒是当前活跃 driver；三个确认点齐；默认不等人类。
    const driver = host.drivers?.get(INSTANCE_ID)?.driver ?? null;
    expect(driver).not.toBeNull();
    expect(data.guardrails.approval.decided_by).toBe(driver);
    expect(data.guardrails.approval.checkpoints).toEqual([...TEAM_BOOTSTRAP_APPROVAL_CHECKPOINTS]);
    expect(data.guardrails.approval.escalation).toContain('才升级给人');

    // 落库：护栏合同随编组任务 brief 进世界态 ⇒ 用既有解析器读回同一份形状。
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    const contract = parseTeamBootstrapGuardrailBlock(mission?.brief?.constraints ?? null);
    expect(contract).not.toBeNull();
    expect(contract?.timeoutMs).toBe(data.guardrails.timeout_ms);
    expect(contract?.budgetTokens).toBe(data.guardrails.budget_tokens);
    expect(contract?.approval.decidedBy).toBe(data.guardrails.approval.decided_by);
    expect(contract?.approval.checkpoints).toEqual(data.guardrails.approval.checkpoints);
  });

  it('护栏可显式覆盖：timeout_ms / budget_tokens 传了就生效（缺省仍是既有事实源）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      timeoutMs: 90_000,
      budgetTokens: 50_000,
    });

    expect(data.guardrails.timeout_ms).toBe(90_000);
    expect(data.guardrails.budget_tokens).toBe(50_000);
    // 覆盖值同样落进编组任务 brief（读得回的是覆盖后的那份）。
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    const contract = parseTeamBootstrapGuardrailBlock(mission?.brief?.constraints ?? null);
    expect(contract?.timeoutMs).toBe(90_000);
    expect(contract?.budgetTokens).toBe(50_000);
  });

  it('审批拍板者与当前活跃 driver 不一致 ⇒ 拒（§3.5 单 driver：确认者不能自选）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      approvalBy: 'someone-else',
    });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  // ==========================================================================
  // 建队事件流（看板可回放）
  // ==========================================================================

  it('建队过程逐步记进编组任务的检查点流 ⇒ 看板可回放（事件序列有断言）', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工' });

    const notes = checkpointsOf(host, data.mission_id as string);
    // 事件数 = 选队形 1 + 建档 4 + 派工 1 + 护栏 1 + 开工 1。
    expect(notes).toHaveLength(8);
    expect(notes[0]).toContain('选队形');
    expect(notes[0]).toContain('编排者-工人');
    expect(notes[0]).toContain('来源：从这句话里认出来的');
    for (let i = 1; i <= 4; i += 1) {
      expect(notes[i]).toContain('建档：');
      expect(notes[i]).toContain('已进名册并上场');
    }
    expect(notes[5]).toContain('派工：编排者 1 + 工人 2 + 复核者 1');
    expect(notes[6]).toContain('护栏已装配');
    expect(notes[6]).toContain('共享预算');
    expect(notes[7]).toContain('开工：编组任务');
    expect(notes[7]).toContain('进入 running');

    // 回执里的事件序列与板上检查点同源（同一件事两处读）。
    expect(data.events.map((event) => event.step)).toEqual([
      'mission.create',
      'character.create:修掉登录页的崩溃编排者',
      'character.create:修掉登录页的崩溃工人一',
      'character.create:修掉登录页的崩溃工人二',
      'character.create:修掉登录页的崩溃复核者',
      'mission.assign',
      'mission.confirm',
    ]);
  });

  // ==========================================================================
  // 零写面 / 错误路径 / 幂等
  // ==========================================================================

  it('零写面：confirm=false ⇒ 名册与编组任务一个都不多，只回计划', async () => {
    const host = makeHost();
    const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工', confirm: false });

    expect(data.status).toBe('planned');
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(data.members).toHaveLength(4);
    expect(data.guardrails.timeout_ms).toBe(DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS);
  });

  it('歧义句 ⇒ invalid_arguments（名册一个字没多）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, { goal: '先按步骤来，剩下的几件事一起干' });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
  });

  it('显式 template 与句中信号不一致 ⇒ 拒（不悄悄换一支队伍）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, {
      goal: '几件事一起干：前端与后端同时联调',
      template: 'step-by-step',
    });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  it('名册为空 ⇒ invalid_arguments（零副作用：不建任何东西）', async () => {
    const emptyStore = makeStore({ characters: [] });
    const stop = createCoreRuntime({ store: emptyStore }).start();
    try {
      const host = createCoreMcpHost({
        store: emptyStore,
        dispatch: emitCommand,
        drivers: createTaskDriverService(),
      });
      const error = await expectToolError(host, { goal: '修掉登录页的崩溃，你看着分工' });
      expect(error.code).toBe('invalid_arguments');
      expect(emptyStore.getState().characters).toHaveLength(0);
      expect(emptyStore.getState().missions ?? []).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('幂等：同一个 idempotency_key 再来 ⇒ 回放首次回执、不再建第二支队', async () => {
    const host = makeHost();
    const first = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'bootstrap_team_1',
    });
    const second = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'bootstrap_team_1',
    });

    expect(first.idempotent_replay).toBe(false);
    expect(second.idempotent_replay).toBe(true);
    expect(second.characters.map((character) => character.id)).toEqual(
      first.characters.map((character) => character.id),
    );
    // 名册没有多出一支队（既有 1 位 + 一次建队的 4 位）。
    expect(host.getWorldState().characters).toHaveLength(5);
  });

  // ==========================================================================
  // 漂移守卫
  // ==========================================================================

  it('漂移守卫：三个角色位的职责句逐字等于钉住的字面量', async () => {
    const data = await callBootstrap(makeHost(), { goal: '修掉登录页的崩溃，你看着分工' });
    for (const role of ['orchestrator', 'worker', 'reviewer'] as const) {
      const duty = dutySentenceOf(
        data.members.find((member) => member.role === role)?.persona ?? '',
      );
      expect(duty).not.toBe('');
      expect(duty).toBe(PINNED_ROLE_DUTY[role]);
    }
  });
});
