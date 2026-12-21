/**
 * 文件职责：**minimax 车道（试墨 · mcode 通道）的 node 两腿同源契约**
 *   （@since task_1797879777872_8 · mission_1797861228683_65 · m65）。
 *
 * ============ 这条契约是什么 ============
 *   mcode 的启动命令是 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`，
 *   同一条命令里活着**两颗 node**（术语见 docs/MINIMAX-LANE-REBUILD.md §0）：
 *     · **worker spec env 腿** = 环境对外声明的那颗（spawn env 的 PATH 上第一个 node）；
 *     · **exec 腿** = CLI 进程**真正**会用的那颗（mise 改写后的**内层 PATH**上第一个 node）。
 *   两腿**不是同一颗** ⇒ 同一份 better-sqlite3 原生产物只能满足一个 ABI ⇒ 车道必崩
 *   （12-19 / 12-21 两次真机 blocked：reports/ops/minimax-node-legs-unified.md）。
 *
 *   本文件钉的就是这条**服务级**契约（生产装配口径，不是复刻）：
 *     ① **同源 ⇒ 同值**：worker spec env 的 node 腿与 exec 腿解析到**同一颗** node
 *        （同一绝对路径 + 同版本 + 同 ABI）⇒ 预检放行（ok，零注入零告警）；
 *     ② **漂移 ⇒ 诊断字段出现**：两腿不是同一颗 ⇒ 预检拦下（blocked），
 *        且 reason 里**两腿各自的版本 + 两腿各自的 ABI 读数 + 修法提示**齐全
 *        （缺任一样 ⇒ 用户只能猜 ⇒ 钉死）。
 *
 * ============ 为什么落在 gateway 侧（服务组合根） ============
 *   网关是**服务组合根**：`resolveServiceAdapterOptions`（服务级 adapter 配置）
 *   → `createAdapter`（七家 adapter 注册表）→ `adapter.prepare`（worker spec env）
 *   → `createNativePreflightProbe`（exec 腿的解析与判定）。
 *   本单合同写域是 `src/stratix-gateway/**`（app 侧不在写域内）⇒ 契约钉在**服务组合根**这一层：
 *   钉的是「**服务装配出来的 minimax 车道**」这一整体，而不是某个内部函数的自证。
 *
 * ============ 边界 ============
 *   - **全夹具**：临时目录里的假 node / 假 mise 数据目录 / 假 npx 缓存 + 注入的假 runNode；
 *     **不 spawn 任何真实进程**、不碰真机 npx 缓存、不碰真 mise 安装、不改任何真实数据；
 *   - 解析用的函数**全部是生产同款**（`resolveMinimaxNodeBinDir` / `resolveExecutableInPath` /
 *     `createNativePreflightProbe` / adapter 的 `prepare` 与 `buildArgs`）——
 *     复刻一份解析逻辑的测试钉不住「两腿同源」（它只会钉住复刻本身）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createStubNodeRunner, type StubNodeLeg } from '../../../app/__tests__/helpers/native-preflight-stub';
import { createAdapter } from '../../../app/services/cli-transport/adapters';
import {
  MISE_ACTIVATE_AGGRESSIVE_ENV_VAR,
  MINIMAX_NODE_VERSION,
  resolveMinimaxNodeBinDir,
} from '../../../app/services/cli-transport/adapters/minimax';
import {
  createNativePreflightProbe,
  resolveExecutableInPath,
  type NativePreflightProbe,
} from '../../../app/services/cli-transport/native-preflight';
import { resolveServiceAdapterOptions } from '../task-execution';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempRoot(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一颗**假的 node**（可执行文件；内容不参与解析 —— 只测 PATH 解析口径）。 */
function fakeNode(binDir: string): string {
  fs.mkdirSync(binDir, { recursive: true });
  const binary = path.join(binDir, 'node');
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(binary, 0o755);
  return binary;
}

/** 造一颗**假的 mise**（预检要按 PATH 找到 mise 才能认出「mise exec node@X --」这条调用）。 */
function fakeMise(toolsDir: string): string {
  fs.mkdirSync(toolsDir, { recursive: true });
  const binary = path.join(toolsDir, 'mise');
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(binary, 0o755);
  return binary;
}

/**
 * 造**假 mise 数据目录**（布局 = `<数据目录>/installs/node/<版本>/bin`）——
 * 生产解析口 `resolveMinimaxNodeBinDir` 认的就是这个布局。
 */
function fakeMiseDataDir(version: string): { dataDir: string; binDir: string; node: string } {
  const dataDir = tempRoot('stratix-mise-data-');
  const binDir = path.join(dataDir, 'installs', 'node', version, 'bin');
  const node = fakeNode(binDir);
  return { dataDir, binDir, node };
}

