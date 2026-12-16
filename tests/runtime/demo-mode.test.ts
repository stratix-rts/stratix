import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeProcessFactory, createTransportFor } from '../../src/app/services/cli-transport';

describe('demo process guard', () => {
  const originalDemo = process.env.STRATIX_DEMO;
  const originalCli = process.env.STRATIX_DEMO_CLI;

  afterEach(() => {
    if (originalDemo === undefined) delete process.env.STRATIX_DEMO;
    else process.env.STRATIX_DEMO = originalDemo;
    if (originalCli === undefined) delete process.env.STRATIX_DEMO_CLI;
    else process.env.STRATIX_DEMO_CLI = originalCli;
  });

  it('rejects every real CLI except the explicitly configured offline Claude substitute', () => {
    process.env.STRATIX_DEMO = '1';
    process.env.STRATIX_DEMO_CLI = '/tmp/stratix-offline-claude';
    const factory = createNodeProcessFactory();
    expect(() => factory('codex', [], {})).toThrow('演示模式只允许内置离线 CLI');
    expect(() => factory('npx', [], {})).toThrow('演示模式只允许内置离线 CLI');
  });

  it('fails closed if demo mode has no substitute configured', () => {
    process.env.STRATIX_DEMO = '1';
    delete process.env.STRATIX_DEMO_CLI;
    expect(() => createNodeProcessFactory()('claude', [], {})).toThrow('缺少 STRATIX_DEMO_CLI');
  });

  (process.platform === 'win32' ? it.skip : it)('runs the real transport through the offline CLI substitute', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-demo-test-'));
    const executable = path.join(directory, 'claude');
    // 夹具路径从**本文件位置**推（不取 process.cwd()）—— @since task_1797381429050_17 · cwd-fallback：
    //   从中性目录跑 jest 时，cwd 相对路径会指向不存在的地方 ⇒ 假红。
    fs.copyFileSync(path.resolve(__dirname, '..', '..', 'e2e-tests/demo-flow/fake-claude.mjs'), executable);
    fs.chmodSync(executable, 0o755);
    process.env.STRATIX_DEMO = '1';
    process.env.STRATIX_DEMO_CLI = executable;
    try {
      const transport = createTransportFor('claude-code');
      const events = [];
      for await (const event of transport.spawn('offline smoke', { timeoutMs: 3000 })) events.push(event);
      expect(events.some((event) => event.type === 'message' && event.text?.includes('offline smoke'))).toBe(true);
      expect(events[events.length - 1]).toMatchObject({ type: 'done' });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
