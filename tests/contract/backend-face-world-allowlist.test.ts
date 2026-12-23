/**
 * 文件职责：build-face **「运行期必需」口径收窄 + world 显式允许清单**回归测试
 *   （★ R6 · task_1798047484380_9）。
 *
 * 钉的是派单要求的两案 + 两道辅证：
 *   1. **中途态可过**：闭包必需的 world 归属件（server 入口真的 require 它），
 *      在**允许清单里逐条点名**后 ⇒ --prune --verify 绿，且该 world 件留在产物面
 *      （豁免可审计：stdout 逐条列出点名项与理由）；
 *   2. **伪造 world 回流仍判红**：同一个闭包必需 world 件**没有**被点名 ⇒ verify 判红
 *      （入口闭包 world≠0），且报错指向允许清单（要求点名，而非默认放过）；
 *   3. **点名精确**：允许清单点名 A 模块 ⇒ 不会顺带放过 B 模块（防「点名一个、全局放行」）；
 *   4. **产物面里的 world 件（非闭包）仍判红**：只跑 --verify 时，红的是「产物面仍有 world 归属文件」。
 *
 * why 用「临时树跑真脚本」：backend-face.mjs 是脚本（import 即执行子命令分派）且 ROOT 按
 *   自身路径推导 ⇒ 只能把脚本原样搬进临时树再跑（与 backend-face-orphan-map.test.ts 同口径：
 *   jest 不收 scripts/ 下的 .mjs ⇒ 走子进程，不改任何 jest 配置）。
 *
 * why 清单要由夹具自己写：允许清单是**显式点名**的决策面 ⇒ 必须能在夹具里造出
 *   「点了名 / 没点名」两种形态（仓内清单当前为空 ⇒ 钉的是机制，不是某条具体豁免）。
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
/** backend-face.mjs import '../lib/backend-face-classify.ts'（R5 分型模块 + R6 允许清单解析）⇒ 夹具须同形拷贝。 */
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
  /** 允许清单条目（写到临时树的 scripts/repo-split/backend-face-world-allowlist.json）。 */
  allowlist: Array<{ dist: string; reason?: string }>;
  /** 不写允许清单文件（夹具默认写空清单 ⇒ 零豁免；null = 清单文件缺席 ⇒ 同样零豁免）。 */
  omitAllowlistFile?: boolean;
}

interface RunOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
  /** 跑完之后临时树里还在的文件（相对**树根**，正斜杠）。 */
  remaining: string[];
}

/** 面树自校验：每个面树至少一个 world 归属文件（脚本 validateFaceTrees 的要求）。 */
function faceTreeProbes(): Array<{ path: string; ownership: Ownership }> {
  return FACE_TREES.map((tree) => ({
    path: `${tree}__tree-probe.ts`,
    ownership: 'stratix-world' as Ownership,
  }));
}

/**
 * 在临时树里跑**真实的** backend-face.mjs。
 * 临时树结构：scripts/repo-split/{backend-face.mjs,face-prune.mjs,manifest.json,允许清单}
 *   + scripts/lib/backend-face-classify.ts + src/ + dist/ + node_modules 软链。
 */
