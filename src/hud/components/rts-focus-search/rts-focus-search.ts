import type { WorldState } from '../../../core/types';
import { escapeHtml } from '../../widgets/strat-button';
import { resolveTaskTitleFull } from '../marquee/marquee-catalog';

export interface RtsFocusSearchProject {
  readonly instanceId: string;
  readonly projectName: string;
  readonly current: boolean;
  readonly archived: boolean;
  readonly active: boolean | null;
  readonly activeTaskCount: number | null;
  readonly hasAnomaly: boolean | null;
  readonly directoryMissing: boolean;
}

export type RtsFocusSearchTarget =
  | { readonly kind: 'project'; readonly instanceId: string }
  | { readonly kind: 'unit'; readonly instanceId: string; readonly unitId: string }
  | {
      readonly kind: 'task';
      readonly instanceId: string;
      readonly taskId: string;
      readonly characterId?: string;
    };

export interface RtsFocusSearchResult {
  readonly id: string;
  readonly target: RtsFocusSearchTarget;
  readonly label: string;
  readonly meta: string;
  readonly disabled: boolean;
}

export interface RtsFocusSearchOptions {
  readonly host: HTMLElement;
  readonly getState: () => WorldState | null;
  readonly subscribeState: (handler: (state: WorldState) => void) => () => void;
  readonly projectOverview: (state: WorldState) => readonly RtsFocusSearchProject[];
  readonly onNavigate: (target: RtsFocusSearchTarget) => void | Promise<void>;
  readonly onCancelNavigate?: () => void;
}

export interface RtsFocusSearchHandle {
  close(): boolean;
  unmount(): void;
}

const TASK_STATUS_LABELS: Readonly<Record<string, string>> = {
  queued: '待完成',
  running: '进行中',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '异常阻断',
  cancelled: '已取消',
};

function known(value: boolean | null, yes: string, no: string): string {
  return value === null ? '未知' : value ? yes : no;
}

function projectMeta(project: RtsFocusSearchProject): string {
  const current = project.current ? '当前项目实例 · ' : '';
  const activity = `活跃 ${known(project.active, '是', '否')} · 在办 ${project.activeTaskCount ?? '未知'} · 异常 ${known(project.hasAnomaly, '有', '无')}`;
  const access = project.archived
    ? '已归档 · 不可进入'
    : project.directoryMissing
      ? '目录丢失 · 不可进入'
      : '目录正常 · 可进入';
  return `${current}${activity} · ${access}`;
}

export function rtsFocusSearchResults(
  state: WorldState,
  projects: readonly RtsFocusSearchProject[],
): RtsFocusSearchResult[] {
  const projectNames = new Map(projects.map((project) => [project.instanceId, project.projectName]));
  const projectResults: RtsFocusSearchResult[] = projects.map((project) => ({
    id: `project:${project.instanceId}`,
    target: { kind: 'project', instanceId: project.instanceId },
    label: project.projectName,
    meta: projectMeta(project),
    disabled: project.archived || project.directoryMissing,
  }));
  const unitResults: RtsFocusSearchResult[] = state.units.flatMap((unit) => {
    if (!unit.instanceId) return [];
    const character = state.characters.find((item) => item.id === unit.characterId);
    const role = character
      ? `角色 ${character.name}${character.agentKind ? ` · ${character.agentKind}` : ''}`
      : '未关联角色';
    return [{
      id: `unit:${unit.instanceId}:${unit.id}`,
      target: {
        kind: 'unit',
        instanceId: unit.instanceId,
        unitId: unit.id,
      },
      label: unit.name,
      meta: `${projectNames.get(unit.instanceId) ?? unit.instanceId} · ${role} · ${unit.status}${unit.online === false ? ' · 离线' : ''}`,
      disabled: false,
    }];
  });
  const taskResults: RtsFocusSearchResult[] = (state.tasks ?? []).flatMap((task) => {
    if (!task.instanceId) return [];
    return [{
      id: `task:${task.instanceId}:${task.id}`,
      target: {
        kind: 'task',
        instanceId: task.instanceId,
        taskId: task.id,
        ...(task.characterId ? { characterId: task.characterId } : {}),
      },
      label: resolveTaskTitleFull(task, state.missions) || task.id,
      meta: `${projectNames.get(task.instanceId) ?? task.instanceId} · ${TASK_STATUS_LABELS[task.status] ?? task.status}`,
      disabled: false,
    }];
  });
  return [...projectResults, ...unitResults, ...taskResults];
}

