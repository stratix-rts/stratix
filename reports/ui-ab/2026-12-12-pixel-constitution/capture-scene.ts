/**
 * 文件职责：像素宪法 A/B 证据页的**场景** —— 一屏摆开
 *   ① 六相位各一个角色（同一张脸，只差相位 ⇒ 差异只来自相位表现）；
 *   ② 六相位各一栋建筑（同一批任务派生的工地）；
 *   ③ 一对「静止 / 移动」单位（用来比对帧序：静止该不该播走路帧）。
 *
 * why 全部走**生产渲染层**（UnitLayer / BuildingLayer / MapBoard / 单位形象源）：
 *   证据要能证明「渲染层真的这么画」，不是「另写一套画一遍」。
 *
 * why 六个相位用同一个角色 id（同一张脸）：相位之间的差异必须只来自相位本身 ——
 *   换脸会把「这张脸恰好有 emote 动作」的干扰混进来。
 *
 * 禁止事项：
 *   1. 被生产入口 import —— 本目录只配 capture.html；
 *   2. 自己实现相位 → 表现的映射 —— 相位规格全在 world/appearance/phase-animation.ts；
 *   3. 自己画角色 / 建筑 —— 那是 UnitLayer / BuildingLayer 的活。
 */

import Phaser from 'phaser';

import type { CharacterTask, MissionView, UnitView } from '../../../src/core/types';
import { resolveCharacterLook } from '../../../src/world/appearance/character-look';
import { BuildingLayer } from '../../../src/world/objects/building-layer';
import { MapBoard } from '../../../src/world/objects/task-building';
import { UnitLayer } from '../../../src/world/objects/unit-layer';
import { UnitRegistry } from '../../../src/world/objects/unit-registry';

import { getCaptureEnv } from './capture-env';

/** 场景 key（dev-only，不与生产场景重名）。 */
export const CAPTURE_SCENE_KEY = 'pixel-constitution-ab';

/** 六相位（= core TaskStatus 的六个取值）。 */
export const CAPTURE_PHASES = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
] as const;

/** 角色 id（六个相位单位 + 一对行军单位共用同一张脸）。 */
const CHARACTER_ID = 'cap_ab';

/** 单位行（世界坐标）。 */
const UNIT_ROW_Y = 470;
/** 行军对（世界坐标）。 */
const MARCH_Y = 620;
const MARCH_X = 240;
const MARCH_STEP = 70;

/** 证据页暴露给自动化脚本的口。 */
export interface CaptureApi {
  /** 六个相位单位（id + 相位）。 */
  readonly phases: readonly { readonly id: string; readonly phase: string }[];
  /** 某个单位当前贴的帧名（null = 还没贴上精灵 / 没有精灵）。 */
  frameOf(unitId: string): string | null;
  /** 落一个相位。 */
  setPhase(unitId: string, phase: string): void;
  /** 相机取景：'units' | 'buildings' | 'march'。 */
  focus(kind: string): void;
  /** 让「移动」那个单位持续走（每 400ms 挪一步）。 */
  startMarch(): void;
  /** 停止行军。 */
  stopMarch(): void;
  /** 全场快照（每个单位的 id / 当前帧名）。 */
  snapshot(): readonly { readonly id: string; readonly frame: string | null }[];
  /** 每个单位的世界坐标（落位取证）。 */
  positions(): readonly { readonly id: string; readonly x: number; readonly y: number }[];
  /** 每个单位**显示容器**的坐标（入场走位结束后才等于真相坐标）。 */
  containers(): readonly { readonly id: string; readonly x: number; readonly y: number }[];
}

export class CaptureScene extends Phaser.Scene {
  private readonly units = new UnitRegistry();
  private unitLayer!: UnitLayer;
  private buildingLayer!: BuildingLayer;
  private marchTimer: Phaser.Time.TimerEvent | null = null;
  private marchX = MARCH_X;
  private marchStep = 0;

  constructor() {
    super(CAPTURE_SCENE_KEY);
  }

  create(): void {
    const env = getCaptureEnv();
    this.cameras.main.setBackgroundColor('#0f131b');
    this.unitLayer = new UnitLayer(this, this.units, env.spriteSource);
    this.buildingLayer = new BuildingLayer(this);

    // 同一张脸（按角色 id 播种的确定性随机长相 —— 生产裁决函数）。
    const appearance = resolveCharacterLook({ id: CHARACTER_ID }, { registry: env.registry });

    const views: UnitView[] = [];
    CAPTURE_PHASES.forEach((phase, index) => {
      views.push({
        id: `phase_${phase}`,
        name: phase,
        status: 'idle',
        missionId: `mission_${phase}`,
        power: 50,
        characterId: CHARACTER_ID,
        appearance,
      });
      void index;
    });
    views.push({
      id: 'march_static',
      name: '静止',
      status: 'idle',
      missionId: null,
      power: 50,
      characterId: CHARACTER_ID,
      appearance,
    });
    views.push({
      id: 'march_moving',
      name: '移动',
      status: 'busy',
      missionId: null,
      power: 50,
      characterId: CHARACTER_ID,
      appearance,
    });

    this.units.sync(views);

    // 落位：相位单位一排，行军对在下。
    const phaseObjects = this.units.list();
    CAPTURE_PHASES.forEach((phase, index) => {
      const object = this.units.get(`phase_${phase}`);
      object?.setPosition(120 + index * 200, UNIT_ROW_Y);
    });
    this.units.get('march_static')?.setPosition(MARCH_X, MARCH_Y);
    this.units.get('march_moving')?.setPosition(MARCH_X + 320, MARCH_Y);

    this.unitLayer.sync();

    // 相位落板（生产 API）。
    CAPTURE_PHASES.forEach((phase) => {
      this.unitLayer.setTaskPhase(`phase_${phase}`, phase);
    });

    this.syncBuildings();
    this.focus('units');
  }

