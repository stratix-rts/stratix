/**
 * 文件职责：service worker 默认 PID namespace 隔离（task_244_02）的**真机 bwrap 集成测** ——
 *   证明隔离真的建立了，而不是「命令能跑通」就算数（未隔离时 CLI 一样能跑）。
 * 输入：真 bwrap（Linux）；实验对象**只有本测试自己创建的 throwaway sleep**。
 * 输出：jest 断言（无 bwrap 时整块 skip —— 纯合同单测另有一份，永远跑）。
 * 禁止事项：
 *   1. 引用或 signal Gateway / OpenClaw / 既有 worker 的 PID —— 只碰本测试自己拉起的进程；
 *   2. 用真 CLI（claude / codex …）做实验 —— 只用 sleep；
 *   3. 留残留 —— 收尾必须零残留（内外两个标记都扫干净）。
 */

import { spawn, spawnSync } from 'child_process';
import fs from 'fs';

import { createNodeProcessFactory } from '../services/cli-transport/node-process';

// ============================================================================
// 前置条件（本机没有 bwrap 就整块 skip —— 纯合同单测不受影响）
// ============================================================================

const hasBwrap = (): boolean => {
  if (process.platform !== 'linux') return false;
  if (!fs.existsSync('/bin/bash')) return false;
  try {
    return spawnSync('bwrap', ['--version']).status === 0;
  } catch {
    return false;
  }
};

const describeIfBwrap = hasBwrap() ? describe : describe.skip;

/** 唯一的 throwaway 标记（前后缀带任务号 ⇒ 不会撞上别人的进程）。 */
const OUTER_MARKER = 'stratix-t24402-outside';
const INNER_MARKER = 'stratix-t24402-inside';

// ============================================================================
// 夹具
// ============================================================================

/** 按 argv[0] 找宿主视角的 pid（ns 内 pid 不可见，只能靠 argv 标记认人）。 */
function pidsByArgv0(marker: string): number[] {
  const found: number[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf-8');
    } catch {
      continue; // 进程刚好退出
    }
    const parts = raw.split('\0').filter((part) => part.length > 0);
    if (parts[0] === marker) found.push(Number(entry));
  }
  return found;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 拉一个 throwaway sleep（argv[0] 改成唯一标记，便于事后认人与清账）。 */
function spawnMarkedSleep(marker: string, seconds: number): number {
  const child = spawn('/bin/bash', ['-c', `exec -a ${marker} sleep ${seconds}`], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  if (typeof child.pid !== 'number') throw new Error('拉不起 throwaway sleep');
  return child.pid;
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ============================================================================
// 用例
// ============================================================================

describeIfBwrap('PID namespace 隔离（真机 bwrap · throwaway sleep）', () => {
  const factory = createNodeProcessFactory({ pidNamespace: true });

  it('外部 sleep 在 ns 内不可见（kill -0 失败）', async () => {
    const outerPid = spawnMarkedSleep(OUTER_MARKER, 300);
    try {
      await waitFor(() => pidsByArgv0(OUTER_MARKER).length === 1, '外部 sleep 起来了');

      // ns 内对宿主 pid 做 kill -0 ⇒ 看不见 ⇒ 失败（ESRCH，不是 EPERM）。
      const killProbe = factory('/bin/sh', ['-c', `kill -0 ${outerPid}`], {});
      expect(await killProbe.exit).not.toBe(0);

      // ns 内 /proc 也翻不到这个 pid。
      const procProbe = factory('/bin/sh', ['-c', `test -d /proc/${outerPid}`], {});
      expect(await procProbe.exit).not.toBe(0);
    } finally {
      try {
        process.kill(outerPid, 'SIGKILL');
      } catch {
        /* 已经没了 */
      }
      await waitFor(() => pidsByArgv0(OUTER_MARKER).length === 0, '外部 sleep 清理干净');
    }
  });

  it('ns 内的 sleep 由 killTree 的进程组信号回收，ns 外的 sleep 毫发无损', async () => {
    const outerPid = spawnMarkedSleep(OUTER_MARKER, 300);
    try {
      await waitFor(() => pidsByArgv0(OUTER_MARKER).length === 1, '外部 sleep 起来了');

      const handle = factory('/bin/bash', ['-c', `exec -a ${INNER_MARKER} sleep 300`], {});
      await waitFor(() => pidsByArgv0(INNER_MARKER).length === 1, 'ns 内 sleep 起来了');
      expect(pidsByArgv0(INNER_MARKER)).toHaveLength(1);
      expect(isAlive(outerPid)).toBe(true);

      handle.killTree('SIGTERM');

      await waitFor(() => pidsByArgv0(INNER_MARKER).length === 0, 'ns 内 sleep 被回收');
      expect(isAlive(outerPid)).toBe(true);
    } finally {
      try {
        process.kill(outerPid, 'SIGKILL');
      } catch {
        /* 已经没了 */
      }
      await waitFor(() => pidsByArgv0(OUTER_MARKER).length === 0, '外部 sleep 清理干净');
    }
  });

  it('收尾零残留（内外两个标记都扫干净）', async () => {
    expect(pidsByArgv0(INNER_MARKER)).toHaveLength(0);
    expect(pidsByArgv0(OUTER_MARKER)).toHaveLength(0);
  });
});
