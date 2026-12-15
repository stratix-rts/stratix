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
 *   ② **在档但被换出活跃副本 ⇒ 自解释错误码**（R2，task_1796761030598_19 改钉；上一轮是「现状断言
 *      （未修的缺口）」）：停在别的副本期间，**store（界面投影）里**本副本角色对角色守门是
 *      character_not_in_active_instance（不再是 unknown_character）—— 守门照旧拒绝，但拒绝的理由
 *      说对：角色在档，只是 store 跟着 HUD 的活跃副本走、被整份替换换出。
 *      ★ **路线 B 之后（task_1797315546311_14 · mission_1797313734725_10，owner 拍板两次）**：
 *      MCP 驾驶面**按副本显式取数、缺省默认沙盒** —— 驾驶面读的那一份名册**不再被界面切副本换空**
 *      （本用例新增断言：驾驶面那份读数里，沙盒角色仍过得了守门）。
 *      「切回本副本后恢复」的断言留着（store 侧的事实没变）。
 *   ③ **副本切换日志**（R2）：activeInstanceId 每变一次，logger 收到一行（替换前后的角色数 / 在办任务数）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ensureGameSaveTables } from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { readInstanceWorldState } from '../../../app/services/persistence/instance-loader-mirror';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type CharacterView, type WorldState } from '../../../core/types';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import { McpToolError } from '../../mcp/envelope';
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
function gateCode(
  state: WorldState,
  characterId: string,
  findRecord?: (characterId: string) => CharacterView | undefined
): string {
  try {
    guardCharacter(state, characterId, 'assign', findRecord);
    return 'ok';
  } catch (error) {
    return String((error as { code?: unknown }).code ?? 'no-code');
  }
}

