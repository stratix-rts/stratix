import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  COUPLING_SWEEP_MAX_SUITES,
  extractImportSpecifiers,
  planTypeCouplingSweep,
  resolveImportSpecifierToRepoPath,
} from '../services/task-delivery-coupling';

async function makeRepo(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'coupling-sweep-'));
}

async function writeTree(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }
}

describe('resolveImportSpecifierToRepoPath（说明符 → 仓内路径映射，依据 tsconfig paths + jest moduleNameMapper）', () => {
  it('展开 `@/*` → `src/*`（tsconfig.json paths 与 jest.config.js moduleNameMapper 同口径）', () => {
    expect(resolveImportSpecifierToRepoPath('@/app/services/task-result')).toBe('src/app/services/task-result');
    expect(resolveImportSpecifierToRepoPath('@/app/services/task-result.ts')).toBe('src/app/services/task-result.ts');
  });

  it('展开 `@stratix-core/*` → `src/stratix-core/*`；`@stratix-rts/task-engine` → packages/task-engine/src/index.ts（tsconfig.test.json paths）', () => {
    expect(resolveImportSpecifierToRepoPath('@stratix-core/types')).toBe('src/stratix-core/types');
    expect(resolveImportSpecifierToRepoPath('@stratix-rts/task-engine')).toBe('packages/task-engine/src/index.ts');
    expect(resolveImportSpecifierToRepoPath('@stratix-rts/task-engine/internal')).toBeNull();
  });

  it('相对说明符原样返回（由调用点拼上套件所在目录再归一化）；裸包名返回 null', () => {
    expect(resolveImportSpecifierToRepoPath('../services/task-result')).toBe('../services/task-result');
    expect(resolveImportSpecifierToRepoPath('./helpers/fixture')).toBe('./helpers/fixture');
    expect(resolveImportSpecifierToRepoPath('node:path')).toBeNull();
    expect(resolveImportSpecifierToRepoPath('jest')).toBeNull();
    expect(resolveImportSpecifierToRepoPath('')).toBeNull();
  });
});

describe('extractImportSpecifiers（静态/动态 import、require、export-from）', () => {
  it('抽出五种式样的说明符', () => {
    const source = [
      "import { TaskResultEnvelope } from '../services/task-result';",
      'import type { G2 } from "@/app/services/task-result";',
      "const mod = await import('./helpers/fixture');",
      "const legacy = require('../other/legacy');",
      "export { format } from '@/utils/format';",
    ].join('\n');
    expect(extractImportSpecifiers(source)).toEqual([
      '../services/task-result',
      '@/app/services/task-result',
      './helpers/fixture',
      '../other/legacy',
      '@/utils/format',
    ]);
  });
});

describe('planTypeCouplingSweep', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo();
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('命中共享模块的套件被选中：相对路径与 `@/` 别名两式样；未引用改动文件的套件不选', async () => {
    await writeTree(root, {
      'src/app/services/task-result.ts': 'export interface E { a: number }\n',
      'src/app/services/other.ts': 'export const other = 1;\n',
      'src/app/__tests__/alpha.test.ts': "import { TaskResultEnvelope } from '../services/task-result';\n",
           'src/app/__tests__/beta.test.ts': 'import { other } from "@/app/services/other";\n',
      'src/app/__tests__/gamma.test.ts': "import { join } from 'node:path';\n",
    });
    const plan = await planTypeCouplingSweep(
      ['src/app/services/task-result.ts', 'src/app/services/other.ts'],
      root,
    );
    if ('skipped' in plan) throw new Error(`不应 skipped：${plan.skipReason}`);
    expect(plan.suites).toEqual([
      'src/app/__tests__/alpha.test.ts',
      'src/app/__tests__/beta.test.ts',
    ]);
    expect(plan.truncated).toBe(false);
    expect(plan.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('省略扩展名与省略 `/index` 的说明符都能命中（ts 磁盘解析约定）', async () => {
    await writeTree(root, {
      'src/app/services/box/index.ts': 'export const box = 1;\n',
      'src/app/__tests__/box.test.ts': "import { box } from '../services/box';\n",
      'src/app/__tests__/ext.test.ts': "import { other } from '@/app/services/plain';\n",
      'src/app/services/plain.ts': 'export const other = 2;\n',
    });
    const plan = await planTypeCouplingSweep(['src/app/services/box/index.ts', 'src/app/services/plain.ts'], root);
    if ('skipped' in plan) throw new Error(`不应 skipped：${plan.skipReason}`);
    expect(plan.suites).toEqual([
      'src/app/__tests__/box.test.ts',
      'src/app/__tests__/ext.test.ts',
    ]);
  });

  it('空选择：没有套件引用改动文件时返回空表且非 skipped', async () => {
    await writeTree(root, {
      'src/app/services/task-result.ts': 'export interface E { a: number }\n',
      'src/app/__tests__/gamma.test.ts': "import { join } from 'node:path';\n",
    });
    const plan = await planTypeCouplingSweep(['src/app/services/task-result.ts'], root);
    expect('skipped' in plan).toBe(false);
    expect(plan.suites).toEqual([]);
    expect(plan.truncated).toBe(false);
  });

  it('夹具仓库没有 src/ 目录＝无候选套件，不是扫描失败', async () => {
    await writeTree(root, { 'tracked.txt': 'base\n' });
    const plan = await planTypeCouplingSweep(['tracked.txt'], root);
    expect('skipped' in plan).toBe(false);
    expect(plan.suites).toEqual([]);
  });

  it(`命中超过 ${COUPLING_SWEEP_MAX_SUITES} 个套件时按路径排序截断并如实标注 truncated`, async () => {
    const files: Record<string, string> = {
      'src/app/services/task-result.ts': 'export interface E { a: number }\n',
    };
    for (let index = 0; index < COUPLING_SWEEP_MAX_SUITES + 2; index += 1) {
      files[`src/app/__tests__/suite-${String(index).padStart(2, '0')}.test.ts`] =
        "import '@/app/services/task-result';\n";
    }
    await writeTree(root, files);
    const plan = await planTypeCouplingSweep(['src/app/services/task-result.ts'], root);
    if ('skipped' in plan) throw new Error(`不应 skipped：${plan.skipReason}`);
    expect(plan.suites).toHaveLength(COUPLING_SWEEP_MAX_SUITES);
    expect(plan.truncated).toBe(true);
    const ordered = [...plan.suites];
    expect(ordered).toEqual(ordered.sort());
    expect(plan.suites[0]).toBe('src/app/__tests__/suite-00.test.ts');
  });

  it('扫描预算耗尽时放弃追加并返回 skipped（不判失败）', async () => {
    await writeTree(root, {
      'src/app/services/task-result.ts': 'export interface E { a: number }\n',
      'src/app/__tests__/alpha.test.ts': "import '../services/task-result';\n",
    });
    const plan = await planTypeCouplingSweep(['src/app/services/task-result.ts'], root, { scanBudgetMs: 0 });
    expect('skipped' in plan).toBe(true);
    if (!('skipped' in plan)) return;
    expect(plan.suites).toEqual([]);
    expect(plan.skipReason).toContain('预算');
  });

  it('改动清单为空时直接空选择（不读目录）', async () => {
    const plan = await planTypeCouplingSweep([], root);
    expect('skipped' in plan).toBe(false);
    expect(plan.suites).toEqual([]);
  });
});
