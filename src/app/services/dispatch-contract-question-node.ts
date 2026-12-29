/**
 * 文件职责：**合同修订回路**的落盘 IO 层（@since task_1797742123403_1）——
 *   读提问文件、写裁决回执、归档已裁决的提问、写审计留痕。
 *
 * why 分两层（纯模块 / `-node` 层）：纯模块（dispatch-contract-question.ts）不许 import
 *   Node 内建 —— 它被 task-service.ts 引着，而 task-service.ts 在**渲染 bundle** 里
 *   （app/main/main-entry.ts 的静态导入图；client-import-graph 用例盯着那条图上不许出现
 *   fs / path / child_process）。IO 一律落在这一层（只被派单泵引，泵不在渲染 bundle 里）。
 *
 * 禁止事项：
 *   1. 在这里做业务判断 —— 解析/校验/文案都在纯模块那一半；
 *   2. 无界读文件 —— 提问文件有字节上限，超限即拒（不截断、不当空文件）；
 *   3. 把票的 secret / 凭据写进文件与日志 —— 这里只落问题原文、路径与时间戳。
 *
 * @since task_1797742123403_1（mission_1797734977554_72）
 */

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';

import {
  CONTRACT_QUESTION_FIELD_HINTS,
  MAX_CONTRACT_QUESTION_BYTES,
  contractAnswerPath,
  contractQuestionArchivePath,
  contractQuestionPath,
  contractQuestionShapeExample,
  parseContractQuestion,
  rejectContractQuestion,
  type ContractAnswer,
  type ContractQuestionFieldHint,
  type ContractQuestionParseResult,
  type PendingContractQuestionsReading,
  type PendingContractQuestionSummary,
} from './dispatch-contract-question';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';

// ===== 拒收回执：worker 侧唯一看得见的那条反馈通道（@since task_1798224473936_62）=====

/**
 * 连续拒收几次算「已经卡住」（防呆阈值）—— 到顶就在任务面留可见信号，不再无声循环。
 *
 * why 要这个阈值：拒收侧的留痕（审计 jsonl）与告警都有预算（泵侧的 MAX_CONTRACT_QUESTION_ATTEMPTS），
 *   到顶后转入静默 ⇒ worker 那边只剩「干等」。没有阈值就没有「该让人知道了」的判据。
 */
export const MAX_CONTRACT_REJECTION_STRIKES = 3;

/**
 * 拒收计数的封顶（数字不再无限膨胀；封顶后回执内容稳定 ⇒ 不再每拍重写文件）。
 */
export const MAX_CONTRACT_REJECTION_STRIKE_COUNT = 9;

/** 一个字段的期望形状（逐字段点名用）—— 定义与清单都在纯模块那一半（单源）。 */
export type { ContractQuestionFieldHint } from './dispatch-contract-question';

/** 重试指引（worker 照着改就能改对）。 */
export interface ContractQuestionRetryHint {
  /** 提问文件该写在哪（绝对路径：worker 不用自己拼）。 */
  readonly file: string;
  /** 正确形状示例（照抄即可）。 */
  readonly shape: Record<string, unknown>;
  /** 规矩几条（每条都是踩过的坑）。 */
  readonly rules: readonly string[];
}

/** 一次拒收的回执内容（worker 读得到的那份：原因 + 逐字段期望 + 重试指引 + 计数）。 */
export interface ContractQuestionRejection {
  /** 拒收码（与纯模块的拒收码同一套词表）。 */
  readonly code: string;
  /** 拒收原因（一句人话；纯模块给的原文）。 */
  readonly reason: string;
  /** 点名的字段（纯模块能给出精确字段时才有；否则缺省，退回字段清单）。 */
  readonly field?: string;
  /** 逐字段的期望清单（worker 逐条对照改）。 */
  readonly fields: readonly ContractQuestionFieldHint[];
  /** 同一份坏提问文件已被连续拒收了几次。 */
  readonly strikes: number;
  /** 到顶了吗（到顶 = 父会话该介入了，别再无声循环）。 */
  readonly escalated: boolean;
  /** 首次拒收时间（毫秒）。 */
  readonly firstRejectedAt: number;
  /** 最近一次拒收时间（毫秒）。 */
  readonly lastRejectedAt: number;
  /** 坏提问文件的内容指纹（同一份坏文件的计数才对得上；worker 改了就换指纹）。 */
  readonly questionSha256: string;
  /** 重试指引。 */
  readonly retry: ContractQuestionRetryHint;
}

