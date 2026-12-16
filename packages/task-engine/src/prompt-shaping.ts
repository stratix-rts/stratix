/**
 * 文件职责：**任务 prompt 拼装与回报文本抽取的纯逻辑**（@since task-engine-extract-s2）——
 *   两个方向的面：
 *   ① 「这条任务怎么写成给 worker 的那段话」：角色设定块 / 项目契约块 / 工作区块 / 引用会话块 /
 *      战场现状块 / 任务指令块 / plan-first 尾部指令的**拼装次序**与**早返回口径**；
 *   ② 「worker 的回报怎么读出东西」：首行任务标题、plan-first 的计划草稿（挂起标记行剥离）。
 * 输入：给定的角色（最小面）/ 任务 / 几段块文本 / 一段 worker 输出的文本。
 * 输出：给定的文本（拼装结果 / 标题 / 计划草稿 / null）。
 * 禁止事项：
 *   1. IO / 时钟 / 状态 —— 全是纯函数（块文本由调用方给，判据自己只做拼装与字符串判定）；
 *   2. 改块次序 —— 次序是**协议**：角色设定 → 项目契约 → 工作区 → 引用会话 → 战场现状 →
 *      任务指令 → （标题要求）→ 【工作方式】恒在最后；改次序等于改派单信封的语义；
 *   3. 在这里拼**别的** prompt（chat / pipeline / mcp 的 prompt 构建器不在本模块）；
 *   4. 另抄一份挂起标记词 —— 标记词从 `./types` 取（prompt 指令 / 挂起检测 / 展示剥离三方同源）。
 *
 * @since v3.25（task_049）起这些拼装面在 src/app/services/task-service.ts。
 * @since task-engine-extract-s2 自 src/app/services/task-service.ts 原样迁入本包
 *   （函数体逐字不变：早返回条件、块次序、文案一字未改）。
 */

import { personaPlanFirst } from './persona-plan-first';
import { TASK_PLAN_WAIT_MARKER, type CharacterTask } from './types';

/**
 * prompt 拼装用到的**角色最小面**（@since task-engine-extract-s2）。
 *
 * why 不是 core 的 CharacterView：引擎包不该持有 world/hud 的角色契约（那是 core/types.ts 的事），
 *   本包只需要两样事实 —— 角色叫什么、人设正文是什么。
 * why 这么定不破既有调用点：core 的 CharacterView 是本类型的**超集**（多出来的字段本类型不看）
 *   ⇒ 凡是原来传 CharacterView 的地方，现在照传 CharacterView 即可编译通过、行为逐字不变
 *   （实证：app 层 task-service 的全部调用点 + 迁包后的用例全绿）。
 */
export interface PromptCharacter {
  /** 角色名（引导语「你将扮演「X」这个角色执行任务」里的那个名字）。 */
  readonly name: string;
  /** 人设正文（`【角色设定】` 段的全文；空 / 纯空白 = 没设定）。 */
  readonly persona: string;
}

/**
 * 【任务工作区】块的输入（@since task_1796751133278_9）。
 */
export interface TaskWorkspaceBlockInput {
  readonly taskId: string;
  /** 隔离工作区绝对路径；没有独立工作区 = null（空串同样按「没有」处理 —— 空串不是一条路径）。 */
  readonly cwd: string | null;
  /** 隔离工作区分支名；没有独立工作区 = null（有路径而分支为空 ⇒ 分支行省略，不抛错）。 */
  readonly branch: string | null;
  /** 仅快照交付通道禁止 worker 自行提交；缺省保持既有提示。 */
  readonly snapshotOnly?: boolean;
}

/**
 * 【任务工作区】块（@since task_1796751133278_9）：任务号 + 工作区绝对路径 + 分支名，路径与分支各通道同源。
 *
 * why 要写进派单信封：各通道 worker 的 exec 初始目录不统一 —— Claude Code 通道由 adapter 把
 *   进程 cwd 设成任务 worktree，OpenClaw 通道的 exec 初始目录是 OpenClaw 自己的工作区；
 *   信封里不带路径时 worker 只能自己猜（按分支名翻 worktree 列表），猜错就把全部交付写进
 *   别的任务的工作区、自己的工作区零改动而门禁照常通过。路径由服务侧从**已准备好的租约**里
 *   取了写进来，worker 不必再找。
 * why 没有独立工作区也出一段（而不是省掉）：worker 分不清「信封没写」和「本任务不建
 *   worktree」；如实写出「无独立工作区」并要它把实际工作目录贴在报告开头，错位才看得见。
 * why 要 worker 回报 pwd：声明归声明，报告开头的实测输出才是「真落在了哪个目录」的证据。
 * 纯函数、零 IO：不读进程 cwd、不读 git —— 这里只负责把给定的租约事实写成 worker 读得懂的段。
 */
