/**
 * 文件职责：**合同修订回路**的落盘提问通道（app/services/dispatch-contract-question.ts）单测 ——
 *   提问文件的解析/校验（字段、任务号、路径、长度、条数）、回执的写法、提问的归档、审计留痕。
 * 输入：字面量 JSON 串 + 真的临时目录（回执/归档/审计要真落盘才验得出）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里测「泵怎么用这些件」—— 那是 dispatch-pump-contract-question.test.ts 的事；
 *   2. 用 mock fs —— 归档（改名）与回执（原子写）只有真文件系统验得出。
 *
 * @since task_1797742123403_1（mission_1797734977554_72）
 */

import fs from 'fs';
import path from 'path';

import {
  CONTRACT_ANSWER_FILE,
  CONTRACT_QUESTION_ARCHIVED_FILE,
  CONTRACT_QUESTION_FILE,
  CONTRACT_SCRATCH_DIR,
  MAX_CONTRACT_QUESTION_BYTES,
  MAX_CONTRACT_QUESTION_TEXT,
  MAX_CONTRACT_REQUESTED_PATHS,
  buildContractQuestionPromptBlock,
  contractAnswerPath,
  contractQuestionPath,
  parseContractQuestion,
} from '../services/dispatch-contract-question';
import {
  appendContractQuestionAudit,
  archiveContractQuestion,
  contractQuestionAuditPath,
  readContractQuestion,
  writeContractAnswer,
} from '../services/dispatch-contract-question-node';
import { STRATIX_SCRATCH_DIR } from '../services/task-delivery-node';

const TASK_ID = 'task_contract_q';
const OTHER_TASK_ID = 'task_other';

function raw(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    task_id: TASK_ID,
    question: '落点 src/hud 不在写范围里，能扩域吗？',
    blocking: true,
    assumption: '若不扩域就只改 src/app',
    requested_paths: ['src/hud'],
    ...patch,
  });
}

describe('合同提问的解析与校验', () => {
  it('合法提问 ⇒ 原样解析出来（字段名取蛇形，便于 worker 照抄）', () => {
    const parsed = parseContractQuestion(raw(), TASK_ID);
    expect(parsed).toEqual({
      ok: true,
      question: {
        taskId: TASK_ID,
        question: '落点 src/hud 不在写范围里，能扩域吗？',
        blocking: true,
        assumption: '若不扩域就只改 src/app',
        requestedPaths: ['src/hud'],
      },
    });
  });

  it('requested_paths 缺省 = 只问事不指名落点（那种靠父会话追加指令回话）', () => {
    const parsed = parseContractQuestion(
      JSON.stringify({ task_id: TASK_ID, question: '用哪个分支？', blocking: false }),
      TASK_ID,
    );
    expect(parsed).toMatchObject({ ok: true, question: { requestedPaths: [], blocking: false } });
  });

  it('任务号串号 ⇒ 拒收（越权提问不许混进别的任务）', () => {
    const parsed = parseContractQuestion(raw(), OTHER_TASK_ID);
    expect(parsed).toMatchObject({ ok: false, code: 'task_mismatch' });
    expect(parsed.ok === false && parsed.message).toContain(OTHER_TASK_ID);
  });

  it('不是 JSON / 不是对象 ⇒ 拒收（不回显原文片段）', () => {
    expect(parseContractQuestion('not json at all', TASK_ID)).toMatchObject({ ok: false, code: 'not_json' });
    expect(parseContractQuestion('[]', TASK_ID)).toMatchObject({ ok: false, code: 'not_object' });
  });

  it('缺 question / 缺 blocking ⇒ 拒收（blocking 必填：把阻塞问题当成非阻塞，人就永远看不到它）', () => {
    expect(parseContractQuestion(JSON.stringify({ task_id: TASK_ID, blocking: true }), TASK_ID))
      .toMatchObject({ ok: false, code: 'field_invalid' });
    expect(parseContractQuestion(JSON.stringify({ task_id: TASK_ID, question: '？' }), TASK_ID))
      .toMatchObject({ ok: false, code: 'field_invalid' });
    expect(
      parseContractQuestion(
        JSON.stringify({ task_id: TASK_ID, question: '？', blocking: 'yes' }),
        TASK_ID,
      ),
    ).toMatchObject({ ok: false, code: 'field_invalid' });
  });

  it('提问原文超长 ⇒ 拒收（有界：提问随 pipeline 进世界态广播）', () => {
    const parsed = parseContractQuestion(
      raw({ question: 'x'.repeat(MAX_CONTRACT_QUESTION_TEXT + 1) }),
      TASK_ID,
    );
    expect(parsed).toMatchObject({ ok: false, code: 'text_too_long' });
  });

  it('非法路径（绝对路径 / .. / 反斜杠 / .git）⇒ 拒收（与合同补授权同一把尺）', () => {
    for (const bad of ['/etc/passwd', '../outside', 'src\\win', '.git/config']) {
      expect(parseContractQuestion(raw({ requested_paths: [bad] }), TASK_ID))
        .toMatchObject({ ok: false, code: 'paths_invalid' });
    }
  });

  it('路径条数超限 ⇒ 拒收（合同规模有界）', () => {
    const many = Array.from({ length: MAX_CONTRACT_REQUESTED_PATHS + 1 }, (_, i) => `src/d${i}`);
    expect(parseContractQuestion(raw({ requested_paths: many }), TASK_ID))
      .toMatchObject({ ok: false, code: 'too_many_paths' });
  });

  it('路径去重（同一路径写两遍只算一条）', () => {
    const parsed = parseContractQuestion(raw({ requested_paths: ['src/hud', 'src/hud'] }), TASK_ID);
    expect(parsed).toMatchObject({ ok: true, question: { requestedPaths: ['src/hud'] } });
  });
});