/** 造**假 npx 缓存**（一个 `_npx/<hash>` 目录 + 一份 build/Release 的原生模块候选）。 */
function fakeNpxCache(spec: string): { cacheDir: string } {
  const cacheDir = tempRoot('stratix-npm-cache-');
  const npxDir = path.join(cacheDir, '_npx', 'abcdef0123456789');
  const pkgDir = path.join(npxDir, 'node_modules', 'better-sqlite3');
  fs.mkdirSync(path.join(pkgDir, 'build', 'Release'), { recursive: true });
  fs.writeFileSync(
    path.join(npxDir, 'package.json'),
    JSON.stringify({ _npx: { packages: [spec] } })
  );
  fs.writeFileSync(path.join(pkgDir, 'build', 'Release', 'better_sqlite3.node'), '');
  return { cacheDir };
}

/** 一条 node 腿的身份（版本 / ABI / 它看到的 PATH）。 */
function leg(version: string, abi: string, execPath: string, pathValue: string): StubNodeLeg {
  return { version, abi, execPath, path: pathValue };
}

/** 钉版腿的身份（node@26.14.0 / ABI 147）。 */
const PINNED_LEG = { version: 'v26.14.0', abi: '147' } as const;
/** 外来 node 的身份（本机 openclaw 那套 node-v24.22.1 / ABI 137）。 */
const FOREIGN_LEG = { version: 'v24.22.1', abi: '137' } as const;

/** 车道夹具（两态共用同一份造法，只有「观测腿看到的内层 PATH」不同）。 */
interface LaneFixture {
  /** 生产探测器（注入假 runNode ⇒ 不 spawn 真实进程）。 */
  readonly probe: NativePreflightProbe;
  /** worker spec env（= adapter.prepare 的产物 + 宿主 env —— 与子进程真正看到的一致）。 */
  readonly workerEnv: Readonly<Record<string, string | undefined>>;
  /** 假 mise 数据目录（生产解析口的输入）。 */
  readonly miseDataDir: string;
  /** 钉版腿的 node bin 目录（worker spec env 的 PATH 首位）。 */
  readonly pinnedBinDir: string;
  /** 钉版腿的 node 二进制（worker spec env 腿解析到的那颗）。 */
  readonly pinnedNode: string;
  /** 外来 node 所在目录（「漂移」形态里 exec 腿落的那颗）。 */
  readonly foreignBinDir: string;
  /** 外来 node 二进制。 */
  readonly foreignNode: string;
  /** 这条车道实际执行的命令行（生产 buildArgs 的产物）。 */
  readonly command: { binary: string; args: readonly string[] };
}

/**
 * 造 minimax 车道夹具（**生产装配口径**：服务级配置 → adapter 注册表 → prepare → 预检）。
 *
 * @param options.observedLeg 观测腿（mise exec 层）解析到的那颗 node：
 *   `'pinned'` = 同源形态（观测腿与 worker spec env 腿同一颗）；
 *   `'foreign'` = 漂移形态（观测腿落到外来 node ⇒ exec 腿 ≠ worker spec env 腿）。
 */
async function makeLaneFixture(options: {
  readonly observedLeg: 'pinned' | 'foreign';
}): Promise<LaneFixture> {
  const version = MINIMAX_NODE_VERSION;
  const { dataDir, binDir, node: pinnedNode } = fakeMiseDataDir(version);
  const foreignBinDir = tempRoot('stratix-foreign-node-');
  const foreignNode = fakeNode(foreignBinDir);
  const toolsDir = tempRoot('stratix-lane-tools-');
  fakeMise(toolsDir);
  const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');

  // —— 服务级装配（网关组合根）：服务级配置 → adapter 注册表 → worker spec env ——
  const serviceOptions = resolveServiceAdapterOptions({ env: {} });
  const adapter = createAdapter('minimax', {
    ...serviceOptions,
    // 钉版腿的 node bin 目录用**生产解析口**算（不手搓路径 ⇒ 解析位本身被钉住）。
    resolveNodeBinDir: (nodeVersion: string) =>
      resolveMinimaxNodeBinDir(nodeVersion, { env: { MISE_DATA_DIR: dataDir } }),
  });
  const prepared = await adapter.prepare!({
    env: { PATH: `${toolsDir}:${process.env.PATH ?? ''}` },
  });
  const workerEnv: Record<string, string | undefined> = {
    ...process.env,
    ...(prepared.env ?? {}),
  };

  // —— 内层 PATH（mise 观测腿回报的那份）= CLI 进程真正看到的那份 ——
  const observedInnerPathFirst =
    options.observedLeg === 'pinned' ? binDir : foreignBinDir;
  const observedInnerPath = `${observedInnerPathFirst}:${workerEnv.PATH ?? ''}`;
  const observedIdentity =
    options.observedLeg === 'pinned' ? PINNED_LEG : FOREIGN_LEG;
  const observedNode = options.observedLeg === 'pinned' ? pinnedNode : foreignNode;

  // —— 注入的假 runNode：观测腿按「它看到的内层 PATH」应答；各路径腿按二进制路径应答 ——
  const runner = createStubNodeRunner({
    mise: leg(observedIdentity.version, observedIdentity.abi, observedNode, observedInnerPath),
    paths: {
      [pinnedNode]: leg(PINNED_LEG.version, PINNED_LEG.abi, pinnedNode, ''),
      [foreignNode]: leg(FOREIGN_LEG.version, FOREIGN_LEG.abi, foreignNode, ''),
    },
  });
  const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

  return {
    probe,
    workerEnv,
    miseDataDir: dataDir,
    pinnedBinDir: binDir,
    pinnedNode,
    foreignBinDir,
    foreignNode,
    command: { binary: adapter.binary, args: adapter.buildArgs('ping') },
  };
}

