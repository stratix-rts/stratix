/**
 * 用例职责：钉住「项目类型包」的**数据形状层**行为 —— 合法包放行、坏包逐条拒收（错误指明字段）、
 *   缺省一律落「通用工坊」且不抛。
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I（:583 起）——
 *   硬约束「包只含三样」（任务类型词表 / 设施配方 / 成果查看）+ §I.1 数据形状 + §I 缺省口径「通用工坊」。
 * 边界：本单**不接线** —— 这里只测纯数据形状与纯函数，不碰 runtime / world / gateway。
 */

import {
  DEFAULT_SLOT_CAPACITY,
  FALLBACK_FACILITY_ID,
  FALLBACK_FACILITY_LABEL,
  defaultProjectTypePack,
  resolveKindOrFallback,
  resolvePackOrDefault,
  validateProjectTypePack,
  type BuildingRecipe,
  type FacilityDef,
  type ProjectTypePack,
  type ViewerDef,
} from '../project-pack';

const RECIPE: BuildingRecipe = {
  packId: 'dev',
  facilityId: 'machine-room',
  layers: {
    base: { itemId: 'base', variant: 'a' },
    wall: { itemId: 'wall', variant: 'a' },
    opening: { itemId: 'opening', variant: 'a' },
    roof: { itemId: 'roof', variant: 'a' },
    dress: { itemId: 'dress', variant: 'a' },
    state: { itemId: 'state', variant: 'a' },
  },
  anchor: { doorX: 24, roofY: 0, signX: 40, signY: 16 },
  footprintPx: 48,
  framePx: { w: 64, h: 80 },
};

const FACILITY: FacilityDef = {
  id: 'machine-room',
  label: '机房',
  servesKinds: ['code'],
  order: 0,
  slotCapacity: 4,
  recipe: RECIPE,
};

const VIEWER: ViewerDef = {
  id: 'report',
  label: '报告渲染',
  match: { mime: ['text/html'] },
  open: 'report-render',
};

const VALID_PACK: ProjectTypePack = {
  id: 'dev',
  name: '开发包',
  version: '1',
  kinds: [
    { kind: 'code', label: '写代码' },
    { kind: 'test', label: '跑测试', icon: 'flask' },
  ],
  facilities: [FACILITY],
  viewers: [VIEWER],
};

/** 顶层字段改写（其余保持合法）—— 造坏包用。 */
function packWith(overrides: Record<string, unknown>): unknown {
  return { ...VALID_PACK, ...overrides };
}

describe('validateProjectTypePack：合法包放行', () => {
  test('合法包通过，且不产生任何错误', () => {
    const result = validateProjectTypePack(VALID_PACK);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.pack?.id).toBe('dev');
    expect(result.pack?.kinds).toHaveLength(2);
  });

  test('slotCapacity 缺省 = 4（缺省合法）', () => {
    const pack = packWith({
      facilities: [{ ...FACILITY, slotCapacity: undefined }],
    });
    const result = validateProjectTypePack(pack);
    expect(result.ok).toBe(true);
    expect(result.pack?.facilities[0].slotCapacity).toBe(DEFAULT_SLOT_CAPACITY);
  });

  test('设施配方 / 成果查看两段缺省 = 空（此时所有 kind 落通用工坊）', () => {
    const result = validateProjectTypePack(
      packWith({ facilities: undefined, viewers: undefined }),
    );
    expect(result.ok).toBe(true);
    expect(result.pack?.facilities).toEqual([]);
    expect(result.pack?.viewers).toEqual([]);
  });
});

