/**
 * 回归单测（mission_1796650494948_11 · task_1796759461671_10）：**整份替换之后，角色守门读 characters 不丢角色**。
 *
 * 真机现象（2026-12-07，专用实例 master `3a8f4bb3`，20:46 重启后）：
 *   21:25–21:31 经 `stratix_task_assign` 给织云 / 砚青派单，连续返回 `unknown_character`
 *   「未找到角色…的档案」；21:40 用同一批 id 逐个探活又全部通过角色守门。
 *
 * 机制（本文件钉住的接缝，全部真实件：真 SQLite + 真 world-snapshot.json + 真 boot）：
 *   `project.enter` / `project.exit` 走 instance-loader 的 **`store.replaceEntities`（整份替换）**
 *   —— 替换后的 characters = 「store 里属于目标副本的角色」+「characters 表里该副本的行」。
 *   `stratix_task_assign` 的角色守门（mcp/tools/common 的 guardCharacter）只查 `state.characters`。
 *   ⇒ 替换那一轮没被带过去的角色，对 MCP 就是 unknown_character，直到下一次替换 / 重启再被带回来。
 *
 * 两条用例各钉一件事：
 *   ① **开机后新建的角色，切走再切回（两轮整份替换）仍在名册里** —— 靠组合根的角色写穿
 *      （mission_228 S2：五条写命令同步落 characters 表）。事故版本 `3a8f4bb3` 没有写穿 ⇒
 *      新角色只活在 store 与防抖快照里，替换之后读不回来 ⇒ 这条在 `3a8f4bb3` 上红。
 *   ② **现状断言（未修的缺口，不是期望行为）**：停在别的副本期间，本副本角色对角色守门就是
 *      unknown_character。写下来是为了让修掉它的那一次改动红掉这条、提醒改断言；
 *      在那之前它如实记录「MCP 的名册跟着 HUD 的活跃副本走」。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ensureGameSaveTables } from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../core/types';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import { guardCharacter } from '../../mcp/tools/common';

import { bootStratixService } from '../boot';
import { createServiceStorage, type ServiceStorage } from '../storage';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;
const OTHER_INSTANCE = 'wsp_uc_other';

const noopLogger = (): void => undefined;

/**
 * 角色守门的拒绝码（与 `stratix_task_assign` 同一个函数：guardCharacter）。
 * `detectAgents: false` ⇒ 没有 CLI 被检出 ⇒ 过了角色这一关的角色停在 `agent_not_installed`
 * ——与父会话真机探活「不带 driver 停在 driver_not_active」同一个用法：只看它有没有被判不存在。
 */
function gateCode(state: WorldState, characterId: string): string {
  try {
    guardCharacter(state, characterId, 'assign');
    return 'ok';
  } catch (error) {
    return String((error as { code?: unknown }).code ?? 'no-code');
  }
}

/** 轮询等 core 裁决落地（进 / 出副本是异步链：inspect → load → 写状态）。 */
async function waitForState(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待 core 裁决落点超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('整份替换之后角色守门读 characters 不丢角色（mission_1796650494948_11）', () => {
  let dir: string;
  let otherDir: string;
  let storage: ServiceStorage;
  let snapshotPath: string;

  /** 开一次机（大厅态；快照角色 + characters 表行都恢复进同一份 store）。 */
  const boot = (store: CoreStore) =>
    bootStratixService({
      store,
      db: getDatabase().getDatabase(),
      storage,
      snapshotPath,
      dataDir: dir,
      detectAgents: false,
      logger: noopLogger,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: dir,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: OTHER_INSTANCE,
          projectId: 'spx_uc_other',
          path: otherDir,
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
    });

  const enter = async (store: CoreStore, instanceId: string): Promise<void> => {
    emitCommand({ type: 'project.enter', instanceId });
    await waitForState(() => store.getState().activeInstanceId === instanceId);
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-uc-replace-'));
    otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-uc-replace-other-'));
    storage = await createServiceStorage({ dataDir: dir, logger: noopLogger });
    ensureGameSaveTables(getDatabase().getDatabase());

    // 专用服务拓扑的事实：角色跨重启的事实源是 world-snapshot.json（开机水合进 store）。
    snapshotPath = path.join(dir, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [],
        characters: [
          {
            id: 'ch-snap',
            name: '快照里的人',
            agentKind: 'claude-code',
            persona: '干活的',
            level: 2,
            exp: 30,
            appearanceJson: null,
            bodyType: null,
            skinId: 'skin-default',
            externalSessionId: null,
            contextEnabled: true,
            createdAt: T0,
          },
        ],
      }),
      'utf8'
    );
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  test('开机后新建的角色：切到别副本再切回（两轮整份替换）仍在名册里，角色守门认得', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      expect(store.getState().characters.map((c) => c.id)).toEqual(['ch-snap']);

      // 进默认沙盒后经 core 建一个新角色（与 MCP stratix_character_create 同一条命令）。
      await enter(store, DEFAULT_INSTANCE_ID);
      emitCommand({
        type: 'character.create',
        name: '开机后新建',
        agentKind: 'claude-code',
        skinId: 'skin-default',
      });
      const createdId =
        store.getState().characters.find((c) => c.name === '开机后新建')?.id ?? '';
      expect(createdId).not.toBe('');
      expect(store.getState().characters.map((c) => c.id)).toEqual(
        expect.arrayContaining(['ch-snap', createdId])
      );

      // ★ 两轮整份替换：切到别副本（本副本角色全部换出 store）再切回。
      await enter(store, OTHER_INSTANCE);
      expect(store.getState().characters.some((c) => c.id === 'ch-snap')).toBe(false);
      await enter(store, DEFAULT_INSTANCE_ID);

      // ★ 替换之后读 characters：快照角色与开机后新建的角色都在。
      expect(store.getState().characters.map((c) => c.id)).toEqual(
        expect.arrayContaining(['ch-snap', createdId])
      );
      // ★ 角色守门（stratix_task_assign 同一个函数）：两个角色都不许被判不存在。
      expect(gateCode(store.getState(), 'ch-snap')).toBe('agent_not_installed');
      expect(gateCode(store.getState(), createdId)).toBe('agent_not_installed');
    } finally {
      // 开机孤儿对账是异步的 ⇒ 收摊前等它收完（task_243 R4 同款）。
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('现状断言（未修的缺口）：停在别的副本期间，本副本角色对角色守门是 unknown_character', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      await enter(store, DEFAULT_INSTANCE_ID);
      expect(gateCode(store.getState(), 'ch-snap')).toBe('agent_not_installed');

      // HUD / 任何客户端进了别的副本 ⇒ 整份替换把沙盒角色换出 store ⇒ MCP 守门判它不存在。
      // 这正是 2026-12-07 那一幕的形状；修掉它（守门不再只认当前副本的 store）时这条会红 —— 那是该改断言的时候。
      await enter(store, OTHER_INSTANCE);
      expect(gateCode(store.getState(), 'ch-snap')).toBe('unknown_character');

      // 切回本副本 ⇒ 又能过（「间歇性」的另一半：不是角色没了，是这一轮替换没带上它）。
      await enter(store, DEFAULT_INSTANCE_ID);
      expect(gateCode(store.getState(), 'ch-snap')).toBe('agent_not_installed');
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });
});
