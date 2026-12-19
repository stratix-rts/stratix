/**
 * 单测：静默但**真在干活**（worker 子树里有烧 CPU 的后代）≠ 真静默（@since task_1797678972802_5）。
 *
 * 背景（真机实证：事故 task_1797667133850_3 —— 一条 528s 无输出的重命令 vs 600s 的 idle 窗口，
 *   余量只有 72s；那次真被杀的是 systemd-oomd，但 idle 这条路只差 72s 就会走完）：
 *   CLI 的真实工作形状是**三层** ——
 *     `CLI`（claude）→ `bash -c '…'`（Bash 工具的包装壳）→ `node …/tsc`（真在干活的那一层）。
 *   本机实测（/proc/<pid>/stat）：**包装壳的 CPU 时间恒为 0**（utime=0 / stime=0 —— 它只是在等子进程）
 *     ⇒ 被既有分级判成「挂起型」⇒ 不算活性证据；
 *     而真正在烧 CPU 的**孙进程根本不在「直接子进程」的考察范围里**
 *     ⇒ 「静默但真在干活」被当成「真静默」⇒ 空闲看门狗照杀。
 *
 * 本文件钉住三条：
 *   ① 探测口：`busyDescendants` 数到**任意深度**、CPU 时间**在增长**的后代（包装壳仍是挂起型）；
 *   ② runtime：静默 + 烧 CPU 的孙进程 ⇒ **第一个 idle 整窗不判死**（旧口径会当场判死）；
 *   ③ 从严不放宽：豁免封顶一个字没动 ⇒ 第 3 个整窗照样强收（`idle_timeout`）；
 *      且挂起型孙进程（`sleep` 一类，不烧 CPU）⇒ 增量恒 0 ⇒ 真静默照旧在第一个整窗判死。
 *
 * 夹具：**真进程**（真 /proc、真信号、真 CPU 时间）—— 不打桩（与 idle-activity-grading.test.ts 同纪律）。
 */

import { spawn } from 'child_process';

import { createClaudeAdapter } from '../adapters/claude';
import { createNodeProcessFactory } from '../node-process';
import { reapProcessTree } from '../proc-reaper';
import { createProcChildProcessActivityProbe } from '../proc-activity';
import { createCliTransport } from '../runtime';
import type { ProcessFactory, ProcessTreeSnapshot } from '../transport';
import { collect } from '../../../__tests__/helpers/fake-process';

/** /proc 仅 Linux：真探测口在非 Linux 交 null，相关断言只在 Linux 跑。 */
const onLinux = process.platform === 'linux';

/**
 * 读快照里的「正在烧 CPU 的后代」字段（`busyDescendants`）。
 * why 走本地投影而不是直接读字段：本文件要能在**基线代码**（该字段还不存在）上编译并跑出
 *   对照结果 —— 直接读字段会让基线对照变成「类型编译失败」，掩盖真实的行为差异。
 */
function busyOf(snapshot: ProcessTreeSnapshot | null): number {
  return (snapshot as { readonly busyDescendants?: number } | null)?.busyDescendants ?? 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等子进程真正起来（spawn 是异步的 —— 不等就可能 /proc 里还没这一条）。 */
function waitSpawned(child: {
  once(event: 'spawn' | 'error', cb: (...args: never[]) => void): unknown;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', ((error: Error) => reject(error)) as (...args: never[]) => void);
  });
}

/**
 * 事故形状的进程树（**三层**）：
 *   根（= CLI）→ 包装壳（`sh -c 'yes …; true'` —— 它只在等子进程，CPU 恒为 0）
 *              → `yes`（真在烧 CPU 的那一层 = 孙进程）
 *
 * why 包装壳的 cmdline 要带一个 `; true` 尾巴：单命令的 `sh -c 'yes …'` 会被 shell
 *   **exec 优化**掉（包装壳自己变成 `yes`）⇒ 就没有「包装壳 + 孙进程」两层了。
 * why 不用 `exec`：`exec` 同样会把包装壳替换掉。
 */
const BUSY_GRANDCHILD_TREE = 'sh -c "yes > /dev/null 2>/dev/null; true" & wait';

