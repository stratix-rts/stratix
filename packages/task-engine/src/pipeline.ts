/**
 * 文件职责：多 agent 流水线的**纯模型**（task_051）—— 模板渲染 / 前序输出截断 / 承接人
 *   解析 / 规格校验四个纯函数，零 IO、零 store、零事件（不 import bus / manager）。
 *
 * @since task-engine-extract-s2：本模块自 core/task/pipeline.ts **原样迁入**本包
 *   （四个纯函数逐字未动；契约常量下沉到 ./types，契约**类型**仍在 @stratix/contracts ——
 *   详见下面「契约类型为什么留在上层」一节）。
 *
 * ============ 契约类型为什么留在上层（本包用结构化形状承接）============
 *   PipelineSpec / PipelineStepSpec 的**类型**声明在 @stratix/contracts（跨层契约面），
 *   而 @stratix/contracts **依赖** @stratix-rts/task-engine（本包）⇒ 本包不能反向 import 它
 *   （那就是环）。因此本包用**结构化形状**（`PipelineSpecLike` / `PipelineStepSpecLike` /
 *   `PipelineCharacterLike`）承接这三个形状：字段逐个一致，上层的具体类型
 *   （PipelineSpec / PipelineStepSpec / CharacterView）天然可赋值给它们 ⇒ 判定逻辑逐字不变，
 *   core 侧（core/task/pipeline.ts）保留原类型签名做薄转发。
 *
 * 输入：契约形状与冻结常量（PREV_OUTPUT_MAX 等 —— 值随实现下沉到 ./types）。
 * 输出：可测试的纯函数。
 * 禁止事项：
 *   1. IO / 总线 / store —— 零 IO 铁律；编排执行（跑站 / 事件监听 / 落库）在
 *      app 层 pipeline-service，本文件只有可推导的纯逻辑；
 *   2. 把流水线塞进 WorldState —— ★架构注明：pipeline 是**编排模式**，不是新实体。
 *      core 的任务状态面已有六态相位真相（WorldState.tasks），流水线的执行期编排态
 *      （站序游标 / 各站实时相位 / 前序全文）是 app 层 service 的运行期私产（内存 +
 *      SQLite pipelines 表），进 WorldState 就是第二份真相 + core 膨胀，没有任何收益；
 *   3. 硬编码承接人 —— kind 只声明「要哪种角色」，解析读调用方传入的档案快照
 *      （resolvePipelineStepCharacter 是纯函数，测试注入角色列表即可穷举边角）。
 *
 * 模板变量契约（两枚，见 PipelineSpec 注释）：
 *   {{task}}        —— 原始议题原文（不截断，长度已在 MAX_PIPELINE_ISSUE_LEN 内）；
 *   {{prev_output}} —— 上一 completed 站的输出全文；超 PREV_OUTPUT_MAX 截尾保头并附注明。
 *   未认识的 {{...}} 占位符原样保留（模板是自由文本，花括号不是语法错误）。
 *
 * @since v3.27（task_051）。
 */

import {
  DEFAULT_INSTANCE_ID,
  MAX_PIPELINE_ISSUE_LEN,
  MAX_PIPELINE_NAME_LEN,
  MAX_PIPELINE_STEPS,
  MAX_PIPELINE_TEMPLATE_LEN,
  PREV_OUTPUT_MAX,
  WORLD_INSTANCE_ID,
  type ProjectInstanceId,
} from './types';

/**
 * 一站规格的**结构化形状**（本包用的最小契约 —— 与上层 PipelineStepSpec 字段逐个一致）。
 *
 * why `kind` 放宽成 string：AgentKind 词表声明在 @stratix/contracts（上层），本包不可 import；
 *   而「按 kind 取档案里第一个绑定该 kind 的角色」这条判定只做**相等比较**，
 *   放宽成 string 不改变任何判定结果（AgentKind ⊆ string）。
 */
export interface PipelineStepSpecLike {
  readonly kind?: string;
  readonly characterId?: string;
  /**
   * 本站目标仓归属（可选；@since mission_1798216997307_34 跨仓长链 R1）。
   * 词表与缺省裁决见 `resolvePipelineRepo` / `validatePipelineSpec` —— 未声明 = 主仓。
   */
  readonly repo?: string;
  readonly promptTemplate: string;
}

