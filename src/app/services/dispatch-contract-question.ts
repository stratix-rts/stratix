/**
 * 文件职责：**worker 侧合同修订回路**的落盘提问通道 —— 提问文件的解析/校验 + 裁决回执的写法。
 *
 * ============ 缺口事实（本单存在的理由）============
 * worker（CC / DSH / minimax 通道）的会话工具集里**没有** `stratix_task_question` ——
 *   那是网关 MCP 协议工具，worker 侧没有 MCP 客户端接线（dsh 通道有一层**可选**的 MCP client
 *   覆盖层，但要显式给 `STRATIX_DSH_MCP_CLIENT` 才生效；CC / minimax 通道没有等价接线）。
 *   于是 SPEC 里那句「落点越出写域先 stratix_task_question 请父会话裁决」对 worker 是**死信**：
 *   合同漏列落点 ⇒ worker 只能硬写 ⇒ 交付审计 `write_scope_violation` ⇒ 编组任务连坐 cancelled。
 *
 * ============ 本回路的口径（三段）============
 *   ① 提问（worker 写）：worker 把一条提问写进自己工作区的 `.stratix-scratch/contract-question.json`；
 *   ② 拾取（派单泵每拍轮询）：记进任务事件与副驾事件包 ⇒ **父会话可见**；
 *   ③ 裁决回传（父会话扩域后）：泵看到写范围已覆盖所请路径 ⇒ 把回执写进
 *      `.stratix-scratch/contract-answer.json` ⇒ worker 读到回执后按裁决继续干。
 *
 * why 落 `.stratix-scratch/`：该目录**已被三处既有纪律认下** ——
 *   ① .gitignore 忽略（不进 diff）；② 交付写范围审计显式剔除（task-delivery-node.ts 的
 *   `STRATIX_SCRATCH_DIR` / `isScratchPath`）⇒ 写提问文件**不判** `write_scope_violation`；
 *   ③ 工作区收尾自动清理。
 *   换句话说：提问文件是回路的**传声筒**，不是交付物；越界审计对它闭嘴是设计，不是漏洞。
 *
 * 禁止事项：
 *   1. 在这里改任务状态 —— 本模块只认「一个文件的内容是什么」与「回执怎么写」；
 *   2. 替父会话做裁决 —— 扩域走 `stratix_task_steer` 的补授权模式（授权审计 + G2 复验，本模块不碰）；
 *   3. 无界读文件 —— 提问文件有字节上限，超限即拒（不截断、不当空文件）；
 *   4. 收下别的任务的提问 —— `task_id` 必须与本任务一致（串号即拒，留痕）。
 *
 * @since task_1797742123403_1（mission_1797734977554_72）
 */

import { normalizeRepoRelativePath } from '@stratix-rts/task-engine';

/**
 * 脚手架临时目录（相对工作区根）—— 提问文件与回执都落在这里。
 *
 * why 与 task-delivery-node.ts 的 `STRATIX_SCRATCH_DIR` 是同一份约定（逐字同源）：
 *   那个常量管「写范围审计对哪个目录闭嘴」，这个管「回路的传声筒落在哪儿」—— 两边对不上 =
 *   提问文件被判越界（worker 白问一场）。本文件是**纯模块**（不许 import Node 内建），
 *   拿不到 task-delivery-node 的常量（那份带 child_process）⇒ 这里定一份，两边由
 *   dispatch-contract-question.test.ts 的「逐字同源」用例盯着（漂了就红）。
 */
export const CONTRACT_SCRATCH_DIR = '.stratix-scratch/';

/** 提问文件名（worker 写、泵读）。 */
export const CONTRACT_QUESTION_FILE = 'contract-question.json';

/** 裁决回执文件名（泵写、worker 读）。 */
export const CONTRACT_ANSWER_FILE = 'contract-answer.json';

/** 已裁决的提问归档名（回执写好后改名：文件不在 ⇒ 这条提问已收口，不会被重复抬升）。 */
export const CONTRACT_QUESTION_ARCHIVED_FILE = 'contract-question.answered.json';

