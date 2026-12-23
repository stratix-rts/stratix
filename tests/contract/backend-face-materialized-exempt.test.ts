/**
 * 文件职责：面树自检「物化副本豁免」**合同用例**（★ R5 · mission_1798002913055_2）。
 *
 * 钉的是三件事（对着 2026-12-23 拒启事故实证现场）：
 *   1. **登记副本 ⇒ 绿 + 可审计豁免清单**：布防一份 dev-fallback 清单已登记的物化副本
 *      （面树内、manifest 未收录）⇒ `backend-face.mjs --check` exit 0，stdout 逐条列出
 *      「物化副本 N 处已分型豁免」（不许静默跳过 —— 审计要能对回 dev-fallback-manifest）；
 *   2. **未登记假漂移 ⇒ 仍判死 + 类型标注**：同树布防一个清单未登记的假漂移文件
 *      ⇒ exit 1，报错文案带〔源码漂移/未收录〕标注 + dev-fallback-manifest 登记指引
 *      （门禁语义不放宽，防「豁免通道」被人反向利用）；
 *   3. **接线钉**：dropped 口径带物化豁免过滤、豁免走分型模块（口径唯一出处）、
 *      清单缺失 ⇒ 空映射 ⇒ 无豁免（判死口径不放宽）。
 *
 * why 用「临时树跑真脚本」：backend-face.mjs 是脚本（import 即执行子命令分派）且 ROOT 按
 *   自身路径推导 ⇒ 与 tests/contract/backend-face-stale-unknown.test.ts 同口径（拷脚本进
 *   临时树、自造小 manifest、软链仓内 node_modules、子进程跑）。夹具帮手与该文件同形
 *   （jest 不共享非 export 帮手，两处各自维护，口径漂移由各自的断言钉住）。
 * why 先 --gen 再 --check：--check 的第一道校验就是「生成区块在位」（缺 ⇒ 红），
 *   夹具的最小 tsconfig 形没有区块 ⇒ 两步流程才对应真实仓「--gen 落区块、--check 守门」的用法。
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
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

/** dev-fallback-manifest.json 的条目形（目标路径 → 来源路径）。 */
interface DevFallbackEntry {
  path: string;
  source: string;
}

interface Fixture {
  /** manifest 收录的源码文件（归属）。 */
  src: Array<{ path: string; ownership: Ownership }>;
  /** dev-fallback 清单登记的物化条目（临时树里的 scripts/repo-split/dev-fallback-manifest.json）。 */
  devFallback: DevFallbackEntry[];
  /** 临时树里额外布防的盘面文件（相对树根，正斜杠）。 */
  extraFiles: Record<string, string>;
}

interface RunOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 面树自校验：每个面树至少一个 world 归属文件（脚本 validateFaceTrees 的要求）。 */
function faceTreeProbes(): Array<{ path: string; ownership: Ownership }> {
  return FACE_TREES.map((tree) => ({ path: `${tree}__tree-probe.ts`, ownership: 'stratix-world' as Ownership }));
}

/** 物化副本的登记形态（清单条目形与 scripts/sync-dev-fallback.mjs 写下的形状同源）。 */
function materializedEntry(rel: string): DevFallbackEntry {
  return { path: rel, source: rel };
}

/**
 * 在临时树里按步骤跑**真实的** backend-face.mjs（结构与 backend-face-stale-unknown.test.ts 同形）。
 * 同一棵树按 steps 顺序跑多组参数（如先 --gen 生成区块再 --check 校验），返回每组结果。
 */
