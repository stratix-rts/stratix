/**
 * 单测：**worker cgroup 免遭 systemd-oomd 压力击杀 + 击杀留证**
 * （@since task_1797812985830_6 · mission_1797810656313_32）。
 *
 * 真机事故（2026-12-21，本单的唯一出处）：两单交付全绿却被 systemd-oomd 杀掉 ——
 *   journalctl 里是同一形状：
 *     systemd-oomd[994]: Marked /user.slice/user-1000.slice/user@1000.service/app.slice/
 *       stratix-worker-task_1797807603173_21 for killing due to memory pressure for
 *       /…/app.slice being 53.29% > 50.00% for > 20s with reclaim activity
 *   worker 占 1.9G / memory.max 3G 未触 / 内核 OOM 计数全程为零 ⇒ exit=137（SIGKILL），
 *   任务面只看得见「CLI 异常退出 exit=137」。
 *
 * 本文件钉住四件事（= 任务合同的验收口径）：
 *   ① **豁免真的落在组上** —— 建组时给 worker 组打 `user.oomd_omit`
 *      （systemd 的 ManagedOOMPreference=omit 落盘形态），且**读回**确认；
 *      作用域（scope）建造时带着这条豁免。
 *   ② **SIGKILL 留证** —— exit=137 时，worker cgroup 的 `memory.events` 与 journal 的
 *      oomd 击杀行读出来 ⇒ 失败原因里**追加根因句**。
 *   ③ **证据源缺失不编造** —— 读不到就只说「读不到」，绝不写成「被 oomd 杀了」。
 *   ④ **口径不回退** —— 普通非 0 退出 / 没进限额组的轮次 ⇒ 既有失败原因**逐字不变**。
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
  createCliTransport,
  createMinimaxAdapter,
  createOomdKillEvidenceProbe,
  createSystemXattrPort,
  formatOomdKillConclusion,
  MAX_SPAWN_FAILURE_BODY_CHARS,
  parseOomdKillLine,
  toUnifiedCgroupPath,
  type CliProcessHandle,
  type OomdKillEvidence,
  type OomdKillEvidenceProbe,
  type OomdXattrPort,
  type ProcessFactory,
} from '../index';
import {
  cleanupWorkerCgroup,
  createWorkerCgroup,
  detectCgroupLimitAvailability,
  WORKER_CGROUP_PATH_ENV_VAR,
} from '../cgroup-limit';
import { openWorkerCgroupScope } from '../worker-cgroup-scope';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 真机那两单的 oomd 击杀行（截一段，形状照抄 journal）。 */
const REAL_OOMD_KILL_LINE =
  '2026-12-21 07:36:37.318081 host systemd-oomd[994]: Marked ' +
  '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797807603173_21 ' +
  'for killing due to memory pressure for /user.slice/user-1000.slice/user@1000.service/app.slice ' +
  'being 53.29% > 50.00% for > 20s with reclaim activity';

/** 伪 cgroup 根（建组用的目录树）。 */
function fakeCgroupRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'stratix-oomd-'));
  mkdirSync(path.join(root, 'app.slice'), { recursive: true });
  writeFileSync(path.join(root, 'cgroup.controllers'), 'cpuset cpu io memory pids\n', 'utf-8');
  writeFileSync(path.join(root, 'app.slice', 'cgroup.subtree_control'), 'memory pids\n', 'utf-8');
  writeFileSync(path.join(root, 'app.slice', 'cgroup.procs'), '', 'utf-8');
  return root;
}

/** 记 Calls 的假扩展属性端口（单测注入；不碰真宿主）。 */
function recordingXattrPort(
  result: { readonly ok: boolean; readonly method?: string; readonly reason?: string } = { ok: true }
): { readonly port: OomdXattrPort; readonly sets: Array<{ path: string; name: string; value: string }> } {
  const sets: Array<{ path: string; name: string; value: string }> = [];
  let stored: string | null = null;
  return {
    sets,
    port: {
      set(path: string, name: string, value: string) {
        sets.push({ path, name, value });
        if (!result.ok) {
          return { ok: false, method: result.method ?? 'fake', reason: result.reason ?? '假失败' };
        }
        stored = value;
        return { ok: true, method: result.method ?? 'fake', reason: null };
      },
      get(path: string, name: string) {
        void path;
        void name;
        return stored;
      },
    },
  };
}

