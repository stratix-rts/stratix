/**
 * 单测：cgroup v2 兜底安全门（@since task_1797469483209_38 · mission_63）。
 *
 * 背景：判死后收进程树靠 /proc 的 ppid 名单 + 组信号，但 bwrap + 独立 PID
 *   namespace 形态下，宿主 /proc 采样可能漏掉命名空间里的孙进程（G2 canary：
 *   判死后 `sleep 600` 残留）。cgroup v2 的 `cgroup.kill` 是唯一不依赖 ppid
 *   采样的整组接口 —— 但它也是唯一能一击误杀无关进程的接口。
 *
 * 安全基线：误杀无关进程是灾难级事故 ⇒ 兜底默认关闭，安全门一票否决。
 * 本文件钉住：
 *   ① /proc 路收干净 ⇒ 兜底根本不进来（无字段，不谎报）；
 *   ② 根 cgroup（'/'，粗粒度共享层）⇒ 门否决，不写 cgroup.kill；
 *   ③ cgroup.procs 含名单外 pid（共享 cgroup）⇒ 门否决，不写 cgroup.kill；
 *   ④ 专属 cgroup + 门全过 ⇒ 真写 cgroup.kill（内容 '1'），cgroupKillAttempted=true；
 *   ⑤ 平台门 / v2 门 / null 证据 ⇒ 一票否决（纯门单测）。
 *
 * 全部注入伪 procRoot / 伪 cgroupRoot，不碰真 cgroup；process.kill 已 mock，
 *   伪 pid 的信号动作不会打到真实进程。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { cgroupGatePasses, readCgroupEvidence, reapProcessTree } from '../proc-reaper';

// 夹具临时目录登记处：mkdtemp 出来的**真实路径**登记在这里，afterEach 统一删。
// 不删「字面前缀」—— mkdtemp 带随机后缀，rmSync('<前缀>-') 对不存在的路径静默成功，
// 每跑一轮漏一棵（/tmp inode 危机主力，见 reports/weak-model/task_1798585993122_3.md）。
const CREATED_TMP_DIRS: string[] = [];

/** 建一棵临时目录并登记真实路径；用完由 afterEach 删。 */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  CREATED_TMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一棵伪 /proc 树：pid → (ppid, pgrp, state)。 */
function fakeProcRoot(
  processes: ReadonlyArray<{ pid: number; ppid: number; pgrp?: number; state?: string }>
): string {
  const root = makeTempDir('stratix-cg-proc-');
  for (const proc of processes) {
    const dir = path.join(root, String(proc.pid));
    mkdirSync(dir, { recursive: true });
    const state = proc.state ?? 'S';
    // proc(5)：stat 行 = `pid (comm) state ppid pgrp …` —— 解析锚是最后一个 `)`。
    writeFileSync(
      path.join(dir, 'stat'),
      `${proc.pid} (worker) ${state} ${proc.ppid} ${proc.pgrp ?? proc.pid} 0 0 -1 0\n`,
      'utf-8'
    );
  }
  return root;
}

/** 造一个伪 cgroup 根：路径 → cgroup.procs 内容；withKill = 带 cgroup.kill 伪文件。 */
function fakeCgroupRoot(
  entries: ReadonlyArray<{ path: string; procs?: readonly number[]; withKill?: boolean }>
): string {
  const root = makeTempDir('stratix-cg-root-');
  for (const entry of entries) {
    const dir = path.join(root, entry.path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'cgroup.procs'), (entry.procs ?? []).join('\n') + '\n', 'utf-8');
    if (entry.withKill) {
      // v2 的 cgroup.kill 是只写伪文件 —— 伪实现落成普通文件，写入的内容就是证据。
      writeFileSync(path.join(dir, 'cgroup.kill'), '', 'utf-8');
    }
  }
  return root;
}

describe('readCgroupEvidence：证据组装（纯读）', () => {
  test('探到路径 + procs 可读 + 有 cgroup.kill ⇒ isV2=true，成员齐全', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242], withKill: true }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/stratix/task-1');
    expect(evidence).not.toBeNull();
    expect(evidence?.path).toBe('/stratix/task-1');
    expect(evidence?.isV2).toBe(true);
    expect(evidence?.members).toEqual([4242]);
    expect(evidence?.membersTruncated).toBe(false);
  });

  test('路径为 null / 根路径 ⇒ null（兜底不介入的形状）', () => {
    // 保真：真机 cgroup 挂载根顶层没有 cgroup.procs —— 伪实现给个空根。
    const cgroupRoot = makeTempDir('stratix-cg-empty-root-');
    expect(readCgroupEvidence(cgroupRoot, null)).toBeNull();
    expect(readCgroupEvidence(cgroupRoot, '/')).toBeNull();
  });

  test('cgroup.procs 读不到 ⇒ null', () => {
    const cgroupRoot = makeTempDir('stratix-cg-root-');
    mkdirSync(path.join(cgroupRoot, 'stratix', 'x'), { recursive: true });
    expect(readCgroupEvidence(cgroupRoot, '/stratix/x')).toBeNull();
  });
});