describe('minimax 车道：node 两腿同源契约（m65 · task_1797879777872_8）', () => {
  test('① 同源 ⇒ 同值：worker spec env 的 node 腿 ≡ exec 腿（同一路径 / 同版本 / 同 ABI）⇒ 预检放行', async () => {
    const lane = await makeLaneFixture({ observedLeg: 'pinned' });

    // —— worker spec env 腿（生产解析口径：`#!/usr/bin/env node` 的 PATH 扫描）——
    const envLeg = resolveExecutableInPath('node', lane.workerEnv);
    expect(envLeg).toBe(lane.pinnedNode);
    // —— exec 腿（同一套解析函数，换读「内层 PATH」）——
    const execLeg = resolveExecutableInPath('node', {
      PATH: `${lane.pinnedBinDir}:${lane.workerEnv.PATH ?? ''}`,
    });
    expect(execLeg).toBe(envLeg); // 同源 ⇒ 同值

    const result = lane.probe({ command: lane.command, env: lane.workerEnv });

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('不是 ok');
    // ok 的口径 = 零注入零告警（reason 空）。
    expect(result.reason).toBe('');
    // 报告里两条腿指的是**同一颗** node（路径 + 版本 + ABI 都在，且没有外来那颗）。
    expect(result.report).toContain(lane.pinnedNode);
    expect(result.report).toContain('v26.14.0');
    expect(result.report).toContain('NODE_MODULE_VERSION 147');
    expect(result.report).not.toContain(lane.foreignNode);
    expect(result.report).not.toContain('v24.22.1');
  });

  test('② 漂移 ⇒ 诊断字段出现：两腿各自的版本 + 两腿各自的 ABI + 修法提示（缺一不可）', async () => {
    const lane = await makeLaneFixture({ observedLeg: 'foreign' });

    const result = lane.probe({ command: lane.command, env: lane.workerEnv });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    const reason = result.reason;
    // —— exec 侧（真实 exec 路径那颗）——
    expect(reason).toContain(lane.foreignNode);
    expect(reason).toContain('v24.22.1');
    expect(reason).toContain('NODE_MODULE_VERSION 137');
    // —— worker spec env 腿（环境对外声明的那颗）——
    expect(reason).toContain('spawn env PATH 腿');
    expect(reason).toContain(lane.pinnedNode);
    expect(reason).toContain('v26.14.0');
    expect(reason).toContain('NODE_MODULE_VERSION 147');
    // —— 差在哪 + 怎么对齐（修法提示）——
    expect(reason).toContain('差在哪');
    expect(reason).toContain('怎么对齐');
    expect(reason).toContain('MISE_ACTIVATE_AGGRESSIVE');
    // —— 报告同样带双方（打印面不许只给一面）——
    expect(result.report).toContain(lane.pinnedNode);
    expect(result.report).toContain(lane.foreignNode);
  });

  test('③ 两腿走同一个解析函数 + 同一份配置读数（nodeVersion）⇒ 不会各读各的', async () => {
    const lane = await makeLaneFixture({ observedLeg: 'pinned' });

    // —— 同一份配置读数：命令行里钉的 node 版本 = 环境 PATH 首位那颗的版本 ——
    expect(lane.command.args).toContain(`node@${MINIMAX_NODE_VERSION}`);
    expect(lane.workerEnv.PATH?.split(path.delimiter)[0]).toBe(lane.pinnedBinDir);
    // 生产解析口算出来的 bin 目录 = PATH 首位（不许手搓第二份算法）。
    expect(
      resolveMinimaxNodeBinDir(MINIMAX_NODE_VERSION, { env: { MISE_DATA_DIR: lane.miseDataDir } })
    ).toBe(lane.pinnedBinDir);
    // —— 同源的开关前提：mise 改写内层 PATH 时把工具目录排最前 ——
    expect(lane.workerEnv[MISE_ACTIVATE_AGGRESSIVE_ENV_VAR]).toBe('1');
    // —— 两条腿用**同一个**解析函数（生产同款口径）——
    expect(resolveExecutableInPath('node', lane.workerEnv)).toBe(
      resolveExecutableInPath('node', { PATH: `${lane.pinnedBinDir}:${lane.workerEnv.PATH ?? ''}` })
    );
  });
});
