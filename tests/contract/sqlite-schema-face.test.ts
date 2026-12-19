/**
 * 文件职责：**SQLite schema 面**契约测试（拆仓 M2 准备② / task_1797648876305_27）。
 *
 * 钉的是**契约形状**（派单原话：入口存在、表清单与版本协商矩阵守卫一致）：
 *   1. 库面入口文件在位（schema 版本 leaf + 数据库门面 + sql.js 适配层）；
 *   2. schema 版本是**单一事实源**：全仓只有一处定义，且门面 / doctor / ledger 三方同源；
 *   3. 版本 leaf 是**零依赖**模块（scripts/*.mjs 直接 import 它 —— 依赖它就废）；
 *   4. 新库初始化后：schema 版本 == TARGET_SCHEMA_VERSION、核心表清单在位、重复初始化幂等。
 *
 * why 不钉死版本号本身：版本号会随迁移长（事实源在 schema-version.ts），
 *   钉它就等于把每次迁移都变成一次契约变更 —— 契约要钉的是「**版本与表由同一个事实源说了算**」。
 * why 只钉核心表清单、不钉全量表数：全量表集合随迁移增删，钉死会变成陈旧钉子；
 *   核心表是跨仓真正要用的读/写面。
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { TARGET_SCHEMA_VERSION } from '@/stratix-database/schema-version';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

const ROOT = path.resolve(__dirname, '..', '..');
const SCHEMA_VERSION_REL = path.join('src', 'stratix-database', 'schema-version.ts');

/** 核心表清单（跨仓真正要用的读/写面）。 */
const CORE_TABLES = [
  'schema_version',
  'tasks',
  'sessions',
  'session_events',
  'session_external_refs',
  'agents',
  'agent_messages',
  'agent_health_events',
  'custom_agents',
  'characters',
  'character_tasks',
  'character_id_map',
  'unit_positions',
  'task_timeline',
  'task_flow',
  'templates',
  'programs',
  'pipelines',
  'projects',
  'context_archives',
  'command_logs',
];

/** 递归列出目录下的源码文件（相对 ROOT 的 posix 路径）。 */
function listSourceFiles(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(absolute, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/\.(ts|mjs|js)$/.test(entry.name)) continue;
    const relative = path.relative(ROOT, path.join(entry.parentPath ?? entry.path, entry.name));
    out.push(relative.split(path.sep).join('/'));
  }
  return out;
}

describe('SQLite schema 面契约', () => {
  it('入口文件在位', () => {
    const entries = [
      SCHEMA_VERSION_REL,
      path.join('src', 'stratix-database', 'StratixDatabase.ts'),
      path.join('src', 'stratix-database', 'sqlite-adapter.ts'),
    ];
    const missing = entries.filter((rel) => !existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('版本 leaf 是零依赖模块（scripts/*.mjs 直接 import 它）', () => {
    const source = readFileSync(path.join(ROOT, SCHEMA_VERSION_REL), 'utf8');
    expect(/^\s*import\s/m.test(source)).toBe(false);
    expect(/require\(/.test(source)).toBe(false);
  });

  it('schema 版本是单一事实源：全仓只有一处定义', () => {
    const files = [...listSourceFiles('src'), ...listSourceFiles('scripts')];
    const definitions = files.filter((rel) =>
      /TARGET_SCHEMA_VERSION\s*=\s*\d/.test(readFileSync(path.join(ROOT, rel), 'utf8')),
    );
    expect(definitions.map((rel) => rel.split(path.sep).join('/'))).toEqual([
      SCHEMA_VERSION_REL.split(path.sep).join('/'),
    ]);
  });

  it('门面 / doctor / ledger 三方同源（都指向那一个 leaf）', () => {
    const importers = [
      path.join('src', 'stratix-database', 'StratixDatabase.ts'),
      path.join('scripts', 'sac-doctor.mjs'),
      path.join('scripts', 'stratix-ledger.mjs'),
    ];
    for (const rel of importers) {
      const source = readFileSync(path.join(ROOT, rel), 'utf8');
      expect({ file: rel, importsLeaf: /TARGET_SCHEMA_VERSION/.test(source) && /schema-version/.test(source) }).toEqual({
        file: rel,
        importsLeaf: true,
      });
    }
  });

  it('新库初始化后：版本 == 事实源、核心表在位、重复初始化幂等', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'stratix-contract-db-'));
    const database = new StratixDatabase({ dataDir });
    try {
      await database.init();
      database.initialize();

      const adapter = database.getDatabase();
      const tableRows = adapter
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string }>();
      const tableNames = new Set(tableRows.map((row) => row.name));
      const missing = CORE_TABLES.filter((name) => !tableNames.has(name));
      expect(missing).toEqual([]);

      const versionRow = adapter
        .prepare('SELECT MAX(version) AS version FROM schema_version')
        .get<{ version: number }>();
      expect(versionRow?.version).toBe(TARGET_SCHEMA_VERSION);
      expect(Number.isInteger(TARGET_SCHEMA_VERSION)).toBe(true);
      expect(TARGET_SCHEMA_VERSION).toBeGreaterThan(0);

      // 幂等：再初始化一次，表集合与版本都不许变。
      database.initialize();
      const afterRows = adapter
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string }>();
      expect(afterRows.length).toBe(tableRows.length);
      const versionAfter = adapter
        .prepare('SELECT MAX(version) AS version FROM schema_version')
        .get<{ version: number }>();
      expect(versionAfter?.version).toBe(TARGET_SCHEMA_VERSION);
    } finally {
      // 等防抖落盘（100ms）跑完再关库 —— 否则定时器会在关库后回头发起 save()。
      await new Promise((resolve) => setTimeout(resolve, 200));
      try {
        database.getDatabase().close(true);
      } catch {
        // 关库失败不影响断言结论（临时目录照删）。
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
