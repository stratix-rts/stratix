import * as fs from 'fs';
import * as path from 'path';

import { createInitialState } from '../../core/store';
import type { HudCommand, ProjectInstanceView, WorldState } from '../../core/types';
import {
  LAST_PROJECT_STORAGE_KEY,
  createProjectFocusMemory,
  readLastProjectId,
  writeLastProjectId,
  type WorldNavigationStorage,
} from '../services/world-navigation-preferences';
// task_224 S1 追加的 import（只追加；上面既有 import 一字未动）
import { DEFAULT_INSTANCE_ID, type DetectedAgent } from '../../core/types';
import { shouldStartOnboarding, type OnboardingTriggerInput } from '../main/onboarding-trigger';

class MemoryStorage implements WorldNavigationStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function instance(
  instanceId: string,
  patch: Partial<ProjectInstanceView> = {},
): ProjectInstanceView {
  return {
    instanceId,
    projectId: 'project_alpha',
    path: `/work/${instanceId}`,
    title: instanceId,
    lastOpenedAt: 1,
    pinned: false,
    archived: false,
    status: 'idle',
    ...patch,
  };
}

function state(patch: Partial<WorldState> = {}): WorldState {
  return { ...createInitialState(), ...patch };
}

test('有效值按固定 key 以 JSON 保存，正常记录最后一次成功进入的项目', () => {
  const storage = new MemoryStorage();
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.projectChanged('wsp_alpha');
  expect(storage.getItem(LAST_PROJECT_STORAGE_KEY)).toBe('"wsp_alpha"');
  expect(readLastProjectId(storage)).toBe('wsp_alpha');

  memory.projectChanged('wsp_beta');
  expect(readLastProjectId(storage)).toBe('wsp_beta');
  memory.projectChanged(null);
  expect(readLastProjectId(storage)).toBe('wsp_beta');
  expect(commands).toEqual([]);
});

test.each(['', '{bad json', '""', '"   "', '{}', 'null', '42'])(
  '损坏或非法存储值 %j 安全降级',
  (raw) => {
    const storage = new MemoryStorage();
    storage.values.set(LAST_PROJECT_STORAGE_KEY, raw);
    expect(readLastProjectId(storage)).toBeNull();
  },
);

test('Storage 读取与写入抛错均不向外传播', () => {
  const storage: WorldNavigationStorage = {
    getItem: () => { throw new Error('read denied'); },
    setItem: () => { throw new Error('write denied'); },
  };
  expect(() => readLastProjectId(storage)).not.toThrow();
  expect(readLastProjectId(storage)).toBeNull();
  expect(() => writeLastProjectId(storage, 'wsp_alpha')).not.toThrow();
  expect(readLastProjectId(null)).toBeNull();
  expect(() => writeLastProjectId(null, 'wsp_alpha')).not.toThrow();
});

test('等待真实 projectInstances 就绪后只恢复一次，后续快照不重复派单', () => {
  const storage = new MemoryStorage();
  writeLastProjectId(storage, 'wsp_alpha');
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.observeState(state({ activeInstanceId: null }));
  expect(commands).toEqual([]);

  const ready = state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] });
  memory.observeState(ready);
  memory.observeState(ready);
  memory.observeState(state({ activeInstanceId: null, projectInstances: [] }));

  expect(commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_alpha' }]);
});

test('未知、归档或缺失 id 不派单，且之后不循环重试', () => {
  for (const candidate of [
    instance('wsp_other'),
    instance('wsp_alpha', { archived: true }),
    instance('wsp_alpha', { status: 'archived' }),
    instance('wsp_alpha', { missing: true }),
    instance('wsp_alpha', { status: 'missing' }),
  ]) {
    const storage = new MemoryStorage();
    writeLastProjectId(storage, 'wsp_alpha');
    const commands: HudCommand[] = [];
    const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });
    const snapshot = state({ activeInstanceId: null, projectInstances: [candidate] });

    memory.observeState(snapshot);
    memory.observeState(state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] }));
    expect(commands).toEqual([]);
  }
});

test('启动时已有活跃副本则不恢复；稍后回到大厅也不补派', () => {
  const storage = new MemoryStorage();
  writeLastProjectId(storage, 'wsp_alpha');
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.observeState(state({
    activeInstanceId: 'wsp_existing',
    projectInstances: [instance('wsp_alpha'), instance('wsp_existing')],
  }));
  memory.observeState(state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] }));

  expect(commands).toEqual([]);
});

