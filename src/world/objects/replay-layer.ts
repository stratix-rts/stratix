/**
 * 文件职责：**当日回放的战场表现层**（task_082 / DEMO-PLAN.md §9）—— 把回放相位画成
 *   战场上的「回放化身」：开工 = 呼吸圆环 / 干活 = 旋转缺口弧 / 完成 = 绿 ✓ / 出错 = 红 !，
 *   头顶一行短句（角色干了什么）。
 * 输入：ReplayAvatar（objects/replay-board 的裁决结果）+ 化身落位（世界坐标）。
 * 输出：每个角色一个 Container（Graphics + Text）+ **全场一个**动画定时器。
 * 禁止事项：
 *   1. 持有相位真相 —— 裁决在 ReplayBoard，本层只画结果（同 task-fx-layer 的纪律）；
 *   2. import hud / app —— 铁律：world 只认识 core/types；
 *   3. 每个化身各开一个定时器 —— 全场一个 tick（perf 硬约束，同 unit-layer 的走路动画）；
 *   4. 场景 shutdown 后继续操作显示对象 —— destroyed 置位后一律早退；
 *   5. 引入图片 / 字体资产 —— 全部用 Graphics 画（零资产）。
 *
 * @since v3.3（task_082）。
 * @since task_210_04（M1④）：动画预算收口 ——
 *   ① 定时器**懒启**：没有化身不空转（原来构造即开表 ⇒ 全场永远 30fps 白跑）；
 *   ② 暂停冻结：pause 时停表（定格），resume 时从同一画面继续（时钟不跳变）；
 *   ③ reduced-motion 降级：静态可读，不跑动画时钟；
 *   ④ 析构幂等：destroy 之后再 upsert 不复活任何东西。
 */

import Phaser from 'phaser';

import type { Point } from '../../core/types';
import { readReducedMotion } from '../motion';
import { WORLD_PALETTE } from '../theme';

import type { ReplayAvatar, ReplayPhase } from './replay-board';

/** 回放化身的渲染深度（单位 0 / 建筑 -2 / 任务浮标 5 —— 回放化身夹在中间）。 */
export const REPLAY_AVATAR_DEPTH = 4;

/** 单个化身标记的半径（px）。 */
const MARKER_RADIUS = 16;
/** 短句行最大字数（太长会把战场糊住）。 */
const MAX_LABEL_CHARS = 18;
/** 全场动画 tick 间隔（ms）—— 30fps 足够（旋转弧与呼吸环都不需要更细）。 */
const TICK_MS = 33;

interface ReplayNode {
  readonly container: Phaser.GameObjects.Container;
  readonly graphic: Phaser.GameObjects.Graphics;
  readonly label: Phaser.GameObjects.Text;
  phase: ReplayPhase;
  /** 每个化身的动画相位（避免所有环同步呼吸 —— 看着假）。 */
  readonly offset: number;
}

/**
 * 回放化身的 Phaser 显示层。
 */
