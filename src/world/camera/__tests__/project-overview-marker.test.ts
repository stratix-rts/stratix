/**
 * @jest-environment node
 */

/**
 * 单测：项目标记 2.0 的数据模型（world/camera/project-overview-marker.ts，task_223 / S4a）。
 *
 * 被测模块不依赖 Phaser，本文件也不 mock 它 —— node 环境直接跑。
 * 断言的是**模型里的取值与文案**（合同「规则」1–7 逐条对应），不是像素：画图是 S4b 的事。
 * 口径：0 / false 是「已知为零 / 否」，null 是「未知」—— 两者在模型里必须分得开，谁也不许被洗成对方。
 */

import type {
  AtlasUnitStatus,
  AtlasUnitStatusColor,
  AtlasUnitSummary,
} from '../../../core/project/atlas-projection';
import { createInitialState } from '../../../core/store';
import type {
  CharacterTask,
  ProjectInstanceView,
  UnitView,
} from '../../../core/types';
import { projectOverviewItems, type ProjectOverviewItem } from '../../bridge/bus-adapter';

import {
  PROJECT_MARKER_AGENT_DOTS_MAX,
  PROJECT_MARKER_AGENT_STATUS_ORDER,
  PROJECT_MARKER_LIGHT_OVERFLOW,
  PROJECT_MARKER_NARROW_VIEWPORT,
  PROJECT_MARKER_SIZE,
  projectMarkerModel,
  type ProjectMarkerContext,
} from '../project-overview-marker';

const STATUS_COLORS: Readonly<Record<AtlasUnitStatus, AtlasUnitStatusColor>> = {
  idle: 'gray',
  executing: 'green',
  failed: 'red',
  completed: 'blue',
  offline: 'dark',
};

function unit(id: string, status: AtlasUnitStatus, queuedTaskCount = 0): AtlasUnitSummary {
  return { id, name: id, status, statusColor: STATUS_COLORS[status], queuedTaskCount };
}

function unitsOf(...statuses: AtlasUnitStatus[]): AtlasUnitSummary[] {
  return statuses.map((status, index) => unit(`u_${index}`, status));
}

/** 当前副本的默认夹具：全部已知、有值（1 个在干活的单位、无异常）。 */
function item(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return {
    instanceId: 'wsp_alpha',
    projectName: 'Alpha',
    current: true,
    archived: false,
    active: true,
    activeTaskCount: 4,
    queuedTaskCount: 2,
    unitStatusCounts: { idle: 0, executing: 1, failed: 0, completed: 0, offline: 0 },
    units: [unit('u_1', 'executing')],
    anomalyLabels: [],
    hasAnomaly: false,
    directoryMissing: false,
    ...patch,
  };
}

/** 非当前副本、有缓存摘要：缓存只有 active / activeTaskCount / hasAnomaly / directoryMissing 四项，其余未知。 */
function cachedItem(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return item({
    current: false,
    active: false,
    activeTaskCount: 7,
    queuedTaskCount: null,
    unitStatusCounts: null,
    units: null,
    anomalyLabels: null,
    ...patch,
  });
}

/** 非当前副本、连缓存摘要都没有：除了目录探测与归档位，全部未知。 */
function uncachedItem(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return item({
    current: false,
    active: null,
    activeTaskCount: null,
    queuedTaskCount: null,
    unitStatusCounts: null,
    units: null,
    anomalyLabels: null,
    hasAnomaly: null,
    ...patch,
  });
}

/** 桌面视口 + 只有 1 个活跃项目 ⇒ 完整形态、桌面尺寸。 */
const DESKTOP: ProjectMarkerContext = { activeProjectCount: 1, viewportWidth: 1280 };

const texts = (model: { metrics: readonly { text: string }[] }): string[] =>
  model.metrics.map((metric) => metric.text);
