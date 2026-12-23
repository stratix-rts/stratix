/**
 * 文件职责：build-face **孤儿 map（\\*.map）收口**回归测试（R3 · mission_1797736736583_10）。
 *
 * 钉的是四件事（每条都对着事故现场的真实口径）：
 *   1. **孤儿 map 被剪**：dist 里预置「无宿主」的 `*.d.ts.map` / `*.js.map`
 *      （宿主产物早已被剪掉，只剩源映射）⇒ 剪枝后 **verify 转绿**（不再误红发版闸）；
 *   2. **宿主被剪 ⇒ 同名/对应 .map 同剪**：宿主产物与它的 map **同一趟**被剪；
 *   3. **正常产物（有宿主）的 map 不被误剪**：运行期必需的模块及其 map、服务端产物的 map 全部在位；
 *   4. **classify 归属链**：`*.map` 按「去 .map 后缀的产物归属」判
 *      （x.d.ts.map → x.d.ts → x.ts），**不再走面树兜底** ⇒
 *      源码已从仓内删除的孤儿 map 不再被误判成 world（verify 单独跑也不红）。
 *
 * why 用「临时树跑真脚本」而不是 import：
 *   `scripts/repo-split/backend-face.mjs` 是**脚本**（import 即执行子命令分派），
 *   且它的 ROOT 是按**自身路径**推出来的（path.resolve(SCRIPT_DIR, '..', '..')）
 *   ⇒ 想在隔离目录里验真实行为，只能把脚本 + face-prune.mjs + manifest.json 原样搬进临时树再跑。
 *   （jest 不收 scripts/ 下的 .mjs ⇒ 与 tests/contract/cli-face.test.ts、tests/contract/backend-face-prune.test.ts 同口径：
 *   走子进程，不改任何 jest 配置。）
 *
 * why manifest 用自造的小清单：真实清单有 618 个 world 归属文件，夹具只需要
 *   「每个面树至少一个 world 文件」（脚本的面树自校验要求）+ 场景用到的那几个 ⇒ 小清单跑得快、读得懂。
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT_SRC = path.join(ROOT, 'scripts', 'repo-split', 'backend-face.mjs');
const CORE_SRC = path.join(ROOT, 'scripts', 'repo-split', 'face-prune.mjs');
/** backend-face.mjs import '../lib/backend-face-classify.ts'（R5 分型模块）⇒ 夹具须同形拷贝。 */
const CLASSIFY_SRC = path.join(ROOT, 'scripts', 'lib', 'backend-face-classify.ts');

/** 脚本内声明的面树（口径同 backend-face.mjs 的 FACE_TREES）——每个面树至少一个 world 归属文件。 */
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

type Ownership = 'server' | 'stratix-world' | 'contracts';

interface ManifestFile {
  path: string;
  ownership: Ownership;
}

interface Fixture {
  /** manifest 收录的源码文件（归属）。 */
  src: Array<{ path: string; ownership: Ownership }>;
  /** dist 里的产物（相对临时树根）。 */
  dist: Record<string, string>;
}

interface RunOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
  /** 跑完之后临时树里还在的文件（相对临时树根，正斜杠）。 */
  remaining: string[];
}

/** 面树自校验：每个面树至少一个 world 归属文件（脚本 validateFaceTrees 的要求）。 */
function faceTreeProbes(): Array<{ path: string; ownership: Ownership }> {
  return FACE_TREES.map((tree) => ({ path: `${tree}__tree-probe.ts`, ownership: 'stratix-world' as Ownership }));
}

/**
 * 在临时树里跑**真实的** backend-face.mjs。
 * 临时树结构：scripts/repo-split/{backend-face.mjs,face-prune.mjs,manifest.json} + src/ + dist/ + node_modules 软链。
 */
