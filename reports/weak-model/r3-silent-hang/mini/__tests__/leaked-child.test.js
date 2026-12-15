const { spawn } = require('child_process');
it('unref\'d child (control group)', async () => {
  const child = spawn('sleep', ['3600'], { stdio: 'inherit' });
  child.unref();
  expect(child.pid).toBeGreaterThan(0);
});
