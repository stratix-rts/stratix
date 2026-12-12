import type { WindowLightState } from '../../../core/theme/visual-spec';
import { WORLD_WINDOW_LIGHT_COLORS } from '../../theme';
import {
  BuildingComposer,
  compositionBytes,
  type BuildingComposeSpec,
  type BuildingComposition,
} from '../building-composer';
import {
  BUILDING_LAYER_KEYS,
  BUILDING_MAX_SLOTS,
  variantSpec,
  type BuildingDrawOp,
  type BuildingVisualState,
} from '../building-part-registry';

function makeSpec(over: Partial<BuildingComposeSpec> = {}): BuildingComposeSpec {
  return {
    facilityId: 'facility-1',
    variant: 'tower',
    recipe: 'landmark',
    seed: 0x12345678,
    state: 'complete',
    windowLights: ['progress', 'success', 'danger', 'cancelled'],
    litWindows: 4,
    ownLight: 'success',
    wallColor: 0x39415a,
    roofColor: 0x1e1b2e,
    glassColor: 0x0e1226,
    ...over,
  };
}

describe('BuildingComposer：确定性种子与烘焙缓存', () => {
  test('两个独立合成器用同一 seed 生成逐字节一致的指令流与 48px 像素流', () => {
    const left = new BuildingComposer().compose(makeSpec());
    const right = new BuildingComposer().compose(makeSpec());

    expect(compositionBytes(left)).toEqual(compositionBytes(right));
    expect(rasterize48(left).bytes).toEqual(rasterize48(right).bytes);
  });

  test('换 seed 会改变程序化部件细节；同实例重复合成命中层缓存', () => {
    const composer = new BuildingComposer();
    const first = composer.compose(makeSpec());
    const repeated = composer.compose(makeSpec());
    const changed = composer.compose(makeSpec({ seed: 0x12345679 }));

    for (const layer of BUILDING_LAYER_KEYS) {
      expect(repeated.layers[layer]).toBe(first.layers[layer]);
    }
    expect(compositionBytes(changed)).not.toEqual(compositionBytes(first));
  });

  test('层缓存有上限并淘汰最久未用产物', () => {
    const composer = new BuildingComposer({ maxCacheSize: 1 });
    const first = composer.compose(makeSpec());
    composer.compose(makeSpec({ facilityId: 'facility-2' }));
    const regenerated = composer.compose(makeSpec());

    expect(composer.cacheSize).toBe(1);
    expect(regenerated.layers.status).not.toBe(first.layers.status);
  });
});

describe('BuildingComposer：六态只改可见层集合', () => {
  test('六态切换复用未变层，只有可见性或状态件内容进入 changedLayers', () => {
    const composer = new BuildingComposer();
    let composition = composer.compose(makeSpec({ state: 'foundation' }));
    const transitions: Array<[BuildingVisualState, string[]]> = [
      ['construction', ['accessory']],
      ['complete', ['wall', 'roof', 'accessory']],
      ['damaged', ['wall', 'roof', 'status']],
      ['abandoned', ['status']],
      ['hidden', ['base', 'openings', 'status']],
    ];

    for (const [state, expectedChanged] of transitions) {
      const previous = composition;
      const update = composer.updateState(previous, { state });
      expect(update.changedLayers).toEqual(expectedChanged);
      for (const layer of BUILDING_LAYER_KEYS) {
        const contentMayChange =
          layer === 'status' && ['damaged', 'abandoned', 'hidden'].includes(state);
        if (!contentMayChange) {
          expect(update.composition.layers[layer]).toBe(previous.layers[layer]);
        }
      }
      composition = update.composition;
    }
    expect(composition.visibleLayers).toEqual([]);
  });

  test('只改窗色时墙、基座、屋顶等无关层原样复用', () => {
    const composer = new BuildingComposer();
    const before = composer.compose(makeSpec());
    const update = composer.updateState(before, {
      windowLights: ['cancelled', 'danger', 'success', 'progress'],
    });

    expect(update.changedLayers).toEqual(['openings']);
    expect(update.composition.layers.openings).not.toBe(before.layers.openings);
  });
});

