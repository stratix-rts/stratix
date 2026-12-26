/**
 * 单测：**执行体探针能力声明 ↔ 接入协议草案 §2.1 实测表**（@since task_1798259250707_30）。
 *
 * ============ 钉住什么 ============
 *   1. 声明表（src/app/services/cli-transport/executor-capabilities.ts）**逐格**等于草案
 *      reports/design/executor-capability-matrix.md §2.1 的实测表 ⇒ 草案改了代码没改 /
 *      代码改了草案没改，都红；
 *   2. 判定词表只有 yes / partial / no（不多不少）；
 *   3. 每条 evidence 的仓内路径**真实存在**（不许死链）；
 *   4. sessionTail 的读法在词表内；
 *   5. **探测器名单里的每个 kind：要么有声明，要么在具名排除名单里有理由**
 *      —— 新增执行体时不会悄悄漏掉能力声明（这是「不许沉默缺席」的机械保证）。
 *
 * 纪律：只读文件 + 纯对照；不 spawn、不联网、不写任何东西。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  EXECUTOR_CAPABILITY_MATRIX_REPORT,
  EXECUTOR_PROBE_CAPABILITIES,
  EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS,
  PROBE_VERDICTS,
  SESSION_TAIL_FORMATS,
  executorProbeCapabilities,
  findExecutorProbeExclusion,
  type ProbeVerdict,
} from '../executor-capabilities';
import { AGENT_DETECTION_TARGETS } from '../../agent-detector';
import type { DetectableAgentKind } from '../../../../core/types';

/** 草案原文（仓内相对路径 → 绝对路径）。 */
const REPORT_PATH = path.resolve(__dirname, '../../../../../', EXECUTOR_CAPABILITY_MATRIX_REPORT);

/** 从表格单元格里取判定词（草案把理由写在括号里：`partial（无心跳文件…）`）。 */
function verdictOf(cell: string): ProbeVerdict {
  const head = cell.split(/[（(]/)[0]?.trim() ?? '';
  if (!(PROBE_VERDICTS as readonly string[]).includes(head)) {
    throw new Error(`草案单元格里解析不出判定词：${cell}`);
  }
  return head as ProbeVerdict;
}

/** 读草案 §2.1 的实测表（kind → 三格判定）。 */
function readPublishedMatrix(): Map<string, Record<string, ProbeVerdict>> {
  const raw = fs.readFileSync(REPORT_PATH, 'utf8');
  const start = raw.indexOf('### 2.1 capability 枚举');
  const end = raw.indexOf('### 2.2');
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const table = new Map<string, Record<string, ProbeVerdict>>();
  for (const row of raw.slice(start, end).split('\n')) {
    if (!row.trim().startsWith('|')) continue;
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length < 4) continue;
    const kind = cells[0];
    // 表头行（执行体）与分隔行（---）都靠这条正则排除。
    if (!/^[a-z][a-z-]*$/.test(kind)) continue;
    table.set(kind, {
      canSteer: verdictOf(cells[1]),
      canReadSession: verdictOf(cells[2]),
      canProbe: verdictOf(cells[3]),
    });
  }
  return table;
}

describe('§2.4 执行体能力声明 ↔ 草案 §2.1 实测表', () => {
  test('草案 §2.1 的表能读到六执行体（表本身被改动时这里先红）', () => {
    const published = readPublishedMatrix();
    expect([...published.keys()].sort()).toEqual([
      'claude-code',
      'dsh',
      'kimi',
      'minimax',
      'openclaw',
      'opencode',
    ]);
  });

  test('声明表与草案表同 key 集，且逐格相等（改码不改表 / 改表不改码 都红）', () => {
    const published = readPublishedMatrix();
    const declared = new Map(
      Object.entries(EXECUTOR_PROBE_CAPABILITIES).map(([kind, value]) => [
        kind,
        value
          ? {
              canSteer: value.canSteer,
              canReadSession: value.canReadSession,
              canProbe: value.canProbe,
            }
          : null,
      ])
    );
    expect([...declared.keys()].sort()).toEqual([...published.keys()].sort());
    const problems: string[] = [];
    for (const [kind, expected] of published) {
      const actual = declared.get(kind);
      if (!actual) {
        problems.push(`${kind}：草案有、代码没声明`);
        continue;
      }
      for (const field of ['canSteer', 'canReadSession', 'canProbe'] as const) {
        if (actual[field] !== expected[field]) {
          problems.push(`${kind}.${field}：草案=${expected[field]}，代码=${actual[field]}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('判定词表只有 yes / partial / no（不多不少）', () => {
    expect(PROBE_VERDICTS).toEqual(['yes', 'partial', 'no']);
    for (const value of Object.values(EXECUTOR_PROBE_CAPABILITIES)) {
      if (!value) continue;
      expect(PROBE_VERDICTS).toContain(value.canSteer);
      expect(PROBE_VERDICTS).toContain(value.canReadSession);
      expect(PROBE_VERDICTS).toContain(value.canProbe);
    }
  });

  test('每条 evidence 的仓内路径真实存在（不许死链）', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../');
    for (const [kind, value] of Object.entries(EXECUTOR_PROBE_CAPABILITIES)) {
      if (!value) continue;
      expect(value.evidence.length).toBeGreaterThan(0);
      for (const reference of value.evidence) {
        const relative = reference.split('#')[0] ?? reference;
        expect(fs.existsSync(path.join(repoRoot, relative))).toBe(true);
      }
      expect(value.notes.length).toBeGreaterThan(0);
      expect(kind.length).toBeGreaterThan(0);
    }
  });

  test('会话读口：格式在词表内，路径非空', () => {
    for (const value of Object.values(EXECUTOR_PROBE_CAPABILITIES)) {
      if (!value) continue;
      if (!value.sessionTail) continue;
      expect(SESSION_TAIL_FORMATS).toContain(value.sessionTail.format);
      expect(value.sessionTail.path.length).toBeGreaterThan(0);
      expect(value.sessionRef?.length ?? 0).toBeGreaterThan(0);
    }
  });

  test('探测器名单里的每个 kind：要么有声明，要么在具名排除名单里有理由（不许沉默缺席）', () => {
    const problems: string[] = [];
    for (const target of AGENT_DETECTION_TARGETS) {
      const kind = target.kind as DetectableAgentKind;
      const declared = executorProbeCapabilities(kind);
      const exclusion = findExecutorProbeExclusion(kind);
      if (declared && exclusion) {
        problems.push(`${kind}：既声明又排除（口径二义）`);
        continue;
      }
      if (!declared && !exclusion) {
        problems.push(`${kind}：既没声明也没排除（沉默缺席）`);
        continue;
      }
      if (exclusion !== null && exclusion.trim().length === 0) {
        problems.push(`${kind}：排除理由为空`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('排除名单覆盖的就是「草案未实测」的那几家（口径写在理由里）', () => {
    const excluded = Object.keys(EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS).sort();
    expect(excluded).toEqual(['aider', 'codex', 'copilot', 'crush', 'gemini', 'goose', 'qwen']);
    for (const reason of Object.values(EXECUTOR_PROBE_CAPABILITY_EXCLUSIONS)) {
      expect(reason?.length ?? 0).toBeGreaterThan(0);
    }
  });
});
