/**
 * 文件职责：**合同派生写范围**（import 贯通面派生）的用例
 * （@since task_1798164140171_10 · mission_1798122373512_138）。
 *
 * 复演场景（_82 R1 实证死穴）：派单合同 allowedPaths 全靠人肉枚举，worker 必改的
 * **import 贯通面**（改了 A，A import 的 B 也得跟着改）不在合同 ⇒ G2 判
 * write_scope_violation ⇒ 好交付被冤杀。本单把「改了谁就必须改谁」那张表改成由
 * **改动集 × import 图**现算，并要求派生放行逐条留痕。
 *
 * 三段：
 *   ① 纯判定面（`deriveImportSurfaceScope`）：派生规则的逐条边界；
 *   ② node 实现（`resolveDerivedScope` / `appendDerivedScopeLedger`）：真读盘 + 台账落盘；
 *   ③ G2 交付审计端到端（`createNodeTaskDeliveryReviewer`）：派生放行 / 真越界照判死 /
 *      forbidden 压制，三种形态各一条。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import {
  deriveImportSurfaceScope,
  resolveImportTargetInRepo,
  type TaskImportEdge,
} from '../services/task-derived-scope';
import {
  appendDerivedScopeLedger,
  derivedScopeLedgerPath,
  resolveDerivedScope,
} from '../services/task-derived-scope-node';
import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

/** 造一个极简仓（夹具落在仓库 tmp/ 下：不进 git status，node_modules 向上可寻）。 */
async function makeFixtureRepo(prefix: string): Promise<{ root: string; baseCommit: string }> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, prefix));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  await write('src/app/services/alpha.ts', 'export const ALPHA = 1;\n');
  await write('src/app/services/beta.ts', 'export const BETA = 1;\n');
  await write('scripts/tool.ts', 'export const TOOL = 1;\n');
  await write('scripts/other.ts', 'export const OTHER = 1;\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  return { root, baseCommit: git(root, ['rev-parse', 'HEAD']) };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

describe('合同派生写范围 · 纯判定面（派生规则逐条边界）', () => {
  const edge = (importer: string, target: string, specifier = './x'): TaskImportEdge =>
    ({ importer, target, specifier });

  it('① 合同内的改动引出的 import 贯通面路径被派生放行（并进生效写范围）', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts', 'scripts/tool.ts'],
      edges: [edge('src/app/services/alpha.ts', 'scripts/tool.ts', './../../../scripts/tool')],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries.map((entry) => entry.path)).toEqual(['scripts/tool.ts']);
    expect(report.entries[0].importedBy).toBe('src/app/services/alpha.ts');
    expect(report.entries[0].chain).toEqual(['src/app/services/alpha.ts', 'scripts/tool.ts']);
    expect(report.effectiveAllowedPaths).toEqual(['src/app/services', 'scripts/tool.ts']);
  });

  it('② 与 import 图无关的真越界路径不派生（仍拒收）', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts', 'scripts/other.ts'],
      edges: [],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries).toEqual([]);
    expect(report.effectiveAllowedPaths).toEqual(['src/app/services']);
  });

  it('③ forbidden 压制优先：禁止清单盖住的贯通面路径一条都不派生', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts', 'scripts/tool.ts'],
      edges: [edge('src/app/services/alpha.ts', 'scripts/tool.ts')],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: ['scripts'],
    });
    expect(report.entries).toEqual([]);
  });

  it('④ 幂等：人工白名单已盖住的路径不重复派生', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts', 'src/app/services/beta.ts'],
      edges: [edge('src/app/services/alpha.ts', 'src/app/services/beta.ts')],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries).toEqual([]);
    expect(report.effectiveAllowedPaths).toEqual(['src/app/services']);
  });

  it('⑤ 传递：改了谁就必须改谁（A→B→C 一路派生）', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts', 'scripts/tool.ts', 'scripts/other.ts'],
      edges: [
        edge('src/app/services/alpha.ts', 'scripts/tool.ts'),
        edge('scripts/tool.ts', 'scripts/other.ts'),
      ],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries.map((entry) => entry.path)).toEqual(['scripts/other.ts', 'scripts/tool.ts']);
    const other = report.entries.find((entry) => entry.path === 'scripts/other.ts');
    expect(other?.chain).toEqual(['src/app/services/alpha.ts', 'scripts/tool.ts', 'scripts/other.ts']);
  });

  it('⑥ 只开改动集内的面：贯通面目标没被改动 ⇒ 不派生', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['src/app/services/alpha.ts'],
      edges: [edge('src/app/services/alpha.ts', 'scripts/tool.ts')],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries).toEqual([]);
  });

  it('⑦ 种子必须是合同内的改动集文件：合同内文件没动 ⇒ 无种子 ⇒ 无派生', () => {
    const report = deriveImportSurfaceScope({
      changedPaths: ['scripts/tool.ts'],
      edges: [edge('scripts/tool.ts', 'scripts/other.ts')],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    });
    expect(report.entries).toEqual([]);
  });
});

