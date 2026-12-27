/**
 * 文件职责：一句话建队（M2 · AGENT-LOOPS §3）的**护栏合同** ——
 *   「随队生成并落进世界态」的那份护栏默认值（**在制品上限 / 验收命令 / 写范围**）的
 *   单一事实源 + 一对**落盘 / 读回**函数。
 *
 * ============ 为什么单独成模块 ============
 *   护栏此前只活在**预览内存**里（team-preview-service 的 preview 对象）：
 *   确认建队后它就随预览一起蒸发 —— 用户在预览里看到「在制品上限 3、验收命令 …、
 *   写范围 …」，但**世界上没有任何地方记着这份合同**（编组任务的 brief 里只有一句
 *   人话约束，不是可读回的结构化护栏）。
 *   ⇒ 本模块把「护栏合同」变成一件**有形状、可落、可读回**的东西：
 *   ① 形状（TeamGuardrailContract）；
 *   ② 默认值（defaultTeamGuardrailContract —— 全部引用既有事实源，不另造数）；
 *   ③ 落盘（renderTeamGuardrailBlock —— 写进编组任务的 brief ⇒ 进世界态）；
 *   ④ 读回（parseTeamGuardrailBlock —— 从世界态里的 brief 读回同一份合同）。
 *
 * ============ 默认值从哪来（不虚构）============
 *   · **在制品上限**：`DEFAULT_MISSION_WIP_LIMIT`（@stratix-rts/task-engine）——
 *     全仓在制品口径的唯一出处。
 *   · **验收命令**：core 的**本部署缺省门禁表**（`CODE_LIGHT_GATES`，SAC C07）——
 *     门禁表是仓里既有的、部署级的验收命令清单，不是本模块编的。
 *   · **写范围**：`DEFAULT_PROTECTED_PATHS`（core 同门禁表）作**禁改红线**；
 *     **允许白名单刻意留空** —— 仓内铁律（atlas-copilot-session-node 的派单须知：
 *     「这些值必须根据任务真实目标与项目实际结构、脚本确定，**不得虚构默认白名单**
 *     或验证命令」）—— 白名单必须按任务真实目标给定，向导给不出就如实说「未预设」，
 *     不拿一份猜的路径表糊弄过去。
 *
 * ============ 落盘格式（为什么是「标记 + 单行 JSON」）============
 *   合同要落进 **MissionBrief**（世界态里 mission 的一部分，且随 world-snapshot.json 落盘）。
 *   brief 的字段都是自由文本（无结构化扩展位），所以合同用
 *   **一行「标记 + JSON」** 落：`<marker> {json}`。
 *   · 标记前缀让读回能在人话约束里精确定位（不靠猜）；
 *   · JSON 让合同保结构（不是靠分隔符拼字符串再猜着拆）；
 *   · 人话那一行另写（`renderTeamGuardrailHumanLine`）—— 屏上给人看的是人话，
 *     机器读的是 JSON 那一行。
 *
 * ============ 禁止事项 ============
 *   1. **在这里做 IO** —— 落盘由 mission.create 走（brief 随 mission 落世界态），
 *      读回由读口走（从世界态的 mission 里读 brief）；本模块只做纯翻译；
 *   2. **另造一份护栏数值** —— 数值全部引用既有常量（见上）；
 *   3. **虚构允许写范围** —— 白名单空就是空（见上）；
 *   4. **解析失败时编一份默认合同** —— 读不回就返回 null（调用方如实说「没读到」），
 *      拿默认值冒充读回结果就是编造。
 */

import { DEFAULT_MISSION_WIP_LIMIT } from '@stratix-rts/task-engine';

import { CODE_LIGHT_GATES, DEFAULT_PROTECTED_PATHS } from '../../core/pipeline/gate-table';

/** 护栏合同在 brief 里的落盘标记（读回时按它精确定位那一行）。 */
export const TEAM_GUARDRAIL_BLOCK_MARKER = '[team-guardrails-v1]';

/** 写范围（合同面；形状与派单交付合同 TaskDeliveryContract 同型）。 */
export interface TeamWriteScope {
  /**
   * 允许写范围（路径前缀）。
   *
   * 缺省 = **空**（未预设白名单）：仓内铁律要求白名单按任务真实目标与项目实际结构确定，
   * 向导给不出就留空并如实说「未预设」—— 见文件头「不虚构」一节。
   */
  readonly allowedPaths: readonly string[];
  /** 禁改红线（路径前缀）—— 取 core 的本部署缺省保护路径。 */
  readonly forbiddenPaths: readonly string[];
}

/** 一条验收命令（名字 = 门禁名；命令 = 可执行的那一行）。 */
export interface TeamVerificationCommand {
  /** 门禁名（typecheck / eslint-changed / …）。 */
  readonly name: string;
  /** 命令原文（逐字引用既有门禁表，本模块不改写）。 */
  readonly command: string;
}

/** 随队生成并落进世界态的**护栏合同**。 */
export interface TeamGuardrailContract {
  /** 在制品上限（同时运行的任务数）。 */
  readonly wipLimit: number;
  /** 验收命令（真实验证作停止条件：每条都必须 exit 0）。 */
  readonly verificationCommands: readonly TeamVerificationCommand[];
  /** 写范围（允许白名单 + 禁改红线）。 */
  readonly writeScope: TeamWriteScope;
}

/** 合同的落盘版本号（形状变了才 +1；读回时版本不认识 ⇒ 读不回）。 */
export const TEAM_GUARDRAIL_CONTRACT_VERSION = 1;

