/**
 * 集成测试：**push 任务的交付合同（workspace）持久化**（@since task_1797944001849_18）。
 *
 * 事故背景（task_1797937065440_7 · R3a，真机）：派单面把 `workspace.extra_rw_paths`
 *   （world 仓可写洞）原样带进任务快照（core 的 task.assign → task.queued 快照里 workspace 在场，
 *   派单当场还采了附加仓基线 sidecar），但落库搬运 `pullTaskPersistFields` 只认 pull 任务
 *   修前 ⇒ push 行的 `task_meta` 落 NULL ⇒ 重启/回读后 `workspace` 拿不回来
 *   ⇒ `executionOptionsFor` 不物化 `extraWritableDirs` ⇒ bwrap bind 清单没有可写洞
 *   ⇒ worker 在 world 仓 `git switch -c` 撞 EROFS（只读文件系统）。
 *
 * 本守卫钉的就是那条断链：**push 任务 → 落库 → 读回 → executionOptionsFor → 沙箱白名单**，
 *   四段合成一条真实装配链（不用 mock 假装通过）：
 *   ① 字段级：taskEventToRecord / pullTaskPersistFields（拆车位断言）；
 *   ② 真库往返：sql.js 临时文件库 upsert → loadTaskById → toCharacterTask；
 *   ③ 装配断言：读回的任务按 executionOptionsFor 的物化判式得出 extraWritableDirs；
 *   ④ argv 级：白名单清单末尾多一条仓路径（`--bind <仓> <仓>` 的原料，真 bwrap 冒烟在
 *      sandbox-extra-writable-paths.test.ts 已有，本件不重复真机 spawn）。
 *
 * 边界（零回归口径）：
 *   - 不带 workspace 的 push 任务 ⇒ task_meta 仍 NULL、读回不带键、extraWritableDirs 不物化；
 *   - pull 任务的 workspace 落库口径与修复前相同（同一车位，恒搬运）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CharacterTask } from '../../../core/types';
import { toCharacterTask } from '../../services/persistence/instance-loader-node';
import {
  loadTaskById,
  upsertTask,
} from '../../services/persistence/task-record-dao';
import {
  pullTaskPersistFields,
  taskEventToRecord,
} from '../../services/task-service';
import {
  buildSandboxWhitelist,
  checkExtraWritablePath,
} from '../../services/cli-transport/sandbox-whitelist';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-task-ws-push-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

async function openStratix(dir: string): Promise<StratixDatabase> {
  const db = new StratixDatabase({ dataDir: dir, filename: FILENAME });
  await db.init();
  db.initialize();
  return db;
}

/** 造一条 push（派单式）任务快照：source 缺席 = push 身份（与派单面实际形状一致）。 */
function pushTask(taskId: string, workspace?: CharacterTask['workspace']): CharacterTask {
  return {
    id: taskId,
    characterId: 'ch-1',
    prompt: '把 world 仓的可写洞钉回来',
    status: 'queued',
    output: '',
    createdAt: 1000,
    startedAt: null,
    endedAt: null,
    ...(workspace !== undefined ? { workspace } : {}),
  };
}

/** executionOptionsFor 的物化判式（task-service.ts:4427 的逐字口径；私有函数不导出 ⇒ 本地复刻）。 */
function materializeExtraWritableDirs(
  task: Pick<CharacterTask, 'workspace'>,
): readonly string[] | undefined {
  const extraRwPaths = task.workspace?.extraRwPaths;
  return extraRwPaths !== undefined && extraRwPaths.length > 0 ? [...extraRwPaths] : undefined;
}

