/**
 * 文件职责：一句话建队的**入口侧触发与展示**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 * ============ 收敛后的口径（三入口一份事实源）============
 * 建队的**队形 / 护栏 / 建档与立任务语义**只有一份：后端「预览 → 确认」链
 *   （app/services/team-preview-service.ts；队形规格的事实源是 team-intent-matcher 的模板表）。
 *   旧的「HUD 自己解析人数与职责、自己造 character.create 命令」那条**手写建队路径已删**
 *   —— 那正是 G4 里命令面板与看板向导各说一套的根源。
 *   本文件只剩入口自己的两件事：
 *   ① 触发判定：这句话是不是在要求建队（各入口的触发方式不同，允许不同）；
 *   ② 展示文案：把后端回的预览 / 确认回执说成人话（各入口的展示差异，允许不同）。
 *
 * ============ 来源标注的展示（@since task_1797526561036_18）============
 * 后端预览回执新增**人数来源**（用户指定 vs 模板默认）与逐位**职责来源**
 *   （用户点名 vs 模板补位）—— 入口把这两项显示出来（读得到就显示，读不到就不显示）。
 *   形状仍从事实源（app/services/team-intent-matcher）导入，不在本文件重写一遍。
 *
 * ============ 触发判定的口径 ============
 * - 动词短语白名单（既有口径）：「建 / 组建 / 组队 …」这类建队动词 + 队词 ⇒ 建队意图；
 * - 模板信号：句子里已经点了建队方式 ⇒ 也是建队意图。
 *   这里**直接调用后端同一份匹配器**（app/services/team-intent-matcher 的 matchTeamIntent），
 *   **不在 HUD 侧复刻任何词表** —— 复刻 = 第二份事实源 = 前端二次猜测（AGENT-LOOPS §3 反模式）。
 *   同一函数、同一句话 ⇒ HUD 的路由判断与后端的模板判定必然一致。
 *
 * ============ 禁止事项 ============
 *   1. 在 HUD 侧算队形 / 造护栏 / 造建档命令 —— 那是后端预览链的职责（各写一份 = 漂移）；
 *   2. 改写后端给的 message / suggestion —— 兜底文案**原样透出**；
 *   3. import core/bus —— HUD 只经 adapter 说话（总线铁律）。
 */

