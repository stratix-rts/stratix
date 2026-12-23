/**
 * 文件职责：dist **unknown-src 真陈旧残留**语义回归测试（R4 · mission_1797729320629_36 · 评审结论 A）。
 *
 * 钉的是四件事（对着父会话 adversarial 实证现场）：
 *   1. **真陈旧 = fail-loud 特性**：dist 里手造「src 已不在 manifest」的互 require 陈旧对
 *      （stale-a require ./stale-b，各带 .d.ts）⇒ 剪枝 **0 命中**（候选判据只认 manifest 面归属）
 *      + verify 报 world 归属命中 exit 1，**且报错文案带「已知不可自动剪」指引**
 *      （指向 docs/design/dist-prune-unknown-src-semantics.md）——保守语义被显性化；
 *   2. **红来自 verify 不来自 prune**：同夹具单跑 --prune ⇒ exit 0、一个文件不动
 *      （「只能人工删」被钉死，防止有人给 prune 悄悄扩面）；
 *   3. **worker 收敛域不受本结论影响**：同样互 require 的对，只要 src 在 manifest（world 归属）
 *      ⇒ 照旧被迭代剪枝清干净、verify 绿 —— A 结论只影响 unknown-src，不回归 R2 收敛；
 *   4. **A/B 决策钉**：脚本里**不得出现** --prune-unknown 之类的 opt-in 剪枝开关
 *      （结论 A 驳回 B；翻案必须先改评审文档，不能只改脚本）。
 *
 * why 用「临时树跑真脚本」：backend-face.mjs 是脚本（import 即执行子命令分派）且 ROOT 按
 *   自身路径推导 ⇒ 与 tests/contract/backend-face-orphan-map.test.ts 同口径（拷脚本进临时树、
 *   自造小 manifest、软链仓内 node_modules、子进程跑）。夹具帮手与该文件同形（jest 不共享
 *   非 export 帮手，两处各自维护，口径漂移由各自的断言钉住）。
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
const DOC_REL = 'docs/design/dist-prune-unknown-src-semantics.md';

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
  /** manifest 收录的源码文件（归属）；陈旧场景刻意**不收录** stale-*。 */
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
 * 在临时树里跑**真实的** backend-face.mjs（结构与 backend-face-orphan-map.test.ts 同形）。
 */
function runFaceScript(fixture: Fixture, args: string[]): RunOutcome {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-stale-unknown-'));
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
          planSource: 'tests/contract/backend-face-stale-unknown.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files,
        },
        null,
        2,
      ),
    );

    // src/ 必须是**空目录**：面树自校验会把「面树内 manifest 未收录的盘面文件」判成归属未知 ⇒ 报错。
    // 真陈旧场景的语义正是「src 已删 ⇒ 盘上无此文件、manifest 无此条、dist 有残尸」。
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

/** 服务端入口（脚本的 SERVER_ENTRY 口径）。 */
const ENTRY = 'dist/stratix-gateway/index.js';

/**
 * 场景夹具（父会话 adversarial 实证的等价形）：
 *   - stale-a / stale-b：dist/world/objects/ 里互 require 的陈旧对（stale-a require ./stale-b），
 *     各带 .d.ts；对应 src **不在 manifest**（等价于「src 已从仓内删除」）。
 *   - 服务端入口在位且不 require 面产物（真实构建里 gateway 入口与陈旧面产物无关）。
 */
function staleFixture(): Fixture {
  return {
    src: [{ path: 'src/stratix-gateway/index.ts', ownership: 'server' }],
    dist: {
      [ENTRY]: 'exports.entry = 1;\n',
      'dist/world/objects/stale-a.js': "require('./stale-b');\nexports.staleA = 1;\n",
      'dist/world/objects/stale-a.d.ts': 'export declare const staleA: number;\n',
      'dist/world/objects/stale-b.js': 'exports.staleB = 2;\n',
      'dist/world/objects/stale-b.d.ts': 'export declare const staleB: number;\n',
    },
  };
}

/** 对照组夹具：同形互 require 对，但 src 在 manifest（world 归属）⇒ worker 收敛域（R2 已覆盖）。 */
function workerFixture(): Fixture {
  return {
    src: [
      { path: 'src/stratix-gateway/index.ts', ownership: 'server' },
      { path: 'src/world/objects/live-a.ts', ownership: 'stratix-world' },
      { path: 'src/world/objects/live-b.ts', ownership: 'stratix-world' },
    ],
    dist: {
      [ENTRY]: 'exports.entry = 1;\n',
      'dist/world/objects/live-a.js': "require('./live-b');\nexports.liveA = 1;\n",
      'dist/world/objects/live-a.d.ts': 'export declare const liveA: number;\n',
      'dist/world/objects/live-b.js': 'exports.liveB = 2;\n',
      'dist/world/objects/live-b.d.ts': 'export declare const liveB: number;\n',
    },
  };
}