function runFaceScriptSteps(fixture: Fixture, steps: string[][]): RunOutcome[] {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-materialized-'));
  try {
    const scriptDir = path.join(tree, 'scripts', 'repo-split');
    const libDir = path.join(tree, 'scripts', 'lib');
    mkdirSync(scriptDir, { recursive: true });
    mkdirSync(libDir, { recursive: true });
    cpSync(SCRIPT_SRC, path.join(scriptDir, 'backend-face.mjs'));
    cpSync(CORE_SRC, path.join(scriptDir, 'face-prune.mjs'));
    cpSync(CLASSIFY_SRC, path.join(libDir, 'backend-face-classify.ts'));

    const files = [...faceTreeProbes(), ...fixture.src];
    const counts = { total: files.length, server: 0, 'stratix-world': 0, contracts: 0 };
    for (const file of files) counts[file.ownership] += 1;
    writeFileSync(
      path.join(scriptDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          planSource: 'tests/contract/backend-face-materialized-exempt.test.ts (夹具)',
          ownershipValues: ['server', 'stratix-world', 'contracts'],
          counts,
          files,
        },
        null,
        2,
      ),
    );

    // dev-fallback 物化清单（分型豁免的对账输入；缺失 ⇒ 空映射 ⇒ 无豁免）。
    writeFileSync(
      path.join(scriptDir, 'dev-fallback-manifest.json'),
      JSON.stringify({ schemaVersion: 1, worldRoot: 'stratix-world', files: fixture.devFallback }, null, 2),
    );

    // src/ 只含「manifest 收录 ∨ 布防文件」：未登记的面树内文件会被判死（R5 口径维持）。
    for (const file of files) {
      const abs = path.join(tree, file.path);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, 'export const probe = 1;\n');
    }
    for (const [rel, content] of Object.entries(fixture.extraFiles)) {
      const abs = path.join(tree, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }

    // 脚本 require('typescript')（createRequire 从脚本自身位置解析）⇒ 软链仓内 node_modules。
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

    // 根 tsconfig（parseConfigRoots 的输入）——临时树的最小形（include 整棵 src）。
    writeFileSync(
      path.join(tree, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'es2022', module: 'commonjs' }, include: ['src/**/*'] }, null, 2),
    );
    // build 面 tsconfig（生成区块由夹具里的 --gen 步骤写入）。
    writeFileSync(
      path.join(tree, 'tsconfig.build-backend.json'),
      JSON.stringify(
        {
          extends: './tsconfig.json',
          compilerOptions: { outDir: 'dist' },
          exclude: ['node_modules', 'dist', '**/*.test.ts', '**/*.spec.ts'],
        },
        null,
        2,
      ),
    );

    return steps.map((args) => {
      const result = spawnSync(
        process.execPath,
        // --no-warnings：R5 起 import 分型模块（类型剥离）⇒ stderr 带 ExperimentalWarning 噪声 ⇒ 夹具侧滤噪。
        ['--no-warnings', path.join(scriptDir, 'backend-face.mjs'), ...args],
        { cwd: tree, encoding: 'utf8', timeout: 120_000 },
      );
      return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    });
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

/** 单步便捷形（与仓内其它 backend-face 合同测试同签名口径）。 */
function runFaceScript(fixture: Fixture, args: string[]): RunOutcome {
  return runFaceScriptSteps(fixture, [args])[0];
}

/** 服务端入口（脚本的 SERVER_ENTRY 口径的 src 形）。 */
const ENTRY = 'src/stratix-gateway/index.ts';
/** 物化副本布防路径（对 2026-12-23 事故现场的同形：面树内 + manifest 未收录）。 */
const COPY_REL = 'src/world/planet-bundle/scene-a.ts';
/** 假漂移布防路径（清单未登记 ⇒ 必须判死）。 */
const EVIL_REL = 'src/world/planet-bundle/evil.ts';

