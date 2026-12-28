/**
 * 验收环境自持（G2 交付门禁跑验收命令的现场必须自持）—— 单 A · mission_1798238390079_5
 *   · @since task_1798239073346_14
 *
 * 背景（真机证据 · docs/designs/known-red-baseline.md §2.2 / §3 的 S3、S4）：
 *   `src/{world,hud,electron,spike}` 已物理出树（主仓不再跟踪）⇒ **任何任务 worktree 都没有
 *   这几棵树**；dev 回退物化（scripts/sync-dev-fallback.mjs）只挂在 npm pre-hook 上
 *   ⇒ **裸 `npx jest` 不触发物化** ⇒ 现场缺 World 面 ⇒ 编译/测试必红
 *   （TS2307「Cannot find module '../../world/objects/code-fx-layer」）⇒ 健康交付被判
 *   `verification_failed`。
 *
 * 本组钉的**三情形**（验收口径 ①-③）：
 *   ① 环境齐备 ⇒ 放行（且 world 路径**注入进命令 env** —— 与门禁管线同一把尺）；
 *   ② 环境不齐（world 探不到 + 物化补不上）⇒ 落**判不了**分类码
 *      `verification_environment_unavailable`，**不**落 `verification_failed`；
 *   ③ 环境齐备但命令真错 ⇒ **仍判红** `verification_failed`（红线零放宽：无任何豁免表）。
 *
 * 外加 A2：追加扫（类型耦合扫）与合同命令**逐字同源**（同一份 env）——
 *   钉法：让被追加的套件自己断言 `STRATIX_WORLD_PATH` 在位 ⇒ 追加扫的 env 少注入一次，
 *   那个套件就红 ⇒ 门禁红 ⇒ 用例立刻炸。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import { missionDispositionForFailedTask } from '../../core/mission/failed-delivery-disposition';

/** 夹具必须落在仓库树下：`npx jest` 依赖向上找到仓库 node_modules（否则 npx 会尝试联网安装）。 */
const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  readonly baseCommit: string;
}

interface FixtureOptions {
  /** World 面是否**已就位**（src/world + src/hud 两棵标记目录）。 */
  readonly worldFaceReady?: boolean;
  /** 仓里是否带 dev 回退物化脚本（带 = 这个仓需要 World 面 ⇒ 环境自持对它生效）。 */
  readonly devFallbackScript?: 'absent' | 'failing';
  /** 夹具是否带 jest 环境（追加扫那一档要用）。 */
  readonly withJest?: boolean;
}

