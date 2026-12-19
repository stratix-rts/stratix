/**
 * 文件职责：`core/needs-you` 的**「无运行中任务」汇报强制查证清单**用例
 *   （@since task_1797645452082_19）。
 * 覆盖：① 负例 —— 缺 agent list 段 / 缺子进程枚举段 / 压根没给查证输出 / 枚举工具不可用
 *   ⇒ 汇报**被拒绝产出**（ok=false，且回补救命令）；
 *   ② 正例 —— 两份清单齐备 ⇒ 汇报产出且两份清单**嵌在正文里**（查出了进程时不报「无运行中任务」）；
 *   ③ `pgrep -f` 自匹配排除的回归 —— 既验纯函数口径，也**真跑**一次查证命令：
 *   证明未过滤时发起方确实命中自己，而解析后的清单里没有它。
 * 时钟一律显式传 now：纯函数用例不依赖真实时钟。
 */

import { execFileSync } from 'node:child_process';

import {
  buildNoRunningTasksReport,
  buildReportChecklistCommand,
  excludePgrepSelfMatches,
  parseReportChecklist,
  REPORT_CHECKLIST_EMPTY_MARKER,
  REPORT_CHECKLIST_MARKERS,
  REPORT_CHECKLIST_PGREP_INVOCATION,
  REPORT_CHECKLIST_UNAVAILABLE_MARKER,
  type ReportChecklist,
} from '../report-checklist';

const NOW = 1_765_000_000_000;

/** 一份查证输出（两节齐备，条目可配）。 */
function checklistOutput(patch: {
  agent?: readonly string[];
  subprocesses?: readonly string[];
} = {}): string {
  const agent = patch.agent ?? [];
  const subprocesses = patch.subprocesses ?? [];
  const lines: string[] = [REPORT_CHECKLIST_MARKERS.agent_list];
  lines.push(...(agent.length === 0 ? [REPORT_CHECKLIST_EMPTY_MARKER] : agent));
  lines.push(REPORT_CHECKLIST_MARKERS.subprocesses);
  lines.push(...(subprocesses.length === 0 ? [REPORT_CHECKLIST_EMPTY_MARKER] : subprocesses));
  return lines.join('\n');
}