describe('提问文件与回执的落盘', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join('/tmp', 'stratix-contract-question-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  function writeQuestion(content: string): void {
    const target = contractQuestionPath(workspace);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }

  it('提问文件不在 ⇒ absent（不是错误：还没人提问）', async () => {
    await expect(readContractQuestion(workspace, TASK_ID)).resolves.toMatchObject({
      ok: false,
      code: 'absent',
    });
  });

  it('提问文件在 ⇒ 解析出来（读的是真文件）', async () => {
    writeQuestion(raw());
    await expect(readContractQuestion(workspace, TASK_ID)).resolves.toMatchObject({
      ok: true,
      question: { taskId: TASK_ID, requestedPaths: ['src/hud'] },
    });
  });

  it('提问文件超字节上限 ⇒ 拒收（有界读：不截断、不当空文件）', async () => {
    writeQuestion('x'.repeat(MAX_CONTRACT_QUESTION_BYTES + 1));
    await expect(readContractQuestion(workspace, TASK_ID)).resolves.toMatchObject({
      ok: false,
      code: 'too_large',
    });
  });

  it('回执写在 .stratix-scratch/ 下（与提问同一目录 ⇒ worker 读得到）', async () => {
    await writeContractAnswer(workspace, {
      taskId: TASK_ID,
      verdict: 'granted',
      allowedPaths: ['src/a', 'src/hud'],
      grantedPaths: ['src/hud'],
      missingPaths: [],
      at: 42,
    });
    const answer = JSON.parse(fs.readFileSync(contractAnswerPath(workspace), 'utf8')) as Record<string, unknown>;
    expect(answer).toEqual({
      task_id: TASK_ID,
      verdict: 'granted',
      allowed_paths: ['src/a', 'src/hud'],
      granted_paths: ['src/hud'],
      missing_paths: [],
      at: 42,
    });
    expect(fs.existsSync(path.join(workspace, '.stratix-scratch', CONTRACT_ANSWER_FILE))).toBe(true);
  });

  it('归档 = 改名（留痕在盘上，又不会被二次抬升）', async () => {
    writeQuestion(raw());
    await archiveContractQuestion(workspace);
    expect(fs.existsSync(contractQuestionPath(workspace))).toBe(false);
    expect(
      fs.existsSync(path.join(workspace, '.stratix-scratch', CONTRACT_QUESTION_ARCHIVED_FILE)),
    ).toBe(true);
  });

  it('归档一个不存在的提问文件 ⇒ 不抛（幂等）', async () => {
    await expect(archiveContractQuestion(workspace)).resolves.toBeUndefined();
  });

  it('审计留痕：一行一条 jsonl，落在 task-artifacts/<taskId>/ 下', async () => {
    await appendContractQuestionAudit('/tmp/data', TASK_ID, { outcome: 'rejected', code: 'task_mismatch' });
    await appendContractQuestionAudit('/tmp/data', TASK_ID, { outcome: 'raised' });
    const file = contractQuestionAuditPath('/tmp/data', TASK_ID);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual({ outcome: 'rejected', code: 'task_mismatch' });
    fs.rmSync(path.join('/tmp/data', 'task-artifacts'), { recursive: true, force: true });
  });
});

describe('脚手架临时目录：两份常量逐字同源', () => {
  it('回路的传声筒目录 = 写范围审计豁免的那个目录（两边对不上 ⇒ 提问文件被判越界，worker 白问一场）', () => {
    expect(CONTRACT_SCRATCH_DIR).toBe(STRATIX_SCRATCH_DIR);
  });
});

describe('【合同修订回路】prompt 块', () => {
  it('块里带提问文件与回执文件的绝对路径（与工作区同源 ⇒ 不会拼错）', () => {
    const block = buildContractQuestionPromptBlock({ taskId: TASK_ID, cwd: '/tmp/ws' });
    expect(block).toContain(path.join('/tmp/ws', '.stratix-scratch', CONTRACT_QUESTION_FILE));
    expect(block).toContain(path.join('/tmp/ws', '.stratix-scratch', CONTRACT_ANSWER_FILE));
    expect(block).toContain(TASK_ID);
  });

  it('把「不要硬写」与「你的工具集里没有 stratix_task_question」写在最前面', () => {
    const block = buildContractQuestionPromptBlock({ taskId: TASK_ID, cwd: '/tmp/ws' });
    expect(block.indexOf('不要硬写')).toBeLessThan(block.indexOf('contract-question.json'));
    expect(block).toContain('stratix_task_question');
  });

  it('编译配置面漏列并入同一通道（不新发明通道）', () => {
    const block = buildContractQuestionPromptBlock({ taskId: TASK_ID, cwd: '/tmp/ws' });
    expect(block).toContain('编译配置面');
    expect(block).toContain('tsconfig*.json');
    expect(block).toContain('jest.config.js');
    // 同通道语义：编译配置面漏列也走「先问、补进合同再动笔」，不是并行新通道。
    expect(block).toContain('同样走本通道');
  });
});