  /**
   * 六相位各一栋建筑（走生产对账：MapBoard → BuildingLayer）。
   *
   * why 走 MapBoard 而不是手搓 MapBuilding：建筑态 / 失败标记 / 窗光四态
   *   都是 core 任务状态派生的，手搓就等于在证据里复制一份业务规则。
   */
  private syncBuildings(): void {
    const missions: MissionView[] = CAPTURE_PHASES.map((phase) => ({
      id: `mission_${phase}`,
      title: phase,
      phase: 'running',
      unitIds: [],
      createdAt: 0,
    }));
    const tasks: CharacterTask[] = CAPTURE_PHASES.map((phase) => ({
      id: `task_${phase}`,
      characterId: CHARACTER_ID,
      prompt: `phase ${phase}`,
      status: phase,
      createdAt: 0,
      startedAt: phase === 'queued' ? null : 0,
      endedAt:
        phase === 'completed' || phase === 'failed' || phase === 'cancelled' ? 1 : null,
      output: '',
      missionId: `mission_${phase}`,
    }));
    const board = new MapBoard({ bounds: { x: 0, y: 0, width: 1280, height: 320 } });
    this.buildingLayer.sync(board.sync(missions, tasks));
  }

  /** 相机取景：'units' | 'buildings' | 'march' | 'unit:<id>'。 */
  focus(kind: string): void {
    const camera = this.cameras.main;
    if (kind.startsWith('unit:')) {
      const object = this.units.get(kind.slice('unit:'.length));
      if (!object) return;
      camera.setZoom(2);
      camera.centerOn(object.x, object.y);
      this.unitLayer.setCameraZoom(2);
      return;
    }
    if (kind === 'buildings') {
      camera.setZoom(2);
      camera.centerOn(640, 160);
      this.unitLayer.setCameraZoom(2);
      return;
    }
    if (kind === 'march') {
      camera.setZoom(2);
      camera.centerOn(MARCH_X + 160, MARCH_Y);
      this.unitLayer.setCameraZoom(2);
      return;
    }
    camera.setZoom(1);
    camera.centerOn(640, UNIT_ROW_Y);
    this.unitLayer.setCameraZoom(1);
  }

  /** 让「移动」单位持续走（反复改位置 ⇒ 移动 tween 一直活着 ⇒ 一直播走路帧）。 */
  startMarch(): void {
    if (this.marchTimer) return;
    this.marchTimer = this.time.addEvent({
      delay: 400,
      loop: true,
      callback: () => {
        this.marchStep = (this.marchStep + 1) % 4;
        this.marchX += MARCH_STEP;
        // 走两步就折返（免得走出画面）。
        if (this.marchX > MARCH_X + 320) this.marchX = MARCH_X;
        this.unitLayer.applyUnitPosition('march_moving', this.marchX, MARCH_Y);
      },
    });
  }

  /** 停止行军。 */
  stopMarch(): void {
    if (!this.marchTimer) return;
    this.marchTimer.remove(false);
    this.marchTimer = null;
  }

  /**
   * 某个单位当前贴的帧名。
   *
   * how 找得到：单位容器的名字是 'unit:<id>'（生产侧写的），
   *   精灵是容器 → rig → sprite 的后代 —— 顺着树找带 frame 的 sprite 即可。
   *   （不走生产私有字段：证据页只读公开的显示对象树。）
   */
  frameOf(unitId: string): string | null {
    const container = this.children.getByName(`unit:${unitId}`) as Phaser.GameObjects.Container | null;
    if (!container) return null;
    const sprite = findSprite(container);
    return sprite?.frame?.name ?? null;
  }

  /** 落相位。 */
  setPhase(unitId: string, phase: string): void {
    this.unitLayer.setTaskPhase(unitId, phase as never);
  }

  /** 全场快照。 */
  snapshot(): readonly { readonly id: string; readonly frame: string | null }[] {
    return this.units.list().map((object) => ({ id: object.id, frame: this.frameOf(object.id) }));
  }

  /** 每个单位的世界坐标（落位取证）。 */
  positions(): readonly { readonly id: string; readonly x: number; readonly y: number }[] {
    return this.units.list().map((object) => ({ id: object.id, x: object.x, y: object.y }));
  }

  /**
   * 每个单位**显示容器**的坐标。
   *
   * why 单独取：单位有 800ms 的入场走位（从战场外沿走进格位），
   *   走位期间容器坐标 ≠ 真相坐标 —— 截图前要等它走完（否则拍到的是半路）。
   */
  containers(): readonly { readonly id: string; readonly x: number; readonly y: number }[] {
    return this.units.list().map((object) => {
      const container = this.children.getByName(`unit:${object.id}`) as
        | Phaser.GameObjects.Container
        | null;
      return { id: object.id, x: container?.x ?? -1, y: container?.y ?? -1 };
    });
  }

  /** 相位单位清单。 */
  phaseList(): readonly { readonly id: string; readonly phase: string }[] {
    return CAPTURE_PHASES.map((phase) => ({ id: `phase_${phase}`, phase }));
  }
}

/** 顺着显示对象树找第一个精灵（带 frame 的）。 */
function findSprite(node: Phaser.GameObjects.GameObject): Phaser.GameObjects.Sprite | null {
  const sprite = node as Phaser.GameObjects.Sprite;
  if (sprite.frame !== undefined) return sprite;
  const container = node as Phaser.GameObjects.Container;
  if (!Array.isArray(container.list)) return null;
  for (const child of container.list) {
    const found = findSprite(child as Phaser.GameObjects.GameObject);
    if (found) return found;
  }
  return null;
}
