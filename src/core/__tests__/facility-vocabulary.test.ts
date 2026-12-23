import {
  facilityTypeForKind,
  stationSemanticsFor,
  type FacilityStationSemantics,
  type FacilityType,
} from '../facility-vocabulary';
// 拆仓段三c（task_1798043183987_34）：对账基准从 src/world 检出改指 core 正本 ——
//   world 侧 objects/task-building 的 facilityTypeForKind 本就是本文件的再导出
//   （同一模块实例），同一性断言（toBe）语义零变化。
import { facilityTypeForKind as worldFacilityTypeForKind } from '../facility-vocabulary';

const WORKSHOP_SEMANTICS: FacilityStationSemantics = {
  station: '施工工位',
  activity: '干活',
};

const FACILITY_TYPES: readonly FacilityType[] = [
  'workshop',
  'library',
  'laboratory',
  'studio',
];

const OLD_FACILITY_CASES: readonly (readonly [string | undefined, FacilityType])[] = [
  ['research', 'library'],
  ['writing', 'library'],
  ['teaching', 'library'],
  ['test', 'laboratory'],
  ['testing', 'laboratory'],
  ['review', 'laboratory'],
  ['design', 'studio'],
  ['art', 'studio'],
  ['general', 'workshop'],
  ['development', 'workshop'],
  ['unknown', 'workshop'],
  ['', 'workshop'],
  [undefined, 'workshop'],
];

const VALID_SEMANTIC_CASES: readonly (readonly [
  FacilityType,
  string | undefined,
  FacilityStationSemantics,
])[] = [
  ['workshop', 'general', WORKSHOP_SEMANTICS],
  ['library', 'research', { station: '调研工位', activity: '调研' }],
  ['library', 'writing', { station: '写作工位', activity: '写作' }],
  ['library', 'teaching', { station: '教学工位', activity: '教学' }],
  ['laboratory', 'test', { station: '测试工位', activity: '测试' }],
  ['laboratory', 'testing', { station: '测试工位', activity: '测试' }],
  ['laboratory', 'review', { station: '评审工位', activity: '评审' }],
  ['studio', 'design', { station: '设计工位', activity: '设计' }],
  ['studio', 'art', { station: '美术工位', activity: '美术' }],
];

describe('facilityTypeForKind：迁移与 world 再导出零漂移', () => {
  test.each(OLD_FACILITY_CASES)('kind=%p 仍返回 %s', (kind, expected) => {
    expect(facilityTypeForKind(kind)).toBe(expected);
    expect(worldFacilityTypeForKind(kind)).toBe(expected);
  });

  test('world 再导出与 core 是同一个函数', () => {
    expect(worldFacilityTypeForKind).toBe(facilityTypeForKind);
  });
});

describe('stationSemanticsFor：设施 × kind 的确定语义', () => {
  test.each(VALID_SEMANTIC_CASES)(
    '%s × %s 永远返回同一语义',
    (facilityType, kind, expected) => {
      const first = stationSemanticsFor(facilityType, kind);
      expect(first).toEqual(expected);
      expect(stationSemanticsFor(facilityType, kind)).toEqual(first);
      expect(stationSemanticsFor(facilityType, kind)).toBe(first);
    }
  );

  test.each(FACILITY_TYPES)('未知 kind × %s 回工坊通用语义', (facilityType) => {
    expect(stationSemanticsFor(facilityType, 'not-a-kind')).toEqual(WORKSHOP_SEMANTICS);
  });

  test.each(VALID_SEMANTIC_CASES.filter(([facility]) => facility !== 'workshop'))(
    '已知 kind 但设施不匹配：%s × %s 回工坊通用语义',
    (facilityType, kind) => {
      for (const wrongFacility of FACILITY_TYPES.filter((item) => item !== facilityType)) {
        expect(stationSemanticsFor(wrongFacility, kind)).toEqual(WORKSHOP_SEMANTICS);
      }
    }
  );

  test.each([
    ['castle', 'research'],
    ['castle', undefined],
    [undefined, 'research'],
    [undefined, undefined],
  ])('未知或缺失设施：%s × %s 回工坊通用语义且不抛错', (facilityType, kind) => {
    expect(() => stationSemanticsFor(facilityType, kind)).not.toThrow();
    expect(stationSemanticsFor(facilityType, kind)).toEqual(WORKSHOP_SEMANTICS);
  });
});