/** 提问文件的字节上限：超出即拒收（不让一个巨型文件撑爆泵的读口）。 */
export const MAX_CONTRACT_QUESTION_BYTES = 64 * 1024;

/** 提问原文 / 假设的码点上限（与 `stratix_task_question` 同尺：MAX_TASK_SUMMARY_LEN = 2000）。 */
export const MAX_CONTRACT_QUESTION_TEXT = 2000;

/** 请求扩域的路径条数上限（合同规模有界：与 allowedPaths 的量级同口径）。 */
export const MAX_CONTRACT_REQUESTED_PATHS = 32;

/** 提问的码点数（按码位计，不按 UTF-16 长度 —— 与既有提问口径同一把尺）。 */
function countCodePoints(text: string): number {
  return [...text].length;
}

/** 一条被解析出来的合同提问（形状与 `stratix_task_question` 的入参同源，字段名取蛇形）。 */
export interface ContractQuestion {
  readonly taskId: string;
  readonly question: string;
  readonly blocking: boolean;
  readonly assumption?: string;
  /** worker 报上来的「合同漏列的落点」；空 = 只问事、不指名路径（那种靠父会话追加指令回话）。 */
  readonly requestedPaths: readonly string[];
  readonly askedAt?: number;
}

/** 裁决回执的形状（父会话裁决后由泵写下）。 */
export interface ContractAnswer {
  readonly taskId: string;
  /**
   * granted = 所请路径全部被合同覆盖；partial = 只覆盖了一部分且提问**不阻塞**
   *   （worker 只写覆盖到的那几条）；rejected = 父会话**显式拒绝**（stratix_task_steer
   *   受理即裁决：位已被清、合同没扩 ⇒ 别再等，也别硬写缺的那些路径）。
   *
   * why blocking 缺路径不给 partial（@since task_1798521783946_102 · R5 时序缺陷）：
   *   抬升的同一拍合同还没扩是常态，partial 会被 worker 读走当成最终裁决，
   *   顺着「只写覆盖到的那几条」走必红降级路；随后父会话补授权的 granted 回执
   *   又被「回执文件已存在」的读法吞掉 ⇒ 时序冤案。挂起期间的真相是「还没裁决」，不落回执。
   */
  readonly verdict: 'granted' | 'partial' | 'rejected';
  /** 此刻合同的写范围（worker 按这一份判断哪些路径可以写；按目录前缀理解）。 */
  readonly allowedPaths: readonly string[];
  /** 所请路径里**已被合同覆盖**的那些（granted 时 = 所请全集）。 */
  readonly grantedPaths: readonly string[];
  /** 所请路径里**还没被覆盖**的那些（granted 时为空；partial 时非空）。 */
  readonly missingPaths: readonly string[];
  readonly at: number;
}


/** 提问被拒的原因码（留痕用：说清是哪一条不合法，不回显文件内容）。 */
export type ContractQuestionRejectCode =
  | 'absent'
  | 'not_json'
  | 'not_object'
  | 'field_missing'
  | 'field_invalid'
  | 'task_mismatch'
  | 'text_too_long'
  | 'too_many_paths'
  | 'paths_invalid'
  | 'too_large'
  | 'unreadable';

export type ContractQuestionParseResult =
  | { readonly ok: true; readonly question: ContractQuestion }
  | {
      readonly ok: false;
      readonly code: ContractQuestionRejectCode;
      readonly message: string;
      /**
       * 点名的字段（拒收原因要**逐字段点名**：只给码不够，worker 不知道该改哪个键）。
       *
       * why 可缺省：整份文件坏掉时（不是合法 JSON / 不是对象）没有「某一个字段不对」这回事。
       */
      readonly field?: string;
    };

