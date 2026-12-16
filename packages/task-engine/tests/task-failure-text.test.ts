/**
 * 任务失败原因文案（packages/task-engine/src/task-failure-text.ts）的单测
 * —— @since task-engine-extract-s2 自 src/app/__tests__/task-service.test.ts 迁入本包
 * （taskErrorText 纯函数用例逐字迁移，断言一字未改），并补齐边界缺口
 * （词表全成员逐字钉住 / 词表外的码原样透出 / 静默退出三证据拼接 / 换行消息）。
 *
 * 守的面：
 *   ① 码 → 人话前缀的映射是**契约**（taskFailureCode 靠首句前缀反推失败码）；
 *   ② 词表外的码不抛错、不改写（校验不在这层）；
 *   ③ silentExitFailureText 的文案结构（前缀 + 三类证据）逐字。
 */

import { silentExitFailureText, TASK_ERROR_LABELS, taskErrorText, type TaskTransportErrorCode } from '../src/task-failure-text';

describe('taskErrorText：错误码 → 人话原因', () => {
  test('带码带消息', () => {
    expect(taskErrorText('timeout', '等了 600 秒')).toBe('执行超时：等了 600 秒');
    expect(taskErrorText('idle_timeout', '连续 180000ms 无输出')).toBe('空闲超时：连续 180000ms 无输出');
    expect(taskErrorText('output_budget_exceeded', '超过 10000 条')).toBe('输出预算耗尽：超过 10000 条');
    expect(taskErrorText('spawn_failed', 'no such file')).toBe('CLI 拉起失败：no such file');
  });

  test('边界：词表全成员逐字钉住（前缀是契约 —— taskFailureCode 靠首句反推失败码，改一个字就判错落因）', () => {
    expect([...Object.keys(TASK_ERROR_LABELS)].sort()).toEqual(
      [
        'aborted',
        'cli_error',
        'idle_timeout',
        'nonzero_exit',
        'output_budget_exceeded',
        'rate_limited',
        'spawn_failed',
        'timeout',
      ].sort()
    );
    for (const [code, label] of Object.entries(TASK_ERROR_LABELS)) {
      expect(taskErrorText(code as TaskTransportErrorCode, 'x')).toBe(`${label}：x`);
    }
    expect(taskErrorText('aborted', '用户点了停止')).toBe('已中断：用户点了停止');
    expect(taskErrorText('nonzero_exit', 'exit 3')).toBe('CLI 异常退出：exit 3');
    expect(taskErrorText('cli_error', '模型不存在')).toBe('CLI 报错：模型不存在');
    expect(taskErrorText('rate_limited', '429')).toBe('CLI 触发上游限流：429');
  });

  test('边界：词表外的码原样透出（不抛错、不改写 —— 校验不在这层，undefined 直接进模板串）', () => {
    const unknown = 'mystery_code' as TaskTransportErrorCode;
    expect(() => taskErrorText(unknown, 'detail')).not.toThrow();
    expect(taskErrorText(unknown, 'detail')).toBe('undefined：detail');
  });

  test('边界：消息含换行 / 空串 → 原样拼入（纯拼装不清洗）', () => {
    expect(taskErrorText('timeout', '第一行\n第二行')).toBe('执行超时：第一行\n第二行');
    expect(taskErrorText('timeout', '')).toBe('执行超时：');
  });
});

describe('silentExitFailureText：静默退出的失败原因', () => {
  test('三类证据齐 → 前缀（CLI 报错）+ 固定文案 + cwd / PATH 尾部 / 存活时长', () => {
    const text = silentExitFailureText({ cwd: '/tmp/worktree', pathValue: '/usr/local/bin:/usr/bin:/bin', lifetimeMs: 4200 });
    expect(text).toContain('CLI 报错：静默退出（exit=0，stdout=0B，stderr=0B，无会话事件）');
    expect(text).toContain('cwd=/tmp/worktree');
    expect(text).toContain('PATH尾部=/usr/local/bin:/usr/bin:/bin');
    expect(text).toContain('存活时长=4200ms');
    expect(text.startsWith('CLI 报错：')).toBe(true);
  });

  test('边界：cwd 为 null → 如实写 <未设置>（不编造路径）', () => {
    const text = silentExitFailureText({ cwd: null, pathValue: '/usr/bin', lifetimeMs: 0 });
    expect(text).toContain('cwd=<未设置>');
    expect(text).toContain('存活时长=0ms');
  });

  test('边界：PATH 分段超三个 → 只取最后三段；全空段被过滤后为空 → <未设置>', () => {
    const text = silentExitFailureText({ cwd: null, pathValue: '/a:/b:/c:/d:/e', lifetimeMs: 10 });
    expect(text).toContain('PATH尾部=/c:/d:/e');
    expect(text).not.toContain('/a');
    const empty = silentExitFailureText({ cwd: null, pathValue: ':::', lifetimeMs: 10 });
    expect(empty).toContain('PATH尾部=<未设置>');
  });

  test('边界：负存活时长钳到 0；小数毫秒四舍五入', () => {
    expect(silentExitFailureText({ cwd: null, pathValue: '/bin', lifetimeMs: -50 })).toContain('存活时长=0ms');
    expect(silentExitFailureText({ cwd: null, pathValue: '/bin', lifetimeMs: 1500.6 })).toContain('存活时长=1501ms');
  });

  test('边界：证据里含换行 → 原样拼入（纯拼装不清洗；文案只此一处，改一个字 zero-change 链路就漂）', () => {
    const text = silentExitFailureText({ cwd: '/odd\ndir', pathValue: '/bin', lifetimeMs: 1 });
    expect(text).toContain('cwd=/odd\ndir');
  });
});
