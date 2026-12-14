/**
 * 单测：子进程活跃探测口的**沙箱形态盲区**（@since task_1797232279463_33）。
 *
 * 背景（真机事故 2026-12-14 14:38–15:05）：
 *   任务 task_1797229384787_24 的 steer(resume) 续轮零输出 27 分钟不被 idle 看门狗收尸。
 *   证据（journal，stratix-autopilot.service）：
 *     14:41:10 / 14:44:10 / 14:47:10 `[cli-transport] idle 180000ms 到点：主进程 221169 仍有 1 个
 *     活跃子进程（子代理还在干活），顺延等待` —— 每次到点都**顺延**，永远不杀。
 *   根因：生产派单走 bwrap + 独立 PID namespace，宿主视角的「主进程」是**包装器**，
 *   它的唯一直接子进程是**命名空间里的 worker 本人**（ns 内 PID 1）⇒ 「有活子进程」恒真，
 *   与 worker 死活无关 ⇒ 真挂死也被当成「子代理还在干活」⇒ 空闲看门狗无牙。
 * 修法（proc-activity.ts）：用 `NSpid` 末位 = 1 认出命名空间 init（真 worker），
 *   豁免证据改成**worker 名下的活子进程**（真子代理）。
 *
 * 本文件钉住两条：
 *   ① 沙箱形态：worker 挂死（名下无活子代理）⇒ activeChildren = 0 ⇒ 真静默（看门狗有牙）；
 *   ② 沙箱形态：worker 名下有活子代理 ⇒ activeChildren = 1 ⇒ 豁免照旧（委派型 worker 不误杀）；
 *   ③ 非沙箱形态口径逐字不变（普通直接子进程照旧算数）。
 */

import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { createProcChildProcessActivityProbe } from '../proc-activity';

interface FakeProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly state?: string;
  /** NSpid 列表（各层 pid namespace 里的 pid）；缺省 = 单层（宿主普通进程）。 */
  readonly nspid?: readonly number[];
}

/** 造一棵伪 /proc 进程树。 */
function fakeProcRoot(processes: readonly FakeProcess[]): string {
  const root = mkdtempSync(path.join(tmpdir(), 'stratix-proc-'));
  for (const proc of processes) {
    const dir = path.join(root, String(proc.pid));
    mkdirSync(dir, { recursive: true });
    const state = proc.state ?? 'S';
    // proc(5)：stat 行 = `pid (comm) state ppid …` —— 解析锚是最后一个 `)`。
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

describe('子进程活跃探测口：沙箱形态（bwrap + 独立 PID namespace）不再被假阳性豁免', () => {
  test('① 包装器 → 命名空间 init（worker 本人，无子代理）：activeChildren = 0 ⇒ 真静默照杀', () => {
    // 宿主视角：bwrap(100) 的唯一直接子进程 = ns 里的 worker（ns 内 PID 1）。
    const root = fakeProcRoot([
      { pid: 100, ppid: 1 },
      { pid: 101, ppid: 100, nspid: [101, 1] },
    ]);
    const probe = createProcChildProcessActivityProbe({ procRoot: root });
    expect(probe(100)).toEqual({ rootAlive: true, activeChildren: 0 });
  });

  test('② 包装器 → 命名空间 init（worker）→ 活子代理：activeChildren = 1 ⇒ 豁免照旧', () => {
    const root = fakeProcRoot([
      { pid: 100, ppid: 1 },
      { pid: 101, ppid: 100, nspid: [101, 1] },
      { pid: 102, ppid: 101 },
    ]);
    const probe = createProcChildProcessActivityProbe({ procRoot: root });
    expect(probe(100)).toEqual({ rootAlive: true, activeChildren: 1 });
  });

  test('③ 非沙箱形态口径不变：普通直接子进程照旧算数（委派型 worker 的豁免不丢）', () => {
    const root = fakeProcRoot([
      { pid: 200, ppid: 1 },
      { pid: 201, ppid: 200 },
    ]);
    const probe = createProcChildProcessActivityProbe({ procRoot: root });
    expect(probe(200)).toEqual({ rootAlive: true, activeChildren: 1 });
  });

  test('④ 根已死 ⇒ 不豁免（照杀口径不变）', () => {
    const root = fakeProcRoot([{ pid: 300, ppid: 1, state: 'Z' }]);
    const probe = createProcChildProcessActivityProbe({ procRoot: root });
    expect(probe(300)).toEqual({ rootAlive: false, activeChildren: 0 });
  });
});