test('远程快照中的真实活跃副本也会记录，未知 activeInstanceId 不记录', () => {
  const storage = new MemoryStorage();
  const memory = createProjectFocusMemory({ storage, dispatch: () => undefined });

  memory.observeState(state({ activeInstanceId: 'ghost', projectInstances: [instance('wsp_alpha')] }));
  expect(readLastProjectId(storage)).toBeNull();
  memory.observeState(state({ activeInstanceId: 'wsp_alpha', projectInstances: [instance('wsp_alpha')] }));
  expect(readLastProjectId(storage)).toBe('wsp_alpha');
});

test('没有已存 id 时保持真实空态，不伪造项目', () => {
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage: new MemoryStorage(), dispatch: (command) => commands.push(command) });
  memory.observeState(state({ activeInstanceId: null, projectInstances: [] }));
  expect(commands).toEqual([]);
});

test('组合根接入状态观察、成功事件记录与卸载清理', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'main-entry.ts'), 'utf8');
  expect(source).toContain('createProjectFocusMemory({');
  expect(source).toContain('adapter.subscribe((state) => projectFocusMemory.observeState(state))');
  expect(source).toContain('projectFocusMemory.observeState(worldStore.getState())');
  expect(source).toContain('projectFocusMemory.projectChanged(event.instanceId)');
  expect(source).toContain('stopProjectFocusMemory();');
});

// ============================================================================
// task_224 S1：启动回落链（首屏即 RTS 画布 —— 启动时没有「上次项目」就进默认沙盒）
// 只追加：上面 8 条既有断言一字未动。
// ============================================================================

