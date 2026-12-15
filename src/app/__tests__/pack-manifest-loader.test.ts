/**
 * 用例职责：钉住**项目类型包清单读取链**的三级来源与缓存失效口径 ——
 *   ① 清单文件（`.stratix/pack.json`）存在且过校验器 ⇒ 用它（不读缓存作来源、不落内置）；
 *   ② 清单缺失 / JSON 坏 / 过不了校验 ⇒ 回落**实例元数据缓存**（回落原因可从返回值看出）；
 *   ③ 缓存版本 ≠ 清单预期版本 ⇒ 缓存**失效**（配方升级），按清单重读并刷新缓存；
 *   ④ 两级都拿不到 ⇒ 回落**内置 dev 包**。
 *   外加：未知字段不转述（白名单）、尺寸上限、缓存口抛错不炸、分层铁律（core 零 IO）。
 *
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I.2（:613-627 读取优先级 + version 缓存失效）
 *   + §I.1（形状）+ §I.3 ①（内置 dev 包）；docs/DESIGN-project-map.md §3.3.4（core/world/hud 零 IO）。
 * 边界：本单只交付**读数口**（app 侧读盘件），不接线 runtime / world / hud / gateway。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { DEV_PROJECT_TYPE_PACK } from '../../core/dev-pack';
import type { ProjectTypePack } from '../../core/project-pack';
import {
  PACK_MANIFEST_MAX_BYTES,
  noPackManifestCache,
  readProjectTypePack,
  type PackManifestCache,
  type PackManifestCacheEntry,
} from '../services/pack-manifest-loader';

// ============================================================================
// 夹具
// ============================================================================

/** 临时项目根（每个用例一个，afterEach 清理）。 */
let tmpRoot = '';

/** 建一个临时项目根（不含 .stratix）。 */
function makeRoot(): string {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pack-manifest-'));
  return tmpRoot;
}

/** 往临时根里写一份清单（相对路径固定为 `.stratix/pack.json`）。 */
function writeManifest(value: unknown): void {
  writeManifestText(JSON.stringify(value, null, 2));
}

/** 往临时根里写一份清单（原文，用于造坏 JSON）。 */
function writeManifestText(content: string): void {
  const filePath = path.join(tmpRoot, '.stratix', 'pack.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

/** 一份**合法**的包文档（教学包，版本 2）—— 形状过 `validateProjectTypePack`。 */
function validPack(version = '2'): Record<string, unknown> {
  return {
    id: 'teaching',
    name: '教学包',
    version,
    kinds: [{ kind: 'lesson', label: '课程' }],
    facilities: [
      {
        id: 'classroom',
        label: '教室',
        servesKinds: ['lesson'],
        order: 0,
        recipe: {
          packId: 'teaching',
          facilityId: 'classroom',
          layers: {
            base: { itemId: '', variant: '' },
            wall: { itemId: '', variant: '' },
            opening: { itemId: '', variant: '' },
            roof: { itemId: '', variant: '' },
            dress: { itemId: '', variant: '' },
            state: { itemId: '', variant: '' },
          },
          anchor: { doorX: 0, roofY: 0, signX: 0, signY: 0 },
          footprintPx: 48,
          framePx: { w: 64, h: 80 },
        },
      },
    ],
    viewers: [
      { id: 'html', label: '应用内 HTML', match: { ext: ['html'] }, open: 'in-app-html' },
    ],
  };
}

/** 造一个缓存条目（整份包 + 它的 id / 版本）。 */
function cacheEntry(packId: string, version: string, pack: unknown): PackManifestCacheEntry {
  return { packId, version, pack: pack as ProjectTypePack };
}

/** 假缓存口 —— 记录读 / 写，便于钉住「什么时候读缓存、什么时候写缓存」。 */
class FakeCache implements PackManifestCache {
  readonly entries = new Map<string, PackManifestCacheEntry>();
  readonly reads: string[] = [];
  readonly writes: PackManifestCacheEntry[] = [];
  readThrows = false;
  writeThrows = false;

  read(key: string): PackManifestCacheEntry | null {
    this.reads.push(key);
    if (this.readThrows) throw new Error('缓存盘炸了');
    return this.entries.get(key) ?? null;
  }

  write(key: string, entry: PackManifestCacheEntry): void {
    if (this.writeThrows) throw new Error('缓存盘只读');
    this.writes.push(entry);
    this.entries.set(key, entry);
  }
}

afterEach(() => {
  if (tmpRoot) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    tmpRoot = '';
  }
});

// ============================================================================
// ① 清单优先
// ============================================================================

describe('① 清单文件存在且过校验器 ⇒ 用它', () => {
  it('来源 = manifest，包就是清单里那份', () => {
    makeRoot();
    writeManifest(validPack('2'));

    const result = readProjectTypePack(tmpRoot);

    expect(result.source).toBe('manifest');
    expect(result.pack.id).toBe('teaching');
    expect(result.pack.version).toBe('2');
    expect(result.pack.kinds.map((kind) => kind.kind)).toEqual(['lesson']);
    expect(result.fallbacks).toEqual([]);
  });

  it('合法清单优先于缓存（缓存里是另一个包也不采用）', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('dev', '1', DEV_PROJECT_TYPE_PACK));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('manifest');
    expect(result.pack.id).toBe('teaching');
    expect(result.pack.version).toBe('2');
  });

  it('清单里的未知字段不读不转述（白名单 = ProjectTypePack 形状）', () => {
    makeRoot();
    writeManifest({
      ...validPack('2'),
      personaTemplates: [{ id: 'tpl', name: '不该被读' }],
      apiKey: 'sk-should-never-be-read',
      未知扩展: { a: 1 },
    });

    const result = readProjectTypePack(tmpRoot);

    expect(Object.keys(result.pack).sort()).toEqual([
      'facilities',
      'id',
      'kinds',
      'name',
      'version',
      'viewers',
    ]);
    expect(JSON.stringify(result.pack)).not.toContain('sk-should-never-be-read');
    expect(JSON.stringify(result.pack)).not.toContain('personaTemplates');
    expect(JSON.stringify(result.pack)).not.toContain('未知扩展');
  });

  it('清单有效 ⇒ 缓存被刷新（写回清单的 id 与版本）', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'wsp_x' });

    expect(result.cacheRefreshed).toBe(true);
    expect(cache.writes).toHaveLength(1);
    expect(cache.writes[0].packId).toBe('teaching');
    expect(cache.writes[0].version).toBe('2');
    expect(cache.writes[0].pack.id).toBe('teaching');
  });

  it('缓存已是同一份 ⇒ 不重复写', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '2', validPack('2')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.cacheRefreshed).toBe(false);
    expect(cache.writes).toHaveLength(0);
  });
});