describe('validateProjectTypePack：坏包逐条拒收（错误指明字段）', () => {
  const BAD_CASES: readonly (readonly [string, unknown, string, string])[] = [
    ['缺 id', packWith({ id: undefined }), 'id', 'missing_field'],
    ['缺 name', packWith({ name: undefined }), 'name', 'missing_field'],
    ['缺 version', packWith({ version: undefined }), 'version', 'missing_field'],
    ['id 为空串', packWith({ id: '  ' }), 'id', 'empty_string'],
    ['空任务类型词表', packWith({ kinds: [] }), 'kinds', 'empty_list'],
    ['词表缺 kind 字段', packWith({ kinds: [{ label: '写代码' }] }), 'kinds[0].kind', 'missing_field'],
    ['词表缺 label', packWith({ kinds: [{ kind: 'code' }] }), 'kinds[0].label', 'missing_field'],
    [
      'kind 重复',
      packWith({ kinds: [VALID_PACK.kinds[0], VALID_PACK.kinds[0]] }),
      'kinds[1].kind',
      'duplicate_kind',
    ],
    [
      '设施 servesKinds 悬空（不在本包词表）',
      packWith({ facilities: [{ ...FACILITY, servesKinds: ['nope'] }] }),
      'facilities[0].servesKinds[0]',
      'dangling_kind_reference',
    ],
    [
      '设施缺 id',
      packWith({ facilities: [{ ...FACILITY, id: undefined }] }),
      'facilities[0].id',
      'missing_field',
    ],
    [
      'order 非数',
      packWith({ facilities: [{ ...FACILITY, order: 'first' }] }),
      'facilities[0].order',
      'not_finite_number',
    ],
    [
      'order 非有限数',
      packWith({ facilities: [{ ...FACILITY, order: Number.POSITIVE_INFINITY }] }),
      'facilities[0].order',
      'not_finite_number',
    ],
    [
      'slotCapacity = 0',
      packWith({ facilities: [{ ...FACILITY, slotCapacity: 0 }] }),
      'facilities[0].slotCapacity',
      'not_positive_integer',
    ],
    [
      'slotCapacity 非整数',
      packWith({ facilities: [{ ...FACILITY, slotCapacity: 2.5 }] }),
      'facilities[0].slotCapacity',
      'not_positive_integer',
    ],
    [
      '配方缺一层',
      packWith({
        facilities: [{ ...FACILITY, recipe: { ...RECIPE, layers: { ...RECIPE.layers, roof: undefined } } }],
      }),
      'facilities[0].recipe.layers.roof',
      'missing_layer',
    ],
    [
      '配方 footprintPx 不是 48',
      packWith({
        facilities: [
          { ...FACILITY, recipe: { ...RECIPE, footprintPx: 64 } },
        ],
      }),
      'facilities[0].recipe.footprintPx',
      'invalid_footprint',
    ],
    [
      '成果查看 match 双空',
      packWith({ viewers: [{ ...VIEWER, match: { mime: [], ext: [] } }] }),
      'viewers[0].match',
      'empty_list',
    ],
    [
      '成果查看 match 缺项',
      packWith({ viewers: [{ ...VIEWER, match: {} }] }),
      'viewers[0].match',
      'empty_list',
    ],
    [
      '成果查看 open 非法值',
      packWith({ viewers: [{ ...VIEWER, open: 'open-in-browser' }] }),
      'viewers[0].open',
      'invalid_enum',
    ],
    [
      '包内 id 重复（设施与成果查看同 id）',
      packWith({ facilities: [{ ...FACILITY, id: 'report' }] }),
      'viewers[0].id',
      'duplicate_id',
    ],
  ];

  test.each(BAD_CASES)('%s ⇒ 拒收并指明字段 %s', (_name, pack, path, code) => {
    const result = validateProjectTypePack(pack);
    expect(result.ok).toBe(false);
    expect(result.pack).toBeUndefined();
    const hit = result.errors.find((error) => error.path === path && error.code === code);
    expect(hit).toBeDefined();
    // 错误信息指明字段：文案里必须带出字段路径
    expect(hit?.message).toContain(path);
  });

  test('整包不是对象 ⇒ 拒收，不抛', () => {
    for (const bad of [null, undefined, 42, 'dev', [], true]) {
      const result = validateProjectTypePack(bad);
      expect(result.ok).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  test('一次把多个问题都列出来（不短路、不藏错）', () => {
    const result = validateProjectTypePack(
      packWith({
        id: undefined,
        kinds: [],
        viewers: [{ ...VIEWER, open: 'nope' }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.path)).toEqual(
      expect.arrayContaining(['id', 'kinds', 'viewers[0].open']),
    );
  });
});

describe('resolveKindOrFallback：缺省一律落「通用工坊」且不抛', () => {
  test('kind 在词表里且有设施承接 ⇒ 那个设施（不是回落）', () => {
    const facility = resolveKindOrFallback(VALID_PACK, 'code');
    expect(facility.id).toBe('machine-room');
    expect(facility.label).toBe('机房');
  });

  test('kind 不在词表 ⇒ 通用工坊', () => {
    const facility = resolveKindOrFallback(VALID_PACK, 'nope');
    expect(facility.id).toBe(FALLBACK_FACILITY_ID);
    expect(facility.label).toBe(FALLBACK_FACILITY_LABEL);
    expect(facility.label).toBe('通用工坊');
  });

  test('kind undefined ⇒ 通用工坊', () => {
    const facility = resolveKindOrFallback(VALID_PACK, undefined);
    expect(facility.label).toBe('通用工坊');
  });

  test('整包缺失 ⇒ 通用工坊', () => {
    const facility = resolveKindOrFallback(undefined, 'code');
    expect(facility.label).toBe('通用工坊');
    expect(facility.recipe.packId).toBe(defaultProjectTypePack().id);
  });

  test('坏包 ⇒ 通用工坊（不抛）', () => {
    const facility = resolveKindOrFallback(packWith({ id: undefined }), 'code');
    expect(facility.label).toBe('通用工坊');
  });

  test('三个缺省口都**不抛**', () => {
    expect(() => resolveKindOrFallback(VALID_PACK, 'nope')).not.toThrow();
    expect(() => resolveKindOrFallback(VALID_PACK, undefined)).not.toThrow();
    expect(() => resolveKindOrFallback(undefined, undefined)).not.toThrow();
  });

  test('**绝不从 prompt 猜类型**：kind 是空白串也落通用工坊', () => {
    expect(resolveKindOrFallback(VALID_PACK, '   ').label).toBe('通用工坊');
  });

  test('回落设施自带工位数缺省 4 与占位配方（占地恒 48）', () => {
    const facility = resolveKindOrFallback(VALID_PACK, 'nope');
    expect(facility.slotCapacity).toBe(DEFAULT_SLOT_CAPACITY);
    expect(facility.recipe.footprintPx).toBe(48);
  });
});

describe('resolvePackOrDefault：坏包回落内置缺省包', () => {
  test('合法包原样返回', () => {
    expect(resolvePackOrDefault(VALID_PACK).id).toBe('dev');
  });

  test('坏包 / 缺包 ⇒ 内置缺省包（不抛）', () => {
    for (const bad of [undefined, null, 42, packWith({ kinds: [] })]) {
      const resolved = resolvePackOrDefault(bad);
      expect(resolved.id).toBe(defaultProjectTypePack().id);
      expect(validateProjectTypePack(resolved).ok).toBe(true);
    }
  });

  test('内置缺省包本身是**合法包**（回落不产出坏数据）', () => {
    const result = validateProjectTypePack(defaultProjectTypePack());
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