/**
 * 护栏合同的**默认值**（全部引用既有事实源）。
 *
 * why 是函数不是常量对象：返回的是**新数组**（调用方改了返回值不会污染下一次调用），
 *   口径与仓内既有 `defaultGateTableConfig()` 一致。
 */
export function defaultTeamGuardrailContract(): TeamGuardrailContract {
  return {
    wipLimit: DEFAULT_MISSION_WIP_LIMIT,
    verificationCommands: CODE_LIGHT_GATES.map((gate) => ({ name: gate.name, command: gate.command })),
    writeScope: {
      // 白名单刻意留空（不虚构 —— 见文件头）。
      allowedPaths: [],
      forbiddenPaths: [...DEFAULT_PROTECTED_PATHS],
    },
  };
}

/** 合同 → 落盘用的 JSON（字段序固定 ⇒ 同一份合同两次渲染逐字相同）。 */
function contractToJson(contract: TeamGuardrailContract): string {
  return JSON.stringify({
    version: TEAM_GUARDRAIL_CONTRACT_VERSION,
    wipLimit: contract.wipLimit,
    verificationCommands: contract.verificationCommands.map((item) => ({
      name: item.name,
      command: item.command,
    })),
    writeScope: {
      allowedPaths: [...contract.writeScope.allowedPaths],
      forbiddenPaths: [...contract.writeScope.forbiddenPaths],
    },
  });
}

/**
 * 合同 → **落盘块**（一行：标记 + JSON）。
 *
 * why 单行：brief 的字段是自由文本，多行 JSON 也能塞，但单行更好定位、更好 diff、
 *   也不会被别处的「按行取第一段」式处理截断。
 */
export function renderTeamGuardrailBlock(contract: TeamGuardrailContract): string {
  return `${TEAM_GUARDRAIL_BLOCK_MARKER} ${contractToJson(contract)}`;
}

/**
 * 合同 → **人话一行**（屏上给人看的那句；不含 JSON）。
 *
 * why 人话与机器块分开：机器读 JSON 那一行，人读这句 —— 两者同源（都出自同一份合同），
 *   不各自维护一套话术。
 */
export function renderTeamGuardrailHumanLine(contract: TeamGuardrailContract): string {
  const names = contract.verificationCommands.map((item) => item.name);
  const allowed = contract.writeScope.allowedPaths.length > 0
    ? contract.writeScope.allowedPaths.join('、')
    : '未预设（按任务真实目标与项目实际结构给定，不得虚构默认白名单）';
  return `护栏合同：在制品上限 ${contract.wipLimit}；验收命令 ${names.length} 条（${names.join(' / ')}，每条 exit 0 才算通过）；`
    + `允许写范围 ${allowed}；禁改 ${contract.writeScope.forbiddenPaths.join('、')}。`;
}

/** 合同落盘块的形状校验（解析出来的东西必须是合同 —— 坏形状当没读到）。 */
function inspectContract(raw: unknown): TeamGuardrailContract | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== TEAM_GUARDRAIL_CONTRACT_VERSION) return null;
  const wipLimit = obj.wipLimit;
  if (typeof wipLimit !== 'number' || !Number.isFinite(wipLimit) || wipLimit < 0) return null;
  const commandsRaw = obj.verificationCommands;
  if (!Array.isArray(commandsRaw)) return null;
  const verificationCommands: TeamVerificationCommand[] = [];
  for (const entry of commandsRaw) {
    if (typeof entry !== 'object' || entry === null) return null;
    const item = entry as Record<string, unknown>;
    if (typeof item.name !== 'string' || typeof item.command !== 'string') return null;
    verificationCommands.push({ name: item.name, command: item.command });
  }
  const scopeRaw = obj.writeScope;
  if (typeof scopeRaw !== 'object' || scopeRaw === null || Array.isArray(scopeRaw)) return null;
  const scope = scopeRaw as Record<string, unknown>;
  const allowedRaw = scope.allowedPaths;
  const forbiddenRaw = scope.forbiddenPaths;
  if (!Array.isArray(allowedRaw) || !Array.isArray(forbiddenRaw)) return null;
  if (!allowedRaw.every((entry) => typeof entry === 'string')) return null;
  if (!forbiddenRaw.every((entry) => typeof entry === 'string')) return null;
  return {
    wipLimit,
    verificationCommands,
    writeScope: {
      allowedPaths: allowedRaw as readonly string[],
      forbiddenPaths: forbiddenRaw as readonly string[],
    },
  };
}

/**
 * 从一段文本（brief 的任一字段，通常是 constraints）里**读回**护栏合同。
 *
 * 返回 null = 读不到（没有标记 / JSON 坏了 / 形状不认识 / 版本不认识）——
 *   **不拿默认值冒充读回结果**（编造）。
 */
export function parseTeamGuardrailBlock(text: string | null | undefined): TeamGuardrailContract | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const markerAt = text.indexOf(TEAM_GUARDRAIL_BLOCK_MARKER);
  if (markerAt < 0) return null;
  const rest = text.slice(markerAt + TEAM_GUARDRAIL_BLOCK_MARKER.length);
  // 合同块是**单行** ⇒ 只取到行尾为止的那一段（后面若有人话，不属于合同）。
  const lineEnd = rest.search(/\r?\n/);
  const payload = (lineEnd >= 0 ? rest.slice(0, lineEnd) : rest).trim();
  if (payload.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  return inspectContract(parsed);
}