function runFaceScript(fixture: Fixture, args: string[]): RunOutcome {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-orphan-map-'));
  try {
    const scriptDir = path.join(tree, 'scripts', 'repo-split');
    mkdirSync(scriptDir, { recursive: true });
    cpSync(SCRIPT_SRC, path.join(scriptDir, 'backend-face.mjs'));
    cpSync(CORE_SRC, path.join(scriptDir, 'face-prune.mjs'));
    mkdirSync(path.join(tree, 'scripts', 'lib'), { recursive: true });
    cpSync(CLASSIFY_SRC, path.join(tree, 'scripts', 'lib', 'backend-face-classify.ts'));

    const files = [...faceTreeProbes(), ...fixture.src];
    const counts = { total: files.length, server: 0, 'stratix-world': 0, contracts: 0 };
    for (const file of files) counts[file.ownership] += 1;
    writeFileSync(
      path.join(scriptDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          planSource: 'tests/contract/backend-face-orphan-map.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files,
        },
        null,
        2,
      ),
    );

    // src/ 必须是**空目录**：面树自校验会把「面树内 manifest 未收录的盘面文件」判成归属未知 ⇒ 报错。
    mkdirSync(path.join(tree, 'src'), { recursive: true });

    // 脚本 require('typescript')（createRequire 从脚本自身位置解析）⇒ 软链仓内 node_modules。
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

    for (const [rel, content] of Object.entries(fixture.dist)) {
      const abs = path.join(tree, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }

    // --no-warnings：R5 起 backend-face.mjs import 分型模块（node 23 类型剥离）⇒
    //   子进程 stderr 带 ExperimentalWarning 噪声；断言钉的是「无错误输出」⇒ 夹具侧滤噪。
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', path.join(scriptDir, 'backend-face.mjs'), ...args],
      { cwd: tree, encoding: 'utf8', timeout: 60_000 },
    );

    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      remaining: listFiles(tree),
    };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

/** 临时树里现存的全部文件（相对**树根**，正斜杠）。 */
function listFiles(root: string, dir = root, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      listFiles(root, abs, acc);
    } else if (entry.isFile()) {
      acc.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  return acc.sort();
}

/** 服务端入口（脚本的 SERVER_ENTRY 口径）—— require 面模块的 keep.js。 */
const ENTRY = 'dist/stratix-gateway/index.js';

/**
 * 场景夹具：
 *   - orphan-map      ：world 源码，dist 里**只有 map 没有宿主**（孤儿 map）
 *   - doomed          ：world 源码，宿主产物 + map 都在，但运行期没人 require ⇒ 宿主与 map 同剪
 *   - keep            ：**contracts** 源码（面树内的下沉 shim，与仓内现实同形），宿主产物 + map 都在，
 *                       被服务端入口 require ⇒ 全留（verify 的 world=0 只拦 world 归属，不拦 contracts）
 *   - server/util     ：server 源码，宿主产物 + map 都在 ⇒ 不归面剪枝管 ⇒ 全留
 */
function scenarioFixture(): Fixture {
  return {
    src: [
      { path: 'src/world/orphan-map.ts', ownership: 'stratix-world' },
      { path: 'src/world/doomed.ts', ownership: 'stratix-world' },
      { path: 'src/world/keep.ts', ownership: 'contracts' },
      { path: 'src/server/util.ts', ownership: 'server' },
    ],
    dist: {
      // ① 孤儿 map：宿主产物不存在（上一时代遗留）
      'dist/world/orphan-map.js.map': '{"version":3}',
      'dist/world/orphan-map.d.ts.map': '{"version":3}',
      // ② 宿主会被剪（无人 require）⇒ 宿主与 map 同剪
      'dist/world/doomed.js': 'exports.doomed = 1;\n',
      'dist/world/doomed.d.ts': 'export declare const doomed: number;\n',
      'dist/world/doomed.js.map': '{"version":3}',
      'dist/world/doomed.d.ts.map': '{"version":3}',
      // ③ 运行期必需 ⇒ 宿主与 map 全留
      [ENTRY]: "require('../world/keep.js');\nexports.entry = 1;\n",
      'dist/world/keep.js': 'exports.keep = 1;\n',
      'dist/world/keep.d.ts': 'export declare const keep: number;\n',
      'dist/world/keep.js.map': '{"version":3}',
      'dist/world/keep.d.ts.map': '{"version":3}',
      // ④ 服务端产物（不归面剪枝管）⇒ 宿主与 map 全留
      'dist/server/util.js': 'exports.util = 1;\n',
      'dist/server/util.js.map': '{"version":3}',
    },
  };
}

/** 断言脚本跑绿；失败时把脚本自己的输出带上（不然只看得到 exit code）。 */
function expectGreen(outcome: RunOutcome): void {
  if (outcome.status !== 0) {
    throw new Error(
      `期望 exit 0，实际 ${outcome.status}\n--- stdout ---\n${outcome.stdout}\n--- stderr ---\n${outcome.stderr}`,
    );
  }
}

