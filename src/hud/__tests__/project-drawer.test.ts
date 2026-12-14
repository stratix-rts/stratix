/**
 * 项目抽屉组件（mission_1796686831242_3 S6-1）验收：渲染、进入、归档、显示已归档、添加、端口缺席、
 * 读取失败、设置、待分配、外部驱动、开合、卸载、低频刷新、订阅判据。
 * 夹具与移动通道接法照 atlas-screen.test.ts（buildAtlasProjection 造投影、makeState() 造世界态、
 * bindAtlasAgentMoveCommands 接移动通道、q() 取 data-role）。
 * @jest-environment jsdom
 */

import {
  buildAtlasProjection,
  type AtlasInstanceProjectionInput,
  type AtlasProjection,
} from '../../core/project/atlas-projection';
import fs from 'fs';
import type { ProjectDriverState } from '../../core/task';
import { TOPBAR_METRICS } from '../../core/theme/visual-spec';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type HudCommand,
  type ProjectInstanceView,
  type UnitView,
  type WorldState,
} from '../../core/types';
import path from 'path';

import { bindAtlasAgentMoveCommands, type AtlasMoveActionResult } from '../lib/atlas-move-command';
import { abbreviateAtlasPath } from '../panels/atlas-catalog';
import { ATLAS_FOCUS_EVENT } from '../lib/atlas-focus-event';

import { buildProjectDrawerModel, PROJECT_DRAWER_REFRESH_MS } from '../panels/project-drawer-catalog';
import {
  mountProjectDrawer,
  PROJECT_DRAWER_OPEN_EVENT,
  PROJECT_DRAWER_TAG,
  type ProjectDrawerActionResult,
  type ProjectDrawerDeps,
  type ProjectDrawerPort,
  type StratProjectDrawerElement,
} from '../panels/project-drawer';

const NOW = 1_700_000_000_000;
const LONG_PATH = '/Users/example/projects/deeply/nested/work/alpha';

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

function archived(id: string): AtlasInstanceProjectionInput {
  return input(id, [], [], { instance: instance(id, { archived: true, status: 'archived' }) });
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

interface HarnessOptions {
  readonly projection?: AtlasProjection;
  readonly state?: WorldState;
  readonly drivers?: readonly ProjectDriverState[];
  /** 显式传 null ⇒ 端口缺席；传对象 ⇒ 用它；缺省 ⇒ jest.fn 端口。 */
  readonly port?: ProjectDrawerPort | null;
  readonly canAddProject?: boolean;
}

interface Harness {
  readonly drawer: StratProjectDrawerElement;
  readonly host: HTMLElement;
  readonly deps: ProjectDrawerDeps;
  readonly commands: HudCommand[];
  readonly read: jest.Mock<Promise<AtlasProjection>, []>;
  readonly readDrivers: jest.Mock<Promise<readonly ProjectDriverState[]>, []>;
  readonly archived: jest.Mock<Promise<ProjectDrawerActionResult>, [string, boolean]>;
  readonly added: jest.Mock<Promise<ProjectDrawerActionResult>, []>;
  readonly moved: jest.Mock<Promise<AtlasMoveActionResult>, [string, string | null, boolean?]>;
  readonly unsubscribes: Array<jest.Mock<void, []>>;
  emit(state: WorldState): void;
  subscriberCount(): number;
  unmount(): void;
}

const mounted: Harness[] = [];

function mountHarness(options: HarnessOptions = {}): Harness {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const unsubscribes: Array<jest.Mock<void, []>> = [];
  const read = jest.fn(async (): Promise<AtlasProjection> => options.projection ?? projectionWith());
  const readDrivers = jest.fn(async (): Promise<readonly ProjectDriverState[]> => options.drivers ?? []);
  const archivedMock = jest.fn(async (_id: string, _value: boolean): Promise<ProjectDrawerActionResult> => ({ ok: true }));
  const added = jest.fn(async (): Promise<ProjectDrawerActionResult> => ({ ok: true }));
  const moved = jest.fn(async (_unit: string, _target: string | null, _force?: boolean): Promise<AtlasMoveActionResult> => ({ ok: true }));
  const port: ProjectDrawerPort | null = options.port === null
    ? null
    : options.port ?? {
      canAddProject: options.canAddProject ?? true,
      read,
      readDrivers,
      addProject: added,
      setArchived: archivedMock,
      moveAgent: moved,
    };
  const unbindMove = port ? bindAtlasAgentMoveCommands(port, async () => true) : (): void => {};
  const host = document.createElement('div');
  document.body.appendChild(host);
  const deps: ProjectDrawerDeps = {
    port,
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subscribers.add(handler);
      const unsubscribe = jest.fn(() => { subscribers.delete(handler); });
      unsubscribes.push(unsubscribe);
      handler(options.state ?? makeState());
      return unsubscribe;
    },
  };
  const result = mountProjectDrawer(deps, host);
  const harness: Harness = {
    drawer: result.element,
    host,
    deps,
    commands,
    read,
    readDrivers,
    archived: archivedMock,
    added,
    moved,
    unsubscribes,
    emit: (next) => subscribers.forEach((handler) => handler(next)),
    subscriberCount: () => subscribers.size,
    unmount: () => { unbindMove(); result.unmount(); host.remove(); },
  };
  mounted.push(harness);
  return harness;
}

/** 第一个参数可以是抽屉元素（查 Shadow DOM）或 Shadow DOM 里的任意节点（查它的子树）。 */
function q<T extends HTMLElement>(scope: ParentNode | StratProjectDrawerElement, selector: string): T | null {
  // 普通元素的 shadowRoot 恒为 null ⇒ 查它自己的子树；抽屉元素 ⇒ 查 Shadow DOM。
  const root: ParentNode | null = (scope as HTMLElement).shadowRoot ?? scope;
  const resolved = selector.startsWith('[') || selector.startsWith('.') ? selector : `[data-role="${selector}"]`;
  return root?.querySelector<T>(resolved) ?? null;
}

function qa<T extends HTMLElement>(drawer: StratProjectDrawerElement, selector: string): T[] {
  return Array.from(drawer.shadowRoot?.querySelectorAll<T>(selector) ?? []);
}

function rowsOf(drawer: StratProjectDrawerElement): HTMLElement[] {
  return qa<HTMLElement>(drawer, '[data-role="project-list"] > [data-role="project-row"]');
}

