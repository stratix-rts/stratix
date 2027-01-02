/**
 * 文件职责：`stratix_team_wizard` —— **一句话建队向导 M2-M1**（docs/AGENT-LOOPS §2 / §3）的
 *   **行业模板入口**：一句人话目标 ⇒ 关键词匹配**内置行业模板表**（游戏开发队 / 通用工程队两类）⇒
 *   组合既有 team / character / program 机制生成「编排者 1 + 工人 2 + 复核者 1」的团队实例 ⇒
 *   护栏默认值**硬编码**（最大返修 3 轮 / 在制品上限 / 真实验证停止条件 —— 不开覆盖入参）。
 *   未命中模板 ⇒ 落**通用工程队**并在回执里注明。团队 + 角色落世界态，看板读面可列出。
 *
 * ============ 组合了什么（先读后写，一个字都不重写）============
 *   · **team + character**：`runTeamBootstrap`（本目录 `team-bootstrap.ts` 的一次建队调用入口）——
 *     队形装配 / 拟名 / 人设 / 护栏合同 / 写面（立编组 → 建档 ×N → 派工 → 检查点 → 接单开工）/
 *     幂等台账在那里只有一份。本件只做两件它没有的事：把「一句话」翻成**行业模板**、把队形**定死**
 *     （编排者-工人 + 评估-优化循环 = 1 编排者 + 2 工人 + 1 复核者），再以 `domain` 注入行业侧重。
 *   · **program**：`host.programService.createProgram`（`stratix_program_create` 同一个口，program 级
 *     goal 编组，SAC W4）—— 队建成后为这句话立一份**目标层编组**（climbing · round 0 · 叶子后挂），
 *     编排者派出的任务经服务面 attachTask 挂成它的叶子；program id 记一条编组任务检查点（看板可回放）。
 *     服务未接入（stdio 等宿主）/ 建档被拒 ⇒ 团队照常建成，回执 `program: null` + `program_note` 如实说清。
 *
 * ============ 为什么行业模板与队形模板是两张表 ============
 *   行业（游戏开发 / 通用工程）回答「这支队为谁活、验收看什么」；队形（顺序链 / 并行 / 编排者-工人 /
 *   评估-优化）回答「怎么分工」。两者正交：既有队形模板表（team-intent-matcher）一个字不动，
 *   本文件的行业模板表只补行业那一轴 —— 不把行业词塞进意图匹配器的信号词表（那会让「做个游戏」
 *   被当成一种建队方式）。
 *
 * ============ 护栏默认值为什么硬编码 ============
 *   AGENT-LOOPS §2：小白不需要懂护栏，**默认值自动带上**；§3：缺护栏不上线。⇒ 本工具**没有**
 *   超时 / 预算 / 审批 / 返修 / 在制品任何一项的覆盖入参 —— 数值只引用既有事实源
 *   （`TEAM_GUARDRAIL_FACTS`），由守卫钉住（见 `__tests__/team-wizard.test.ts`：事实源一改即红）。
 *   要调护栏的调用方走 `stratix_team_bootstrap`（开了覆盖入参）。
 *
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 建档 / 立编组 / 派工 / 开工 / 检查点全走既有 HudCommand（经 runTeamBootstrap）；
 *   2. 编造护栏数值、编造 id（没落地就如实报 null，不回一个假的 program id / mission id）；
 *   3. 把「认不出行业」当失败硬拒（认不出落通用工程队，并在回执里注明）；
 *   4. 把 program 缺位说成成功（服务没接 / 被拒 ⇒ `program: null` + 原因）。
 *
 * @since task_1798423742012_33（M2-M1 · 一句话建队向导的行业模板入口）。
 */

