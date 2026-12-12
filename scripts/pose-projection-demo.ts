/**
 * 脚本职责：**站位投影的一帧取样**（mission_1796651148231_9 的演示件）。
 *
 *   用法：
 *     npx tsx scripts/pose-projection-demo.ts
 *
 *   做什么：
 *     ① 造一个「夜班工匠港」式的当天节拍集（谁在什么时候被派到哪座设施）；
 *     ② 跑真板子（MapBoard）拿建筑锚点，跑投影（world/objects/pose-projection）拿站位；
 *     ③ 渲染一帧：ASCII（终端里直接看）+ SVG（截图用），写到 reports/weak-model/ 下；
 *     ④ 顺带把 60 秒采样的压缩结果打出来（压掉了几帧）。
 *   为什么要有它：投影是纯函数，**看得见**才叫证据 —— 一帧图能一眼看出
 *     「手动摆位压过了设施锚点」「投影跟着事件走」。
 */

import * as fs from 'fs';
import * as path from 'path';

import type { CharacterTask, MissionView, ReplayBeat } from '../src/core/types';
import {
  baseStandbyPosition,
  sample60s,
  unitPoseAt,
  worldAt,
  type ManualPlacement,
} from '../src/world/objects/pose-projection';
import { MapBoard } from '../src/world/objects/task-building';

const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'reports', 'weak-model');
const WORLD = { x: 0, y: 0, width: 3200, height: 2400 };

// ===== 夹具：当天的一天的节拍 =====

function makeTask(id: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId: `char-${id}`,
    prompt: `任务 ${id}`,
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId: 'm1',
  };
}

const missions: MissionView[] = [
  { id: 'm1', title: '夜班工匠港', phase: 'running', unitIds: [], createdAt: 1 },
];

const tasks: CharacterTask[] = [
  makeTask('t1', 'running'),
  makeTask('t2', 'running'),
  makeTask('t3', 'completed'),
];

const buildings = new MapBoard({ bounds: WORLD }).sync(missions, tasks).buildings;

