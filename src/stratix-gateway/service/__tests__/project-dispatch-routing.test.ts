/**
 * 文件职责：**派单根按项目解析**的单测（@since task_1797345040499_19 · project-register-r1）——
 *   验「派单落哪个仓由**项目登记**说了算」这一步接线。
 *
 * 本文件钉住：
 *   ① 角色属于项目 P ⇒ 派单根 = **P 在注册表里登记的检出路径**（不是实例清单里的 path，
 *      也不是服务进程的 cwd）—— 这正是「退役派单根回落进程 cwd」那一步；
 *   ② 角色属于默认沙盒（项目 stratix，没登记）⇒ 派单根逐字不变（实例清单的 path）；
 *   ③ 项目已归档 ⇒ 不再拿它的检出当派单根（回落既有口径）；
 *   ④ 注册表里没有的项目 ⇒ 回落既有口径（行为不变，不装作有）；
 *   ⑤ 角色还没分配归属（instance_id = null）但**任务自带项目维度** ⇒ 派单根按**任务**
 *      的项目解析（现场验证补出来的缺：只看角色会退回进程 cwd ⇒ 代码落错仓）。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 `bootStratixService` + **真 git 检出**
 *   （`git init` 出来的空仓 —— 注册校验要求检出是 git 仓，用真 git 才验得出这条）；
 *   注册表走真的 Node 落盘实现（`<dataDir>/project-registry.json`）。
 *
 * 禁止事项：不 mock boot / 不 mock 注册表 / 不调真 CLI（transport 用只记 prompt 的假实现）。
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { materializeRosterCharacters } from '../../../app/services/persistence/roster-materializer';
import { createProjectRegistryService } from '../../../app/services/project-registry';
import {
  createNodeProjectRegistrySource,
  inspectNodeCheckout,
} from '../../../app/services/project-registry-node';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';

import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import { createServiceStorage, type ServiceStorage } from '../storage';

const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 假 transport：只记 prompt，立刻正常收尾（不调真 CLI、不花 token）。 */
function makeRecordingTransport(): TaskTransportFactory {
  return () => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text: 'ok' };
        yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
      },
    }),
  });
}

/** 造一个真 git 检出（`git init` 的空仓即可 —— 校验只看「是不是 git 仓」）。 */
function makeGitCheckout(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '--quiet'], { cwd: dir });
  return fs.realpathSync(dir);
}

