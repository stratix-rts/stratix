/**
 * 像素风战报卡：DOM 与 PNG 共用同一份模型，字段可逐项对账结果信封。
 * PNG 使用浏览器原生 Canvas，不引入截图服务或新的运行时依赖。
 */

import { contrastRatio } from '../../../core/theme/visual-spec';
import {
  resolveSrfToken,
  srfColorToHex,
  tintSolid,
  type SrfColor,
} from '../../theme/surface-tokens';

import {
  demoTaskDurationMs,
  demoTaskTitle,
  type DemoTaskReplayData,
} from './demo-task-replay';

export const BATTLE_REPORT_WIDTH = 960;
export const BATTLE_REPORT_HEIGHT = 540;

export interface BattleReportModel {
  readonly taskId: string;
  readonly title: string;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly characterId: string;
  readonly characterName: string;
  readonly instanceId: string | null;
  readonly filesChanged: number;
  readonly added: number | null;
  readonly removed: number | null;
  readonly untracked: number;
  readonly verificationCommand: string | null;
  readonly verificationExitCode: number | null;
  readonly verificationPassed: number | null;
  readonly verificationFailed: number | null;
  readonly verificationSkipped: number | null;
  readonly branch: string | null;
  readonly durationMs: number | null;
  readonly failureCode: string | null;
}

function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (known.length === 0) return null;
  return known.reduce((sum, value) => sum + value, 0);
}

export function buildBattleReportModel(
  data: DemoTaskReplayData,
  characterName?: string | null,
): BattleReportModel {
  const { result } = data;
  return {
    taskId: result.taskId,
    title: demoTaskTitle(data),
    status: result.status === 'completed' ? 'completed' : result.status === 'cancelled' ? 'cancelled' : 'failed',
    characterId: result.characterId,
    characterName: characterName?.trim() || result.characterId,
    instanceId: result.instanceId,
    filesChanged: result.changes.files.length + result.changes.untracked.length,
    added: sumKnown(result.changes.files.map((file) => file.added)),
    removed: sumKnown(result.changes.files.map((file) => file.removed)),
    untracked: result.changes.untracked.length,
    verificationCommand: result.verification.command,
    verificationExitCode: result.verification.exitCode,
    verificationPassed: result.verification.passed,
    verificationFailed: result.verification.failed,
    verificationSkipped: result.verification.skipped,
    branch: result.workspace?.branch ?? null,
    durationMs: demoTaskDurationMs(data),
    failureCode: result.failureCode,
  };
}