describe('面树自检物化副本豁免（★ R5 · mission_1798002913055_2）', () => {
  it('登记副本 ⇒ --check 绿且 stdout 逐条输出可审计豁免清单（不许静默跳过）', () => {
    const [gen, check] = runFaceScriptSteps(
      {
        src: [{ path: ENTRY, ownership: 'server' }],
        devFallback: [materializedEntry(COPY_REL)],
        extraFiles: { [COPY_REL]: 'export const sceneA = 1;\n' },
      },
      [['--gen'], ['--check']],
    );

    // --gen 与 --check 两步都绿：豁免行在两步都逐条呈现（可审计，不许静默跳过）
    expect(gen.status).toBe(0);
    expect(gen.stdout).toContain('物化副本 1 处已分型豁免');
    expect(gen.stdout).toContain(`- ${COPY_REL}`);
    expect(check.status).toBe(0);
    expect(check.stdout).toContain('物化副本 1 处已分型豁免');
    expect(check.stdout).toContain(`- ${COPY_REL}`);
    expect(check.stdout).toContain('构建面漂移门禁通过');
    expect(check.stdout).toContain('已分型豁免。');
    // 绿跑不出现判死文案（豁免与判死互斥）
    expect(gen.stderr).not.toContain('归属未知');
    expect(check.stderr).not.toContain('归属未知');
  });

  it('未登记假漂移 ⇒ 仍判死，报错带〔源码漂移/未收录〕类型标注 + 登记指引', () => {
    const outcome = runFaceScript(
      {
        src: [{ path: ENTRY, ownership: 'server' }],
        devFallback: [materializedEntry(COPY_REL)],
        extraFiles: {
          [COPY_REL]: 'export const sceneA = 1;\n',
          [EVIL_REL]: 'export const evil = 1;\n',
        },
      },
      ['--gen'],
    );

    expect(outcome.status).toBe(1);
    // 判死文案（脚本原话形）：「面树 <tree> 内的 <path> 不在 manifest 里 ⇒ 归属未知〔源码漂移/未收录〕…」
    expect(outcome.stderr).toContain(`面树 src/world/ 内的 ${EVIL_REL} 不在 manifest 里`);
    expect(outcome.stderr).toContain('〔源码漂移/未收录〕');
    expect(outcome.stderr).toContain('先补 manifest');
    expect(outcome.stderr).toContain('dev-fallback-manifest 登记');
    // 豁免与判死同树共存：登记的那份仍输出豁免行（可审计），但整体 exit 1。
    expect(outcome.stdout).toContain('物化副本 1 处已分型豁免');
  });

  it('对照组：同树零布防（无副本无漂移）⇒ 绿且无豁免行（豁免不是无条件放行）', () => {
    const [gen, check] = runFaceScriptSteps(
      {
        src: [{ path: ENTRY, ownership: 'server' }],
        devFallback: [],
        extraFiles: {},
      },
      [['--gen'], ['--check']],
    );

    expect(gen.status).toBe(0);
    expect(check.status).toBe(0);
    expect(gen.stdout).not.toContain('已分型豁免');
    expect(check.stdout).not.toContain('已分型豁免');
    expect(check.stderr).not.toContain('归属未知');
  });

  it('接线钉：dropped 口径带物化豁免过滤、豁免走分型模块、清单缺失⇒无豁免', () => {
    // why 源码钉而非行为钉：R5 后「树内未登记文件」在前置校验就判死退出，
    //   roots 阶段的 dropped 只剩「物化副本被树 glob 踢出」一条可豁免路径，
    //   无法在夹具里造出「非物化文件进 dropped 且仍可达 roots 阶段」的独立红场景。
    const source = readFileSync(SCRIPT_SRC, 'utf8');
    // dropped 过滤带物化豁免（★ R5 红点 ~L431-433 的修复本体）
    expect(source).toContain('!materializedTargets.has(r)');
    // 豁免走分型模块（口径唯一出处），不是脚本内自造第二份对账
    expect(source).toContain("from '../lib/backend-face-classify.ts'");
    // 清单缺失 ⇒ 空映射 ⇒ 无豁免（判死口径不放宽）
    expect(source).toContain('DEV_FALLBACK_MANIFEST_PATH');
    // --gen 派生排除面只认 manifest 归属：排除面不因豁免改变区块内容（物化副本靠面树 glob 覆盖）
    expect(source).toContain('function computeExcludeList(manifest, faceSet)');
  });
});