/**
 * 造一条失败结果（返回类型只带失败那半边 ⇒ 既能塞进整份提问的失败形状，也能塞进路径段的失败形状）。
 *
 * `field` 是「哪个字段不对」的点名（@since task_1798224473936_62）：拒收回执要逐字段点名，
 * 判定结论只在这一层出（别处不重复判）。
 */
export function rejectContractQuestion(
  code: ContractQuestionRejectCode,
  message: string,
  field?: string,
): {
  readonly ok: false;
  readonly code: ContractQuestionRejectCode;
  readonly message: string;
  readonly field?: string;
} {
  return {
    ok: false,
    code,
    message,
    ...(field !== undefined ? { field } : {}),
  };
}

/** 一个字段的期望形状（逐字段点名用：只说「期望什么」，判定在 parseContractQuestion 那一半）。 */
export interface ContractQuestionFieldHint {
  /** 字段名（蛇形：与消费端同源，worker 照抄即可）。 */
  readonly field: string;
  /** 必填还是选填。 */
  readonly required: boolean;
  /** 期望的形状与取值范围（一句人话）。 */
  readonly expected: string;
}

/**
 * 提问文件的字段清单（@since task_1798224473936_62）—— 拒收回执的「逐字段点名」用。
 *
 * why 要有一份清单：拒收只给一个码，worker 改不对（实证 task_1798217753500_37：worker 连拒 6 次，
 *   最后是去读源码才发现字段名得用蛇形）。清单把「每个字段该写成什么样」一次讲清。
 */
export const CONTRACT_QUESTION_FIELD_HINTS: readonly ContractQuestionFieldHint[] = [
  { field: 'task_id', required: true, expected: '字符串，且必须等于本任务号' },
  { field: 'question', required: true, expected: '非空字符串（提问原文，≤2000 码点）' },
  { field: 'blocking', required: true, expected: '布尔值（true=没裁决就干不下去；false=不阻塞）' },
  { field: 'assumption', required: false, expected: '非空字符串（给出时；你不答我就按这个来）' },
  { field: 'requested_paths', required: false, expected: '字符串数组（仓内相对路径，≤32 条；只问事就留空数组）' },
];

/**
 * 正确形状示例（@since task_1798224473936_62）—— worker 指引块与拒收回执共用这一份。
 *
 * why 单源：指引块教一遍、回执再教一遍，两份各写各的必然漂（worker 照着回执改、照着指引写，
 *   对不上就又是一轮拒收）。
 */
export function contractQuestionShapeExample(taskId: string): Record<string, unknown> {
  return {
    task_id: taskId,
    question: '要问的一句话（不超过 2000 字）',
    blocking: true,
    assumption: '你不答我就按这个来（可选）',
    requested_paths: ['src/你必须写的落点'],
  };
}

/** 内部简称（纯模块里解析路径多，统一用短名）。 */
const reject = rejectContractQuestion;

/**
 * 解析提问文件的内容（**纯函数**：不碰盘）。
 *
 * 口径：
 *   - 必须是 JSON 对象；字段名取蛇形（与 MCP 工具入参同源，便于 worker 照抄）；
 *   - `task_id` 必须与**本任务**一致（串号即拒 —— 提问文件落在别人的工作区里不算数）；
 *   - `question` 非空、`blocking` 必填布尔（缺省不猜：把阻塞问题当成非阻塞，人就永远看不到它）；
 *   - `requested_paths` 可缺省（缺省 = 只问事不指名路径）；给了就逐条按 repo-relative 校验
 *     （绝对路径 / `..` / 反斜杠 / `.git` 一律拒 —— 与合同补授权同一把尺）。
 */