describe('cgroupGatePasses：一票否决安全门', () => {
  test('门全过：Linux + 非根专属 cgroup + v2 + 成员全在名单内 ⇒ true', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242, 4243], withKill: true }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/stratix/task-1');
    expect(cgroupGatePasses(evidence, new Set([4242, 4243]), 'linux')).toBe(true);
  });

  test('G2 根 cgroup ⇒ 否决（粗粒度共享层不可整组杀）', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '', procs: [4242], withKill: true }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/');
    expect(cgroupGatePasses(evidence, new Set([4242]), 'linux')).toBe(false);
  });

  test('G3 非 v2（没有 cgroup.kill 伪文件）⇒ 否决', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242], withKill: false }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/stratix/task-1');
    expect(cgroupGatePasses(evidence, new Set([4242]), 'linux')).toBe(false);
  });

  test('G4 名单外成员（共享 cgroup）⇒ 否决；证据为 null ⇒ 否决', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242, 777], withKill: true }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/stratix/task-1');
    expect(cgroupGatePasses(evidence, new Set([4242]), 'linux')).toBe(false);
    expect(cgroupGatePasses(null, new Set([4242]), 'linux')).toBe(false);
  });

  test('G1 平台门：非 linux ⇒ 否决', () => {
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242], withKill: true }]);
    const evidence = readCgroupEvidence(cgroupRoot, '/stratix/task-1');
    expect(cgroupGatePasses(evidence, new Set([4242]), 'win32')).toBe(false);
    expect(cgroupGatePasses(evidence, new Set([4242]), 'darwin')).toBe(false);
  });
});

describe('reapProcessTree：cgroup 兜底动作（信号 mock + 伪 procRoot）', () => {
  beforeEach(() => {
    jest
      .spyOn(process, 'kill')
      .mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
        throw Object.assign(new Error(`mock kill: ${pid} ${String(signal)}`), { code: 'ESRCH' });
      }) as typeof process.kill);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('① /proc 路收干净（伪目标已是僵尸）⇒ 兜底根本不进来，无兜底字段', async () => {
    const procRoot = fakeProcRoot([{ pid: 4242, ppid: 1, pgrp: 4242, state: 'Z' }]);
    const cgroupRoot = fakeCgroupRoot([{ path: '/stratix/task-1', procs: [4242], withKill: true }]);
    const report = await reapProcessTree(4242, {
      procRoot,
      cgroupProbe: () => '/stratix/task-1',
      cgroupRoot,
      termGraceMs: 1,
      killGraceMs: 1,
      pollIntervalMs: 1,
    });
    expect(report.zeroResidue).toBe(true);
    expect(report.cgroupKillAttempted).toBeUndefined();
    expect(report.cgroupKilled).toBeUndefined();
  });

  test('② 根 cgroup ⇒ 门否决，不写 cgroup.kill，如实交残留', async () => {
    const procRoot = fakeProcRoot([
      { pid: 4242, ppid: 1, pgrp: 4242 },
      { pid: 4300, ppid: 4242, pgrp: 4300 },
    ]);
    const cgroupRoot = fakeCgroupRoot([{ path: '', procs: [4242, 4300], withKill: true }]);
    const report = await reapProcessTree(4242, {
      procRoot,
      cgroupProbe: () => '/',
      cgroupRoot,
      termGraceMs: 1,
      killGraceMs: 1,
      pollIntervalMs: 1,
    });
    expect(report.survivors).toBeGreaterThan(0);
    expect(report.cgroupKillAttempted).toBeUndefined();
    expect(readFileSync(path.join(cgroupRoot, 'cgroup.kill'), 'utf-8')).toBe('');
  });

  test('③ 共享 cgroup（procs 含名单外 pid）⇒ 门否决，不写 cgroup.kill', async () => {
    const procRoot = fakeProcRoot([
      { pid: 4242, ppid: 1, pgrp: 4242 },
      { pid: 4300, ppid: 4242, pgrp: 4300 },
    ]);
    const cgroupRoot = fakeCgroupRoot([
      { path: '/stratix/task-1', procs: [4242, 4300, 999999], withKill: true },
    ]);
    const killFile = path.join(cgroupRoot, 'stratix', 'task-1', 'cgroup.kill');
    const report = await reapProcessTree(4242, {
      procRoot,
      cgroupProbe: () => '/stratix/task-1',
      cgroupRoot,
      termGraceMs: 1,
      killGraceMs: 1,
      pollIntervalMs: 1,
    });
    expect(report.survivors).toBeGreaterThan(0);
    expect(report.cgroupKillAttempted).toBeUndefined();
    expect(readFileSync(killFile, 'utf-8')).toBe(''); // 没写过 ⇒ 内容仍是空壳
  });

  // cgroup v2 仅 Linux（真写 cgroup.kill）：非 Linux 跳过真写断言；门的否决逻辑已有纯单测覆盖。
  (process.platform === 'linux' ? test : test.skip)('④ 专属 cgroup + 门全过 ⇒ 真写 cgroup.kill（内容 1），cgroupKillAttempted=true', async () => {
    const procRoot = fakeProcRoot([
      { pid: 4242, ppid: 1, pgrp: 4242 },
      { pid: 4300, ppid: 4242, pgrp: 4300 },
    ]);
    const cgroupRoot = fakeCgroupRoot([
      { path: '/stratix/task-1', procs: [4242, 4300], withKill: true },
    ]);
    const killFile = path.join(cgroupRoot, 'stratix', 'task-1', 'cgroup.kill');
    const report = await reapProcessTree(4242, {
      procRoot,
      cgroupProbe: () => '/stratix/task-1',
      cgroupRoot,
      termGraceMs: 1,
      killGraceMs: 1,
      pollIntervalMs: 1,
    });
    expect(report.cgroupKillAttempted).toBe(true);
    expect(readFileSync(killFile, 'utf-8')).toBe('1');
    // 伪环境的 stat 文件是静态的 ⇒ 写后轮询无法模拟「死亡清零」，cgroupKilled
    //   如实缺省（真实环境的零残留确认由 /proc 路与真进程集成测试覆盖）。
    expect(report.cgroupKilled).toBeUndefined();
  });
});