function rowOf(drawer: StratProjectDrawerElement, instanceId: string): HTMLElement {
  const row = qa<HTMLElement>(drawer, `[data-role="project-row"][data-instance-id="${instanceId}"]`)[0];
  if (!row) throw new Error(`没有 ${instanceId} 这一行`);
  return row;
}

function statusOf(drawer: StratProjectDrawerElement): { readonly text: string; readonly tone: string } {
  const status = q<HTMLElement>(drawer, 'project-status');
  return { text: status?.textContent ?? '', tone: status?.dataset.tone ?? '' };
}

/** 绕过 disabled 的派发：按钮的 disabled 只是表现，守门必须在处理器里（变异抽检用）。 */
function fireClick(target: Element): void {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

function firePointerDown(target: Element): void {
  target.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
}

/** 走完一轮异步链（移动确认重试 + 重读要十几个微任务），给足余量。 */
async function flush(): Promise<void> {
  for (let index = 0; index < 60; index += 1) await Promise.resolve();
}

const REQUIRED_ROLES = [
  'project-add', 'project-refresh', 'project-status', 'project-empty', 'project-list',
  'project-show-archived', 'project-archived-section', 'project-archived-list', 'project-unassigned',
  'project-unassigned-count', 'project-unassigned-list', 'project-settings',
] as const;

describe('项目抽屉组件 · 结构与渲染', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('1 渲染：行数 = 未归档数，data-role 齐全，行内字段与徽标按规则出现，data-highlight 缺省 false', async () => {
    const h = mountHarness({
      projection: projectionWith(
        input('alpha', [unit('a1', 'alpha', { status: 'busy' })], [task('t1', 'a1', 'alpha')], {
          unreadNotificationCount: 2,
          instance: instance('alpha', { path: LONG_PATH }),
        }),
        input(DEFAULT_INSTANCE_ID, [], []),
        archived('old'),
      ),
      state: makeState({ units: [unit('a1', 'alpha', { status: 'busy' })], tasks: [task('t1', 'a1', 'alpha')] }),
    });
    await h.drawer.refresh();
    for (const role of REQUIRED_ROLES) expect(q(h.drawer, role)).not.toBeNull();
    expect(h.drawer.shadowRoot?.querySelector('[role="dialog"][aria-modal="false"][aria-label="项目管理"]')).not.toBeNull();
    expect(q(h.drawer, 'project-add')?.textContent).toBe('添加项目');
    expect(q(h.drawer, 'project-refresh')?.textContent).toBe('刷新');
    expect(q(h.drawer, 'project-settings')?.textContent).toBe('设置');
    expect(q(h.drawer, 'project-settings')?.getAttribute('title')).toBe('模型与副驾在设置屏配置');
    expect(q(h.drawer, 'project-status')?.getAttribute('aria-live')).toBe('polite');
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });

    const rows = rowsOf(h.drawer);
    expect(rows.map((row) => row.dataset.instanceId)).toEqual(['alpha', DEFAULT_INSTANCE_ID]);
    expect(rows.every((row) => row.getAttribute('role') === 'listitem')).toBe(true);
    expect(rows.every((row) => row.dataset.highlight === 'false')).toBe(true);
    expect(rows.every((row) => row.dataset.active === 'false' || row.dataset.active === 'true')).toBe(true);
    expect(qa(h.drawer, '[data-role="project-archived-list"] > [data-role="project-row"]')).toHaveLength(0);
    expect(q(h.drawer, 'project-archived-section')?.hidden).toBe(true);

    const alpha = rowOf(h.drawer, 'alpha');
    expect(alpha.dataset.active).toBe('true');
    expect(alpha.getAttribute('aria-label')).toBe('ALPHA，feat/alpha，Agent 1，活跃任务 1，待办 0');
    expect(q(alpha, 'project-name')?.textContent).toBe('ALPHA');
    expect(q(alpha, 'project-name')?.getAttribute('title')).toBe('ALPHA');
    expect(q(alpha, 'branch')?.textContent).toBe('feat/alpha');
    const pathLabel = q(alpha, 'path');
    expect(pathLabel?.textContent).toBe(abbreviateAtlasPath(LONG_PATH));
    expect(pathLabel?.textContent).toBe('…/work/alpha');
    expect(pathLabel?.getAttribute('title')).toBe(LONG_PATH);
    expect(alpha.querySelector('.status-dot')?.getAttribute('data-status-color')).toBe('green');
    expect(alpha.querySelector('.status-dot')?.getAttribute('title')).toBe('近期活跃');
    expect(Array.from(alpha.querySelectorAll('.badge')).map((node) => node.textContent)).toEqual([
      'Agent 1', '活跃任务 1', '未读 2',
    ]);
    expect(Array.from(alpha.querySelectorAll('.badge')).map((node) => node.getAttribute('data-kind'))).toEqual([
      null, 'active', 'unread',
    ]);
    expect(q(alpha, 'project-units')?.querySelector('summary')?.textContent).toBe('1 个 Agent');
    const unitRow = q(alpha, 'project-unit-list')?.querySelector<HTMLElement>('[data-role="unit"]');
    expect(unitRow?.dataset.unitId).toBe('unit_a1');
    expect(unitRow?.dataset.status).toBe('executing');
    expect(unitRow?.dataset.statusColor).toBe('green');
    expect(unitRow?.textContent).toContain('a1 · 执行中');
    expect(unitRow?.querySelector<HTMLButtonElement>('[data-action="unassign"]')?.textContent).toBe('移出');
    expect(unitRow?.querySelector('[data-action="unassign"]')?.getAttribute('data-unit-id')).toBe('unit_a1');
    expect(q(alpha, 'project-enter')?.textContent).toBe('进入');
    expect(q<HTMLButtonElement>(alpha, 'project-enter')?.disabled).toBe(false);
    expect(q(alpha, 'project-archive')?.textContent).toBe('归档');
    expect(q(alpha, 'project-archive')?.getAttribute('data-action')).toBe('archive');

    const sandbox = rowOf(h.drawer, DEFAULT_INSTANCE_ID);
    expect(Array.from(sandbox.querySelectorAll('.badge')).map((node) => node.textContent)).toEqual([
      'Agent 0', '活跃任务 0', '未读 0', '默认沙盒',
    ]);
    expect(q(sandbox, 'project-units')).toBeNull();
    expect(sandbox.querySelector('.status-dot')?.getAttribute('data-status-color')).toBe('gray');
    expect(sandbox.querySelector('.status-dot')?.getAttribute('title')).toBe('空闲');
    expect(sandbox.querySelector('[data-role="external-driver-badge"]')).toBeNull();
  });

  it('读取成功且 0 个项目 ⇒ project-empty 可见；有项目时隐藏', async () => {
    const empty = mountHarness();
    await empty.drawer.refresh();
    expect(rowsOf(empty.drawer)).toHaveLength(0);
    expect(q(empty.drawer, 'project-empty')?.hidden).toBe(false);
    expect(q(empty.drawer, 'project-empty')?.textContent).toContain('还没有项目');
    const full = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await full.drawer.refresh();
    expect(q(full.drawer, 'project-empty')?.hidden).toBe(true);
  });

  it('元素注册名与依赖纪律：strat-project-drawer、不碰 Phaser / world / atlas-screen、样式只走 token 与 zVar', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await h.drawer.refresh();
    expect(h.drawer.tagName.toLowerCase()).toBe(PROJECT_DRAWER_TAG);
    expect(h.drawer.shadowRoot?.querySelector('style')).not.toBeNull();
    const style = h.drawer.shadowRoot?.querySelector('style')?.textContent ?? '';
    expect(style).toContain('z-index: var(--srf-z-overlay, 45);');
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    for (const file of ['../panels/project-drawer.ts', '../panels/project-drawer-catalog.ts']) {
      const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"][^'"]*(phaser|src\/world|atlas-screen|core\/bus)/);
    }
  });
});