/** 只吐指定行的假进程工厂（给 journalctl 用）。 */
function linesFactory(lines: readonly string[]): ProcessFactory {
  return () => {
    const handle: CliProcessHandle = {
      stdout: (async function* (): AsyncGenerator<string> {
        for (const line of lines) yield line;
      })(),
      stderr: (async function* (): AsyncGenerator<string> {
        /* 没有 stderr */
      })(),
      exit: Promise.resolve(0),
      exitDetail: Promise.resolve({ code: 0, signal: null }),
      killTree: (): void => { /* 不需要 */ },
    };
    return handle;
  };
}

/** 一条「读不到」口径的证据（证据源缺失时用）。 */
function unavailableEvidence(): OomdKillEvidence {
  return {
    verdict: 'unavailable',
    conclusion: '读不到 oomd 证据（cgroup memory.events 读不到（oom_kill 计数不可知）；journal 不可查：journalctl 不可用）',
    oomKillCount: null,
    journalExcerpt: null,
    notes: ['cgroup memory.events 读不到（oom_kill 计数不可知）', 'journal 不可查：journalctl 不可用'],
  };
}

/** 一条「被 oomd 压力杀掉」的证据（真机那两单的形状）。 */
function oomdKillEvidence(): OomdKillEvidence {
  return {
    verdict: 'oomd-pressure-kill',
    conclusion:
      'worker cgroup 被 systemd-oomd 以内存压力击杀：' +
      '2026-12-21 07:36:37 host systemd-oomd[994]: Marked /…/stratix-worker-task_x for killing due to memory pressure',
    oomKillCount: 0,
    journalExcerpt:
      '2026-12-21 07:36:37 host systemd-oomd[994]: Marked /…/stratix-worker-task_x for killing due to memory pressure',
    notes: ['cgroup memory.events oom_kill=0'],
  };
}

// ============================================================================
// ① 豁免：建组 / 作用域带上 oomd 豁免
// ============================================================================

describe('oomd 豁免：worker 组不作为 oomd 的击杀候选', () => {
  test('建组 ⇒ 给这个组打 user.oomd_omit（并读回确认）', () => {
    const root = fakeCgroupRoot();
    const fake = recordingXattrPort();
    const handle = createWorkerCgroup({
      parentPath: '/app.slice',
      name: 'task_oomd_1',
      memoryMaxBytes: 3 * 1024 ** 3,
      memoryHighBytes: 2 * 1024 ** 3,
      cgroupRoot: root,
      oomdXattr: fake.port,
    });

    expect(handle.ok).toBe(true);
    // 限额照设（既有 MEMCG 语义逐字不变）。
    const dir = path.join(root, 'app.slice', 'stratix-worker-task_oomd_1');
    expect(readFileSync(path.join(dir, 'memory.max'), 'utf-8')).toBe(String(3 * 1024 ** 3));
    // 豁免落在**这个组**上：属性名 + 值 + 路径。
    expect(fake.sets).toEqual([
      { path: dir, name: 'user.oomd_omit', value: '1' },
    ]);
    expect(handle.oomdExemption?.applied).toBe(true);
    expect(handle.oomdExemption?.reason).toBeNull();

    rmSync(root, { recursive: true, force: true });
  });

  test('豁免写失败 ⇒ 如实报「没豁免上」，但**不废掉限额**', () => {
    const root = fakeCgroupRoot();
    const fake = recordingXattrPort({ ok: false, reason: '主机没有 setxattr 能力' });
    const handle = createWorkerCgroup({
      parentPath: '/app.slice',
      name: 'task_oomd_2',
      memoryMaxBytes: 1024,
      memoryHighBytes: 512,
      cgroupRoot: root,
      oomdXattr: fake.port,
    });

    expect(handle.ok).toBe(true); // 限额仍生效。
    const dir = path.join(root, 'app.slice', 'stratix-worker-task_oomd_2');
    expect(readFileSync(path.join(dir, 'memory.max'), 'utf-8')).toBe('1024');
    expect(handle.oomdExemption?.applied).toBe(false);
    expect(handle.oomdExemption?.reason).toContain('主机没有 setxattr 能力');

    rmSync(root, { recursive: true, force: true });
  });

  test('作用域建造 ⇒ 带着 oomd 豁免（回执说得清「豁免上没」）', () => {
    const root = fakeCgroupRoot();
    const fake = recordingXattrPort();
    const lines: string[] = [];
    const scope = openWorkerCgroupScope({
      taskId: 'task_oomd_3',
      nameSeed: 'seed',
      logger: (line) => lines.push(line),
      detectAvailability: () => ({
        available: true,
        reason: null,
        method: 'cgroupfs',
        parentPath: '/app.slice',
        parentMountPath: path.join(root, 'app.slice'),
      }),
      createCgroup: (options) =>
        createWorkerCgroup({ ...options, cgroupRoot: root, oomdXattr: fake.port }),
    });

    expect(scope.applied).toBe(true);
    expect(scope.oomdExempted).toBe(true);
    expect(scope.oomdExemptionReason).toBeNull();
    // 留痕里能看见豁免状态（运维一条 grep 就知道这轮豁免上没）。
    expect(lines.join('\n')).toContain('oomd-exempt=yes');

    scope.finish();
    rmSync(root, { recursive: true, force: true });
  });
});

