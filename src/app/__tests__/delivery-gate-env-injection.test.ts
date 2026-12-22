import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import {
  CONTRACT_COMMAND_TASK_ID_ENV_VAR,
  createNodeTaskDeliveryReviewer,
  withContractCommandEnv,
} from '../services/task-delivery-node';
import { resolveTaskExecutionEnv } from '../services/task-execution-environment';

/**
 * 守卫：**契约验收命令环境注入 STRATIX_TASK_ID**（m18 SPEC · task_1797895777786_15）。
 *
 * 事故形状（真机 2026-12-22，task_1797894311128_5）：两份交付文件都已落 WIP 提交，
 * 但验收命令 `test -f reports/weak-model/$STRATIX_TASK_ID.md && …` 判 exit=1 ——
 * 契约验收命令的执行环境里没有 `STRATIX_TASK_ID`，`$STRATIX_TASK_ID` 展开成空串 ⇒
 * 健康交付被判 verification_failed ⇒ 编组连坐 cancelled。产品缺口，不是 worker 过错。
 *
 * 本守卫钉住三件事：
 *   1. helper 直测：注入只加 `STRATIX_TASK_ID` 一个键，`resolveTaskExecutionEnv`
 *      的既有键（PATH 等宿主继承面、屏蔽词表、登记注入）逐字保留；
 *   2. reviewer 级集成（真 exec 链，不 mock）：合同验收命令真的在环境里看到
 *      `STRATIX_TASK_ID` 且值 = 该任务 id；
 *   3. type-coupling 聚合扫腿（重新 resolve 的那处 env）同样带上了变量 ——
 *      由夹具套件本体断言（聚合扫跑的是 `npx jest …`，env 只能从套件内侧观测）。
 */

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const PROBE_TASK_ID = 'task_1797895777786_15_env_probe';
const SWEEP_TASK_ID = 'task_1797895777786_15_sweep_probe';

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  readonly baseCommit: string;
}

/** 夹具仓（真 git，不 mock）：形态同 task-delivery-node.test.ts 的耦合扫夹具。 */
async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 必须落在仓库树下：`npx jest` 依赖向上找到仓库 node_modules（否则 npx 会尝试联网安装）。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'delivery-gate-env-injection-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  // 基线：共享模块 + 引用它的夹具套件（套件断言耦合扫环境里的任务 id —— 全局注入探针）。
  // 套件不碰 `process` 的类型面（不依赖夹具侧 @types/node 解析），走 globalThis 结构探测。
  await write('src/app/services/delivery-ping.ts', 'export interface DeliveryPing { note?: string }\n');
  await write('src/app/__tests__/env-probe.test.ts', [
    "import { DeliveryPing } from '../services/delivery-ping';",
    `const taskId = (globalThis as { process?: { env?: Record<string, string | undefined> } })`,
    `  .process?.env?.['${CONTRACT_COMMAND_TASK_ID_ENV_VAR}'];`,
    `it('type-coupling 聚合扫环境带 ${CONTRACT_COMMAND_TASK_ID_ENV_VAR}', () => {`,
    '  const ping: DeliveryPing = {};',
    '  expect(ping).toEqual({});',
    `  expect(taskId).toBe('${SWEEP_TASK_ID}');`,
    '});',
    '',
  ].join('\n'));
  await write('tsconfig.json', `${JSON.stringify({
    compilerOptions: {
      target: 'ES2020',
      module: 'commonjs',
      moduleResolution: 'node',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      baseUrl: '.',
      paths: { '@/*': ['src/*'] },
    },
    include: ['src/**/*'],
  }, null, 2)}\n`);
  await write('jest.config.js', [
    'module.exports = {',
    "  testEnvironment: 'node',",
    "  roots: ['<rootDir>/src'],",
    "  transform: { '^.+\\\\.ts$': 'ts-jest' },",
    "  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },",
    '};',
    '',
  ].join('\n'));
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

