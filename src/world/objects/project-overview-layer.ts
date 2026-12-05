import Phaser from 'phaser';

import type { Bounds } from '../../core/types';
import type { ProjectOverviewItem } from '../bridge/bus-adapter';
import {
  layoutProjectOverview,
  type ProjectOverviewLayout,
} from '../camera/project-overview-layout';
import { VISUAL_PALETTE, WORLD_PALETTE } from '../theme';

import { NAMETAG_STYLE } from './unit-presence';

const PROJECT_OVERVIEW_DEPTH = 500;

export function canEnterProject(item: ProjectOverviewItem): boolean {
  return !item.archived && !item.directoryMissing;
}

function known(value: boolean | null, yes: string, no: string): string {
  return value === null ? '未知' : value ? yes : no;
}

export function projectOverviewStatusLines(item: ProjectOverviewItem): readonly [string, string] {
  const current = item.current ? '当前 · ' : '';
  const activity = `${current}活跃 ${known(item.active, '是', '否')} · 在办 ${item.activeTaskCount ?? '未知'} · 异常 ${known(item.hasAnomaly, '有', '无')}`;
  const access = item.archived
    ? '已归档 · 不可进入'
    : item.directoryMissing
      ? '不可进入'
      : '点击进入';
  return [activity, `目录 ${item.directoryMissing ? '丢失' : '正常'} · ${access}`];
}

export class ProjectOverviewLayer {
  private readonly scene: Phaser.Scene;
  private readonly bounds: Bounds;
  private objects: Array<Phaser.GameObjects.Container | Phaser.GameObjects.Text> = [];
  private layouts: readonly ProjectOverviewLayout<ProjectOverviewItem>[] = [];
  private emptyText: Phaser.GameObjects.Text | null = null;
  private shown = true;
  private destroyed = false;

  constructor(scene: Phaser.Scene, bounds: Bounds) {
    this.scene = scene;
    this.bounds = bounds;
  }

  get visible(): boolean {
    return this.shown;
  }

  get markerCount(): number {
    return this.layouts.length;
  }

  get empty(): boolean {
    return this.emptyText !== null;
  }

  sync(items: readonly ProjectOverviewItem[] | null): void {
    if (this.destroyed) return;
    this.clearObjects();
    if (items === null) return;
    this.layouts = layoutProjectOverview(items, this.bounds);
    if (this.layouts.length === 0) {
      this.emptyText = this.scene.add.text(
        this.bounds.x + this.bounds.width / 2,
        this.bounds.y + this.bounds.height / 2,
        '暂无项目',
        {
          fontFamily: NAMETAG_STYLE.fontFamily,
          fontSize: `${NAMETAG_STYLE.nameFontSize * 4}px`,
          color: NAMETAG_STYLE.lvColor,
        },
      ).setOrigin(0.5).setDepth(PROJECT_OVERVIEW_DEPTH);
      this.objects.push(this.emptyText);
    } else {
      for (const layout of this.layouts) this.createMarker(layout);
    }
    this.applyVisibility();
  }

  setVisible(visible: boolean): void {
    if (this.destroyed || this.shown === visible) return;
    this.shown = visible;
    this.applyVisibility();
  }

  hitTest(x: number, y: number): ProjectOverviewItem | null {
    if (!this.shown || this.destroyed) return null;
    const hit = this.layouts.find((layout) =>
      x >= layout.x && x <= layout.x + layout.width
      && y >= layout.y && y <= layout.y + layout.height
    );
    return hit?.item ?? null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearObjects();
  }

  private createMarker(layout: ProjectOverviewLayout<ProjectOverviewItem>): void {
    const { item, scale } = layout;
    const borderColor = item.directoryMissing
      ? WORLD_PALETTE.danger
      : item.current
        ? WORLD_PALETTE.unit
        : item.archived
          ? WORLD_PALETTE.grid
          : WORLD_PALETTE.accent;
    const background = this.scene.add.graphics();
    background.fillStyle(WORLD_PALETTE.background, 0.94);
    background.fillRoundedRect(0, 0, layout.width, layout.height, 12 * scale);
    background.lineStyle(Math.max(1, (item.current ? 6 : 2) * scale), borderColor, 1);
    background.strokeRoundedRect(0, 0, layout.width, layout.height, 12 * scale);

    const titleColor = item.directoryMissing
      ? VISUAL_PALETTE.danger
      : item.archived
        ? NAMETAG_STYLE.lvColor
        : item.current
          ? VISUAL_PALETTE.unit
          : NAMETAG_STYLE.nameColor;
    const title = this.scene.add.text(24 * scale, 18 * scale, layout.displayName, {
      fontFamily: NAMETAG_STYLE.fontFamily,
      fontSize: `${NAMETAG_STYLE.nameFontSize * 4 * scale}px`,
      color: titleColor,
    });
    const lines = projectOverviewStatusLines(item);
    const activity = this.scene.add.text(24 * scale, 92 * scale, lines[0], {
      fontFamily: NAMETAG_STYLE.fontFamily,
      fontSize: `${NAMETAG_STYLE.nameFontSize * 2.25 * scale}px`,
      color: item.hasAnomaly === true ? VISUAL_PALETTE.danger : NAMETAG_STYLE.nameColor,
    });
    const access = this.scene.add.text(24 * scale, 140 * scale, lines[1], {
      fontFamily: NAMETAG_STYLE.fontFamily,
      fontSize: `${NAMETAG_STYLE.nameFontSize * 2.25 * scale}px`,
      color: item.archived || item.directoryMissing ? VISUAL_PALETTE.danger : VISUAL_PALETTE.accent,
    });
    const container = this.scene.add.container(layout.x, layout.y, [background, title, activity, access])
      .setDepth(PROJECT_OVERVIEW_DEPTH);
    this.objects.push(container);
  }

  private applyVisibility(): void {
    for (const object of this.objects) object.setVisible(this.shown);
  }

  private clearObjects(): void {
    for (const object of this.objects) object.destroy();
    this.objects = [];
    this.layouts = [];
    this.emptyText = null;
  }
}
