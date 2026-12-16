/**
 * 文件职责：**生产构建不产内联 sourcemap 的守卫套件**（@since task_1797394747202_12，M2 瘦身①）。
 *
 *   被守对象：`tsconfig.json`（生产后端构建 `npm run build:backend` 里的 `tsc` 读的就是它）、
 *   以及 `package.json` 里 `build:backend` 这条构建脚本本身。
 *
 *   断言两件事：
 *     ① **构建配置层**：`tsconfig.json` 不开 `inlineSourceMap` / `inlineSources` / `sourceMap`，
 *        也不开 `declarationMap` —— 即编译产物既不内联 map、也不外置 `.map` 文件；
 *        `tsconfig.json` 的其余关键编译选项（`outDir` / `rootDir` / `paths`）保持原样，
 *        免得有人为了关 sourcemap 顺手改坏别的语义。
 *     ② **构建脚本层**：`package.json` 的 `build:backend` 不得用命令行开关
 *        （`--inlineSourceMap` / `--sourceMap` / `--inlineSources` / `--declarationMap`）
 *        把 sourcemap 又打开 —— 配置层关了、脚本层又开，等于没关。
 *
 *   why 需要这条（事故背景）：M1 归因（`reports/perf/attribution-m1-20261216.md` §4.2）
 *   实测生产构建产物 35.15 MB 里 68% 的字节是内联 sourcemap 与被内联的原始 TS 源码，
 *   gateway 空载 RSS 因此背 42.9 MiB 税（中位口径）。那条税的**唯一来源**就是
 *   `tsconfig.json` 的 `inlineSourceMap: true` + `inlineSources: true` ——
 *   配置层一旦被谁改回 true，税就静默回来，而且没有任何测试会红。
 *
 *   取「最小可测口径」：只读配置与构建脚本，**不跑真构建**（真构建 ~40s，
 *   放进单测会让套件变慢且依赖 node_modules 布局）。产物形态的真证据在
 *   `reports/perf/raw/m2-sourcemap-20261216/`（构建清单 + 实测 RSS）。
 *
 *   禁止事项：在测试里改产品代码 —— 这里只读、只报告。
 */

import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

/** 仓根 tsconfig.json 的最小形状（只取本测试关心的 compilerOptions 字段）。 */
interface TsconfigShape {
  readonly compilerOptions?: {
    readonly inlineSourceMap?: boolean;
    readonly inlineSources?: boolean;
    readonly sourceMap?: boolean;
    readonly declarationMap?: boolean;
    readonly outDir?: string;
    readonly rootDir?: string;
    readonly declaration?: boolean;
    readonly paths?: Record<string, readonly string[]>;
  };
}

/** 仓根 package.json 的最小形状（只取本测试关心的 scripts）。 */
interface PackageShape {
  readonly scripts?: Record<string, string>;
}

function readJson<T>(relativePath: string): T {
  const absolute = path.join(REPO_ROOT, relativePath);
  return JSON.parse(fs.readFileSync(absolute, 'utf8')) as T;
}

const tsconfig = readJson<TsconfigShape>('tsconfig.json');
const pkg = readJson<PackageShape>('package.json');

const compilerOptions = tsconfig.compilerOptions ?? {};

describe('生产构建不产内联 sourcemap（M2 瘦身① 守卫）', () => {
  describe('① 构建配置层：tsconfig.json 关闭全部 sourcemap 开关', () => {
    it('inlineSourceMap 不为 true（内联 map 的总开关）', () => {
      expect(compilerOptions.inlineSourceMap).not.toBe(true);
    });

    it('inlineSources 不为 true（被内联的原始 TS 源码 = 产物里多一遍源码）', () => {
      expect(compilerOptions.inlineSources).not.toBe(true);
    });

    it('sourceMap 不为 true（外置 `.map` 文件不进产物目录）', () => {
      expect(compilerOptions.sourceMap).not.toBe(true);
    });

    it('declarationMap 不为 true（`.d.ts.map` 也是产物目录里的 `.map` 文件）', () => {
      expect(compilerOptions.declarationMap).not.toBe(true);
    });

    it('声明文件本身仍然产出（关 map 不等于关声明）', () => {
      expect(compilerOptions.declaration).toBe(true);
    });

    it('产物布局未被动过（outDir / rootDir 保持原样）', () => {
      expect(compilerOptions.outDir).toBe('./dist');
      expect(compilerOptions.rootDir).toBe('./src');
    });

    it('路径别名未被顺手删掉（@/* 与 @stratix-core/* 仍可解析）', () => {
      expect(compilerOptions.paths?.['@/*']).toEqual(['src/*']);
      expect(compilerOptions.paths?.['@stratix-core/*']).toEqual(['src/stratix-core/*']);
    });
  });

  describe('② 构建脚本层：build:backend 不用命令行开关把 sourcemap 打开', () => {
    const buildBackend = pkg.scripts?.['build:backend'] ?? '';

    it('build:backend 脚本存在', () => {
      expect(buildBackend).not.toBe('');
    });

    it.each([
      '--inlineSourceMap',
      '--inlineSources',
      '--sourceMap',
      '--declarationMap',
    ])('build:backend 不含 %s 开关', (flag) => {
      expect(buildBackend).not.toContain(flag);
    });

    it('build:backend 走的是仓根 tsconfig.json（`tsc` 不带 -p 即读它）', () => {
      // `tsc` 无 -p/--project 时读 cwd 的 tsconfig.json —— 这是生产后端构建的实际配置。
      expect(buildBackend).toMatch(/(^|\s)tsc(\s|$)/);
      expect(buildBackend).not.toMatch(/-p\s+tsconfig\.(build|electron|app|test|eslint)\.json/);
    });
  });
});
