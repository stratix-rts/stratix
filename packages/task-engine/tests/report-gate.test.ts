/**
 * 单测：编组战报门禁 · 判定本体（@since task_1798366969699_57 · 交付门禁治本）。
 *
 * 钉四类（SPEC 原文）：
 *   ① 声明了战报而交付改动里没有 ⇒ 缺失（拦 complete 的判据）；
 *   ② 路径走样（写在 reports/ 根 / 文件名对不上本任务 id）⇒ 同拦；
 *   ③ 战报在位 ⇒ 放行（返回 null；占位声明 / 实例化声明都收）；
 *   ④ 无声明（空摞 / 非本任务的战报声明 / 纯报告单豁免）⇒ 零影响。
 *
 * 判定本体是纯函数（missingDeclaredMissionReport）：入参只吃「写语义摞 + 改动清单」，
 * 「怎么从 deliverables 文本提取写语义」在 src 侧（splitDeliverablePaths）⇒ 引擎测试
 *   直接给提取结果的字面量（生产口径的配对验证由 src/app/__tests__/task-service-report-gate
 *   的全链路测试覆盖：真提取器 → 本函数 → 拦截）。
 */

import {
  isDeclaredMissionReportPath,
  MISSION_REPORT_MISSING_FAILURE_CODE,
  MISSION_REPORT_MISSING_FAILURE_PREFIX,
  missingDeclaredMissionReport,
} from '../src/delivery-gates';

const TASK_ID = 'task_1798366969699_57';
const REPORT_PATH = `reports/weak-model/${TASK_ID}.md`;

/** 快捷构门禁入参（taskId 缺省 = 本任务 id）。 */
function gate(input: {
  readonly taskId?: string;
  readonly declaredWritePaths: readonly string[];
  readonly changes: readonly string[];
}): string | null {
  return missingDeclaredMissionReport({
    taskId: input.taskId ?? TASK_ID,
    declaredWritePaths: input.declaredWritePaths,
    changes: input.changes,
  });
}

