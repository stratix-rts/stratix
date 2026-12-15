/**
 * 决定性实验：仓库**生产传输层**（src/app/services/cli-transport/node-process.ts）
 * 在「调用方中途抛错 ⇒ 没走到 killTree」的窗口里，会不会留下一个
 * libuv 里 active+referenced 的 process 句柄（= 事件循环永远排不空 = jest 挂死）。
 */
import { createNodeProcessFactory } from '../../../../src/app/services/cli-transport/node-process';

function childHandles(): Array<{ pid?: number; active?: boolean }> {
  const handles = (process as unknown as {
    _getActiveHandles?: () => Array<{ constructor?: { name?: string }; pid?: number }>;
  })._getActiveHandles?.() ?? [];
  return handles
    .filter((h) => h?.constructor?.name === 'ChildProcess')
    .map((h) => ({ pid: h.pid }));
}

describe('生产传输层的子进程句柄生命周期', () => {
  it('正常收尾：killTree 之后子进程句柄应消失', async () => {
    const factory = createNodeProcessFactory();
    const handle = factory('sleep', ['3600'], { cwd: process.cwd() });
    // eslint-disable-next-line no-console
    console.log('BEFORE_KILL=' + JSON.stringify(childHandles()));
    handle.killTree('SIGKILL');
    await new Promise((r) => setTimeout(r, 500));
    // eslint-disable-next-line no-console
    console.log('AFTER_KILL=' + JSON.stringify(childHandles()));
    expect(true).toBe(true);
  });

  it('泄漏路径：清理被跳过（模拟 EDQUOT 打断），子进程句柄留在场', async () => {
    const factory = createNodeProcessFactory();
    const handle = factory('sleep', ['3600'], { cwd: process.cwd() });
    // eslint-disable-next-line no-console
    console.log('LEAK_NO_KILL=' + JSON.stringify(childHandles()));
    expect(handle.pid).toBeGreaterThan(0);
  });
});