export function buildTaskWorkspaceBlock(input: TaskWorkspaceBlockInput): string {
  const lines: string[] = ['【任务工作区】', `任务号：${input.taskId}`];
  // 「非空」才算有工作区：null / undefined / 空串都不是一条路径，按「无独立工作区」如实写
  // （写出「工作区绝对路径：」后跟空的残行，比不写更误导）。
  const cwd = input.cwd?.trim() ?? '';
  if (cwd.length === 0) {
    lines.push('无独立工作区（本次任务不建独立 worktree）。');
    lines.push('报告开头贴出你开工时执行 pwd 的输出（实际工作目录）。');
    return lines.join('\n');
  }
  lines.push(`工作区绝对路径：${cwd}`);
  // 有路径而分支为空 ⇒ 分支行省略（不抛错）：路径已经是可执行的事实，分支只是补充。
  const branch = input.branch?.trim() ?? '';
  if (branch.length > 0) lines.push(`分支：${branch}`);
  if (input.snapshotOnly === true) {
    lines.push(
      '本通道仅快照交付：不要执行 git commit，也不要生成 bundle、HANDOFF 或临时 GIT_DIR；' +
      '只修改写范围内文件，Stratix 收尾会自动生成 WIP 快照并保留范围外交接产物清单。'
    );
  }
  lines.push(
    '本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。'
  );
  lines.push(
    '报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。'
  );
  return lines.join('\n');
}

/**
 * 任务指令拼装的选项（@since v3.3，task_170 把项目契约块并入 options）。
 */
export interface TaskPromptOptions {
  /**
   * 向 worker 要一个任务标题（@since v3.11，task_155）。
   * 只有「标题待生成」的任务才要（发起时标题是占位「生成中…」，由 Agent 首轮回报生成）。
   * 指令插在【任务指令】之后、plan-first 尾部指令之前（尾部指令恒在最后）。
   */
  readonly askTitle?: boolean;
  /**
   * 项目契约块（@since v3.3，task_170 / §8 M0-06）：`<stratix-project>` 独立标签的块文本。
   * 位置：**角色设定之后、引用会话之前**（首发注入一次；续发路径不传 ⇒ 不重注）。
   * 缺省 = 不注入（行为与 M0 之前一致）。
   */
  readonly projectBlock?: string;
  /**
   * 【任务工作区】块（@since task_1796751133278_9）：任务号 + 工作区绝对路径 + 分支名，
   * 文本由 buildTaskWorkspaceBlock 渲染。位置：**项目契约块之后、引用会话之前**
   * （上下文头部，紧跟角色设定）。缺省 = 不注入（输出与之前逐字相同）。
   */
  readonly workspaceBlock?: string;
}

