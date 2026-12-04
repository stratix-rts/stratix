/** M0 战报卡字段对账与原生 PNG 编码。 */

import {
  BATTLE_REPORT_HEIGHT,
  BATTLE_REPORT_WIDTH,
  battleReportChangesText,
  battleReportFilename,
  battleReportPngBlob,
  buildBattleReportModel,
  drawBattleReport,
  formatBattleReportDuration,
} from '../components/demo-mode/battle-report';
import type { DemoTaskReplayData, DemoTaskResult } from '../components/demo-mode/demo-task-replay';

const result: DemoTaskResult = {
  taskId: 'task_card', characterId: 'ch_card', instanceId: 'wsp_card', status: 'completed', failureCode: null,
  workspace: { path: '/work/card', branch: 'feat/card', baseCommit: 'a', headCommit: 'b', wipCommit: 'b' },
  changes: {
    files: [
      { path: 'a.ts', added: 4, removed: 2 },
      { path: 'binary.png', added: null, removed: null },
    ],
    untracked: ['new.ts'],
  },
  verification: { command: 'npm test -- --runInBand', exitCode: 0, passed: 12, failed: 0, skipped: 1, logPath: '/tmp/test.log' },
  artifacts: { reportPath: null, rescueDir: null, diffPath: '/tmp/diff', sessionLogPath: '/tmp/session.log' },
  dependsOn: [], blockedBy: null, segments: [],
};

const data: DemoTaskReplayData = {
  result,
  entries: [
    { at: 1000, kind: 'spawn', characterId: 'ch_card', taskId: 'task_card', label: '真实战报任务', sessionId: 's' },
    { at: 61_500, kind: 'done', characterId: 'ch_card', taskId: 'task_card', label: '完成', sessionId: 's' },
  ],
};

test('战报模型逐项来自结果信封；任务名/耗时来自真实会话', () => {
  const model = buildBattleReportModel(data, '像素工人');
  expect(model).toEqual({
    taskId: 'task_card', title: '真实战报任务', status: 'completed',
    characterId: 'ch_card', characterName: '像素工人', instanceId: 'wsp_card',
    filesChanged: 3, added: 4, removed: 2, untracked: 1,
    verificationCommand: 'npm test -- --runInBand', verificationExitCode: 0,
    verificationPassed: 12, verificationFailed: 0, verificationSkipped: 1,
    branch: 'feat/card', durationMs: 60_500, failureCode: null,
  });
  expect(battleReportChangesText(model)).toBe('3 文件 · +4 / -2 · 未跟踪 1');
  expect(formatBattleReportDuration(model.durationMs)).toBe('1m 0s');
  expect(battleReportFilename(model)).toBe('task_card-battle-report.png');
});

test('未知改动/验证不补 0，缺失 PR 不伪造链接', () => {
  const model = buildBattleReportModel({
    result: {
      ...result,
      workspace: null,
      changes: { files: [{ path: 'binary.png', added: null, removed: null }], untracked: [] },
      verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    },
    entries: [],
  });
  expect(model.added).toBeNull();
  expect(model.removed).toBeNull();
  expect(model.branch).toBeNull();
  expect(model.durationMs).toBeNull();
  expect(battleReportChangesText(model)).toContain('+— / -—');
});

function canvasHarness() {
  const fills: string[] = [];
  const context = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    font: '',
    textAlign: 'left',
    fillRect: jest.fn(),
    strokeRect: jest.fn(),
    fillText: jest.fn((text: string) => { fills.push(text); }),
    measureText: jest.fn((text: string) => ({ width: text.length * 14 })),
  };
  let blobOptions: { type?: string } | undefined;
  const canvas = {
    width: 0,
    height: 0,
    getContext: jest.fn(() => context),
    toBlob: jest.fn((callback: (blob: Blob | null) => void, type?: string) => {
      blobOptions = { type };
      callback(new Blob(['png-bytes'], { type: 'image/png' }));
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, context, fills, blobOptions: () => blobOptions };
}

test('Canvas 绘制与 PNG 导出使用同一模型和 image/png 编码', async () => {
  const h = canvasHarness();
  const model = buildBattleReportModel(data, '像素工人');
  expect(drawBattleReport(h.canvas, model)).toBe(h.canvas);
  expect(h.canvas.width).toBe(BATTLE_REPORT_WIDTH);
  expect(h.canvas.height).toBe(BATTLE_REPORT_HEIGHT);
  expect(h.context.imageSmoothingEnabled).toBe(false);
  expect(h.fills).toEqual(expect.arrayContaining([
    'STRATIX // 战报卡', 'COMPLETED', '真实战报任务', '像素工人 · ch_card',
    '3 文件 · +4 / -2 · 未跟踪 1', 'npm test -- --runInBand', 'feat/card', '1m 0s',
  ]));
  const blob = await battleReportPngBlob(model, h.canvas);
  expect(blob.type).toBe('image/png');
  expect(h.blobOptions()?.type).toBe('image/png');
});