export function parseContractQuestion(
  raw: string,
  expectedTaskId: string,
): ContractQuestionParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // why 不带原始异常消息：解析错误会回显输入片段 ⇒ 可能带凭据进日志。
    return reject('not_json', '提问文件不是合法 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return reject('not_object', '提问文件必须是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;

  const taskId = record['task_id'];
  if (typeof taskId !== 'string' || taskId.length === 0) {
    return reject('field_missing', '提问文件缺 task_id', 'task_id');
  }
  if (taskId !== expectedTaskId) {
    return reject(
      'task_mismatch',
      `提问文件的任务号是 ${taskId}，与本任务 ${expectedTaskId} 不一致`,
      'task_id',
    );
  }

  const question = record['question'];
  if (typeof question !== 'string' || question.trim().length === 0) {
    return reject('field_invalid', '提问文件缺 question，或它不是非空字符串', 'question');
  }
  if (countCodePoints(question) > MAX_CONTRACT_QUESTION_TEXT) {
    return reject('text_too_long', `提问原文超过 ${MAX_CONTRACT_QUESTION_TEXT} 字`, 'question');
  }

  const blocking = record['blocking'];
  if (typeof blocking !== 'boolean') {
    return reject('field_invalid', '提问文件缺 blocking，或它不是布尔值', 'blocking');
  }

  const rawAssumption = record['assumption'];
  let assumption: string | undefined;
  if (rawAssumption !== undefined) {
    if (typeof rawAssumption !== 'string' || rawAssumption.trim().length === 0) {
      return reject('field_invalid', 'assumption 若给出，必须是非空字符串', 'assumption');
    }
    if (countCodePoints(rawAssumption) > MAX_CONTRACT_QUESTION_TEXT) {
      return reject('text_too_long', `假设超过 ${MAX_CONTRACT_QUESTION_TEXT} 字`, 'assumption');
    }
    assumption = rawAssumption;
  }

  const requestedPaths = parseRequestedPaths(record['requested_paths']);
  if (!requestedPaths.ok) return requestedPaths;

  const askedAt = record['asked_at'];
  if (askedAt !== undefined && (typeof askedAt !== 'number' || !Number.isFinite(askedAt))) {
    return reject('field_invalid', 'asked_at 若给出，必须是有限数字', 'asked_at');
  }

  return {
    ok: true,
    question: {
      taskId,
      question,
      blocking,
      ...(assumption !== undefined ? { assumption } : {}),
      requestedPaths: requestedPaths.paths,
      ...(askedAt !== undefined ? { askedAt } : {}),
    },
  };
}

/** 路径段的解析结果（窄一点的类型：成功分支只带 paths，不与整份提问的成功形状混在一起）。 */
type ContractQuestionPathsResult =
  | { readonly ok: true; readonly paths: readonly string[] }
  | {
      readonly ok: false;
      readonly code: ContractQuestionRejectCode;
      readonly message: string;
      readonly field?: string;
    };

function parseRequestedPaths(raw: unknown): ContractQuestionPathsResult {
  if (raw === undefined) return { ok: true, paths: [] };
  if (!Array.isArray(raw)) {
    return reject('field_invalid', 'requested_paths 必须是字符串数组', 'requested_paths');
  }
  if (raw.length > MAX_CONTRACT_REQUESTED_PATHS) {
    return reject(
      'too_many_paths',
      `requested_paths 条数超过 ${MAX_CONTRACT_REQUESTED_PATHS}`,
      'requested_paths',
    );
  }
  const paths: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      return reject(
        'field_invalid',
        'requested_paths 的每一项必须是非空字符串',
        'requested_paths',
      );
    }
    try {
      // 同一把尺：合同补授权（supplementTaskAllowedPaths）用的就是这个归一化。
      const normalized = normalizeRepoRelativePath(item);
      if (!paths.includes(normalized)) paths.push(normalized);
    } catch (error) {
      return reject(
        'paths_invalid',
        error instanceof Error ? error.message : 'requested_paths 含非法路径',
        'requested_paths',
      );
    }
  }
  return { ok: true, paths };
}