/**
 * 任务指令拼装：角色设定引导语 + persona + 任务指令。
 * 主轮（普通首发与开机续接）都内嵌 persona —— 与 chat-service.buildFirstPrompt 的差别只有措辞
 * （任务语境 vs 对话语境），拼装式样刻意一致。
 * @since v3.25（task_049）：plan-first 人设（personaPlanFirst）追加尾部指令 —— 要求 agent
 * 先输出执行计划并以单独一行 TASK_PLAN_WAIT_MARKER 结束。标记词从 core 契约取，不另抄一份
 * （prompt 指令、挂起检测、展示剥离三方必须是同一个词，见 types.ts 的 TASK_PLAN_WAIT_MARKER）。
 * @since v3.29（task_053）可选第三参 contextBlock：<stratix-context> 战场现状块。每条主轮
 * prompt 都注入（插入位置在 persona 之后、【任务指令】之前；plan-first 的【工作方式】尾部指令
 * 恒在最后）。传 undefined 走原路径。
 * @since v3.49（task_107）可选第四参 referenceBlock：@会话引用的注入块
 * （【引用会话 <title>(<id>) 摘要/时间线】…）。插在 persona 之后、战场现状块之前 ——
 * 引用是"这次任务要接着的那段历史"，属于**上下文**（不是指令），位置与战场现状块同层。
 * @since v3.11（task_155）可选第五参 options.askTitle：**向 worker 要一个任务标题**。
 * @since v3.3（task_170 / §8 M0-06）options.projectBlock：`<stratix-project>` 项目契约块。
 *   插在 **角色设定之后、引用会话之前**（独立标签，**不**嵌进 `<stratix-context>` 内部）。
 *   续发路径（buildResumedTaskPrompt）**不传**这个块 ⇒ 续段 prompt 不重注项目契约。
 * @since task_1796751133278_9 可选 options.workspaceBlock：【任务工作区】块（任务号 + 工作区
 *   绝对路径 + 分支名）。插在 **项目契约块之后、引用会话之前**；只有它非空时也走拼装
 *   （persona 空不再直接早返回）。不传 ⇒ 输出与之前逐字相同。
 */
export function buildTaskPrompt(
  character: PromptCharacter,
  taskPrompt: string,
  contextBlock?: string,
  referenceBlock?: string,
  options?: TaskPromptOptions
): string {
  const persona = character.persona.trim();
  const hasContext = contextBlock !== undefined && contextBlock.length > 0;
  const hasReference = referenceBlock !== undefined && referenceBlock.length > 0;
  const projectBlock = options?.projectBlock;
  const hasProject = projectBlock !== undefined && projectBlock.length > 0;
  const workspaceBlock = options?.workspaceBlock;
  const hasWorkspace = workspaceBlock !== undefined && workspaceBlock.length > 0;
  if (
    persona.length === 0 &&
    !hasContext &&
    !hasReference &&
    !hasProject &&
    !hasWorkspace &&
    !options?.askTitle
  ) {
    return taskPrompt;
  }
  const parts: string[] = [
    `你将扮演「${character.name}」这个角色执行任务，请全程保持角色设定一致。`,
  ];
  if (persona.length > 0) parts.push(`【角色设定】\n${persona}`);
  // 项目契约块（task_170）：角色设定之后、引用会话之前（首发注入一次）。
  if (hasProject) parts.push(projectBlock as string);
  // 【任务工作区】块（task_1796751133278_9）：项目契约块之后、引用会话之前（上下文头部）。
  if (hasWorkspace) parts.push(workspaceBlock as string);
  if (hasReference) parts.push(referenceBlock as string);
  if (hasContext) parts.push(contextBlock as string);
  parts.push(`【任务指令】\n${taskPrompt}`);
  // @since v3.11（task_155）：标题待生成时向 worker 要一个标题（它在第一轮回报里给）。
  if (options?.askTitle === true) parts.push(TASK_TITLE_INSTRUCTION);
  const base = parts.join('\n\n');
  return personaPlanFirst(persona) ? `${base}\n\n【工作方式】\n${TASK_PLAN_INSTRUCTION}` : base;
}

/**
 * 标题回写指令（@since v3.11，task_155）—— 让 worker 在**第一轮回报**里给出任务标题。
 *
 * why 要显式要：标题不再由用户提供（发起时是占位「生成中…」），
 *   而任务标题是**给人认这条任务**用的（任务列表 / 顶栏 / 跑马灯都显示它）——
 *   worker 是唯一知道这条任务在干什么的一方（它读了指令、知道上下文）。
 * why 说死"第一行"：回报是流式的，首行先到 → 标题能**早**回写（用户不用等任务跑完）。
 */
export const TASK_TITLE_INSTRUCTION =
  '请在回复的第一行写出本次任务标题，格式：「标题：<不超过 20 字的任务标题>」；写完这一行再写正文。';

/** 生成标题的长度上限（@since v3.11，task_155）：一行标题栏放不下更长的 —— 口径先裁，两边一致。 */
export const MAX_GENERATED_TASK_TITLE = 30;