describe('push 任务的交付合同落库（task_1797944001849_18）', () => {
  test('字段级：push 快照经 taskEventToRecord 搬运 workspace；pull 快照同样在车位上', () => {
    const workspace = { extraRwPaths: ['/home/hotjp/Work/stratix-world'] };
    const record = taskEventToRecord(pushTask('task_push_ws', workspace));
    expect(record.workspace).toEqual({ extraRwPaths: ['/home/hotjp/Work/stratix-world'] });
    // 拆车位断言：pullTaskPersistFields 只管 SAC A1 字段；pull 任务的 workspace 由主记录携带。
    const pullRecord = taskEventToRecord({
      ...pushTask('task_pull_ws', workspace),
      source: 'pull',
    } as CharacterTask);
    expect(pullRecord.workspace).toEqual(workspace);
    expect('workspace' in pullTaskPersistFields({ ...pushTask('x'), source: 'pull', workspace } as CharacterTask)).toBe(false);
  });

  test('真库往返：push 行带 workspace 落库，读回是结构化合同', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      const workspace = {
        branch: 'stratix/task_1797937065440_7',
        extraRwPaths: ['/home/hotjp/Work/stratix-world'],
        delivery: {
          allowedPaths: ['docs/'],
          forbiddenPaths: [],
          verificationCommands: ['npm test'],
        },
      };
      upsertTask(raw, {
        ...taskEventToRecord(pushTask('task_r3a', workspace)),
        driver: 'external:xunji',
      });
      const loaded = loadTaskById(raw, 'task_r3a');
      expect(loaded?.workspace).toEqual(workspace);
      // push 身份读回保真：source 列保持 NULL ⇒ 不带键（身份不漂）。
      expect(loaded).not.toHaveProperty('source');
    } finally {
      db.close();
    }
  });

  test('装配断言：读回的任务物化出 extraWritableDirs（executionOptionsFor 口径）', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(
        raw,
        taskEventToRecord(pushTask('task_r3b', { extraRwPaths: ['/home/hotjp/Work/stratix-world'] })),
      );
      const task = toCharacterTask(loadTaskById(raw, 'task_r3b')!);
      expect(materializeExtraWritableDirs(task)).toEqual(['/home/hotjp/Work/stratix-world']);
    } finally {
      db.close();
    }
  });

  test('argv 级：白名单清单末尾多一条仓路径（--bind 原料）', () => {
    const workspacePath = '/tmp/fake-task-worktree';
    const executionDirs = ['/tmp/fake-exec/data', '/tmp/fake-exec/logs'];
    const world = '/home/hotjp/Work/stratix-world';
    const without = buildSandboxWhitelist({ workspacePath, executionDirs });
    const withWorld = buildSandboxWhitelist({ workspacePath, executionDirs, extraWritableDirs: [world] });
    // 附加仓排在清单**最后**（buildSandboxWhitelist 的既有排序契约）：
    //   前缀与不带时逐字相同，末尾多一条 —— `--bind <world> <world>` 的原料。
    expect(withWorld.slice(0, without.length)).toEqual(without);
    expect(withWorld).toHaveLength(without.length + 1);
    expect(withWorld[withWorld.length - 1]).toBe(world);
  });

  test('零回归：不带 workspace 的 push 任务 task_meta 仍 NULL，读回不带键、不物化', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, taskEventToRecord(pushTask('task_plain')));
      const loaded = loadTaskById(raw, 'task_plain');
      expect(loaded).not.toHaveProperty('workspace');
      expect(materializeExtraWritableDirs(loaded ?? { workspace: undefined })).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test('零回归：不带 workspace 的 push 合同沙箱清单与修复前逐字相同', () => {
    const workspacePath = '/tmp/fake-task-worktree';
    const executionDirs = ['/tmp/fake-exec/data', '/tmp/fake-exec/logs'];
    const without = buildSandboxWhitelist({ workspacePath, executionDirs });
    const withUndefined = buildSandboxWhitelist({
      workspacePath,
      executionDirs,
      extraWritableDirs: undefined,
    });
    expect(withUndefined).toEqual(without);
    expect(JSON.stringify(withUndefined)).not.toContain('stratix-world');
  });

  test('纵深防御：非法附加仓路径不给洞（checkExtraWritablePath 拒收）', () => {
    expect(checkExtraWritablePath('').ok).toBe(false);
    expect(checkExtraWritablePath('relative/path').ok).toBe(false);
    expect(checkExtraWritablePath('/').ok).toBe(false);
    expect(checkExtraWritablePath('/proc/self').ok).toBe(false);
    expect(checkExtraWritablePath('/dev/null').ok).toBe(false);
    expect(checkExtraWritablePath('/a/../b').ok).toBe(false);
    expect(checkExtraWritablePath('/repo/.git').ok).toBe(false);
    expect(checkExtraWritablePath('/home/hotjp/Work/stratix-world').ok).toBe(true);
  });
});
