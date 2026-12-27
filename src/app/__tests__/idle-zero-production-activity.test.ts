/**
 * 回归：**子进程活跃证据必须有「活动」**（@since task_1798130490415_29 · 事故 task_1798062788683_1）。
 *
 * ============ 事故形态（2026-12-24 实证）============
 *   openclaw 型 worker 从执行起 **36 分钟零输出事件、工作区零变更**；空闲看门狗每 240s 一拍，
 *   连续 8 拍「主进程仍活；活跃子进程 1；裁决 豁免顺延」，第 9 拍才判死 idle_timeout。
 *   ⇒ 「子进程还活着」被当成了「有人在干活」⇒ 卡死 worker 白占车道与 WIP 名额 36 分钟。
 *
 * ============ 本单的口径 ============
 *   豁免要**产出证据**：活跃子进程豁免必须叠加**子进程自身的活动证据** ——
 *   CPU 时间**较上次检查有增长**，或者此刻正在烧 CPU。
 *   光活着（挂在那里不动）不算活性证据 ⇒ 看门狗照旧按真静默判死（判死路径与契约零改动）。
 *
 * ============ 本文件钉住两条 ============
 *   ① **活着但不动的子进程不算活性证据**：跨拍 CPU 时间零增长 ⇒ 产出型计数为 0
 *      （⇒ 空闲看门狗的第一级探活判「死」⇒ 零产出 + 活子进程必判死）；
 *   ② **真在烧 CPU 的子进程照旧算活性证据**（真在干活的 worker 不误伤）。
 *
 * 手法：真 /proc（Linux）+ 真子进程 —— 夹具的假 /proc 没有 cmdline / CPU 字段，
 *   分级与活动证据都判不了（既有夹具口径：假 /proc 不产出分级字段）。
 */

import { spawn } from 'child_process';

import { createProcChildProcessActivityProbe } from '../services/cli-transport/proc-activity';

/** 等子进程真正起来（spawn 是异步的 —— 不等就可能还没进 /proc 表）。 */
function waitSpawned(child: {
  once(event: 'spawn' | 'error', cb: (...args: never[]) => void): unknown;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', (() => resolve()) as (...args: never[]) => void);
    child.once('error', ((error: Error) => {
      reject(error);
    }) as (...args: never[]) => void);
  });
}

/** 真睡一会儿（ms）—— 让子进程进入「启动完、然后不动」的状态。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// /proc 仅 Linux：真探测口在非 Linux 恒「探测不了」（null）。
const onLinux = process.platform === 'linux';

describe('子进程活跃证据：活着 ≠ 有活动（零产出账的前置条件，task_1798130490415_29）', () => {
  (onLinux ? test : test.skip)(
    '① 活着但不烧 CPU 的子进程：跨拍 CPU 零增长 ⇒ 不算活性证据（产出型计数 = 0）',
    async () => {
      const probe = createProcChildProcessActivityProbe();
      // node 起一个长定时器：启动时烧过 CPU，之后一直不动（命令名不在挂起型词表里
      // ⇒ 分类上是「产出型」⇒ 排除它的**只有活动证据**这一条）。
      const child = spawn('node', ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
      await waitSpawned(child);
      try {
        await delay(400); // 让它把启动 CPU 烧完，进入「挂着不动」状态
        const before = probe(process.pid);
        // 活着（activeChildren 数到它）但**没有活动证据** ⇒ 不算活性证据。
        expect(before?.activeChildren).toBeGreaterThanOrEqual(1);
        expect(before?.productiveChildren ?? 0).toBe(0);
        // 跨拍再拍一次：CPU 时间零增长 ⇒ 依然不算活性证据。
        await delay(300);
        const after = probe(process.pid);
        expect(after?.activeChildren).toBeGreaterThanOrEqual(1);
        expect(after?.productiveChildren ?? 0).toBe(0);
        // 真在动的证据位（忙树）也为 0 —— 子树里没人烧 CPU。
        expect(after?.busyDescendants ?? 0).toBe(0);
      } finally {
        child.kill('SIGKILL');
      }
    }
  );

  (onLinux ? test : test.skip)(
    '② 真在烧 CPU 的子进程照旧算活性证据（真在干活的 worker 不误伤）',
    async () => {
      const probe = createProcChildProcessActivityProbe();
      // `yes > /dev/null`：持续烧 CPU ⇒ 此刻正在烧 ⇒ 算活性证据。
      const child = spawn('sh', ['-c', 'exec yes > /dev/null'], { stdio: 'ignore' });
      await waitSpawned(child);
      try {
        await delay(120); // 给它烧上 CPU（CPU 时间刻度 10ms）
        const during = probe(process.pid);
        expect(during?.activeChildren).toBeGreaterThanOrEqual(1);
        expect(during?.productiveChildren ?? 0).toBeGreaterThanOrEqual(1);
      } finally {
        child.kill('SIGKILL');
      }
    }
  );
});
