/**
 * 真机两腿复核脚本 —— @since task_1797724261162_19（**不进仓构建**，只在 reports/ 下留证）。
 *
 * 跑法（在本 worktree 根）：
 *   node_modules/.bin/tsx --tsconfig tsconfig.test.json \
 *     reports/ops/minimax-node-legs-unified/probe-legs.ts > reports/ops/minimax-node-legs-unified/evidence.json
 *
 * 它做四件事（全部只读；不 rebuild、不改 npx 缓存、不碰凭据）：
 *   ① **基线**：不注入 adapter 的 env，跑一次生产形态 spawn ⇒ 两腿各自解析到哪颗 node；
 *   ② **钉版后**：用**生产代码**（adapter.prepare 产出的 env）跑同一条 spawn ⇒ 两腿各自的 node；
 *   ③ **mise 的 PATH 改写**：证明「只垫 PATH 首位」会被 mise 摘掉（内层 PATH 逐字节相同）；
 *   ④ **rebuild 口径**：证明 `mise exec node@26.14.0 -- npm …` 里的 npm 跑在 node@26.14.0 上
 *      （⇒ 合同给的 rebuild 命令编出来的产物就是钉版腿的 ABI）。
 */

import { spawnSync } from 'node:child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createMinimaxAdapter } from '../../../src/app/services/cli-transport/adapters/minimax';
import { createNativePreflightProbe } from '../../../src/app/services/cli-transport/native-preflight';

const HOOK = path.join(__dirname, 'leg-probe-hook.cjs');
const NATIVE_PACKAGE =
  '/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3';
const NATIVE_BINARY = path.join(
  NATIVE_PACKAGE,
  'build',
  'Release',
  'better_sqlite3.node'
);
const PINNED_VERSION = '26.14.0';
const PINNED_BIN = '/home/hotjp/.local/share/mise/installs/node/26.14.0/bin';

interface LegRecord {
  readonly version: string;
  readonly abi: string;
  readonly execPath: string;
  readonly argv1: string;
  readonly native: string;
}

function runProductionSpawn(env: Record<string, string>, logPath: string): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly legs: readonly LegRecord[];
} {
  fs.rmSync(logPath, { force: true });
  const result = spawnSync(
    'mise',
    ['exec', `node@${PINNED_VERSION}`, '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', '--version'],
    {
      encoding: 'utf-8',
      timeout: 240000,
      env: {
        ...process.env,
        ...env,
        NODE_OPTIONS: `--require ${HOOK}`,
        LEG_PROBE_LOG: logPath,
      },
    }
  );
  const legs: LegRecord[] = [];
  try {
    for (const line of fs.readFileSync(logPath, 'utf-8').split('\n')) {
      if (line.trim().length === 0) continue;
      legs.push(JSON.parse(line) as LegRecord);
    }
  } catch {
    /* 日志不存在 = 没有 node 子进程跑起来 */
  }
  return {
    status: result.status,
    stdout: String(result.stdout ?? '').trim(),
    stderr: String(result.stderr ?? '').trim(),
    legs,
  };
}

