/**
 * 文件职责：**续 WIP 派单预检**（task_1797257833770_50）的回归 ——
 *   派单受理前探到同 base 已压着未提交/未合并改动时：
 *   - 触点全部落在 allowedPaths 内 ⇒ 放行，回执带 wipPreflight（status=covered）证据；
 *   - 有触点落在合同外 ⇒ invalid_arguments **零副作用拒收**，逐文件点名；
 *   - 他单 worktree 的越界 WIP 不阻断不同角色新单；同角色续用工作区仍拒收；
 *   - 显式 allowForeign（或 allow_foreign）⇒ 放行 + console.warn 警示留痕，
 *     回执 wipPreflight 记 allowed_foreign + 越界清单（G2 事后审计语义不动）；
 *   - 探针缺席 / 判不了（available=false）⇒ 行为与回执形状逐字不变（不带 wipPreflight 键）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）；
 *      WIP 探针：手工探针把触点清单打进去（判据注入）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收路径也要真过一遍 core（否则测的是「抛了个错」，不是「零副作用」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { taskAssignTool } from '../task';
import { createWipTouchedFilesProbeNode } from '../../../service/wip-touched-files';
import type { McpHost, McpWipTouchedFiles, WipTouchedFilesProbe } from '../../types';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

/** 手工 WIP 探针（判据注入）—— 形状与 service/wip-touched-files.ts 的投影同形。 */
function probeOf(
  overrides: Partial<McpWipTouchedFiles> & { readonly touched: readonly string[] }
): McpWipTouchedFiles {
  return {
    available: true,
    reason: null,
    baseCommit: '4af6f59e-base',
    untracked: overrides.untracked ?? [],
    truncated: overrides.truncated ?? false,
    sources: overrides.sources ?? ['worktree:task_prev'],
    ...overrides,
  };
}

async function registryWorktree(
  taskId: string,
  options: { readonly discarded?: boolean } = {}
): Promise<{ readonly dataDir: string; readonly worktree: string }> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-scope-preflight-'));
  const worktree = path.join(dataDir, taskId, 'worktree');
  await fs.mkdir(worktree, { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({
      version: 1,
      tasks: [{
        taskId,
        sourceRoot: dataDir,
        directory: worktree,
        branch: `stratix/${taskId}`,
        baseRef: 'HEAD',
        baseCommit: 'BASE',
        retainRequested: true,
        state: 'retained',
        createdAt: '2026-12-15T00:00:00.000Z',
      }],
    })
  );
  if (options.discarded) {
    // 废弃标记账本（@since task_1797304699299_13）：这条交付已被宣告废弃。
    await fs.writeFile(
      path.join(dataDir, 'delivery-discards.json'),
      JSON.stringify({
        version: 1,
        savedAt: 1_700_000_000_000,
        discards: {
          [taskId]: {
            task_id: taskId,
            at: 1_700_000_000_000,
            by: 'external:mcp',
            reason: '探针单，结论作废',
          },
        },
      })
    );
  }
  return { dataDir, worktree };
}

