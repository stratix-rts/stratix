/**
 * 文件职责：isolate-replay-check「物化后复验 backend-face --check」**接线用例**（★ R5 · mission_1798002913055_2）。
 *
 * 钉的是三件事：
 *   1. **接线存在性钉**：脚本源码里「自动补跑物化」的分支必须跟着 `backend-face.mjs --check`
 *      复验调用与中止文案（2026-12-23 事故的根因正是「自动补跑了 sync-dev-fallback 却不复验面树自检」）；
 *   2. **红 ⇒ 中止**：临时树里 backend-face --check 必红（sync 不管辖的面树里有一个两份清单都未登记的
 *      `src/app/demo/rogue.ts`）⇒ 脚本输出中止文案、不进入复跑计划、退出码 2（不许带病继续）；
 *   3. **绿 ⇒ 放行**：同一棵树不带 rogue ⇒ 复验过闸（豁免可审计行透传），脚本进入 --dry-run 计划输出、exit 0。
 *
 * why 用「临时树跑真脚本」：isolate-replay-check.mjs 是脚本（import 即执行 main）且 REPO_ROOT
 *   按自身路径推导 ⇒ 与 tests/contract/backend-face-stale-unknown.test.ts 同口径（拷脚本进
 *   临时树、软链仓内 node_modules、子进程跑）。
 * 夹具的前置链必须走脚本的真实顺序：
 *   - fake 对端仓放 `<tree>/stratix-world`（sync-dev-fallback 的自动候选位），World 面探针与
 *     battlefield-task-dialog 都从它物化（⇒ 才有「已补跑 sync ⇒ 复验」这条分支）；
 *   - 夹具 setup 先跑一次 `backend-face.mjs --gen` 落规范区块（--check 第一道校验就是区块在位）；
 *   - 红触发点选 `src/app/demo/rogue.ts`：sync 只清点 src/{electron,hud,world} 三个目录 ⇒
 *     它不会被物化登记 ⇒ 两份清单都查不到 ⇒ 分型判死（面树内未登记 ⇒ 红点直达复验闭环）。
 */

import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT_REL = 'scripts/isolate-replay-check.mjs';
const SCRIPT_SRC = path.join(ROOT, SCRIPT_REL);
/** backend-face.mjs import '../lib/backend-face-classify.ts'（R5 分型模块）⇒ 夹具须同形拷贝。 */
const CLASSIFY_SRC = path.join(ROOT, 'scripts', 'lib', 'backend-face-classify.ts');

/** 面树（口径同 backend-face.mjs 的 FACE_TREES）——自造 manifest 必须给每个面树 world 归属探针。 */
const FACE_TREES = [
  'src/hud/',
  'src/world/',
  'src/electron/',
  'src/app/main/',
  'src/app/dev/',
  'src/app/demo/',
  'src/app/fx/',
  'src/app/services/remote-store/',
  'src/app/services/session-history/',
];
/** 这三个目录由 sync-dev-fallback 从对端仓物化（脚本 WORLD_DIRS 口径）。 */
const SYNC_MANAGED_TREES = ['src/electron/', 'src/hud/', 'src/world/'];
/** 其余面树探针由夹具直写盘面（sync 不清点这些目录 ⇒ 直写可存活）。 */
const FIXTURE_TREES = FACE_TREES.filter((tree) => !SYNC_MANAGED_TREES.includes(tree));

type Ownership = 'server' | 'stratix-world' | 'contracts';

interface RunOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * 造一棵最小临时树并跑真实的 isolate-replay-check.mjs --dry-run：
 *   - scripts/：isolate-replay-check.mjs + sync-dev-fallback.mjs + repo-split/{backend-face,face-prune}.mjs
 *     + lib/{backend-face-classify,isolation-replay-plan,jest-log-parse,jest-child-env}.ts（相对结构同仓）；
 *   - stratix-world/：fake 对端仓（sync 的自动候选位），World 面探针 + battlefield-task-dialog + planet-bundle 场景件；
 *   - manifest.json：九面树各一条 world 探针 + server 入口（面树自校验的过闸形）；
 *   - tsconfig ×2 + 夹具先跑 --gen 落生成区块（--check 的第一道校验就是区块在位）；
 *   - 预置 packages/task-engine/dist/build-manifest.json（脚本的第一道前置体检是它，缺 ⇒ 跑 npm build）；
 *   - `withRogue` ⇒ **夹具 --gen 之后**再布防两份清单都未登记的 src/app/demo/rogue.ts
 *     （why 后置：前置校验对 --gen/--check 都生效，先布防会把夹具自己的 --gen 弄红）。
 */