/**
 * 【合同修订回路】块（@since task_1797742123403_1）—— 给 worker 的提问通道说明。
 *
 * why 要这一段：worker 会话工具集里没有 stratix_task_question（网关 MCP 协议工具，worker 侧
 *   没有 MCP 客户端接线）⇒ SPEC 里那句「落点越出写域先问父会话」对 worker 是**死信** ⇒ 合同
 *   漏列落点时 worker 只能硬写 ⇒ 交付审计 write_scope_violation ⇒ 编组任务连坐 cancelled。
 *   这一段把那条能走通的回路讲清楚：落盘提问 ⇒ 派单泵拾取 ⇒ 父会话裁决 ⇒ 回执回传 ⇒ 合同扩域生效。
 *
 * why 把「不要硬写」写在最前面：worker 读到这段的第一件事就该知道**硬写是错的**，而不是知道
 *   「有个提问通道」——顺序反了，模型可能先写再问。
 *
 * 纯函数、零 IO：路径由调用方给（与【任务工作区】块同一份租约事实 ⇒ 不会拼错路径）。
 */
export function buildContractQuestionPromptBlock(input: {
  readonly taskId: string;
  readonly cwd: string;
}): string {
  const questionPath = contractQuestionPath(input.cwd);
  const answerPath = contractAnswerPath(input.cwd);
  return [
    '【合同修订回路】',
    '派单合同（写范围）若漏列了你必须写的落点：不要硬写 —— 硬写就是 write_scope_violation，',
    '交付会被拒、编组任务会被连坐取消。',
    '也别去找 stratix_task_question：那是网关 MCP 协议工具，worker 侧没有 MCP 客户端接线，你的工具集里没有它。',
    '本通道就是那条逃生口在 worker 侧的真实落地方式：',
    `1. 把提问写成 JSON 文件（目录不存在就先建）：${questionPath}`,
    // 形状示例取单源（contractQuestionShapeExample）：指引块与拒收回执教的是同一份东西，
    //   两处各写各的必然漂 ⇒ worker 照着一处改、照着另一处写，对不上又是一轮拒收。
    `   内容：${JSON.stringify(contractQuestionShapeExample(input.taskId))}`,
    '   · requested_paths 填合同漏列、你必须写的仓库相对路径（最多 32 条；不要写绝对路径、.. 或 .git）。',
    '   · 只问事、不指名落点时，requested_paths 留空数组即可。',
    // 编译配置面漏列并入同一通道（@since task_1798039631194_26 · mission_1798039631194_26）：
    //   验收命令含 typecheck / jest / tsc ⇒ tsconfig*.json / jest.config.js 也是「必须写的
    //   落点」—— 漏列时 worker 补写它们就是 write_scope_violation ⇒ 同样走本回路先问，
    //   不硬写、不新发明通道。
    '   · 编译配置面漏列（验收命令含 typecheck / jest / tsc ⇒ tsconfig*.json / jest.config.js）'
      + '同样走本通道：先问，补进合同写范围再动笔。',
    `2. 写完后停下等回执：每 10 秒读一次 ${answerPath}（最多等 30 分钟）。`,
    '   · 回执 verdict=granted ⇒ 按回执里的 allowed_paths 继续干（那是合同此刻的写范围）。',
    '   · 回执 verdict=partial ⇒ 只写 granted_paths 里的落点；missing_paths 里的别写（partial 只会落在非阻塞提问上）。',
    // 拒收这一档是本单补的（@since task_1798224473936_62）：此前 worker 只被教了两种裁决，
    //   拿到第三种（rejected）时不知道那是什么意思 ⇒ 继续干等（实证 task_1798217753500_37：连拒 6 次零反馈）。
    //   两种 rejected 要分清（@since task_1798521783946_102 · R5）：**裁决拒绝**（父会话看过你的提问、
    //   决定不批）时回执有 missing_paths/granted_paths、没有 rejection 段 —— 别等了，也别硬写缺的路径；
    //   **拒收**（文件本身不合法，父会话根本没收到）时回执带 rejection 段 —— 按它改写提问文件重试。
    '   · 回执 verdict=rejected ⇒ 先看回执里有没有 rejection 段：',
    '     · 没有 rejection 段 = 父会话**裁决拒绝**（看过提问、决定不批）：别等了，也别硬写缺的落点；',
    '       把这个阻塞点如实写进报告。',
    '     · 有 rejection 段 = **拒收**（你的提问文件本身不合法，父会话那边没收到）：',
    '       回执的 rejection 段里 reason 是拒收原因、field 点名是哪个字段不对、fields 是每个字段该写成什么样、',
    '       retry.shape 是可以照抄的正确示例、retry.rules 是规矩（字段名用蛇形 task_id/question/blocking/…）。',
    '       按它逐字段改写提问文件再等回执；同一份坏文件被连拒 3 次会升级（rejection.escalated=true）',
    '       ⇒ 别反复重写同一份坏文件，把这个阻塞点如实写进报告。',
    '   · 30 分钟还没有回执 ⇒ 不要硬写：把这个阻塞点如实写进报告。',
    `3. ${CONTRACT_SCRATCH_DIR} 这个目录不在写范围审计里（写提问文件不算越界），也不是交付物（收尾自动清理）。`,
  ].join('\n');
}