const anomalyOf = (it: ProjectOverviewItem): string | null => projectMarkerModel(it, DESKTOP).anomaly;
const bottomLineOf = (it: ProjectOverviewItem): string => projectMarkerModel(it, DESKTOP).bottomLine;
const sizeOf = (it: ProjectOverviewItem, context: ProjectMarkerContext): { form: string; width: number; height: number } => {
  const { form, width, height } = projectMarkerModel(it, context);
  return { form, width, height };
};

describe('常量表（S4b 照着画的那几个数）', () => {
  test('尺寸表：full 桌面 320×120 / 窄屏 288×104；light 桌面 320×64 / 窄屏 288×64；整张表逐层冻结', () => {
    expect(PROJECT_MARKER_SIZE).toEqual({
      full: { desktop: { width: 320, height: 120 }, narrow: { width: 288, height: 104 } },
      light: { desktop: { width: 320, height: 64 }, narrow: { width: 288, height: 64 } },
    });
    expect(Object.isFrozen(PROJECT_MARKER_SIZE)).toBe(true);
    for (const form of ['full', 'light'] as const) {
      expect(Object.isFrozen(PROJECT_MARKER_SIZE[form])).toBe(true);
      for (const viewport of ['desktop', 'narrow'] as const) {
        expect(Object.isFrozen(PROJECT_MARKER_SIZE[form][viewport])).toBe(true);
      }
    }
  });

  test('阈值：活跃项目数 > 4 进轻量形态；视口宽 ≤ 720 用窄屏尺寸；点阵最多 8 个', () => {
    expect(PROJECT_MARKER_LIGHT_OVERFLOW).toBe(4);
    expect(PROJECT_MARKER_NARROW_VIEWPORT).toBe(720);
    expect(PROJECT_MARKER_AGENT_DOTS_MAX).toBe(8);
  });

  test('点阵五型优先级：executing → failed → idle → completed → offline；恰好是五型、不重复', () => {
    expect(PROJECT_MARKER_AGENT_STATUS_ORDER).toEqual(['executing', 'failed', 'idle', 'completed', 'offline']);
    expect([...PROJECT_MARKER_AGENT_STATUS_ORDER].sort()).toEqual(['completed', 'executing', 'failed', 'idle', 'offline']);
    expect(Object.keys(STATUS_COLORS).sort()).toEqual([...PROJECT_MARKER_AGENT_STATUS_ORDER].sort());
  });
});

describe('规则 1：形态与屏幕尺寸', () => {
  test('4 个活跃项目仍是 full；5 个才是 light', () => {
    const four: ProjectMarkerContext = { activeProjectCount: 4, viewportWidth: 1280 };
    const five: ProjectMarkerContext = { activeProjectCount: 5, viewportWidth: 1280 };
    expect(projectMarkerModel(item(), four).form).toBe('full');
    expect(projectMarkerModel(item(), five).form).toBe('light');
    // 阈值就是常量本身：常量改了这两条跟着走，仓里不留第二个 4
    expect(projectMarkerModel(item(), { ...four, activeProjectCount: PROJECT_MARKER_LIGHT_OVERFLOW }).form).toBe('full');
    expect(projectMarkerModel(item(), { ...five, activeProjectCount: PROJECT_MARKER_LIGHT_OVERFLOW + 1 }).form).toBe('light');
  });

  test('0 个活跃项目也是 full（阈值是「超过」不是「达到」）', () => {
    expect(projectMarkerModel(item(), { activeProjectCount: 0, viewportWidth: 1280 }).form).toBe('full');
  });

  test('full：桌面 320×120；窄屏（视口宽 ≤ 720）288×104', () => {
    expect(sizeOf(item(), { activeProjectCount: 1, viewportWidth: 1280 })).toEqual({ form: 'full', width: 320, height: 120 });
    expect(sizeOf(item(), { activeProjectCount: 1, viewportWidth: 721 })).toEqual({ form: 'full', width: 320, height: 120 });
    // 边界：恰好 720 已是窄屏
    expect(sizeOf(item(), { activeProjectCount: 1, viewportWidth: 720 })).toEqual({ form: 'full', width: 288, height: 104 });
    expect(sizeOf(item(), { activeProjectCount: 1, viewportWidth: 360 })).toEqual({ form: 'full', width: 288, height: 104 });
  });

  test('light：桌面 320×64；窄屏 288×64', () => {
    expect(sizeOf(item(), { activeProjectCount: 5, viewportWidth: 1280 })).toEqual({ form: 'light', width: 320, height: 64 });
    expect(sizeOf(item(), { activeProjectCount: 9, viewportWidth: 720 })).toEqual({ form: 'light', width: 288, height: 64 });
  });

  test('轻量形态下其余槽位照常给值（画不画由 S4b 按形态决定，模型不替它删信息）', () => {
    const light = projectMarkerModel(item(), { activeProjectCount: 5, viewportWidth: 1280 });
    expect(texts(light)).toEqual(['在办 4', '待办 2']);
    expect(light.agentStatuses).toEqual(['executing']);
    expect(light.bottomLine).toBe('目录 正常 · 点击进入');
  });
});