function runReplayScript(options: { withRogue: boolean }): RunOutcome {
  const tree = mkdtempSync(path.join(tmpdir(), 'replay-face-gate-'));
  try {
    const scriptDir = path.join(tree, 'scripts', 'repo-split');
    const libDir = path.join(tree, 'scripts', 'lib');
    mkdirSync(scriptDir, { recursive: true });
    mkdirSync(libDir, { recursive: true });
    cpSync(SCRIPT_SRC, path.join(tree, SCRIPT_REL));
    cpSync(path.join(ROOT, 'scripts', 'sync-dev-fallback.mjs'), path.join(tree, 'scripts', 'sync-dev-fallback.mjs'));
    cpSync(path.join(ROOT, 'scripts', 'repo-split', 'backend-face.mjs'), path.join(scriptDir, 'backend-face.mjs'));
    cpSync(path.join(ROOT, 'scripts', 'repo-split', 'face-prune.mjs'), path.join(scriptDir, 'face-prune.mjs'));
    cpSync(CLASSIFY_SRC, path.join(libDir, 'backend-face-classify.ts'));
    // isolate-replay-check.mjs 的 scripts/lib 依赖（零相对 import 纯 .ts ⇒ 独立拷贝成立）。
    for (const name of ['isolation-replay-plan.ts', 'jest-log-parse.ts', 'jest-child-env.ts']) {
      cpSync(path.join(ROOT, 'scripts', 'lib', name), path.join(libDir, name));
    }

    // fake 对端仓：sync 的自动候选位 <repo>/stratix-world（须有 src/hud 才被认作对端仓）。
    const worldSrc = [
      'src/electron/__tree-probe.ts',
      'src/hud/__tree-probe.ts',
      'src/world/__tree-probe.ts',
      'src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts',
      'src/world/planet-bundle/scene-a.ts',
    ];
    for (const rel of worldSrc) {
      const abs = path.join(tree, 'stratix-world', rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, 'export const worldProbe = 1;\n');
    }

    // 自造 manifest：九面树探针（world 归属）+ server 入口；sync 管辖的三个目录探针此刻**不落盘**，
    //   由脚本内的 sync 从 fake 对端仓物化（⇒ 才有「已补跑 sync ⇒ 复验」分支）。
    const manifestFiles: Array<{ path: string; ownership: Ownership }> = [
      ...FACE_TREES.map((prefix) => ({ path: `${prefix}__tree-probe.ts`, ownership: 'stratix-world' as Ownership })),
      { path: 'src/stratix-gateway/index.ts', ownership: 'server' },
    ];
    const counts = { total: manifestFiles.length, server: 0, 'stratix-world': 0, contracts: 0 };
    for (const file of manifestFiles) counts[file.ownership] += 1;
    writeFileSync(
      path.join(scriptDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          planSource: 'tests/contract/isolate-replay-face-gate.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files: manifestFiles,
        },
        null,
        2,
      ),
    );

    // 盘面：server 入口 + sync 不管辖面树的探针（直写）。
    for (const file of [...manifestFiles]) {
      if (SYNC_MANAGED_TREES.some((prefix) => file.path.startsWith(prefix))) continue;
      const abs = path.join(tree, file.path);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, 'export const probe = 1;\n');
    }
    // 引擎 dist 构建清单：脚本第一道前置体检只做 existsSync（缺 ⇒ 走 npm run build:task-engine）。
    mkdirSync(path.join(tree, 'packages', 'task-engine', 'dist'), { recursive: true });
    writeFileSync(path.join(tree, 'packages', 'task-engine', 'dist', 'build-manifest.json'), '{}\n');

    // 软链仓内 node_modules：脚本 require('typescript')（createRequire 从脚本自身位置解析）。
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

    // 最小 tsconfig 形（parseConfigRoots 输入 + 生成区块锚点）。
    writeFileSync(
      path.join(tree, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'es2022', module: 'commonjs' }, include: ['src/**/*'] }, null, 2),
    );
    writeFileSync(
      path.join(tree, 'tsconfig.build-backend.json'),
      JSON.stringify({ extends: './tsconfig.json', compilerOptions: { outDir: 'dist' }, exclude: ['node_modules', 'dist', '**/*.test.ts', '**/*.spec.ts'] }, null, 2),
    );

    // 夹具先跑 --gen 落规范区块（--check 第一道校验就是「生成区块在位」）。
    const gen = spawnSync(
      process.execPath,
      ['--no-warnings', path.join(scriptDir, 'backend-face.mjs'), '--gen'],
      { cwd: tree, encoding: 'utf8', timeout: 120_000 },
    );
    if (gen.status !== 0) {
      return { status: gen.status, stdout: '[夹具 --gen 失败]\n' + (gen.stdout ?? '') + (gen.stderr ?? ''), stderr: gen.stderr ?? '' };
    }
    if (options.withRogue) {
      // 红触发点（夹具 --gen 之后布防）：面树内、两份清单都未登记
      //   （sync 只清点 src/{electron,hud,world} ⇒ 不会被登记/清除）⇒ 复验的 --check 必红。
      const rogueAbs = path.join(tree, 'src', 'app', 'demo', 'rogue.ts');
      mkdirSync(path.dirname(rogueAbs), { recursive: true });
      writeFileSync(rogueAbs, 'export const rogue = 1;\n');
    }

    // why 剔除 STRATIX_WORLD_PATH：harness 会话环境带真实对端仓路径 ⇒ 子进程继承后
    //   sync 的候选顺序会压过夹具的 fake world（<tree>/stratix-world）⇒ 物化出整个真实 world。
    //   剔掉后 sync 稳定落自动候选位，fake 对端仓才有话语权。
    const inheritedEnv = { ...process.env };
    delete inheritedEnv.STRATIX_WORLD_PATH;
    // why --dry-run：接线用例钉的是「复验以其退出码为闸 + 放行后进入计划」，不必真跑 jest。
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', path.join(tree, SCRIPT_REL), '--dry-run', '--rounds', '1'],
      { cwd: tree, encoding: 'utf8', timeout: 120_000, env: inheritedEnv },
    );
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