// ============================================================================
// ② 击杀留证：读得到 ⇒ 结论句进失败原因
// ============================================================================

describe('oomd 留证：读得到证据 ⇒ 失败原因追加根因句', () => {
  test('探针：journal 命中 oomd 击杀行 ⇒ 判成 oomd-pressure-kill', async () => {
    const probe = createOomdKillEvidenceProbe({
      factory: linesFactory([REAL_OOMD_KILL_LINE]),
    });
    const evidence = await probe.collect({
      cgroupMountPath:
        '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797807603173_21',
      since: 0,
      until: Date.now(),
    });

    expect(evidence.verdict).toBe('oomd-pressure-kill');
    expect(evidence.conclusion).toContain('worker cgroup 被 systemd-oomd 以内存压力击杀');
    expect(evidence.journalExcerpt).toContain('for killing due to memory pressure');
  });

  test('探针：击杀行指的是**别的**组 ⇒ 不算本组的证据', async () => {
    const probe = createOomdKillEvidenceProbe({
      factory: linesFactory([
        REAL_OOMD_KILL_LINE.replace('stratix-worker-task_1797807603173_21', 'stratix-worker-task_someone_else'),
      ]),
    });
    const evidence = await probe.collect({
      cgroupMountPath: '/sys/fs/cgroup/app.slice/stratix-worker-task_mine',
      since: 0,
      until: Date.now(),
    });

    expect(evidence.verdict).not.toBe('oomd-pressure-kill');
  });

  test('端到端：exit=137（SIGKILL）⇒ 失败原因里出现 oomd 根因句', async () => {
    const fake = createFakeProcessFactory({ exitSignal: 'SIGKILL', pid: 4242 });
    const probe: OomdKillEvidenceProbe = { collect: async () => oomdKillEvidence() };
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      oomdKillEvidenceProbe: probe,
    });

    const events = await collect(
      transport.spawn('你好', {
        env: { [WORKER_CGROUP_PATH_ENV_VAR]: '/sys/fs/cgroup/app.slice/stratix-worker-task_x' },
      })
    );
    const message = (events[0] as { readonly message: string }).message;

    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    expect(message).toContain('oomd 结论：');
    expect(message).toContain('worker cgroup 被 systemd-oomd 以内存压力击杀');
    // 既有信封结构不动：留证行（上游原文）还在 ⇒ core 仍放行 2000 档。
    expect(message).toContain('上游原文：');
  });

  test('长 stderr + oomd 根因 ⇒ 两段都在，且失败原因**不越界**', async () => {
    const fake = createFakeProcessFactory({
      stderr: ['FIRST-LINE-CLI-BOOT', 'z'.repeat(2990)],
      exitSignal: 'SIGKILL',
      pid: 4242,
    });
    const probe: OomdKillEvidenceProbe = { collect: async () => oomdKillEvidence() };
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      oomdKillEvidenceProbe: probe,
    });

    const events = await collect(
      transport.spawn('你好', {
        env: { [WORKER_CGROUP_PATH_ENV_VAR]: '/sys/fs/cgroup/app.slice/stratix-worker-task_x' },
      })
    );
    const message = (events[0] as { readonly message: string }).message;

    expect(message).toContain('oomd 结论：');
    expect(message).toContain('上游原文：');
    expect(message.length).toBeLessThanOrEqual(MAX_SPAWN_FAILURE_BODY_CHARS);
  });
});