describe('项目抽屉组件 · 动作', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('2 进入：可进入的行 ⇒ 派 project.enter 并关闭；当前项目行「当前」+ disabled，点了不派；不可进入的行 disabled 且 title = enterHint', async () => {
    const h = mountHarness({
      projection: projectionWith(input('alpha', [], []), input('beta', [], []), input('lost', [], [], { directoryMissing: true })),
      state: makeState({ activeInstanceId: 'alpha' }),
    });
    await h.drawer.refresh();
    h.drawer.setOpen(true);
    await flush();

    const current = q<HTMLButtonElement>(h.drawer, '[data-role="project-row"][data-instance-id="alpha"] [data-role="project-enter"]');
    expect(current?.textContent).toBe('当前');
    expect(current?.disabled).toBe(true);
    fireClick(current!);
    expect(h.commands).toEqual([]);
    expect(h.drawer.open).toBe(true);

    const lost = q<HTMLButtonElement>(h.drawer, '[data-role="project-row"][data-instance-id="lost"] [data-role="project-enter"]');
    expect(lost?.textContent).toBe('进入');
    expect(lost?.disabled).toBe(true);
    expect(lost?.title).toBe('目录不可达');
    fireClick(lost!);
    expect(h.commands).toEqual([]);
    expect(h.drawer.open).toBe(true);

    const beta = q<HTMLButtonElement>(h.drawer, '[data-role="project-row"][data-instance-id="beta"] [data-role="project-enter"]');
    expect(beta?.disabled).toBe(false);
    expect(beta?.textContent).toBe('进入');
    beta?.click();
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'beta' }]);
    expect(h.drawer.open).toBe(false);
    // 组件不越权写 activeInstanceId：只有这一条命令。
    expect(h.commands).toHaveLength(1);
  });

  it('3 归档：非沙盒行有 project-archive ⇒ setArchived(id, true)；已归档行（勾选后）⇒ setArchived(id, false)；默认沙盒行没有归档按钮', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], []), input(DEFAULT_INSTANCE_ID, [], []), archived('old')) });
    await h.drawer.refresh();
    expect(rowOf(h.drawer, DEFAULT_INSTANCE_ID).querySelector('[data-role="project-archive"]')).toBeNull();
    const archive = q<HTMLButtonElement>(rowOf(h.drawer, 'alpha'), 'project-archive');
    expect(archive?.textContent).toBe('归档');
    archive?.click();
    await flush();
    expect(h.archived).toHaveBeenCalledTimes(1);
    expect(h.archived).toHaveBeenCalledWith('alpha', true);
    expect(h.commands).toEqual([]);

    const showArchived = q<HTMLInputElement>(h.drawer, 'project-show-archived')!;
    showArchived.checked = true;
    showArchived.dispatchEvent(new Event('change', { bubbles: true }));
    const unarchive = q<HTMLButtonElement>(rowOf(h.drawer, 'old'), 'project-archive');
    expect(unarchive?.textContent).toBe('取消归档');
    expect(unarchive?.getAttribute('data-action')).toBe('unarchive');
    expect(q(rowOf(h.drawer, 'old'), 'project-enter')?.textContent).toBe('已收起');
    unarchive?.click();
    await flush();
    expect(h.archived).toHaveBeenLastCalledWith('old', false);
    expect(h.commands).toEqual([]);
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });
  });

  it('4 显示已归档：archivedCount === 0 ⇒ checkbox disabled；勾选 ⇒ 归档区可见 / showArchived === true / checked；取消 ⇒ 隐藏 / false', async () => {
    const none = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await none.drawer.refresh();
    expect(q<HTMLInputElement>(none.drawer, 'project-show-archived')?.disabled).toBe(true);

    const h = mountHarness({ projection: projectionWith(input('alpha', [], []), archived('old')) });
    await h.drawer.refresh();
    const toggle = q<HTMLInputElement>(h.drawer, 'project-show-archived');
    expect(toggle?.disabled).toBe(false);
    expect(toggle?.checked).toBe(false);
    expect(q(h.drawer, 'project-archived-section')?.hidden).toBe(true);
    expect(h.drawer.showArchived).toBe(false);

    toggle!.checked = true;
    toggle!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q(h.drawer, 'project-archived-section')?.hidden).toBe(false);
    expect(h.drawer.showArchived).toBe(true);
    expect(q<HTMLInputElement>(h.drawer, 'project-show-archived')?.checked).toBe(true);
    expect(qa<HTMLElement>(h.drawer, '[data-role="project-archived-list"] > [data-role="project-row"]').map((row) => row.dataset.instanceId)).toEqual(['old']);
    expect(rowsOf(h.drawer).map((row) => row.dataset.instanceId)).toEqual(['alpha']);

    toggle!.checked = false;
    toggle!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q(h.drawer, 'project-archived-section')?.hidden).toBe(true);
    expect(h.drawer.showArchived).toBe(false);
    expect(q<HTMLInputElement>(h.drawer, 'project-show-archived')?.checked).toBe(false);
    expect(qa<HTMLElement>(h.drawer, '[data-role="project-archived-list"] > [data-role="project-row"]')).toHaveLength(0);
  });

  it('5a 添加：canAddProject=false ⇒ 按钮 disabled 且 title「当前环境没有本机目录选择器」；可添加时 title 是另一句', async () => {
    const blocked = mountHarness({ projection: projectionWith(input('alpha', [], [])), canAddProject: false });
    await blocked.drawer.refresh();
    expect(q<HTMLButtonElement>(blocked.drawer, 'project-add')?.disabled).toBe(true);
    expect(q(blocked.drawer, 'project-add')?.getAttribute('title')).toBe('当前环境没有本机目录选择器');

    const allowed = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await allowed.drawer.refresh();
    expect(q<HTMLButtonElement>(allowed.drawer, 'project-add')?.disabled).toBe(false);
    expect(q(allowed.drawer, 'project-add')?.getAttribute('title')).toBe('选择本机目录并注册为 Instance');
    expect(q<HTMLButtonElement>(allowed.drawer, 'project-refresh')?.disabled).toBe(false);
  });

  it('5b 添加：成功且第二次 read 多出一个实例 ⇒ 状态行「已添加 <项目名>」，仅该行 data-highlight="true"', async () => {
    let current = projectionWith(input('alpha', [], []));
    const h = mountHarness({ projection: current });
    h.read.mockImplementation(async () => current);
    await h.drawer.refresh();
    h.added.mockImplementation(async () => {
      current = projectionWith(input('alpha', [], []), input('beta', [], [], { projectName: '新项目' }));
      return { ok: true };
    });
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(h.added).toHaveBeenCalledTimes(1);
    expect(statusOf(h.drawer)).toEqual({ text: '已添加 新项目', tone: 'info' });
    expect(rowOf(h.drawer, 'beta').dataset.highlight).toBe('true');
    expect(rowOf(h.drawer, 'beta').querySelector('[data-role="project-name"]')?.textContent).toBe('新项目');
    expect(rowOf(h.drawer, 'alpha').dataset.highlight).toBe('false');
    expect(qa<HTMLElement>(h.drawer, '[data-role="project-row"][data-highlight="true"]')).toHaveLength(1);
    expect(h.commands).toEqual([]);
  });

  it('5c 添加：成功但找不出新行 ⇒ 状态行「已添加项目」，没有高亮行', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await h.drawer.refresh();
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(h.added).toHaveBeenCalledTimes(1);
    expect(statusOf(h.drawer)).toEqual({ text: '已添加项目', tone: 'info' });
    expect(qa<HTMLElement>(h.drawer, '[data-role="project-row"][data-highlight="true"]')).toHaveLength(0);
  });

  it('5d 添加：canceled ⇒ 状态行清空且不是 error 调；失败 ⇒ 状态行 = error 文案 + error 调；不重读', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await h.drawer.refresh();
    const reads = h.read.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    h.added.mockResolvedValueOnce({ ok: false, canceled: true });
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });

    h.added.mockResolvedValueOnce({ ok: false, error: '目录已注册' });
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '目录已注册', tone: 'error' });

    h.added.mockResolvedValueOnce({ ok: false });
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '操作失败', tone: 'error' });

    h.added.mockRejectedValueOnce(new Error('选择器崩溃'));
    q<HTMLButtonElement>(h.drawer, 'project-add')!.click();
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '选择器崩溃', tone: 'error' });
    // 四次都失败：一次都不触发重读。
    expect(h.read).toHaveBeenCalledTimes(reads);
    // busy 已复位：后续点击仍能发起。
    expect(q<HTMLButtonElement>(h.drawer, 'project-add')?.disabled).toBe(false);
  });

  it('busy 互斥：添加进行中时状态行「正在更新项目…」，添加 / 刷新 / 进入禁用，重复点击不重复调用', async () => {
    const h = mountHarness({
      projection: projectionWith(input('alpha', [unit('owned', 'alpha')], [])),
      state: makeState({ units: [unit('owned', 'alpha'), unit('free', null)] }),
    });
    await h.drawer.refresh();
    h.drawer.setOpen(true);
    await flush();
    let finish!: () => void;
    h.added.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ok: false, canceled: true });
    }));
    const add = q<HTMLButtonElement>(h.drawer, 'project-add')!;
    add.click();
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '正在更新项目…', tone: 'info' });
    expect(q<HTMLButtonElement>(h.drawer, 'project-add')?.disabled).toBe(true);
    expect(q<HTMLButtonElement>(h.drawer, 'project-refresh')?.disabled).toBe(true);
    expect(q<HTMLButtonElement>(rowOf(h.drawer, 'alpha'), 'project-enter')?.disabled).toBe(true);
    fireClick(q(rowOf(h.drawer, 'alpha'), 'project-archive')!);
    fireClick(rowOf(h.drawer, 'alpha').querySelector('[data-action="unassign"]')!);
    const move = q<HTMLSelectElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit-move"]');
    expect(move?.disabled).toBe(false);
    move!.value = 'alpha';
    move!.dispatchEvent(new Event('change', { bubbles: true }));
    finish();
    await flush();
    expect(h.added).toHaveBeenCalledTimes(1);
    expect(h.archived).not.toHaveBeenCalled();
    // 更新进行中时，移出 / 移入都被 busy 挡住，不碰移动端口。
    expect(h.moved).not.toHaveBeenCalled();
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });
    expect(q<HTMLButtonElement>(h.drawer, 'project-add')?.disabled).toBe(false);
  });

  it('8 设置：点 project-settings ⇒ 派 { type: "ui.navigate", screen: "settings" }', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await h.drawer.refresh();
    q<HTMLButtonElement>(h.drawer, 'project-settings')!.click();
    expect(h.commands).toEqual([{ type: 'ui.navigate', screen: 'settings' }]);
  });
});