describe('规则 2、3：活跃竖条与在办 / 待办胶囊', () => {
  test('当前副本全 0：active false ⇒ 竖条 false（不是 null）；在办 0 / 待办 0 照实写 0；无异常 ⇒ 不画', () => {
    const model = projectMarkerModel(
      item({
        active: false,
        activeTaskCount: 0,
        queuedTaskCount: 0,
        unitStatusCounts: { idle: 0, executing: 0, failed: 0, completed: 0, offline: 0 },
        units: [],
      }),
      DESKTOP,
    );
    expect(model.activeStrip).toBe(false);
    expect(model.metrics.map((metric) => metric.value)).toEqual([0, 0]);
    expect(texts(model)).toEqual(['在办 0', '待办 0']);
    expect(model.anomaly).toBeNull();
  });

  test('当前副本有值：active true、在办 4、待办 2、异常分项「服务异常」', () => {
    const model = projectMarkerModel(item({ anomalyLabels: ['服务异常'], hasAnomaly: true }), DESKTOP);
    expect(model.activeStrip).toBe(true);
    expect(texts(model)).toEqual(['在办 4', '待办 2']);
    expect(model.anomaly).toBe('服务异常');
  });

  test('metrics 恒两项、顺序固定 [activeTasks, queuedTasks]；元组与每一项都冻结', () => {
    const model = projectMarkerModel(item({ activeTaskCount: 11, queuedTaskCount: 0 }), DESKTOP);
    expect(model.metrics).toHaveLength(2);
    expect(model.metrics.map((metric) => metric.key)).toEqual(['activeTasks', 'queuedTasks']);
    expect(model.metrics[0]).toEqual({ key: 'activeTasks', value: 11, text: '在办 11' });
    expect(model.metrics[1]).toEqual({ key: 'queuedTasks', value: 0, text: '待办 0' });
    expect(Object.isFrozen(model.metrics)).toBe(true);
    model.metrics.forEach((metric) => expect(Object.isFrozen(metric)).toBe(true));
  });

  test('未知（null）⇒「在办 —」「待办 —」（U+2014 破折号，不是连字符）；value 保留 null，不洗成 0', () => {
    const model = projectMarkerModel(item({ activeTaskCount: null, queuedTaskCount: null }), DESKTOP);
    expect(texts(model)).toEqual(['在办 —', '待办 —']);
    expect(model.metrics.map((metric) => metric.value)).toEqual([null, null]);
    expect(model.metrics[0].text).toBe(`在办 ${'\u2014'}`);
    expect(model.metrics[0].text.codePointAt(3)).toBe(0x2014);
    expect(model.metrics.map((metric) => metric.text)).not.toContain('在办 0');
  });

  test('active 为 null ⇒ 竖条 null（不画），不变成 false（false 是「已知不活跃」，要画灰竖条）', () => {
    expect(projectMarkerModel(item({ active: null }), DESKTOP).activeStrip).toBeNull();
    expect(projectMarkerModel(item({ active: false }), DESKTOP).activeStrip).toBe(false);
    expect(projectMarkerModel(item({ active: true }), DESKTOP).activeStrip).toBe(true);
  });
});

