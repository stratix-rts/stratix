/**
 * 文件职责：**World 续 WIP 派单**的真双仓集成套件（@since task_1798751677513_7 · R3 续 `_4` WIP）。
 *
 * 钉住三件事（真 git 双仓 + 真登记处，不打桩 git —— 可达性这件事本身必须真跑一遍）：
 *   1. **WIP 可达性在它自己那条线的仓根里问**：world 交付的 WIP 提交只在 world 仓里；
 *      拿 server 派单根问 `git rev-parse` ⇒ 解析不出 ⇒ 恒判 `wip_commit_unreachable`
 *      （真机形态 task_1798636927069_4 → task_1798646299638_4：World 可达 WIP 却报不可达）。
 *      仓根事实源 = 工作区登记条目的 `sourceRoot`。
 *   2. **World 续派单走通**：world 单 + `continueFromTaskId` ⇒ 受理通过，新基点 = 那笔 WIP 提交
 *      （回执 base_ref 回显）；base_ref 与 continueFromTaskId 互斥的老口径不变。
 *   3. **跨仓 WIP 零副作用拒收**：被续任务的工作区登记在**另一份检出**（server）里，
 *      而本单要物化在 world 检出 ⇒ 基点落在另一份仓的提交上 ⇒ 拒收并点名两份路径。
 *
 * 夹具纪律：全部在 mkdtemp 临时仓里造，跑完即 `rm -rf`；不碰本仓、不碰真机 world 检出。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../../core/types';
import type { ProjectRegistryService } from '../../../../app/services/project-registry';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { createWipBaseResolverNode } from '../../../service/wip-base';
import { taskAssignTool } from '../task';
import type { McpHost } from '../../types';

/** world 线的承接副本 id。 */
const WORLD_INSTANCE_ID = 'wsp_world';
/** 被续任务的号。 */
const SOURCE_TASK_ID = 'task_world_1';
/** WIP 快照提交的主题（登记处与结果信封同一把尺）。 */
const WIP_SUBJECT = `chore(stratix): WIP ${SOURCE_TASK_ID}`;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

function initRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'master', '.'], { cwd: dir, encoding: 'utf8' });
  git(dir, ['config', 'user.name', 'Stratix Fixture']);
  git(dir, ['config', 'user.email', 'fixture@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

/** 固定作者 / 日期 —— 两仓造出**同一个 sha** 的前提。 */
const FIXED_ENV = {
  GIT_AUTHOR_NAME: 'Stratix Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-31T00:00:00+00:00',
  GIT_COMMITTER_NAME: 'Stratix Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_DATE: '2026-12-31T00:00:00+00:00',
};

/** 在 repo 里造一条提交（作者 / 日期固定 ⇒ 同样内容在两仓里得到同一个 sha）。 */
function commit(repo: string, parent: string | null, file: string, content: string, message: string): string {
  const index = path.join(repo, '.git', `wip-idx-${Math.random().toString(36).slice(2)}`);
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, ...FIXED_ENV, GIT_INDEX_FILE: index },
    }).trim();
  try {
    if (parent === null) withIndex(['read-tree', '--empty']);
    else withIndex(['read-tree', parent]);
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      encoding: 'utf8',
      input: content,
    }).trim();
    withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
    const tree = withIndex(['write-tree']);
    return execFileSync(
      'git',
      ['commit-tree', tree, ...(parent === null ? [] : ['-p', parent]), '-m', message],
      { cwd: repo, encoding: 'utf8', env: { ...process.env, ...FIXED_ENV } },
    ).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
}

interface Fixture {
  readonly root: string;
  readonly server: string;
  readonly world: string;
  readonly dataDir: string;
  /** 两仓共有的基点提交（同 sha）。 */
  readonly base: string;
  /** WIP 快照提交（两仓同 sha —— 用来构造「跨仓 WIP」那条负例）。 */
  readonly wip: string;
}

