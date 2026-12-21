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

import { promises as fs } from 'fs';
import path from 'path';

import {
  MAX_CONTRACT_QUESTION_BYTES,
  contractAnswerPath,
  contractQuestionArchivePath,
  contractQuestionPath,
  parseContractQuestion,
  rejectContractQuestion,
  type ContractAnswer,
  type ContractQuestionParseResult,
  type PendingContractQuestionsReading,
  type PendingContractQuestionSummary,
} from './dispatch-contract-question';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';

/** 读提问文件（**有界**：超限即拒，不截断）。文件不在 ⇒ `absent`（不是错误：还没人提问）。 */
export async function readContractQuestion(
  cwd: string,
  taskId: string,
): Promise<ContractQuestionParseResult> {
  const target = contractQuestionPath(cwd);
  let raw: string;
  try {
    const stat = await fs.stat(target);
    if (stat.size > MAX_CONTRACT_QUESTION_BYTES) {
      return rejectContractQuestion('too_large', `提问文件超过 ${MAX_CONTRACT_QUESTION_BYTES} 字节`);
    }
    raw = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return rejectContractQuestion('absent', '工作区里没有提问文件');
    }
    return rejectContractQuestion('unreadable', error instanceof Error ? error.message : '提问文件读不出来');
  }
  return parseContractQuestion(raw, taskId);
}

/** 写裁决回执（原子写：先写临时文件再改名 ⇒ worker 不会读到半截 JSON）。 */
export async function writeContractAnswer(cwd: string, answer: ContractAnswer): Promise<void> {
  const target = contractAnswerPath(cwd);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(
    temporary,
    `${JSON.stringify(
      {
        task_id: answer.taskId,
        verdict: answer.verdict,
        allowed_paths: answer.allowedPaths,
        granted_paths: answer.grantedPaths,
        missing_paths: answer.missingPaths,
        at: answer.at,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  await fs.rename(temporary, target);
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
      warning: `合同提问文件超过 ${MAX_CONTRACT_QUESTION_BYTES} 字节上限，已按无提问处理（task ${taskId}）`,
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
      warning: `合同提问文件无法解析（${parsed.code}），已按无提问处理（task ${taskId}）`,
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