/** 只认 spawn 链里的两条腿（npx 腿 / mcode bin 腿）—— 探针脚本自身的进程不算。 */
function chainLegs(legs: readonly LegRecord[]): readonly LegRecord[] {
  return legs.filter(
    (leg) => leg.argv1.includes('/npx') || leg.argv1.includes('/mcode')
  );
}

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-leg-evidence-'));
  const evidence: Record<string, unknown> = {
    probedAt: new Date().toISOString(),
    node: { pinnedVersion: PINNED_VERSION },
  };

  // —— ① 基线：不注入 adapter 的 env ——
  const baseline = runProductionSpawn({}, path.join(tmp, 'baseline.log'));
  evidence.baseline = {
    description: '生产形态 spawn，未注入 adapter 的两腿统一 env',
    status: baseline.status,
    stdout: baseline.stdout,
    legs: chainLegs(baseline.legs),
  };

  // —— ② 钉版后：用生产代码 adapter.prepare 产出的 env ——
  const adapter = createMinimaxAdapter();
  const prepared = await adapter.prepare!({});
  const pinnedEnv = prepared.env ?? {};
  const pinned = runProductionSpawn({ ...pinnedEnv }, path.join(tmp, 'pinned.log'));
  evidence.pinned = {
    description: '生产形态 spawn，env 来自 adapter.prepare（生产代码）',
    spawnEnvPathHead: String(pinnedEnv.PATH ?? '').split(path.delimiter)[0] ?? '',
    spawnEnvMiseActivateAggressive: String(pinnedEnv.MISE_ACTIVATE_AGGRESSIVE ?? ''),
    status: pinned.status,
    stdout: pinned.stdout,
    legs: chainLegs(pinned.legs),
  };

  // —— ③ mise 的 PATH 改写：只垫 PATH 首位 ⇒ 内层 PATH 逐字节不变 ——
  const innerBase = spawnSync('mise', ['exec', `node@${PINNED_VERSION}`, '--', 'env'], {
    encoding: 'utf-8',
    timeout: 60000,
    env: { ...process.env },
  });
  const innerPinned = spawnSync('mise', ['exec', `node@${PINNED_VERSION}`, '--', 'env'], {
    encoding: 'utf-8',
    timeout: 60000,
    env: { ...process.env, PATH: `${PINNED_BIN}${path.delimiter}${process.env.PATH ?? ''}` },
  });
  const pathOf = (out: string): string =>
    (out.split('\n').find((line) => line.startsWith('PATH=')) ?? '').slice('PATH='.length);
  evidence.misePathRewrite = {
    description: 'mise exec 会改写子进程 PATH：垫在首位的 mise node 目录会被摘掉',
    innerPathWithoutPin: pathOf(String(innerBase.stdout ?? '')),
    innerPathWithPin: pathOf(String(innerPinned.stdout ?? '')),
    identical: pathOf(String(innerBase.stdout ?? '')) === pathOf(String(innerPinned.stdout ?? '')),
    innerPathWithAggressive: pathOf(
      String(
        spawnSync('mise', ['exec', `node@${PINNED_VERSION}`, '--', 'env'], {
          encoding: 'utf-8',
          timeout: 60000,
          env: { ...process.env, MISE_ACTIVATE_AGGRESSIVE: '1' },
        }).stdout ?? ''
      )
    ),
  };

  // —— ④ rebuild 口径：npm 在 mise exec 下跑在哪颗 node 上 ——
  const npmProbe = spawnSync('mise', ['exec', `node@${PINNED_VERSION}`, '--', 'npm', '--version'], {
    encoding: 'utf-8',
    timeout: 60000,
    env: {
      ...process.env,
      NODE_OPTIONS: `--require ${HOOK}`,
      LEG_PROBE_LOG: path.join(tmp, 'npm.log'),
    },
  });
  const npmLegs: LegRecord[] = [];
  try {
    for (const line of fs.readFileSync(path.join(tmp, 'npm.log'), 'utf-8').split('\n')) {
      if (line.trim().length === 0) continue;
      npmLegs.push(JSON.parse(line) as LegRecord);
    }
  } catch {
    /* 无记录 = npm 没跑起来 */
  }
  evidence.rebuildTarget = {
    description: '合同给的 rebuild 命令里，npm 实际跑在哪颗 node 上（决定产物 ABI）',
    command: `cd ${path.dirname(path.dirname(NATIVE_PACKAGE))} && mise exec node@${PINNED_VERSION} -- npm rebuild better-sqlite3`,
    npmVersion: String(npmProbe.stdout ?? '').trim(),
    npmLegs,
  };

  // —— ⑤ 当前产物与两颗候选 node 的 ABI 对照 ——
  const abiOf = (binary: string): string => {
    const out = spawnSync(binary, ['-p', 'process.version + " abi=" + process.versions.modules'], {
      encoding: 'utf-8',
      timeout: 60000,
    });
    return String(out.stdout ?? '').trim();
  };
  const loadOf = (binary: string): string => {
    const out = spawnSync(
      binary,
      ['-e', `try{require('${NATIVE_BINARY}');console.log('load-ok')}catch(e){console.log('load-fail: '+String(e.message).split('\\n').slice(0,3).join(' | '))}`],
      { encoding: 'utf-8', timeout: 60000 }
    );
    return String(out.stdout ?? '').trim();
  };
  evidence.nativeArtifact = {
    description: 'npx 缓存里当前 better-sqlite3 原生产物的编译 ABI 与各候选 node 的可加载性',
    binary: NATIVE_BINARY,
    mtime: fs.statSync(NATIVE_BINARY).mtime.toISOString(),
    pinnedNode: { binary: `${PINNED_BIN}/node`, id: abiOf(`${PINNED_BIN}/node`), load: loadOf(`${PINNED_BIN}/node`) },
    pathLegNode: {
      binary: '/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node',
      id: abiOf('/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node'),
      load: loadOf('/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node'),
    },
  };

  // —— ⑥ native 预检在**钉版 env**下的结论（两腿是否被认成同一颗）——
  const probe = createNativePreflightProbe();
  const preflight = probe({
    command: {
      binary: 'mise',
      args: [
        'exec',
        `node@${PINNED_VERSION}`,
        '--',
        'npx',
        '-y',
        '-p',
        '@minimax-ai/code@0.8.3',
        'mcode',
        '--version',
      ],
    },
    env: { ...process.env, ...pinnedEnv },
  });
  evidence.nativePreflight = {
    description: '生产探测器（createNativePreflightProbe）在钉版 env 下的结论',
    kind: preflight.kind,
    reason: preflight.reason,
  };

  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
}
main().catch((error: unknown) => {
  process.stderr.write(String((error as Error)?.stack ?? error) + '\n');
  process.exit(1);
});