export function filterRtsFocusSearchResults(
  results: readonly RtsFocusSearchResult[],
  query: string,
): RtsFocusSearchResult[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return results.filter((result) => result.target.kind === 'project');
  return results.filter((result) => {
    const kind = result.target.kind === 'project' ? '项目' : result.target.kind === 'unit' ? 'agent 角色' : '任务';
    return `${result.label} ${result.meta} ${kind}`.toLocaleLowerCase().includes(normalized);
  });
}

export function renderRtsFocusSearch(): string {
  return `
    <div class="hud-focus-search" data-role="focus-search">
      <input class="hud-focus-search-input" data-role="focus-search-input" type="search"
        placeholder="搜索项目 / Agent / 任务" aria-label="搜索项目 / Agent / 任务"
        aria-autocomplete="list" aria-haspopup="listbox" aria-controls="rts-focus-search-listbox"
        aria-expanded="false" autocomplete="off" spellcheck="false">
      <div class="hud-focus-search-popover" data-role="focus-search-popover" hidden>
        <div class="hud-focus-search-hint" data-role="focus-search-hint">输入以搜索 Agent 和任务 · ↑/↓ 选择 · Enter 聚焦 · Esc 关闭</div>
        <div class="hud-focus-search-results" id="rts-focus-search-listbox" data-role="focus-search-results" role="listbox" aria-label="统一焦点搜索结果"></div>
        <div class="hud-focus-search-status" data-role="focus-search-status" role="status" aria-live="polite" hidden></div>
      </div>
    </div>`;
}