describe('项目抽屉组件 · 端口与数据来源', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('6 端口缺席 ⇒ 状态行「项目数据端口未连接」error 调、添加与刷新 disabled、无行、project-empty hidden', async () => {
    const h = mountHarness({ port: null });
    await h.drawer.refresh();
    expect(h.read).not.toHaveBeenCalled();
    expect(statusOf(h.drawer)).toEqual({ text: '项目数据端口未连接', tone: 'error' });
    expect(q<HTMLButtonElement>(h.drawer, 'project-add')?.disabled).toBe(true);
    expect(q(h.drawer, 'project-add')?.getAttribute('title')).toBe('当前环境没有本机目录选择器');
    expect(q<HTMLButtonElement>(h.drawer, 'project-refresh')?.disabled).toBe(true);
    expect(rowsOf(h.drawer)).toHaveLength(0);
    expect(q(h.drawer, 'project-empty')?.hidden).toBe(true);
    // 端口缺席时仍可进设置（不依赖端口）。
    q<HTMLButtonElement>(h.drawer, 'project-settings')!.click();
    expect(h.commands).toEqual([{ type: 'ui.navigate', screen: 'settings' }]);
  });

  it('7 首次 read 失败 ⇒ 状态行是真实错误文案 + error 调；project-empty 仍 hidden（不把失败画成 0 个项目）', async () => {
    const read = jest.fn<Promise<AtlasProjection>, []>()
      .mockRejectedValueOnce(new Error('ECONNREFUSED 127.0.0.1:5432'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValueOnce(projectionWith(input('alpha', [], [])));
    const h = mountHarness({
      port: {
        canAddProject: true,
        read,
        addProject: async () => ({ ok: true }),
        setArchived: async () => ({ ok: true }),
        moveAgent: async () => ({ ok: true }),
      },
    });
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: 'ECONNREFUSED 127.0.0.1:5432', tone: 'error' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(rowsOf(h.drawer)).toHaveLength(0);
    expect(q(h.drawer, 'project-empty')?.hidden).toBe(true);
    expect(q<HTMLButtonElement>(h.drawer, 'project-refresh')?.disabled).toBe(false);

    await h.drawer.refresh();
    expect(statusOf(h.drawer)).toEqual({ text: 'boom', tone: 'error' });
    expect(q(h.drawer, 'project-empty')?.hidden).toBe(true);

    await h.drawer.refresh();
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });
    expect(rowsOf(h.drawer).map((row) => row.dataset.instanceId)).toEqual(['alpha']);
  });

  it('10 外部驱动：readDrivers 回一个 driver !== DEFAULT_TASK_DRIVER 的状态 ⇒ 仅对应行出现 external-driver-badge', async () => {
    const h = mountHarness({
      projection: projectionWith(input('alpha', [], []), input('beta', [], [])),
      drivers: [
        { instanceId: 'alpha', driver: 'xunji:main', updatedAt: 42 },
        { instanceId: 'beta', driver: 'ui-copilot', updatedAt: 7 },
      ],
    });
    await h.drawer.refresh();
    // 挂载时一次 + 上面显式 refresh 一次。
    expect(h.readDrivers).toHaveBeenCalledTimes(2);
    const badges = qa<HTMLElement>(h.drawer, '[data-role="external-driver-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0]?.textContent).toBe('外部驱动 xunji:main');
    expect(badges[0]?.getAttribute('data-kind')).toBe('anomaly');
    expect(rowOf(h.drawer, 'alpha').contains(badges[0]!)).toBe(true);
    expect(rowOf(h.drawer, 'beta').querySelector('[data-role="external-driver-badge"]')).toBeNull();
    expect(rowOf(h.drawer, 'beta').textContent).not.toContain('ui-copilot');
  });

  it('14 订阅判据：units / tasks / projectInstances / activeInstanceId 任一变化才重画；广播不触发 read()', async () => {
    const units = [unit('owned', 'alpha')];
    const tasks: CharacterTask[] = [];
    const projectInstances = [instance('alpha')];
    const h = mountHarness({
      projection: projectionWith(input('alpha', [unit('owned', 'alpha')], []), input('beta', [], [])),
      state: makeState({ units, tasks, projectInstances }),
    });
    await h.drawer.refresh();
    h.read.mockClear();
    const before = rowsOf(h.drawer);
    expect(before).toHaveLength(2);
    expect(q(rowOf(h.drawer, 'alpha'), 'project-enter')?.textContent).toBe('进入');

    // 无关引用变化（notices）：不重画。
    h.emit(makeState({ units, tasks, projectInstances, notices: [{ id: 'n1', level: 'info', text: 'x', createdAt: NOW, expiresAt: NOW + 6_000 }] }));
    expect(rowsOf(h.drawer)[0]).toBe(before[0]);
    expect(rowsOf(h.drawer)[1]).toBe(before[1]);

    // 同内容但新引用的 units：重画（节点被替换）。
    h.emit(makeState({ units: [unit('owned', 'alpha')], tasks, projectInstances }));
    expect(rowsOf(h.drawer)[0]).not.toBe(before[0]);

    // activeInstanceId 变化：当前项目行跟着变。
    h.emit(makeState({ units, tasks, projectInstances, activeInstanceId: 'beta' }));
    const betaEnter = q<HTMLButtonElement>(rowOf(h.drawer, 'beta'), 'project-enter');
    expect(betaEnter?.textContent).toBe('当前');
    expect(betaEnter?.disabled).toBe(true);
    expect(q(rowOf(h.drawer, 'alpha'), 'project-enter')?.textContent).toBe('进入');

    // 待分配单位来自广播的 state。
    h.emit(makeState({ units: [unit('owned', 'alpha'), unit('free', null, { status: 'busy' })], tasks, projectInstances }));
    const pool = qa<HTMLElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit"]');
    expect(pool.map((node) => node.dataset.unitId)).toEqual(['unit_free']);
    expect(q(h.drawer, 'project-unassigned-count')?.textContent).toBe('1 个未归属 Agent');
    expect(h.read).not.toHaveBeenCalled();
  });
});

