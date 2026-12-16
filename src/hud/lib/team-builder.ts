/**
 * 文件职责：一句话建队②（M2 · task_1797429771733_1）—— 把**已解析的建队意图**
 *   变成**既有 core 命令**（`character.create`），并给出可读回的队伍清单。
 *
 * ============ 为什么是这条链 ============
 * - 「建队」要落地的是**角色档案 + 战场单位**。core 已有唯一落地面：
 *   `character.create` 命令 → core/character/manager 建档 → **同一次 setState** 里
 *   把角色投影成战场单位（core/character/unit-projection.ts）→ 落库 → WorldState 全量广播。
 *   ⇒ 单位天然「在基地可见」，且可被既有派单链路选中（能接单）。
 * - **不新增第二份状态源**：本文件只**算命令**，不持有角色、不落库、不缓存；
 *   命令派出去之后的唯一真相仍是 core 的 store / WorldState。
 * - 人数 / 职责 / 目标的解析在 `src/app/services/team-request-parser.ts`（纯函数，单一事实源）。
 *
 * 输入：TeamRequest（解析结果）+ WorldState 快照（读名册现状与已探测到的 CLI）。
 * 输出：TeamBuildPlan（成员清单 + 待派发命令 + 如实说明 notes）。
 * 禁止事项：
 *   1. 直接 import core/bus —— 派发一律由调用方经 adapter（铁律：HUD 只经 bus-adapter 说话）；
 *   2. 自己建角色 / 写库 —— 那是 core 与 app 层的事；
 *   3. 编造探测结论 —— agent 种类只从 WorldState.detectedAgents 里读，缺省用 claude-code。
 */

import type { TeamRequest, TeamRequestMember } from '../../app/services/team-request-parser';
import { validateCharacterName } from '../../core/character/name';
import { SKIN_IDS } from '../../core/theme/skin-registry';
import type { AgentKind, HudCommand, WorldState } from '../../core/types';
import { isBindableAgentKind } from '../../core/types';


/** 建队缺省用的 agent 种类（探测结果缺席时的兜底；core 认得的词表内建档种类）。 */
export const DEFAULT_TEAM_AGENT_KIND: AgentKind = 'claude-code';

/** 一支队伍里成员位的中文序号（名字用得上：前端一号 / 后端二号 …）。 */
const MEMBER_ORDINALS: readonly string[] = Object.freeze([
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
]);

/** 队伍里的一个成员（命令派出去之前的样子）。 */
export interface TeamBuildMember {
  /** 职责标签。 */
  readonly role: string;
  /** 显示名（已按名册命名规则校验过；必要时降级过 —— 见 notes）。 */
  readonly name: string;
  /** 人设（目标 + 职责）。 */
  readonly persona: string;
  /** 绑定的 CLI agent 种类。 */
  readonly agentKind: AgentKind;
  /** 皮肤资源键。 */
  readonly skinId: string;
  /** true = 职责是按人数兜底补的通用成员。 */
  readonly generic: boolean;
}

/** 建队计划（纯值；派不派由调用方决定）。 */
export interface TeamBuildPlan {
  readonly members: readonly TeamBuildMember[];
  /** 待派发的命令（顺序 = 成员顺序）。 */
  readonly commands: readonly HudCommand[];
  /** 如实说明（改名降级 / 通用成员 / 用了哪种 CLI …）—— 调用方要说给人听。 */
  readonly notes: readonly string[];
}

/**
 * 队里可用的 CLI agent 种类（探测到且**确认已安装**、且属可建档词表）。
 *
 * why 只认 installed：探测 status 只说明「这次探测的结论」，installed 才是二进制的客观存在。
 * 探测结果一个都没有 ⇒ 回落 DEFAULT_TEAM_AGENT_KIND（建档合法；能不能真跑由运行期裁决）。
 */
export function resolveTeamAgentKinds(state: WorldState | null): readonly AgentKind[] {
  const detected = state?.detectedAgents ?? [];
  const kinds: AgentKind[] = [];
  for (const entry of detected) {
    if (!entry.installed) continue;
    if (!isBindableAgentKind(entry.kind)) continue;
    if (kinds.includes(entry.kind)) continue;
    kinds.push(entry.kind);
  }
  return kinds.length > 0 ? kinds : [DEFAULT_TEAM_AGENT_KIND];
}

/**
 * 给一个成员位起名（并躲开名册里已有的名字）。
 *
 * 口径：候选名按固定顺序试，第一个**既合法又不重名**的胜出。
 * why 要试候选：名册命名规则（core/character/name.ts）会拒掉含占位词的
 *   （「测试」是占位词 ⇒ 「测试一号」建不出来）与型号形态的名字 ⇒ 这类成员**降级**成
 *   「队员一号」，并在 notes 里如实说明（职责标签仍是「测试」，只是显示名换了一个）。
 *
 * 三种结果分别如实上报（调用方要说得出口）：
 *   · `downgraded` —— 用了非首选形态的名字（占位词 / 重名换名）；
 *   · `conflicted` —— 连兜底名都不合法或已占用 ⇒ core 可能拒收（回 Notice，不静默建出）。
 */
