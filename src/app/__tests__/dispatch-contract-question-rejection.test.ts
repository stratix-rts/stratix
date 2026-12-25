/**
 * 文件职责：合同修订回路的**拒收回执**单测（@since task_1798224473936_62 · mission_1798221636670_48）。
 *
 * 钉的是那条老毛病：拒收只往审计 jsonl 落一行 ⇒ worker 侧零反馈（实证 task_1798217753500_37：
 *   提问文件字段写错 ⇒ 收割器连拒 6 次 ⇒ worker 不知道自己被拒、不知道为什么，只能干等）。
 *
 * 三条钉：
 *   ① 非法提问 ⇒ 拒收回执写进 worker **已经会读**的那份回执（.stratix-scratch/contract-answer.json），
 *      含拒收原因（逐字段点名）+ 正确字段形状示例的重试指引；
 *   ② 同一份坏提问连续拒收 ≥3 次 ⇒ 任务面留可见信号（回执升级 + 父会话读口 warning + 日志告警）；
 *   ③ 合法提问路径行为零变化（不落拒收回执；裁决回执形状逐字不变；提问照常被读口读出）。
 *
 * 输入：真的临时目录（回执真落盘才验得出）+ 注入的时钟与告警口。
 * 禁止事项：mock fs —— 原子写（临时文件 + 改名）与「内容没变就不重写」只有真文件系统验得出。
 *
 * @since task_1798224473936_62
 */

import fs from 'fs';
import path from 'path';

import {
  MAX_CONTRACT_REJECTION_STRIKE_COUNT,
  MAX_CONTRACT_REJECTION_STRIKES,
  clearContractQuestionRejection,
  readContractQuestion,
  readContractQuestionRejection,
  readPendingContractQuestionIn,
  writeContractAnswer,
} from '../services/dispatch-contract-question-node';
import {
  CONTRACT_QUESTION_FIELD_HINTS,
  buildContractQuestionPromptBlock,
  contractAnswerPath,
  contractQuestionPath,
} from '../services/dispatch-contract-question';

const TASK_ID = 'task_contract_reject';

function makeWorkspace(): string {
  return fs.mkdtempSync(path.join('/tmp', 'stratix-contract-reject-'));
}

/** 写一份提问文件（内容照给的写：坏文件也是真的写进去）。 */
function writeQuestion(directory: string, payload: Record<string, unknown>): void {
  const target = contractQuestionPath(directory);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(payload), 'utf8');
}

/** 读回执文件（worker 的轮询点：worker 只认这一个文件名）。 */
function readAnswerFile(directory: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(contractAnswerPath(directory), 'utf8')) as Record<string, unknown>;
}

