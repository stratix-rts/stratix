/**
 * world 订阅契约消费端（@since task_1798448643902_1；契约 docs/design/world-subscription-contract.md）。
 *
 * 钉住的四条：
 *   ① **无 manifest 则跳过**：槽里没有文件 ⇒ `status: 'absent'`（不抛、不猜）；
 *   ② 坏 manifest（schema 不符 / 必填缺失 / 不是 JSON）⇒ `status: 'invalid'`，继续看下一槽；
 *   ③ `health: failed` ⇒ 跳过（「world 在但坏了」= 不可达档）；`degraded` ⇒ 仍消费；
 *   ④ 槽序与显式路径：按 manifestDirs 顺序第一份合法的胜出；manifestPath 给了只读这一份。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  parseWorldManifest,
  readWorldManifest,
  WORLD_MANIFEST_RELATIVE,
  WORLD_MANIFEST_SCHEMA,
} from '../world-manifest';

let root = '';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'world-manifest-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: WORLD_MANIFEST_SCHEMA,
    publishedAt: '2026-12-28T09:00:00.000Z',
    build: { commit: 'c0ffee', fingerprint: 'a'.repeat(64), builtAt: '2026-12-28T08:59:30.000Z' },
    health: 'ok',
    world: { root: '/abs/stratix-world' },
    artifacts: [{ kind: 'source-tree', path: '/abs/stratix-world', status: 'ok' }],
    ...overrides,
  };
}

async function writeManifest(baseDir: string, body: unknown): Promise<string> {
  await fs.mkdir(path.join(baseDir, '.stratix'), { recursive: true });
  const file = path.join(baseDir, WORLD_MANIFEST_RELATIVE);
  await fs.writeFile(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  return file;
}

describe('readWorldManifest：无 manifest 则跳过', () => {
  it('① 槽里没有文件 ⇒ absent（不抛）', () => {
    expect(readWorldManifest({ manifestDirs: [path.join(root, 'nope-a'), path.join(root, 'nope-b')] }))
      .toEqual({ status: 'absent' });
    expect(readWorldManifest({})).toEqual({ status: 'absent' });
    expect(readWorldManifest({ manifestPath: path.join(root, 'nope.json') })).toEqual({ status: 'absent' });
  });

  it('① 合法 manifest ⇒ consumed，worldRoot 规范化带出', async () => {
    const file = await writeManifest(root, validManifest());
    const result = readWorldManifest({ manifestDirs: [root] });
    expect(result.status).toBe('consumed');
    if (result.status !== 'consumed') throw new Error('unreachable');
    expect(result.manifest.worldRoot).toBe('/abs/stratix-world');
    expect(result.manifest.manifestPath).toBe(file);
    expect(result.manifest.build.fingerprint).toBe('a'.repeat(64));
    expect(result.manifest.artifacts).toHaveLength(1);
  });
});

describe('readWorldManifest：坏 manifest 不消费、继续看下一槽', () => {
  it('② schema 不符 / 不是 JSON / 必填缺失 ⇒ invalid（最后一份无效的原因）', async () => {
    await writeManifest(root, validManifest({ schema: 'stratix.world-manifest/v0' }));
    expect(readWorldManifest({ manifestDirs: [root] })).toMatchObject({ status: 'invalid' });
    await writeManifest(root, '{ not json');
    expect(readWorldManifest({ manifestDirs: [root] })).toMatchObject({ status: 'invalid', reason: '不是合法 JSON' });
    await writeManifest(root, validManifest({ health: 'unknown' }));
    expect(readWorldManifest({ manifestDirs: [root] })).toMatchObject({ status: 'invalid', reason: 'health 不在 ok/degraded/failed 内' });
    await writeManifest(root, validManifest({ world: { root: 'relative/path' } }));
    expect(readWorldManifest({ manifestDirs: [root] })).toMatchObject({ status: 'invalid', reason: 'world.root 不是绝对路径' });
  });

  it('② 第一槽坏、第二槽好 ⇒ 消费第二槽', async () => {
    const bad = path.join(root, 'bad');
    const good = path.join(root, 'good');
    await writeManifest(bad, validManifest({ build: {} }));
    const goodFile = await writeManifest(good, validManifest());
    const result = readWorldManifest({ manifestDirs: [bad, good] });
    expect(result.status).toBe('consumed');
    if (result.status !== 'consumed') throw new Error('unreachable');
    expect(result.manifest.manifestPath).toBe(goodFile);
  });
});

describe('readWorldManifest：health 语义', () => {
  it('③ health=failed ⇒ 跳过（invalid 档 + 日志留痕）；health=degraded ⇒ 仍消费', async () => {
    const lines: string[] = [];
    await writeManifest(root, validManifest({ health: 'failed' }));
    expect(readWorldManifest({ manifestDirs: [root], logger: (line) => lines.push(line) }))
      .toMatchObject({ status: 'invalid', reason: 'health=failed' });
    expect(lines.some((line) => line.includes('health=failed'))).toBe(true);
    await writeManifest(root, validManifest({ health: 'degraded' }));
    const degraded = readWorldManifest({ manifestDirs: [root], logger: (line) => lines.push(line) });
    expect(degraded.status).toBe('consumed');
    expect(lines.some((line) => line.includes('health=degraded'))).toBe(true);
  });
});

describe('readWorldManifest：槽序与显式路径', () => {
  it('④ manifestPath 给了只读这一份（不探槽）', async () => {
    await writeManifest(root, validManifest({ world: { root: '/abs/from-slot' } }));
    const explicit = await writeManifest(path.join(root, 'elsewhere'), validManifest({ world: { root: '/abs/explicit' } }));
    const result = readWorldManifest({ manifestDirs: [root], manifestPath: explicit });
    expect(result.status).toBe('consumed');
    if (result.status !== 'consumed') throw new Error('unreachable');
    expect(result.manifest.worldRoot).toBe('/abs/explicit');
  });
});

describe('parseWorldManifest：逐字段校验（人话原因）', () => {
  it('artifacts 必须是数组，每项 kind/path/status 齐全且 path 绝对', () => {
    expect(parseWorldManifest(validManifest({ artifacts: 'x' }), 'p').ok).toBe(false);
    expect(parseWorldManifest(validManifest({ artifacts: [{ kind: 'hud-dist', path: 'rel', status: 'ok' }] }), 'p'))
      .toMatchObject({ ok: false, reason: 'artifacts[0].path 不是绝对路径' });
    expect(parseWorldManifest(validManifest({ artifacts: [{ kind: 'hud-dist', path: '/abs/dist', status: 'weird' }] }), 'p').ok).toBe(false);
    expect(parseWorldManifest(validManifest({ artifacts: [] }), 'p').ok).toBe(true);
    expect(parseWorldManifest('str', 'p')).toMatchObject({ ok: false, reason: '不是对象' });
  });
});
