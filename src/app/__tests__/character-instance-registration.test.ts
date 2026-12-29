/**
 * 测试：**角色登记到指定副本**（@since task_1798582816926_20 · 断点②）。
 *
 * 事故形态：此前**没有任何合规入口**能造出归属某个项目名下的角色 ——
 *   `stratix_character_create` 的 schema 不收归属参数；默认角色只在项目登记带
 *   `default_roles` 时才物化 ⇒「注册项目 → 项目名下有角色 → 立刻能派单」闭环断在这里。
 *
 * 覆盖：
 *   ① 带 `instance_id` 建档 ⇒ 角色归那一本副本名下（库里那一行带 instance_id）；
 *   ② 守门依赖的归属解析（`resolveCharacterInstanceOrNull`）解析出该副本
 *      ⇒ 派单落点守门（`character_instance_mismatch` 两档拒绝）判定通过；
 *   ③ 走注册表（方言层 + schema 门）用**驼峰拼写** `instanceId` 也认；
 *   ④ 副本不存在 / 该副本已有同名角色 ⇒ 零副作用拒收。
 *
 * 驱动：真实 sql.js 适配器 + 临时文件库 + 真实 store（不 mock 被测对象）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createStore, type CoreStore } from '../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type DetectedAgent,
  type ProjectInstanceId,
  type WorldState,
} from '../../core/types';

import { recordToCharacterView } from '../services/persistence/character-record';
import { ensureGameSaveTables, loadCharacters } from '../services/persistence/game-save-dao';
import {
  ensureInstanceMirror,
  readInstanceWorldState,
} from '../services/persistence/instance-loader-mirror';
import { createProjectCharacterMaterializer } from '../services/project-role-materializer';

import { McpToolError } from '../../stratix-gateway/mcp/envelope';
import { createToolRegistry } from '../../stratix-gateway/mcp/registry';
import { characterCreateTool } from '../../stratix-gateway/mcp/tools/character';
import {
  guardCharacter,
  readWorldState,
  resolveCharacterInstanceOrNull,
} from '../../stratix-gateway/mcp/tools/common';
import type { CharacterInstanceRegistrationSpec, McpHost } from '../../stratix-gateway/mcp/types';

/** 目标副本（一个「显式登记过的项目」）。 */
const INSTANCE = 'wsp_world';

let tmpDir = '';
let db: Database;
let store: CoreStore;

const DETECTED: DetectedAgent[] = [
  {
    kind: 'kimi',
    tier: 'T1',
    installed: true,
    status: 'installed',
    version: '1.0.0',
    path: '/usr/bin/kimi',
  },
];

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-character-instance-'));
  db = new Database(path.join(tmpDir, 'game.sqlite'));
  await db.initialize();
  ensureGameSaveTables(db);
  store = createStore({
    characters: [],
    detectedAgents: DETECTED,
    units: [],
    missions: [],
    tasks: [],
  } as Partial<WorldState>);
  // 镜像桶（副本实体）要装上 store，publish 才落得下（与组合根同一口径）。
  ensureInstanceMirror(store);
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** 宿主（组合根那一侧的真实接线：登记口 + 在档角色回查 + 按副本取数）。 */
function makeHost(): McpHost {
  const register = createProjectCharacterMaterializer({
    db,
    store,
    instanceExists: (instanceId) => instanceId === INSTANCE,
  });
  return {
    getWorldState: () => store.getState(),
    getWorldStateForInstance: (instanceId: ProjectInstanceId) =>
      readInstanceWorldState(store, instanceId),
    findCharacterRecord: (characterId: string) => {
      const record = loadCharacters(db).find((item) => item.id === characterId);
      return record ? recordToCharacterView(record) ?? undefined : undefined;
    },
    registerCharacterInInstance: (spec: CharacterInstanceRegistrationSpec) => register(spec),
  } as unknown as McpHost;
}

interface CreateData {
  character_id: string;
  unit_id: string | null;
  instance_id?: string;
  character: { id: string; name: string; agent_kind: string | null; skin_id: string | null };
}

async function callCreate(host: McpHost, args: Record<string, unknown>): Promise<CreateData> {
  const result = await characterCreateTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: CreateData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

function countRows(): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM characters').get() as { n?: number };
  return Number(row?.n ?? 0);
}

/**
 * 抓一次同步抛出的错误。
 * why 不用 `expect(...).rejects`：工具 handler 是**同步**函数（抛错发生在求值那一刻，
 *   不是返回的 promise 被拒）⇒ 直接把调用包进 thunk 才能断言。
 */