describe('「无运行中任务」汇报：强制查证清单（生成层）', () => {
  test('负例：缺 agent list 段 ⇒ 拒绝产出汇报（并回补救命令）', () => {
    const outcome = buildNoRunningTasksReport({
      checklistOutput: [
        REPORT_CHECKLIST_MARKERS.subprocesses,
        REPORT_CHECKLIST_EMPTY_MARKER,
      ].join('\n'),
      now: NOW,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该放行');
    expect(outcome.reason).toBe('checklist_incomplete');
    expect(outcome.missing).toEqual(['agent_list']);
    // 补救命令要在（调用方拿它去查），且里面含两份清单的分段标记。
    expect(outcome.command).toContain(REPORT_CHECKLIST_MARKERS.agent_list);
    expect(outcome.command).toContain(REPORT_CHECKLIST_MARKERS.subprocesses);
  });

  test('负例：缺子进程枚举段 ⇒ 拒绝产出汇报', () => {
    const outcome = buildNoRunningTasksReport({
      checklistOutput: [
        REPORT_CHECKLIST_MARKERS.agent_list,
        REPORT_CHECKLIST_EMPTY_MARKER,
      ].join('\n'),
      now: NOW,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该放行');
    expect(outcome.missing).toEqual(['subprocesses']);
  });

  test('负例：压根没给查证输出 ⇒ 拒绝产出汇报（两份都缺）', () => {
    const outcome = buildNoRunningTasksReport({ now: NOW });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该放行');
    expect(outcome.missing).toEqual(['agent_list', 'subprocesses']);
  });

  test('负例：枚举工具不可用（查不了）⇒ 当作缺清单 ⇒ 拒绝产出汇报', () => {
    const outcome = buildNoRunningTasksReport({
      checklistOutput: [
        REPORT_CHECKLIST_MARKERS.agent_list,
        REPORT_CHECKLIST_UNAVAILABLE_MARKER,
        REPORT_CHECKLIST_MARKERS.subprocesses,
        REPORT_CHECKLIST_EMPTY_MARKER,
      ].join('\n'),
      now: NOW,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该放行');
    expect(outcome.missing).toEqual(['agent_list']);
  });

  test('正例：两清单齐备（都为空）⇒ 产出汇报且两份清单嵌在正文里', () => {
    const outcome = buildNoRunningTasksReport({ checklistOutput: checklistOutput(), now: NOW });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该放行');
    expect(outcome.report.claim).toBe('no_running_tasks');
    expect(outcome.report.generatedAt).toBe(NOW);
    // 正文里两份清单都在（标题 + 条数），缺一份都不算「附了查证清单」。
    expect(outcome.report.text).toContain('agent list 快照（0 条）');
    expect(outcome.report.text).toContain('子进程枚举（0 条）');
    expect(outcome.report.text).toContain('无运行中任务');
    // 清单本体也挂在汇报上（机器可读的那份）。
    expect(outcome.report.checklist.agentList.checked).toBe(true);
    expect(outcome.report.checklist.subprocesses.checked).toBe(true);
  });

  test('正例：两清单齐备且查出了进程 ⇒ 仍产出汇报，但结论改成 running_detected（不许说「无」）', () => {
    const outcome = buildNoRunningTasksReport({
      checklistOutput: checklistOutput({
        agent: ['1234 /usr/bin/claude --resume'],
        subprocesses: ['5678 node /opt/stratix/service.js'],
      }),
      now: NOW,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该放行');
    expect(outcome.report.claim).toBe('running_detected');
    // 两条清单的原文逐条嵌进正文。
    expect(outcome.report.text).toContain('1234 /usr/bin/claude --resume');
    expect(outcome.report.text).toContain('5678 node /opt/stratix/service.js');
    expect(outcome.report.text).toContain('agent list 快照（1 条）');
    expect(outcome.report.text).toContain('子进程枚举（1 条）');
  });

  test('入参直接给已解析好的清单时，缺哪份拒哪份（不靠解析猜）', () => {
    const checklist: ReportChecklist = {
      agentList: { checked: true, entries: [] },
      subprocesses: { checked: false, entries: [] },
    };
    const outcome = buildNoRunningTasksReport({ checklist, now: NOW });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该放行');
    expect(outcome.missing).toEqual(['subprocesses']);
  });
});

describe('查证清单命令化：单条命令产出两份清单', () => {
  test('命令里含两个分段标记，且一次跑完两节', () => {
    const command = buildReportChecklistCommand();

    expect(command).toContain(REPORT_CHECKLIST_MARKERS.agent_list);
    expect(command).toContain(REPORT_CHECKLIST_MARKERS.subprocesses);
    // 两节各调一次枚举（枚举函数体里的 pgrep -af 只出现一次，调用两处）。
    expect(command).toContain('pgrep -af');
    expect(command.match(/_stratix_report_enum '/g)).toHaveLength(2);
  });

  test('模式可覆盖（调用方换口径，闸不变）', () => {
    const command = buildReportChecklistCommand({
      agentPattern: 'my-agent',
      subprocessPattern: 'my-worker',
    });

    expect(command).toContain("'my-agent'");
    expect(command).toContain("'my-worker'");
  });

  test('解析：标记之前的内容不认（不猜哪段是哪段）', () => {
    const checklist = parseReportChecklist(
      ['9999 某条无关的行', REPORT_CHECKLIST_MARKERS.agent_list, '(none)'].join('\n'),
    );

    expect(checklist.agentList.checked).toBe(true);
    expect(checklist.agentList.entries).toEqual([]);
    expect(checklist.subprocesses.checked).toBe(false);
  });

  test('解析：`(none)` 不算条目，空行也不算', () => {
    const checklist = parseReportChecklist(
      [
        REPORT_CHECKLIST_MARKERS.agent_list,
        REPORT_CHECKLIST_EMPTY_MARKER,
        '',
        '1234 /usr/bin/claude',
        REPORT_CHECKLIST_MARKERS.subprocesses,
        REPORT_CHECKLIST_EMPTY_MARKER,
      ].join('\n'),
    );

    expect(checklist.agentList.entries).toEqual(['1234 /usr/bin/claude']);
    expect(checklist.subprocesses.entries).toEqual([]);
  });
});

describe('`pgrep -f` 自匹配排除（回归）', () => {
  test('纯函数：命令行含枚举命令自身的行被丢掉；selfPid 命中的行被丢掉', () => {
    const kept = excludePgrepSelfMatches(
      [
        '1234 /usr/bin/claude --resume',
        '4321 bash -c pgrep -af claude',
        '4321 /bin/sh -c { pgrep -af claude; }',
        '5555 node worker.js',
      ],
      { selfPid: 5555 },
    );

    expect(kept).toEqual(['1234 /usr/bin/claude --resume']);
  });

  test('纯函数：枚举命令自己的默认字面量是 `pgrep -af`（不是 `pgrep -f`）', () => {
    expect(REPORT_CHECKLIST_PGREP_INVOCATION).toBe('pgrep -af');
    // 任务指令里出现的是 `pgrep -f`（不带 -a）——那一行不该被当成自匹配丢掉。
    expect(excludePgrepSelfMatches(['777 /bin/sh -c 排除 `pgrep -f` 自匹配'])).toHaveLength(1);
  });

  test('真跑命令：发起方确实会命中自己，解析后清单里没有它', () => {
    // 包裹 shell 的命令行里带着命令正文（模式串 + `pgrep -af`）⇒ 它必然命中自己 ——
    // 这正是本用例要钉住的自匹配场景。
    const script = `echo "SELF=$$"\n${buildReportChecklistCommand()}`;
    const raw = execFileSync('bash', ['-c', script], { encoding: 'utf8' });

    const selfPid = /^SELF=(\d+)$/m.exec(raw)?.[1];
    expect(selfPid).toBeDefined();

    // 未过滤的原始输出里，发起方确实在（证明这个用例有意义，不是空跑）。
    expect(raw).toMatch(new RegExp(`^${selfPid} `, 'm'));

    // 解析后的两份清单里，发起方已被排除。
    const checklist = parseReportChecklist(raw);
    expect(checklist.agentList.checked).toBe(true);
    expect(checklist.subprocesses.checked).toBe(true);
    expect(checklist.agentList.entries.some((line) => line.startsWith(`${selfPid} `))).toBe(false);
    expect(checklist.subprocesses.entries.some((line) => line.startsWith(`${selfPid} `))).toBe(false);
  });

  test('真跑命令：解析出来的清单能直接喂给汇报生成层（两节齐备 ⇒ 放行）', () => {
    const raw = execFileSync('bash', ['-c', buildReportChecklistCommand()], { encoding: 'utf8' });

    const outcome = buildNoRunningTasksReport({ checklistOutput: raw, now: NOW });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该放行');
    expect(outcome.report.text).toContain('agent list 快照');
    expect(outcome.report.text).toContain('子进程枚举');
  });
});
