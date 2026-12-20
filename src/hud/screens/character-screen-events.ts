/**
 * 角色屏 Shadow DOM 事件桥接。
 *
 * 事件委托只挂在稳定 chrome 上；具体草稿写入、命令派发与重渲染由组件提供的 handlers 执行。
 */
import type { CharacterEditorTab } from './character-screen-templates';
import { GROWTH_RANK_MODES, type GrowthRankMode } from './growth-catalog';

export interface CharacterScreenEventHandlers {
  readonly backToMain: () => void;
  readonly openChat: () => void;
  readonly requestCreateCharacter: () => void;
  readonly inspectCharacter: (characterId: string) => void;
  readonly closeDetails: () => void;
  readonly switchEditorTab: (tab: CharacterEditorTab) => void;
  readonly setGrowthRankMode: (mode: GrowthRankMode) => void;
  readonly applyPersonaPreset: (presetId: string) => void;
  readonly savePersona: () => void;
  readonly discardPersona: () => void;
  readonly renameCharacter: () => void;
  readonly randomizeAppearance: () => void;
  readonly saveAppearance: () => void;
  /** 能力清单读取失败后的显式重试（@since task_217_03_02）。 */
  readonly retryCapabilities: () => void;
  readonly onChange: (ev: Event) => void;
  readonly onInput: (ev: Event) => void;
}

/** 把原生 click / strat-button-click 统一路由到一个角色屏动作。 */
export function handleCharacterScreenClick(ev: Event, handlers: CharacterScreenEventHandlers): void {
  const target = ev.target as HTMLElement | null;
  if (!target?.closest) return;
  if (target.closest('[data-role="back"]')) {
    handlers.backToMain();
    return;
  }
  if (target.closest('[data-role="chat"]')) {
    handlers.openChat();
    return;
  }
  if (target.closest('[data-role="create-character"], [data-role="create-character-empty"]')) {
    handlers.requestCreateCharacter();
    return;
  }
  const card = target.closest('[data-action="inspect-character"]');
  if (card) {
    handlers.inspectCharacter(card.getAttribute('data-character-id') ?? '');
    return;
  }
  if (target.closest('[data-action="close-details"]')) {
    handlers.closeDetails();
    return;
  }
  const tabButton = target.closest('[data-role="editor-tab"]');
  if (tabButton) {
    const tab = tabButton.getAttribute('data-tab');
    if (tab === 'profile' || tab === 'persona' || tab === 'appearance' || tab === 'growth' || tab === 'capabilities') {
      handlers.switchEditorTab(tab);
    }
    return;
  }
  const rankChip = target.closest('[data-action="growth-rank"]');
  if (rankChip) {
    const mode = rankChip.getAttribute('data-mode');
    if ((GROWTH_RANK_MODES as readonly { readonly id: GrowthRankMode }[]).some((m) => m.id === mode)) {
      handlers.setGrowthRankMode(mode as GrowthRankMode);
    }
    return;
  }
  if (target.closest('[data-action="apply-persona-preset"]')) {
    const chip = target.closest('[data-action="apply-persona-preset"]');
    handlers.applyPersonaPreset(chip?.getAttribute('data-preset-id') ?? '');
    return;
  }
  if (target.closest('[data-action="save-persona"]')) {
    handlers.savePersona();
    return;
  }
  if (target.closest('[data-action="discard-persona"]')) {
    handlers.discardPersona();
    return;
  }
  if (target.closest('[data-action="rename-character"]')) {
    handlers.renameCharacter();
    return;
  }
  if (target.closest('[data-action="randomize-appearance"]')) {
    handlers.randomizeAppearance();
    return;
  }
  if (target.closest('[data-action="save-appearance"]')) handlers.saveAppearance();
  if (target.closest('[data-action="retry-capabilities"]')) handlers.retryCapabilities();
}

/** 绑定一次稳定 ShadowRoot；内容区重渲染不会累积监听器。 */
export function bindCharacterScreenEvents(root: ShadowRoot, handlers: CharacterScreenEventHandlers): void {
  const onClick = (ev: Event): void => handleCharacterScreenClick(ev, handlers);
  root.addEventListener('click', onClick);
  root.addEventListener('strat-button-click', onClick);
  root.addEventListener('change', handlers.onChange);
  root.addEventListener('input', handlers.onInput);
}