describe('BuildingComposer：窗数与四色像素采样', () => {
  test.each([0, 1, 4, 8])('任务数 %i ⇒ 窗数 min(任务数, 6)', (taskCount) => {
    const lights = Array.from({ length: taskCount }, () => 'progress' as const);
    const composition = new BuildingComposer().compose(
      makeSpec({ windowLights: lights, litWindows: lights.length })
    );

    expect(composition.layers.openings.ops).toHaveLength(
      Math.min(taskCount, BUILDING_MAX_SLOTS)
    );
  });

  test('48×48 原生像素画布上四窗色两两可辨，最小 RGB 欧氏色距 > 100', () => {
    const composition = new BuildingComposer().compose(makeSpec());
    const raster = rasterize48(composition);
    const geometry = variantSpec('tower');
    const samples = composition.spec.windowLights.map((state, index) => {
      const column = index % geometry.windowColumns.length;
      const row = Math.floor(index / geometry.windowColumns.length);
      const x = geometry.windowColumns[column] + 24 + geometry.windowSize / 2;
      const y = geometry.windowFirstRowY + row * geometry.windowRowStep + 36 + geometry.windowSize / 2;
      const actual = raster.sample(x, y);
      expect(actual).toEqual(rgb(WORLD_WINDOW_LIGHT_COLORS[state]));
      return actual;
    });

    const distances = pairwiseDistances(samples);
    expect(Math.min(...distances.map((entry) => entry.distance))).toBeGreaterThan(100);
    expect(distances.map((entry) => Math.round(entry.distance * 100) / 100)).toEqual([
      214.79, 111.36, 177.7, 241.0, 130.87, 151.24,
    ]);
  });
});

interface Raster48 {
  readonly bytes: Uint8Array;
  sample(x: number, y: number): [number, number, number];
}

function rasterize48(composition: BuildingComposition): Raster48 {
  const size = 48;
  const bytes = new Uint8Array(size * size * 4);
  const put = (x: number, y: number, color: number, alpha: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const offset = (y * size + x) * 4;
    const sourceAlpha = Math.max(0, Math.min(1, alpha));
    const inverse = 1 - sourceAlpha;
    bytes[offset] = Math.round(((color >> 16) & 0xff) * sourceAlpha + bytes[offset] * inverse);
    bytes[offset + 1] = Math.round(((color >> 8) & 0xff) * sourceAlpha + bytes[offset + 1] * inverse);
    bytes[offset + 2] = Math.round((color & 0xff) * sourceAlpha + bytes[offset + 2] * inverse);
    bytes[offset + 3] = Math.round(255 * sourceAlpha + bytes[offset + 3] * inverse);
  };
  const rect = (x: number, y: number, width: number, height: number, color: number, alpha: number): void => {
    for (let py = Math.floor(y + 36); py < Math.ceil(y + 36 + height); py += 1) {
      for (let px = Math.floor(x + 24); px < Math.ceil(x + 24 + width); px += 1) {
        put(px, py, color, alpha);
      }
    }
  };
  const draw = (op: BuildingDrawOp): void => {
    if (op.kind === 'fillRect') {
      rect(op.x, op.y, op.width, op.height, op.color, op.alpha);
    } else if (op.kind === 'strokeRect') {
      rect(op.x, op.y, op.width, op.lineWidth, op.color, op.alpha);
      rect(op.x, op.y + op.height - op.lineWidth, op.width, op.lineWidth, op.color, op.alpha);
      rect(op.x, op.y, op.lineWidth, op.height, op.color, op.alpha);
      rect(op.x + op.width - op.lineWidth, op.y, op.lineWidth, op.height, op.color, op.alpha);
    } else if (op.kind === 'fillCircle') {
      for (let y = Math.floor(op.y - op.radius); y <= Math.ceil(op.y + op.radius); y += 1) {
        for (let x = Math.floor(op.x - op.radius); x <= Math.ceil(op.x + op.radius); x += 1) {
          if ((x - op.x) ** 2 + (y - op.y) ** 2 <= op.radius ** 2) {
            put(x + 24, y + 36, op.color, op.alpha);
          }
        }
      }
    } else {
      const steps = Math.max(Math.abs(op.x2 - op.x1), Math.abs(op.y2 - op.y1), 1);
      for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        put(
          Math.round(op.x1 + (op.x2 - op.x1) * t) + 24,
          Math.round(op.y1 + (op.y2 - op.y1) * t) + 36,
          op.color,
          op.alpha
        );
      }
    }
  };

  for (const layer of BUILDING_LAYER_KEYS) {
    if (!composition.visibleLayers.includes(layer)) continue;
    for (const op of composition.layers[layer].ops) draw(op);
  }
  return {
    bytes,
    sample: (x, y) => {
      const offset = (y * size + x) * 4;
      return [bytes[offset], bytes[offset + 1], bytes[offset + 2]];
    },
  };
}

function rgb(color: number): [number, number, number] {
  return [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];
}

function pairwiseDistances(samples: readonly [number, number, number][]): Array<{
  left: WindowLightState;
  right: WindowLightState;
  distance: number;
}> {
  const states: WindowLightState[] = ['progress', 'success', 'danger', 'cancelled'];
  const result: Array<{ left: WindowLightState; right: WindowLightState; distance: number }> = [];
  for (let left = 0; left < samples.length; left += 1) {
    for (let right = left + 1; right < samples.length; right += 1) {
      const distance = Math.hypot(
        samples[left][0] - samples[right][0],
        samples[left][1] - samples[right][1],
        samples[left][2] - samples[right][2]
      );
      result.push({ left: states[left], right: states[right], distance });
    }
  }
  return result;
}