describe('规则 4：异常胶囊', () => {
  test('anomalyLabels 三项 ⇒ 用「 · 」按序连接：目录丢失 · 服务异常 · 待审批', () => {
    expect(anomalyOf(item({ anomalyLabels: ['目录丢失', '服务异常', '待审批'], hasAnomaly: true })))
      .toBe('目录丢失 · 服务异常 · 待审批');
  });

  test('anomalyLabels 两项 ⇒ 仍按给定顺序连接，不补缺席项、不重排', () => {
    expect(anomalyOf(item({ anomalyLabels: ['目录丢失', '待审批'], hasAnomaly: true }))).toBe('目录丢失 · 待审批');
    expect(anomalyOf(item({ anomalyLabels: ['服务异常'], hasAnomaly: true }))).toBe('服务异常');
  });

  test('anomalyLabels: []（当前副本、已知无异常）⇒ anomaly null：0 值不占位', () => {
    expect(anomalyOf(item({ anomalyLabels: [], hasAnomaly: false }))).toBeNull();
  });

  test('anomalyLabels 为 null 时只看汇总位：hasAnomaly true ⇒「异常」（不编造分项）；false ⇒ null；null ⇒「异常 未知」', () => {
    expect(anomalyOf(cachedItem({ hasAnomaly: true }))).toBe('异常');
    expect(anomalyOf(cachedItem({ hasAnomaly: false }))).toBeNull();
    expect(anomalyOf(uncachedItem({ hasAnomaly: null }))).toBe('异常 未知');
    // 目录探测为真时桥接层会把汇总位顶成 true：文案仍只是「异常」，分项不猜
    expect(anomalyOf(uncachedItem({ hasAnomaly: true, directoryMissing: true }))).toBe('异常');
  });

  test('anomalyLabels 优先于汇总位：分项齐全时汇总位说什么都不影响文案', () => {
    expect(anomalyOf(item({ anomalyLabels: ['待审批'], hasAnomaly: false }))).toBe('待审批');
    expect(anomalyOf(item({ anomalyLabels: [], hasAnomaly: null }))).toBeNull();
  });
});