describe('项目抽屉组件 · 待分配区', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('9 待分配：计数文案；无可进入项目 ⇒「没有可进入的项目」且没有 select', async () => {
    const empty = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await empty.drawer.refresh();
    expect(q(empty.drawer, 'project-unassigned-count')?.textContent).toBe('0 个未归属 Agent');
    expect(q(empty.drawer, 'project-unassigned-list')?.textContent).toBe('没有未归属 Agent');
    expect(qa(empty.drawer, '[data-role="unit-move"]')).toHaveLength(0);

    const h = mountHarness({
      projection: projectionWith(input('lost', [], [], { directoryMissing: true }), archived('old')),
      state: makeState({ units: [unit('free', null, { status: 'busy' }), unit('gone', null, { status: 'error' })] }),
    });
    await h.drawer.refresh();
    expect(q(h.drawer, 'project-unassigned-count')?.textContent).toBe('2 个未归属 Agent');
    const free = qa<HTMLElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit"]');
    expect(free.map((node) => node.dataset.unitId)).toEqual(['unit_free', 'unit_gone']);
    expect(free[0]?.dataset.status).toBe('executing');
    expect(free[0]?.dataset.statusColor).toBe('green');
    expect(free[0]?.textContent).toContain('free · 执行中');
    expect(free[1]?.dataset.status).toBe('failed');
    expect(free[1]?.textContent).toContain('gone · 失败');
    expect(free.every((node) => node.querySelector('.hint')?.textContent === '没有可进入的项目')).toBe(true);
    expect(qa(h.drawer, '[data-role="unit-move"]')).toHaveLength(0);
    expect(qa(h.drawer, 'select')).toHaveLength(0);
  });

  it('9 待分配：有目标 ⇒ select 选项 = moveTargets；选中 ⇒ moved(unitId, instanceId, false) 且 select 复位；「移出」⇒ moved(unitId, null, false)', async () => {
    const projection = projectionWith(
      input('alpha', [unit('owned', 'alpha')], []),
      input('beta', [], [], { projectName: '乙项目' }),
      input('lost', [], [], { directoryMissing: true }),
      archived('old'),
    );
    const state = makeState({ units: [unit('free', null, { status: 'busy' }), unit('owned', 'alpha')] });
    const h = mountHarness({ projection, state });
    await h.drawer.refresh();
    const select = q<HTMLSelectElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit-move"]');
    expect(select).not.toBeNull();
    expect(select?.getAttribute('data-action')).toBe('move');
    expect(select?.getAttribute('data-unit-id')).toBe('unit_free');
    expect(select?.getAttribute('aria-label')).toBe('把 free 移入项目');
    const moveTargets = buildProjectDrawerModel(projection, state, [], false).moveTargets;
    expect(moveTargets.map((target) => target.instanceId).sort()).toEqual(['alpha', 'beta']);
    expect(Array.from(select!.options).map((option) => [option.value, option.textContent])).toEqual([
      ['', '移入项目…'], ...moveTargets.map((target) => [target.instanceId, target.projectName]),
    ]);
    expect(select!.value).toBe('');

    // 选回占位项（value 为空）不动作。
    select!.value = 'beta';
    select!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(h.moved).toHaveBeenCalledTimes(1);
    expect(h.moved).toHaveBeenCalledWith('unit_free', 'beta', false);
    expect(statusOf(h.drawer)).toEqual({ text: 'Agent 已加入目标项目', tone: 'info' });
    const after = q<HTMLSelectElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit-move"]');
    expect(after?.value).toBe('');
    expect(h.commands).toEqual([]);

    const remove = q(rowOf(h.drawer, 'alpha'), 'project-unit-list')!.querySelector<HTMLButtonElement>('[data-action="unassign"]');
    expect(remove?.textContent).toBe('移出');
    remove!.click();
    await flush();
    expect(h.moved).toHaveBeenLastCalledWith('unit_owned', null, false);
    expect(h.moved).toHaveBeenCalledTimes(2);
    expect(statusOf(h.drawer)).toEqual({ text: 'Agent 已移回待分配区', tone: 'info' });
  });

  it('9 待分配：移动失败 ⇒ 状态行 = error 文案 + error 调；canceled ⇒ 不用 error 调；占位项不动作', async () => {
    const h = mountHarness({
      projection: projectionWith(input('alpha', [], [])),
      state: makeState({ units: [unit('free', null)] }),
    });
    await h.drawer.refresh();
    const select = () => q<HTMLSelectElement>(h.drawer, '[data-role="project-unassigned-list"] [data-role="unit-move"]');
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(h.moved).not.toHaveBeenCalled();

    // 普通失败：error 文案 + error 调，select 已复位。
    h.moved.mockResolvedValueOnce({ ok: false, error: '目标项目不可达' });
    select()!.value = 'alpha';
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '目标项目不可达', tone: 'error' });
    expect(select()?.value).toBe('');

    // 执行中需确认：走同一条移动通道，确认后带 force 重试一次。
    h.moved.mockClear();
    h.moved
      .mockResolvedValueOnce({ ok: false, requiresConfirmation: true, error: '是否强制停止当前工作？' })
      .mockResolvedValueOnce({ ok: true });
    select()!.value = 'alpha';
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(h.moved.mock.calls).toEqual([['unit_free', 'alpha', false], ['unit_free', 'alpha', true]]);
    expect(statusOf(h.drawer)).toEqual({ text: 'Agent 已加入目标项目', tone: 'info' });

    // 取消：不用 error 调。
    h.moved.mockResolvedValueOnce({ ok: false, canceled: true, error: '已取消移动' });
    select()!.value = 'alpha';
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '已取消移动', tone: 'info' });

    // 失败且没有 error 字段：兜底文案。
    h.moved.mockResolvedValueOnce({ ok: false });
    select()!.value = 'alpha';
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(statusOf(h.drawer)).toEqual({ text: '移动失败', tone: 'error' });
  });
});