/** 守门抛出的那个错本体（断言 message / details 用）。 */
function gateError(
  state: WorldState,
  characterId: string,
  findRecord?: (characterId: string) => CharacterView | undefined
): McpToolError {
  try {
    guardCharacter(state, characterId, 'assign', findRecord);
  } catch (error) {
    return error as McpToolError;
  }
  throw new Error(`角色「${characterId}」通过了角色守门，本用例要的是被拒`);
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

  /** 开一次机（大厅态；快照角色 + characters 表行都恢复进同一份 store）。logger 缺省不记。 */
  const boot = (store: CoreStore, logger: (line: string) => void = noopLogger) =>
    bootStratixService({
      store,
      db: getDatabase().getDatabase(),
      storage,
      snapshotPath,
      dataDir: dir,
      detectAgents: false,
      logger,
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

  test('在档但被换出活跃副本 ⇒ 自解释错误码：停在别的副本期间，本副本角色对角色守门是 character_not_in_active_instance', async () => {
    const store = createStore();
    const booted = boot(store);
    // 与 src/stratix-gateway/index.ts 同一条接线：守门的回查口 = booted.resolveCharacter
    // （组合根那把「按 id 回库」的尺子，原样导出）。
    const gate = (characterId: string) => gateCode(store.getState(), characterId, booted.resolveCharacter);
    try {
      await enter(store, DEFAULT_INSTANCE_ID);
      expect(gate('ch-snap')).toBe('agent_not_installed');

      // HUD / 任何客户端进了别的副本 ⇒ 整份替换把沙盒角色换出 store。
      await enter(store, OTHER_INSTANCE);
      expect(store.getState().characters.some((c) => c.id === 'ch-snap')).toBe(false);
      // ★ 不再是 unknown_character：守门照旧拒绝，但理由说对 —— 角色在档，只是不在活跃副本的世界态里。
      expect(gate('ch-snap')).toBe('character_not_in_active_instance');
      // 尺子确实是 booted.resolveCharacter：store 里没有它，回库查得到。
      expect(booted.resolveCharacter('ch-snap')?.id).toBe('ch-snap');
      // 对照：不给回查口（宿主没挂 findCharacterRecord）⇒ 旧行为逐字不变。
      expect(gateCode(store.getState(), 'ch-snap')).toBe('unknown_character');
      // 对照：store 与 characters 表两处都没有 ⇒ 仍是不存在。
      expect(gate('ch-ghost')).toBe('unknown_character');
      // 信封说清是哪两处对不上（details 里 null 保持 null，文案里才写「未标注」）。
      const error = gateError(store.getState(), 'ch-snap', booted.resolveCharacter);
      const owner = booted.resolveCharacter('ch-snap')?.instanceId ?? null;
      expect(error.details).toEqual({
        character_id: 'ch-snap',
        character_instance: owner,
        active_instance: OTHER_INSTANCE,
      });
      expect(error.message).toBe(
        `角色「ch-snap」在档，但不在当前活跃副本的世界态里（活跃副本：${OTHER_INSTANCE}；角色归属：`
          + `${owner ?? '未标注'}）—— 世界态跟着界面进入的副本走，有客户端切走了副本`
      );
      expect(error.retryable).toBe(false);
      expect(error.hint).toBe(
        '让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试'
      );

      // ★ 路线 B（task_1797315546311_14）：**驾驶面按副本取数**（缺省默认沙盒）——
      //   界面停在别的副本期间，驾驶面读的那一份名册**仍是沙盒的**（不再被整份替换换空）：
      //   角色守门过得了「在名册里」这一关（停在下一关：CLI 未检出 —— 夹具 detectAgents: false）。
      const drivingGate = (characterId: string) =>
        gateCode(readInstanceWorldState(store, DEFAULT_INSTANCE_ID), characterId, booted.resolveCharacter);
      expect(drivingGate('ch-snap')).toBe('agent_not_installed');
      // 界面投影那份照旧只看到活跃副本（投影语义不变）。
      expect(store.getState().characters.some((c) => c.id === 'ch-snap')).toBe(false);

      // 切回本副本 ⇒ 又能过（「间歇性」的另一半：不是角色没了，是这一轮替换没带上它）。
      await enter(store, DEFAULT_INSTANCE_ID);
      expect(gate('ch-snap')).toBe('agent_not_installed');
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('副本切换日志：经 core 命令切副本，每次切换 logger 收到一行（不漏不重）；stop 之后不再记', async () => {
    const store = createStore();
    const lines: string[] = [];
    const booted = boot(store, (line) => lines.push(line));
    const switchLines = () => lines.filter((line) => line.includes('副本切换：'));
    try {
      // 开机是大厅态：还没切换过 ⇒ 没有日志行。
      expect(switchLines()).toEqual([]);
      // 「替换前」的角色数 = 开机恢复后的名册人数（本文件各用例共用一个库：上一条用例建的角色也在档）。
      const roster = store.getState().characters.length;
      expect(roster).toBeGreaterThanOrEqual(1);
      expect(store.getState().characters.map((c) => c.id)).toContain('ch-snap');

      await enter(store, DEFAULT_INSTANCE_ID);
      await enter(store, OTHER_INSTANCE);
      await enter(store, DEFAULT_INSTANCE_ID);

      // 一次切换一行：from / to 两个副本 id + 替换前后的角色数 / 在办任务数。
      expect(switchLines()).toEqual([
        `[service] 副本切换：大厅 → ${DEFAULT_INSTANCE_ID}；角色 ${roster} → ${roster}，在办任务 0 → 0`,
        `[service] 副本切换：${DEFAULT_INSTANCE_ID} → ${OTHER_INSTANCE}；角色 ${roster} → 0，在办任务 0 → 0`,
        `[service] 副本切换：${OTHER_INSTANCE} → ${DEFAULT_INSTANCE_ID}；角色 0 → ${roster}，在办任务 0 → 0`,
      ]);
      // 日志里不出现角色名与任何正文。
      expect(lines.some((line) => line.includes('快照里的人'))).toBe(false);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }

    // stop() 解除订阅：之后 activeInstanceId 再变也不记。
    const logged = switchLines().length;
    store.setState((state) => ({ ...state, activeInstanceId: 'wsp_uc_after_stop' }));
    expect(switchLines()).toHaveLength(logged);
  });
});