export function resolveTeamMemberNames(
  members: readonly TeamRequestMember[],
  takenNames: readonly string[],
): { names: string[]; downgraded: boolean; conflicted: boolean } {
  const used = new Set(takenNames);
  const names: string[] = [];
  let downgraded = false;
  let conflicted = false;
  members.forEach((member, index) => {
    const ordinal = MEMBER_ORDINALS[index] ?? String(index + 1);
    const preferred = `${member.role}${ordinal}号`;
    const candidates = [
      preferred,
      `${member.role}${ordinal}`,
      `队员${ordinal}号`,
      `队员${ordinal}`,
    ];
    let picked: string | null = null;
    for (const candidate of candidates) {
      const validation = validateCharacterName(candidate);
      if (!validation.ok) continue;
      if (used.has(validation.name)) continue;
      picked = validation.name;
      break;
    }
    if (picked === null) {
      // 候选全不合规或全撞名：兜底用序号名，并**如实标记**（core 可能拒收 ⇒ 回 Notice）。
      picked = `队员${ordinal}号`;
      downgraded = true;
      conflicted = true;
    } else if (picked !== preferred) {
      downgraded = true;
    }
    used.add(picked);
    names.push(picked);
  });
  return { names, downgraded, conflicted };
}

/** 拼人设：职责 + 目标 + 干活口径（短、可执行；core 的 persona 上限 32k，不设额外闸门）。 */
export function buildTeamPersona(role: string, goal: string): string {
  return [
    `你是队伍里的「${role}」。`,
    `团队目标：${goal}。`,
    '围绕目标工作，改动保持最小、不越界；',
    '完成后自检，并如实汇报做了什么、验证到哪一步。',
  ].join('');
}

/**
 * 「这句是不是建队意图」的判据（纯函数）。
 *
 * why 要单独判：指挥台的输入面只有**一个**输入框（task_154 起双框合一）——
 *   非 `/` 开头的话，默认语义是「用户提示词 → 直接发起任务」。
 *   若不判意图，一句「帮我建一个三人开发队」会被当成提示词派成任务（建不出队）。
 *
 * why 用**动词短语白名单**而不是「句子里有队字」：
 *   「总结这个团队的需求」里有「团队」也有「组」，但它是**提示词**，不是建队。
 *   白名单只收「建 / 组建 / 组个 / 组一 / 组队 / 组织 / 拉个 / 拉一 / 搭个 / 搭 / 凑个 / 凑 /
 *   来个 / 来一 / 来 / 建个 / 建一 / 建」这些**建队动词**，且要求队词（队 / 团队 / 小队 /
 *   支队 / 班组）出现在动词之后 10 字以内 —— 既认得「建一个三人开发队」，又不吃普通提示词。
 */
const TEAM_REQUEST_PATTERN =
  /(组建|组织|组个|组一|组队|建个|建一|建|拉个|拉一|拉|搭个|搭|凑个|凑|来个|来一|来)[^，。！？、\n]{0,10}?(队|团队|小队|支队|班组)/;

/** 这句话是不是在要求「建队」。 */
export function looksLikeTeamRequest(text: string): boolean {
  const input = typeof text === 'string' ? text.trim() : '';
  if (input.length === 0) return false;
  const match = TEAM_REQUEST_PATTERN.exec(input);
  if (!match) return false;
  // 「排队」不是建队（同形词挡一道；建队动词 + 排队 的句子极罕见，但别误伤）。
  if (match[0].includes('排队')) return false;
  return true;
}

/**
 * 把建队意图算成「成员清单 + 待派发命令」。
 *
 * @param request 已解析的建队意图（人数已定、职责已定、目标已定）。
 * @param state WorldState 快照（读名册重名 + 已探测到的 CLI；null = 还没收到广播）。
 */
export function buildTeamPlan(request: TeamRequest, state: WorldState | null): TeamBuildPlan {
  const agentKinds = resolveTeamAgentKinds(state);
  const taken = (state?.characters ?? []).map((character) => character.name);
  const { names, downgraded, conflicted } = resolveTeamMemberNames(request.members, taken);

  const notes: string[] = [];
  if (downgraded) notes.push('有成员的名字被名册规则降级过（如职责含占位词）或与名册重名换过');
  if (conflicted) notes.push('有成员的名字既不合规又与名册重名 · core 可能拒收并回 Notice（不会静默建出）');
  const genericCount = request.members.filter((member) => member.generic).length;
  if (genericCount > 0) notes.push(`其中 ${genericCount} 位是按人数补的通用成员（你没点名职责）`);

  const members: TeamBuildMember[] = [];
  const commands: HudCommand[] = [];
  request.members.forEach((member, index) => {
    const name = names[index];
    const agentKind = agentKinds[index % agentKinds.length];
    const skinId = SKIN_IDS[index % SKIN_IDS.length];
    const persona = buildTeamPersona(member.role, request.goal);
    members.push({ role: member.role, name, persona, agentKind, skinId, generic: member.generic });
    commands.push({ type: 'character.create', name, agentKind, skinId, persona });
  });

  if (agentKinds.length === 1 && agentKinds[0] === DEFAULT_TEAM_AGENT_KIND
    && !(state?.detectedAgents ?? []).some((entry) => entry.installed)) {
    notes.push(`本机还没探测到可用的 CLI agent · 暂按 ${DEFAULT_TEAM_AGENT_KIND} 建档，能否真跑由运行期裁决`);
  }

  return { members, commands, notes };
}