async function captureError(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('预期抛错，但调用成功了');
}

describe('角色登记到指定副本（断点②）', () => {
  it('带 instance_id 建档 ⇒ 角色归那一本副本名下（库里那一行带 instance_id）', async () => {
    const host = makeHost();

    const data = await callCreate(host, { name: 'Neo', instance_id: INSTANCE, archetype: 'kimi' });

    expect(data.instance_id).toBe(INSTANCE);
    expect(data.character.name).toBe('Neo');
    expect(data.character.agent_kind).toBe('kimi');
    // 登记到副本的角色**不上场**（上场单位由 core 的建档通道投影）⇒ 没有单位就是 null，不编造。
    expect(data.unit_id).toBeNull();

    const row = db
      .prepare('SELECT id, name, kind, instance_id, role_id FROM characters WHERE id = ?')
      .get(data.character_id) as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(String(row?.instance_id)).toBe(INSTANCE);
    expect(String(row?.kind)).toBe('kimi');
  });

  it('归属解析解析出该副本 ⇒ 派单落点守门判定通过（不报 character_instance_mismatch）', async () => {
    const host = makeHost();
    const data = await callCreate(host, { name: 'Neo', instance_id: INSTANCE, archetype: 'kimi' });

    // 守门依赖的归属解析（先活 store → 再驾驶面 → 再在档回查）。
    const characterHome = resolveCharacterInstanceOrNull(host, data.character_id);
    expect(characterHome).toBe(INSTANCE);

    // 派单落点守门的第一档拒绝条件：显式 instance 与角色归属不一致 ⇒ character_instance_mismatch。
    // 这里断言「显式指派的那本副本 == 角色归属副本」⇒ 该档不触发。
    const explicitInstance = INSTANCE;
    expect(characterHome === explicitInstance).toBe(true);

    // 守门本身（角色在册 / 绑了 agent / CLI 已检出 / 不离线）也过。
    const state = readWorldState(host, explicitInstance);
    expect(state.characters.map((item) => item.id)).toContain(data.character_id);
    const guarded = guardCharacter(state, data.character_id, 'assign', host.findCharacterRecord);
    expect(guarded.id).toBe(data.character_id);
    expect(guarded.agentKind).toBe('kimi');
  });

  it('走注册表（方言层 + schema 门）：驼峰拼写 instanceId 也认', async () => {
    const host = makeHost();
    const registry = createToolRegistry();
    registry.registerTool(characterCreateTool);
    const tool = registry.getTool('stratix_character_create');
    expect(tool).toBeDefined();

    const result = await tool!.handler(
      { name: 'Neo', instanceId: INSTANCE, archetype: 'kimi' },
      host,
    );
    const envelope = result.structuredContent as { ok: boolean; data: CreateData };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.instance_id).toBe(INSTANCE);

    const row = db
      .prepare('SELECT instance_id FROM characters WHERE id = ?')
      .get(envelope.data.character_id) as Record<string, unknown> | undefined;
    expect(String(row?.instance_id)).toBe(INSTANCE);
  });

  it('副本不存在 ⇒ 零副作用拒收（不建一半，库里没有新行）', async () => {
    const host = makeHost();

    const error = await captureError(() =>
      characterCreateTool.handler({ name: 'Neo', instance_id: 'wsp_not_registered' }, host),
    );
    expect(error).toBeInstanceOf(McpToolError);
    expect(countRows()).toBe(0);
  });

  it('该副本已有同名角色 ⇒ 零副作用拒收（不建第二行）', async () => {
    const host = makeHost();
    await callCreate(host, { name: 'Neo', instance_id: INSTANCE, archetype: 'kimi' });

    const error = await captureError(() =>
      characterCreateTool.handler({ name: 'neo', instance_id: INSTANCE, archetype: 'kimi' }, host),
    );
    expect(error).toBeInstanceOf(McpToolError);
    expect(countRows()).toBe(1);
  });

  it('默认沙盒不用显式指定（那不是「登记到副本」，是缺省归属）', async () => {
    const host = makeHost();
    const error = await captureError(() =>
      characterCreateTool.handler({ name: 'Neo', instance_id: DEFAULT_INSTANCE_ID }, host),
    );
    expect(error).toBeInstanceOf(McpToolError);
    expect(countRows()).toBe(0);
  });
});
