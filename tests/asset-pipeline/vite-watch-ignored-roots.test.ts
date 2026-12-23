/**
 * 单测：**vite watch 排除清单与探针判定域同源**（@since task_1798051540855_20）。
 *
 * ★ 这条回归守的是什么：
 *   探针的判定域（`EXCLUDED_ROOTS`，tests/asset-pipeline/vite-watch-outcome.ts:37-45）
 *   与真正决定「vite 爬不爬这棵树」的**配置面**（`vite.config.ts` 的
 *   `server.watch.ignored`）是两个**不同的源**。两处不同源 ⇒ 生成目录照旧被
 *   chokidar 爬进 watch 表，探针只能事后如实上报、挡不住。
 *   R2 task_1798002811788_1 的实测基线（reports/weak-model/task_1798011399418_1.md:62）：
 *     `watchedDirs: 687 | leaked: [".tmp-repro",".tmp-repro/jest-226","playwright-report"]`
 *   —— `.tmp-repro` 泄漏副本**在** watch 表里。
 *   mission_1798004740389_5（本单 task_1798051540855_20）把配置面收口到与判定域同源，
 *   本文件把这条同源关系**钉死**：清单漂移（多一条 / 少一条 / 顺序错 / 形态错）
 *   ⇒ 门禁红。
 *
 * ★ 两条钉法（配置面 / 运行时面）：
 *   ① 配置面（静态）：`vite.config.ts` 的 `watch.ignored` 逐条 == 判定域的像
 *      （globstar 前缀 + 仓内目录 + 子树后缀，顺序敏感）。why 静态也要钉：清单是
 *      「写给未来的人看的」，少写一条 = 判定域扩了族而 watch 面没跟上
 *      （本单收口的正是这个缺口）。
 *   ② 运行时面（可执行）：真起 vite dev server（探针），把 `.tmp-repro` 泄漏树
 *      布防在**盘上** ⇒ 断言它**不在** watchedDirs 里（watch.ignored 真排除）。
 *      why 运行时必须走探针而不是读源码：源码里有 glob ≠ 规则进了 vite 配置
 *      ≠ chokidar 认这个 glob —— 三件事（与 vite-watch-ignores.test.ts 同一 doctrine）。
 *
 * ★ why 清单**不**从 `tests/` 里 import（why 物理上仍是两份字面量）：
 *   `vite.config.ts` 是 **stratix-world 面**的仓根文件（scripts/repo-split/
 *   world-face.mjs 的 WORLD_ROOT_FILES），主仓这份是「零删除红线下的过渡件」，
 *   与 world 仓那份逐字对齐（实测 diff 为空）；world 仓 **tracked 文件里没有
 *   tests/**（`git -C <world> ls-files tests/` 为空）⇒ 配置面一旦 import
 *   `tests/asset-pipeline/*`，主仓这份就再也不能逐字镜像回 world，
 *   而真正起 dev server 的又是 world 那份（scripts/dev.mjs 的
 *   `--config <worldRoot>/vite.config.ts`）⇒ 修复会「只活在一半仓里」。
 *   所以物理上保留两份字面量，**语义上的单一事实源由本文件钉死**：
 *   清单 ≡ 判定域的像 ⇒ 漂移必红。同源关系因此是「机器可验的」而不是「靠自觉的」。
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { EXCLUDED_ROOTS, PROBE_OUTCOME_LINE_RE, PROBE_OUTCOME_MARKER } from './vite-watch-outcome';
import type { ProbeOutcome } from './vite-watch-outcome';

const REPO_ROOT = resolve(__dirname, '../..');
const VITE_CONFIG_PATH = join(REPO_ROOT, 'vite.config.ts');
const PROBE_SCRIPT = join(REPO_ROOT, 'tests', 'asset-pipeline', 'vite-watch-probe.ts');
const TSX_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/**
 * 期望的排除清单 = 判定域逐条映射成「globstar 前缀 + 仓内目录 + 子树后缀」
 * （顺序 = EXCLUDED_ROOTS 顺序）。
 * ★ 这就是「同源」的**形式化定义**：配置面是判定域的像，不是另一份手抄的表。
 */
const EXPECTED_IGNORED_GLOBS = EXCLUDED_ROOTS.map((root) => `**/${root}/**`);

/**
 * 从 `vite.config.ts` 源码里抠出 `server.watch.ignored` 的字面量清单。
 * why 用括号配平而不是正则贪婪：清单里带注释（每条都有 why），配平能只取字面量。
 */