/** 造双仓 + 登记处；`registrySourceRoot` 决定登记条目记的仓根（world = 正常形态；server = 跨仓形态）。 */
function makeFixture(options: { readonly registrySourceRoot: 'world' | 'server' }): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-continue-wip-world-'));
  const server = path.join(root, 'server');
  const world = path.join(root, 'world');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(server);
  fs.mkdirSync(world);
  fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
  initRepo(server);
  initRepo(world);

  const base = commit(world, null, 'shared.txt', 'shared base\n', 'base');
  const serverBase = commit(server, null, 'shared.txt', 'shared base\n', 'base');
  if (serverBase !== base) throw new Error('夹具前提不成立：两仓基点应同 sha');
  // WIP 快照提交（**两仓各一份** ⇒ 同 sha）—— world 那份是真实形态；
  //   server 那份只用来构造「登记条目指着 server」的跨仓负例。
  const wip = commit(world, base, 'wip.txt', 'wip content\n', WIP_SUBJECT);
  const serverWip = commit(server, serverBase, 'wip.txt', 'wip content\n', WIP_SUBJECT);
  if (serverWip !== wip) throw new Error('夹具前提不成立：两仓 WIP 应同 sha');
  git(world, ['branch', `stratix/${SOURCE_TASK_ID}`, wip]);
  git(world, ['update-ref', 'refs/heads/master', base]);
  git(world, ['checkout', '-q', 'master']);
  git(server, ['update-ref', 'refs/heads/master', serverBase]);
  git(server, ['checkout', '-q', 'master']);

  const sourceRoot = options.registrySourceRoot === 'world' ? world : server;
  fs.writeFileSync(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({
      version: 1,
      tasks: [
        {
          taskId: SOURCE_TASK_ID,
          sourceRoot,
          directory: path.join(root, 'worktree'),
          branch: `stratix/${SOURCE_TASK_ID}`,
          baseRef: 'master',
          baseCommit: base,
          headCommit: wip,
        },
      ],
    }),
    'utf8',
  );

  return { root, server, world, dataDir, base, wip };
}

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
      {
        id: 'ch_world',
        name: 'World',
        persona: '你在 world 副本',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
        instanceId: WORLD_INSTANCE_ID,
      },
    ] as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
      { id: 'unit_world', name: 'World', status: 'idle', missionId: null, power: 0, characterId: 'ch_world', online: true },
    ],
    tasks: [],
    missions: [],
  } as unknown as Parameters<typeof createStore>[0]);
}

function fakeRegistry(projects: readonly { projectId: string; checkoutPath: string; status: string }[]): ProjectRegistryService {
  return { list: () => projects as never } as unknown as ProjectRegistryService;
}