// ============================================================================
// ③ 证据源缺失 ⇒ 只说读不到，不编造
// ============================================================================

describe('oomd 留证：证据源缺失 ⇒ 只说读不到，不编造', () => {
  test('探针：cgroup 与 journal 都读不到 ⇒ verdict=unavailable', async () => {
    const probe = createOomdKillEvidenceProbe({
      factory: () => {
        throw new Error('journalctl 不可用');
      },
    });
    const evidence = await probe.collect({
      cgroupMountPath: '/sys/fs/cgroup/app.slice/stratix-worker-task_x',
      since: 0,
      until: Date.now(),
    });

    expect(evidence.verdict).toBe('unavailable');
    expect(evidence.conclusion).toContain('读不到 oomd 证据');
    expect(evidence.conclusion).not.toContain('被 systemd-oomd 以内存压力击杀');
  });

  test('端到端：证据读不到 ⇒ 输出只说读不到（**不追加**根因句）', async () => {
    const fake = createFakeProcessFactory({ exitSignal: 'SIGKILL', pid: 4242 });
    const probe: OomdKillEvidenceProbe = { collect: async () => unavailableEvidence() };
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      oomdKillEvidenceProbe: probe,
    });

    const events = await collect(
      transport.spawn('你好', {
        env: { [WORKER_CGROUP_PATH_ENV_VAR]: '/sys/fs/cgroup/app.slice/stratix-worker-task_x' },
      })
    );
    const message = (events[0] as { readonly message: string }).message;

    expect(message).toContain('读不到 oomd 证据');
    expect(message).not.toContain('被 systemd-oomd 以内存压力击杀');
  });
});

// ============================================================================
// ④ 口径不回退
// ============================================================================

describe('oomd 留证：口径不回退', () => {
  test('普通非 0 退出（exit=1）⇒ 既有失败原因逐字不变（不带 oomd 段）', async () => {
    const fake = createFakeProcessFactory({ stderr: ['boom'], exitCode: 1, pid: 4242 });
    const probe: OomdKillEvidenceProbe = { collect: async () => oomdKillEvidence() };
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      oomdKillEvidenceProbe: probe,
    });

    const events = await collect(
      transport.spawn('你好', {
        env: { [WORKER_CGROUP_PATH_ENV_VAR]: '/sys/fs/cgroup/app.slice/stratix-worker-task_x' },
      })
    );

    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.any(String) },
    ]);
  });

  test('exit=137 但这一轮没进限额组 ⇒ 没有 oomd 段（无从判「是不是这个组被杀」）', async () => {
    const fake = createFakeProcessFactory({ exitSignal: 'SIGKILL', pid: 4242 });
    const probe: OomdKillEvidenceProbe = { collect: async () => oomdKillEvidence() };
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      oomdKillEvidenceProbe: probe,
    });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;

    expect(message).not.toContain('oomd 结论：');
  });
});

// ============================================================================
// ① 补充：真机属性断言（真 cgroup 上真的写上了 user.oomd_omit）
// ============================================================================

