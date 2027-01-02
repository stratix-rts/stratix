/**
 * 文件职责：`stratix_team_wizard`（一句话建队向导 M2-M1 · 行业模板入口）的单测 ——
 *   一句话 ⇒ 团队实例形状（1 编排 + 2 工人 + 1 复核）+ 护栏默认值落位 / 模板匹配命中与未命中两路 /
 *   可见性（世界态与看板读面列出团队与角色）/ 目标层 program 的三种结局 / 零写面 / 幂等回放 /
 *   护栏硬编码守卫（事实源漂移即红）/ ASCII 关键词按词边界命中。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表；
 *      program 服务用替身（记录入参、按用例给结局）—— program 的落库不在本单被测面。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建档 / 立编组 / 派工 / 接单必须真的过一遍 core
 *      （否则测的是「回执长得对」，不是「队伍真的建出来并上了战场」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不断言具体 id —— 只断言事实。
 */

import { DEFAULT_MISSION_WIP_LIMIT } from '@stratix-rts/task-engine';

import { emitCommand } from '../../../core/bus';
import type { ProgramState } from '../../../core/goal';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, WorldState } from '../../../core/types';
import type { ProgramServiceFailure } from '../../../app/services/program-service';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createTaskDriverService } from '../../../app/services/task-driver';
import { DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS } from '../../../app/services/eval-optimize-loop';
import { TEAM_GUARDRAIL_FACTS } from '../../../app/services/team-preview-service';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { missionStatusTool } from '../tools/mission';
import { registryTool } from '../tools/registry';
import { teamBootstrapTool } from '../tools/team-bootstrap';
import {
  matchWizardTeamTemplate,
  teamWizardTool,
  WIZARD_GUARDRAIL_DEFAULTS,
  wizardTeamTemplate,
  WIZARD_TEAM_TEMPLATES,
} from '../tools/team-wizard';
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

function makeStore(): CoreStore {
  return createStore({ characters: [LEAD], detectedAgents: [], units: [], missions: [], tasks: [] });
}

/** 回执的数据段（只取本用例要断言的字段）。 */
interface WizardData {
  readonly status: string;
  readonly goal: string;
  readonly template: string;
  readonly template_source: string;
  readonly formation: {
    readonly size: number;
    readonly seats: readonly { readonly role: string; readonly count: number }[];
  };
  readonly members: readonly {
    readonly role: string;
    readonly name: string;
    readonly persona: string;
    readonly duty: string | null;
  }[];
  readonly guardrails: { readonly max_rework_rounds: number; readonly wip_limit: number };
  readonly characters: readonly { readonly id: string; readonly name: string | null; readonly unit_id: string | null }[];
  readonly mission_id: string | null;
  readonly mission_phase: string | null;
  readonly idempotent_replay: boolean;
  readonly wizard: {
    readonly template: string;
    readonly template_label: string;
    readonly template_source: string;
    readonly matched_keywords: readonly string[];
    readonly note: string | null;
    readonly formation_locked: string;
    readonly worker_count: number;
    readonly guardrail_defaults: {
      readonly max_rework_rounds: number;
      readonly wip_limit: number;
      readonly verification_stop_condition: string;
    };
    readonly guardrail_overridable: boolean;
  };
  readonly program: { readonly id: string; readonly goal_phase: string; readonly round: number; readonly max_rounds: number } | null;
  readonly program_note: string;
}