describe('编组战报门禁 · 判定本体（missingDeclaredMissionReport）', () => {
  it('常量与码面逐字钉住（别处引的是常量，不是另一份字面量）', () => {
    expect(MISSION_REPORT_MISSING_FAILURE_CODE).toBe('mission_report_missing');
    expect(MISSION_REPORT_MISSING_FAILURE_PREFIX).toBe('缺战报');
  });

  it('① 声明了战报而改动里没有 ⇒ 缺失（返回声明原文）', () => {
    // 占位形态声明（编组合同最常见写法）。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md', 'src/a.ts'],
      changes: ['src/a.ts'],
    })).toBe('reports/weak-model/task_<id>.md');
    // 已实例化声明 + 改动只动了实现文件。
    expect(gate({
      declaredWritePaths: [REPORT_PATH, 'src/a.ts'],
      changes: ['src/a.ts', 'src/b.ts'],
    })).toBe(REPORT_PATH);
    // fail-open 纪律：任务 id 判不了（空 / 纯空白）⇒ 不拦（零影响）。
    expect(missingDeclaredMissionReport({
      taskId: '  ',
      declaredWritePaths: [REPORT_PATH],
      changes: ['src/a.ts'],
    })).toBeNull();
  });

  it('② 路径走样 ⇒ 同拦：写在 reports/ 根（声明之外）不救', () => {
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: ['reports/task_1798366969699_57.md', 'src/a.ts'],
    })).toBe('reports/weak-model/task_<id>.md');
  });

  it('② 路径走样 ⇒ 同拦：文件名对不上本任务 id（别单的战报）不救', () => {
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: ['reports/weak-model/task_别单.md', 'src/a.ts'],
    })).toBe('reports/weak-model/task_<id>.md');
    expect(gate({
      declaredWritePaths: [REPORT_PATH],
      changes: ['reports/weak-model/task_9999.md', 'src/a.ts'],
    })).toBe(REPORT_PATH);
    // 文件名形态对但位置不对（reports/ 根）也不救。
    expect(gate({
      declaredWritePaths: [REPORT_PATH],
      changes: [`reports/${TASK_ID}.md`, 'src/a.ts'],
    })).toBe(REPORT_PATH);
  });

  it('③ 战报在位 ⇒ 放行（返回 null）', () => {
    // 占位声明 + 实例化改动路径（占位 <id> 泛指本任务）。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md', 'src/a.ts'],
      changes: ['src/a.ts', REPORT_PATH],
    })).toBeNull();
    // 已实例化声明 + 改动里有同一路径。
    expect(gate({
      declaredWritePaths: [REPORT_PATH],
      changes: [REPORT_PATH, 'src/a.ts'],
    })).toBeNull();
    // 改动路径带尾斜杠 / 空白（归一后命中）。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: [` ${REPORT_PATH}/ `, 'src/a.ts'],
    })).toBeNull();
    // 深一层子目录声明也收（文件名段归口），在位即放行。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/后续批次/task_<id>.md'],
      changes: ['reports/weak-model/后续批次/task_x.md'],
    })).toBeNull();
  });

  it('④ 无声明 ⇒ 零影响（返回 null）', () => {
    // 写语义摞为空 ⇒ 不拦。
    expect(gate({ declaredWritePaths: [], changes: ['src/a.ts'] })).toBeNull();
    // 声明存在但不是本任务的战报位（reports/ 根形态声明不钉）。
    expect(gate({ declaredWritePaths: ['reports/other.md'], changes: [] })).toBeNull();
    // 非 reports/weak-model/ 前缀的报告类声明不动（本单只钉这一前缀）。
    expect(gate({ declaredWritePaths: ['docs/notes.md'], changes: [] })).toBeNull();
    // 泛目录声明（纯目录条目，非 task_<id>.md 形态）不进硬门禁（点验旁路辖域）。
    expect(gate({ declaredWritePaths: ['reports/weak-model/'], changes: ['src/a.ts'] })).toBeNull();
  });

  it('纯报告单豁免优先于缺失判定（改动全在 reports/ 下 ⇒ 恒放行）', () => {
    // 改动里有别的报告但没战报 ⇒ 仍不拦（SPEC 目标 3：纯报告单不受影响）。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: ['reports/notes/a.md'],
    })).toBeNull();
    // 豁免只救「纯报告单」：混了代码改动 ⇒ 战报缺失照拦。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: ['reports/notes/a.md', 'src/a.ts'],
    })).toBe('reports/weak-model/task_<id>.md');
    // 改动清单为空 ⇒ 豁免不适用，按缺失判（生产链上这一态先被零改动门拦下，到不了本函数；
    //   纯函数语义自洽：声明了而清单里没有 ⇒ 缺失）。
    expect(gate({
      declaredWritePaths: ['reports/weak-model/task_<id>.md'],
      changes: [],
    })).toBe('reports/weak-model/task_<id>.md');
  });

  it('isDeclaredMissionReportPath · 段级判据直接钉（占位 / 实例化两种 id 口径）', () => {
    // 实例化：id 自带 task_ 词干 ⇒ 文件名就是 `${taskId}.md`（真机口径）。
    expect(isDeclaredMissionReportPath(REPORT_PATH, TASK_ID)).toBe(true);
    // 实例化：id 不带词干 ⇒ `task_${taskId}.md` 也认（宁可不误杀）。
    expect(isDeclaredMissionReportPath('reports/weak-model/task_42.md', '42')).toBe(true);
    // 占位形态声明（含 <…> 段）泛指本任务。
    expect(isDeclaredMissionReportPath('reports/weak-model/task_<id>.md', TASK_ID)).toBe(true);
    // 目录前缀本身 / 尾斜杠目录条目：段不构成文件名 ⇒ 不是战报声明。
    expect(isDeclaredMissionReportPath('reports/weak-model', TASK_ID)).toBe(false);
    expect(isDeclaredMissionReportPath('reports/weak-model/', TASK_ID)).toBe(false);
    // reports/ 根形态不在前缀下。
    expect(isDeclaredMissionReportPath('reports/task_x.md', TASK_ID)).toBe(false);
    // 形态对但 id 对不上 ⇒ 不是本单的战报。
    expect(isDeclaredMissionReportPath('reports/weak-model/task_9999.md', TASK_ID)).toBe(false);
  });
});