/**
 * 回执文件里「裁决」的那一半（granted / partial / rejected）—— 拒收回执不许把它顶掉。
 *
 * why rejected 算裁决（@since task_1798521783946_102 · R5）：它是父会话对提问的**显式拒绝**
 *   （stratix_task_steer 受理即裁决：pipeline 挂起位被清、合同没扩 ⇒ 泵写下的终局回执）。
 *   不认它 ⇒ 拒收回执路径会把这份裁决顶掉，worker 看不到「别等了」的信号。
 */
const ADJUDICATION_VERDICTS = new Set(['granted', 'partial', 'rejected']);

/**
 * 这份回执是不是一份**裁决**（而不是一份只剩拒收段的拒收回执）。
 *
 * why 还要看路径段：裁决拒绝（R5）必带 granted_paths / missing_paths，而拒收回执被撤掉
 *   rejection 键后只剩 `{task_id, verdict:'rejected', at}` —— 那不是裁决，是**过期事实**
 *   （worker 改好了提问，这份「你被拒了」该整个消失）。只认 verdict 会把过期事实
 *   留成一份没有路径、没有缘由的僵尸「rejected」，worker 读到就是第二场误会。
 */
function isAdjudicationAnswer(value: Record<string, unknown>): boolean {
  return (
    ADJUDICATION_VERDICTS.has(String(value['verdict'])) &&
    ('granted_paths' in value || 'missing_paths' in value)
  );
}

/** 读一份 JSON 文件（读不出来就当没有：回执读不出来不许把这一拍炸穿）。 */
async function readJsonFile(
  target: string,
): Promise<
  | { readonly ok: true; readonly raw: string; readonly value: Record<string, unknown> }
  | { readonly ok: false }