describe('oomd 豁免：真机属性断言（Linux only）', () => {
  const linuxIt = process.platform === 'linux' ? it : it.skip;
  // 真 cgroup 用例：没有可写父组就**如实记成 skipped**，不留「早退却记 ✓」的假绿。
  const cgroupAvailability =
    process.platform === 'linux' ? detectCgroupLimitAvailability({ platform: 'linux' }) : null;
  const cgroupIt =
    cgroupAvailability !== null && cgroupAvailability.available && cgroupAvailability.parentPath !== null
      ? it
      : it.skip;

  linuxIt('真实扩展属性口 ⇒ 属性真的写上去、读得回来（不跳过的工具路径验证）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'stratix-xattr-'));
    try {
      const port = createSystemXattrPort();
      const setResult = port.set(dir, 'user.oomd_omit', '1');
      expect(setResult.ok).toBe(true);
      expect(port.get(dir, 'user.oomd_omit')).toBe('1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  cgroupIt('真 cgroup 目录上真的写上了 user.oomd_omit（读回确认）', () => {
    const availability = cgroupAvailability;
    if (availability === null || !availability.available || availability.parentPath === null) {
      // 兜底：探测结果在模块载入后变了 ⇒ 早退并如实说明（正常路径走不到）。
      console.warn('[oomd] 真机用例早退：本机无可用 cgroup 父组');
      return;
    }
    const handle = createWorkerCgroup({
      parentPath: availability.parentPath,
      name: `probe-oomd-${process.pid}-${Date.now()}`,
      memoryMaxBytes: 64 * 1024 * 1024,
      memoryHighBytes: 32 * 1024 * 1024,
    });
    expect(handle.ok).toBe(true);
    const mountPath = handle.mountPath as string;
    try {
      expect(handle.oomdExemption?.applied).toBe(true);
      // 读回：属性真的在**这个 cgroup 目录**上（systemd-oomd 就是这么认的）。
      const readBack = createSystemXattrPort().get(mountPath, 'user.oomd_omit');
      expect(readBack).toBe('1');
    } finally {
      cleanupWorkerCgroup(mountPath);
    }
  });
});

// ============================================================================
// 纯函数：路径换算 / 行解析 / 结论句
// ============================================================================

describe('oomd 取证：纯函数口径', () => {
  test('宿主绝对路径 ⇒ 统一层级路径（oomd 打印的那种形状）', () => {
    expect(
      toUnifiedCgroupPath('/sys/fs/cgroup/user.slice/user-1000.slice/app.slice/stratix-worker-task_x')
    ).toBe('/user.slice/user-1000.slice/app.slice/stratix-worker-task_x');
    expect(toUnifiedCgroupPath('/not-under-cgroup-root')).toBeNull();
  });

  test('两种措辞的击杀行都能取出 cgroup 路径', () => {
    expect(parseOomdKillLine(REAL_OOMD_KILL_LINE)).toBe(
      '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797807603173_21'
    );
    expect(
      parseOomdKillLine(
        "systemd-oomd[994]: Killing '/user.slice/app.slice/stratix-worker-x' due to memory pressure as 55.00% > 50.00%"
      )
    ).toBe('/user.slice/app.slice/stratix-worker-x');
    expect(parseOomdKillLine('systemd-oomd[994]: Considered 703 cgroups for killing')).toBeNull();
  });

  test('结论句：四种判定各有各的说法（不编造）', () => {
    expect(
      formatOomdKillConclusion({
        verdict: 'oomd-pressure-kill',
        conclusion: '',
        oomKillCount: 0,
        journalExcerpt: 'Marked … for killing due to memory pressure',
        notes: [],
      })
    ).toContain('被 systemd-oomd 以内存压力击杀');
    expect(
      formatOomdKillConclusion({
        verdict: 'kernel-oom-kill',
        conclusion: '',
        oomKillCount: 3,
        journalExcerpt: null,
        notes: [],
      })
    ).toContain('内核 OOM killer');
    expect(
      formatOomdKillConclusion({
        verdict: 'no-oom-kill',
        conclusion: '',
        oomKillCount: 0,
        journalExcerpt: null,
        notes: [],
      })
    ).toContain('未发现 oomd 击杀记录');
    expect(
      formatOomdKillConclusion({
        verdict: 'unavailable',
        conclusion: '',
        oomKillCount: null,
        journalExcerpt: null,
        notes: ['journalctl 不可用'],
      })
    ).toContain('读不到 oomd 证据');
  });
});
