/**
 * Atlas V0 验收：多项目与五色状态、排序、进入、归档收起/恢复、待分配区与添加项目。
 * @jest-environment jsdom
 */

import fs from 'fs';
import path from 'path';

import {
  buildAtlasProjection,
  type AtlasInstanceProjectionInput,
  type AtlasProjection,
} from '../../core/project/atlas-projection';
import type {
  CharacterTask,
  HudCommand,
  ProjectInstanceView,
  UnitView,
  WorldState,
} from '../../core/types';

import {
  abbreviateAtlasPath,
  resolveAtlasViewModel,
} from '../screens/atlas-catalog';
import {
  ATLAS_SCREEN_TAG,
  mountAtlasScreen,
  type AtlasActionResult,
  type AtlasScreenPort,
  type StratAtlasScreenElement,
} from '../screens/atlas-screen';

const NOW = 1_700_000_000_000;

function makeState(patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: null,
    ...patch,
  };
}

function instance(id: string, patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId: id,
    projectId: `spx_${id}`,
    path: `/work/${id}`,
    title: id.toUpperCase(),
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
    vcs: { branch: `feat/${id}` },
    ...patch,
  };
}

function unit(id: string, instanceId: string | null, patch: Partial<UnitView> = {}): UnitView {
  return {
    id: `unit_${id}`,
    characterId: id,
    name: id,
    status: 'idle',
    missionId: null,
    power: 0,
    instanceId,
    ...patch,
  };
}

function task(id: string, characterId: string, instanceId: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId,
    instanceId,
    prompt: 'work',
    status: 'running',
    output: '',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: null,
    ...patch,
  };
}

function input(
  id: string,
  units: readonly UnitView[],
  tasks: readonly CharacterTask[],
  patch: Partial<AtlasInstanceProjectionInput> = {},
): AtlasInstanceProjectionInput {
  return {
    instance: instance(id),
    entities: { units, tasks, sessions: [] },
    now: NOW,
    projectName: id.toUpperCase(),
    ...patch,
  };
}

function projectionWith(...inputs: readonly AtlasInstanceProjectionInput[]): AtlasProjection {
  return buildAtlasProjection(inputs, NOW);
}

interface Harness {
  readonly screen: StratAtlasScreenElement;
  readonly commands: HudCommand[];
  readonly port: AtlasScreenPort;
  readonly archived: jest.Mock<Promise<AtlasActionResult>, [string, boolean]>;
  readonly added: jest.Mock<Promise<AtlasActionResult>, []>;
  emit(state: WorldState): void;
  subscriberCount(): number;
  unmount(): void;
}