export function mountRtsFocusSearch(options: RtsFocusSearchOptions): RtsFocusSearchHandle {
  const input = options.host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]');
  const popover = options.host.querySelector<HTMLElement>('[data-role="focus-search-popover"]');
  const list = options.host.querySelector<HTMLElement>('[data-role="focus-search-results"]');
  const status = options.host.querySelector<HTMLElement>('[data-role="focus-search-status"]');
  if (!input || !popover || !list || !status) throw new Error('rts-focus-search: 布局不完整');

  let open = false;
  let activeIndex = -1;
  let visibleResults: RtsFocusSearchResult[] = [];
  let navigationSequence = 0;
  let navigating = false;
  let unmounted = false;

  const setStatus = (message: string, tone: 'pending' | 'error' = 'pending'): void => {
    status.textContent = message;
    status.dataset.tone = tone;
    status.hidden = message.length === 0;
  };

  const enabledIndexes = (): number[] => visibleResults.flatMap((result, index) => result.disabled ? [] : [index]);
  const syncActive = (): void => {
    const optionsEl = Array.from(list.querySelectorAll<HTMLElement>('[data-role="focus-search-option"]'));
    optionsEl.forEach((element, index) => {
      const selected = index === activeIndex;
      element.setAttribute('aria-selected', selected ? 'true' : 'false');
      element.classList.toggle('is-active', selected);
      if (selected) {
        input.setAttribute('aria-activedescendant', element.id);
        element.scrollIntoView?.({ block: 'nearest' });
      }
    });
    if (activeIndex < 0) input.removeAttribute('aria-activedescendant');
  };

  const render = (): void => {
    const state = options.getState();
    const allResults = state ? rtsFocusSearchResults(state, options.projectOverview(state)) : [];
    const previousId = visibleResults[activeIndex]?.id;
    visibleResults = filterRtsFocusSearchResults(allResults, input.value);
    const retained = previousId ? visibleResults.findIndex((result) => result.id === previousId && !result.disabled) : -1;
    activeIndex = retained >= 0 ? retained : enabledIndexes()[0] ?? -1;
    if (visibleResults.length === 0) {
      list.innerHTML = `<div class="hud-focus-search-empty" role="status">${input.value.trim() ? '无匹配结果' : '暂无项目实例'}</div>`;
    } else {
      list.innerHTML = visibleResults.map((result, index) => `
        <div class="hud-focus-search-option${result.disabled ? ' is-disabled' : ''}"
          id="rts-focus-search-option-${index}" data-role="focus-search-option" data-index="${index}"
          role="option" aria-selected="false" aria-disabled="${result.disabled ? 'true' : 'false'}"
          title="${escapeHtml(`${result.label} · ${result.meta}`)}">
          <span class="hud-focus-search-option-kind">${result.target.kind === 'project' ? '项目' : result.target.kind === 'unit' ? 'Agent' : '任务'}</span>
          <span class="hud-focus-search-option-copy">
            <span class="hud-focus-search-option-label" title="${escapeHtml(result.label)}">${escapeHtml(result.label)}</span>
            <span class="hud-focus-search-option-meta">${escapeHtml(result.meta)}</span>
          </span>
        </div>`).join('');
    }
    syncActive();
  };

  const cancelPending = (): void => {
    if (!navigating) return;
    navigating = false;
    navigationSequence += 1;
    options.onCancelNavigate?.();
  };

  const close = (): boolean => {
    if (!open) return false;
    cancelPending();
    open = false;
    popover.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    setStatus('');
    return true;
  };

  const show = (): void => {
    if (unmounted) return;
    if (open) {
      render();
      return;
    }
    open = true;
    popover.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setStatus('');
    render();
  };

  const moveActive = (direction: -1 | 1): void => {
    const enabled = enabledIndexes();
    if (enabled.length === 0) return;
    const position = enabled.indexOf(activeIndex);
    activeIndex = enabled[(position + direction + enabled.length) % enabled.length];
    syncActive();
  };

  const select = (result: RtsFocusSearchResult | undefined): void => {
    if (!result) return;
    if (result.disabled) {
      setStatus(`${result.label} 不可进入`, 'error');
      return;
    }
    cancelPending();
    const selectionId = ++navigationSequence;
    navigating = true;
    setStatus(`正在统一焦点：${result.label}`);
    try {
      Promise.resolve(options.onNavigate(result.target)).then(() => {
        if (unmounted || selectionId !== navigationSequence) return;
        navigating = false;
        close();
      }, (error: unknown) => {
        if (unmounted || selectionId !== navigationSequence) return;
        navigating = false;
        setStatus(error instanceof Error ? error.message : '统一焦点导航失败', 'error');
      });
    } catch (error) {
      if (!unmounted && selectionId === navigationSequence) {
        navigating = false;
        setStatus(error instanceof Error ? error.message : '统一焦点导航失败', 'error');
      }
    }
  };

  const onFocus = (): void => { show(); };
  const onInput = (): void => { show(); };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) show();
      moveActive(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      select(visibleResults[activeIndex]);
    }
  };
  const onListClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const option = target?.closest<HTMLElement>('[data-role="focus-search-option"]');
    if (!option) return;
    select(visibleResults[Number(option.dataset.index)]);
  };
  const onDocumentClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (target && !options.host.contains(target)) close();
  };
  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && close()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  input.addEventListener('focus', onFocus);
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);
  list.addEventListener('click', onListClick);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  const unsubscribe = options.subscribeState(() => { if (open) render(); });

  return {
    close,
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      navigationSequence += 1;
      close();
      unsubscribe();
      input.removeEventListener('focus', onFocus);
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeydown);
      list.removeEventListener('click', onListClick);
      document.removeEventListener('click', onDocumentClick);
      document.removeEventListener('keydown', onDocumentKeydown);
    },
  };
}
