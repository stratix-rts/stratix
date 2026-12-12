/**
 * 交付读数：对比度读数 + 窗光四态映射 + 捕获现场（任务状态 / HUD 模式标记）。
 *
 * why 用仓库自己的 contrastRatio 算：单测与本读数同一口径（WCAG 2.1 的 sRGB 线性化），
 *   免得「报告里的数字」与「钉住测试里的数字」对不上。
 *
 * 用法：npx tsx reports/ui-ab/2026-12-12-daynight/readings.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  DAY_NIGHT_METRICS,
  DAY_NIGHT_TOKENS,
  NEUTRAL_GRAY,
  VISUAL_PALETTE,
  WINDOW_LIGHT_COLORS,
  contrastRatio,
  type TimeMode,
} from '../../../src/core/theme/visual-spec';
import type { CharacterTask } from '../../../src/core/types';
// 窗光映射直接用产品代码里那份（src/world/objects/task-building）——
// why 不另抄一份：报告里的「哪一单亮哪种灯」必须与战场画出来的是同一套判定。
import { windowLightStateFor } from '../../../src/world/objects/task-building';

const HERE = __dirname;
const MODES: readonly TimeMode[] = ['day', 'night'];
const round2 = (value: number): number => Number(value.toFixed(2));

/** 五个状态前景色（画在地面 / 墙上的那批语义色）。 */
const FOREGROUNDS = ['unit', 'progress', 'success', 'danger', 'accent'] as const;

/** 窗光四态 → 语义（与 task-building 的 windowLightStateFor 同口径）。 */
const WINDOW_LIGHT_MEANING: Record<string, string> = {
  progress: '推进 / 待批（queued / running / awaiting_approval）',
  success: '完成（completed）',
  danger: '失败（failed）',
  cancelled: '取消（cancelled）',
};

const readings: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  minContrast: 3,
  minContrastNote: 'WCAG 1.4.11 非文本对比 3:1；色值改动会让单测（day-night-tokens.test.ts）一起红',
  dayNightMetrics: {
    dayStartHour: DAY_NIGHT_METRICS.dayStartHour,
    dayEndHour: DAY_NIGHT_METRICS.dayEndHour,
    transitionMs: DAY_NIGHT_METRICS.transitionMs,
    transitionSteps: DAY_NIGHT_METRICS.transitionSteps,
    pollIntervalMs: DAY_NIGHT_METRICS.pollIntervalMs,
    preferenceStorageKey: DAY_NIGHT_METRICS.preferenceStorageKey,
  },
  tokens: DAY_NIGHT_TOKENS,
  windowLightStates: Object.fromEntries(
    (Object.keys(WINDOW_LIGHT_MEANING) as (keyof typeof WINDOW_LIGHT_MEANING)[]).map((state) => [
      state,
      {
        meaning: WINDOW_LIGHT_MEANING[state],
        color: WINDOW_LIGHT_COLORS[state],
      },
    ])
  ),
  contrast: {},
};

const contrast = readings.contrast as Record<string, unknown>;
for (const mode of MODES) {
  const tokens = DAY_NIGHT_TOKENS[mode];
  const onGround: Record<string, number> = {};
  const onWall: Record<string, number> = {};
  for (const key of FOREGROUNDS) {
    onGround[key] = round2(contrastRatio(VISUAL_PALETTE[key], tokens.ground));
    onWall[key] = round2(contrastRatio(VISUAL_PALETTE[key], tokens.wall));
  }
  contrast[mode] = {
    semanticOnGround: onGround,
    semanticOnWall: onWall,
    windowLightOnBackdrop: {
      successOnWall: round2(contrastRatio(WINDOW_LIGHT_COLORS.success, tokens.wall)),
      progressOnGround: round2(contrastRatio(WINDOW_LIGHT_COLORS.progress, tokens.ground)),
      dangerOnGround: round2(contrastRatio(WINDOW_LIGHT_COLORS.danger, tokens.ground)),
      cancelledOnGround: round2(contrastRatio(WINDOW_LIGHT_COLORS.cancelled, tokens.ground)),
    },
    surfaceRelations: {
      wallVsGround: round2(contrastRatio(tokens.wall, tokens.ground)),
      roofVsWall: round2(contrastRatio(tokens.roof, tokens.wall)),
      gridVsGround: round2(contrastRatio(tokens.grid, tokens.ground)),
      skyVsGround: round2(contrastRatio(tokens.sky, tokens.ground)),
      glassVsWall: round2(contrastRatio(tokens.windowLight, tokens.wall)),
    },
  };
}

/** 四态两两可辨性（窗光四态互相之间也要分得开）。 */
const states = Object.keys(WINDOW_LIGHT_COLORS) as (keyof typeof WINDOW_LIGHT_COLORS)[];
const pairwise: Record<string, number> = {};
for (let i = 0; i < states.length; i += 1) {
  for (let j = i + 1; j < states.length; j += 1) {
    pairwise[`${states[i]}-vs-${states[j]}`] = round2(
      contrastRatio(WINDOW_LIGHT_COLORS[states[i]], WINDOW_LIGHT_COLORS[states[j]])
    );
  }
}
readings.windowLightPairwise = pairwise;
readings.neutralGray = NEUTRAL_GRAY;

/** 捕获现场（若已跑捕获脚本）。 */
const capturePath = path.join(HERE, 'capture-state.json');
if (fs.existsSync(capturePath)) {
  const capture = JSON.parse(fs.readFileSync(capturePath, 'utf8')) as {
    tasks?: { id: string; status: string; prompt?: string }[];
  };
  readings.capture = {
    ...capture,
    tasks: (capture.tasks ?? []).map((task) => ({
      ...task,
      windowLight: windowLightStateFor({ status: task.status } as unknown as CharacterTask),
    })),
  };
}

fs.writeFileSync(path.join(HERE, 'readings.json'), JSON.stringify(readings, null, 2));
console.log(JSON.stringify(readings.contrast, null, 1));