/** 造一个夹具仓（git init + 一次基线提交）。 */
async function makeFixtureRepo(options: FixtureOptions = {}): Promise<FixtureRepo> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-verification-env-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  await write('src/app/services/delivery-ping.ts', 'export interface DeliveryPing { note?: string }\n');
  await write('src/app/__tests__/ping-usage.test.ts', [
    "import { DeliveryPing } from '../services/delivery-ping';",
    "it('构造夹具', () => { const ping: DeliveryPing = {}; expect(ping).toEqual({}); });",
    '',
  ].join('\n'));
  if (options.devFallbackScript === 'failing') {
    // 假的物化脚本：直接失败（模拟「world 仓不可达 ⇒ 物化补不上」）。
    //   必须是**已提交**的文件 —— 未跟踪文件会进改动清单 ⇒ 触发写范围越界。
    await write('scripts/sync-dev-fallback.mjs', [
      "console.error('[sync-dev-fallback] 找不到 stratix-world 仓');",
      'process.exit(1);',
      '',
    ].join('\n'));
  }
  if (options.withJest) {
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
  }
  // 与真仓同款：`.stratix/` 不入库（manifest 落在那里不进改动清单 ⇒ 不触发写范围越界）。
  await fs.writeFile(path.join(root, '.gitignore'), '.stratix/\n', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  if (options.worldFaceReady) {
    // 标记目录**留空**（空目录不进 git ⇒ 不进改动清单 ⇒ 不触发写范围越界）。
    await fs.mkdir(path.join(root, 'src', 'world'), { recursive: true });
    await fs.mkdir(path.join(root, 'src', 'hud'), { recursive: true });
  }
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

/** 造一个 world 仓（有 `src/hud` 标记层 ⇒ 算命中；判据与 world-path.ts 同一把尺），
 *  并按订阅契约（docs/design/world-subscription-contract.md §2 ②）往夹具检出根的开发期槽
 *  `<fixtureRoot>/.stratix/world-manifest.json` 发布一份 manifest —— world 路径只从这里来，不走宿主 env。 */
async function makeWorldRepo(fixtureRoot: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-verification-env-world-'));
  await fs.mkdir(path.join(dir, 'src', 'hud'), { recursive: true });
  await fs.mkdir(path.join(fixtureRoot, '.stratix'), { recursive: true });
  await fs.writeFile(
    path.join(fixtureRoot, '.stratix', 'world-manifest.json'),
    JSON.stringify({
      schema: 'stratix.world-manifest/v1',
      publishedAt: '2026-12-28T09:00:00.000Z',
      build: { commit: 'c0ffee', fingerprint: 'a'.repeat(64), builtAt: '2026-12-28T08:59:30.000Z' },
      health: 'ok',
      world: { root: dir },
      artifacts: [{ kind: 'source-tree', path: dir, status: 'ok' }],
    }),
    'utf8',
  );
  return dir;
}

/** 跑一次门禁复核（审计文件写在夹具外 ⇒ 不进改动清单）。 */
async function runReview(
  fixture: FixtureRepo,
  contract: { readonly verificationCommands: readonly string[]; readonly allowedPaths: readonly string[] },
  taskId: string,
  hostEnv: Readonly<Record<string, string | undefined>>,
  timeoutMs = 60_000,
) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs, hostEnv })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: [],
      verificationCommands: contract.verificationCommands,
    },
    auditPath,
  });
}

/** 只带 PATH 的宿主 env。world 路径**不从宿主 env 来**（订阅契约）：有 manifest 就注入，没有 = 「world 不可达」那一档。 */
function hostEnvWithoutWorld(): Record<string, string | undefined> {
  return { PATH: process.env.PATH };
}

