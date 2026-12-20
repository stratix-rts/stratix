/**
 * 角色经验差分与 pulse 事件钩子。
 *
 * 观测器只跟踪相邻渲染的成长值及一个可清理定时器，不接触 core 或业务命令。
 */
import type { CharacterCardModel } from './character-catalog';

/** 经验增长 DOM 事件名（world 侧像素动画将来订阅它）。 */
export const EXP_GAINED_EVENT = 'character-exp-gained';

/** 经验条高亮持续时长（ms）。到期自动摘 .pulse 类，一个定时器即可。 */
export const EXP_PULSE_MS = 600;

/** 经验增长钩子的载荷。gained / levelUps 为 HUD 侧相邻快照的观测值。 */
export interface ExpGainedDetail {
  readonly characterId: string;
  readonly gained: number;
  readonly levelUps: number;
}

/** 每个角色屏实例持有一个观测器；卸载时 reset 同时清观测表与定时器。 */
export class CharacterExperienceObserver {
  private lastGrowth = new Map<string, { readonly experience: number; readonly level: number }>();
  private pulseTimer: ReturnType<typeof setTimeout> | null = null;

  /** 新角色没有上一帧数据，不算增长；观测表按当前卡片整体重建，长度有界。 */
  diff(cards: readonly CharacterCardModel[]): ExpGainedDetail[] {
    const gains: ExpGainedDetail[] = [];
    for (const card of cards) {
      const before = this.lastGrowth.get(card.id);
      if (before && card.growth.experience > before.experience) {
        gains.push({
          characterId: card.id,
          gained: card.growth.experience - before.experience,
          levelUps: card.growth.level - before.level,
        });
      }
    }
    this.lastGrowth = new Map(
      cards.map((card) => [card.id, { experience: card.growth.experience, level: card.growth.level }] as const)
    );
    return gains;
  }

  /** 打高亮并派发 composed DOM 事件；重复增长会重置同一个清理定时器。 */
  applyPulse(host: HTMLElement, gains: readonly ExpGainedDetail[]): void {
    if (gains.length === 0) return;
    const root = host.shadowRoot;
    if (!root) return;

    // 不用 CSS.escape 拼接外部角色 id，避免 jsdom/浏览器选择器实现差异。
    const bars = new Map<string, Element>();
    root.querySelectorAll('[data-role="card"]').forEach((card) => {
      const bar = card.querySelector('[data-role="exp-bar"]');
      const id = card.getAttribute('data-character-id');
      if (bar && id !== null) bars.set(id, bar);
    });

    for (const gain of gains) {
      const bar = bars.get(gain.characterId);
      if (bar) bar.setAttribute('data-pulse', 'true');
      host.dispatchEvent(
        new CustomEvent<ExpGainedDetail>(EXP_GAINED_EVENT, {
          bubbles: true,
          composed: true,
          detail: gain,
        })
      );
    }

    this.clearPulseTimer();
    this.pulseTimer = setTimeout(() => {
      root.querySelectorAll('[data-role="exp-bar"]').forEach((bar) => bar.setAttribute('data-pulse', 'false'));
      this.pulseTimer = null;
    }, EXP_PULSE_MS);
  }

  reset(): void {
    this.clearPulseTimer();
    this.lastGrowth.clear();
  }

  private clearPulseTimer(): void {
    if (this.pulseTimer === null) return;
    clearTimeout(this.pulseTimer);
    this.pulseTimer = null;
  }
}