/** 一条流水线规格的**结构化形状**（与上层 PipelineSpec 字段逐个一致）。 */
export interface PipelineSpecLike {
  readonly name: string;
  readonly steps: readonly PipelineStepSpecLike[];
}

/**
 * 角色档案的**结构化形状**（本包用到的两个字段：id 与 agentKind）。
 *
 * why 不用完整的 CharacterView：它在 @stratix/contracts（上层包）；本包只读这两个字段，
 *   判定逻辑（先按显式 characterId 命中、再按 kind 命中第一个）逐字不变。
 */
export interface PipelineCharacterLike {
  readonly id: string;
  readonly agentKind?: string | null;
  /**
   * 该角色所在的实例（= 兼容别名层的仓归属维度；@since mission_1798216997307_34）。
   * 缺省 / null = 默认沙盒实例（与任务派发面「未标归属的老角色保持活跃实例口径」同读法）。
   */
  readonly instanceId?: ProjectInstanceId | null;
}

/** 截断注明行（保头截尾后追加在尾部，读 prompt 的 agent 与用户都知道少了东西）。 */
export const PREV_OUTPUT_TRUNCATION_NOTE = `\n…[前序输出超长，已截断，仅保留前 ${PREV_OUTPUT_MAX} 字]`;

/**
 * 截断 {{prev_output}} 的渲染源文本（纯函数）：保头截尾 + 注明行。
 * 恰好等于 PREV_OUTPUT_MAX 不截（「超限」才截，边界值完整保留）；空串原样。
 */
export function truncatePrevOutput(text: string): string {
  if (text.length <= PREV_OUTPUT_MAX) return text;
  return `${text.slice(0, PREV_OUTPUT_MAX)}${PREV_OUTPUT_TRUNCATION_NOTE}`;
}

/**
 * 渲染一站的 prompt（纯函数）：模板里的 {{task}} / {{prev_output}} 逐个替换。
 * 替换用 split/join（非正则）：占位符是字面量，正则的花括号转义只有坏处没有好处。
 * prevOutput 缺省 = 空串（首站模板不该引 {{prev_output}}；真引了渲染成空，prompt
 * 不至于出现字面占位符）。
 */
export function renderPipelineStepPrompt(
  promptTemplate: string,
  input: { readonly task: string; readonly prevOutput?: string }
): string {
  const prev = truncatePrevOutput(input.prevOutput ?? '');
  return promptTemplate.split('{{task}}').join(input.task).split('{{prev_output}}').join(prev);
}

/**
 * 解析一站的承接人（纯函数）：
 *   显式 characterId 优先（在档才返回，不在档返回 null —— 编排器记 skipped）；
 *   否则按 kind 取档案里**第一个**绑定该 kind 的角色（档案顺序即确定性，不在此处做
 *   忙闲/成功率推荐 —— 那是 hud 派发表单（050）的事，流水线站位的语义是「这种角色干这站」）。
 *   kind 与 characterId 都没给（规格缺口，validatePipelineSpec 已拒）返回 null。
 */
export function resolvePipelineStepCharacter<T extends PipelineCharacterLike>(
  step: PipelineStepSpecLike,
  characters: readonly T[]
): T | null {
  if (step.characterId) {
    return characters.find((character) => character.id === step.characterId) ?? null;
  }
  if (step.kind) {
    return characters.find((character) => character.agentKind === step.kind) ?? null;
  }
  return null;
}

// ============================================================================
// 仓归属（@since mission_1798216997307_34 跨仓长链 R1）—— 词表 / 缺省 / 校验 / 路由单源
// ============================================================================

/**
 * 流水线段的目标仓词表（**唯一出处**在包内，上层 @stratix/contracts 原样再导出）：
 *   - `stratix` = 主仓（默认沙盒实例）；**未声明 repo 的段按主仓裁决**（向后兼容，
 *     既有规格零迁移）；
 *   - `world` = world 仓（world 实例）。
 *
 * why 这两个词而不是项目 id 字面量：管线段的仓归属是「选哪份检出干活」的编排语义，
 *   不是注册表行的身份 —— 真正的项目注册由 `stratix_project_register` 管（注册表是
 *   运行期动态集合，core/包层零 IO 读不了它）。段规格只要一个**封闭小词表**做白名单
 *   校验与派发路由；词值 → 实例 id 的映射见 `PIPELINE_REPO_INSTANCE_MAP`（同一处单源）。
 */