describe('task_224 S1：启动回落链', () => {
  /** 默认沙盒视图（形状照 persistence/default-sandbox.ts 的 createDefaultSandboxInstanceView）。 */
  function sandbox(patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
    return instance(DEFAULT_INSTANCE_ID, { projectId: 'spx_sandbox', title: '默认沙盒', sandbox: true, ...patch });
  }

  /** 「大厅态」广播快照：实例清单已到、没有活动副本。 */
  function lobby(instances: ProjectInstanceView[]): WorldState {
    return state({ activeInstanceId: null, projectInstances: instances });
  }

  /** 走一遍启动：建焦点记忆 + 第一次收到实例清单。返回派出过的命令与记忆本体（供后续广播）。 */
  function boot(instances: ProjectInstanceView[], storage: WorldNavigationStorage = new MemoryStorage()) {
    const commands: HudCommand[] = [];
    const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });
    memory.observeState(lobby(instances));
    return { commands, memory };
  }

  test('1 没有上次项目、默认沙盒已注册且可进入 ⇒ 恰好派一条 project.enter(默认沙盒)', () => {
    const commands: HudCommand[] = [];
    const memory = createProjectFocusMemory({ storage: new MemoryStorage(), dispatch: (command) => commands.push(command) });

    // 实例清单还没到（projectInstances 未定义）⇒ 不裁决、不派（与「上次项目」那条链同口径）
    memory.observeState(state({ activeInstanceId: null }));
    expect(commands).toEqual([]);

    memory.observeState(lobby([sandbox(), instance('wsp_alpha')]));
    expect(commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
  });

  test('2 没有上次项目、instances 里没有默认沙盒 ⇒ 不派任何命令', () => {
    expect(boot([instance('wsp_alpha'), instance('wsp_beta')]).commands).toEqual([]);
    expect(boot([]).commands).toEqual([]);
    // 只认 instanceId 与 DEFAULT_INSTANCE_ID **完全相等**（前缀 / 大小写相近不算）
    expect(boot([instance(`${DEFAULT_INSTANCE_ID}_x`), instance(DEFAULT_INSTANCE_ID.toUpperCase())]).commands).toEqual([]);
  });

  test('3 默认沙盒已归档 ⇒ 不派；目录丢失 ⇒ 不派', () => {
    for (const candidate of [
      sandbox({ archived: true }),
      sandbox({ status: 'archived' }),
      sandbox({ missing: true }),
      sandbox({ status: 'missing' }),
    ]) {
      // 清单里另有可进入的副本也不许拿它顶替：回落链第 2 步只认默认沙盒，不挑「第一个能进的」
      expect(boot([candidate, instance('wsp_alpha')]).commands).toEqual([]);
    }
  });

  test('4 有有效的上次项目 ⇒ 进上次项目，不进默认沙盒（只一条命令）', () => {
    const storage = new MemoryStorage();
    writeLastProjectId(storage, 'wsp_alpha');
    const { commands } = boot([sandbox(), instance('wsp_alpha')], storage);
    expect(commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_alpha' }]);

    // 上次项目就是默认沙盒 ⇒ 由第 1 步命中，同样只派一条（不会第 1、2 步各派一次）
    const lastIsSandbox = new MemoryStorage();
    writeLastProjectId(lastIsSandbox, DEFAULT_INSTANCE_ID);
    expect(boot([sandbox()], lastIsSandbox).commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
  });

  test('5 上次项目已归档 / 目录丢失 / 不在清单里 ⇒ 退到默认沙盒（一条命令，目标是默认沙盒）', () => {
    for (const lastProject of [
      instance('wsp_alpha', { archived: true }),
      instance('wsp_alpha', { status: 'archived' }),
      instance('wsp_alpha', { missing: true }),
      instance('wsp_alpha', { status: 'missing' }),
      instance('wsp_other'),
    ]) {
      const storage = new MemoryStorage();
      writeLastProjectId(storage, 'wsp_alpha');
      const { commands } = boot([lastProject, sandbox()], storage);
      expect(commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
    }
  });

  test('6 启动裁决只发生一次：进默认沙盒之后，再来的 activeInstanceId: null 广播不补派', () => {
    const { commands, memory } = boot([sandbox()]);
    expect(commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);

    // 用户主动退出副本等 ⇒ 大厅态再次出现；清单怎么变都不许再自动进入
    memory.observeState(lobby([sandbox()]));
    memory.observeState(lobby([sandbox(), instance('wsp_alpha')]));
    memory.observeState(lobby([]));
    memory.observeState(state({ activeInstanceId: 'wsp_alpha', projectInstances: [sandbox(), instance('wsp_alpha')] }));
    memory.observeState(lobby([sandbox()]));

    expect(commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
  });

  test('7 启动时 activeInstanceId 已非空 ⇒ 不派命令（默认沙盒在场也不派，与现状一致）', () => {
    const commands: HudCommand[] = [];
    const memory = createProjectFocusMemory({ storage: new MemoryStorage(), dispatch: (command) => commands.push(command) });

    memory.observeState(state({ activeInstanceId: 'wsp_existing', projectInstances: [sandbox(), instance('wsp_existing')] }));
    memory.observeState(lobby([sandbox(), instance('wsp_existing')]));

    expect(commands).toEqual([]);
  });

  /**
   * 编译期钉：首启判定的入参类型里没有任何「活动副本」键 ——
   * 将来有人往里加，这一行编译不过（typecheck:tests 会红），「向导不被自动进入压掉」这条事实就不会被悄悄改掉。
   */
  type ActiveInstanceKeysInOnboardingInput = Extract<
    keyof OnboardingTriggerInput,
    'activeInstanceId' | 'activeId' | 'instanceId' | 'projectInstances'
  >;
  const onboardingInputHasNoActiveInstance: ActiveInstanceKeysInOnboardingInput extends never ? true : false = true;

  test('8 首启向导判定与自动进入互不影响：自动进了默认沙盒，向导照常该弹', () => {
    // 夹具字段照 __tests__/onboarding-trigger.test.ts 里既有的 DetectedAgent 写法
    const detectedAgents: DetectedAgent[] = [{
      kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null,
    }];

    // 同一次首启的两侧：世界态这边没有上次项目 ⇒ 自动进默认沙盒……
    expect(boot([sandbox()]).commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
    // ……向导判定那边只看 characters / detectedAgents / force，入参里没有活动副本这一项，结论不受上面那条命令影响。
    expect(onboardingInputHasNoActiveInstance).toBe(true);
    const input: OnboardingTriggerInput = { characters: [], detectedAgents, force: false };
    expect(shouldStartOnboarding(input)).toBe(true);
  });

  test('补：默认沙盒是「真的进去之后」才写进上次项目（走既有 record 路径；派命令那一刻不写）', () => {
    const storage = new MemoryStorage();
    const { commands, memory } = boot([sandbox()], storage);
    expect(commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
    expect(readLastProjectId(storage)).toBeNull();

    // 进入成功后的广播（activeInstanceId = 默认沙盒）⇒ 既有 record 路径记下它
    memory.observeState(state({ activeInstanceId: DEFAULT_INSTANCE_ID, projectInstances: [sandbox()] }));
    expect(readLastProjectId(storage)).toBe(DEFAULT_INSTANCE_ID);

    // 下一次启动：上次项目 = 默认沙盒 ⇒ 第 1 步命中，仍只派一条、目标不变
    expect(boot([sandbox()], storage).commands).toEqual([{ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID }]);
  });
});