describe('合同派生写范围 · 说明符解析（仓内路径映射）', () => {
  it('相对说明符按 importer 目录拼仓内路径', () => {
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', './beta'))
      .toBe('src/app/services/beta');
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', '../../../scripts/tool'))
      .toBe('scripts/tool');
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', '../../scripts/tool'))
      .toBe('src/scripts/tool');
  });

  it('别名说明符走仓内路径映射；裸包名不认（不硬造）', () => {
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', '@/app/services/beta'))
      .toBe('src/app/services/beta');
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', 'node:path')).toBeNull();
    expect(resolveImportTargetInRepo('src/app/services/alpha.ts', 'lodash')).toBeNull();
  });

  it('越出仓根的相对说明符不认', () => {
    expect(resolveImportTargetInRepo('alpha.ts', '../../outside')).toBeNull();
  });
});

describe('合同派生写范围 · node 实现（真读盘 + 台账落盘）', () => {
  it('改动集内 A import B ⇒ 派生 B，派生依据带说明符原文', async () => {
    const fixture = await makeFixtureRepo('derived-scope-node-');
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/alpha.ts'),
        "import { TOOL } from '../../../scripts/tool';\n\nexport const ALPHA = TOOL;\n",
        'utf8',
      );
      const report = await resolveDerivedScope({
        cwd: fixture.root,
        changedPaths: ['src/app/services/alpha.ts', 'scripts/tool.ts'],
        allowedPaths: ['src/app/services'],
        forbiddenPaths: [],
      });
      expect(report.entries.map((entry) => entry.path)).toEqual(['scripts/tool.ts']);
      expect(report.entries[0].importedBy).toBe('src/app/services/alpha.ts');
      expect(report.entries[0].specifier).toBe('../../../scripts/tool');
      expect(report.effectiveAllowedPaths).toEqual(['src/app/services', 'scripts/tool.ts']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('台账逐条记派生依据（append-only 一行一条）', async () => {
    const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', 'derived-scope-ledger', 'delivery.json');
    await fs.rm(path.dirname(auditPath), { recursive: true, force: true });
    await appendDerivedScopeLedger(auditPath, {
      taskId: 'derived-scope-ledger',
      at: 1_700_000_000_000,
      entries: [{
        path: 'scripts/tool.ts',
        importedBy: 'src/app/services/alpha.ts',
        specifier: '../../../scripts/tool',
        chain: ['src/app/services/alpha.ts', 'scripts/tool.ts'],
      }],
      effectiveAllowedPaths: ['src/app/services', 'scripts/tool.ts'],
    });
    const ledger = await fs.readFile(derivedScopeLedgerPath(auditPath), 'utf8');
    const lines = ledger.trim().split('\n');
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]);
    expect(row.kind).toBe('derived_scope');
    expect(row.taskId).toBe('derived-scope-ledger');
    expect(row.entries[0]).toMatchObject({
      path: 'scripts/tool.ts',
      importedBy: 'src/app/services/alpha.ts',
      specifier: '../../../scripts/tool',
    });
  });
});