describe('合同提问的拒收回执（worker 侧反馈通道）', () => {
  const workspaces: string[] = [];

  afterEach(() => {
    for (const directory of workspaces.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  function workspace(): string {
    const directory = makeWorkspace();
    workspaces.push(directory);
    return directory;
  }

  it('① 非法提问 ⇒ 拒收回执写进 worker 已经会读的那份回执（含逐字段原因与重试指引）', async () => {
    const directory = workspace();
    // 实证 task_1798217753500_37 的错法：用 summary 冒充 question、路径字段写驼峰。
    writeQuestion(directory, {
      task_id: TASK_ID,
      summary: '落点 src/hud 不在写范围里，能扩域吗？',
      blocking: true,
      requestedPaths: ['src/hud'],
    });

    const read = await readContractQuestion(directory, TASK_ID);
    expect(read).toMatchObject({ ok: false, code: 'field_invalid' });

    // worker 的轮询点就是那份回执文件（没有第三个文件名）。
    const answer = readAnswerFile(directory);
    expect(answer['task_id']).toBe(TASK_ID);
    expect(answer['verdict']).toBe('rejected');

    const rejection = answer['rejection'] as Record<string, unknown>;
    expect(rejection['code']).toBe('field_invalid');
    expect(String(rejection['reason'])).toContain('question');
    // 精确点名是哪个字段不对（判定结论只在纯模块那一份出）。
    expect(rejection['field']).toBe('question');

    // 逐字段点名：每个字段的期望形状都在回执里（worker 逐条对照改，不用去读源码）。
    const fields = rejection['fields'] as Array<{ field: string; required: boolean; expected: string }>;
    expect(fields.map((item) => item.field)).toEqual([
      'task_id',
      'question',
      'blocking',
      'assumption',
      'requested_paths',
    ]);
    expect(fields.find((item) => item.field === 'question')).toMatchObject({
      required: true,
      expected: expect.stringContaining('非空字符串'),
    });
    expect(fields.find((item) => item.field === 'assumption')?.required).toBe(false);

    // 重试指引：正确字段形状示例（照抄即可）+ 规矩。
    const retry = rejection['retry'] as Record<string, unknown>;
    expect(retry['file']).toBe(contractQuestionPath(directory));
    const shape = retry['shape'] as Record<string, unknown>;
    expect(Object.keys(shape).sort()).toEqual([
      'assumption',
      'blocking',
      'question',
      'requested_paths',
      'task_id',
    ]);
    expect(shape['task_id']).toBe(TASK_ID);
    expect(shape['blocking']).toBe(true);
    expect((retry['rules'] as string[]).some((line) => line.includes('蛇形'))).toBe(true);
  });

  it('② 同一份坏提问连续拒收 ≥3 次 ⇒ 任务面留可见信号（回执升级 + 读口 warning + 日志告警）', async () => {
    const directory = workspace();
    writeQuestion(directory, { task_id: TASK_ID, summary: '缺 question', blocking: true });
    const warns: string[] = [];
    const options = {
      logger: (line: string): void => {
        warns.push(line);
      },
      now: (): number => 1_000,
    };

    for (let index = 0; index < MAX_CONTRACT_REJECTION_STRIKES; index += 1) {
      await readContractQuestion(directory, TASK_ID, options);
    }

    // 信号一：worker 侧的回执自带计数与升级标记（到顶 = 父会话该介入了）。
    const rejection = await readContractQuestionRejection(directory);
    expect(rejection?.strikes).toBe(MAX_CONTRACT_REJECTION_STRIKES);
    expect(rejection?.escalated).toBe(true);
    expect(rejection?.firstRejectedAt).toBe(1_000);

    // 信号二：日志告警（泵侧那份额度到顶后会静默 ⇒ 这一行是「该让人知道了」的最后一亮）。
    expect(warns.some((line) => line.includes('合同提问连续拒收'))).toBe(true);

    // 信号三：父会话读口（stratix_task_status 的 pending_questions_warning）看得到。
    const reading = await readPendingContractQuestionIn(directory, TASK_ID);
    expect(reading.questions).toEqual([]);
    expect(reading.warning).toContain('worker 侧已收到拒收回执');
    expect(reading.warning).toContain(`已连续拒收 ${MAX_CONTRACT_REJECTION_STRIKES} 次`);
    expect(reading.warning).toContain('父会话需要介入');
  });

  it('③ 合法提问 ⇒ 行为零变化（不落拒收回执；读口照常读出提问；裁决回执形状逐字不变）', async () => {
    const directory = workspace();
    writeQuestion(directory, {
      task_id: TASK_ID,
      question: '落点 src/hud 不在写范围里，能扩域吗？',
      blocking: true,
      requested_paths: ['src/hud'],
    });

    const read = await readContractQuestion(directory, TASK_ID);
    expect(read).toMatchObject({
      ok: true,
      question: { taskId: TASK_ID, requestedPaths: ['src/hud'] },
    });

    // 不落拒收回执：worker 看到的是「还没有回执」（等裁决），不是「你被拒了」。
    expect(fs.existsSync(contractAnswerPath(directory))).toBe(false);
    expect(await readContractQuestionRejection(directory)).toBeNull();

    // 父会话读口照常读出提问（不因为多了拒收回执就改口径）。
    const reading = await readPendingContractQuestionIn(directory, TASK_ID);
    expect(reading.warning).toBeUndefined();
    expect(reading.questions).toHaveLength(1);

    // 裁决回执的形状逐字不变（worker 的既有读法不受影响）。
    await writeContractAnswer(directory, {
      taskId: TASK_ID,
      verdict: 'granted',
      allowedPaths: ['src/a', 'src/hud'],
      grantedPaths: ['src/hud'],
      missingPaths: [],
      at: 42,
    });
    expect(readAnswerFile(directory)).toEqual({
      task_id: TASK_ID,
      verdict: 'granted',
      allowed_paths: ['src/a', 'src/hud'],
      granted_paths: ['src/hud'],
      missing_paths: [],
      at: 42,
    });
  });

  it('worker 改好提问 ⇒ 过期的拒收回执撤掉（别让它继续看着旧判决干等）', async () => {
    const directory = workspace();
    writeQuestion(directory, { task_id: TASK_ID, summary: '缺 question', blocking: true });
    await readContractQuestion(directory, TASK_ID);
    expect(await readContractQuestionRejection(directory)).not.toBeNull();

    writeQuestion(directory, { task_id: TASK_ID, question: '能扩域吗？', blocking: true });
    const read = await readContractQuestion(directory, TASK_ID);
    expect(read.ok).toBe(true);
    expect(await readContractQuestionRejection(directory)).toBeNull();
    expect(fs.existsSync(contractAnswerPath(directory))).toBe(false);
  });

  it('裁决回执还在时新提问被拒 ⇒ 授权不丢（拒收回执挂在 rejection 键旁边，撤它时裁决原样留下）', async () => {
    const directory = workspace();
    await writeContractAnswer(directory, {
      taskId: TASK_ID,
      verdict: 'granted',
      allowedPaths: ['src/a'],
      grantedPaths: ['src/a'],
      missingPaths: [],
      at: 42,
    });
    writeQuestion(directory, { task_id: TASK_ID, summary: '缺 question', blocking: true });
    await readContractQuestion(directory, TASK_ID);

    const answer = readAnswerFile(directory);
    expect(answer['verdict']).toBe('granted');
    expect(answer['allowed_paths']).toEqual(['src/a']);
    expect((answer['rejection'] as Record<string, unknown>)['code']).toBe('field_invalid');

    await clearContractQuestionRejection(directory);
    expect(readAnswerFile(directory)).toEqual({
      task_id: TASK_ID,
      verdict: 'granted',
      allowed_paths: ['src/a'],
      granted_paths: ['src/a'],
      missing_paths: [],
      at: 42,
    });
  });

  it('换一份坏提问 ⇒ 连拒计数从头（计数只对同一份坏文件累加）', async () => {
    const directory = workspace();
    writeQuestion(directory, { task_id: TASK_ID, summary: '第一份坏文件', blocking: true });
    await readContractQuestion(directory, TASK_ID);
    await readContractQuestion(directory, TASK_ID);
    expect((await readContractQuestionRejection(directory))?.strikes).toBe(2);

    writeQuestion(directory, { task_id: TASK_ID, summary: '第二份坏文件', blocking: true });
    await readContractQuestion(directory, TASK_ID);
    expect((await readContractQuestionRejection(directory))?.strikes).toBe(1);
  });

  it('拒收计数封顶（数字不再无限膨胀；封顶后回执内容稳定 ⇒ 不再每拍重写文件）', async () => {
    const directory = workspace();
    writeQuestion(directory, { task_id: TASK_ID, summary: '缺 question', blocking: true });
    for (let index = 0; index < MAX_CONTRACT_REJECTION_STRIKE_COUNT + 3; index += 1) {
      await readContractQuestion(directory, TASK_ID);
    }
    expect((await readContractQuestionRejection(directory))?.strikes).toBe(
      MAX_CONTRACT_REJECTION_STRIKE_COUNT,
    );
  });

  it('逐字段清单与 worker 指引块同源（字段名不许漂：回执教的 = 指引块教的）', () => {
    const block = buildContractQuestionPromptBlock({ taskId: TASK_ID, cwd: '/tmp/ws' });
    for (const hint of CONTRACT_QUESTION_FIELD_HINTS) {
      expect(block).toContain(hint.field);
    }
  });
});
