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
} from './dispatch-contract-question';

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