describe('合同派生写范围 · G2 交付审计端到端', () => {
  const CONTRACT = {
    allowedPaths: ['src/app/services'],
    forbiddenPaths: [] as string[],
    verificationCommands: ['node -e "process.exit(0)"'],
  };

  async function review(
    fixture: { root: string; baseCommit: string },
    taskId: string,
    contract: { allowedPaths: string[]; forbiddenPaths: string[]; verificationCommands: string[] },
  ) {
    const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
    return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
      taskId,
      cwd: fixture.root,
      baseCommit: fixture.baseCommit,
      contract,
      auditPath,
    });
  }

  it('合同未列但属 import 贯通面的文件按派生规则放行，审计留痕记派生依据', async () => {
    const fixture = await makeFixtureRepo('derived-scope-g2-allow-');
    try {
      // worker 改了合同内的 alpha（它 import 了合同外的 scripts/tool）⇒ tool 必须跟着改。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/alpha.ts'),
        "import { TOOL } from '../../../scripts/tool';\n\nexport const ALPHA = TOOL;\n",
        'utf8',
      );
      await fs.writeFile(
        path.join(fixture.root, 'scripts/tool.ts'),
        'export const TOOL = 2;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);

      const result = await review(fixture, 'derived_scope_g2_allow', CONTRACT);

      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.writeScope.violations).toEqual([]);
      // 派生留痕：依据逐条可查（哪个文件引出了哪条路径）。
      const derived = (result.audit as { derivedScope?: { entries: { path: string; importedBy: string }[] } })
        .derivedScope;
      expect(derived?.entries.map((entry) => entry.path)).toEqual(['scripts/tool.ts']);
      expect(derived?.entries[0].importedBy).toBe('src/app/services/alpha.ts');
      // 生效写范围 = 人工白名单 ∪ 派生路径。
      expect(result.audit.writeScope.allowedPaths).toContain('scripts/tool.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('与 import 图无关的真越界路径仍拒收（既有 write_scope 词表与失败码不动）', async () => {
    const fixture = await makeFixtureRepo('derived-scope-g2-violation-');
    try {
      await fs.writeFile(
        path.join(fixture.root, 'scripts/other.ts'),
        'export const OTHER = 2;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);

      const result = await review(fixture, 'derived_scope_g2_violation', CONTRACT);

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toEqual(['scripts/other.ts']);
      // 一条都没派生 ⇒ 审计不出现 derivedScope 键（形状不变纪律）。
      expect((result.audit as { derivedScope?: unknown }).derivedScope).toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('forbidden 盖住的贯通面路径照旧判越界（禁止清单压制优先）', async () => {
    const fixture = await makeFixtureRepo('derived-scope-g2-forbidden-');
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/alpha.ts'),
        "import { TOOL } from '../../../scripts/tool';\n\nexport const ALPHA = TOOL;\n",
        'utf8',
      );
      await fs.writeFile(
        path.join(fixture.root, 'scripts/tool.ts'),
        'export const TOOL = 2;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);

      const result = await review(fixture, 'derived_scope_g2_forbidden', {
        ...CONTRACT,
        forbiddenPaths: ['scripts'],
      });

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('scripts/tool.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('worker 新造的文件即便被 import 也不派生（派生目标必须基点已存在）', async () => {
    const fixture = await makeFixtureRepo('derived-scope-g2-newfile-');
    try {
      // worker 在合同外新造一个文件并让合同内的 alpha import 它 —— 派生面不得开这个口
      // （否则「自己写一条 import」就能把凭空造的文件塞进交付）。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/alpha.ts'),
        "import { BRAND_NEW } from '../../../scripts/brand-new';\n\nexport const ALPHA = BRAND_NEW;\n",
        'utf8',
      );
      await fs.writeFile(
        path.join(fixture.root, 'scripts/brand-new.ts'),
        'export const BRAND_NEW = 1;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);

      const result = await review(fixture, 'derived_scope_g2_newfile', CONTRACT);

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('scripts/brand-new.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });
});