describe('规则 5：Agent 点阵', () => {
  test('10 个单位 ⇒ 8 个点，顺序 executing → failed → idle → completed → offline；agentOverflow 2', () => {
    // 输入顺序故意打乱（离线 / 完成 / 空闲排在最前），看模型是否按优先级重排
    const model = projectMarkerModel(
      item({
        units: unitsOf('offline', 'completed', 'idle', 'failed', 'offline', 'executing', 'completed', 'idle', 'completed', 'offline'),
      }),
      DESKTOP,
    );
    expect(model.agentStatuses).toEqual([
      'executing', 'failed', 'idle', 'idle', 'completed', 'completed', 'completed', 'offline',
    ]);
    expect([...new Set(model.agentStatuses)]).toEqual(['executing', 'failed', 'idle', 'completed', 'offline']);
    expect(model.agentOverflow).toBe(2);
    expect(model.agentEmpty).toBe(false);
  });

  test('最多 8 个点：恰好 8 个 ⇒ 溢出 0；9 个 ⇒ 溢出 1，且被截掉的是排在最后的同型', () => {
    const eight = projectMarkerModel(
      item({ units: unitsOf('executing', 'failed', 'idle', 'completed', 'offline', 'idle', 'failed', 'executing') }),
      DESKTOP,
    );
    expect(eight.agentStatuses).toHaveLength(PROJECT_MARKER_AGENT_DOTS_MAX);
    expect(eight.agentStatuses).toEqual(['executing', 'executing', 'failed', 'failed', 'idle', 'idle', 'completed', 'offline']);
    expect(eight.agentOverflow).toBe(0);

    const nine = projectMarkerModel(
      item({ units: unitsOf('executing', 'executing', 'executing', 'failed', 'failed', 'failed', 'idle', 'idle', 'idle') }),
      DESKTOP,
    );
    expect(nine.agentStatuses).toEqual(['executing', 'executing', 'executing', 'failed', 'failed', 'failed', 'idle', 'idle']);
    expect(nine.agentOverflow).toBe(1);
  });

  test('点阵只认单位摘要上已判好的 status；入参数组不被重排；结果是冻结的新数组', () => {
    const units = unitsOf('offline', 'executing', 'idle');
    const model = projectMarkerModel(item({ units }), DESKTOP);
    expect(model.agentStatuses).toEqual(['executing', 'idle', 'offline']);
    expect(units.map((entry) => entry.status)).toEqual(['offline', 'executing', 'idle']);
    expect(Object.isFrozen(model.agentStatuses)).toBe(true);
    expect(model.agentStatuses).not.toBe(units);
  });

  test('0 个单位（当前副本）⇒ agentEmpty true；点阵是冻结的空数组；溢出 0', () => {
    const model = projectMarkerModel(item({ units: [] }), DESKTOP);
    expect(model.agentEmpty).toBe(true);
    expect(model.agentStatuses).toEqual([]);
    expect(Object.isFrozen(model.agentStatuses)).toBe(true);
    expect(model.agentOverflow).toBe(0);
  });

  test('单位未知（units: null）⇒ 点阵 null、agentOverflow 0、agentEmpty false（未知 ≠ 没有）', () => {
    for (const it of [cachedItem(), uncachedItem()]) {
      const model = projectMarkerModel(it, DESKTOP);
      expect(model.agentStatuses).toBeNull();
      expect(model.agentOverflow).toBe(0);
      expect(model.agentEmpty).toBe(false);
    }
  });
});

describe('规则 6：底部行', () => {
  test('非当前副本、有缓存摘要 ⇒「目录 正常 · 点击进入 · 待办 未记录」', () => {
    expect(bottomLineOf(cachedItem())).toBe('目录 正常 · 点击进入 · 待办 未记录');
  });

  test('连缓存都没有 ⇒「目录 正常 · 点击进入 · 活跃 · 在办 · 待办 未记录」', () => {
    expect(bottomLineOf(uncachedItem())).toBe('目录 正常 · 点击进入 · 活跃 · 在办 · 待办 未记录');
  });

  test('已归档且全未知 ⇒「已归档 · 不可进入 · 活跃 · 在办 · 待办 未记录」', () => {
    expect(bottomLineOf(uncachedItem({ archived: true }))).toBe('已归档 · 不可进入 · 活跃 · 在办 · 待办 未记录');
  });

  test('目录丢失 ⇒「目录 丢失 · 不可进入」；已归档优先于目录丢失', () => {
    expect(bottomLineOf(cachedItem({ directoryMissing: true, hasAnomaly: true }))).toBe('目录 丢失 · 不可进入 · 待办 未记录');
    expect(bottomLineOf(item({ directoryMissing: true }))).toBe('目录 丢失 · 不可进入');
    expect(bottomLineOf(item({ archived: true, directoryMissing: true }))).toBe('已归档 · 不可进入');
  });

  test('全部已知 ⇒ 只有进入语义，不拼「未记录」', () => {
    expect(bottomLineOf(item())).toBe('目录 正常 · 点击进入');
    expect(bottomLineOf(item({ active: false, activeTaskCount: 0, queuedTaskCount: 0 }))).toBe('目录 正常 · 点击进入');
  });

  test('未记录段按 活跃 → 在办 → 待办 的顺序，只列值为 null 的那几项', () => {
    expect(bottomLineOf(item({ active: null }))).toBe('目录 正常 · 点击进入 · 活跃 未记录');
    expect(bottomLineOf(item({ activeTaskCount: null }))).toBe('目录 正常 · 点击进入 · 在办 未记录');
    expect(bottomLineOf(item({ queuedTaskCount: null }))).toBe('目录 正常 · 点击进入 · 待办 未记录');
    expect(bottomLineOf(item({ active: null, activeTaskCount: null }))).toBe('目录 正常 · 点击进入 · 活跃 · 在办 未记录');
    expect(bottomLineOf(item({ active: null, queuedTaskCount: null }))).toBe('目录 正常 · 点击进入 · 活跃 · 待办 未记录');
    expect(bottomLineOf(item({ activeTaskCount: null, queuedTaskCount: null }))).toBe('目录 正常 · 点击进入 · 在办 · 待办 未记录');
  });
});

