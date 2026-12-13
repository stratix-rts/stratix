import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../../..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

async function run(command: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      cwd: root,
      env: { ...process.env, STRATIX_SKIP_FX_BAKE: '1' },
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    });
    return `${stdout}${stderr}`;
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `${command} ${args.join(' ')} failed\n${failure.message ?? ''}\n${failure.stdout ?? ''}${failure.stderr ?? ''}`,
    );
  }
}

describe('browser Node-module build gate', () => {
  it('vite build succeeds without externalizing the five regression files', async () => {
    await run(npm, ['run', 'build:task-engine']);
    const output = await run(npx, ['vite', 'build']);
    const targetedWarning = /externalized for browser.*(delivery-gate-service|workspace-lifecycle-ledger-node|pid-namespace-command|runtime-paths|node-process)/;
    const warnings = output.split(/\r?\n/).filter((line) => targetedWarning.test(line));

    expect(warnings).toEqual([]);
    expect(output).toMatch(/built in|✓ built/);
  }, 180_000);
});