describe('dist unknown-src 真陈旧残留语义（R4 · mission_1797729320629_36 · 结论 A）', () => {
  it('真陈旧互 require 对：剪枝 0 命中 + verify 红，报错文案带「已知不可自动剪」指引', () => {
    const outcome = runFaceScript(staleFixture(), ['--prune', '--verify']);

    // verify 红（fail-loud 是特性）
    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain('产物面仍有 world 归属文件 4 个');
    // ★ R4 新增指引：unknown-src 已知不可自动剪 + 指向评审结论文档
    expect(outcome.stderr).toContain('已知不可自动剪');
    expect(outcome.stderr).toContain('其中 4 个属「已知不可自动剪」');
    expect(outcome.stderr).toContain(DOC_REL);
    // 剪枝 0 命中（候选判据只认 manifest 面归属，unknown-src 不在其内）
    expect(outcome.stdout).toContain('第 1 趟：剪掉 0 个面产物');
    // 一个文件都不动：陈旧对原样留在盘上，等人工处置（保守语义）
    expect(outcome.remaining).toContain('dist/world/objects/stale-a.js');
    expect(outcome.remaining).toContain('dist/world/objects/stale-a.d.ts');
    expect(outcome.remaining).toContain('dist/world/objects/stale-b.js');
    expect(outcome.remaining).toContain('dist/world/objects/stale-b.d.ts');
    // 服务端入口不受牵连
    expect(outcome.remaining).toContain(ENTRY);
  });

  it('红来自 verify 不来自 prune：同夹具单跑 --prune ⇒ exit 0 且零删除', () => {
    const outcome = runFaceScript(staleFixture(), ['--prune']);

    expect(outcome.status).toBe(0);
    expect(outcome.stderr).toBe('');
    expect(outcome.stdout).toContain('剪枝收敛');
    expect(outcome.stdout).toContain('共剪掉 0 个面产物');
    expect(outcome.remaining).toContain('dist/world/objects/stale-a.js');
    expect(outcome.remaining).toContain('dist/world/objects/stale-b.d.ts');
  });

  it('对照组（worker 收敛域）：src 在 manifest 的同形互 require 对照旧被剪净、verify 绿', () => {
    const outcome = runFaceScript(workerFixture(), ['--prune', '--verify']);

    // 结论 A 不改变 worker 场景：manifest 面归属仍是剪枝候选，迭代剪枝清干净
    expect(outcome.status).toBe(0);
    expect(outcome.stderr).toBe('');
    expect(outcome.stdout).toContain('产物面复算通过');
    expect(outcome.stdout).toContain('world 归属命中: 0');
    expect(outcome.remaining).not.toContain('dist/world/objects/live-a.js');
    expect(outcome.remaining).not.toContain('dist/world/objects/live-a.d.ts');
    expect(outcome.remaining).not.toContain('dist/world/objects/live-b.js');
    expect(outcome.remaining).not.toContain('dist/world/objects/live-b.d.ts');
    expect(outcome.remaining).toContain(ENTRY);
    // worker 场景不出现「已知不可自动剪」（那是指引 unknown-src 的专属文案）
    expect(outcome.stderr).not.toContain('已知不可自动剪');
  });

  it('A/B 决策钉：脚本不引入 opt-in 剪枝开关，verify 报错文案指向评审结论文档', () => {
    // 评审文档必须在仓（结论 A 的落点本体）
    expect(() => readFileSync(path.join(ROOT, DOC_REL), 'utf8')).not.toThrow();
    const doc = readFileSync(path.join(ROOT, DOC_REL), 'utf8');
    expect(doc).toContain('结论 A');
    expect(doc).toContain('--prune-unknown');

    const source = readFileSync(SCRIPT_SRC, 'utf8');
    // 报错文案带指引（文案钉）
    expect(source).toContain('已知不可自动剪');
    expect(source).toContain(DOC_REL);
    // 结论 A 钉：不给脚本加 opt-in 开关**接线**（翻案必须先改评审文档，不能只改脚本；
    // 注释里以「不新增…」提及被驳回的选项名属文档说明，不在此限）
    expect(source).not.toContain("wants('--prune-unknown')");
    expect(source).not.toMatch(/pruneUnknown|PRUNE_UNKNOWN/);
  });
});