describe('标题', () => {
  test('复用 truncateProjectName：12 字以内原样；超过 ⇒ 前 11 字 +「…」', () => {
    expect(projectMarkerModel(item({ projectName: 'Alpha' }), DESKTOP).title).toBe('Alpha');
    expect(projectMarkerModel(item({ projectName: 'ABCDEFGHIJKL' }), DESKTOP).title).toBe('ABCDEFGHIJKL');
    expect(projectMarkerModel(item({ projectName: 'ABCDEFGHIJKLM' }), DESKTOP).title).toBe('ABCDEFGHIJK…');
    // 按码点截断（Array.from），不是按 UTF-16 码元
    expect(projectMarkerModel(item({ projectName: '一'.repeat(12) }), DESKTOP).title).toBe('一'.repeat(12));
    expect(projectMarkerModel(item({ projectName: '一'.repeat(13) }), DESKTOP).title).toBe(`${'一'.repeat(11)}…`);
    expect(projectMarkerModel(item({ projectName: '  Alpha  ' }), DESKTOP).title).toBe('Alpha');
    expect(projectMarkerModel(item({ projectName: '   ' }), DESKTOP).title).toBe('未命名项目');
  });
});

describe('规则 7：纯函数与冻结', () => {
  test('不改入参：item 与 context 调用前后深相等（单位数组的顺序与元素引用都不动）', () => {
    const input = item({
      active: null,
      units: unitsOf('offline', 'executing', 'idle', 'failed'),
      anomalyLabels: ['服务异常'],
    });
    const context: ProjectMarkerContext = { activeProjectCount: 5, viewportWidth: 375 };
    const itemBefore = JSON.parse(JSON.stringify(input));
    const contextBefore = { ...context };
    const unitsBefore = [...(input.units ?? [])];
    // 夹具是可变对象 —— 入参本身没被冻结，「函数没去改它」才证明得了
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.units)).toBe(false);

    projectMarkerModel(input, context);

    expect(input).toEqual(itemBefore);
    expect(context).toEqual(contextBefore);
    expect(input.units).toEqual(unitsBefore);
    (input.units ?? []).forEach((entry, index) => expect(entry).toBe(unitsBefore[index]));
  });

  test('返回对象冻结；metrics 元组与每一项、agentStatuses 冻结', () => {
    const model = projectMarkerModel(item({ units: unitsOf('idle', 'executing') }), DESKTOP);
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model.metrics)).toBe(true);
    model.metrics.forEach((metric) => expect(Object.isFrozen(metric)).toBe(true));
    expect(Object.isFrozen(model.agentStatuses)).toBe(true);
  });

  test('同一入参调用两次结果深相等（没有隐藏状态）；但每次都是新对象（调用方改不到别人）', () => {
    const it = item({ units: unitsOf('idle', 'failed') });
    const first = projectMarkerModel(it, DESKTOP);
    const second = projectMarkerModel(it, DESKTOP);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.metrics).not.toBe(second.metrics);
  });
});