import { MAX_PREVIEW_GOAL_CODEPOINTS, TEAM_GUARDRAIL_FACTS } from '../../../app/services/team-preview-service';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { countCodePoints, optionalBoolean, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';
import {
  runTeamBootstrap,
  type BootstrapData,
  type TeamBootstrapDomain,
} from './team-bootstrap';

// ============================================================================
// 行业模板表（内置两类；未命中 ⇒ 通用工程队）
// ============================================================================

/** 内置行业模板 id。 */
export type WizardTeamTemplateId = 'game-dev' | 'general-engineering';

/** 一类行业模板。 */
export interface WizardTeamTemplate {
  readonly id: WizardTeamTemplateId;
  readonly label: string;
  /** 关键词（CJK 走子串命中；纯 ASCII 词按词边界命中 —— `ci` 不会撞进 `specific`）。 */
  readonly keywords: readonly string[];
  /** 这支队为谁活的一句话（进 persona 与编组 brief 需求段）。 */
  readonly focus: string;
  /** 句子里没点名职责时，两名工人的缺省职责。 */
  readonly workerDuties: readonly string[];
  /** 追加到编组 brief 验收段的行业验收口径。 */
  readonly acceptanceAddendum: string;
}

/** 未命中时的兜底模板（通用工程队 —— 任何工程目标都能装的缺省档）。 */
const FALLBACK_TEMPLATE_ID: WizardTeamTemplateId = 'general-engineering';

/**
 * 内置行业模板表（先内置两类）。
 *
 * why 关键词而既有意图匹配器的信号词：意图匹配器认的是**建队方式**（「你看着分工」），
 *   这里认的是**行业**（「做个像素游戏」）；词表按各自轴维护，互不混用。
 */
export const WIZARD_TEAM_TEMPLATES: readonly WizardTeamTemplate[] = Object.freeze([
  Object.freeze({
    id: 'game-dev',
    label: '游戏开发队',
    keywords: Object.freeze([
      '游戏', '关卡', '玩法', '像素', '体素', '精灵图', 'sprite', 'npc', 'boss', 'phaser', 'godot',
      'unity', 'unreal', 'shader', '着色器', '三渲二', '音效', '回合制', 'rpg', '平台跳跃', '游戏引擎', '美术管线',
    ]),
    focus: '这支队为可玩性活：玩法与逻辑、场景与美术资源两条线并进，关键画面必须留截图目验。',
    workerDuties: Object.freeze(['玩法与逻辑实现', '场景与美术资源']),
    acceptanceAddendum: '行业验收：构建 0 错误之外，关键画面留截图目验（玩法走通一遍 + 画面无破图）。',
  }),
  Object.freeze({
    id: 'general-engineering',
    label: '通用工程队',
    keywords: Object.freeze([
      '接口', 'api', '服务', '后端', '前端', '数据库', 'sql', '缓存', '重构', '修复', 'bug', '测试', '单测',
      '部署', '流水线', '脚本', 'ci', 'cli', '性能', '日志', '监控', 'sdk', '类型', '文档', '运维', '迁移', '登录',
    ]),
    focus: '这支队为可交付活：功能实现与测试验证两条线并进，改动以类型检查与测试全绿为准。',
    workerDuties: Object.freeze(['功能实现', '测试与自动化验证']),
    acceptanceAddendum: '行业验收：类型检查与相关测试全绿之外，改动面逐条对照需求说清做了什么。',
  }),
]);

/** 按 id 取行业模板（表里没有 = 本文件的表坏了，直接抛 —— 不静默回落）。 */
export function wizardTeamTemplate(id: WizardTeamTemplateId): WizardTeamTemplate {
  const found = WIZARD_TEAM_TEMPLATES.find((template) => template.id === id);
  if (!found) throw new Error(`行业模板表里没有「${id}」（内置模板表与类型不一致）`);
  return found;
}

/** 关键词命中（CJK 子串；纯 ASCII 词按词边界）。 */
function keywordHits(haystack: string, keyword: string): boolean {
  if (/^[a-z]+$/u.test(keyword)) {
    return new RegExp(`(^|[^a-z0-9])${keyword}([^a-z0-9]|$)`, 'iu').test(haystack);
  }
  return haystack.includes(keyword);
}

/** 模板匹配结果。 */
export interface WizardTemplateMatch {
  readonly templateId: WizardTeamTemplateId;
  /** matched = 关键词认出来的；fallback = 没认出来（或两类信号打平）⇒ 落通用工程队。 */
  readonly source: 'matched' | 'fallback';
  /** 命中的关键词（去重、按词表顺序）。 */
  readonly matchedKeywords: readonly string[];
  /** 给调用方看的注明（未命中 / 打平时说明为什么落通用工程队；命中 = null）。 */
  readonly note: string | null;
}

/**
 * 一句话 ⇒ 行业模板（关键词匹配）。
 *
 * 判据：按**命中的不同关键词个数**比大小；有且只有一类命中最多（且 > 0）⇒ 它胜；
 * 零命中、或最多的一档有两类以上打平 ⇒ 不替用户选，落通用工程队并注明。
 */
export function matchWizardTeamTemplate(goal: string): WizardTemplateMatch {
  const haystack = goal.toLowerCase();
  const fallback = wizardTeamTemplate(FALLBACK_TEMPLATE_ID);
  const hits = WIZARD_TEAM_TEMPLATES.map((template) => ({
    template,
    matched: template.keywords.filter((keyword) => keywordHits(haystack, keyword)),
  }));
  const fallbackHits = hits.find((hit) => hit.template.id === fallback.id)?.matched ?? [];

  const ranked = [...hits].sort((a, b) => b.matched.length - a.matched.length);
  // 表非空是本文件的常量（两类）；兜一个空命中项只为让类型收窄，不改变判据。
  const top = ranked[0] ?? { template: fallback, matched: [] as string[] };
  const runnersUp = ranked.filter((hit) => hit !== top && hit.matched.length === top.matched.length);
  if (top.matched.length > 0 && runnersUp.length === 0) {
    return { templateId: top.template.id, source: 'matched', matchedKeywords: [...top.matched], note: null };
  }
  // 零命中 / 打平 ⇒ 通用工程队（注明原因；命中的通用词照实列出）。
  const tied = [top, ...runnersUp];
  const note = top.matched.length === 0
    ? `这句话没命中任何行业模板 ⇒ 落${fallback.label}`
    : `${tied.map((hit) => hit.template.label).join('与')}各命中 ${top.matched.length} 个关键词 ⇒ 不替你选，落${fallback.label}`;
  return { templateId: fallback.id, source: 'fallback', matchedKeywords: [...fallbackHits], note };
}

// ============================================================================
// 队形与护栏（定死，不开覆盖入参）
// ============================================================================

/** 向导定死的队形（编排者-工人；评估-优化循环由 runTeamBootstrap 恒 graft 上复核者位）。 */
export const WIZARD_FORMATION = 'orchestrator-workers' as const;

/** 向导定死的工人数（⇒ 团队恒为 1 编排者 + 2 工人 + 1 复核者）。 */
export const WIZARD_WORKER_COUNT = 2;

/**
 * 护栏默认值（**硬编码** —— 本工具没有覆盖入参）。数值全部引用既有事实源，不另造数：
 *   · 最大返修 3 轮 ← `TEAM_GUARDRAIL_FACTS.maxReworkRounds`（= DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS，AGENT-LOOPS §3.2）；
 *   · 在制品上限 ← `TEAM_GUARDRAIL_FACTS.wipLimit`（= DEFAULT_MISSION_WIP_LIMIT，§3.4）；
 *   · 真实验证停止条件 ← `TEAM_GUARDRAIL_FACTS.verificationStopCondition`（§3.1）。
 */
export const WIZARD_GUARDRAIL_DEFAULTS = Object.freeze({
  maxReworkRounds: TEAM_GUARDRAIL_FACTS.maxReworkRounds,
  wipLimit: TEAM_GUARDRAIL_FACTS.wipLimit,
  verificationStopCondition: TEAM_GUARDRAIL_FACTS.verificationStopCondition,
});

/** 行业模板 → runTeamBootstrap 的 domain 注入。 */
function domainOf(template: WizardTeamTemplate): TeamBootstrapDomain {
  return {
    id: template.id,
    label: template.label,
    focus: template.focus,
    defaultDuties: [...template.workerDuties],
    acceptanceAddendum: template.acceptanceAddendum,
  };
}

// ============================================================================
// program 编组（目标层；缺位如实说）
// ============================================================================

/** 回执里的 program 段（字段名与 ProgramState 一一对应，snake_case）。 */
interface WizardProgramView {
  readonly id: string;
  readonly goal_phase: string;
  readonly round: number;
  readonly max_rounds: number;
}

interface WizardProgramOutcome {
  readonly program: WizardProgramView | null;
  readonly note: string;
}

/**
 * 队建成后为这句话立一份 program（目标层编组），并把 program id 记一条编组任务检查点。
 *
 * 顺序为什么是「队先、program 后」：program 是给一支**已建成**的队挂目标层 —— 队没建成就不挂
 *   （不给一支不存在的队留下孤儿 program）；缺位不拖累建队（服务没接 / 被拒 ⇒ 回执如实说清）。
 */
async function attachProgram(
  host: McpHost,
  goal: string,
  missionId: string | null,
): Promise<WizardProgramOutcome> {
  if (!missionId) {
    return { program: null, note: '编组任务 id 缺位（建队回执异常）· program 不建档' };
  }
  if (!host.programService) {
    return {
      program: null,
      note: 'program 编组服务未接入本进程（stdio 等宿主）· 团队照常建成，目标层编组缺位',
    };
  }
  try {
    const outcome = await host.programService.createProgram(goal.trim(), null);
    if (!outcome.ok) {
      return {
        program: null,
        note: `program 建档被拒（${outcome.code}）：${outcome.message} · 团队照常建成，目标层编组缺位`,
      };
    }
    const program = outcome.program;
    host.dispatchCommand({
      type: 'mission.checkpoint',
      missionId,
      note: `目标层编组：program ${program.id} 已为这句话建档（${program.goalPhase} · round ${program.round}）—— 编排者派出的任务经 attachTask 挂成它的叶子，叶子终态驱动聚合推进`,
    });
    return {
      program: {
        id: program.id,
        goal_phase: program.goalPhase,
        round: program.round,
        max_rounds: program.maxRounds,
      },
      note: 'program 已为这句话建档（climbing · round 0 · 叶子后挂）：编排者派出的任务经 attachTask 挂成它的叶子，叶子终态驱动聚合推进',
    };
  } catch (error) {
    return {
      program: null,
      note: `program 建档抛错（${error instanceof Error ? error.message : String(error)}）· 团队照常建成，目标层编组缺位`,
    };
  }
}

/**
 * 这一轮到底该不该建 program（**终回执的一部分**）。
 *
 * why 不再按「回放」单列一支：回放路径**不走本函数** —— runTeamBootstrap 把台账里那份
 *   **完整**终回执原样返回（program / program_note 与首次逐字段一致）。
 *   改前那句「幂等回放 ⇒ program=null」是对调用方的谎：program 明明建过。
 */
async function resolveProgramOutcome(
  host: McpHost,
  goal: string,
  data: BootstrapData,
  confirm: boolean,
): Promise<WizardProgramOutcome> {
  if (!confirm) {
    return { program: null, note: '计划面零写：program 不建档（confirm=true 落盘时才建）' };
  }
  const status = data.status as string | undefined;
  if (status !== 'succeeded') {
    return {
      program: null,
      note: '建队没走完（见 failed_step / error）：program 不建档 —— 不给一支没建成的队挂目标层编组',
    };
  }
  return attachProgram(host, goal, (data.mission_id as string | null) ?? null);
}

/** 终回执的 next 段（计划面 / 没走完 / 建成了，三种形态各自说清下一步）。 */
function buildNext(
  goal: string,
  data: BootstrapData,
  program: WizardProgramView | null,
): { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly hint: string } {
  const status = data.status as string | undefined;
  const missionId = (data.mission_id as string | null) ?? null;
  if (status === 'planned') {
    return {
      tool: 'stratix_team_wizard',
      args: { goal: goal.trim(), confirm: true },
      hint: '把 confirm 改成 true 就按这份计划落盘（建档 ×4 + 立编组 + 派工 + 接单开工 + 立目标层 program）',
    };
  }
  if (status === 'failed') {
    return {
      tool: 'stratix_mission_status',
      args: missionId ? { mission_id: missionId } : {},
      hint: '建队没走完（见 failed_step / error）—— 已落地的角色与编组任务如实列出、不回滚；处置后重试请换一个 idempotencyKey',
    };
  }
  return {
    tool: 'stratix_mission_status',
    args: missionId ? { mission_id: missionId } : {},
    hint: `队伍已在看板上（编组任务 + 4 个单位）· 用 stratix_registry 复核名册；用 stratix_task_assign 给某位成员派活${program ? `；叶子任务挂进 program ${program.id}` : ''}`,
  };
}

// ============================================================================
// 工具注册项
// ============================================================================

/** 工具面：一句话 ⇒ 一支带行业侧重与硬编码护栏的队（默认一键落盘；confirm=false = 零写计划面）。 */
export const teamWizardTool: ToolSpec = {
  name: 'stratix_team_wizard',
  domain: 'team',
  verb: 'wizard',
  // 清单位次：排在 stratix_team_bootstrap（36.5）之后 —— 既有工具的相对次序不变（见 registry.ts 的排序口径）。
  order: 36.6,
  description: [
    '一句话建队向导（行业模板）：给一句人话目标（例「做一个像素风平台跳跃游戏，有两关和一个 boss」），本工具按关键词选',
    '**内置行业模板**（游戏开发队 / 通用工程队）→ 组出「1 名编排者 + 2 名工人 + 1 名复核者」并带上**硬编码**的护栏默认值',
    '（最大返修 3 轮 / 在制品上限 / 真实验证停止条件）→ 建档 ×4 + 立编组任务 + 派工 + 接单开工，再为这句话立一份目标层 program。',
    '生成的角色随即进名册与战场（**可以接单**），队伍在看板上就是那条编组任务（4 个单位 + 建队检查点事件流）。',
    '何时用：手上只有一句话、不想懂队形与护栏 —— 本工具没有队形 / 人数 / 护栏的覆盖入参，给了也不认。',
    '何时不用：要调队形 / 人数 / 超时 / 预算 —— 用 stratix_team_bootstrap；想先看计划再落盘（两段式）—— 用 stratix_team_create；',
    '只想建一个角色 —— 用 stratix_character_create。',
    '模板匹配：按关键词命中数选行业模板；没命中、或两类打平 ⇒ 落**通用工程队**，回执 wizard.template_source=fallback',
    '并带 wizard.note 注明原因（不替你选、也不装作认出来了）。',
    '护栏默认值不可覆盖（数值只引用既有事实源）：最大返修 3 轮（达上限转副驾确认）/ 在制品上限 / 真实验证作停止条件',
    '（验收命令全部 exit 0 才算完成）；随编组任务 brief 落进世界态，事后读得回。',
    'program：队建成后为这句话建一份目标层编组（climbing · round 0 · 叶子后挂），program id 记一条编组任务检查点；',
    'program 服务未接入 / 被拒 ⇒ 团队照常建成，回执 program=null + program_note 如实说清。',
    'confirm 缺省 **true** = 直接落盘；confirm=false = 零写（只回计划）。',
    '硬前置（与界面向导同一套守门）：本项目要有**活跃 driver**（确认者）与**非空名册**。',
    '幂等：同一个 idempotencyKey 重复调用回放首次的**完整**终回执（不再建第二支队、不再建 program；',
    '回放原样带回首次的 program / program_note —— 不写「回放所以 program=null」）；台账有界（32 条 FIFO，只淘汰已完成记录）。',
    '作用域 = **实例 id + 幂等键** —— 不同实例用同一个键各建各的，互不串回执。',
    '台账落点随宿主：挂了持久账的宿主（网关 / service）⇒ 账落在 <dataDir>/team-idempotency.json，**跨重启可恢复**；',
    '没有 dataDir 的宿主（stdio 等）⇒ 回落**进程级**内存台账（网关重启即清空，重启后同键会再建一队）。',
    '同键的建队没走完（台账里是未决记录）⇒ 后续同键调用 fail-closed（不再建一队）；要真正重做请换键。',
    '错误：invalid_arguments（目标为空 / 超长 / 名册为空 / 名册已满 / 拟名被拒）/ driver_not_active（本项目没有活跃 driver）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      goal: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_PREVIEW_GOAL_CODEPOINTS,
        description: `一句话目标（必填）。trim 后非空、≤ ${MAX_PREVIEW_GOAL_CODEPOINTS} 码点；行业模板从这句话里认。`,
      },
      confirm: {
        type: 'boolean',
        default: true,
        description: '是否落盘。缺省 true = 直接建队 + 立目标层 program；false = 零写（只回计划，不建 program）。',
      },
      instanceId: {
        type: 'string',
        maxLength: 200,
        description: '项目实例 id（选填）。缺省 = 当前默认实例。',
      },
      idempotencyKey: {
        type: 'string',
        maxLength: 200,
        description: '幂等键（选填）。同一个键重复调用回放首次的完整终回执（含 program），不再建第二支队。作用域含实例 id（不同实例同键各建各的）。台账随宿主：挂了持久账的宿主跨重启可恢复；无 dataDir 的宿主仅进程级（重启后不保留）。',
      },
    },
    required: ['goal'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
  readOnly: false,
  argumentContract: 'goal 必填（≤ 200 码点，一句人话）；confirm / instance_id / idempotency_key 选填。没有队形 / 人数 / 护栏的覆盖入参（护栏默认值硬编码）。',
  handler: async (args, host) => {
    // —— 入参（形状与范围）——
    const goal = requireString(args, 'goal');
    if (countCodePoints(goal) > MAX_PREVIEW_GOAL_CODEPOINTS) {
      throw new McpToolError('invalid_arguments', `目标超过 ${MAX_PREVIEW_GOAL_CODEPOINTS} 码点上限`, {
        hint: '写短一点，一句话说清要做什么',
      });
    }
    const confirm = optionalBoolean(args, 'confirm', true);
    const instanceId = optionalString(args, 'instanceId') ?? DEFAULT_INSTANCE_ID;
    const idempotencyKey = optionalString(args, 'idempotencyKey');

    // —— 行业模板匹配（纯函数；同一句话恒同一个结果）——
    const match = matchWizardTeamTemplate(goal);
    const template = wizardTeamTemplate(match.templateId);

    // —— 建队：组合 runTeamBootstrap（队形定死 + 行业模板注入；护栏不开覆盖）——
    //   **program 是终回执的一部分**：由 finalizeExtra 在最外层补齐 —— 建队写面之后、
    //   幂等账原子替换写最终回执**之前**（回放必须原样带回 program / program_note）。
    //   回放路径不走这个钩子：runTeamBootstrap 直接把台账里那份**完整**终回执原样返回。
    const run = await runTeamBootstrap(host, {
      goal,
      template: WIZARD_FORMATION,
      formationLocked: true,
      workerCount: WIZARD_WORKER_COUNT,
      confirm,
      instanceId,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      domain: domainOf(template),
      // 意图段记**实际**发起的工具名（向导经本件组合 ⇒ 台账里不留假名）。
      tool: 'stratix_team_wizard',
      finalizeExtra: async (data) => {
        const programOutcome = await resolveProgramOutcome(host, goal, data, confirm);
        return {
          wizard: {
            template: match.templateId,
            template_label: template.label,
            template_source: match.source,
            matched_keywords: [...match.matchedKeywords],
            note: match.note,
            formation_locked: WIZARD_FORMATION,
            worker_count: WIZARD_WORKER_COUNT,
            guardrail_defaults: {
              max_rework_rounds: WIZARD_GUARDRAIL_DEFAULTS.maxReworkRounds,
              wip_limit: WIZARD_GUARDRAIL_DEFAULTS.wipLimit,
              verification_stop_condition: WIZARD_GUARDRAIL_DEFAULTS.verificationStopCondition,
            },
            guardrail_overridable: false,
          },
          program: programOutcome.program,
          program_note: programOutcome.note,
          next: buildNext(goal, data, programOutcome.program),
        };
      },
    });

    return toToolResult({ ok: true, data: run.data });
  },
};
