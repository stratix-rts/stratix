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
 * 本文件钉住三条（@since task_1797730757148_54 · R3 旧钉子契约迁移）：
 *   ① 探测口：`busyDescendants` 数到**任意深度**、CPU 时间**在增长**的后代（包装壳仍是挂起型）；
 *   ② runtime：静默 + 烧 CPU 的孙进程 ⇒ **第一个 idle 整窗不判死**（旧口径会当场判死）；
 *      且 productive 忙树期间**持续顺延**（忙树顺延越过连豁/顺延封顶）⇒ 一路忙到
 *      spawn 的 timeoutMs 墙钟兜底收尸（终态 `error{code:'timeout'}` —— 判死只推迟、不取消）；
 *   ③ 对照从严：忙树中途停止 productive ⇒ 下一拍恢复既有 idle 裁决（`idle_timeout` 收尸
 *      ——「顺延」不是永生豁免）；挂起型孙进程（`sleep` 一类，不烧 CPU）⇒ 增量恒 0 ⇒
 *      真静默照旧在第一个整窗判死。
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
/**
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 适配器上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这两条真机用例钉的是**忙树顺延**
 *   （子树在烧 CPU ⇒ 顺延），所以夹具必须先产出一行，让硬顶不生效、忙树语义**逐字不变**地跑。
 */
const ASSISTANT_LINE_JSON = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

const BUSY_GRANDCHILD_TREE = `printf '%s\\n' '${ASSISTANT_LINE_JSON}'; sh -c "yes > /dev/null 2>/dev/null; true" & wait`;

/**
 * 「忙树中途停止 productive」的对照树（真进程，非打桩）：
 *   前段与事故同形（`yes` 烧 CPU 的孙树）；2.5s 后 `kill $busy` 把忙孙收掉 ——
 *   树里从此**没人烧 CPU**（当拍 busyDescendants=0），但包装壳继续 `sleep 30` 续命
 *   （根活着、名下只剩挂起型）⇒ 下一拍由看门狗在「根活着 + busy=0」上裁决。
 * why 忙孙死后包装壳必须活着：整树若随忙孙一起退出，`done` 会抢在下一拍之前收尾，
 *   就测不到「恢复 idle 裁决」这条路径了（首轮实证：`& wait` 形状收到的是 done）。
 * why 用 `sleep 2.5`（小数）：让「停」落在第 2 与第 3 个 idle 拍之间（idle 窗 1s）⇒
 *   第 1/2 拍看到忙树（豁免顺延），第 3 拍起 busy=0 ⇒ 既有封顶裁决恢复 ⇒ `idle_timeout`。
 * why 用 `$!` 记 pid 而不是 `kill %1`：/bin/sh（dash 系）的 kill 内建不吃作业记号。
 * why `kill` 带 `2>/dev/null`：若忙孙已被收尸竞态收掉，kill 的报错不许污染 stdout。
 * why 内层命令必须**单引号**：双引号会被外层 sh **先**展开 `$!`/`$busy`（外层此刻
 *   还没有任何后台作业 ⇒ 展开成空 ⇒ 内层 `kill` 拿到空参数 ⇒ 忙孙永远杀不掉，
 *   busy 恒 1 一路顺延到墙钟 —— 首轮实证，探针时间线抓的现行）。
 */
const BUSY_TREE_STOP_MIDWAY_TREE =
  `printf '%s\\n' '${ASSISTANT_LINE_JSON}'; ` +
  "sh -c 'yes > /dev/null 2>/dev/null & busy=$!; sleep 2.5; kill $busy 2>/dev/null; sleep 30'";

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

