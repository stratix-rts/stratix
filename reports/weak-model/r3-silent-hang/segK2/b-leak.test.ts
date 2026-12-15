import { createNodeProcessFactory } from '../../../../src/app/services/cli-transport/node-process';
it('清理被跳过：spawn 之后不 killTree', async () => {
  const factory = createNodeProcessFactory();
  const handle = factory('sleep', ['3600'], { cwd: process.cwd() });
  expect(handle.pid).toBeGreaterThan(0);
});