describe('build-face 孤儿 map 收口（R3 · mission_1797736736583_10）', () => {
  it('孤儿 map（宿主缺失）被剪掉 ⇒ 剪枝后 verify 转绿', () => {
    const outcome = runFaceScript(scenarioFixture(), ['--prune', '--verify']);

    expect(outcome.stderr).toBe('');
    expectGreen(outcome);
    expect(outcome.stdout).toContain('产物面复算通过');
    expect(outcome.stdout).toContain('world 归属命中: 0');

    // 孤儿 map 与「宿主会被剪」的模块产物全部消失
    expect(outcome.remaining).not.toContain('dist/world/orphan-map.js.map');
    expect(outcome.remaining).not.toContain('dist/world/orphan-map.d.ts.map');
    expect(outcome.remaining).not.toContain('dist/world/doomed.js');
    expect(outcome.remaining).not.toContain('dist/world/doomed.d.ts');
  });

  it('宿主被剪 ⇒ 同名/对应 .map 同剪（同一趟剪掉，不留半拉子）', () => {
    const outcome = runFaceScript(scenarioFixture(), ['--prune', '--verify']);

    expectGreen(outcome);
    // 第 1 趟就把「宿主 + 它的两个 map」一起剪掉（6 = doomed 的 4 个 + 孤儿 map 的 2 个）⇒ 同生命周期
    const firstPass = outcome.stdout.split('\n').find((line) => line.includes('第 1 趟')) ?? '';
    expect(firstPass).toBe('第 1 趟：剪掉 6 个面产物');
    // 剪枝收敛行里能看到具体文件（宿主与其 map 在同一批里）
    const summary = outcome.stdout.split('\n').find((line) => line.includes('剪枝收敛')) ?? '';
    expect(summary).toContain('dist/world/doomed.js');
    expect(summary).toContain('dist/world/doomed.d.ts');
    expect(summary).toContain('dist/world/doomed.js.map');
    expect(summary).toContain('dist/world/doomed.d.ts.map');
    expect(outcome.remaining).not.toContain('dist/world/doomed.js.map');
    expect(outcome.remaining).not.toContain('dist/world/doomed.d.ts.map');
  });

  it('正常产物（有宿主）的 map 不被误剪：运行期必需模块（contracts shim）+ 服务端产物的 map 全留', () => {
    const outcome = runFaceScript(scenarioFixture(), ['--prune', '--verify']);

    expectGreen(outcome);
    expect(outcome.remaining).toContain('dist/world/keep.js');
    expect(outcome.remaining).toContain('dist/world/keep.d.ts');
    expect(outcome.remaining).toContain('dist/world/keep.js.map');
    expect(outcome.remaining).toContain('dist/world/keep.d.ts.map');
    expect(outcome.remaining).toContain('dist/server/util.js');
    expect(outcome.remaining).toContain('dist/server/util.js.map');
  });

  it('classify：*.map 按宿主产物归属归属，源码已删除的孤儿 map 不再被面树兜底判成 world', () => {
    // 只跑 --verify（不剪枝）⇒ 钉的是 **classify 归属口径**本身。
    // 夹具只放「源码不在 manifest 里」的孤儿 map（源码已从仓内删除）：
    //   旧口径：map 自身路径落进面树前缀 ⇒ 兜底判 world ⇒ verify 误红；
    //   新口径：先还原宿主产物 ⇒ src/world/deleted-source.ts 不在 manifest ⇒ 归属未知 ⇒ 不红。
    const fixture: Fixture = {
      src: [],
      dist: {
        'dist/world/deleted-source.js.map': '{"version":3}',
        'dist/world/deleted-source.d.ts.map': '{"version":3}',
      },
    };

    const outcome = runFaceScript(fixture, ['--verify']);

    expectGreen(outcome);
    expect(outcome.stdout).toContain('world 归属命中: 0');
    expect(outcome.stdout).toContain('产物面复算通过');
  });

  it('classify：宿主是 world 归属的 map 仍按 world 判（不被新口径放过）', () => {
    // 孤儿 map 的宿主源码在 manifest 里是 world 归属 ⇒ 剪枝前必须被 verify 判成 world 命中
    const outcome = runFaceScript(scenarioFixture(), ['--verify']);

    expect(outcome.status).toBe(1);
    expect(outcome.stdout).toContain('world 归属命中:');
    expect(outcome.stderr).toContain('产物面仍有 world 归属文件');
  });

  it('脚本接线：classify 走宿主产物归属链 + 剪枝带 map 留存判据', () => {
    const source = readFileSync(SCRIPT_SRC, 'utf8');

    // classify 对 *.map 先还原宿主产物再走归属链
    expect(source).toContain("rel.endsWith('.map')");
    expect(source).toContain("artifact.replace(/\\.d\\.ts$/, '.ts')");
    // map 不再走面树兜底
    expect(source).toContain("if (isMap) return { src, ownership: 'unknown', manifestHit: false };");
    // 剪枝的留存判据带 map 附属产物（map 与宿主同生命周期）
    expect(source).toContain('computeRetainedSet');
    expect(source).toContain('computeRequired: (_rootDir, files) => computeRetainedSet(files)');
    // 孤儿 map 判定：宿主缺失 + 宿主路径落在面树
    expect(source).toContain('isFaceCandidate');
  });
});
