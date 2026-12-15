/**
 * 判别实验：子进程自己卡在 node 23 的 mkdirSync 无限循环里（不是"清理被跳过"），
 * 会不会在父侧表现成同一个形态：libuv process 句柄 active+referenced ⇒ jest 永不退出。
 */
import { spawn } from 'child_process';
it('子进程卡在 node 23 的 recursive mkdir 上（/proc/1/nope）', async () => {
  const child = spawn(process.execPath, ['-e', "require('fs').mkdirSync('/proc/1/nope',{recursive:true})"], {
    stdio: 'ignore',
  });
  expect(child.pid).toBeGreaterThan(0);
  // 不 kill、不等它退出：模拟"子进程自己卡死"
  await new Promise((r) => setTimeout(r, 1500));
});