// ============================================================================
// ② 清单不可用 ⇒ 回落实例元数据缓存（回落原因可从返回值看出）
// ============================================================================

describe('② 清单不可用 ⇒ 回落实例元数据缓存', () => {
  it('清单缺失 ⇒ 用缓存，原因记在 fallbacks 里', () => {
    makeRoot();
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('cache');
    expect(result.pack.id).toBe('teaching');
    expect(result.pack.version).toBe('1');
    expect(result.fallbacks.map((item) => item.code)).toContain('manifest_missing');
    expect(result.fallbacks[0].detail).toContain('pack.json');
  });

  it('清单 JSON 坏 ⇒ 用缓存', () => {
    makeRoot();
    writeManifestText('{ 这不是合法 JSON');
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('cache');
    expect(result.fallbacks.map((item) => item.code)).toContain('manifest_invalid_json');
  });

  it('清单过不了校验器 ⇒ 用缓存', () => {
    makeRoot();
    writeManifest({ ...validPack('1'), kinds: [] });
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('cache');
    expect(result.fallbacks.map((item) => item.code)).toContain('manifest_invalid_pack');
    expect(result.fallbacks.map((item) => item.detail).join(' ')).toContain('kinds');
  });

  it('清单超尺寸上限 ⇒ 拒绝加载 ⇒ 用缓存', () => {
    makeRoot();
    const filePath = path.join(tmpRoot, '.stratix', 'pack.json');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'x'.repeat(PACK_MANIFEST_MAX_BYTES + 1), 'utf8');
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('cache');
    expect(result.fallbacks.map((item) => item.code)).toContain('manifest_too_large');
  });

  it('缓存条目里的包过不了校验器 ⇒ 当没有缓存（不端出坏包）', () => {
    makeRoot();
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('broken', '1', { id: 'broken' }));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('builtin');
    expect(result.fallbacks.map((item) => item.code)).toContain('cache_invalid_pack');
  });
});

// ============================================================================
// ③ 缓存失效（配方升级）
// ============================================================================

describe('③ 缓存版本 ≠ 清单预期版本 ⇒ 缓存失效，重读清单', () => {
  it('缓存是旧版本 ⇒ 判失效，按清单重读并刷新缓存', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('manifest');
    expect(result.pack.version).toBe('2');
    expect(result.cacheStale).toBe(true);
    expect(result.cacheStaleDetail).toContain('配方升级');
    expect(result.cacheRefreshed).toBe(true);
    expect(cache.writes[0].version).toBe('2');
  });

  it('缓存的包 id 不同 ⇒ 同样判失效', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('dev', '2', DEV_PROJECT_TYPE_PACK));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('manifest');
    expect(result.cacheStale).toBe(true);
    expect(result.cacheRefreshed).toBe(true);
  });

  it('清单自己坏掉但声明了新版本 ⇒ 缓存失效不采用 ⇒ 落内置', () => {
    makeRoot();
    writeManifest({ ...validPack('3'), kinds: [] });
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('builtin');
    expect(result.cacheStale).toBe(true);
    expect(result.fallbacks.map((item) => item.code)).toEqual(
      expect.arrayContaining(['manifest_invalid_pack', 'cache_stale']),
    );
  });

  it('清单读不到 ⇒ 不知道清单期望的版本 ⇒ 缓存照用（不判失效）', () => {
    makeRoot();
    const cache = new FakeCache();
    cache.entries.set('k', cacheEntry('teaching', '1', validPack('1')));

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('cache');
    expect(result.cacheStale).toBe(false);
    expect(result.cacheRefreshed).toBe(false);
  });
});