function mountHarness(projection: AtlasProjection, state = makeState()): Harness {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const archived = jest.fn(async (_id: string, _value: boolean): Promise<AtlasActionResult> => ({ ok: true }));
  const added = jest.fn(async (): Promise<AtlasActionResult> => ({ ok: true }));
  const port: AtlasScreenPort = {
    canAddProject: true,
    read: jest.fn(async () => projection),
    addProject: added,
    setArchived: archived,
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const mounted = mountAtlasScreen({
    port,
    dispatch: (command) => commands.push(command),
    subscribe: (handler) => {
      subscribers.add(handler);
      handler(state);
      return () => subscribers.delete(handler);
    },
  }, host);
  return {
    screen: mounted.element,
    commands,
    port,
    archived,
    added,
    emit: (next) => subscribers.forEach((handler) => handler(next)),
    subscriberCount: () => subscribers.size,
    unmount: () => { mounted.unmount(); host.remove(); },
  };
}

function q<T extends HTMLElement>(screen: StratAtlasScreenElement, selector: string): T | null {
  const resolved = selector.startsWith('[') || selector.startsWith('.')
    ? selector
    : `[data-role="${selector}"]`;
  return screen.shadowRoot?.querySelector<T>(resolved) ?? null;
}

function qa<T extends HTMLElement>(screen: StratAtlasScreenElement, selector: string): T[] {
  return Array.from(screen.shadowRoot?.querySelectorAll<T>(selector) ?? []);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

describe('Atlas 纯视图模型', () => {
  it('有活跃任务 > 有未读 > 空闲 > 归档，且路径有可读缩写', () => {
    const projection = projectionWith(
      input('idle', [], []),
      input('archived', [], [], { instance: instance('archived', { archived: true, status: 'archived' }) }),
      input('unread', [], [], { unreadNotificationCount: 2 }),
      input('working', [unit('worker', 'working', { status: 'busy' })], [task('work', 'worker', 'working')]),
    );
    const model = resolveAtlasViewModel(projection, makeState(), true);
    expect([...model.cards, ...model.archivedCards].map((card) => card.instanceId)).toEqual([
      'working', 'unread', 'idle', 'archived',
    ]);
    expect(abbreviateAtlasPath('/Users/example/work/stratix-atlas-scene')).toBe('…/work/stratix-atlas-scene');
  });

  it('活跃项目超过 4 个时全部轻量降级；非活跃项目静态展示', () => {
    const inputs = ['a', 'b', 'c', 'd', 'e'].map((id) => input(
      id,
      [unit(id, id, { status: 'busy' })],
      [task(`task_${id}`, id, id)],
    ));
    const model = resolveAtlasViewModel(projectionWith(...inputs), makeState());
    expect(model.cards.every((card) => card.renderMode === 'light')).toBe(true);
    const staticModel = resolveAtlasViewModel(projectionWith(input('idle', [], [])), makeState());
    expect(staticModel.cards[0]?.renderMode).toBe('static');
  });
});

describe('Atlas 组件', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('两个以上项目同屏，各自 Agent 五色状态与计数来自自己的 Instance', async () => {
    const alphaUnits = [unit('alpha-worker', 'alpha', { status: 'busy' })];
    const betaUnits = [unit('beta-failed', 'beta', { status: 'error' })];
    const projection = projectionWith(
      input('alpha', alphaUnits, [task('alpha-task', 'alpha-worker', 'alpha')], { unreadNotificationCount: 3 }),
      input('beta', betaUnits, [task('beta-task', 'beta-failed', 'beta', {
        status: 'failed', endedAt: NOW - 500,
      })]),
    );
    const h = mountHarness(projection);
    await h.screen.refresh();

    const cards = qa(h.screen, '[data-role="project-card"]');
    expect(cards).toHaveLength(2);
    const alpha = cards.find((card) => card.dataset.instanceId === 'alpha')!;
    const beta = cards.find((card) => card.dataset.instanceId === 'beta')!;
    expect(alpha.querySelector('.unit')?.getAttribute('data-status')).toBe('executing');
    expect(alpha.querySelector('.unit')?.getAttribute('data-status-color')).toBe('green');
    expect(beta.querySelector('.unit')?.getAttribute('data-status')).toBe('failed');
    expect(beta.querySelector('.unit')?.getAttribute('data-status-color')).toBe('red');
    expect(alpha.textContent).toContain('活跃任务 1');
    expect(alpha.textContent).toContain('未读 3');
    expect(beta.textContent).toContain('Agent 1');
    expect(alpha.textContent).not.toContain('beta-failed');
    h.unmount();
  });

  it('点项目格只派 project.enter；activeInstanceId 由 core 回报后才改变展示上下文', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    q<HTMLElement>(h.screen, '[data-role="project-card"]')?.click();
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'alpha' }]);
    // 组件不越权写 activeInstanceId；后续由组合根卸载 Atlas、world 切战场。
    expect(h.commands).toHaveLength(1);
    h.unmount();
  });

  it('归档项目默认收起，展开后可取消归档，原摘要数据没有被修改', async () => {
    const projection = projectionWith(
      input('visible', [], []),
      input('archived', [unit('kept-agent', 'archived')], [], {
        instance: instance('archived', { archived: true, status: 'archived' }),
        unreadNotificationCount: 9,
      }),
    );
    const before = projection.instances.find((item) => item.instanceId === 'archived');
    const h = mountHarness(projection);
    await h.screen.refresh();
    expect(qa(h.screen, '[data-role="project-card"]').map((card) => card.dataset.instanceId)).toEqual(['visible']);
    expect(q(h.screen, 'archived-section')?.hidden).toBe(true);
    expect(projection.instances.find((item) => item.instanceId === 'archived')).toBe(before);
    expect(before?.units[0]?.name).toBe('kept-agent');
    expect(before?.unreadNotificationCount).toBe(9);

    const toggle = q<HTMLInputElement>(h.screen, 'show-archived')!;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q(h.screen, 'archived-section')?.hidden).toBe(false);
    const archivedCard = q(h.screen, '[data-instance-id="archived"][data-role="project-card"]')!;
    expect(archivedCard.textContent).toContain('数据保留');
    expect(archivedCard.textContent).toContain('kept-agent');
    q<HTMLButtonElement>(h.screen, '[data-action="unarchive"]')?.click();
    await flush();
    expect(h.archived).toHaveBeenCalledWith('archived', false);
    h.unmount();
  });

  it('添加项目与归档都走真端口；归档动作不伪装成进入或删除', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    q<HTMLButtonElement>(h.screen, 'add')?.click();
    await flush();
    expect(h.added).toHaveBeenCalledTimes(1);
    q<HTMLButtonElement>(h.screen, '[data-action="archive"]')?.click();
    await flush();
    expect(h.archived).toHaveBeenCalledWith('alpha', true);
    expect(h.commands).toEqual([]);
    h.unmount();
  });

  it('待分配区显示未归属 Agent，并沿用 core 状态色', async () => {
    const state = makeState({
      units: [
        unit('free', null, { status: 'busy' }),
        unit('owned', 'alpha'),
      ],
      tasks: [],
    });
    const h = mountHarness(projectionWith(input('alpha', [unit('owned', 'alpha')], [])), state);
    await h.screen.refresh();
    const pool = q(h.screen, 'unassigned')!;
    expect(pool.textContent).toContain('free');
    expect(pool.textContent).not.toContain('owned');
    expect(pool.querySelector('.unit')?.getAttribute('data-status-color')).toBe('green');
    h.unmount();
  });

  it('目录丢失与异常如实显示且禁止进入；卸载释放订阅', async () => {
    const h = mountHarness(projectionWith(input('lost', [], [], { directoryMissing: true, serviceError: true })));
    await h.screen.refresh();
    const card = q(h.screen, '[data-role="project-card"]')!;
    expect(card.textContent).toContain('目录丢失');
    expect(card.textContent).toContain('服务异常');
    expect(q<HTMLButtonElement>(h.screen, 'enter')?.disabled).toBe(true);
    expect(h.subscriberCount()).toBe(1);
    h.unmount();
    expect(h.subscriberCount()).toBe(0);
  });

  it('元素真实注册为 strat-atlas-screen，且 HUD 实现没有 Phaser 依赖', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    expect(h.screen.tagName.toLowerCase()).toBe(ATLAS_SCREEN_TAG);
    for (const file of ['atlas-screen.ts', 'atlas-catalog.ts']) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'screens', file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]phaser|src\/world/);
    }
    // 双皮肤只换 --srf-* token，组件不携带固定十六进制色。
    expect(h.screen.shadowRoot?.querySelector('style')?.textContent).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    h.unmount();
  });
});