describe('isolate-replay-check 物化后复验闭环（★ R5 · mission_1798002913055_2）', () => {
  it('接线存在性钉：自动补跑物化的分支必须跟着 backend-face --check 复验调用与中止文案', () => {
    const source = readFileSync(SCRIPT_SRC, 'utf8');
    // 复验命令（参数形与 ensurePreconditions 的补跑命令同构）
    expect(source).toContain("'backend-face.mjs'");
    expect(source).toContain("'--check'");
    // 中止文案与前置注记（审计线索）
    expect(source).toContain('复验闭环');
    expect(source).toContain('物化后复验 backend-face --check 红 ⇒ 中止');
    expect(source).toContain('物化后复验 backend-face --check 绿');
  });

  it('红 ⇒ 中止：面树内未登记文件（src/app/demo/rogue.ts）⇒ 复验红 ⇒ 退出码 2、不进复跑计划', () => {
    const outcome = runReplayScript({ withRogue: true });
    // 环境未备退出码（脚本头部口径：2 = 环境未备 ⇒ 判不了）
    expect(outcome.status).toBe(2);
    expect(outcome.stdout).toContain('复验闭环');
    expect(outcome.stdout).toContain('中止');
    // 判死文案透传（审计：中止原因要能对回面树自检的判死输出）
    expect(outcome.stdout).toContain('归属未知〔源码漂移/未收录〕');
    expect(outcome.stdout).toContain('src/app/demo/rogue.ts');
    // 不带病继续：判定输出不该出现（还在前置体检就中止了）
    expect(outcome.stdout).not.toContain('=== 隔离复跑判定 ===');
  });

  it('绿 ⇒ 放行：sync 物化（fake 对端仓）⇒ 复验过闸（豁免行透传）⇒ 进入 --dry-run 计划、exit 0', () => {
    const outcome = runReplayScript({ withRogue: false });
    expect(outcome.status).toBe(0);
    // 前置注记链：补跑物化 → 复验绿
    expect(outcome.stdout).toContain('已补跑 scripts/sync-dev-fallback.mjs');
    expect(outcome.stdout).toContain('物化后复验 backend-face --check 绿');
    // 豁免可审计行透传（物化登记的 battlefield-task-dialog / planet-bundle 场景件逐条列出）
    expect(outcome.stdout).toContain('已分型豁免');
    expect(outcome.stdout).toContain('- src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts');
    expect(outcome.stdout).toContain('- src/world/planet-bundle/scene-a.ts');
    // 放行进计划：--dry-run 的计划输出出现
    expect(outcome.stdout).toContain('--dry-run：将执行的命令');
  });
});
