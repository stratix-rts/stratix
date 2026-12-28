/**
 * 单测：`countActiveChildProcesses`（@since task_1798415958456_27 · 需求①的③号信号）。
 *
 * 与既有探测口（createProcChildProcessActivityProbe）共用同一套证据集口径 ——
 * 本文件钉住「只数不分级」的廉价口在沙箱 / 非沙箱 / 僵尸 / 非法 pid 四种形态下的行为：
 *   ① 沙箱形态：包装器 → ns init（worker）→ 活子代理 ⇒ 数 worker 名下的（= 1）；
 *      worker 名下无子代理 ⇒ 0（包装器的「恒真子进程」不再假阳性）；
 *   ② 非沙箱形态：普通直接子进程照旧算数；僵尸不算；
 *   ③ 根不在（伪 /proc 无 stat）⇒ 0（数出来的，不是编造）；
 *   ④ 非法 pid ⇒ null（不编造 0）。
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { countActiveChildProcesses } from '../proc-activity';

interface FakeProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly state?: string;
  /** NSpid 列表（各层 pid namespace 里的 pid）；缺省 = 单层（宿主普通进程）。 */
  readonly nspid?: readonly number[];
}

/** 造一棵伪 /proc 进程树（与 proc-activity-namespace.test.ts 同款夹具）。 */
function fakeProcRoot(processes: readonly FakeProcess[]): string {
  const root = mkdtempSync(path.join(tmpdir(), 'stratix-proc-'));
  for (const proc of processes) {
    const dir = path.join(root, String(proc.pid));
    mkdirSync(dir, { recursive: true });
    const state = proc.state ?? 'S';
    writeFileSync(
      path.join(dir, 'stat'),
      `${proc.pid} (worker) ${state} ${proc.ppid} 0 0 -1 0\n`,
      'utf-8'
    );
    const nspid = proc.nspid ?? [proc.pid];
    writeFileSync(
      path.join(dir, 'status'),
      `Name:\tworker\nState:\t${state}\nNSpid:\t${nspid.join('\t')}\n`,
      'utf-8'
    );
  }
  return root;
}

describe('countActiveChildProcesses（工作区进展③号信号）', () => {
  test('① 沙箱形态：数 worker（ns init）名下的活子代理', () => {
    const root = fakeProcRoot([
      { pid: 100, ppid: 1 },
      { pid: 101, ppid: 100, nspid: [101, 1] },
      { pid: 102, ppid: 101 },
    ]);
    expect(countActiveChildProcesses(100, { procRoot: root })).toBe(1);
  });

  test('①b 沙箱形态：worker 名下无子代理 ⇒ 0（包装器子进程不假阳性）', () => {
    const root = fakeProcRoot([
      { pid: 110, ppid: 1 },
      { pid: 111, ppid: 110, nspid: [111, 1] },
    ]);
    expect(countActiveChildProcesses(110, { procRoot: root })).toBe(0);
  });

  test('② 非沙箱形态：普通直接子进程算数，僵尸不算', () => {
    const root = fakeProcRoot([
      { pid: 200, ppid: 1 },
      { pid: 201, ppid: 200 },
      { pid: 202, ppid: 200, state: 'Z' },
    ]);
    expect(countActiveChildProcesses(200, { procRoot: root })).toBe(1);
  });

  test('②b 孙进程不算（只数直接子进程 —— 廉价口径）', () => {
    const root = fakeProcRoot([
      { pid: 300, ppid: 1 },
      { pid: 301, ppid: 300 },
      { pid: 302, ppid: 301 },
    ]);
    expect(countActiveChildProcesses(300, { procRoot: root })).toBe(1);
  });

  test('③ 根不在（伪 /proc 无 stat）⇒ 0', () => {
    const root = fakeProcRoot([{ pid: 400, ppid: 1 }]);
    expect(countActiveChildProcesses(999, { procRoot: root })).toBe(0);
  });

  test('④ 非法 pid ⇒ null（不编造 0）', () => {
    expect(countActiveChildProcesses(0)).toBeNull();
    expect(countActiveChildProcesses(-1)).toBeNull();
    expect(countActiveChildProcesses(Number.NaN)).toBeNull();
  });
});