describe('项目抽屉组件 · 开合、卸载与低频刷新', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('11 开合：初始关闭且 hidden；setOpen(true) ⇒ 显示 + 派 open 事件 + read；Esc 关闭还焦点；外部 pointerdown 关闭不还焦点；内部不关', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    await h.drawer.refresh();
    expect(h.drawer.open).toBe(false);
    expect(h.drawer.hidden).toBe(true);
    const events: boolean[] = [];
    const onOpen = (event: Event): void => { events.push((event as CustomEvent<{ open: boolean }>).detail.open); };
    h.drawer.addEventListener(PROJECT_DRAWER_OPEN_EVENT, onOpen);
    document.addEventListener(PROJECT_DRAWER_OPEN_EVENT, onOpen);

    h.read.mockClear();
    h.drawer.setOpen(true);
    await flush();
    expect(h.drawer.open).toBe(true);
    expect(h.drawer.hidden).toBe(false);
    expect(events).toEqual([true, true]);
    expect(h.read).toHaveBeenCalledTimes(1);

    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    const focus = jest.spyOn(trigger, 'focus');
    h.drawer.returnFocusTo = trigger;
    q(h.drawer, 'project-add')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(h.drawer.open).toBe(false);
    expect(h.drawer.hidden).toBe(true);
    expect(events).toEqual([true, true, false, false]);
    expect(focus).toHaveBeenCalledTimes(1);

    h.drawer.setOpen(true);
    await flush();
    focus.mockClear();
    firePointerDown(document.body);
    expect(h.drawer.open).toBe(false);
    expect(focus).not.toHaveBeenCalled();

    h.drawer.setOpen(true);
    await flush();
    firePointerDown(q(h.drawer, 'project-add')!);
    expect(h.drawer.open).toBe(true);

    h.drawer.setOpen(false);
    events.length = 0;
    focus.mockClear();
    firePointerDown(document.body);
    q(h.drawer, 'project-add')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(events).toEqual([]);
    expect(focus).not.toHaveBeenCalled();
    expect(h.drawer.open).toBe(false);

    h.drawer.toggle();
    expect(h.drawer.open).toBe(true);
    h.drawer.toggle();
    expect(h.drawer.open).toBe(false);
    h.drawer.removeEventListener(PROJECT_DRAWER_OPEN_EVENT, onOpen);
    document.removeEventListener(PROJECT_DRAWER_OPEN_EVENT, onOpen);
  });

  it('12 卸载：退订函数被调、document 上不再有打开态监听、晚到的 read 结果被丢弃（不抛）', async () => {
    const onAdd = jest.spyOn(document, 'addEventListener');
    const onRemove = jest.spyOn(document, 'removeEventListener');
    let resolveStale!: (value: AtlasProjection) => void;
    const stale = new Promise<AtlasProjection>((resolve) => { resolveStale = resolve; });
    const read = jest.fn<Promise<AtlasProjection>, []>()
      .mockReturnValueOnce(stale)
      .mockImplementation(async () => projectionWith(input('fresh', [], [])));
    const port: ProjectDrawerPort = {
      canAddProject: true,
      read,
      addProject: async () => ({ ok: true }),
      setArchived: async () => ({ ok: true }),
      moveAgent: async () => ({ ok: true }),
    };
    const h = mountHarness({ port });
    // 在途读取还没返回时打开再卸载。
    h.drawer.setOpen(true);
    await flush();
    const added = onAdd.mock.calls.filter(([type]) => type === 'pointerdown');
    expect(added).toHaveLength(1);
    expect(h.subscriberCount()).toBe(1);

    h.unmount();
    expect(h.drawer.isConnected).toBe(false);
    expect(h.subscriberCount()).toBe(0);
    expect(h.unsubscribes.length).toBeGreaterThan(0);
    expect(h.unsubscribes.every((fn) => fn.mock.calls.length === 1)).toBe(true);
    const removed = onRemove.mock.calls.filter(([type]) => type === 'pointerdown');
    expect(removed).toHaveLength(1);
    expect(removed[0]![1]).toBe(added[0]![1]);
    expect(removed[0]![2]).toBe(true);

    // 已卸载：再派 pointerdown 不抛、不改状态。
    expect(() => firePointerDown(document.body)).not.toThrow();
    expect(h.drawer.open).toBe(true);

    // 同一个元素挂回去、注入新 deps ⇒ 新一轮读取；旧一轮的晚到结果被丢弃，不覆盖新数据。
    document.body.appendChild(h.drawer);
    h.drawer.deps = h.deps;
    await flush();
    expect(rowsOf(h.drawer).map((row) => row.dataset.instanceId)).toEqual(['fresh']);
    resolveStale(projectionWith(input('stale', [], [])));
    await flush();
    expect(rowsOf(h.drawer).map((row) => row.dataset.instanceId)).toEqual(['fresh']);
    expect(statusOf(h.drawer)).toEqual({ text: '', tone: 'info' });
    expect(() => h.unmount()).not.toThrow();
  });

  it('13 低频刷新：打开且有非活跃项目 ⇒ 每 30s 重读；关闭即停；全部活跃时不起定时器；卸载后不再读', async () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    const h = mountHarness({ projection: projectionWith(input('idle', [], [])) });
    await h.drawer.refresh();
    h.read.mockClear();
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS * 2);
    expect(h.read).not.toHaveBeenCalled();
    // 关着的时候不起定时器（不只是回调里不读）。
    expect(setIntervalSpy).not.toHaveBeenCalled();

    h.drawer.setOpen(true);
    await flush();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    h.read.mockClear();
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS - 1);
    expect(h.read).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(h.read).toHaveBeenCalledTimes(1);
    h.read.mockClear();
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS);
    await flush();
    expect(h.read).toHaveBeenCalledTimes(1);

    h.drawer.setOpen(false);
    h.read.mockClear();
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS * 2);
    expect(h.read).not.toHaveBeenCalled();
    // 关闭即清定时器。
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    h.drawer.setOpen(true);
    await flush();
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    h.read.mockClear();
    h.unmount();
    // 卸载清定时器。
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS * 2);
    expect(h.read).not.toHaveBeenCalled();

    const active = mountHarness({
      projection: projectionWith(input('busy', [unit('w', 'busy', { status: 'busy' })], [task('t', 'w', 'busy')])),
    });
    await active.drawer.refresh();
    expect(rowOf(active.drawer, 'busy').dataset.active).toBe('true');
    active.read.mockClear();
    active.drawer.setOpen(true);
    await flush();
    active.read.mockClear();
    await jest.advanceTimersByTimeAsync(PROJECT_DRAWER_REFRESH_MS * 2);
    expect(active.read).not.toHaveBeenCalled();
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
  });
});