export const DEFAULT_PIPELINE_REPO_ID = 'stratix';
export const WORLD_PIPELINE_REPO_ID = 'world';

/** 仓词表的运行时可枚举一份（校验与失败提示共用；不许再抄一份字面量清单）。 */
export const PIPELINE_REPO_IDS: readonly PipelineRepoId[] = [
  DEFAULT_PIPELINE_REPO_ID,
  WORLD_PIPELINE_REPO_ID,
];

/** 流水线段的目标仓标识：主仓（缺省）或 world 仓（词表见 `PIPELINE_REPO_IDS`）。 */
export type PipelineRepoId = typeof DEFAULT_PIPELINE_REPO_ID | typeof WORLD_PIPELINE_REPO_ID;

/**
 * 仓 → 派发实例 id 的路由映射（**映射 + 缺省 + 校验一处单源**，编排器派发处调用）：
 *   主仓段（含未声明）→ `DEFAULT_INSTANCE_ID`；world 段 → `WORLD_INSTANCE_ID`。
 */
export const PIPELINE_REPO_INSTANCE_MAP: Readonly<
  Record<PipelineRepoId, ProjectInstanceId>
> = Object.freeze({
  [DEFAULT_PIPELINE_REPO_ID]: DEFAULT_INSTANCE_ID,
  [WORLD_PIPELINE_REPO_ID]: WORLD_INSTANCE_ID,
});

/** 仓值是否在词表里（类型收窄 guard；校验与路由共用同一份裁决）。 */
export function isPipelineRepoId(repo: string): repo is PipelineRepoId {
  return (PIPELINE_REPO_IDS as readonly string[]).includes(repo);
}

/**
 * 读一站的目标仓（纯函数）：声明了合法仓值用声明值，**其余一律主仓**
 * （未声明 / null / 非法值都缺省 —— 非法值的显式拒绝是 `validatePipelineSpec` 的事，
 * 本函数只保证路由读数永远可判定，不给调用方第二套缺省口径）。
 */
export function resolvePipelineRepo(step: PipelineStepSpecLike | null | undefined): PipelineRepoId {
  const repo = step?.repo;
  return typeof repo === 'string' && isPipelineRepoId(repo) ? repo : DEFAULT_PIPELINE_REPO_ID;
}

/**
 * 一站的仓归属校验（纯函数，`validatePipelineSpec` 同族裁决的成员）：
 *   未声明 / 空 = 主仓放行；声明了不在词表里的值 ⇒ 拒绝（reason 带可选值清单）。
 */
export function validatePipelineRepo(
  step: PipelineStepSpecLike,
  index: number
): { ok: true } | { ok: false; reason: string } {
  const repo = step?.repo;
  if (repo === undefined || repo.trim().length === 0) return { ok: true };
  if (!isPipelineRepoId(repo.trim())) {
    return {
      ok: false,
      reason: `第 ${index + 1} 站目标仓「${repo}」不在仓词表里（可选值：${PIPELINE_REPO_IDS.join(' / ')}）`,
    };
  }
  return { ok: true };
}

/**
 * 一站的派发实例路由（纯函数）：`PIPELINE_REPO_INSTANCE_MAP` 的唯一读口 ——
 * 主仓段 / 未声明段 → 默认沙盒实例；world 段 → world 实例。
 */
export function resolvePipelineStepInstanceId(
  step: PipelineStepSpecLike | null | undefined
): ProjectInstanceId {
  return PIPELINE_REPO_INSTANCE_MAP[resolvePipelineRepo(step)];
}

/**
 * 解析一站的承接人并**按仓路由**（纯函数；编排器派发处调用这份，替代裸解析）：
 *   ① 先按既有口径解析（显式 characterId 优先，再按 kind 取第一个）；
 *   ② 解析出的角色不在目标仓实例上 ⇒ 该解析结果不作数，改在**目标仓实例的候选**里
 *      重走同一次序（显式 id 命中 → kind 第一个）；
 *   ③ 目标仓实例上没有可承接的角色 ⇒ null（编排器记 skipped —— 与「缺人不缺流程」
 *      同一语义；**不跨实例兜底**，否则跨仓纪律就退回人肉拆段）。
 *
 * why 不改 `resolvePipelineStepCharacter` 本体：它是既有单实例路径的逐字行为
 *   （现有 pipeline/assign 测试钉着），仓过滤是本单新增的编排语义，做成独立函数
 *   旧行为零回归、新语义可单测。
 */