/** 提问文件在工作区里的绝对路径。 */
export function contractQuestionPath(cwd: string): string {
  return `${cwd}/${CONTRACT_SCRATCH_DIR}${CONTRACT_QUESTION_FILE}`;
}

/** 裁决回执文件在工作区里的绝对路径。 */
export function contractAnswerPath(cwd: string): string {
  return `${cwd}/${CONTRACT_SCRATCH_DIR}${CONTRACT_ANSWER_FILE}`;
}

/** 已裁决提问的归档路径。 */
export function contractQuestionArchivePath(cwd: string): string {
  return `${cwd}/${CONTRACT_SCRATCH_DIR}${CONTRACT_QUESTION_ARCHIVED_FILE}`;
}

/**
 * 读口侧的一条**未裁决**合同提问摘要（@since task_1797841297758_5）——
 *   `stratix_task_status` / `stratix_task_list` / `stratix_task_result` 信封
 *   `pendingQuestions` 字段的元素形状（字段名取驼峰，与信封其余驼峰字段同一风格；
 *   语义与 worker 写下的蛇形提问文件一一对应）。
 *
 * why 放**纯模块**：它与 `ContractQuestion` 是同一件事的两个视角（一个蛇形落盘、一个
 *   驼峰出读口），放同一份文件才不会漂；且 MCP 工具层（types.ts）与渲染 bundle
 *   （task-result.ts 被 app/main 静态导入图带进去）都要 import 它 —— 那两边不许碰 Node 内建，
 *   纯模块是唯一落点。
 */
export interface PendingContractQuestionSummary {
  /** 提问原文（worker 写什么就出什么 —— 摘要口径是「原文即摘要」，读口不二次截断）。 */
  readonly question: string;
  /** worker 声明的阻塞性：true = 没裁决就干不下去（派单方要优先看这条）。 */
  readonly blocking: boolean;
  /** 提问落盘时刻（提问文件的 mtime 毫秒）；读不到 mtime ⇒ null（不编时间）。 */
  readonly askedAt: number | null;
  /** worker 报上来的「合同漏列的落点」（repo-relative）；只问事不指名路径 ⇒ 空数组。 */
  readonly requestedPaths: readonly string[];
  /** worker 的工作假设（可选；没写 ⇒ 键不出现）。 */
  readonly assumption?: string;
}

/** 读口一次读出的一批提问（questions 恒有，空数组兜底）+ 可选的一行人话警告。 */
export interface PendingContractQuestionsReading {
  /** 当前**未裁决**的提问（已回答/已归档/没有提问/读不出来 ⇒ 空数组）。 */
  readonly questions: readonly PendingContractQuestionSummary[];
  /** 读不干净时的一行人话（解析失败 / 超限 / 盘面异常）；读干净 ⇒ 键不出现。 */
  readonly warning?: string;
}
