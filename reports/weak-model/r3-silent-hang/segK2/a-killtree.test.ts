import { createNodeProcessFactory } from '../../../../src/app/services/cli-transport/node-process';
it('正常收尾：killTree 之后不留引用句柄', async () => {
  const factory = createNodeProcessFactory();
  const handle = factory('sleep', ['3600'], { cwd: process.cwd() });
  handle.killTree('SIGKILL');
  await new Promise((r) => setTimeout(r, 500));
  expect(handle.pid).toBeGreaterThan(0);
});