export function formatBattleReportDuration(durationMs: number | null): string {
  if (durationMs === null) return '未记录';
  if (durationMs < 1000) return `${durationMs}ms`;
  const totalSeconds = Math.floor(durationMs / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (totalMinutes > 0) return `${totalMinutes}m ${seconds}s`;
  return `${totalSeconds}.${Math.floor((durationMs % 1000) / 100)}s`;
}

function unknown(value: number | null): string {
  return value === null ? '—' : String(value);
}

export function battleReportVerificationText(model: BattleReportModel): string {
  return `exit ${unknown(model.verificationExitCode)} · 通过 ${unknown(model.verificationPassed)} · 失败 ${unknown(model.verificationFailed)} · 跳过 ${unknown(model.verificationSkipped)}`;
}

/**
 * 角色显示名**查到了没有**（@since task_1797438685619_1）。
 * why 要单独判一句：模型里查不到名字时 characterName 会回落成 characterId
 *   （那是「如实给 id」的兜底，不是「名字就是这个」）；
 *   面板与 PNG 都按这一句决定「显示名 + id」还是「只给 id」——
 *   两处各判一次，早晚漂成两套口径。
 */
export function battleReportCharacterNameKnown(model: BattleReportModel): boolean {
  const name = model.characterName?.trim() ?? '';
  return name !== '' && name !== model.characterId;
}

/** 角色行文案（PNG 用；面板另有分样式渲染，判据同源）。 */
export function battleReportCharacterText(model: BattleReportModel): string {
  if (!battleReportCharacterNameKnown(model)) return `${model.characterId}（显示名未记录）`;
  return `${model.characterName} · ${model.characterId}`;
}

export function battleReportChangesText(model: BattleReportModel): string {
  return `${model.filesChanged} 文件 · +${unknown(model.added)} / -${unknown(model.removed)} · 未跟踪 ${model.untracked}`;
}

interface CanvasLine {
  readonly text: string;
  readonly font?: string;
  readonly color?: string;
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const char of text) {
    const candidate = current + char;
    if (current && context.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = char;
      if (lines.length === maxLines) break;
    } else {
      current = candidate;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === maxLines && lines.join('').length < text.length) {
    const last = lines[maxLines - 1] ?? '';
    lines[maxLines - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
  }
  return lines;
}

export interface BattleReportColors {
  readonly accent: string;
  readonly smallAccent: string;
  readonly bg: string;
  readonly panel: string;
  readonly text: string;
  readonly muted: string;
  readonly grid: string;
}

export function battleReportColors(
  status: BattleReportModel['status'],
  resolve: (name: string) => SrfColor = resolveSrfToken,
): BattleReportColors {
  const panelColor = resolve('--srf-panel');
  const panel = srfColorToHex(panelColor);
  const text = srfColorToHex(resolve('--srf-text'));
  const accentToken = status === 'completed'
    ? '--srf-success'
    : status === 'cancelled' ? '--srf-text-muted' : '--srf-danger';
  const accent = srfColorToHex(resolve(accentToken));
  return {
    accent,
    smallAccent: contrastRatio(accent, panel) >= 4.5 ? accent : text,
    bg: srfColorToHex(resolve('--srf-bg')),
    panel,
    text,
    muted: srfColorToHex(resolve('--srf-text-muted')),
    grid: tintSolid(panelColor, resolve('--srf-tint')),
  };
}

/** 绘制一张 960×540 PNG 画布；返回值便于 DOM 预览与导出共用。 */
export function drawBattleReport(
  canvas: HTMLCanvasElement,
  model: BattleReportModel,
  colors: BattleReportColors = battleReportColors(model.status),
): HTMLCanvasElement {
  canvas.width = BATTLE_REPORT_WIDTH;
  canvas.height = BATTLE_REPORT_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器不支持 Canvas 2D，无法导出战报卡');
  context.imageSmoothingEnabled = false;

  const { accent, smallAccent, bg, panel, text, muted, grid } = colors;
  context.fillStyle = bg;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = panel;
  context.fillRect(24, 24, 912, 492);
  context.strokeStyle = accent;
  context.lineWidth = 4;
  context.strokeRect(28, 28, 904, 484);
  context.fillStyle = accent;
  for (const [x, y] of [[28, 28], [916, 28], [28, 496], [916, 496]] as const) {
    context.fillRect(x - 4, y - 4, 16, 16);
  }
  // 像素网格只作底纹，不承载任何虚构数据。
  context.fillStyle = grid;
  for (let x = 48; x < 920; x += 32) context.fillRect(x, 486, 2, 2);
  for (let y = 54; y < 490; y += 32) context.fillRect(904, y, 2, 2);

  const mono = '"Fusion Pixel", "PingFang SC", "Microsoft YaHei", monospace';
  const label = (value: string, x: number, y: number): void => {
    context.fillStyle = muted;
    context.font = `18px ${mono}`;
    context.fillText(value, x, y);
  };
  const value = (line: CanvasLine, x: number, y: number): void => {
    context.fillStyle = line.color ?? text;
    context.font = line.font ?? `22px ${mono}`;
    context.fillText(line.text, x, y);
  };

  context.fillStyle = accent;
  context.font = `bold 28px ${mono}`;
  context.fillText('STRATIX // 战报卡', 56, 76);
  context.textAlign = 'right';
  context.fillText(model.status.toUpperCase(), 900, 76);
  context.textAlign = 'left';
  context.fillStyle = accent;
  context.fillRect(56, 94, 844, 3);

  label('任务', 56, 132);
  context.font = `bold 28px ${mono}`;
  const titleLines = wrapCanvasText(context, model.title, 700, 2);
  titleLines.forEach((line, index) => value({ text: line, font: `bold 28px ${mono}` }, 150, 132 + index * 36));

  label('角色', 56, 210);
  value({ text: battleReportCharacterText(model) }, 150, 210);
  label('改动', 56, 252);
  value({ text: battleReportChangesText(model) }, 150, 252);
  label('验证', 56, 294);
  // 验证命令可能是一长串测试文件路径 ⇒ 卡片上只放一行（超长截断成省略号），
  // 完整命令在面板的战报卡里可展开（@since task_1797438685619_1）。
  value({ text: wrapCanvasText(context, model.verificationCommand || '命令未记录', 720, 1)[0] ?? '命令未记录' }, 150, 294);
  value({ text: battleReportVerificationText(model), font: `18px ${mono}`, color: muted }, 150, 322);
  label('分支', 56, 366);
  value({ text: model.branch ?? '结果信封未提供 PR / 分支' }, 150, 366);
  label('耗时', 56, 408);
  value({ text: formatBattleReportDuration(model.durationMs) }, 150, 408);
  if (model.failureCode) {
    label('失败码', 360, 408);
    value({ text: model.failureCode, color: smallAccent }, 460, 408);
  }

  context.fillStyle = muted;
  context.font = `16px ${mono}`;
  context.fillText(`TASK ${model.taskId}`, 56, 462);
  context.textAlign = 'right';
  context.fillText(`INSTANCE ${model.instanceId ?? '未记录'}`, 900, 462);
  context.textAlign = 'left';
  context.fillStyle = smallAccent;
  context.font = `14px ${mono}`;
  context.fillText('真实结果信封 + task_run 会话事件 · 无演示假数据', 56, 492);
  return canvas;
}

export function battleReportFilename(model: BattleReportModel): string {
  return `${model.taskId.replace(/[^A-Za-z0-9_-]/g, '_')}-battle-report.png`;
}

export async function battleReportPngBlob(
  model: BattleReportModel,
  canvas: HTMLCanvasElement,
  colors?: BattleReportColors,
): Promise<Blob> {
  drawBattleReport(canvas, model, colors);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('战报卡 PNG 编码失败'));
    }, 'image/png');
  });
}
