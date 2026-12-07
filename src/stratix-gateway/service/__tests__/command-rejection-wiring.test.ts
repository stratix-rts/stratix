/**
 * 文件职责：组合根接线单测（mission_1796653799589_22 K3）—— 验三件事：
 *   ① createStratixService 的 onCommandRejected 真的接到了 mission / task 两个管理器；
 *   ② bootStratixService 把 onCommandRejected 透传下去（service 进程入口走的是这一跳）；
 *   ③ 没给端口时照常工作（缺省范式 = 不上报、不抛，拒绝照旧返回 null）。
 * 输入：自足单测（createStore() 隔离世界态；boot 用例用临时目录里的真 SQLite 库，与 boot.test.ts 同一写法）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 绕过组合根自己建管理器 —— 这里验的就是组合根的接线（管理器自己的用例在 core/__tests__/command-rejection.test.ts）；
 *   2. mock 掉 boot —— 这一跳只有真跑 bootStratixService 才走得到。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { resetBus } from '../../../core/bus';
import type { CoreCommandRejection } from '../../../core/command-rejection';
import { createStore } from '../../../core/store';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import { createStratixService, type StratixService } from '../stratix-service';

function spy(): { readonly port: (rejection: CoreCommandRejection) => void; readonly calls: CoreCommandRejection[] } {
  const calls: CoreCommandRejection[] = [];
  return { calls, port: (rejection) => { calls.push(rejection); } };
}

const activeOf = (store: ReturnType<typeof createStore>): string | null => store.getState().activeInstanceId ?? null;

/** 经组合根的两个写入面各制造一次拒绝：不存在的编组任务点确认 + 给不在档的角色派任务。 */
function provokeRejections(service: StratixService): void {
  expect(service.mission.decideMission('mission_nope', 'accept')).toBeNull();
  expect(service.task.assignTask({ characterId: 'character_ghost', prompt: '干点活' })).toBeNull();
}

function expectedRejections(instanceId: string | null): CoreCommandRejection[] {
  return [
    { command: 'mission.confirm', code: 'not-found', targetId: 'mission_nope', instanceId },
    { command: 'task.assign', code: 'not-found', targetId: 'character_ghost', instanceId },
  ];
}

describe('组合根接线：命令拒绝上报口（mission_1796653799589_22 K3）', () => {
  afterEach(() => {
    // 总线是进程内单例：每个用例之间清一次，避免上一个用例的订阅串味。
    resetBus();
  });

  it('createStratixService：onCommandRejected 接到了 mission 与 task 两个管理器', () => {
    const store = createStore();
    const { calls, port } = spy();
    const service = createStratixService({ store, onCommandRejected: port });

    provokeRejections(service);

    expect(calls).toEqual(expectedRejections(activeOf(store)));
    expect(store.getState().missions).toHaveLength(0);
    expect(store.getState().tasks ?? []).toHaveLength(0);

    service.stop();
  });

  it('createStratixService：没给端口时拒绝照旧返回 null，不抛、不建任务', () => {
    const store = createStore();
    const service = createStratixService({ store });

    expect(() => provokeRejections(service)).not.toThrow();

    expect(store.getState().missions).toHaveLength(0);
    expect(store.getState().tasks ?? []).toHaveLength(0);

    service.stop();
  });

  it('bootStratixService：onCommandRejected 透传到 service 的两个管理器（service 进程入口走的就是这一跳）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-rejection-wiring-'));
    const database = await initializeDatabase({ dataDir: dir });
    const db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);

    try {
      const store = createStore();
      const { calls, port } = spy();
      const booted = bootStratixService({ store, db, detectAgents: false, onCommandRejected: port });

      provokeRejections(booted.service);

      expect(calls).toEqual(expectedRejections(activeOf(store)));
      expect(store.getState().missions).toHaveLength(0);
      expect(store.getState().tasks ?? []).toHaveLength(0);

      booted.stop();
    } finally {
      destroyDatabase();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