async function assignCall(host: McpHost, args: Record<string, unknown>) {
  return taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

async function rejection(args: { host: McpHost; rest: Record<string, unknown> }): Promise<McpToolError> {
  try {
    await assignCall(args.host, { character: 'ch_kimi', prompt: '测试续 WIP 预检', ...args.rest });
  } catch (error) {
    return error as McpToolError;
  }
  throw new Error('预期派单被拒，但受理成功了');
}

describe('续 WIP 派单预检（task_1797257833770_50）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    stopRuntime();
    warnSpy.mockRestore();
  });

  it('越界触点 ⇒ invalid_arguments 拒收并逐文件点名（零副作用，不警示）', async () => {
    const probe = jest.fn(async () =>
      probeOf({ touched: ['docs/governance-note.md', 'src/app/inside-contract.ts'] })
    );
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: { probe: probe as unknown as WipTouchedFilesProbe['probe'] },
    });

    const thrown = await rejection({ host, rest: {} });

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown.code).toBe('invalid_arguments');
    expect(thrown.details?.reason).toBe('wip_touched_outside_allowed');
    // 逐文件点名：两个越界触点都在 foreign 与 message 里。
    expect(thrown.details?.foreign).toEqual(
      expect.arrayContaining(['docs/governance-note.md'])
    );
    expect(String(thrown.message)).toContain('docs/governance-note.md');
    expect(String(thrown.hint)).toContain('allowForeign');
    expect(thrown.details?.allowedPaths).toEqual(['src']);
    // 零副作用铁律：一条单都没建；探针拿到的是缺省基点 HEAD。
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ baseRef: 'HEAD' })
    );
    // 没放行就不该出现放行警示。
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('他单 worktree 带越界 WIP + 不同角色新单 ⇒ 不枚举、放行', async () => {
    const { dataDir, worktree } = await registryWorktree('task_other');
    let otherWorktreeEnumerated = false;
    try {
      const wipTouchedFiles = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        resolveTaskCharacterId: (taskId) => taskId === 'task_other' ? 'ch_other' : undefined,
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (cwd === worktree) {
            otherWorktreeEnumerated = true;
            return { status: 0, stdout: 'docs/other-task-wip.md\0' };
          }
          return { status: 1, stdout: '' };
        },
      });
      const host = createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles });

      const result = await assignCall(host, { character: 'ch_kimi', prompt: '不同角色的新独立工作区' });

      const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
      expect(data.task_id).toBeTruthy();
      expect(data).not.toHaveProperty('wipPreflight');
      expect(otherWorktreeEnumerated).toBe(false);
      expect(store.getState().tasks ?? []).toHaveLength(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('同角色续用工作区带越界 WIP ⇒ 仍拒单且零副作用', async () => {
    const { dataDir, worktree } = await registryWorktree('task_same_role');
    let ownWorktreeEnumerated = false;
    try {
      const wipTouchedFiles = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        resolveTaskCharacterId: (taskId) => taskId === 'task_same_role' ? 'ch_kimi' : undefined,
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (args[0] === 'diff' && cwd === worktree) {
            ownWorktreeEnumerated = true;
            return { status: 0, stdout: 'docs/same-role-wip.md\0' };
          }
          if (args[0] === 'ls-files' && cwd === worktree) return { status: 0, stdout: '' };
          return { status: 1, stdout: '' };
        },
      });
      const host = createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles });

      const thrown = await rejection({ host, rest: {} });

      expect(thrown.code).toBe('invalid_arguments');
      expect(thrown.details?.reason).toBe('wip_touched_outside_allowed');
      expect(thrown.details?.foreign).toEqual(['docs/same-role-wip.md']);
      expect(ownWorktreeEnumerated).toBe(true);
      expect(store.getState().tasks ?? []).toEqual([]);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('触点全部在合同内 ⇒ 放行，回执带 wipPreflight（covered）证据', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: {
        probe: (async () =>
          probeOf({ touched: ['src/app/covered-a.ts', 'src/lib/covered-b.ts'], untracked: ['notes.md'] })) as unknown as WipTouchedFilesProbe['probe'],
      },
    });

    const result = await assignCall(host, { character: 'ch_kimi', prompt: '触点全在合同内' });

    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.task_id).toBeTruthy();
    const wip = data.wipPreflight as Record<string, unknown>;
    expect(wip.status).toBe('covered');
    expect(wip.touchedCount).toBe(2);
    expect(wip.foreign).toEqual([]);
    expect(wip.untrackedCount).toBe(1);
    expect(wip.baseCommit).toBe('4af6f59e-base');
    // 放行路径不该出警示（covered 不是越界放行）。
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('allowForeign=true 放行越界触点：warn 警示留痕，回执记 allowed_foreign + 越界清单', async () => {
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: {
        probe: (async () =>
          probeOf({ touched: ['docs/handoff-note.md'], sources: ['worktree:task_prev'] })) as unknown as WipTouchedFilesProbe['probe'],
      },
    });

    const result = await assignCall(host, {
      character: 'ch_kimi',
      prompt: '显式放行越界触点',
      allowForeign: true,
    });

    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(data.task_id).toBeTruthy();
    const wip = data.wipPreflight as Record<string, unknown>;
    expect(wip.status).toBe('allowed_foreign');
    expect(wip.foreign).toEqual(['docs/handoff-note.md']);
    expect(wip.touchedCount).toBe(1);
    // 警示必须点名「只豁免本预检，G2 仍判越界」。
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const warnText = String(warnSpy.mock.calls[0]?.[0]);
    expect(warnText).toContain('续WIP预检显式放行');
    expect(warnText).toContain('docs/handoff-note.md');
    expect(warnText).toContain('G2');
  });

  it('snake 别名 allow_foreign 等价生效；双别名冲突 ⇒ invalid_arguments', async () => {
    const snakeHost = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: {
        probe: (async () => probeOf({ touched: ['docs/handoff-note.md'] })) as unknown as WipTouchedFilesProbe['probe'],
      },
    });
    const result = await assignCall(snakeHost, {
      character: 'ch_kimi',
      prompt: 'snake 别名放行',
      allow_foreign: true,
    });
    const snakeData = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect((snakeData.wipPreflight as Record<string, unknown>).status).toBe('allowed_foreign');

    const conflict = await rejection({
      host: snakeHost,
      rest: { allowForeign: true, allow_foreign: false },
    });
    expect(conflict).toBeInstanceOf(McpToolError);
    expect(conflict.code).toBe('invalid_arguments');
    expect(String(conflict.message)).toContain('一致');
    // 冲突拒收零副作用：不新增第二单（本用例前半段 snake 放行已建的那条仍在）。
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('探针缺席 / 判不了（available=false）⇒ 行为逐字不变（回执不带 wipPreflight 键）', async () => {
    const bareHost = createCoreMcpHost({ store, dispatch: emitCommand });
    const bare = await assignCall(bareHost, { character: 'ch_kimi', prompt: '没有探针' });
    const bareData = (bare.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(bareData.task_id).toBeTruthy();
    expect(bareData).not.toHaveProperty('wipPreflight');

    const failHost = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      wipTouchedFiles: {
        probe: (async () =>
          probeOf({ touched: [], available: false, reason: '基点解析不出 commit', baseCommit: null })) as unknown as WipTouchedFilesProbe['probe'],
      },
    });
    const failed = await assignCall(failHost, { character: 'ch_kimi', prompt: '探针判不了' });
    const failData = (failed.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
    expect(failData.task_id).toBeTruthy();
    expect(failData).not.toHaveProperty('wipPreflight');
  });

  // ── 废弃跳过（@since task_1797304699299_13）：已废弃交付的工作区不再计入越界触点 ──
  it('同 base 的保留工作区属于**已废弃交付** ⇒ 不枚举、不拒单（遗留改动不再挡下一单）', async () => {
    const { dataDir, worktree } = await registryWorktree('task_discarded', { discarded: true });
    let discardedWorktreeEnumerated = false;
    try {
      const wipTouchedFiles = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        resolveTaskCharacterId: (taskId) => (taskId === 'task_discarded' ? 'ch_kimi' : undefined),
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (cwd === worktree) {
            discardedWorktreeEnumerated = true;
            return { status: 0, stdout: 'docs/dead-delivery-wip.md\0' };
          }
          return { status: 1, stdout: '' };
        },
      });
      // host 的 dataDir 指向同一份账本 —— 派单门据此知道「哪条交付已被废弃」。
      const host = createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles, dataDir });

      const result = await assignCall(host, { character: 'ch_kimi', prompt: '废弃交付不再挡路' });

      const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
      expect(data.task_id).toBeTruthy();
      // 已废弃的工作区一个字节都没被枚举 ⇒ 没有越界触点 ⇒ 不拒单。
      expect(discardedWorktreeEnumerated).toBe(false);
      // 跳过了几条要如实说（回执带 wipPreflight，discardedSkipped=1）。
      const wip = data.wipPreflight as Record<string, unknown>;
      expect(wip.status).toBe('covered');
      expect(wip.touchedCount).toBe(0);
      expect(wip.discardedSkipped).toBe(1);
      expect(store.getState().tasks ?? []).toHaveLength(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('未标记的同 base 工作区 ⇒ 仍拒单（既有语义逐字不变：只有废弃标记才跳过）', async () => {
    const { dataDir, worktree } = await registryWorktree('task_alive');
    let aliveWorktreeEnumerated = false;
    try {
      const wipTouchedFiles = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        resolveTaskCharacterId: (taskId) => (taskId === 'task_alive' ? 'ch_kimi' : undefined),
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (args[0] === 'diff' && cwd === worktree) {
            aliveWorktreeEnumerated = true;
            return { status: 0, stdout: 'docs/alive-delivery-wip.md\0' };
          }
          if (args[0] === 'ls-files' && cwd === worktree) return { status: 0, stdout: '' };
          return { status: 1, stdout: '' };
        },
      });
      const host = createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles, dataDir });

      const thrown = await rejection({ host, rest: {} });

      expect(thrown.code).toBe('invalid_arguments');
      expect(thrown.details?.reason).toBe('wip_touched_outside_allowed');
      expect(thrown.details?.foreign).toEqual(['docs/alive-delivery-wip.md']);
      expect(aliveWorktreeEnumerated).toBe(true);
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('派单门把废弃清单交给探针（discardedTaskIds）；探针据此跳过并如实报跳过条数', async () => {
    const { dataDir, worktree } = await registryWorktree('task_discarded', { discarded: true });
    try {
      const seen: Array<readonly string[] | undefined> = [];
      const wipTouchedFiles = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (cwd === worktree) return { status: 0, stdout: 'docs/dead-delivery-wip.md\0' };
          return { status: 1, stdout: '' };
        },
      });
      const spying: WipTouchedFilesProbe = {
        probe: async (input) => {
          seen.push(input.discardedTaskIds);
          return wipTouchedFiles.probe(input);
        },
      };
      const host = createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles: spying, dataDir });

      await assignCall(host, { character: 'ch_kimi', prompt: '废弃清单传给探针' });

      expect(seen[0]).toEqual(['task_discarded']);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('WIP 触点枚举探针（service/wip-touched-files）', () => {
  it('合并分支 diff 与登记处 worktree 的跟踪/untracked 触点', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-probe-'));
    try {
      const worktree = path.join(dataDir, 'wt_prev');
      await fs.mkdir(worktree, { recursive: true });
      await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
      await fs.writeFile(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        JSON.stringify({
          version: 1,
          tasks: [
            {
              taskId: 'task_prev',
              sourceRoot: dataDir,
              directory: worktree,
              branch: 'stratix/task_prev',
              baseRef: 'HEAD',
              baseCommit: 'BASE',
              retainRequested: true,
              state: 'retained',
              createdAt: '2026-12-14T00:00:00.000Z',
            },
          ],
        })
      );

      const gitRunner = (args: readonly string[], cwd: string) => {
        if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
          return { status: 0, stdout: 'BASE\n' };
        }
        if (args[0] === 'rev-parse' && args[2] === '--quiet') {
          return { status: 0, stdout: 'BRANCH_HEAD\n' };
        }
        if (args[0] === 'diff' && args[4] === 'BASE..stratix/task_new') {
          return { status: 0, stdout: 'src/app/branch-file.ts\0' };
        }
        if (args[0] === 'diff' && cwd === worktree) {
          return { status: 0, stdout: 'src/stratix-database/touched.ts\0' };
        }
        if (args[0] === 'ls-files' && cwd === worktree) {
          return { status: 0, stdout: 'notes.md\0' };
        }
        return { status: 1, stdout: '' };
      };

      const probe = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner,
      });
      const result = await probe.probe({ baseRef: 'HEAD', branch: 'stratix/task_new' });

      expect(result.available).toBe(true);
      expect(result.baseCommit).toBe('BASE');
      expect(result.touched).toEqual(['src/app/branch-file.ts', 'src/stratix-database/touched.ts']);
      expect(result.untracked).toEqual(['notes.md']);
      expect(result.sources).toEqual(
        expect.arrayContaining([
          'branch:stratix/task_new',
          `worktree:${path.basename(dataDir)}`,
          `worktree-untracked:${path.basename(dataDir)}`,
        ])
      );
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('基点解析失败 ⇒ fail-open（available=false + 人话 reason）', async () => {
    const probe = createWipTouchedFilesProbeNode({
      repoCwd: () => '/tmp',
      dataDir: () => '/tmp',
      gitRunner: () => ({ status: 128, stdout: '' }),
    });
    const result = await probe.probe({ baseRef: 'HEAD' });
    expect(result.available).toBe(false);
    expect(result.reason).toContain('判不了');
    expect(result.baseCommit).toBeNull();
    expect(result.touched).toEqual([]);
  });

  it('已废弃交付的工作区不枚举（discardedTaskIds），跳过条数如实报出', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-probe-discarded-'));
    try {
      const alive = path.join(dataDir, 'wt_alive');
      const dead = path.join(dataDir, 'wt_dead');
      await fs.mkdir(alive, { recursive: true });
      await fs.mkdir(dead, { recursive: true });
      await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
      await fs.writeFile(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        JSON.stringify({
          version: 1,
          tasks: [
            { taskId: 'task_alive', sourceRoot: dataDir, directory: alive, branch: 'stratix/task_alive', baseRef: 'HEAD', baseCommit: 'BASE', retainRequested: true, state: 'retained', createdAt: '2026-12-15T00:00:00.000Z' },
            { taskId: 'task_dead', sourceRoot: dataDir, directory: dead, branch: 'stratix/task_dead', baseRef: 'HEAD', baseCommit: 'BASE', retainRequested: true, state: 'retained', createdAt: '2026-12-15T00:00:00.000Z' },
          ],
        })
      );

      const probe = createWipTouchedFilesProbeNode({
        repoCwd: () => dataDir,
        dataDir: () => dataDir,
        gitRunner: (args, cwd) => {
          if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
            return { status: 0, stdout: 'BASE\n' };
          }
          if (args[0] === 'diff' && cwd === alive) {
            return { status: 0, stdout: 'docs/alive-wip.md\0' };
          }
          if (args[0] === 'diff' && cwd === dead) {
            return { status: 0, stdout: 'docs/dead-wip.md\0' };
          }
          if (args[0] === 'ls-files') return { status: 0, stdout: '' };
          return { status: 1, stdout: '' };
        },
      });

      const result = await probe.probe({ baseRef: 'HEAD', discardedTaskIds: ['task_dead'] });

      expect(result.available).toBe(true);
      // 废弃交付的工作区触点不进清单；活着的照旧进。
      expect(result.touched).toEqual(['docs/alive-wip.md']);
      expect(result.discardedSkipped).toBe(1);
      expect(result.sources.join(' ')).not.toContain('wt_dead');
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('触点封顶 500：超出截断并置 truncated', async () => {
    const probe = createWipTouchedFilesProbeNode({
      repoCwd: () => '/tmp',
      dataDir: () => '/tmp',
      gitRunner: (args) => {
        if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
          return { status: 0, stdout: 'BASE\n' };
        }
        if (args[0] === 'rev-parse' && args[2] === '--quiet') {
          return { status: 0, stdout: 'BRANCH_HEAD\n' };
        }
        if (args[0] === 'diff') {
          const paths = Array.from({ length: 501 }, (_, index) => `src/file-${index}.ts`);
          return { status: 0, stdout: paths.join('\0') + '\0' };
        }
        return { status: 1, stdout: '' };
      },
    });
    const result = await probe.probe({ baseRef: 'HEAD', branch: 'stratix/task_cap' });
    expect(result.available).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.touched.length).toBe(500);
  });
});
