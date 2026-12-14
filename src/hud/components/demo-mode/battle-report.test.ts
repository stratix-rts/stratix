import {
  battleReportColors,
  drawBattleReport,
  type BattleReportModel,
} from './battle-report';
import { parseCssColor } from '../../theme/surface-tokens';

const REPORT_SKINS = {
  default: {
    '--srf-bg': '#0f1116', '--srf-panel': '#181c25', '--srf-text': '#e6e9ef',
    '--srf-text-muted': '#9aa3b2', '--srf-success': '#6fcf97', '--srf-danger': '#e06c75',
    '--srf-tint': 'rgba(110, 168, 255, 0.10)',
  },
  pixel: {
    '--srf-bg': '#171b33', '--srf-panel': '#33406e', '--srf-text': '#ffffff',
    '--srf-text-muted': '#ccd4f2', '--srf-success': '#6ef0a0', '--srf-danger': '#ff6b7a',
    '--srf-tint': '#474f6c',
  },
  mono: {
    '--srf-bg': '#101010', '--srf-panel': '#171717', '--srf-text': '#ededed',
    '--srf-text-muted': '#a5a5a5', '--srf-success': '#bcbcbc', '--srf-danger': '#f5f5f5',
    '--srf-tint': 'rgba(215, 215, 215, 0.10)',
  },
} as const;

type ReportSkin = keyof typeof REPORT_SKINS;
const resolveReportSkin = (skin: ReportSkin) => (name: string) => {
  const value = REPORT_SKINS[skin][name as keyof typeof REPORT_SKINS.default];
  if (!value) throw new Error(`未知战报 token：${name}`);
  return parseCssColor(value);
};

const expected = {
  default: { accent: { completed: '#6fcf97', cancelled: '#9aa3b2', failed: '#e06c75' }, grid: '#212a3b' },
  pixel: { accent: { completed: '#6ef0a0', cancelled: '#ccd4f2', failed: '#ff6b7a' }, grid: '#474f6c' },
  mono: { accent: { completed: '#bcbcbc', cancelled: '#a5a5a5', failed: '#f5f5f5' }, grid: '#2a2a2a' },
} as const;

describe('战报三皮映射', () => {
  test.each(Object.keys(REPORT_SKINS) as ReportSkin[])('%s：三态、表面、正文与网格全部来自共享 token', (skin) => {
    for (const status of ['completed', 'cancelled', 'failed'] as const) {
      const colors = battleReportColors(status, resolveReportSkin(skin));
      const accent = expected[skin].accent[status];
      expect(colors).toEqual({
        accent,
        smallAccent: skin === 'pixel' && status === 'failed' ? '#ffffff' : accent,
        bg: REPORT_SKINS[skin]['--srf-bg'],
        panel: REPORT_SKINS[skin]['--srf-panel'],
        text: REPORT_SKINS[skin]['--srf-text'],
        muted: REPORT_SKINS[skin]['--srf-text-muted'],
        grid: expected[skin].grid,
      });
    }
  });
});

test('pixel failed 保留大字 danger，失败码与页脚小字回退 text', () => {
  const textColors: Array<{ text: string; color: string }> = [];
  const context: Partial<CanvasRenderingContext2D> = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    font: '',
    textAlign: 'left',
    fillRect: jest.fn(),
    strokeRect: jest.fn(),
    fillText: jest.fn((text: string): void => {
      textColors.push({ text, color: String(context.fillStyle) });
    }),
    measureText: jest.fn((text: string) => ({ width: text.length * 14 })) as unknown as CanvasRenderingContext2D['measureText'],
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: jest.fn(() => context),
  } as unknown as HTMLCanvasElement;
  const model: BattleReportModel = {
    taskId: 'task_pixel', title: '像素失败战报', status: 'failed', characterId: 'ch_pixel',
    characterName: '像素工人', instanceId: 'wsp_pixel', filesChanged: 1, added: 2, removed: 1,
    untracked: 0, verificationCommand: 'npm test', verificationExitCode: 1,
    verificationPassed: 0, verificationFailed: 1, verificationSkipped: 0,
    branch: 'feat/pixel', durationMs: 1000, failureCode: 'E_AGENT',
  };

  drawBattleReport(canvas, model, battleReportColors('failed', resolveReportSkin('pixel')));

  expect(textColors.find((line) => line.text === 'STRATIX // 战报卡')?.color).toBe('#ff6b7a');
  expect(textColors.find((line) => line.text === 'FAILED')?.color).toBe('#ff6b7a');
  expect(textColors.find((line) => line.text === 'E_AGENT')?.color).toBe('#ffffff');
  expect(textColors.find((line) => line.text.startsWith('真实结果信封'))?.color).toBe('#ffffff');
});