/**
 * 「3 分钟静默命令」的验收命令（真机验收用；默认不跑，见下面的环境变量闸门）。
 *
 * 形状照事故现场（task_1797667133850_3）：一条**重命令**跑在包装壳里，**全程零 stdout**
 * （输出重定向到 /dev/null）⇒ CLI 侧 3 分钟一个字不出 ⇒ idle 窗口到点时它「看着像挂死」。
 * 跑完打印一行 stream-json 的 result ⇒ CLI 正常收尾（**不被误杀**的判据）。
 *
 * why 用 `timeout 180 yes` 而不是裸 `yes`：跑完自己收尾 ⇒ 不留孤儿进程（一个核烧 3 分钟
 *   就够，别再留个后台烧 CPU 的）。
 * why `sleep 185` 比 `timeout 180` 长 5s：让重命令**先**结束，CLI 再收尾 ⇒ 无孤儿。
 */
const LONG_SILENCE_COMMAND =
  `sh -c 'timeout 180 yes > /dev/null 2>/dev/null; true' & sleep 185; ` +
  `printf '%s\\n' '${JSON.stringify({ type: 'result', is_error: false })}'`;

/** 3 分钟静默命令的时长（ms）—— 验收口径：静默期必须真的持续 3 分钟。 */
const LONG_SILENCE_MS = 180_000;

/**
 * 真机验收闸门：默认**不跑**（3 分钟会拖慢全量 jest）。
 * 跑法：`STRATIX_IDLE_SILENCE_3MIN=1 npx jest <本文件> -t "3 分钟静默命令" --maxWorkers=1`
 * （证据见 reports/ops/idle-vs-silent-cpu-20261219.md）
 */
const LONG_SILENCE_ENABLED = process.env.STRATIX_IDLE_SILENCE_3MIN === '1';

describe('proc-activity：正在烧 CPU 的后代（任意深度）算活性证据', () => {
  (onLinux ? test : test.skip)(
    '包装壳（CPU 恒 0）判挂起型，但烧 CPU 的孙进程被 busyDescendants 数到',
    async () => {
      const probe = createProcChildProcessActivityProbe();
      const cli = spawn('sh', ['-c', BUSY_GRANDCHILD_TREE], { stdio: 'ignore', detached: true });
      await waitSpawned(cli);
      try {
        await delay(400); // 让 `yes` 烧上 CPU（CPU 时间刻度 10ms）
        const snapshot = probe(cli.pid as number, { idleWindowMs: 1 });
        expect(snapshot?.rootAlive).toBe(true);
        // 既有分级：直接子进程（包装壳）**不算**产出型 —— 它 CPU 恒 0 ⇒ 判「挂起型」。
        expect(snapshot?.productiveChildren ?? 0).toBe(0);
        expect(snapshot?.suspendedChildren ?? 0).toBe(1);
        // 新增证据：孙进程在烧 CPU ⇒ 被数到。
        expect(busyOf(snapshot)).toBeGreaterThanOrEqual(1);
      } finally {
        // 收干净整棵树（`kill(pid)` 只杀根 ⇒ 孙进程会变孤儿继续烧 CPU）。
        await reapProcessTree(cli.pid as number);
        cli.kill('SIGKILL');
      }
    },
    30_000
  );

  (onLinux ? test : test.skip)(
    '挂起型后代（sleep，不烧 CPU）：busyDescendants 为 0（真静默照旧判死）',
    async () => {
      const probe = createProcChildProcessActivityProbe();
      const cli = spawn('sh', ['-c', 'sleep 30 & wait'], { stdio: 'ignore', detached: true });
      await waitSpawned(cli);
      try {
        await delay(400);
        const snapshot = probe(cli.pid as number, { idleWindowMs: 1 });
        expect(snapshot?.rootAlive).toBe(true);
        // `sleep` 命中挂起型词表 ⇒ 不算活性证据；它也不烧 CPU ⇒ 增量恒 0。
        expect(snapshot?.productiveChildren ?? 0).toBe(0);
        expect(busyOf(snapshot)).toBe(0);
      } finally {
        // 收干净整棵树（`kill(pid)` 只杀根 ⇒ 孙进程会变孤儿继续烧 CPU）。
        await reapProcessTree(cli.pid as number);
        cli.kill('SIGKILL');
      }
    },
    30_000
  );
});

