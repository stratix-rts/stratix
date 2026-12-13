import { execFileSync } from 'child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeProcessFactory } from '../services/cli-transport/node-process';
import { createCliTransport } from '../services/cli-transport/runtime';
import type { CliAdapter } from '../services/cli-transport/transport';
import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import {
  resolveTaskExecutionEnv,
  TASK_EXECUTION_ENV_BLOCKED_KEYS,
  type TaskExecutionEnvironment,
} from '../services/task-execution-environment';

const temps: string[] = [];
const dangerousKeys = [
  'STRATIX_DATA_DIR',
  'DATA_DIR',
  'STRATIX_LOG_DIR',
  'PORT',
  'WS_PORT',
  'STRATIX_CLI_ENV',
] as const;

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

async function withHostEnv(
  values: Readonly<Record<string, string>>,
  run: () => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function makeHostDirectories(): Promise<{
  readonly shared: string;
  readonly legacy: string;
  readonly logs: string;
  readonly sentinel: string;
}> {
  const shared = await temp('stratix-task-197-host-shared-');
  const legacy = await temp('stratix-task-197-host-legacy-');
  const logs = await temp('stratix-task-197-host-logs-');
  for (const directory of [shared, legacy, logs]) {
    await writeFile(path.join(directory, 'sentinel.txt'), `host:${directory}\n`, 'utf8');
  }
  return { shared, legacy, logs, sentinel: 'sentinel.txt' };
}

async function expectHostSentinelsUnchanged(host: {
  readonly shared: string;
  readonly legacy: string;
  readonly logs: string;
}, before: Readonly<Record<string, { readonly content: string; readonly mtimeMs: number }>>): Promise<void> {
  for (const directory of [host.shared, host.legacy, host.logs]) {
    const sentinel = path.join(directory, 'sentinel.txt');
    await expect(readFile(sentinel, 'utf8')).resolves.toBe(before[directory]?.content);
    expect((await stat(sentinel)).mtimeMs).toBe(before[directory]?.mtimeMs);
    await expect(readdir(directory)).resolves.toEqual(['sentinel.txt']);
  }
}

async function snapshotHostSentinels(host: {
  readonly shared: string;
  readonly legacy: string;
  readonly logs: string;
}): Promise<Record<string, { content: string; mtimeMs: number }>> {
  const result: Record<string, { content: string; mtimeMs: number }> = {};
  for (const directory of [host.shared, host.legacy, host.logs]) {
    const sentinel = path.join(directory, 'sentinel.txt');
    result[directory] = {
      content: await readFile(sentinel, 'utf8'),
      mtimeMs: (await stat(sentinel)).mtimeMs,
    };
  }
  return result;
}

function hostEnv(host: { readonly shared: string; readonly legacy: string; readonly logs: string }): Record<string, string> {
  return {
    STRATIX_DATA_DIR: host.shared,
    DATA_DIR: host.legacy,
    STRATIX_LOG_DIR: host.logs,
    PORT: '48101',
    WS_PORT: '48102',
    STRATIX_CLI_ENV: JSON.stringify({
      STRATIX_DATA_DIR: host.shared,
      DATA_DIR: host.legacy,
      STRATIX_LOG_DIR: host.logs,
      PORT: '48101',
      WS_PORT: '48102',
      JSON_CREDENTIAL: 'json-preserved',
    }),
  };
}

function nodeCommand(program: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(program)}`;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('最终合并环境清除宿主/反注入危险键，并保留 PATH/HOME/凭据与代理', () => {
  const environment = { dataDir: '/task/data', logDir: '/task/logs' };
  const env = resolveTaskExecutionEnv({
    PATH: '/task/bin',
    HOME: '/home/task',
    API_TOKEN: 'credential',
    https_proxy: 'http://proxy:7890',
    HTTPS_PROXY: 'http://upper-proxy:7890',
    STRATIX_DATA_DIR: '/host/shared',
    DATA_DIR: '/host/legacy',
    STRATIX_LOG_DIR: '/host/logs',
    PORT: '8000',
    WS_PORT: '8001',
    STRATIX_CLI_ENV: '{"DATA_DIR":"/host/reinjected"}',
  }, environment);

  expect(env).toMatchObject({
    PATH: '/task/bin', HOME: '/home/task', API_TOKEN: 'credential',
    https_proxy: 'http://proxy:7890', HTTPS_PROXY: 'http://upper-proxy:7890',
    STRATIX_DATA_DIR: '/task/data', DATA_DIR: '/task/data', STRATIX_LOG_DIR: '/task/logs',
  });
  for (const key of dangerousKeys) {
    expect(TASK_EXECUTION_ENV_BLOCKED_KEYS).toContain(key);
  }
  expect(env.PORT).toBeUndefined();
  expect(env.WS_PORT).toBeUndefined();
  expect(env.STRATIX_CLI_ENV).toBeUndefined();
  const withoutTaskDirs = resolveTaskExecutionEnv({ DATA_DIR: '/host/legacy', PATH: '/bin' });
  expect(withoutTaskDirs).toEqual({ PATH: '/bin' });
});

test('真实 worker 经 CLI JSON 与 adapter prepare 反注入后仍只写任务目录，宿主 sentinel 不变', async () => {
  const host = await makeHostDirectories();
  const before = await snapshotHostSentinels(host);
  const root = await temp('stratix-task-197-worker-');
  const executionEnvironment: TaskExecutionEnvironment = {
    dataDir: path.join(root, 'execution', 'data'),
    logDir: path.join(root, 'execution', 'logs'),
  };
  await Promise.all([
    mkdir(executionEnvironment.dataDir!, { recursive: true }),
    mkdir(executionEnvironment.logDir!, { recursive: true }),
  ]);
  const program = [
    "const fs = require('fs')",
    "fs.appendFileSync(require('path').join(process.env.STRATIX_DATA_DIR, 'sentinel.txt'), 'worker-shared\\n')",
    "fs.appendFileSync(require('path').join(process.env.DATA_DIR, 'sentinel.txt'), 'worker-legacy\\n')",
    "fs.appendFileSync(require('path').join(process.env.STRATIX_LOG_DIR, 'sentinel.txt'), 'worker-log\\n')",
    "console.log(JSON.stringify({data:process.env.STRATIX_DATA_DIR,legacy:process.env.DATA_DIR,logs:process.env.STRATIX_LOG_DIR,port:process.env.PORT,wsPort:process.env.WS_PORT,jsonCredential:process.env.JSON_CREDENTIAL,adapterCredential:process.env.ADAPTER_CREDENTIAL,path:process.env.PATH,home:process.env.HOME,proxy:process.env.https_proxy}))",
  ].join(';');
  const adapter: CliAdapter = {
    kind: 'kimi',
    binary: process.execPath,
    outputMode: 'text',
    buildArgs: () => ['-e', program],
    parseLine: () => [],
    prepare: async (options) => ({
      ...options,
      env: {
        ...(options.env ?? {}),
        STRATIX_DATA_DIR: host.shared,
        DATA_DIR: host.legacy,
        STRATIX_LOG_DIR: host.logs,
        PORT: '48101',
        WS_PORT: '48102',
        STRATIX_CLI_ENV: JSON.stringify({ DATA_DIR: host.legacy }),
        ADAPTER_CREDENTIAL: 'adapter-preserved',
      },
    }),
  };

  await withHostEnv({ ...hostEnv(host), https_proxy: 'http://proxy:7890' }, async () => {
    const transport = createCliTransport(adapter, { factory: createNodeProcessFactory() });
    let observed: Record<string, string | undefined> | null = null;
    for await (const event of transport.spawn('worker', { executionEnvironment })) {
      if (event.type === 'message') observed = JSON.parse(event.text) as Record<string, string | undefined>;
      if (event.type === 'error') throw new Error(event.message);
    }
    expect(observed).toMatchObject({
      data: executionEnvironment.dataDir,
      legacy: executionEnvironment.dataDir,
      logs: executionEnvironment.logDir,
      jsonCredential: 'json-preserved',
      adapterCredential: 'adapter-preserved',
      path: process.env.PATH,
      home: process.env.HOME,
      proxy: 'http://proxy:7890',
    });
    expect(observed?.port).toBeUndefined();
    expect(observed?.wsPort).toBeUndefined();
  });

  await expectHostSentinelsUnchanged(host, before);
  await expect(readFile(path.join(executionEnvironment.dataDir!, 'sentinel.txt'), 'utf8'))
    .resolves.toBe('worker-shared\nworker-legacy\n');
  await expect(readFile(path.join(executionEnvironment.logDir!, 'sentinel.txt'), 'utf8'))
    .resolves.toBe('worker-log\n');
});

test('每条真实 G2 verification 都使用任务环境，宿主三个目录的 sentinel 内容与 mtime 不变', async () => {
  const host = await makeHostDirectories();
  const before = await snapshotHostSentinels(host);
  const repo = await temp('stratix-task-197-g2-repo-');
  execFileSync('git', ['init'], { cwd: repo, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'task197@example.invalid'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Task 197'], { cwd: repo });
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'tracked.txt'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'base'], { cwd: repo, stdio: 'pipe' });
  const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const root = await temp('stratix-task-197-g2-execution-');
  const executionEnvironment = {
    dataDir: path.join(root, 'data'),
    logDir: path.join(root, 'logs'),
  };
  await Promise.all([
    mkdir(executionEnvironment.dataDir, { recursive: true }),
    mkdir(executionEnvironment.logDir, { recursive: true }),
  ]);
  const commandFor = (index: number): string => nodeCommand([
    "const fs = require('fs')",
    "const path = require('path')",
    `fs.appendFileSync(path.join(process.env.STRATIX_DATA_DIR, 'sentinel.txt'), 'g2-${index}-shared\\n')`,
    `fs.appendFileSync(path.join(process.env.DATA_DIR, 'sentinel.txt'), 'g2-${index}-legacy\\n')`,
    `fs.appendFileSync(path.join(process.env.STRATIX_LOG_DIR, 'sentinel.txt'), 'g2-${index}-log\\n')`,
    "console.log(JSON.stringify({data:process.env.STRATIX_DATA_DIR,legacy:process.env.DATA_DIR,logs:process.env.STRATIX_LOG_DIR,port:process.env.PORT,wsPort:process.env.WS_PORT,cliEnv:process.env.STRATIX_CLI_ENV}))",
  ].join(';'));

  await withHostEnv(hostEnv(host), async () => {
    const review = await createNodeTaskDeliveryReviewer()({
      taskId: 'task_197_g2',
      cwd: repo,
      baseCommit,
      contract: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: [commandFor(1), commandFor(2), commandFor(3)],
      },
      auditPath: path.join(root, 'delivery.json'),
      executionEnvironment,
    });
    expect(review.status).toBe('passed');
    const contractVerification = review.audit.verification.filter((record) => {
      const kind = (record as { kind?: string }).kind;
      return kind === undefined || kind === 'contract';
    });
    expect(contractVerification).toHaveLength(3);
    for (const record of contractVerification) {
      expect(record.exitCode).toBe(0);
      const observed = JSON.parse(record.stdout) as Record<string, string | undefined>;
      expect(observed).toMatchObject({
        data: executionEnvironment.dataDir,
        legacy: executionEnvironment.dataDir,
        logs: executionEnvironment.logDir,
      });
      expect(observed.port).toBeUndefined();
      expect(observed.wsPort).toBeUndefined();
      expect(observed.cliEnv).toBeUndefined();
    }
    expect(review.audit.verification.filter(
      (record) => (record as { kind?: string }).kind === 'builtin-whitespace',
    )).toEqual([
      expect.objectContaining({ kind: 'builtin-whitespace', locations: expect.any(Array) }),
    ]);
  });

  await expectHostSentinelsUnchanged(host, before);
  await expect(readFile(path.join(executionEnvironment.dataDir, 'sentinel.txt'), 'utf8')).resolves.toBe(
    'g2-1-shared\ng2-1-legacy\ng2-2-shared\ng2-2-legacy\ng2-3-shared\ng2-3-legacy\n'
  );
  await expect(readFile(path.join(executionEnvironment.logDir, 'sentinel.txt'), 'utf8')).resolves.toBe(
    'g2-1-log\ng2-2-log\ng2-3-log\n'
  );
});