describe('runtime：静默但子树里有活干 ⇒ 忙树顺延 + 墙钟兜底（新契约，task_1797730757148_54）', () => {
  (onLinux ? test : test.skip)(
    '真工厂 + 真探测口：第一个 idle 整窗不判死；一路忙到墙钟 ⇒ timeout 收尸',
    async () => {
      const realFactory = createNodeProcessFactory();
      const factory: ProcessFactory = (_command, _args, options) =>
        realFactory('sh', ['-c', BUSY_GRANDCHILD_TREE], options);
      const transport = createCliTransport(createClaudeAdapter(), {
        factory,
        childProcessActivityProbe: createProcChildProcessActivityProbe(),
      });

      const timeoutMs = 30_000;
      const startedAt = Date.now();
      const events = await collect(
        transport.spawn('静默 + 烧 CPU 的孙进程', {
          timeoutMs,
          idleTimeoutMs: 1_000,
        })
      );
      const elapsed = Date.now() - startedAt;

      // ① 旧口径会在**第一个**整窗（≈1s）就判死（孙进程不在直接子进程的考察范围里）。
      //    新契约：第一个整窗看到「孙进程 CPU 在长」⇒ 探活判活 / 忙树顺延 ⇒ 不被整窗判死
      //    （下界照旧钉住「不是第一拍死的」）。
      expect(elapsed).toBeGreaterThanOrEqual(2_000);
      // ② 一路忙到墙钟：productive 忙树期间持续顺延（每拍重新采样，busy>0 就再顺延一拍）
      //    ⇒ elapsed 接近 timeoutMs。下界取 0.8×timeoutMs，理由：
      //      - 排除面：第一个 idle 整窗（≈1s）+ 全部豁免/顺延封顶的顺延（≈2s）以及任何
      //        「顺延计数残留导致提前收尸」的回归形态都远低于 24s，下界能全部抓住；
      //      - 上余量：墙钟到点后 terminate → killTree → 有界 KILL 兜底 → exit 排干与
      //        死亡取证都计入 elapsed，严格 ≥ timeoutMs 会被收尾抖动打红 ⇒ 留 20% 余量，
      //        「接近 timeoutMs」的断言语义不变。
      expect(elapsed).toBeGreaterThanOrEqual(timeoutMs * 0.8);
      // ③ 新契约终态：忙树期间持续顺延，timeoutMs 墙钟兜底收尸（code=timeout），
      //    不是旧契约的 idle_timeout —— 判死只推迟、不取消。
      //    （终局事件在那条 assistant 产出事件**之后** —— 产出计数正是它顶掉零输出硬顶的原因。）
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
    },
    60_000
  );

  (onLinux ? test : test.skip)(
    '对照钉：忙树中途停止 productive ⇒ 下一拍恢复 idle 裁决（idle_timeout 收尸，非永生豁免）',
    async () => {
      const realFactory = createNodeProcessFactory();
      const factory: ProcessFactory = (_command, _args, options) =>
        realFactory('sh', ['-c', BUSY_TREE_STOP_MIDWAY_TREE], options);
      const transport = createCliTransport(createClaudeAdapter(), {
        factory,
        childProcessActivityProbe: createProcChildProcessActivityProbe(),
      });

      const timeoutMs = 30_000;
      const startedAt = Date.now();
      const events = await collect(
        transport.spawn('忙树中途停了', {
          timeoutMs,
          idleTimeoutMs: 1_000,
        })
      );
      const elapsed = Date.now() - startedAt;

      // 忙树活着的前段：不被第一个 idle 整窗判死（第 1 拍起看到孙进程在烧 CPU ⇒ 顺延）。
      expect(elapsed).toBeGreaterThanOrEqual(2_000);
      // 忙树停了 ⇒ 当拍快照 busy=0 ⇒ 下一拍恢复既有 idle 裁决（封顶到顶 ⇒ idle_timeout）。
      // 墙钟（30s）远未到 ⇒ 死因归看门狗不归墙钟；上界钉住「没有一路顺延到 timeoutMs」
      // —— 防「顺延」被误读成永生豁免（真走到那，终态 code 必是 timeout，这里双保险）。
      // 余量 2s = 墙钟到点后的有界收尾链（KILL 兜底 2s + exit 排干 250ms + 取证开销）。
      expect(elapsed).toBeLessThan(timeoutMs + 2_000);
      // 终局事件在那条 assistant 产出事件之后（见上）。
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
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
