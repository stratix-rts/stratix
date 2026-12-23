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
 * ★ 钉法分两面（两面都要，才叫「同源」）：
 *   ① 配置面（**本文件**，静态）：`vite.config.ts` 的 `watch.ignored` 逐条 == 判定域的像
 *      （globstar 前缀 + 仓内目录 + 子树后缀，顺序敏感）。why 静态也要钉：清单是
 *      「写给未来的人看的」，少写一条 = 判定域扩了族而 watch 面没跟上
 *      （本单收口的正是这个缺口）。
 *   ② 行为面（**可执行**，在兄弟套件 vite-watch-ignores.test.ts）：
 *      · 同一张表在**真实解析后**的 `server.watch.ignored` 上逐条对齐
 *        （探针从 resolveConfig 读出来的 `outcome.ignored`，不是源码文本）；
 *      · `.tmp-repro` 泄漏树布防在盘上时**不在** watch 表里（R2 缺口的收口形态）。
 *   why 本文件**不起探针、不布防**：探针会往 `PLANT_ROOTS` 三个共享目录布防并在收尾
 *   删掉它们 —— 两个探针**并发**时，一个探针的布防/收尾会把另一个探针的 watch 表
 *   弄脏（实测偶发：既有套件基线组出现 3 条 `leaked` 条目，见战报 §8）。
 *   本仓纪律：并发复跑撞共享可变路径 ⇒ 属负载伪红候选，须消掉并发面而不是放宽断言。
 *   ⇒ 运行时面一律放在**同一个**探针运行里（兄弟套件的泄漏树回归组，串行），
 *   本文件只做零副作用的配置面钉。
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

import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { EXCLUDED_ROOTS } from './vite-watch-outcome';

const REPO_ROOT = resolve(__dirname, '../..');
const VITE_CONFIG_PATH = join(REPO_ROOT, 'vite.config.ts');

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

describe('vite watch 排除清单与探针判定域同源（task_1798051540855_20）', () => {
  const source = readFileSync(VITE_CONFIG_PATH, 'utf-8');

  test('配置面的排除清单 = 判定域 EXCLUDED_ROOTS 的逐条像（顺序敏感）', () => {
    expect(parseIgnoredGlobs(source)).toEqual(EXPECTED_IGNORED_GLOBS);
  });

  test('每条排除都带 globstar 前缀与子树后缀（chokidar 剪整棵的前提）', () => {
    // why 形态也是契约的一部分：
    //   · globstar 前缀 —— chokidar 的 ignored 匹配的是**绝对路径**，缺了前缀
    //     就匹配不到仓内的目录（仓根就在 `/…/<repo>/` 下）。
    //   · 子树后缀 —— 同时命中目录**本身**，chokidar 才能整棵剪掉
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