/**
 * 从 worker 的回报里取任务标题（@since v3.11，task_155）—— **首行**口径。
 *
 * 口径：
 *   - 取第一行非空文本；剥掉 markdown 前缀（# / * / -）与「标题：」标记；
 *   - 有标记 → 取标记后的内容；没标记 → 整行就是标题（兜底：worker 没听话时的首行截断）；
 *   - 超长截断到 MAX_GENERATED_TASK_TITLE（末尾补省略号）。
 *
 * why 兜底取首行而不是"取不到就不写"：标题是**必填展示项**（占位「生成中…」不能一直挂着），
 *   worker 的第一句几乎总是"这条任务在干什么" —— 首行截断出来的标题八九不离十。
 * why 不取第二行/第三行：那些多半是寒暄或过程说明，不是标题。
 */
export function extractGeneratedTaskTitle(output: string): string | null {
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  const plain = firstLine.replace(/^[#>*\-\s]+/, '').trim();
  const marked = /^(?:任务)?标题\s*[:：]\s*(.+)$/.exec(plain);
  const raw = (marked ? (marked[1] as string) : plain).trim();
  if (raw.length === 0) return null;
  return raw.length <= MAX_GENERATED_TASK_TITLE
    ? raw
    : `${raw.slice(0, MAX_GENERATED_TASK_TITLE - 1)}…`;
}

/**
 * plan-first 尾部指令（@since v3.25，task_049）：挂起检测靠输出里的标记行，所以指令必须
 * 把「单独一行」说死 —— 否则 agent 把 PLAN_WAIT 写进句子里，检测不到就只能当普通产出收尾。
 */
export const TASK_PLAN_INSTRUCTION =
  '先输出执行计划，并以单独一行 PLAN_WAIT 结束；等待批准后再继续执行，不要自行开工。';

/**
 * 挂起检测（@since v3.25，task_049）：输出里是否有**独占一行**的挂起标记，并返回剥离标记行
 * 后的计划草稿。纯函数：
 *   - 任一行 trim 后 === TASK_PLAN_WAIT_MARKER 即命中（容忍前后空白与 CRLF）；
 *   - 多个标记行全部剥离；草稿 = 剩余文本 trim（空计划也挂起 —— 空卡自然会被驳回，不越权裁决）；
 *   - 未命中返回 null（调用方走普通收尾）。
 */
export function extractPlanDraft(output: string): string | null {
  const lines = output.split(/\r?\n/);
  let found = false;
  const kept = lines.filter((line) => {
    if (line.trim() === TASK_PLAN_WAIT_MARKER) {
      found = true;
      return false;
    }
    return true;
  });
  return found ? kept.join('\n').trim() : null;
}

/**
 * session 丢失时的续发拼装（首发语义重建：persona + 原指令 + 计划全文重述）。
 * 与 035 会话延续的 fallback 同一口径：没有 sessionId 就没有上下文可复用，只能重讲一遍。
 * @since v3.29（task_053）可选第四参 contextBlock：重建首发语义时同样附战场现状块
 * （调用方只在 sessionId 丢失的重讲路径上传入）。
 * @since v3.49（task_107）可选第五参 referenceBlock：重建首发语义时同样附 @会话引用块
 * （引用是任务指令的一部分 —— 丢了它，重讲出来的任务就不是用户交代的那件事了）。
 * @since v3.3（task_170 / §8 M0-06）：**不传项目契约块** —— 续发不重注
 * （dsh 的 session 是 append-only 事件 log，resume 重放历史 ⇒ 首发那一条里的
 *   `<stratix-project>` 仍在上下文里；再注一遍就是重复注入）。
 * @since task_1796751133278_9 可选第六参 options.workspaceBlock：【任务工作区】块**要带** ——
 *   重讲 = 新开一条没有历史的会话，首发信封里的工作区段不在上下文里，不重写 worker 又得猜。
 */
export function buildResumedTaskPrompt(
  character: PromptCharacter,
  task: CharacterTask,
  plan: string,
  contextBlock?: string,
  referenceBlock?: string,
  options?: { readonly workspaceBlock?: string }
): string {
  return [
    buildTaskPrompt(character, task.prompt, contextBlock, referenceBlock, {
      workspaceBlock: options?.workspaceBlock,
    }),
    '【计划审批】\n以下是此前输出的执行计划，已获批准：',
    plan,
    '请按上述计划继续执行并给出结果。',
  ].join('\n\n');
}
