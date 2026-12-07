import {
  GapLedgerReadError,
  aggregateGapEvents,
  gapLedgerKey,
  parseGapLedgerText,
  sanitizeGapRejection,
  serializeGapEvent,
  type GapEvent,
  type GapRejectionInput,
  type GapSurface,
} from '../services/gap-ledger';

const REJECTION: GapRejectionInput = {
  surface: 'mcp',
  tool: 'mission_start',
  code: 'unknown_character',
};

function event(overrides: Partial<GapRejectionInput> & { at?: number } = {}): GapEvent {
  return sanitizeGapRejection({ ...REJECTION, ...overrides });
}

describe('缺口账本脱敏', () => {
  it('不记正文：只留白名单字段的值与全部入参名', () => {
    const sanitized = sanitizeGapRejection({
      surface: 'mcp',
      tool: 'mission_start',
      code: 'unknown_character',
      args: {
        character_id: 'unit_a',
        mission_id: 'mission_1',
        prompt: '实现并验证 ' + '长'.repeat(300),
        title: 'x',
        brief: {},
        api_key: 'sk-abc',
        source: 'autopilot',
      },
    });

    expect(sanitized.args).toEqual({ character_id: 'unit_a', mission_id: 'mission_1' });
    expect(sanitized.shape).toBe('api_key,brief,character_id,mission_id,prompt,source,title');

    const dumped = JSON.stringify(sanitized);
    expect(dumped).not.toContain('长');
    expect(dumped).not.toContain('sk-abc');
    expect(dumped).not.toContain('实现并验证');
  });

  it('值的取舍：像正文 / 非法值不进 args，但字段名仍在 shape 里', () => {
    const sanitized = sanitizeGapRejection({
      ...REJECTION,
      args: {
        driver: 'a b',
        mission_id: 'x'.repeat(81),
        priority: Number.NaN,
        target_character_id: { nested: 1 },
        session_id: ['a'],
        task_id: null,
        wip_limit: 3,
        limit: false,
        parent_id: '',
      },
    });

    expect(sanitized.args).toEqual({ task_id: null, wip_limit: 3, limit: false, parent_id: '' });
    expect(sanitized.shape).toBe(
      'driver,limit,mission_id,parent_id,priority,session_id,target_character_id,task_id,wip_limit'
    );
  });

  it('tool / code 只留安全字符，空的落占位符，超长截断', () => {
    expect(event({ tool: '' }).tool).toBe('<unknown>');
    expect(event({ code: '' }).code).toBe('unknown');
    expect(event({ tool: 'stratix x/y\n' }).tool).toBe('stratix_x_y');
    expect(event({ code: 'stratix x/y\n' }).code).toBe('stratix_x_y');

    const long = 'a'.repeat(70);
    expect(event({ tool: long }).tool).toHaveLength(64);
    expect(event({ code: long }).code).toHaveLength(64);
  });

  it('surface 只有恰好是 hud 才记 hud，其余一律 mcp', () => {
    expect(event({ surface: 'hud' }).surface).toBe('hud');
    expect(event({ surface: 'mcp' }).surface).toBe('mcp');
    expect(event({ surface: 'HUD' as GapSurface }).surface).toBe('mcp');
    expect(event({ surface: 'cli' as GapSurface }).surface).toBe('mcp');
  });

  it('instance_id：显式优先，其次 args.instance_id，非法形状记 null', () => {
    expect(
      event({ instanceId: 'proj-explicit', args: { instance_id: 'proj-args' } }).instance_id
    ).toBe('proj-explicit');
    expect(event({ args: { instance_id: 'proj-args' } }).instance_id).toBe('proj-args');
    expect(event({ instanceId: '../evil' }).instance_id).toBeNull();
    expect(event({ args: { instance_id: '../evil' } }).instance_id).toBeNull();
    expect(event({}).instance_id).toBeNull();
  });

  it('at 缺省或非法时取当前时间', () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(1234);
    try {
      expect(event().at).toBe(1234);
      expect(event({ at: Number.NaN }).at).toBe(1234);
    } finally {
      spy.mockRestore();
    }
  });

  it('args 缺省或不是对象时 args 为空、shape 为空串', () => {
    expect(event({ args: undefined }).args).toEqual({});
    expect(event({ args: undefined }).shape).toBe('');
    const arrayArgs = [] as unknown as Record<string, unknown>;
    expect(event({ args: arrayArgs }).args).toEqual({});
    expect(event({ args: arrayArgs }).shape).toBe('');
  });
});