describe('withContractCommandEnv（helper 直测）', () => {
  it(`注入 ${CONTRACT_COMMAND_TASK_ID_ENV_VAR} = 任务 id，且 resolveTaskExecutionEnv 既有键逐字保留`, () => {
    const resolved = resolveTaskExecutionEnv({
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/home/worker',
      LANG: 'C.UTF-8',
      TMPDIR: '/tmp',
      // 屏蔽词表里的键（PORT）不得借道回来。
      PORT: '9999',
    }, { dataDir: '/data/dir', logDir: '/data/logs' });

    const merged = withContractCommandEnv(resolved, PROBE_TASK_ID);

    expect(merged[CONTRACT_COMMAND_TASK_ID_ENV_VAR]).toBe(PROBE_TASK_ID);
    // 既有键原样还在（PATH 等宿主继承面 + 登记注入的 STRATIX_DATA_DIR 等）。
    expect(merged.PATH).toBe('/usr/local/bin:/usr/bin');
    expect(merged.HOME).toBe('/home/worker');
    expect(merged.LANG).toBe('C.UTF-8');
    expect(merged.TMPDIR).toBe('/tmp');
    expect(merged.STRATIX_DATA_DIR).toBe('/data/dir');
    expect(merged.DATA_DIR).toBe('/data/dir');
    expect(merged.STRATIX_LOG_DIR).toBe('/data/logs');
    expect(merged.PORT).toBeUndefined();
    // 键集合 = 原集合 ∪ {STRATIX_TASK_ID}，一个不多一个不少。
    expect(Object.keys(merged).sort()).toEqual(
      [...Object.keys(resolved), CONTRACT_COMMAND_TASK_ID_ENV_VAR].sort(),
    );
    // 入参不被原地改写（纯函数，同 env 可安全复用于多条命令）。
    expect(resolved[CONTRACT_COMMAND_TASK_ID_ENV_VAR]).toBeUndefined();
  });

  it('宿主 env 已有同名变量时，注入值胜出（任务 id 以门禁登记为准，不被宿主残留顶掉）', () => {
    const resolved = resolveTaskExecutionEnv({
      PATH: '/usr/bin',
      [CONTRACT_COMMAND_TASK_ID_ENV_VAR]: 'stale_leftover_id',
    });
    const merged = withContractCommandEnv(resolved, PROBE_TASK_ID);
    expect(merged[CONTRACT_COMMAND_TASK_ID_ENV_VAR]).toBe(PROBE_TASK_ID);
  });

  it('空 / 纯空白 / 缺失 taskId ⇒ 抛错（不静默注入空值，不静默跳过注入）', () => {
    const resolved = resolveTaskExecutionEnv({ PATH: '/usr/bin' });
    expect(() => withContractCommandEnv(resolved, '')).toThrow(/STRATIX_TASK_ID/);
    expect(() => withContractCommandEnv(resolved, '   ')).toThrow(/STRATIX_TASK_ID/);
    expect(() => withContractCommandEnv(resolved, undefined)).toThrow(/STRATIX_TASK_ID/);
  });

  it('变量名常量钉死为 STRATIX_TASK_ID（SPEC 作者据此写任务域落点引用）', () => {
    expect(CONTRACT_COMMAND_TASK_ID_ENV_VAR).toBe('STRATIX_TASK_ID');
  });
});

describe('契约验收命令环境注入（reviewer 级集成 · 真 exec 链）', () => {
  it('合同验收命令的执行 env 含 STRATIX_TASK_ID 且值 = 该任务 id', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', PROBE_TASK_ID, 'gates', 'delivery.json');
      const review = await createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
        taskId: PROBE_TASK_ID,
        cwd: fixture.root,
        baseCommit: fixture.baseCommit,
        contract: {
          allowedPaths: ['reports/weak-model'],
          forbiddenPaths: [],
          // 直接把环境里的任务 id 打到 stdout：这是 exec env 的第一手证据。
          verificationCommands: [
            `node -e "process.stdout.write(process.env.${CONTRACT_COMMAND_TASK_ID_ENV_VAR} ?? '')"`,
          ],
        },
        auditPath,
      });

      expect(review.status).toBe('passed');
      const contractRecord = review.audit.verification[0];
      expect(contractRecord?.exitCode).toBe(0);
      expect(contractRecord?.stdout).toBe(PROBE_TASK_ID);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 120_000);

  it('type-coupling 聚合扫（重新 resolve 的 env 腿）同样注入：夹具套件本体断言通过', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // worker 的改动：共享模块追加导出（夹具套件 import 它 ⇒ 耦合扫选中该套件）。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string }\nexport const PING_VERSION = 2;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'additive change']);

      const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', SWEEP_TASK_ID, 'gates', 'delivery.json');
      const review = await createNodeTaskDeliveryReviewer({ timeoutMs: 120_000 })({
        taskId: SWEEP_TASK_ID,
        cwd: fixture.root,
        baseCommit: fixture.baseCommit,
        contract: {
          allowedPaths: ['src/app/services'],
          forbiddenPaths: [],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
        auditPath,
      });

      // 前置全绿 ⇒ 聚合扫真的发生了。
      expect(review.status).toBe('passed');
      const sweepRecord = review.audit.verification.find(
        (record) => 'kind' in record && record.kind === 'type-coupling-sweep',
      );
      expect(sweepRecord).toBeDefined();
      expect(sweepRecord?.exitCode).toBe(0);
      // 聚合扫 = `npx jest <suites> --silent`，env 断言在套件内侧（套件红 ⇒ 这条必红）：
      // 套件过了 ⇒ 聚合扫这条**重新 resolve** 的 env 腿也带上了 STRATIX_TASK_ID。
      const sweep = (review.audit as { typeCouplingSweep?: { status?: string; suites?: readonly string[] } })
        .typeCouplingSweep;
      expect(sweep?.status).toBe('appended');
      expect(sweep?.suites).toContain('src/app/__tests__/env-probe.test.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 240_000);

  it('taskId 缺失（运行时坏输入）⇒ 门禁当场拒绝（fail-fast），不跑任何验收命令', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'task_env_probe_bad_id', 'gates', 'delivery.json');
      // NodeTaskDeliveryReviewInput 的 taskId 类型上是必填；这里模拟调用侧坏输入穿过类型面
      // （编程错误），证明 runtime 分支真的会拒，而不是静默注入空任务 id。
      await expect(createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
        taskId: '   ' as unknown as string,
        cwd: fixture.root,
        baseCommit: fixture.baseCommit,
        contract: {
          allowedPaths: ['reports/weak-model'],
          forbiddenPaths: [],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
        auditPath,
      })).rejects.toThrow(/STRATIX_TASK_ID/);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 120_000);
});