// ============================================================================
// ④ 两级都拿不到 ⇒ 内置 dev 包
// ============================================================================

describe('④ 两级都拿不到 ⇒ 内置 dev 包', () => {
  it('没有清单、没有缓存 ⇒ 内置 dev 包', () => {
    makeRoot();

    const result = readProjectTypePack(tmpRoot);

    expect(result.source).toBe('builtin');
    expect(result.pack).toEqual(DEV_PROJECT_TYPE_PACK);
    expect(result.pack.id).toBe('dev');
    expect(result.fallbacks.map((item) => item.code)).toContain('cache_missing');
  });

  it('内置包不写进缓存（内置是兜底，不是这个副本的配方）', () => {
    makeRoot();
    const cache = new FakeCache();

    readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(cache.writes).toHaveLength(0);
  });
});

// ============================================================================
// ⑤ 护栏与健壮性
// ============================================================================

describe('⑤ 护栏与健壮性', () => {
  it('全程不抛（项目根不存在也只降级）', () => {
    makeRoot();
    const missing = path.join(tmpRoot, '不存在', '更深');

    expect(() => readProjectTypePack(missing)).not.toThrow();
    expect(readProjectTypePack(missing).source).toBe('builtin');
  });

  it('缓存口读抛错 ⇒ 不炸，按没有缓存处理', () => {
    makeRoot();
    const cache = new FakeCache();
    cache.readThrows = true;

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('builtin');
    expect(result.fallbacks.map((item) => item.code)).toContain('cache_unreadable');
  });

  it('缓存口写抛错 ⇒ 不影响本轮结果（清单照用）', () => {
    makeRoot();
    writeManifest(validPack('2'));
    const cache = new FakeCache();
    cache.writeThrows = true;

    const result = readProjectTypePack(tmpRoot, { cache, instanceId: 'k' });

    expect(result.source).toBe('manifest');
    expect(result.cacheRefreshed).toBe(false);
  });

  it('缺省缓存口 = 无缓存（不给 cache 时行为确定）', () => {
    makeRoot();
    writeManifest(validPack('2'));

    const result = readProjectTypePack(tmpRoot);

    expect(result.source).toBe('manifest');
    expect(noPackManifestCache.read('任意键')).toBeNull();
    expect(() => noPackManifestCache.write('任意键', cacheEntry('x', '1', validPack('1')))).not.toThrow();
  });

  it('缓存键 = 副本 id；没给副本 id ⇒ 用项目根绝对路径', () => {
    makeRoot();
    const cache = new FakeCache();

    readProjectTypePack(tmpRoot, { cache, instanceId: 'wsp_123' });
    expect(cache.reads[0]).toBe('wsp_123');

    readProjectTypePack(tmpRoot, { cache });
    expect(cache.reads[1]).toBe(path.resolve(tmpRoot));
  });

  it('回落原因同时进日志（人读）', () => {
    makeRoot();
    const lines: string[] = [];

    readProjectTypePack(tmpRoot, { logger: (line) => lines.push(line) });

    expect(lines.join('\n')).toContain('[PackManifestLoader]');
    expect(lines.join('\n')).toContain('pack.json');
  });
});

// ============================================================================
// ⑥ 分层铁律：core 零 IO（静态扫描）
// ============================================================================

describe('⑥ 分层铁律：core 只存形状与纯数据（零 IO）', () => {
  const CORE_DIR = path.resolve(__dirname, '..', '..', 'core');

  it.each(['project-pack.ts', 'dev-pack.ts'])('%s 不 import fs / path 等 IO 模块', (file) => {
    const source = fs.readFileSync(path.join(CORE_DIR, file), 'utf8');

    expect(source).not.toMatch(/from\s+'(fs|path|os|child_process|net|http)'/);
  });

  it('读盘口在 app 侧（不放在 core）', () => {
    expect(fs.existsSync(path.join(CORE_DIR, 'pack-manifest-loader.ts'))).toBe(false);
    expect(
      fs.existsSync(path.resolve(__dirname, '..', 'services', 'pack-manifest-loader.ts')),
    ).toBe(true);
  });
});