describe('缺口账本序列化与解析', () => {
  it('序列化以换行收尾，且能逐字段还原', () => {
    const original = event({ args: { mission_id: 'mission_1' }, at: 42 });
    const line = serializeGapEvent(original);

    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual(original);
  });

  it('解析：空文本 0 条；两行 2 条', () => {
    expect(parseGapLedgerText('')).toEqual({ events: [], truncatedTail: false });

    const first = event({ at: 1 });
    const second = event({ code: 'mission_not_found', at: 2 });
    const parsed = parseGapLedgerText(`${serializeGapEvent(first)}${serializeGapEvent(second)}`);

    expect(parsed.truncatedTail).toBe(false);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0]).toEqual(first);
    expect(parsed.events[1]).toEqual(second);
  });

  it('解析：末行没有换行 = 写入中途被杀，跳过并标 truncatedTail', () => {
    const first = event({ at: 1 });
    const second = event({ code: 'mission_not_found', at: 2 });
    const text = `${serializeGapEvent(first)}${serializeGapEvent(second).trimEnd()}`;
    const parsed = parseGapLedgerText(text);

    expect(parsed.truncatedTail).toBe(true);
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]).toEqual(first);
  });

  it('解析：空行 / 非 JSON / 形状不对都抛 GapLedgerReadError 并带行号', () => {
    const first = event({ at: 1 });
    const second = event({ code: 'mission_not_found', at: 2 });

    const blankLine = `${serializeGapEvent(first)}\n${serializeGapEvent(second)}`;
    expect(() => parseGapLedgerText(blankLine)).toThrow(GapLedgerReadError);
    try {
      parseGapLedgerText(blankLine);
    } catch (error) {
      expect((error as GapLedgerReadError).line).toBe(2);
    }

    expect(() => parseGapLedgerText('not json\n')).toThrow(GapLedgerReadError);
    try {
      parseGapLedgerText('not json\n');
    } catch (error) {
      expect((error as GapLedgerReadError).line).toBe(1);
    }

    const badSurface = `${JSON.stringify({ ...first, surface: 'cli' })}\n`;
    expect(() => parseGapLedgerText(badSurface)).toThrow(GapLedgerReadError);
    try {
      parseGapLedgerText(badSurface);
    } catch (error) {
      expect((error as GapLedgerReadError).line).toBe(1);
    }
  });
});

describe('缺口账本聚合', () => {
  const sameKey = (at: number, instanceId?: string): GapEvent =>
    event({ at, args: { mission_id: 'mission_1' }, instanceId });
  const otherKey = (at: number): GapEvent =>
    event({ at, code: 'mission_not_found', args: { mission_id: 'mission_1' } });

  it('按面 + 工具 + 码 + 形状计数，count 降序', () => {
    const entries = aggregateGapEvents([
      sameKey(10),
      sameKey(20),
      sameKey(30),
      otherKey(40),
    ]).entries;

    expect(entries).toHaveLength(2);
    expect(entries[0].count).toBe(3);
    expect(entries[0].key).toBe('mcp|mission_start|unknown_character|mission_id');
    expect(entries[1].count).toBe(1);
    expect(entries[1].key).toBe('mcp|mission_start|mission_not_found|mission_id');
    expect(entries[0].first_seen_at).toBe(10);
    expect(entries[0].last_seen_at).toBe(30);
  });

  it('count 相同时 last_seen_at 新的在前', () => {
    const entries = aggregateGapEvents([
      event({ at: 100, code: 'aaa' }),
      event({ at: 200, code: 'bbb' }),
    ]).entries;

    expect(entries).toHaveLength(2);
    expect(entries[0].last_seen_at).toBe(200);
    expect(entries[0].code).toBe('bbb');
  });

  it('每个键只留最近 3 条样例', () => {
    const entries = aggregateGapEvents([
      sameKey(10),
      sameKey(20),
      sameKey(30),
      sameKey(40),
    ]).entries;

    expect(entries).toHaveLength(1);
    expect(entries[0].samples).toHaveLength(3);
    expect(entries[0].samples.map((sample) => sample.at)).toEqual([20, 30, 40]);
  });

  it('limit：给 1 只回 1 条，给 999 最多 50 条，给 0 回 10 条', () => {
    const many: GapEvent[] = [];
    for (let index = 0; index < 60; index += 1) {
      many.push(event({ at: index, tool: `tool_${index}` }));
    }

    expect(aggregateGapEvents(many, { limit: 1 }).entries).toHaveLength(1);
    expect(aggregateGapEvents(many, { limit: 999 }).entries).toHaveLength(50);
    expect(aggregateGapEvents(many, { limit: 0 }).entries).toHaveLength(10);
  });

  it('按实例过滤：null 与本实例都保留，别实例丢掉', () => {
    const entries = aggregateGapEvents(
      [
        event({ at: 10, instanceId: null }),
        event({ at: 20, instanceId: 'proj-a' }),
        event({ at: 30, instanceId: 'proj-b' }),
      ],
      { instanceId: 'proj-a' }
    ).entries;

    expect(entries).toHaveLength(1);
    expect(entries[0].count).toBe(2);
  });

  it('file 事实原样透传（按实例过滤后也不变）', () => {
    const file = { events: 99, bytes: 1234, truncated_tail: true };
    const aggregate = aggregateGapEvents(
      [event({ at: 10, instanceId: 'proj-a' }), event({ at: 20, instanceId: 'proj-b' })],
      { file, instanceId: 'proj-a' }
    );

    expect(aggregate.file).toEqual(file);
    expect(aggregate.file.events).toBe(99);
    expect(aggregate.total_keys).toBe(1);
  });

  it('key 由面 + 工具 + 码 + 形状拼成', () => {
    expect(gapLedgerKey(event({ at: 1 }))).toBe(
      'mcp|mission_start|unknown_character|'
    );
    expect(gapLedgerKey(event({ at: 1, surface: 'hud', tool: 'mission.confirm' }))).toBe(
      'hud|mission.confirm|unknown_character|'
    );
  });
});