describe('runtime：静默但子树里有活干 ⇒ 不按真静默判死（但封顶照旧强收）', () => {
  (onLinux ? test : test.skip)(
    '真工厂 + 真探测口：第一个 idle 整窗不杀（第 3 拍才强收）',
    async () => {
      const realFactory = createNodeProcessFactory();
      const factory: ProcessFactory = (_command, _args, options) =>
        realFactory('sh', ['-c', BUSY_GRANDCHILD_TREE], options);
      const transport = createCliTransport(createClaudeAdapter(), {
        factory,
        childProcessActivityProbe: createProcChildProcessActivityProbe(),
      });

      const startedAt = Date.now();
      const events = await collect(
        transport.spawn('静默 + 烧 CPU 的孙进程', {
          timeoutMs: 30_000,
          idleTimeoutMs: 1_000,
        })
      );
      const elapsed = Date.now() - startedAt;

      // ① 旧口径会在**第一个**整窗（≈1s）就判死（孙进程不在直接子进程的考察范围里）。
      //    新口径下第一个整窗看到「孙进程 CPU 在长」⇒ 豁免顺延 ⇒ 最早也要到第 3 拍才强收。
      expect(elapsed).toBeGreaterThanOrEqual(2_000);
      // ② 从严不放宽：豁免封顶（连豁 2 次）一个字没动 ⇒ 照样按 idle_timeout 收尸。
      expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    },
    60_000
  );

  (onLinux ? test : test.skip)(
    '回归：挂起型孙进程（sleep）⇒ 真静默照旧在第一个整窗判死',
    async () => {
      const realFactory = createNodeProcessFactory();
      const factory: ProcessFactory = (_command, _args, options) =>
        realFactory('sh', ['-c', 'sleep 30 & wait'], options);
      const transport = createCliTransport(createClaudeAdapter(), {
        factory,
        childProcessActivityProbe: createProcChildProcessActivityProbe(),
      });

      const startedAt = Date.now();
      const events = await collect(
        transport.spawn('静默 + 挂起型孙进程', {
          timeoutMs: 30_000,
          idleTimeoutMs: 1_000,
        })
      );

      expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
      // 挂起型不烧 CPU ⇒ 增量恒 0 ⇒ 没有新证据 ⇒ **第一个整窗**就判死（旧口径不变）。
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    },
    60_000
  );
});

describe('真机验收：一条含 3 分钟静默命令的任务不再被误杀', () => {
  (onLinux && LONG_SILENCE_ENABLED ? test : test.skip)(
    '静默 180s 的重命令：idle 窗口 120s 落在静默期中间 ⇒ 任务正常收尾（不被 idle 判死）',
    async () => {
      const realFactory = createNodeProcessFactory();
      const factory: ProcessFactory = (_command, _args, options) =>
        realFactory('sh', ['-c', LONG_SILENCE_COMMAND], options);
      const transport = createCliTransport(createClaudeAdapter(), {
        factory,
        childProcessActivityProbe: createProcChildProcessActivityProbe(),
      });

      const startedAt = Date.now();
      const events = await collect(
        transport.spawn('3 分钟静默命令', {
          timeoutMs: 300_000,
          idleTimeoutMs: 120_000, // 窗口比命令短 ⇒ idle 到点**落在**静默期中间
        })
      );
      const elapsed = Date.now() - startedAt;

      // ① 没有失败事件（旧口径会在第 120s 判 idle_timeout）。
      expect(events.some((event) => event.type === 'error')).toBe(false);
      // ② 正常收尾（exit 0）。
      expect(events.find((event) => event.type === 'done')).toMatchObject({
        type: 'done',
        exitCode: 0,
      });
      // ③ 静默期真的持续了 3 分钟（口径钉死：不许把命令缩短来「通过」）。
      expect(elapsed).toBeGreaterThanOrEqual(LONG_SILENCE_MS);
    },
    300_000
  );
});