describe('接缝：真实 projectOverviewItems 的产物直接喂进模型（桥接层 DTO → 标记模型）', () => {
  test('当前副本 / 有缓存摘要 / 连缓存都没有：三条总览项各得其所，未知项一路保持未知', () => {
    const instance = (instanceId: string, patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView => ({
      instanceId,
      projectId: `spx_${instanceId}`,
      path: `/work/${instanceId}`,
      title: `${instanceId} 标题`,
      lastOpenedAt: 1,
      pinned: false,
      archived: false,
      status: 'idle',
      ...patch,
    });
    const task = (id: string, characterId: string, status: CharacterTask['status']): CharacterTask => ({
      id,
      characterId,
      prompt: id,
      status,
      createdAt: 9_999,
      startedAt: status === 'queued' ? null : 9_999,
      endedAt: null,
      output: '',
      instanceId: 'wsp_a',
    });
    const unitView = (id: string, characterId: string, status: UnitView['status']): UnitView => ({
      id,
      name: id,
      status,
      missionId: null,
      power: 1,
      characterId,
      instanceId: 'wsp_a',
    });

    const items = projectOverviewItems({
      ...createInitialState(),
      activeInstanceId: 'wsp_a',
      projects: [
        { id: 'spx_wsp_a', name: 'Alpha', description: '', formatVersion: 1 },
        { id: 'spx_wsp_b', name: 'Beta', description: '', formatVersion: 1 },
        { id: 'spx_wsp_c', name: 'Gamma', description: '', formatVersion: 1 },
      ],
      projectInstances: [
        instance('wsp_a'),
        instance('wsp_b', { overview: { active: false, activeTaskCount: 7, hasAnomaly: true, directoryMissing: false } }),
        instance('wsp_c'),
      ],
      units: [unitView('unit_a_busy', 'ch_a', 'busy'), unitView('unit_a_idle', 'ch_b', 'idle')],
      tasks: [
        task('a_q_1', 'ch_b', 'queued'),
        task('a_q_2', 'ch_b', 'queued'),
        task('a_r_1', 'ch_a', 'running'),
        task('a_ap_1', 'ch_a', 'awaiting_approval'),
      ],
    }, 10_000);
    const activeProjectCount = items.filter((it) => it.active === true).length;
    const [current, cached, unknown] = items.map((it) =>
      projectMarkerModel(it, { activeProjectCount, viewportWidth: 1280 }));

    // 当前副本：在办 4（排队 2 + 进行中 1 + 待审批 1）、待办 2；点阵 在干活 → 空闲；异常分项齐全
    expect(activeProjectCount).toBe(1);
    expect([current.form, cached.form, unknown.form]).toEqual(['full', 'full', 'full']);
    expect(current).toMatchObject({
      title: 'Alpha',
      activeStrip: true,
      anomaly: '待审批',
      agentStatuses: ['executing', 'idle'],
      agentOverflow: 0,
      agentEmpty: false,
      bottomLine: '目录 正常 · 点击进入',
    });
    expect(texts(current)).toEqual(['在办 4', '待办 2']);
    // 非当前副本、有缓存摘要：活跃 / 在办 / 汇总异常位照缓存；待办、单位、分项未知
    expect(cached).toMatchObject({
      title: 'Beta',
      activeStrip: false,
      anomaly: '异常',
      agentStatuses: null,
      agentOverflow: 0,
      agentEmpty: false,
      bottomLine: '目录 正常 · 点击进入 · 待办 未记录',
    });
    expect(texts(cached)).toEqual(['在办 7', '待办 —']);
    // 连缓存都没有：除目录探测外全部未知
    expect(unknown).toMatchObject({
      title: 'Gamma',
      activeStrip: null,
      anomaly: '异常 未知',
      agentStatuses: null,
      agentOverflow: 0,
      agentEmpty: false,
      bottomLine: '目录 正常 · 点击进入 · 活跃 · 在办 · 待办 未记录',
    });
    expect(texts(unknown)).toEqual(['在办 —', '待办 —']);
  });
});