export class ReplayLayer {
  private readonly nodes = new Map<string, ReplayNode>();
  private readonly scene: Phaser.Scene;
  private timer: Phaser.Time.TimerEvent | null = null;
  private destroyed = false;
  /**
   * 表现时钟（ms）—— 只在「有化身且未暂停」时推进。
   * why 不用 scene.time.now 直接算相位：暂停要**定格**（恢复后从同一画面继续），
   *   直接用墙上时间会在恢复瞬间跳一下（看着像卡顿）。
   */
  private clock = 0;
  /** 上一帧的时钟读数（算增量用；暂停/恢复后重置，避免时钟跳变）。 */
  private lastTickAt: number | null = null;
  /** 是否冻结（@since task_210_04）：暂停拍把化身动画定格。 */
  private paused = false;
  /** reduced-motion（@since task_210_04）：降级成静态可读（不跑动画时钟）。 */
  private readonly reducedMotion: boolean;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.reducedMotion = readReducedMotion(scene.registry);
  }

  /** 全场至多一个动画定时器（perf：不按化身数开表；无化身 / 暂停 / 降级时不开）。 */
  private ensureTimer(): void {
    if (this.timer || this.destroyed || this.paused || this.reducedMotion) return;
    if (this.nodes.size === 0) return;
    this.timer = this.scene.time.addEvent({
      delay: TICK_MS,
      loop: true,
      callback: () => this.tick(),
    });
  }

  /** 收掉动画定时器（无化身 / 暂停 / 析构时 —— 不留空转的表）。 */
  private stopTimer(): void {
    if (!this.timer) return;
    this.timer.remove(false);
    this.timer = null;
    this.lastTickAt = null;
  }

  /**
   * 落一个化身（同一角色重复落 = 换相位 + 换位置，不新建节点）。
   */
  upsert(avatar: ReplayAvatar, position: Point): void {
    if (this.destroyed) return;
    let node = this.nodes.get(avatar.characterId);
    if (!node) {
      const graphic = this.scene.add.graphics();
      const label = this.scene.add.text(0, -MARKER_RADIUS - 14, '', {
        fontFamily: 'monospace',
        fontSize: '12px',
        color: '#d7deea',
        align: 'center',
      });
      label.setOrigin(0.5, 1);
      const container = this.scene.add.container(position.x, position.y, [graphic, label]);
      container.setDepth(REPLAY_AVATAR_DEPTH);
      node = {
        container,
        graphic,
        label,
        phase: avatar.phase,
        offset: (avatar.slotIndex % 7) * 0.9,
      };
      this.nodes.set(avatar.characterId, node);
    } else {
      node.phase = avatar.phase;
    }
    node.container.setPosition(position.x, position.y);
    node.label.setText(truncateLabel(avatar.label));
    this.draw(node, this.clock);
    // 第一个化身进场才开表（没有化身时不空转 —— perf 硬约束）。
    this.ensureTimer();
  }

  /** 收掉某个化身（单位离场 / 清场）。 */
  remove(characterId: string): void {
    const node = this.nodes.get(characterId);
    if (!node) return;
    node.container.destroy();
    this.nodes.delete(characterId);
    if (this.nodes.size === 0) this.stopTimer();
  }

  /** 清场（拖动回放的 reset 拍用）。 */
  clear(): void {
    for (const node of this.nodes.values()) node.container.destroy();
    this.nodes.clear();
    this.stopTimer();
  }

  /**
   * 冻结 / 解冻化身动画（@since task_210_04，M1④）。
   * why 暂停要冻结表现时钟：面板写着「已暂停」而战场里的化身还在呼吸 = 两份真相。
   * why 靠「停表」而不是「不改相位」：定格 = 呼吸环 / 旋转弧停在原处，恢复后从原处继续。
   * why 暂停不销毁表：Phaser 的 TimerEvent 有 paused 位 —— 同一张表按住即可，
   *   恢复时**不新建第二张表**（重复建表 = 两份动画时钟 = 化身跳帧）。
   */
  setPaused(paused: boolean): void {
    if (this.destroyed || this.paused === paused) return;
    this.paused = paused;
    if (this.timer) this.timer.paused = paused;
    if (paused) return;
    this.lastTickAt = null;
    this.ensureTimer();
  }

  /** 当前是否在跑动画时钟（观察口：测试与 perf 巡检用）。 */
  get animating(): boolean {
    return this.timer !== null && !this.paused;
  }

  /** 当前在场化身数（观察口）。 */
  get avatarCount(): number {
    return this.nodes.size;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopTimer();
    this.clear();
  }

  /** 动画推进（呼吸 / 旋转）。 */
  private tick(): void {
    if (this.destroyed) return;
    const now = this.scene.time.now;
    if (this.lastTickAt !== null) this.clock += Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;
    for (const node of this.nodes.values()) this.draw(node, this.clock);
  }

  /**
   * 画一个化身（相位 → 形状）。
   * why 形状各不相同：回放里观众要一眼分出"开工了 / 在干活 / 干完了 / 卡住了"——
   * 光靠颜色不够（色弱观众 / 投影偏色），形状是第二重编码。
   */
  private draw(node: ReplayNode, nowMs: number): void {
    const graphic = node.graphic;
    graphic.clear();
    const phase = node.phase;

    if (phase === 'done') {
      // 完成：绿底衬圆 + ✓（驻留 —— 成就陈列）。
      graphic.fillStyle(WORLD_PALETTE.success, 0.18);
      graphic.fillCircle(0, 0, MARKER_RADIUS);
      graphic.lineStyle(2, WORLD_PALETTE.success, 1);
      graphic.strokeCircle(0, 0, MARKER_RADIUS);
      graphic.lineBetween(-6, 0, -1.5, 5);
      graphic.lineBetween(-1.5, 5, 7, -6);
      return;
    }

    if (phase === 'error') {
      // 出错：红底衬圆 + !（驻留 —— 卡住的事要一直看得见）。
      graphic.fillStyle(WORLD_PALETTE.danger, 0.18);
      graphic.fillCircle(0, 0, MARKER_RADIUS);
      graphic.lineStyle(2, WORLD_PALETTE.danger, 1);
      graphic.strokeCircle(0, 0, MARKER_RADIUS);
      graphic.lineBetween(0, -7, 0, 2);
      graphic.fillStyle(WORLD_PALETTE.danger, 1);
      graphic.fillCircle(0, 7, 1.8);
      return;
    }

    if (phase === 'spawn') {
      // 开工：呼吸圆环（半径与透明度随时间起伏）。
      const wave = (Math.sin(nowMs / 320 + node.offset) + 1) / 2;
      const radius = MARKER_RADIUS * (0.7 + wave * 0.25);
      graphic.lineStyle(2, WORLD_PALETTE.unit, 0.85);
      graphic.strokeCircle(0, 0, radius);
      graphic.fillStyle(WORLD_PALETTE.unit, 0.12 + wave * 0.1);
      graphic.fillCircle(0, 0, radius * 0.5);
      return;
    }

    // 干活：旋转缺口弧（进度感 —— 一眼看出"正在推进"）。
    const start = (nowMs / 260 + node.offset) % (Math.PI * 2);
    graphic.lineStyle(3, WORLD_PALETTE.progress, 0.95);
    graphic.beginPath();
    graphic.arc(0, 0, MARKER_RADIUS, start, start + Math.PI * 1.35, false);
    graphic.strokePath();
    graphic.lineStyle(1, WORLD_PALETTE.progress, 0.35);
    graphic.strokeCircle(0, 0, MARKER_RADIUS);
  }
}

/** 短句截断（战场上的字太长会糊住单位）。 */
function truncateLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length <= MAX_LABEL_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_LABEL_CHARS - 1)}…`;
}