describe('World 续 WIP 派单（真双仓集成）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let fixture: Fixture;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
    if (fixture) fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  const resolverOf = () =>
    createWipBaseResolverNode({
      // 派单根 = server（组合根口径：活跃实例的项目根）—— 续 WIP 的可达性**不该**问它。
      repoCwd: () => fixture.server,
      dataDir: () => fixture.dataDir,
    });

  const hostOf = (): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipBase: resolverOf(),
      projectRegistry: fakeRegistry([
        { projectId: 'stratix', checkoutPath: fixture.server, status: 'active' },
        { projectId: WORLD_INSTANCE_ID, checkoutPath: fixture.world, status: 'active' },
      ]),
    });

  it('WIP 可达性在**那条工作区自己的仓根**里问（world 的 WIP 在 world 仓里可达）', async () => {
    fixture = makeFixture({ registrySourceRoot: 'world' });
    const resolved = await resolverOf().resolve({ taskId: SOURCE_TASK_ID });
    expect(resolved.available).toBe(true);
    expect(resolved.wipCommit).toBe(fixture.wip);
    expect(resolved.sourceRoot).toBe(fixture.world);
  });

  it('world 单 + continueFromTaskId ⇒ 受理通过，基点 = 那笔 WIP 提交（回执 base_ref 回显）', async () => {
    fixture = makeFixture({ registrySourceRoot: 'world' });
    const result = await taskAssignTool.handler(
      {
        workspace: { target_repo: 'world' },
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        character: 'ch_world',
        prompt: '续 world 单',
        instance: WORLD_INSTANCE_ID,
        continueFromTaskId: SOURCE_TASK_ID,
      },
      hostOf(),
    );
    const envelope = result.structuredContent as {
      ok: boolean;
      data?: { workspace?: { base_ref?: string }; target_repo?: string; instance_id?: string };
      error?: { code: string; details?: Record<string, unknown> };
    };
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) {
      throw new Error(`派单被拒：${JSON.stringify(envelope.error)}`);
    }
    expect(envelope.data?.workspace?.base_ref).toBe(fixture.wip);
    expect(envelope.data?.target_repo).toBe('world');
    expect(envelope.data?.instance_id).toBe(WORLD_INSTANCE_ID);
  });

  it('跨仓 WIP ⇒ 零副作用拒收（点名两份检出，不派单）', async () => {
    // 登记条目把那条工作区记在 server 仓（跨仓形态）—— 本单却要物化在 world 检出。
    fixture = makeFixture({ registrySourceRoot: 'server' });
    // 续 WIP 的拒收**抛错**（与既有 task-continue-from-wip.test.ts 同款：抛的是 McpToolError）。
    let thrown: McpToolError | null = null;
    try {
      await taskAssignTool.handler(
        {
          workspace: { target_repo: 'world' },
          allowedPaths: ['src'],
          verificationCommands: ['npm test'],
          character: 'ch_world',
          prompt: '跨仓续 world 单',
          instance: WORLD_INSTANCE_ID,
          continueFromTaskId: SOURCE_TASK_ID,
        },
        hostOf(),
      );
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('continue_from_cross_repo');
    // 点名两份检出（可审计）。
    expect(String(thrown?.message)).toContain('跨仓续 WIP');
    // 零副作用：没建出任务。
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('缺省 server 单 + 同一仓的 WIP ⇒ 既有语义逐字不变（受理通过，基点 = 那笔 WIP）', async () => {
    // 登记条目把那条工作区记在 **server 仓**（= 缺省单该在的仓）⇒ 跨仓闸不触发 ⇒ 老口径照旧。
    fixture = makeFixture({ registrySourceRoot: 'server' });
    const result = await taskAssignTool.handler(
      {
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        character: 'ch_kimi',
        prompt: '缺省续单',
        instance: DEFAULT_INSTANCE_ID,
        continueFromTaskId: SOURCE_TASK_ID,
      },
      hostOf(),
    );
    const envelope = result.structuredContent as {
      ok: boolean;
      data?: { workspace?: { base_ref?: string } };
      error?: { code: string; details?: Record<string, unknown> };
    };
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) {
      throw new Error(`派单被拒：${JSON.stringify(envelope.error)}`);
    }
    expect(envelope.data?.workspace?.base_ref).toBe(fixture.wip);
  });

  it('缺省 server 单 + **world 仓**的 WIP ⇒ 跨仓闸拒收（基点落在另一份仓的提交上）', async () => {
    // 登记条目记的是 world 仓（world 交付的工作区），而缺省单要物化在 server 仓 ⇒ 跨仓。
    fixture = makeFixture({ registrySourceRoot: 'world' });
    let thrown: McpToolError | null = null;
    try {
      await taskAssignTool.handler(
        {
          workspace: {},
          allowedPaths: ['src'],
          verificationCommands: ['npm test'],
          character: 'ch_kimi',
          prompt: '缺省续单（源在 world 仓）',
          instance: DEFAULT_INSTANCE_ID,
          continueFromTaskId: SOURCE_TASK_ID,
        },
        hostOf(),
      );
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('continue_from_cross_repo');
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });
});