import { matchTeamIntent } from '../../app/services/team-intent-matcher';
import type {
  TeamDutySource,
  TeamHeadcountSource,
} from '../../app/services/team-intent-matcher';
import type {
  TeamWizardConfirmResult,
  TeamWizardMember,
  TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';

/**
 * 带来源标注的成员位（后端在成员位上带 `dutySource`；契约未扩展时按缺省处理）。
 *
 * why 类型从**事实源**导入而不重写一遍：`dutySource` / `headcountSource` 的形状只在
 *   app/services/team-intent-matcher 一处定义（两边各写一份 = 术语漂移的起点）。
 *   本文件只做「读得到就显示，读不到就不显示」。
 */
type MemberWithSource = TeamWizardMember & { readonly dutySource?: TeamDutySource };

/** 带来源标注的预览（后端在预览上带 `headcountSource`）。 */
type PreviewWithSource = Omit<TeamWizardPreview, 'orchestrator' | 'workers' | 'reviewer'> & {
  readonly orchestrator: MemberWithSource;
  readonly workers: readonly MemberWithSource[];
  readonly reviewer: MemberWithSource;
  readonly headcountSource?: TeamHeadcountSource;
};

/**
 * 「这句是不是建队意图」的判据（纯函数）。
 *
 * why 要单独判：指挥台的输入面只有**一个**输入框（task_154 起双框合一）——
 *   非 `/` 开头的话，默认语义是「用户提示词 → 直接发起任务」。
 *   若不判意图，一句建队请求会被当成提示词派成任务（建不出队）。
 *
 * why 用**动词短语白名单**而不是「句子里有队字」：
 *   「总结这个团队的需求」里有「团队」也有「组」，但它是**提示词**，不是建队。
 *   白名单只收「建 / 组建 / 组个 / 组一 / 组队 / 组织 / 拉个 / 拉一 / 搭个 / 搭 / 凑个 / 凑 /
 *   来个 / 来一 / 来 / 建个 / 建一 / 建」这些**建队动词**，且要求队词（队 / 团队 / 小队 /
 *   支队 / 班组）出现在动词之后 10 字以内 —— 既认得「建一个三人开发队」，又不吃普通提示词。
 */
const TEAM_REQUEST_PATTERN =
  /(组建|组织|组个|组一|组队|建个|建一|建|拉个|拉一|拉|搭个|搭|凑个|凑|来个|来一|来)[^，。！？、\n]{0,10}?(队|团队|小队|支队|班组)/;

/** 这句话是不是在用动词短语要求「建队」。 */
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
 * 入口的**建队触发判定**：动词短语建队句 **或** 已经点了建队方式（模板信号）。
 *
 * why 要加模板信号那一支：模板说法（§2 四类）是这条链路的**规范说法**，
 *   只认动词短语的话，用户照着产品文案打的那句话反而进不了建队链（会被当提示词派成任务）。
 *   这里调的是后端**同一份**匹配器（不是第二份词表）⇒ 两端口径必然一致。
 */
export function looksLikeTeamBuildRequest(text: string): boolean {
  if (looksLikeTeamRequest(text)) return true;
  const input = typeof text === 'string' ? text.trim() : '';
  if (input.length === 0) return false;
  return matchTeamIntent(input).ok;
}

/**
 * 确认建队的触发词（入口自己的确认方式）。
 *
 * why 要显式白名单：预览是**合同**（确认前零写），确认必须是**显式动作**；
 *   白名单之外的话一律当新的一句请求（不猜）。
 */
const TEAM_CONFIRM_PHRASES: readonly string[] = Object.freeze([
  '确认建队', '确认执行', '开始建队', '确认', '执行',
]);

/** 这句话是不是在确认刚才那张团队预览。 */
export function isTeamBuildConfirmPhrase(text: string): boolean {
  const input = typeof text === 'string' ? text.trim() : '';
  if (input.length === 0) return false;
  return TEAM_CONFIRM_PHRASES.includes(input);
}

/**
 * 预览回执的人话摘要（入口自己的展示差异；**数据一律后端给的原值**）。
 *
 * why 把护栏数值也说出来：三条入口带的护栏必须逐字相同 ——
 *   让用户在任一入口都能看到同一套数字，漂移就藏不住。
 * why 把**人数来源**与**职责来源**也说出来（@since task_1797526561036_18）：
 *   用户说「三人队」「负责前端」之后，回执得说清「这个人数是你说的还是模板定的」
 *   「这个职责是你点的还是我补的」—— 不说清楚就等于「说了不算」。
 */
export function formatTeamPreviewSummary(preview: TeamWizardPreview): string {
  const withSource = preview as PreviewWithSource;
  const members = [withSource.orchestrator, ...withSource.workers, withSource.reviewer];
  const roles = members.map((member) => member.roleLabel).join('·');
  const guardrails = preview.guardrails;
  const lines: string[] = [
    `团队预览就绪 · ${members.length} 人（${roles}）`,
    `模板 ${preview.templateLabel}`,
  ];
  const headcount = withSource.headcountSource;
  if (headcount) {
    lines.push(`人数来源 ${headcount.label} · ${headcount.note}`);
  }
  const named = members.filter((member) => member.dutySource?.duty);
  if (named.length > 0) {
    const genericCount = members.filter((member) => member.dutySource?.generic).length;
    const dutyLine = named.map((member) => `${member.dutySource?.duty}（用户指定）`).join('、');
    lines.push(`职责 ${dutyLine}${genericCount > 0 ? ` · 另有 ${genericCount} 位用户未点名（按模板补位）` : ''}`);
  }
  lines.push(
    `护栏 返修≤${guardrails.maxReworkRounds} 轮 / 超时 ${guardrails.timeoutMs}ms / 输出事件≤${guardrails.maxOutputEvents} / 在制品≤${guardrails.wipLimit}`,
    `预览编号 ${preview.previewId}`,
    '回「确认建队」执行（确认前零写）',
  );
  return lines.join('\n');
}

/** 确认回执的人话摘要（写后失败如实说，不美化）。 */
export function formatTeamConfirmSummary(result: TeamWizardConfirmResult): string {
  if (result.status === 'failed') {
    return `建队未完成 · ${result.error ?? '未知原因'}`
      + (result.characterIds.length > 0 ? `\n已建档 ${result.characterIds.length} 个角色（真实存在）` : '');
  }
  return [
    `已建队 ${result.characterIds.length} 人 · 编组 ${result.missionId ?? '未立'}`,
    `角色 ${result.characterIds.join('、')}`,
  ].join('\n');
}

/**
 * 建队失败的人话摘要（后端兜底码原样透出，不改写、不吞错）。
 *
 * why 单独一个函数：失败口径在三处入口都得一致 ——
 *   后端给的 message / suggestion 是「为什么 + 怎么说」的第一手事实，HUD 不加工。
 */
export function formatTeamBuildError(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as { readonly code?: unknown; readonly message?: unknown; readonly suggestion?: unknown };
    const message = typeof candidate.message === 'string' && candidate.message.length > 0
      ? candidate.message
      : '建队失败（原因未知）';
    const suggestion = typeof candidate.suggestion === 'string' && candidate.suggestion.length > 0
      ? `\n${candidate.suggestion}`
      : '';
    return `没建队 · ${message}${suggestion}`;
  }
  return '没建队 · 建队请求失败（原因未知）';
}
