/**
 * 文件职责：--verify 命中「manifest 未收录的 world 新产物」时的**再生命令指引**回归测试
 *   （R7 · task_1798342079287_3 · 指引面缺口修复）。
 *
 * 实证（2026-12-27 起服实录，父会话运维日志）：world 仓 12-26 新件
 *   （src/hud/components/replay/now-card.*）合并后，主仓 scripts/repo-split/manifest.json
 *   停在 12-22 口径 ⇒ `npm run build:backend` 编译零错，但链尾
 *   `node scripts/repo-split/backend-face.mjs --prune --verify` 对 dist 里新发射的 world
 *   归属产物 fail-loud：「产物面仍有 world 归属文件 2 个」⇒ start:verified 预检拒起。
 *   旧文案只说「人工删除后重跑」与「补 manifest 重跑」，没给「怎么补」的一键命令与成因判断。
 *
 * 钉的是三件事：
 *   1. **新指引行存在**：unknown-src 命中时 stderr 必须带再生命令全文
 *      `node scripts/repo-split/gen-manifest.mjs` 与成因句
 *      （dist 里有而 manifest 无 ⇒ 先按盘面前进处理：再生后重跑构建）；
 *   2. **R4 文案不回退**：同一命中里「已知不可自动剪」+ runbook
 *      （docs/design/dist-prune-unknown-src-semantics.md）仍逐字在位 —— 指引是**追加**，
 *      不是替换；fail-loud 与剪枝 0 命中的保守语义同场钉死（manifest 之外不自动动）；
 *   3. **源码钉**：指引行的再生命令与 runbook 落在脚本源码里（防措辞漂移），
 *      且不引入 opt-in 剪枝开关（结论 A 的 A/B 决策钉不被本单破坏）。
 *
 * why 用「临时树跑真脚本」：backend-face.mjs 是脚本（import 即执行子命令分派）且 ROOT 按
 *   自身路径推导 ⇒ 与 tests/contract/backend-face-stale-unknown.test.ts 同口径（拷脚本进
 *   临时树、自造小 manifest、软链仓内 node_modules、子进程跑）。夹具帮手与该文件同形
 *   （jest 不共享非 export 帮手，两处各自维护，口径漂移由各自的断言钉住）。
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
/** 再生命令全文（manifest 本体只许生成器再生；文案与脚本里同一串）。 */
const REGEN_CMD = 'node scripts/repo-split/gen-manifest.mjs';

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
  /** manifest 收录的源码文件（归属）；新产物场景刻意**不收录** now-card（manifest 停在旧口径）。 */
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
 * 在临时树里跑**真实的** backend-face.mjs（结构与 backend-face-stale-unknown.test.ts 同形）。
 */
function runFaceScript(fixture: Fixture, args: string[]): RunOutcome {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-regen-hint-'));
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
          planSource: 'tests/contract/backend-face-manifest-regen-hint.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files,
        },
        null,
        2,
      ),
    );

    // src/ 保持**空目录**（12-27 实录的盘面形状）：world 新件物理出树、只在对端仓 tracked，
    //   主仓 collectSrcFiles 看不见它 ⇒ 面树自检零漂移报错，红**只来自 verify** 的 unknown-src 命中。
    //   这正是「manifest 未收录的 world 新产物」与 R4「真陈旧残留」在主仓检出里同形的原因，
    //   也是新指引把「先再生、再生后仍命中才走 runbook」定为判别步的理由。
    mkdirSync(path.join(tree, 'src'), { recursive: true });

    // 脚本 require('typescript')（createRequire 从脚本自身位置解析）⇒ 软链仓内 node_modules。
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

    for (const [rel, content] of Object.entries(fixture.dist)) {
      const abs = path.join(tree, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }

    // --no-warnings：backend-face.mjs import 分型模块（node 23 类型剥离）⇒
    //   子进程 stderr 带 ExperimentalWarning 噪声；断言钉的是文案 ⇒ 夹具侧滤噪。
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
 * 场景夹具（12-27 实录的等价形）：manifest 停在旧口径，缺 world 新产物条目。
 *   - now-card.js / now-card.d.ts：dist/hud/components/replay/ 里的新发射产物（面树内、
 *     manifest 未收录 ⇒ classify 面树兜底判 stratix-world）；对应 src 不在 manifest。
 *   - 服务端入口在位且不 require 面产物（实录里 gateway 与新面产物无关）。
 */
function newWorldArtifactFixture(): Fixture {
  return {
    src: [{ path: 'src/stratix-gateway/index.ts', ownership: 'server' }],
    dist: {
      [ENTRY]: 'exports.entry = 1;\n',
      'dist/hud/components/replay/now-card.js': 'exports.nowCard = 1;\n',
      'dist/hud/components/replay/now-card.d.ts': 'export declare const nowCard: number;\n',
    },
  };
}

describe('--verify 命中「manifest 未收录的 world 新产物」的再生命令指引（R7 · task_1798342079287_3）', () => {
  it('fail-loud 不变：verify 红 + 剪枝 0 命中（manifest 之外不自动动）', () => {
    const outcome = runFaceScript(newWorldArtifactFixture(), ['--prune', '--verify']);

    // 门禁零弱化：exit 1 + 命中清单原样报出
    expect(outcome.status).toBe(1);
    expect(outcome.stderr).toContain('产物面仍有 world 归属文件 2 个');
    expect(outcome.stderr).toContain('dist/hud/components/replay/now-card.js');
    // 剪枝 0 命中（候选判据只认 manifest 面归属 ⇒ 新产物不被自动清，必须先再生 manifest）
    expect(outcome.stdout).toContain('第 1 趟：剪掉 0 个面产物');
    // 新产物原样留在盘上（保守语义与 R4 同源）
    expect(outcome.remaining).toContain('dist/hud/components/replay/now-card.js');
    expect(outcome.remaining).toContain('dist/hud/components/replay/now-card.d.ts');
    expect(outcome.remaining).toContain(ENTRY);
  });

  it('新指引行：再生命令全文 + 成因判断句（先再生再重跑构建）', () => {
    const outcome = runFaceScript(newWorldArtifactFixture(), ['--prune', '--verify']);

    // 再生命令全文（「怎么补」的一键命令）
    expect(outcome.stderr).toContain(REGEN_CMD);
    // 成因判断句（成因 + 处置序）
    expect(outcome.stderr).toContain('成因判断');
    expect(outcome.stderr).toContain('盘面在 manifest 再生后前进了');
    expect(outcome.stderr).toContain('再重跑构建');
    // R4 文案不回退：既有指引（人工删除路径 + runbook）仍在同一命中里
    expect(outcome.stderr).toContain('已知不可自动剪');
    expect(outcome.stderr).toContain('其中 2 个属「已知不可自动剪」');
    expect(outcome.stderr).toContain('先核对是否盘面漂移');
    expect(outcome.stderr).toContain(DOC_REL);
  });

  it('源码钉：指引行落在脚本源码里，且不引入 opt-in 剪枝开关', () => {
    const source = readFileSync(SCRIPT_SRC, 'utf8');
    expect(source).toContain(REGEN_CMD);
    expect(source).toContain('成因判断');
    expect(source).toContain(DOC_REL);
    // 结论 A 决策钉不被本单破坏（与 backend-face-stale-unknown.test.ts 同口径）
    expect(source).not.toContain("wants('--prune-unknown')");
    expect(source).not.toMatch(/pruneUnknown|PRUNE_UNKNOWN/);
    // runbook 文档本体必须在仓（指引指得到）
    expect(() => readFileSync(path.join(ROOT, DOC_REL), 'utf8')).not.toThrow();
  });
});