describe('验收环境自持（G2 交付门禁）', () => {
  it('① 环境齐备 ⇒ 放行，且 world 路径注入进命令 env（与门禁管线同一把尺）', async () => {
    const fixture = await makeFixtureRepo({ worldFaceReady: true });
    const worldRepo = await makeWorldRepo(fixture.root);
    try {
      const review = await runReview(
        fixture,
        {
          allowedPaths: ['src/app/services'],
          // 拿不到 world 路径就退 3 ⇒ 这条命令顺带证明「注入真的到位了」。
          verificationCommands: ['node -e "process.exit(process.env.STRATIX_WORLD_PATH ? 0 : 3)"'],
        },
        'task_1798239073346_14_env_ready',
        hostEnvWithoutWorld(),
      );

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.verification[0]?.exitCode).toBe(0);
      // 环境齐备 ⇒ 不写留痕键（形状不变纪律：空则不写）。
      expect(Object.keys(review.audit).some((key) => key === 'verificationEnvironment')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
      await fs.rm(worldRepo, { recursive: true, force: true });
    }
  }, 120_000);

  it('② 环境不齐（world 探不到 + 物化补不上）⇒ 落「判不了」码，不落 verification_failed', async () => {
    const fixture = await makeFixtureRepo({ devFallbackScript: 'failing' });
    try {
      const review = await runReview(
        fixture,
        {
          allowedPaths: ['src/app/services'],
          // 命令真红（模拟「环境不齐 ⇒ 裸 npx jest 必红」）：归因必须落在**环境**，
          // 不能落成「这单做砸了」。
          verificationCommands: ['node -e "process.exit(1)"'],
        },
        'task_1798239073346_14_env_unavailable',
        hostEnvWithoutWorld(),
      );

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_environment_unavailable');
      expect(review.failureCode).not.toBe('verification_failed');
      // 命令红这件事**证据不丢**（审计里仍有那条红记录）。
      expect(review.audit.verification[0]?.exitCode).not.toBe(0);
      // 判不了也要留痕：父会话复核时得一眼看见「现场没备齐」。
      const trace = (review.audit as {
        verificationEnvironment?: { status: string; worldPath: string | null; reason: string };
      }).verificationEnvironment;
      expect(trace?.status).toBe('unavailable');
      expect(trace?.worldPath).toBeNull();
      expect(trace?.reason).toContain('验收环境补不齐');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 120_000);

  it('③ 环境齐备但命令真错 ⇒ 仍判红 verification_failed（红线零放宽，无任何豁免表）', async () => {
    const fixture = await makeFixtureRepo({ worldFaceReady: true });
    const worldRepo = await makeWorldRepo(fixture.root);
    try {
      const review = await runReview(
        fixture,
        {
          allowedPaths: ['src/app/services'],
          verificationCommands: ['node -e "process.exit(7)"'],
        },
        'task_1798239073346_14_real_error',
        hostEnvWithoutWorld(),
      );

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(Object.keys(review.audit).some((key) => key === 'verificationEnvironment')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
      await fs.rm(worldRepo, { recursive: true, force: true });
    }
  }, 120_000);

  it('④ 编组处置：该码 ⇒ hold（不连坐 cancelled），app 侧与包内 HOLD 名单同口径', () => {
    // 交付事实判不出（老信封 / 直接调回报面的调用方）时也不该落 abort 兜底 ——
    //   环境缺料不是「这单做砸了」⇒ 编组留原相位、可重派。
    expect(missionDispositionForFailedTask({
      failureCode: 'verification_environment_unavailable',
      deliveryState: 'unknown',
    })).toBe('hold');
    // 有交付事实时**同口径**（hold 名单排在交付状态维之前 ⇒ 一律留原相位可重派，
    //   不落 defer_pending / awaiting_review —— 环境缺料这一档的返修方向是「补环境再跑」）。
    expect(missionDispositionForFailedTask({
      failureCode: 'verification_environment_unavailable',
      deliveryState: 'none',
    })).toBe('hold');
    expect(missionDispositionForFailedTask({
      failureCode: 'verification_environment_unavailable',
      deliveryState: 'formed',
    })).toBe('hold');
  });

  it('A2：追加扫（类型耦合扫）与合同命令逐字同源（同一份 env ⇒ world 路径也在位）', async () => {
    const fixture = await makeFixtureRepo({ worldFaceReady: true, withJest: true });
    const worldRepo = await makeWorldRepo(fixture.root);
    try {
      // 被追加的套件自己断言 world 路径在位：追加扫的 env 少注入一次 ⇒ 这个套件红
      //   ⇒ 追加扫命令红 ⇒ 门禁红 ⇒ 用例立刻炸。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/__tests__/ping-usage.test.ts'),
        [
          "import { DeliveryPing } from '../services/delivery-ping';",
          "it('追加扫的 env 与合同命令同源（world 路径在位）', () => {",
          '  expect(process.env.STRATIX_WORLD_PATH).toBeTruthy();',
          // 形状与 worker 改后的类型一致（否则套件自己先红 ⇒ 钉不到 env 那一条）。
          "  const ping: DeliveryPing = { required: 'x' };",
          "  expect(ping.required).toBe('x');",
          '});',
          '',
        ].join('\n'),
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'suite asserts world path']);
      // worker 的改动：让耦合扫选中那个套件（共享类型文件变了）。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string; required: string }\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'make field required']);

      const review = await runReview(
        fixture,
        {
          // 套件文件本身也在改动清单里 ⇒ 写范围要把它算进去（否则先判越界，追加扫压根不跑）。
          allowedPaths: ['src/app/services', 'src/app/__tests__'],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
        'task_1798239073346_14_sweep_same_env',
        hostEnvWithoutWorld(),
        180_000,
      );

      const sweep = (review.audit as {
        typeCouplingSweep?: { status: string; suites: readonly string[] };
      }).typeCouplingSweep;
      expect(sweep?.status).toBe('appended');
      expect(sweep?.suites).toContain('src/app/__tests__/ping-usage.test.ts');
      // 追加扫绿 ⇒ 它的 env 里 world 路径在位 ⇒ 与合同命令逐字同源。
      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
    } finally {
      await destroyFixtureRepo(fixture.root);
      await fs.rm(worldRepo, { recursive: true, force: true });
    }
  }, 300_000);
});
