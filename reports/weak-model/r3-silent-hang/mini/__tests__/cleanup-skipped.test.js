const { spawn } = require('child_process');
const fs = require('fs');
it('spawns a child, then cleanup is skipped because a write fails', async () => {
  // 模拟 EDQUOT 打断清理：子进程已经起来，随后写文件失败 ⇒ 清理（杀子进程）被跳过
  const child = spawn('sleep', ['3600'], { stdio: 'inherit' });
  fs.writeFileSync('/proc/1/definitely-not-writable', 'x'); // 必失败 ⇒ 后续清理不执行
  expect(child.pid).toBeGreaterThan(0);
});