> {
  let raw: string;
  try {
    raw = await fs.readFile(target, 'utf8');
  } catch {
    return { ok: false };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ok: false };
    return { ok: true, raw, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

/** 原子写一份 JSON（先写临时文件再改名 ⇒ worker 不会读到半截 JSON）。 */
async function writeJsonAtomic(target: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

/** 拒收回执落盘时的形状（文件面取蛇形，与回执文件其余键同一风格）。 */
function serializeRejection(rejection: ContractQuestionRejection): Record<string, unknown> {
  return {
    code: rejection.code,
    reason: rejection.reason,
    ...(rejection.field !== undefined ? { field: rejection.field } : {}),
    fields: rejection.fields.map((hint) => ({
      field: hint.field,
      required: hint.required,
      expected: hint.expected,
    })),
    strikes: rejection.strikes,
    escalated: rejection.escalated,
    first_rejected_at: rejection.firstRejectedAt,
    last_rejected_at: rejection.lastRejectedAt,
    question_sha256: rejection.questionSha256,
    retry: {
      file: rejection.retry.file,
      shape: rejection.retry.shape,
      rules: [...rejection.retry.rules],
    },
  };
}

/** 从回执文件里把拒收回执读出来（worker 侧与父会话侧共用这一个读口）。 */
export async function readContractQuestionRejection(
  cwd: string,
): Promise<ContractQuestionRejection | null> {
  const file = await readJsonFile(contractAnswerPath(cwd));
  if (!file.ok) return null;
  const raw = file.value['rejection'];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const code = record['code'];
  const reason = record['reason'];
  if (typeof code !== 'string' || typeof reason !== 'string') return null;
  const field = record['field'];
  const strikes = typeof record['strikes'] === 'number' ? record['strikes'] : 0;
  const escalated = record['escalated'] === true;
  const firstRejectedAt =
    typeof record['first_rejected_at'] === 'number' ? record['first_rejected_at'] : 0;
  const lastRejectedAt =
    typeof record['last_rejected_at'] === 'number' ? record['last_rejected_at'] : 0;
  const questionSha256 =
    typeof record['question_sha256'] === 'string' ? record['question_sha256'] : '';
  const rawFields = record['fields'];
  const fields: ContractQuestionFieldHint[] = Array.isArray(rawFields)
    ? rawFields
        .filter(
          (item): item is Record<string, unknown> =>
            typeof item === 'object' && item !== null && !Array.isArray(item),
        )
        .map((item) => ({
          field: typeof item['field'] === 'string' ? item['field'] : '',
          required: item['required'] === true,
          expected: typeof item['expected'] === 'string' ? item['expected'] : '',
        }))
    : [...CONTRACT_QUESTION_FIELD_HINTS];
  const rawRetry = record['retry'];
  const retryRecord =
    typeof rawRetry === 'object' && rawRetry !== null && !Array.isArray(rawRetry)
      ? (rawRetry as Record<string, unknown>)
      : {};
  const retry: ContractQuestionRetryHint = {
    file: typeof retryRecord['file'] === 'string' ? retryRecord['file'] : '',
    shape:
      typeof retryRecord['shape'] === 'object' &&
      retryRecord['shape'] !== null &&
      !Array.isArray(retryRecord['shape'])
        ? (retryRecord['shape'] as Record<string, unknown>)
        : {},
    rules: Array.isArray(retryRecord['rules'])
      ? retryRecord['rules'].filter((item): item is string => typeof item === 'string')
      : [],
  };
  return {
    code,
    reason,
    ...(typeof field === 'string' && field.length > 0 ? { field } : {}),
    fields,
    strikes,
    escalated,
    firstRejectedAt,
    lastRejectedAt,
    questionSha256,
    retry,
  };
}

/**
 * 把拒收回执写进 worker 已经会读的那份回执文件（**不新增 worker 要认识的文件名**）。
 *
 * why 写进这份文件而不是另开一份 jsonl：worker 侧只有一个轮询点（.stratix-scratch/
 *   contract-answer.json）。让它再认识第二个文件名，就得改 worker 指引、还得改弱模型的
 *   习惯 ⇒ 拒收原因照样到不了它手上（实证 task_1798217753500_37：连拒 6 次，零反馈）。
 *
 * why 不顶掉已存在的裁决：worker 可能刚拿到 granted 就又写了一条新提问（还没来得及读回执）
 *   ⇒ 顶掉 = 把它的授权丢了。裁决留在原处，拒收回执挂在 `rejection` 键旁边（两个事实都在）。
 */
export async function writeContractQuestionRejection(
  cwd: string,
  taskId: string,
  rejection: ContractQuestionRejection,
): Promise<void> {
  const target = contractAnswerPath(cwd);
  const existing = await readJsonFile(target);
  const keepAdjudication = existing.ok && isAdjudicationAnswer(existing.value);
  const next: Record<string, unknown> = keepAdjudication
    ? { ...existing.value, rejection: serializeRejection(rejection) }
    : {
        task_id: taskId,
        verdict: 'rejected',
        at: rejection.lastRejectedAt,
        rejection: serializeRejection(rejection),
      };
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  // 内容没变 ⇒ 不重写（计数封顶后回执稳定 ⇒ 不再每拍做一次盘面写）。
  if (existing.ok && existing.raw === serialized) return;
  await writeJsonAtomic(target, next);
}

/**
 * 撤掉过期的拒收回执（worker 把提问改好了 ⇒ 这份「你被拒了」就是过期事实）。
 *
 * why 必须撤：回执留着 = worker 读到一份说「你的提问被拒」的旧回执，而它其实已经改对了
 *   ⇒ 它要么继续等（永远等不到裁决）、要么以为自己又被拒了。两边都是零反馈的老毛病。
 *   裁决（granted / partial）不许撤 —— 那是 worker 真正要的那份回执。
 */
export async function clearContractQuestionRejection(cwd: string): Promise<void> {
  const target = contractAnswerPath(cwd);
  const existing = await readJsonFile(target);
  if (!existing.ok) return;
  if (!('rejection' in existing.value)) return;
  const { rejection: _dropped, ...rest } = existing.value;
  if (isAdjudicationAnswer(rest)) {
    await writeJsonAtomic(target, rest);
    return;
  }
  await fs.rm(target, { force: true });
}

/**
 * 拒收结果里点名的字段（纯模块 parseContractQuestion 给出：逐字段点名的判定结论只在那一份）。
 *
 * why 还要在这里再挡一道：整份文件坏掉时（不是合法 JSON / 不是对象）没有「某一个字段不对」
 *   这回事 ⇒ 那时不给字段名，worker 去看 fields 清单（每个字段该写成什么样）就够了。
 */
function offendingFieldOf(parsed: {
  readonly code: string;
  readonly message: string;
  readonly field?: string;
}): string | undefined {
  return typeof parsed.field === 'string' && parsed.field.length > 0 ? parsed.field : undefined;
}

/** 读提问文件的可选项（告警口 + 时钟：便于单测钉住「连拒到顶留信号」这件事）。 */
export interface ContractQuestionReadOptions {
  /** 告警口（缺省 console.warn）：连续拒收到顶时留一行日志告警（任务面可见信号之一）。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 Date.now）：回执里的时间戳。 */
  readonly now?: () => number;
}

/**
 * 记一次拒收：落拒收回执 + 连拒计数（同一份坏文件的指纹相同才累加）。
 *
 * why 计数按「内容指纹 + 拒收码」：worker 改了提问（换了内容）⇒ 新的一份坏文件 ⇒ 计数从头；
 *   同一份坏文件被反复拒 ⇒ 计数累加 ⇒ 到阈值就升级为任务面可见信号（不再无声循环）。
 */
async function recordContractQuestionRejection(
  cwd: string,
  taskId: string,
  parsed: {
    readonly code: string;
    readonly message: string;
    readonly field?: string;
  },
  raw: string,
  options: ContractQuestionReadOptions,
): Promise<void> {
  const now = (options.now ?? Date.now)();
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  const digest = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
  const previous = await readContractQuestionRejection(cwd);
  const sameFile =
    previous !== null &&
    previous.questionSha256 === digest &&
    previous.code === parsed.code;
  const strikes = sameFile
    ? Math.min(previous.strikes + 1, MAX_CONTRACT_REJECTION_STRIKE_COUNT)
    : 1;
  const before = sameFile && previous !== null ? previous.strikes : 0;
  const firstRejectedAt = sameFile && previous !== null ? previous.firstRejectedAt : now;
  const escalated = strikes >= MAX_CONTRACT_REJECTION_STRIKES;
  const field = offendingFieldOf(parsed);
  const rejection: ContractQuestionRejection = {
    code: parsed.code,
    reason: parsed.message,
    ...(field !== undefined ? { field } : {}),
    fields: CONTRACT_QUESTION_FIELD_HINTS,
    strikes,
    escalated,
    firstRejectedAt,
    lastRejectedAt: now,
    questionSha256: digest,
    retry: {
      file: contractQuestionPath(cwd),
      shape: contractQuestionShapeExample(taskId),
      rules: [
        '字段名用蛇形：task_id / question / blocking / assumption / requested_paths（驼峰不收）',
        'task_id 必须等于本任务号；question 必须是非空字符串；blocking 必须是布尔值',
        'requested_paths 只能是仓内相对路径（禁绝对路径、..、.git），最多 32 条；只问事就留空数组',
        '改完后重写同一个提问文件，重新等回执（verdict=granted/partial 才表示父会话已裁决）',
      ],
    },
  };
  await writeContractQuestionRejection(cwd, taskId, rejection);
  // 到顶那一刻留一行日志告警：泵侧那份额度到顶后会静默 ⇒ 这一行是「该让人知道了」的最后一亮。
  if (escalated && before < MAX_CONTRACT_REJECTION_STRIKES) {
    logger(
      `[dispatch-contract-question] 合同提问连续拒收 ${strikes} 次（任务=${taskId}，码=${parsed.code}）：${parsed.message} —— worker 侧已收到拒收回执；父会话需要介入（提问文件：${contractQuestionPath(cwd)}）`,
    );
  }
}

/**
 * 读提问文件（**有界**：超限即拒，不截断）。文件不在 ⇒ `absent`（不是错误：还没人提问）。
 *
 * why 这一层顺带落「拒收回执」：**worker 唯一的轮询点是那份回执文件**
 *   （.stratix-scratch/contract-answer.json）。拒收原因只落进审计 jsonl 的话，worker 侧仍是
 *   零反馈 —— 实证 task_1798217753500_37：提问文件字段写错 ⇒ 连拒 6 次 ⇒ worker 不知道自己被拒、
 *   不知道为什么，只能干等（它最后是去读源码才发现字段名得用蛇形）。
 *   所以：拒收 ⇒ 把原因、逐字段期望、重试指引写进 worker 已经会读的那份回执；
 *   提问合法 ⇒ 撤掉过期的拒收回执（worker 改好了就别让它继续看着旧判决）。
 */
export async function readContractQuestion(
  cwd: string,
  taskId: string,
  options: ContractQuestionReadOptions = {},
): Promise<ContractQuestionParseResult> {
  const target = contractQuestionPath(cwd);
  let raw: string;
  try {
    const stat = await fs.stat(target);
    if (stat.size > MAX_CONTRACT_QUESTION_BYTES) {
      const tooLarge = rejectContractQuestion(
        'too_large',
        `提问文件超过 ${MAX_CONTRACT_QUESTION_BYTES} 字节`,
      );
      await recordContractQuestionRejection(cwd, taskId, tooLarge, '', options);
      return tooLarge;
    }
    raw = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // absent 不是拒收（还没人提问 / 已裁决后归档）⇒ 不落回执。
      return rejectContractQuestion('absent', '工作区里没有提问文件');
    }
    const unreadable = rejectContractQuestion(
      'unreadable',
      error instanceof Error ? error.message : '提问文件读不出来',
    );
    await recordContractQuestionRejection(cwd, taskId, unreadable, '', options);
    return unreadable;
  }
  const parsed = parseContractQuestion(raw, taskId);
  if (!parsed.ok) {
    await recordContractQuestionRejection(cwd, taskId, parsed, raw, options);
    return parsed;
  }
  // 提问合法 ⇒ 旧的拒收回执过期了（worker 改好了）：撤掉，别让它继续骗 worker。
  await clearContractQuestionRejection(cwd);
  return parsed;
}

/** 写裁决回执（原子写：先写临时文件再改名 ⇒ worker 不会读到半截 JSON）。 */
export async function writeContractAnswer(cwd: string, answer: ContractAnswer): Promise<void> {
  await writeJsonAtomic(contractAnswerPath(cwd), {
    task_id: answer.taskId,
    verdict: answer.verdict,
    allowed_paths: answer.allowedPaths,
    granted_paths: answer.grantedPaths,
    missing_paths: answer.missingPaths,
    at: answer.at,
  });
}

/**
 * 把提问文件改名归档（裁决落地后收口：文件不在原位 ⇒ 下一拍不会重复抬升这条提问）。
 *
 * why 用改名而不是删：留痕在盘上（事后查得到「这条问过、裁决成什么样」），又不会二次抬升。
 */
export async function archiveContractQuestion(cwd: string): Promise<void> {
  const source = contractQuestionPath(cwd);
  const target = contractQuestionArchivePath(cwd);
  try {
    await fs.rename(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/**
 * 提问的审计留痕文件（每条一行 jsonl）—— 与授权审计（path-authorizations.jsonl）同一层：
 *   `<dataDir>/task-artifacts/<taskId>/contract-questions.jsonl`。
 *
 * why 要留痕：**被拒的提问也要有痕** —— 越权提问（别的任务的号 / 非法路径）与抬升被拒
 * （没人持有 / epoch 对不上）都是「安全面发生过事」的证据，没有痕迹就等于没发生过。
 */
export function contractQuestionAuditPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, 'contract-questions.jsonl');
}

/** 追加一行提问审计（写失败只抛给调用方处置 —— 调用方决定告警还是吞掉，绝不打断这一拍）。 */
export async function appendContractQuestionAudit(
  dataDir: string,
  taskId: string,
  entry: unknown,
): Promise<void> {
  const target = contractQuestionAuditPath(dataDir, taskId);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.appendFile(target, `${JSON.stringify(entry)}\n`, 'utf8');
}

// ===== 只读面：status / list / result 信封的 pendingQuestions 读口（@since task_1797841297758_5）=====

/**
 * 读工作区里的**未裁决**合同提问（@since task_1797841297758_5）—— 纯只读，绝不写任何文件
 *   （只读面不许留痕：读一次 status 不该在盘上多出东西）。
 *
 * 四态口径（读口不炸原则 —— 一切异常都折叠成 `{ questions: [], warning? }`，不向调用方抛）：
 *   ① 没问过 / 已回答（`.answered` 改名归档）⇒ `{ questions: [] }`（键恒在，空数组兜底）；
 *   ② 好提问在场 ⇒ 摘要数组（question 原文即摘要；askedAt = 提问文件的 mtime 毫秒）；
 *   ③ 坏文件（非 JSON / 缺字段 / task_id 不是本任务的 / 超长 / 路径过多 …）⇒ 空数组 +
 *      一行 warning（**不回显文件内容**，只说读不干净 —— 内容是 worker 的现场，读口不替它发言）；
 *   ④ 盘面异常（读失败）⇒ 同 ③。
 *
 * why 一次 `stat` 先行：64KB 上限在**读之前**就能拦（`parseContractQuestion` 的 too_large
 *   判据需要字节数），mtime 也在这一拍拿到 —— askedAt 用文件系统时间，不信任文件内容里
 *   的 asked_at 字段（mtime 是「它什么时候出现在盘上」的物理证据，改不了历史）。
 */
export async function readPendingContractQuestionIn(
  directory: string,
  taskId: string,
): Promise<PendingContractQuestionsReading> {
  const source = contractQuestionPath(directory);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // 没问过 / 已回答（改名归档后原名不在）—— 两态同形：空数组，无 warning。
      return { questions: [] };
    }
    return {
      questions: [],
      warning: `合同提问读取异常，已按无提问处理（task ${taskId}）`,
    };
  }
  if (stat.size > MAX_CONTRACT_QUESTION_BYTES) {
    return {
      questions: [],
      warning: `合同提问文件超过 ${MAX_CONTRACT_QUESTION_BYTES} 字节上限，已按无提问处理（task ${taskId}）${await rejectionSummary(directory)}`,
    };
  }
  let raw: string;
  try {
    raw = await fs.readFile(source, 'utf8');
  } catch {
    return {
      questions: [],
      warning: `合同提问读取异常，已按无提问处理（task ${taskId}）`,
    };
  }
  const parsed = parseContractQuestion(raw, taskId);
  if (!parsed.ok) {
    // absent 在 stat 一拍已定（文件在盘上却解析出 absent 只可能是空文件等坏形状）——
    // 统一按「读不干净」处理：空数组 + warning（带上拒收码），不回显内容。
    return {
      questions: [],
      warning: `合同提问文件无法解析（${parsed.code}），已按无提问处理（task ${taskId}）${await rejectionSummary(directory)}`,
    };
  }
  const summary: PendingContractQuestionSummary = {
    question: parsed.question.question,
    blocking: parsed.question.blocking,
    askedAt: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null,
    requestedPaths: parsed.question.requestedPaths,
    ...(parsed.question.assumption !== undefined ? { assumption: parsed.question.assumption } : {}),
  };
  return { questions: [summary] };
}

/**
 * 父会话看得到的拒收摘要（任务面可见信号）。
 *
 * why 读口要把它讲出来：拒收只落审计 jsonl 的话，父会话（确认者/副驾每轮收割前查
 *   pendingQuestions）看不到「worker 的提问被拒了」⇒ 没人知道该去帮忙。读口只**读**盘上
 *   已经有的拒收回执，不写任何东西（只读面不许留痕）。
 */
async function rejectionSummary(directory: string): Promise<string> {
  const rejection = await readContractQuestionRejection(directory);
  if (rejection === null) return '';
  return `；worker 侧已收到拒收回执（${rejection.code}：${rejection.reason}；已连续拒收 ${rejection.strikes} 次${rejection.escalated ? '，已升级 —— 父会话需要介入' : ''}）`;
}

/** 读口工厂的返回形状：与 status/list/result 读口同一签名 —— 读不干净也返回，不抛。 */
export type PendingContractQuestionReader = (
  taskId: string,
) => Promise<PendingContractQuestionsReading | null>;

export interface PendingContractQuestionReaderOptions {
  /** 数据根目录（registry.json 在 `<dataDir>/task-workspaces/registry.json`）。 */
  readonly dataDir: string;
}

/**
 * `stratix_task_status` / `stratix_task_list` / `stratix_task_result` 共用的
 * pendingQuestions 读口工厂（@since task_1797841297758_5）——按 taskId 找到工作区目录再读提问文件。
 *
 * why 由工厂统一定位：任务工作区的落点只 registry.json 知道（组合根不复制路径推导），
 *   读口持有 dataDir 自查 registry；缓存签名机制在 lifecycle-node 内部，读口按调用时刻读。
 * 剪枝（省 IO，提问文件不在的常态一路短路）：
 *   · registry 读不到 / 形状坏 ⇒ 空数组（回收面已清理 ⇒ 必然无未决提问）；
 *   · 没有 entry，或 entry 已 recycled / reclaimed ⇒ 空数组（工作区已回收 ⇒ 文件必不在）；
 *   · entry.directory 不在 ⇒ 空数组（目录没了 ⇒ 提问文件必不在）。
 * 返回 `null` 的口径与既有读口（readTaskOutput 等）一致：**这一拍查不到**（不算错误，
 *   调用方按空数组兜底）；盘面异常也折叠成 null，不让只读面把工具调用炸穿。
 */
export function createPendingContractQuestionReader(
  options: PendingContractQuestionReaderOptions,
): PendingContractQuestionReader {
  return async (taskId) => {
    let entries: readonly TaskWorkspaceRegistryEntry[];
    try {
      entries = await readTaskWorkspaceRegistry(options.dataDir);
    } catch {
      return null;
    }
    const entry = entries.find((candidate) => candidate.taskId === taskId);
    if (!entry) return null;
    if (entry.state === 'recycled' || entry.state === 'reclaimed') return null;
    try {
      await fs.stat(entry.directory);
    } catch {
      return null;
    }
    try {
      return await readPendingContractQuestionIn(entry.directory, taskId);
    } catch {
      return null;
    }
  };
}