function parseIgnoredGlobs(source: string): string[] {
  const watchAt = source.indexOf('watch: {');
  if (watchAt < 0) {
    throw new Error('vite.config.ts 里找不到 server.watch 块 —— 口径变了？');
  }
  const openAt = source.indexOf('ignored: [', watchAt);
  if (openAt < 0) {
    throw new Error('vite.config.ts 的 server.watch 里没有 ignored 清单 —— 口径变了？');
  }
  const listStart = source.indexOf('[', openAt);
  let depth = 0;
  let listEnd = -1;
  for (let index = listStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === '[') {
      depth += 1;
    } else if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        listEnd = index;
        break;
      }
    }
  }
  if (listEnd < 0) {
    throw new Error('vite.config.ts 的 watch.ignored 清单括号不配平 —— 口径变了？');
  }
  const body = source.slice(listStart + 1, listEnd);
  return [...body.matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

/** 从探针 stdout 里找结果标记行（正则单一事实源在共享契约模块）。 */
function findOutcomeLine(stdout: string): string | undefined {
  return stdout.split('\n').find((candidate) => PROBE_OUTCOME_LINE_RE.test(candidate));
}

describe('vite watch 排除清单与探针判定域同源（task_1798051540855_20）', () => {
  const source = readFileSync(VITE_CONFIG_PATH, 'utf-8');

  test('配置面的排除清单 = 判定域 EXCLUDED_ROOTS 的逐条像（顺序敏感）', () => {
    expect(parseIgnoredGlobs(source)).toEqual(EXPECTED_IGNORED_GLOBS);
  });

  test('每条排除都带 globstar 前缀与子树后缀（chokidar 剪整棵的前提）', () => {
    // why 形态也是契约的一部分：
    //   · `**/` 前缀 —— chokidar 的 ignored 匹配的是**绝对路径**，缺了前缀
    //     就匹配不到仓内的目录（仓根就在 `/…/<repo>/` 下）。
    //   · `/**` 后缀 —— 同时命中目录**本身**，chokidar 才能整棵剪掉
    //     （目录不进 ⇒ 里面的文件自然也不会被 watch）。
    for (const glob of EXPECTED_IGNORED_GLOBS) {
      expect(glob.startsWith('**/')).toBe(true);
      expect(glob.endsWith('/**')).toBe(true);
      // 中段就是判定域里的仓内相对目录（不带前导斜杠、不带盘符）。
      expect(glob.slice(3, -3)).toMatch(/^[^/][^:]*$/);
    }
  });

  test('本单收口的四条同族目录在清单里（不许被悄悄删掉）', () => {
    // 这四条就是 R2 申报的 watchedDirs 缺口面（生成型目录同族）。
    for (const root of ['.tmp-repro', 'coverage', 'playwright-report', 'test-results'] as const) {
      expect(EXPECTED_IGNORED_GLOBS).toContain(`**/${root}/**`);
      expect(EXCLUDED_ROOTS).toContain(root);
    }
  });

  test('配置面不从 tests/ 引入（清单自包含 ⇒ world 面可逐字镜像）', () => {
    // why 这条是硬约束不是洁癖：vite.config.ts 是 world 面仓根文件，
    //   world 仓 tracked 文件里没有 tests/ ⇒ 一旦 import tests/，
    //   主仓这份就与 world 那份**结构分叉**，修复会「只活在一半仓里」。
    expect(source).not.toMatch(/from\s+['"][^'"]*\/tests\//);
  });
});

describe('R2 缺口收口：.tmp-repro 泄漏树在盘上，却不进 vite 的 watch 表（task_1798051540855_20）', () => {
  const LEAK_PLANT_PARENT = join(REPO_ROOT, '.tmp-repro');
  let probeReproRoot: string | null = null;
  let plantedTree: string | null = null;
  let outcome: ProbeOutcome;

  beforeAll(() => {
    // ① 布防一棵**像 R2 那样**的泄漏副本子树：`<repo>/.tmp-repro/probe-repro-<mkdtemp>/
    //   layout-<mkdtemp>/dist/chunk-*/chunk.js`（整仓副本的 dist/ 产物形态）。
    //   why 放在**自有命名域**（task_1798013038998_7 的纪律：谁的孩子谁抱走）：
    //   `.tmp-repro/jest-226/` 是 task-engine 集成夹具的地盘，本文件永不碰。
    mkdirSync(LEAK_PLANT_PARENT, { recursive: true });
    probeReproRoot = mkdtempSync(join(LEAK_PLANT_PARENT, 'probe-repro-'));
    const layoutRoot = mkdtempSync(join(probeReproRoot, 'layout-'));
    const fakeDist = join(layoutRoot, 'dist');
    mkdirSync(fakeDist, { recursive: true });
    for (let index = 0; index < 100; index += 1) {
      const chunkDir = join(fakeDist, `chunk-${String(index).padStart(5, '0')}`);
      mkdirSync(chunkDir, { recursive: true });
      writeFileSync(join(chunkDir, 'chunk.js'), `// 泄漏副本占位 ${index}\n`, 'utf-8');
    }
    plantedTree = layoutRoot;

    // ② 带着泄漏树跑探针（真起 vite dev server，读它 watcher 的实际监听表）。
    const result = spawnSync(TSX_BIN, [PROBE_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const stdout = result.stdout ?? '';
    if (result.status !== 0) {
      throw new Error(
        `泄漏布防（${plantedTree}）下探针退出码 ${result.status}：\n${result.stderr ?? ''}\n${stdout.slice(-4000)}`,
      );
    }
    const line = findOutcomeLine(stdout);
    if (!line) {
      throw new Error(
        `泄漏布防下探针没有输出结果标记：\n${result.stderr ?? ''}\n${stdout.slice(-4000)}`,
      );
    }
    outcome = JSON.parse(line.slice(PROBE_OUTCOME_MARKER.length)) as ProbeOutcome;
  }, 200000);

  test('泄漏副本**确实在盘上**（不然「不在 watch 表」就是自己骗自己）', () => {
    expect(plantedTree).not.toBeNull();
    expect(existsSync(plantedTree as string)).toBe(true);
    expect(readdirSync(plantedTree as string).length).toBeGreaterThan(0);
  });

  test('.tmp-repro 泄漏树**不在** watchedDirs 里（watch.ignored 真排除 —— R2 缺口的收口形态）', () => {
    // R2 收口前的形态：`.tmp-repro` 泄漏副本**在** watchedDirs 里
    //   （基线 reports/weak-model/task_1798011399418_1.md:62）。
    // 收口后：整棵子树不进 watch 表。
    const watchedUnderLeak = outcome.watchedDirs.filter(
      (dir) => dir === '.tmp-repro' || dir.startsWith('.tmp-repro/'),
    );
    expect(watchedUnderLeak).toEqual([]);
  });

  test('判定域如实上报：leaked 里也没有 .tmp-repro（判定域未收窄，watch 面干净了）', () => {
    // why 判定域**不许**跟着收窄：EXCLUDED_ROOTS 仍覆盖这族目录（真出现泄漏时
    //   仍要被抓出来上报）；变的是 watch 面，不是判据。
    const leakedUnderLeak = outcome.leaked.filter(
      (dir) => dir === '.tmp-repro' || dir.startsWith('.tmp-repro/'),
    );
    expect(leakedUnderLeak).toEqual([]);
    expect(EXCLUDED_ROOTS).toContain('.tmp-repro');
  });

  test('没把 HMR 一起关掉：代码目录仍在监听、watcher 无报错', () => {
    expect(outcome.srcWatched).toBe(true);
    expect(outcome.watchedDirs.some((dir) => dir.startsWith('src/'))).toBe(true);
    expect(outcome.watcherErrors).toEqual([]);
  });

  afterAll(() => {
    // 收尾归测试自身：只清自家 probe-repro-<mkdtemp> 子树；
    // `.tmp-repro` 父壳**只在空时**删（里面有别人的东西就不碰）。
    if (plantedTree) {
      rmSync(plantedTree, { recursive: true, force: true });
    }
    if (probeReproRoot) {
      rmSync(probeReproRoot, { recursive: true, force: true });
      expect(existsSync(probeReproRoot)).toBe(false);
    }
    if (existsSync(LEAK_PLANT_PARENT) && readdirSync(LEAK_PLANT_PARENT).length === 0) {
      rmSync(LEAK_PLANT_PARENT, { recursive: true, force: true });
    }
    const residue = existsSync(LEAK_PLANT_PARENT)
      ? readdirSync(LEAK_PLANT_PARENT).filter((entry) => entry.startsWith('probe-repro-'))
      : [];
    expect(residue).toEqual([]);
    plantedTree = null;
    probeReproRoot = null;
  });
});