/** 当天的节拍（谁 / 做了什么 / 什么时候）。 */
const DAY: ReplayBeat[] = [
  { at: 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1', label: '开工' },
  { at: 5_000, kind: 'work', characterId: 'ch_a', taskId: 't1', label: '推进' },
  { at: 20_000, kind: 'spawn', characterId: 'ch_b', taskId: 't2', label: '开工' },
  { at: 40_000, kind: 'done', characterId: 'ch_a', taskId: 't1', label: '完工' },
  { at: 61_000, kind: 'spawn', characterId: 'ch_c', taskId: 't3', label: '开工' },
];

/** 手动摆位：ch_b 被用户拖到了别处（pinned=1 ⇒ 压过设施锚点）。 */
const MANUAL: ManualPlacement[] = [
  { characterId: 'ch_b', x: 2400, y: 300, pinned: true },
];

const FRAME_AT = 40_000;

// ===== 渲染 =====

const CHAR_BY_CHARACTER: Record<string, string> = { ch_a: 'A', ch_b: 'B', ch_c: 'C' };

function renderAscii(): string {
  const width = 78;
  const height = 30;
  const grid = Array.from({ length: height }, () => new Array<string>(width).fill(' '));
  const toCell = (x: number, y: number): [number, number] => [
    Math.min(width - 1, Math.max(0, Math.round((x / WORLD.width) * (width - 1)))),
    Math.min(height - 1, Math.max(0, Math.round((y / WORLD.height) * (height - 1)))),
  ];

  for (const building of buildings) {
    const [cx, cy] = toCell(building.x, building.y);
    grid[cy][cx] = building.state === 'done' ? '#' : building.state === 'building' ? '+' : '.';
  }

  const snapshot = worldAt(FRAME_AT, DAY, MANUAL, buildings, WORLD);
  const lines: string[] = [];
  for (const unit of snapshot.units) {
    const [cx, cy] = toCell(unit.x, unit.y);
    const mark = CHAR_BY_CHARACTER[unit.characterId] ?? '?';
    grid[cy][cx] = unit.source === 'pinned' ? mark.toLowerCase() : mark;
    lines.push(
      `  ${unit.characterId}  (${Math.round(unit.x)}, ${Math.round(unit.y)})  ` +
        `source=${unit.source}  phase=${unit.phase}`
    );
  }

  const header = [
    `帧：t = ${FRAME_AT}ms（当天第 40 秒）`,
    `图例：# 完工工地  + 施工工地  . 地基   大写=投影站位  小写=手动摆位(pinned)`,
    '',
  ];
  return [...header, ...lines, '', ...grid.map((row) => `  ${row.join('')}`)].join('\n');
}

function renderSvg(): string {
  const scale = 0.25;
  const width = WORLD.width * scale;
  const height = WORLD.height * scale;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#101418"/>`,
    `<text x="12" y="22" fill="#e6edf3" font-family="monospace" font-size="13">unitPoseAt 投影帧 @ t=${FRAME_AT}ms</text>`
  );
  for (const building of buildings) {
    const fill = building.state === 'done' ? '#3fb950' : building.state === 'building' ? '#d29922' : '#30363d';
    parts.push(
      `<rect x="${building.x * scale - 8}" y="${building.y * scale - 8}" width="16" height="16" fill="${fill}" stroke="#8b949e" />`,
      `<text x="${building.x * scale}" y="${building.y * scale - 12}" fill="#8b949e" font-family="monospace" font-size="8" text-anchor="middle">${building.id}</text>`
    );
  }
  const snapshot = worldAt(FRAME_AT, DAY, MANUAL, buildings, WORLD);
  for (const unit of snapshot.units) {
    const pinned = unit.source === 'pinned';
    parts.push(
      `<circle cx="${unit.x * scale}" cy="${unit.y * scale}" r="6" fill="${pinned ? '#58a6ff' : '#f78166'}" stroke="#ffffff" stroke-width="1" />`,
      `<text x="${unit.x * scale}" y="${unit.y * scale + 16}" fill="#e6edf3" font-family="monospace" font-size="9" text-anchor="middle">${unit.characterId}${pinned ? ' (pinned)' : ''}</text>`
    );
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function main(): void {
  const ascii = renderAscii();
  const svg = renderSvg();

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const asciiPath = path.join(OUT_DIR, 'pose-projection-20261213-frame.txt');
  const svgPath = path.join(OUT_DIR, 'pose-projection-20261213-frame.svg');
  fs.writeFileSync(asciiPath, `${ascii}\n`, 'utf8');
  fs.writeFileSync(svgPath, `${svg}\n`, 'utf8');

  console.log(ascii);
  console.log(`\n[演示件] ASCII：${path.relative(REPO_ROOT, asciiPath)}`);
  console.log(`[演示件] SVG  ：${path.relative(REPO_ROOT, svgPath)}`);

  // 60 秒采样：压缩掉了多少帧。
  const window = { from: 0, to: 180_000 };
  const cells = Math.ceil((window.to - window.from) / 60_000);
  const frames = sample60s(DAY, window, { buildings, manualPlacements: MANUAL });
  console.log(
    `\n[采样] 180 秒窗口按 60 秒网格切 ${cells} 格 → 保留 ${frames.length} 帧（` +
      `节拍 ${DAY.length} 条 ⇒ 压掉 ${cells - frames.length} 格静止）`
  );

  // 待命位（事件缺省时的默认站位）。
  console.log(
    `[待命位] ch_c 的基地待命位 = ` +
      `(${Math.round(baseStandbyPosition('ch_c', WORLD).x)}, ${Math.round(baseStandbyPosition('ch_c', WORLD).y)})`
  );
  const pose = unitPoseAt('ch_b', FRAME_AT, DAY, MANUAL, buildings, WORLD);
  console.log(`[仲裁] ch_b 手动摆位压过设施锚点 ⇒ source=${pose.source} (${Math.round(pose.x)}, ${Math.round(pose.y)})`);
}

main();