describe('项目抽屉组件 · 进入后的镜头推进（task_226 / S7）', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('18 进入 ⇒ 另发 ATLAS_FOCUS_EVENT（instanceId + 该项目的当前任务 id）；没有当前任务的项目不发；当前项目行不发', async () => {
    const h = mountHarness({
      projection: projectionWith(
        input('alpha', [unit('a1', 'alpha')], [task('t1', 'a1', 'alpha')]),
        input('beta', [], []),
      ),
      state: makeState({ activeInstanceId: 'beta', units: [unit('a1', 'alpha')] }),
    });
    await h.drawer.refresh();
    h.drawer.setOpen(true);
    await flush();
    const seen: { instanceId: string; taskId: string | null }[] = [];
    const onFocus = (event: Event): void => {
      seen.push((event as CustomEvent<{ instanceId: string; taskId: string | null }>).detail);
    };
    h.drawer.addEventListener(ATLAS_FOCUS_EVENT, onFocus);

    const enterOf = (id: string): HTMLButtonElement =>
      q<HTMLButtonElement>(h.drawer, `[data-role="project-row"][data-instance-id="${id}"] [data-role="project-enter"]`)!;
    enterOf('alpha').click();
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'alpha' }]);
    expect(seen).toEqual([{ instanceId: 'alpha', taskId: 't1' }]);

    seen.length = 0;
    h.commands.length = 0;
    h.drawer.setOpen(true);
    await flush();
    fireClick(enterOf('beta'));
    expect(h.commands).toEqual([]);
    expect(seen).toEqual([]);

    h.drawer.setOpen(true);
    await flush();
    // 当前项目换成 alpha 后，beta 有当前任务才发：把状态切到 alpha，再进 beta（beta 无任务 ⇒ 不发）。
    h.emit(makeState({ activeInstanceId: 'alpha', units: [unit('a1', 'alpha')] }));
    fireClick(enterOf('beta'));
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'beta' }]);
    expect(seen).toEqual([]);
  });
});