async function callWizard(host: McpHost, args: Record<string, unknown>): Promise<WizardData> {
  const result = await teamWizardTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: WizardData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function expectToolError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await teamWizardTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

/** program 服务替身：记录 create 入参，按用例给结局（缺省 = 成功建档，climbing · round 0）。 */
function stubProgramService(
  failure?: ProgramServiceFailure,
): ProgramMcpPort & { readonly created: ReadonlyArray<{ readonly goalText: string; readonly maxRounds: number | null }> } {
  const created: Array<{ goalText: string; maxRounds: number | null }> = [];
  const programOf = (goalText: string): ProgramState => ({
    // 序号 = 本次是第几次建档（created 已先记下本次调用）。
    id: `program_${created.length}`,
    goalText,
    goalVersion: 1,
    goalPhase: 'climbing',
    maxRounds: 5,
    round: 0,
    scoreHistory: [],
    humanReview: { passed: false },
    createdAt: 1_000,
    updatedAt: 1_000,
  });
  return {
    created,
    createProgram: async (goalText, maxRounds) => {
      created.push({ goalText, maxRounds: maxRounds ?? null });
      if (failure) return failure;
      return { ok: true, program: programOf(goalText.trim()) };
    },
    describeProgram: async () => {
      throw new Error('本用例面不调 describeProgram');
    },
    advanceProgram: async () => {
      throw new Error('本用例面不调 advanceProgram');
    },
  };
}

/** 定死的队形：编排者 1 + 工人 2 + 复核者 1。 */
const WIZARD_SEATS = [
  { role: 'orchestrator', count: 1 },
  { role: 'worker', count: 2 },
  { role: 'reviewer', count: 1 },
];

/** 回执的 seats 段投影成 (role, count) —— role_label 是展示字段，不钉。 */
function seatsOf(data: WizardData): { role: string; count: number }[] {
  return data.formation.seats.map((seat) => ({ role: seat.role, count: seat.count }));
}

/** 钉住一支向导产出的队（形状 + 落地事实），三路用例共用。 */
function expectWizardTeamBuilt(host: McpHost, data: WizardData): void {
  expect(data.status).toBe('succeeded');
  expect(data.formation.size).toBe(4);
  expect(seatsOf(data)).toEqual(WIZARD_SEATS);
  expect(data.members.map((member) => member.role)).toEqual(['orchestrator', 'worker', 'worker', 'reviewer']);
  // 端到端：4 个角色进名册并上场（既有 1 位 + 本队 4 位）、编组任务挂上 4 个单位并已开工。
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
}

describe('stratix_team_wizard', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  /** 落盘目录（幂等账落在这儿）—— 每例一份临时目录，跑完即清。 */
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-team-wizard-'));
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

  const checkpointsOf = (host: McpHost, missionId: string): readonly string[] =>
    (host.getWorldState().missions ?? [])
      .find((mission) => mission.id === missionId)
      ?.checkpoints?.map((checkpoint) => checkpoint.note) ?? [];

  // ==========================================================================
  // ① 钉子：一句话 ⇒ 团队实例形状 + 护栏默认值落位（命中路：游戏开发队）
  // ==========================================================================

  it('命中路：做个像素游戏 ⇒ 游戏开发队，1 编排 + 2 工人 + 1 复核，护栏默认值落位，队建成并开工', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService });
    const data = await callWizard(host, { goal: '做一个像素风平台跳跃游戏，有两关和一个 boss' });

    // 行业模板：关键词认出来的（不装作兜底）。
    expect(data.wizard.template).toBe('game-dev');
    expect(data.wizard.template_label).toBe('游戏开发队');
    expect(data.wizard.template_source).toBe('matched');
    expect(data.wizard.note).toBeNull();
    expect(data.wizard.matched_keywords).toEqual(
      expect.arrayContaining(['游戏', '像素', 'boss', '平台跳跃']),
    );
    expect(data.wizard.formation_locked).toBe('orchestrator-workers');
    expect(data.wizard.worker_count).toBe(2);
    // 队形由向导定死：顶层 template_source 如实标 wizard-fixed（不从这句话里认）。
    expect(data.template).toBe('orchestrator-workers');
    expect(data.template_source).toBe('wizard-fixed');

    expectWizardTeamBuilt(host, data);

    // 行业侧重进人设；句子里没点名职责 ⇒ 工人位取模板缺省职责（两名工人各一项，顺序即表序）。
    for (const member of data.members) {
      expect(member.persona).toContain('按「游戏开发队」模板协作');
      expect(member.persona).toContain('行业侧重：');
    }
    const workers = data.members.filter((member) => member.role === 'worker');
    expect(workers.map((worker) => worker.duty)).toEqual([...wizardTeamTemplate('game-dev').workerDuties]);
    expect(workers[0]?.persona).toContain('职责：玩法与逻辑实现（模板缺省）');
    expect(workers[1]?.persona).toContain('职责：场景与美术资源（模板缺省）');
    for (const worker of workers) {
      // 两名工人的来路都如实标「模板缺省」—— 不能第二个错标成「用户指定」。
      expect(worker.persona).not.toContain('（用户指定）');
    }

    // 护栏默认值硬编码：回执两处（建队段 + 向导段）与事实源逐项一致，且不可覆盖。
    expect(data.guardrails.max_rework_rounds).toBe(3);
    expect(data.guardrails.wip_limit).toBe(DEFAULT_MISSION_WIP_LIMIT);
    expect(data.wizard.guardrail_defaults).toEqual({
      max_rework_rounds: 3,
      wip_limit: DEFAULT_MISSION_WIP_LIMIT,
      verification_stop_condition: TEAM_GUARDRAIL_FACTS.verificationStopCondition,
    });
    expect(data.wizard.guardrail_overridable).toBe(false);

    // 行业模板落进编组任务（看板读的就是它）：标题 / 验收段 / 选队形检查点。
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    expect(mission?.title).toContain('游戏开发队');
    expect(mission?.brief?.acceptance).toContain(wizardTeamTemplate('game-dev').acceptanceAddendum);
    expect(mission?.brief?.requirements).toContain(wizardTeamTemplate('game-dev').focus);
    expect(checkpointsOf(host, data.mission_id as string)[0]).toContain('行业模板：游戏开发队');

    // 目标层 program：为这句话建档（climbing · round 0），id 记进编组任务检查点。
    expect(programService.created).toEqual([{ goalText: '做一个像素风平台跳跃游戏，有两关和一个 boss', maxRounds: null }]);
    expect(data.program).toEqual({ id: 'program_1', goal_phase: 'climbing', round: 0, max_rounds: 5 });
    expect(data.program_note).toContain('program 已为这句话建档');
    expect(checkpointsOf(host, data.mission_id as string).some((note) => note.includes('目标层编组：program program_1'))).toBe(true);
  });

  // ==========================================================================
  // ② 模板匹配：未命中路（落通用工程队并在回执注明）+ 命中通用工程队 + 打平
  // ==========================================================================

  it('句子里点名的职责照旧优先：负责设计和测试 ⇒ 两名工人各领一项（用户指定），行业缺省职责不覆盖', async () => {
    // 点名的职责走既有解析器的职责词表（team-request-parser：前端 / 后端 / 测试 / 设计 / …）——
    //   本单不扩那张表：不在词表里的行业词（音效 / 关卡）不会被当成「点名职责」，仍落行业缺省职责。
    const host = makeHost({ programService: stubProgramService() });
    const data = await callWizard(host, { goal: '做一个像素游戏，负责设计和测试' });

    expect(data.wizard.template).toBe('game-dev');
    const workers = data.members.filter((member) => member.role === 'worker');
    expect(workers.map((worker) => worker.duty)).toEqual(['设计', '测试']);
    for (const worker of workers) {
      expect(worker.persona).toContain('（用户指定）');
      expect(worker.persona).not.toContain('（模板缺省）');
    }
  });

  it('未命中路：句子里没有行业词 ⇒ 落通用工程队，回执注明原因，队照常建成', async () => {
    const host = makeHost({ programService: stubProgramService() });
    const data = await callWizard(host, { goal: '把周会纪要整理出来' });

    expect(data.wizard.template).toBe('general-engineering');
    expect(data.wizard.template_label).toBe('通用工程队');
    expect(data.wizard.template_source).toBe('fallback');
    expect(data.wizard.note).toContain('没命中任何行业模板');
    expect(data.wizard.matched_keywords).toEqual([]);

    expectWizardTeamBuilt(host, data);
    const workers = data.members.filter((member) => member.role === 'worker');
    expect(workers.map((worker) => worker.duty)).toEqual([...wizardTeamTemplate('general-engineering').workerDuties]);
    expect(workers[0]?.persona).toContain('按「通用工程队」模板协作');
  });

  it('命中通用工程队：修复接口 bug 并补测试 ⇒ matched（不是兜底），命中的关键词如实列出', async () => {
    const host = makeHost({ programService: stubProgramService() });
    const data = await callWizard(host, { goal: '修复登录接口的 bug 并补测试' });

    expect(data.wizard.template).toBe('general-engineering');
    expect(data.wizard.template_source).toBe('matched');
    expect(data.wizard.note).toBeNull();
    expect(data.wizard.matched_keywords).toEqual(
      expect.arrayContaining(['接口', '修复', 'bug', '测试', '登录']),
    );
    expectWizardTeamBuilt(host, data);
  });

  it('两类信号打平 ⇒ 不替用户选，落通用工程队并注明各命中几个', () => {
    const match = matchWizardTeamTemplate('给游戏做个接口');
    expect(match.templateId).toBe('general-engineering');
    expect(match.source).toBe('fallback');
    expect(match.matchedKeywords).toEqual(['接口']);
    expect(match.note).toContain('各命中 1 个关键词');
  });

  it('ASCII 关键词按词边界命中：specific 里的 ci 不算，CI 流水线里的 ci 算', () => {
    const miss = matchWizardTeamTemplate('fix the specific capital issue');
    expect(miss.source).toBe('fallback');
    expect(miss.matchedKeywords).toEqual([]);
    const hit = matchWizardTeamTemplate('把 CI 流水线跑通');
    expect(hit.templateId).toBe('general-engineering');
    expect(hit.source).toBe('matched');
    // 顺序 = 词表顺序（去重、不按出现先后）。
    expect(hit.matchedKeywords).toEqual(['流水线', 'ci']);
  });

  it('内置模板表恰好两类（游戏开发队 / 通用工程队），词表与缺省职责非空', () => {
    expect(WIZARD_TEAM_TEMPLATES.map((template) => template.id)).toEqual(['game-dev', 'general-engineering']);
    for (const template of WIZARD_TEAM_TEMPLATES) {
      expect(template.keywords.length).toBeGreaterThan(0);
      expect(template.workerDuties).toHaveLength(2);
      expect(template.acceptanceAddendum.length).toBeGreaterThan(0);
    }
  });

  // ==========================================================================
  // ③ 护栏默认值硬编码：没有覆盖入参；数值与事实源逐项钉住（漂移即红）
  // ==========================================================================

  it('护栏默认值 = AGENT-LOOPS §3 的三条（返修 3 轮 / 在制品上限 / 真实验证停止条件），与事实源逐项一致', () => {
    expect(WIZARD_GUARDRAIL_DEFAULTS.maxReworkRounds).toBe(3);
    expect(WIZARD_GUARDRAIL_DEFAULTS.maxReworkRounds).toBe(TEAM_GUARDRAIL_FACTS.maxReworkRounds);
    expect(WIZARD_GUARDRAIL_DEFAULTS.maxReworkRounds).toBe(DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS);
    expect(WIZARD_GUARDRAIL_DEFAULTS.wipLimit).toBe(2);
    expect(WIZARD_GUARDRAIL_DEFAULTS.wipLimit).toBe(DEFAULT_MISSION_WIP_LIMIT);
    expect(WIZARD_GUARDRAIL_DEFAULTS.verificationStopCondition).toBe(
      '真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。',
    );
    expect(WIZARD_GUARDRAIL_DEFAULTS.verificationStopCondition).toBe(TEAM_GUARDRAIL_FACTS.verificationStopCondition);
  });

  it('入参面没有队形 / 人数 / 超时 / 预算 / 审批的覆盖位：给了就被 schema 门拒收，队不建', async () => {
    const schema = teamWizardTool.inputSchema as { properties: Record<string, unknown>; additionalProperties: boolean };
    expect(Object.keys(schema.properties).sort()).toEqual(['confirm', 'goal', 'idempotencyKey', 'instanceId']);
    expect(schema.additionalProperties).toBe(false);

    const host = makeHost({ programService: stubProgramService() });
    const registry = buildToolRegistry([teamWizardTool]);
    const guarded = registry.getTool('stratix_team_wizard');
    expect(guarded).toBeDefined();
    await expect(
      guarded?.handler({ goal: '做一个像素游戏', timeoutMs: 1, maxReworkRounds: 99 }, host),
    ).rejects.toBeInstanceOf(McpToolError);
    // 零副作用：schema 门在业务 handler 之前拒收 ⇒ 什么都没建。
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
  });

  // ==========================================================================
  // ④ 可见性：世界态 + 看板读面（mission_status / registry）能列出团队与角色
  // ==========================================================================

  it('可见性：看板读面列得出这支队（mission_status 的 units / checkpoints）与 4 名角色（registry 名册）', async () => {
    const host = makeHost({ programService: stubProgramService() });
    const data = await callWizard(host, { goal: '做一个像素风平台跳跃游戏' });
    const missionId = data.mission_id as string;

    const status = await missionStatusTool.handler({ mission_id: missionId }, host);
    const statusData = (status.structuredContent as {
      data: { mission: { units: readonly { id: string }[]; phase: string; checkpoints: readonly { note: string }[] } };
    }).data;
    expect(statusData.mission.phase).toBe('running');
    expect(statusData.mission.units.map((unit) => unit.id).sort()).toEqual(
      data.characters.map((character) => character.unit_id as string).sort(),
    );
    // 建队事件流 + 行业模板 + 目标层编组都在看板读面里。
    const notes = statusData.mission.checkpoints.map((checkpoint) => checkpoint.note);
    expect(notes[0]).toContain('行业模板：游戏开发队');
    expect(notes.some((note) => note.startsWith('目标层编组：program'))).toBe(true);

    const roster = await registryTool.handler({}, host);
    const rosterData = (roster.structuredContent as { data: { characters: readonly { id: string; name: string }[] } }).data;
    const names = new Set(rosterData.characters.map((character) => character.name));
    for (const member of data.members) {
      expect(names.has(member.name)).toBe(true);
    }
  });

  // ==========================================================================
  // 目标层 program：缺位如实说（服务未接 / 被拒 / 零写 / 回放），不拖累建队、不编造 id
  // ==========================================================================

  it('program 服务未接入 ⇒ 队照常建成，program=null 并说清缺位；不记目标层编组检查点', async () => {
    const host = makeHost();
    const data = await callWizard(host, { goal: '做一个像素游戏' });
    expectWizardTeamBuilt(host, data);
    expect(data.program).toBeNull();
    expect(data.program_note).toContain('未接入本进程');
    expect(checkpointsOf(host, data.mission_id as string).some((note) => note.startsWith('目标层编组：'))).toBe(false);
  });

  it('program 建档被拒 ⇒ 队照常建成，program=null 带拒因；不记目标层编组检查点', async () => {
    const host = makeHost({
      programService: stubProgramService({ ok: false, code: 'program_text_invalid', message: '目标文本不可用' } as ProgramServiceFailure),
    });
    const data = await callWizard(host, { goal: '做一个像素游戏' });
    expectWizardTeamBuilt(host, data);
    expect(data.program).toBeNull();
    expect(data.program_note).toContain('program_text_invalid');
    expect(data.program_note).toContain('目标文本不可用');
    expect(checkpointsOf(host, data.mission_id as string).some((note) => note.startsWith('目标层编组：'))).toBe(false);
  });

  // ==========================================================================
  // 零写面 / 幂等回放 / 前置守门
  // ==========================================================================

  it('零写面（confirm=false）：只回计划，名册 / 编组任务 / program 一样都不动', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService });
    const data = await callWizard(host, { goal: '做一个像素游戏', confirm: false });

    expect(data.status).toBe('planned');
    expect(data.wizard.template).toBe('game-dev');
    expect(seatsOf(data)).toEqual(WIZARD_SEATS);
    expect(data.members).toHaveLength(4);
    expect(data.program).toBeNull();
    expect(data.program_note).toContain('计划面零写');
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(programService.created).toHaveLength(0);
  });

  it('幂等回放：同一个 idempotencyKey 第二次不再建队、不再建 program，回执标 idempotent_replay 且**原样带回 program**', async () => {
    const programService = stubProgramService();
    const host = makeHost({ programService });
    const first = await callWizard(host, { goal: '做一个像素游戏', idempotencyKey: 'wiz-1' });
    expect(first.idempotent_replay).toBe(false);
    expect(first.program?.id).toBe('program_1');

    const second = await callWizard(host, { goal: '做一个像素游戏', idempotencyKey: 'wiz-1' });
    expect(second.idempotent_replay).toBe(true);
    expect(second.mission_id).toBe(first.mission_id);
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(programService.created).toHaveLength(1);
    // 回放**原样带回**首次的 program / program_note ——
    //   program 是终回执的一部分（task_1798860272026_1）：「回放所以 program=null」是对调用方的谎
    //   （program 明明建过）；回放是「原样再给一次首次的终回执」，不是「按 id 重建一份近似品」。
    expect(second.program).toEqual(first.program);
    expect(second.program_note).toBe(first.program_note);
    // 向导段照旧（纯函数重算，同一句话同一个结果）。
    expect(second.wizard.template).toBe('game-dev');
  });

  it('没有活跃 driver ⇒ driver_not_active（与既有建队工具同一套守门），什么都没建', async () => {
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const error = await expectToolError(host, { goal: '做一个像素游戏' });
    expect(error.code).toBe('driver_not_active');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  it('目标为空 ⇒ invalid_arguments（与既有建队工具同一道入参门）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, { goal: '' });
    expect(error.code).toBe('invalid_arguments');
  });

  // ==========================================================================
  // 组合而不重造：向导经 runTeamBootstrap 建队 —— 同一句话下两件工具的队形 / 拟名 / 职责句逐字一致
  // ==========================================================================

  it('组合守卫：同一句话、同样 2 名工人 ⇒ 向导产出的角色名与职责句与 stratix_team_bootstrap 逐字一致', async () => {
    const goal = '做一个像素风平台跳跃游戏';
    const bootstrapHost = makeHost();
    const bootstrap = await teamBootstrapTool.handler(
      { goal, template: 'orchestrator-workers', workerCount: 2 },
      bootstrapHost,
    );
    const bootstrapData = (bootstrap.structuredContent as { data: { members: readonly { name: string; persona: string }[] } }).data;

    // 向导这边用**另一份**同基线的隔离 store（否则它会看见上面那支队 ⇒ 拟名带「一」后缀，比的不是同一件事）。
    const wizardStore = makeStore();
    const wizardRuntime = createCoreRuntime({ store: wizardStore });
    const stopWizardRuntime = wizardRuntime.start();
    try {
      const wizardHost = createCoreMcpHost({
        store: wizardStore,
        dispatch: emitCommand,
        drivers: createTaskDriverService(),
        programService: stubProgramService(),
      });
      const wizard = await callWizard(wizardHost, { goal });

      expect(wizard.members.map((member) => member.name)).toEqual(bootstrapData.members.map((member) => member.name));
      const dutyOf = (persona: string): string => /模板协作：(.+?)。队形：/u.exec(persona)?.[1] ?? '';
      expect(wizard.members.map((member) => dutyOf(member.persona))).toEqual(
        bootstrapData.members.map((member) => dutyOf(member.persona)),
      );
    } finally {
      stopWizardRuntime();
    }

  });
});