describe('派单根按项目解析（project-register-r1）', () => {
  let root: string;
  let storage: ServiceStorage;
  let lraCheckout: string;
  let registry: ReturnType<typeof createProjectRegistryService>;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-project-routing-'));
    storage = await createServiceStorage({ dataDir: root, logger: noopLogger });
    lraCheckout = makeGitCheckout(path.join(root, 'lra-repo'));
    registry = createProjectRegistryService({
      source: createNodeProjectRegistrySource(root, noopLogger),
      inspectCheckout: inspectNodeCheckout,
    });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const db = (): ReturnType<typeof getDatabase>['getDatabase'] extends () => infer R ? R : never =>
    getDatabase().getDatabase();

  /** 开机（真组合根）+ 一份实例清单（默认沙盒 + 项目 lra 的实例条目）。 */
  function boot(): ReturnType<typeof bootStratixService> {
    // 活跃副本 = 默认沙盒（既有口径的对照组：没登记的项目走实例清单）。
    const store = createStore({ activeInstanceId: DEFAULT_INSTANCE_ID });
    return bootStratixService({
      store,
      db: db(),
      storage,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
      createTransport: makeRecordingTransport(),
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: Date.now(),
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          // 旧实例（在实例清单里、但没登记成项目）⇒ 走既有口径：派单根 = 实例清单的 path。
          instanceId: 'wsp_other',
          projectId: 'spx_other',
          path: path.join(root, 'other-path'),
          title: '旧副本',
          lastOpenedAt: Date.now(),
          pinned: false,
          archived: false,
          status: 'idle',
        },
        {
          // 实例清单里给的是**另一个目录** —— 注册表登记的检出路径必须压过它。
          instanceId: 'lra',
          projectId: 'spx_lra',
          path: path.join(root, 'instance-registry-path'),
          title: '乙项目',
          lastOpenedAt: Date.now(),
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
      projectRegistry: registry,
    });
  }

  /** 落在项目 lra 名下的角色 id（物化器加实例后缀）—— 三个用例共用。 */
  let characterId = '';

  it('角色属于项目 lra ⇒ 派单根 = 注册表登记的检出路径（压过实例清单与进程 cwd）', () => {
    const registered = registry.register({
      projectId: 'lra',
      name: '乙项目',
      checkoutPath: lraCheckout,
    });
    expect(registered.ok).toBe(true);

    // 项目 lra 名下放一个角色（归属维度 = 实例 id = 项目 id）。
    const materialized = materializeRosterCharacters(db(), {
      instanceId: 'lra',
      roles: [
        {
          id: 'ch-lra',
          name: '乙项目工人',
          persona: '在乙项目里干活',
          agentKind: 'claude-code',
          level: 1,
          experience: 0,
          contextEnabled: true,
        },
      ],
    });
    // 物化器给角色 id 加了实例后缀（`ch-lra_lra`）—— 用它实际落库的 id。
    expect(materialized.created).toHaveLength(1);
    characterId = materialized.created[0];

    const booted = boot();
    try {
      expect(booted.resolveDispatchRoot(characterId)).toBe(lraCheckout);
    } finally {
      booted.stop();
    }
  });

  it('角色属于没登记的旧实例 ⇒ 派单根逐字不变（实例清单的 path）', () => {
    // 旧实例 wsp_other：在实例清单里、**不在项目注册表里** ⇒ 走既有口径（实例清单的 path）。
    const materialized = materializeRosterCharacters(db(), {
      instanceId: 'wsp_other',
      roles: [
        {
          id: 'ch-other',
          name: '旧副本工人',
          persona: '在旧副本里干活',
          agentKind: 'claude-code',
          level: 1,
          experience: 0,
          contextEnabled: true,
        },
      ],
    });
    expect(materialized.created).toHaveLength(1);
    const booted = boot();
    try {
      expect(booted.resolveDispatchRoot(materialized.created[0])).toBe(path.join(root, 'other-path'));
    } finally {
      booted.stop();
    }
  });

  it('world 项目按实例 id 字面量直登 ⇒ 派单根命中登记检出（不落实例清单/cwd）', () => {
    // task_1798354347777_3：world 源项目的 projectId 就是实例 id 字面量（如 wsp_world，
    // 带**下划线**）—— canonical 折叠（下划线→连字符）后不再是它，修表前只能落空
    // （实例清单里没有 ⇒ 一路退到进程 cwd，代码落错仓）。修表后直查优先、canonical
    // 只作迁移回落 ⇒ 命中注册表登记的检出路径。
    const worldCheckout = makeGitCheckout(path.join(root, 'world-repo'));
    const registered = registry.register({
      projectId: 'wsp_world',
      name: 'world 仓',
      checkoutPath: worldCheckout,
    });
    expect(registered.ok).toBe(true);

    const materialized = materializeRosterCharacters(db(), {
      instanceId: 'wsp_world',
      roles: [
        {
          id: 'ch-world',
          name: 'world 工人',
          persona: '在 world 仓里干活',
          agentKind: 'claude-code',
          level: 1,
          experience: 0,
          contextEnabled: true,
        },
      ],
    });
    expect(materialized.created).toHaveLength(1);

    const booted = boot();
    try {
      expect(booted.resolveDispatchRoot(materialized.created[0], 'wsp_world')).toBe(worldCheckout);
    } finally {
      booted.stop();
    }
  });

  it('既没登记、也不在实例清单里 ⇒ 回落进程 cwd（既有口径的最后一级）', () => {
    const materialized = materializeRosterCharacters(db(), {
      instanceId: 'wsp_unknown',
      roles: [
        {
          id: 'ch-unknown',
          name: '无主工人',
          persona: '没有归属的人',
          agentKind: 'claude-code',
          level: 1,
          experience: 0,
          contextEnabled: true,
        },
      ],
    });
    expect(materialized.created).toHaveLength(1);
    const booted = boot();
    try {
      expect(booted.resolveDispatchRoot(materialized.created[0])).toBe(process.cwd());
    } finally {
      booted.stop();
    }
  });

  it('角色未分配归属 + 任务自带项目维度 ⇒ 派单根 = 该项目注册表登记的检出路径', () => {
    // 角色档案的归属是 null（待分配）—— 现场验证补出来的缺：
    //   派单时调用方已经显式指定了项目（任务的 instanceId），角色却还没分配归属
    //   ⇒ 只看角色会一路退回「实例清单 / 进程 cwd」，代码就落错仓了。
    const now = Date.now();
    db()
      .prepare(
        `INSERT INTO characters
           (id, name, kind, persona, level, exp, skin_id, created_at, updated_at, instance_id, role_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run('ch-unassigned', '未归属工人', 'claude-code', '待分配', 1, 0, 'default', now, now);

    const booted = boot();
    try {
      // 没有任务维度 ⇒ 既有口径（角色未归属 + 大厅态无活跃副本 ⇒ 回落进程 cwd）。
      expect(booted.resolveDispatchRoot('ch-unassigned')).toBe(process.cwd());
      // 任务自带项目维度（项目 lra）⇒ 派单根 = 注册表登记的检出路径。
      expect(booted.resolveDispatchRoot('ch-unassigned', 'lra')).toBe(lraCheckout);
      // 任务维度指向**没登记**的项目 ⇒ 回落既有口径（实例清单的 path），不装作有。
      expect(booted.resolveDispatchRoot('ch-unassigned', 'wsp_other')).toBe(
        path.join(root, 'other-path'),
      );
    } finally {
      booted.stop();
    }
  });

  it('项目归档后不再拿它的检出当派单根（回落既有口径）', () => {
    const archived = registry.archive('lra', true);
    expect(archived.ok).toBe(true);
    const booted = boot();
    try {
      // 归档项目 ⇒ 不走注册表的检出路径，回落实例清单登记的 path。
      expect(booted.resolveDispatchRoot(characterId)).toBe(path.join(root, 'instance-registry-path'));
    } finally {
      booted.stop();
    }
    // 复原（下一个用例还要用它）。
    const restored = registry.archive('lra', false);
    expect(restored.ok).toBe(true);
  });
});