describe('项目抽屉组件 · 键盘与焦点（task_226 / S9，真浏览器抓到的缺陷）', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('19 打开后焦点移进抽屉；焦点在抽屉外（刚点完顶栏按钮）时按 Esc 也能关，并把焦点还给调用方给的元素', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    const toggleInner = document.createElement('button');
    document.body.appendChild(toggleInner);
    toggleInner.focus();
    h.drawer.returnFocusTo = toggleInner;

    h.drawer.setOpen(true);
    await flush();
    const panel = h.drawer.shadowRoot?.querySelector<HTMLElement>('.drawer');
    expect(panel?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(h.drawer);
    expect(h.drawer.shadowRoot?.activeElement).toBe(panel);

    // 焦点主动挪回抽屉外（模拟用户没动焦点，仍停在顶栏按钮上），再按 Esc。
    toggleInner.focus();
    expect(h.drawer.open).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(h.drawer.open).toBe(false);
    expect(document.activeElement).toBe(toggleInner);
  });

  it('20 Esc 只在打开时生效，且不抢已经被处理过的 Esc；卸载后 document 上没有 Esc 监听', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    const spy = jest.spyOn(h.drawer, 'setOpen');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(spy).not.toHaveBeenCalled();

    h.drawer.setOpen(true);
    await flush();
    spy.mockClear();
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(spy).not.toHaveBeenCalled();
    expect(h.drawer.open).toBe(true);

    h.unmount();
    spy.mockClear();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('项目抽屉组件 · 挂载配套（task_226 / S6-2b）', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    while (mounted.length > 0) mounted.pop()?.unmount();
    document.body.innerHTML = '';
    jest.useRealTimers();
  });

  it('15 豁免选择器：外部 pointerdown 落在豁免元素（顶栏「项目」按钮）上不关；落在别处照关；不给选择器时照关', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    const toggle = document.createElement('strat-button');
    toggle.dataset.role = 'project-drawer-toggle';
    const inner = document.createElement('button');
    toggle.appendChild(inner);
    document.body.appendChild(toggle);
    h.drawer.dismissExemptSelector = '[data-role="project-drawer-toggle"]';

    h.drawer.setOpen(true);
    await flush();
    firePointerDown(inner);
    expect(h.drawer.open).toBe(true);
    firePointerDown(document.body);
    expect(h.drawer.open).toBe(false);

    h.drawer.dismissExemptSelector = null;
    h.drawer.setOpen(true);
    await flush();
    firePointerDown(toggle);
    expect(h.drawer.open).toBe(false);
  });

  it('16 returnFocusTo 给函数：Esc 那一刻才取元素（主屏重绘换掉的按钮也能对上）；取不到不抛', async () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    const first = document.createElement('button');
    const second = document.createElement('button');
    document.body.append(first, second);
    let current: HTMLElement | null = first;
    h.drawer.returnFocusTo = () => current;
    const focusFirst = jest.spyOn(first, 'focus');
    const focusSecond = jest.spyOn(second, 'focus');
    const esc = (): void => {
      q(h.drawer, 'project-add')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    };

    h.drawer.setOpen(true);
    await flush();
    current = second;
    esc();
    expect(focusFirst).not.toHaveBeenCalled();
    expect(focusSecond).toHaveBeenCalledTimes(1);

    current = null;
    h.drawer.setOpen(true);
    await flush();
    expect(() => esc()).not.toThrow();
    expect(h.drawer.open).toBe(false);
  });

  it('17 样式事实：宿主穿透、抽屉可点；上沿与最大高用 --project-drawer-top（兜底 = 顶栏规格高 + 8px）并给模式状态条让位，不再用 --hud-topbar-h', () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])) });
    const css = h.drawer.shadowRoot?.querySelector('style')?.textContent ?? '';
    const ruleOf = (selector: string): string => {
      const start = css.indexOf(selector);
      return start >= 0 ? css.slice(start, css.indexOf('}', start)) : '';
    };
    const fallback = `${TOPBAR_METRICS.heightPx + 8}px`;
    const hostRule = ruleOf(':host {');
    expect(hostRule).toMatch(/pointer-events:\s*none/);
    expect(hostRule).toContain(`top: calc(var(--project-drawer-top, ${fallback}) + var(--srf-mode-strip-h, 0px));`);
    const drawerRule = ruleOf('.drawer {');
    expect(drawerRule).toMatch(/pointer-events:\s*auto/);
    expect(drawerRule).toContain(`max-height: calc(100vh - var(--project-drawer-top, ${fallback}) - var(--srf-mode-strip-h, 0px) - 16px);`);
    expect(drawerRule).not.toContain('margin-top');
    expect(css).not.toContain('--hud-topbar-h');
  });
});

describe('项目抽屉组件 · 禁用态主按钮（task_226 / S10 强模型看图应修 1）', () => {
  afterEach(() => {
    while (mounted.length) mounted.pop()?.unmount();
  });

  it('21 .btn.primary:disabled 排在 .btn.primary 与 .btn:disabled 之后：不半透、面板底 + 弱描边 + 禁用字色，不留实心强调色', () => {
    const h = mountHarness({ projection: projectionWith(input('alpha', [], [])), canAddProject: false });
    const css = h.drawer.shadowRoot?.querySelector('style')?.textContent ?? '';
    const ruleOf = (selector: string): string => {
      const start = css.indexOf(selector);
      return start >= 0 ? css.slice(start, css.indexOf('}', start)) : '';
    };
    const disabledPrimary = '.btn.primary:disabled {';
    expect(css.indexOf(disabledPrimary)).toBeGreaterThan(css.indexOf('.btn.primary {'));
    expect(css.indexOf(disabledPrimary)).toBeGreaterThan(css.indexOf('.btn:disabled {'));
    const rule = ruleOf(disabledPrimary);
    expect(rule).toMatch(/opacity:\s*1/);
    expect(rule).toContain('color: var(--srf-text-disabled);');
    expect(rule).toContain('background: var(--srf-panel);');
    expect(rule).toContain('border-color: var(--srf-border-strong);');
    expect(rule).not.toContain('--srf-accent');
    expect(ruleOf('.btn:disabled {')).toMatch(/cursor:\s*not-allowed/);
  });
});