function runFaceScript(fixture: Fixture, args: string[]): RunOutcome {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-world-allowlist-'));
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
          planSource: 'tests/contract/backend-face-world-allowlist.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files,
        },
        null,
        2,
      ),
    );

    // 允许清单（显式点名面）：缺失 ⇒ 零豁免（判死口径不放宽）。
    if (!fixture.omitAllowlistFile) {
      writeFileSync(
        path.join(scriptDir, 'backend-face-world-allowlist.json'),
        JSON.stringify(
          { schemaVersion: 1, entries: fixture.allowlist },
          null,
          2,
        ),
      );
    }

    // src/ 必须是**空目录**：面树自校验会把「面树内 manifest 未收录的盘面文件」判成归属未知 ⇒ 报错。
    mkdirSync(path.join(tree, 'src'), { recursive: true });

    // 脚本 require('typescript')（createRequire 从脚本自身位置解析）⇒ 软链仓内 node_modules。
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

    for (const [rel, content] of Object.entries(fixture.dist)) {
      const abs = path.join(tree, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }

    // --no-warnings：backend-face.mjs import 分型模块（node 23 类型剥离）⇒ 子进程 stderr 带
    //   ExperimentalWarning 噪声；断言钉的是「无错误输出」⇒ 夹具侧滤噪。
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', path.join(scriptDir, 'backend-face.mjs'), ...args],
      { cwd: tree, encoding: 'utf8', timeout: 120_000 },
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
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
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
 * 场景夹具：
 *   - legit：world 归属，**被服务端入口 require**（= 闭包必需的 world 件 = 中途态）；
 *   - other：world 归属，同被入口 require（用于钉「点名精确」）；
 *   - smuggled：world 归属，**无人 require**（= 产物面里的 world 回流件）。
 */
function scenarioFixture(): Fixture {
  return {
    src: [
      { path: 'src/stratix-gateway/index.ts', ownership: 'server' },
      { path: 'src/world/legit.ts', ownership: 'stratix-world' },
      { path: 'src/world/other.ts', ownership: 'stratix-world' },
      { path: 'src/world/smuggled.ts', ownership: 'stratix-world' },
    ],
    dist: {
      [ENTRY]: "require('../world/legit.js');\nexports.entry = 1;\n",
      'dist/world/legit.js': 'exports.legit = 1;\n',
      'dist/world/legit.d.ts': 'export declare const legit: number;\n',
      'dist/world/other.js': 'exports.other = 1;\n',
      'dist/world/other.d.ts': 'export declare const other: number;\n',
      'dist/world/smuggled.js': 'exports.smuggled = 1;\n',
    },
    allowlist: [],
  };
}

describe('build-face「运行期必需」口径 + world 显式允许清单（★ R6 · task_1798047484380_9）', () => {
  it('中途态（闭包必需的 world 件已逐条点名）⇒ --prune --verify 绿，且豁免可审计', () => {
    const fixture = scenarioFixture();
    fixture.allowlist = [{ dist: 'dist/world/legit.js', reason: '入口确实 require 它（中途态）' }];
    const outcome = runFaceScript(fixture, ['--prune', '--verify']);

    expect(outcome.stderr).toBe('');
    expect(outcome.status).toBe(0);
    expect(outcome.stdout).toContain('产物面复算通过');
    // 豁免必须**可审计**：逐条列出点名项与理由（不许静默跳过）。
    expect(outcome.stdout).toContain('允许清单点名豁免');
    expect(outcome.stdout).toContain('dist/world/legit.js');
    expect(outcome.stdout).toContain('入口确实 require 它（中途态）');
    // 闭包必需的 world 件留在产物面（没被剪掉）。
    expect(outcome.remaining).toContain('dist/world/legit.js');
    expect(outcome.remaining).toContain('dist/world/legit.d.ts');
  });

  it('伪造 world 回流仍判红：闭包必需但未点名 ⇒ 入口闭包 world≠0 + 指向允许清单', () => {
    const outcome = runFaceScript(scenarioFixture(), ['--prune', '--verify']);

    expect(outcome.status).toBe(1);
    // 红来自 verify（不是 prune 失败）：闭包里的 world 件未点名。
    expect(outcome.stderr).toContain('入口闭包 world≠0');
    expect(outcome.stderr).toContain('dist/world/legit.js');
    // 报错指向允许清单 ⇒ 要求「逐条点名」，而不是默认放过。
    expect(outcome.stderr).toContain('scripts/repo-split/backend-face-world-allowlist.json');
    expect(outcome.stderr).toContain('逐条点名');
    // 产物面扫描同样报出来（world 命中不为 0）。
    expect(outcome.stdout).toContain('world 归属命中: 2');
  });

  it('点名精确：点名 A 模块不会顺带放过 B 模块（防「点名一个、全局放行」）', () => {
    const fixture = scenarioFixture();
    // 让入口同时 require legit 与 other。
    fixture.dist[ENTRY] =
      "require('../world/legit.js');\nrequire('../world/other.js');\nexports.entry = 1;\n";
    fixture.allowlist = [{ dist: 'dist/world/legit.js', reason: '只点 legit' }];
    const outcome = runFaceScript(fixture, ['--prune', '--verify']);

    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain('入口闭包 world≠0（1 个）');
    expect(outcome.stderr).toContain('dist/world/other.js');
    expect(outcome.stderr).not.toContain('dist/world/legit.js');
  });

  it('产物面里的 world 件（非闭包必需）：只跑 --verify 时仍判红', () => {
    // 夹具去掉入口对 world 的 require ⇒ 闭包干净，但产物面里躺着一个 world 归属件。
    const fixture = scenarioFixture();
    fixture.dist[ENTRY] = 'exports.entry = 1;\n';
    const outcome = runFaceScript(fixture, ['--verify']);

    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain('产物面仍有 world 归属文件');
    expect(outcome.stderr).toContain('dist/world/smuggled.js');
  });

  it('接线钉：留存判据取入口闭包、允许清单逐条点名、入口不在位拒绝盲剪', () => {
    const source = readFileSync(SCRIPT_SRC, 'utf8');

    // 留存判据 = server 入口闭包 ∪ 允许清单点名的模块族（不再是 dist 全局 require 图）。
    expect(source).toContain('computeEntryClosure(SERVER_ENTRY)');
    expect(source).not.toContain('computeRequiredSet(ROOT, distFiles)');
    expect(source).toContain('worldAllowlist');
    expect(source).toContain("from '../lib/backend-face-classify.ts'");
    // 允许清单缺失 ⇒ 零豁免（判死口径不放宽）。
    expect(source).toContain('WORLD_ALLOWLIST_PATH');
    expect(source).toContain('buildWorldAllowlistMap');
    // 入口不在位 ⇒ 拒绝盲剪（留存判据无根时不许乱剪）。
    expect(source).toContain('剪枝拒绝执行：server 入口');
  });
});