export function resolvePipelineStepCharacterForRepo<T extends PipelineCharacterLike>(
  step: PipelineStepSpecLike,
  characters: readonly T[]
): T | null {
  const targetInstanceId = resolvePipelineStepInstanceId(step);
  const inInstance = (character: T): boolean =>
    (character.instanceId ?? DEFAULT_INSTANCE_ID) === targetInstanceId;
  const direct = resolvePipelineStepCharacter(step, characters);
  if (direct && inInstance(direct)) return direct;
  const candidates = characters.filter(inInstance);
  if (candidates.length === 0) return null;
  if (step.characterId) {
    return candidates.find((character) => character.id === step.characterId) ?? null;
  }
  if (step.kind) {
    return candidates.find((character) => character.agentKind === step.kind) ?? null;
  }
  return null;
}

/**
 * 规格校验（纯函数，编排器与 hud 表单共用同一份裁决）：
 *   名字 trim 非空 ≤ MAX_PIPELINE_NAME_LEN；站数 1..MAX_PIPELINE_STEPS；每站
 *   kind / characterId 至少一个、模板 trim 非空 ≤ MAX_PIPELINE_TEMPLATE_LEN。
 *   返回 {ok:true} 或 {ok:false, reason}（reason 是面向日志与失败落库的短语，
 *   不承诺文案稳定 —— UI 侧的友好提示各自拼写）。
 */
export function validatePipelineSpec(
  spec: PipelineSpecLike
): { ok: true } | { ok: false; reason: string } {
  const name = spec?.name?.trim() ?? '';
  if (name.length === 0) return { ok: false, reason: '流水线名为空' };
  if (name.length > MAX_PIPELINE_NAME_LEN) {
    return { ok: false, reason: `流水线名过长（上限 ${MAX_PIPELINE_NAME_LEN} 字）` };
  }
  if (!Array.isArray(spec?.steps) || spec.steps.length === 0) {
    return { ok: false, reason: '流水线至少要有一站' };
  }
  if (spec.steps.length > MAX_PIPELINE_STEPS) {
    return { ok: false, reason: `流水线站数超限（上限 ${MAX_PIPELINE_STEPS} 站）` };
  }
  for (let index = 0; index < spec.steps.length; index += 1) {
    const step = spec.steps[index];
    if (!step?.kind && !step?.characterId?.trim()) {
      return { ok: false, reason: `第 ${index + 1} 站未指定承接人（kind / characterId 至少一个）` };
    }
    // 仓归属白名单（@since mission_1798216997307_34）：声明了不在词表里的值 ⇒ 拒绝
    // （未声明 / 空串 = 主仓放行，裁决单源在 validatePipelineRepo —— 不在此处另抄判据）。
    const repoCheck = validatePipelineRepo(step, index);
    if (!repoCheck.ok) return repoCheck;
    const template = step?.promptTemplate?.trim() ?? '';
    if (template.length === 0) return { ok: false, reason: `第 ${index + 1} 站指令模板为空` };
    if (template.length > MAX_PIPELINE_TEMPLATE_LEN) {
      return { ok: false, reason: `第 ${index + 1} 站指令模板过长（上限 ${MAX_PIPELINE_TEMPLATE_LEN} 字）` };
    }
  }
  return { ok: true };
}

/**
 * 原始议题校验（纯函数）：trim 非空 ≤ MAX_PIPELINE_ISSUE_LEN（{{task}} 的源文本）。
 */
export function validatePipelineIssue(issue: string): { ok: true } | { ok: false; reason: string } {
  const text = issue?.trim() ?? '';
  if (text.length === 0) return { ok: false, reason: '议题不能为空' };
  if (text.length > MAX_PIPELINE_ISSUE_LEN) {
    return { ok: false, reason: `议题过长（上限 ${MAX_PIPELINE_ISSUE_LEN} 字）` };
  }
  return { ok: true };
}
