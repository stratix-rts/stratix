import { gapCodeOfCoreRejection } from '../services/gap-ledger-core-bridge';
import {
  MAX_REQUIREMENT_GATE_BLOCK,
  MAX_REQUIREMENT_GATE_ITEMS,
  MAX_REQUIREMENT_GATE_NOTE,
  MAX_REQUIREMENT_GATE_TEXT,
  REQUIREMENT_GATE_KINDS,
  createRequirementGateLedger,
  decideRequirementGate,
  foldRequirementGateEvents,
  isRequirementGateKind,
  parseRequirementGateBlock,
  parseRequirementClarifyVerdict,
  parseRequirementGateText,
  parseRequirementMatchVerdict,
  serializeRequirementGateEvent,
  type RequirementGateEvent,
  type RequirementGateKind,
} from '../services/requirement-gate';

/** 写死的时钟起点：账本的 at 只认注入的 now，不依赖 Date.now 回落。 */
const T0 = 1_700_000_000_000;

/** 码点数（对照实现：增补平面字符算 1 个）。 */
function cp(text: string): number {
  return [...text].length;
}

/** 造一个围栏代码块（缺省 = 需求澄清单）。 */
function fence(body: string, info = 'requirement-clarify', ticks = 3): string {
  const mark = '`'.repeat(ticks);
  return `${mark}${info}\n${body}\n${mark}\n`;
}

const CLARIFY_BODY = {
  restatement: '把缺口账本接进 MCP 拒绝口',
  checklist: [{ id: 'c1', question: '拒绝口在哪', evidence: 'src/stratix-gateway/mcp/server.ts' }],
};

const CLARIFY_TEXT = fence(JSON.stringify(CLARIFY_BODY));

function matchItem(id: string, verdict: 'pass' | 'fail', patch: Record<string, string> = {}) {
  return { id, verdict, evidence: '', expected: '', actual: '', ...patch };
}

/** 写死时钟：每走一步 +1000ms。 */
function makeClock(): () => number {
  let clock = T0;
  return (): number => {
    const at = clock;
    clock += 1000;
    return at;
  };
}

function matchTextOf(items: unknown[], conclusion: 'pass' | 'reject'): string {
  return fence(JSON.stringify({ items, conclusion }), 'requirement-match');
}

/** 造一个账本：append 缺省把行落进 lines。 */
function makeLedger(
  options: {
    lines?: string[];
    initialEvents?: readonly RequirementGateEvent[];
    append?: (line: string) => void;
  } = {}
) {
  const lines = options.lines ?? [];
  const ledger = createRequirementGateLedger({
    now: makeClock(),
    append: options.append ?? ((line: string): void => {
      lines.push(line);
    }),
    initialEvents: options.initialEvents,
  });
  return { ledger, lines };
}

describe('parseRequirementGateBlock：在交付里找裁定代码块', () => {
  it('取最后一个同名块', () => {
    const text = `${fence('{"pick":1}')}\n中间又说了几句\n${fence('{"pick":2}')}`;
    expect(parseRequirementGateBlock(text, 'requirement-clarify')).toBe('{"pick":2}');
  });

  it('info string 大小写不敏感；首尾空白、行首 ≤3 个空格都算', () => {
    expect(parseRequirementGateBlock(fence('{"a":1}', 'Requirement-Clarify'), 'requirement-clarify')).toBe('{"a":1}');
    expect(parseRequirementGateBlock(fence('{"a":1}', 'REQUIREMENT-MATCH'), 'requirement-match')).toBe('{"a":1}');
    expect(parseRequirementGateBlock(`   \`\`\`requirement-match\n{"a":1}\n   \`\`\`\n`, 'requirement-match')).toBe('{"a":1}');
    // 行首 4 个空格不是围栏
    expect(parseRequirementGateBlock(`    \`\`\`requirement-match\n{"a":1}\n\`\`\`\n`, 'requirement-match')).toBeNull();
  });

  it('拼错的 info string 不算（requirement-clarive / 多一个后缀都不算）', () => {
    expect(parseRequirementGateBlock(fence('{"a":1}', 'requirement-clarive'), 'requirement-clarify')).toBeNull();
    expect(parseRequirementGateBlock(fence('{"a":1}', 'requirement-clarify2'), 'requirement-clarify')).toBeNull();
    expect(parseRequirementGateBlock(fence('{"a":1}', 'requirement-clarify extra'), 'requirement-clarify')).toBeNull();
    // 另一道门的块也不算本门
    expect(parseRequirementGateBlock(CLARIFY_TEXT, 'requirement-match')).toBeNull();
  });

  it('前后有干扰的 ```json 块不受影响', () => {
    const text = [
      '先给个上下文：',
      '```json',
      '{"version": 1, "gate": "requirement-clarify", "restatement": "干扰", "checklist": [{"question": "干扰"}]}',
      '```',
      CLARIFY_TEXT,
      '```json',
      '{"after": true}',
      '```',
    ].join('\n');
    expect(parseRequirementGateBlock(text, 'requirement-clarify')).toBe(JSON.stringify(CLARIFY_BODY));
    expect(parseRequirementClarifyVerdict(text)?.restatement).toBe(CLARIFY_BODY.restatement);
  });

  it('块内正文去掉首尾空行，中间的空行保留', () => {
    const text = '```requirement-match\n\n   \n{"a":\n\n1}\n\n\n```\n';
    expect(parseRequirementGateBlock(text, 'requirement-match')).toBe('{"a":\n\n1}');
  });

  it('四个反引号开的块里出现三个反引号不截断；更多反引号的行能结束', () => {
    const body = '{"a":"```requirement-clarify 里的示例"}';
    expect(parseRequirementGateBlock(fence(body, 'requirement-clarify', 4), 'requirement-clarify')).toBe(body);
    expect(parseRequirementGateBlock('````requirement-match\n{"a":1}\n`````\n', 'requirement-match')).toBe('{"a":1}');
    // 三个反引号开的块，结束行只有两个反引号 ⇒ 没结束
    expect(parseRequirementGateBlock('```requirement-match\n{"a":1}\n``\n', 'requirement-match')).toBe('{"a":1}\n``');
  });

  it('块正文超过 MAX_REQUIREMENT_GATE_BLOCK 码点 ⇒ null；前一个块超长不影响后一个', () => {
    const big = `{"x":"${'长'.repeat(MAX_REQUIREMENT_GATE_BLOCK)}"}`;
    expect(cp(JSON.stringify(big).slice(1, -1)) > MAX_REQUIREMENT_GATE_BLOCK).toBe(true);
    expect(parseRequirementGateBlock(fence(big), 'requirement-clarify')).toBeNull();
    expect(decideRequirementGate('requirement-clarify', fence(big)).status).toBe('malformed');

    const fresh = fence(JSON.stringify(CLARIFY_BODY));
    expect(parseRequirementGateBlock(fence(big) + fresh, 'requirement-clarify')).toBe(JSON.stringify(CLARIFY_BODY));
  });

  it('没有结束行：围栏开到文末仍算最后一个块（不退回前一个完整的块）', () => {
    const text = `${CLARIFY_TEXT}收尾时又开了一个：\n\`\`\`requirement-clarify\n{"restatement":"残`;
    expect(parseRequirementGateBlock(text, 'requirement-clarify')).toBe('{"restatement":"残');
    expect(decideRequirementGate('requirement-clarify', text).status).toBe('malformed');
  });

  it('isRequirementGateKind / REQUIREMENT_GATE_KINDS', () => {
    expect(REQUIREMENT_GATE_KINDS).toEqual(['requirement-clarify', 'requirement-match']);
    expect(isRequirementGateKind('requirement-clarify')).toBe(true);
    expect(isRequirementGateKind('requirement-match')).toBe(true);
    expect(isRequirementGateKind('requirement-clarive')).toBe(false);
    expect(isRequirementGateKind(undefined)).toBe(false);
  });
});

describe('澄清单 parseRequirementClarifyVerdict', () => {
  it('最小合法单：version / gate 缺省可，问句清单缺省为空', () => {
    const verdict = parseRequirementClarifyVerdict(fence('{"restatement":"做 X","checklist":[{"question":"X 是什么"}]}'));
    expect(verdict).toEqual({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '做 X',
      checklist: [{ id: 'q1', question: 'X 是什么', evidence: '' }],
      questions: [],
    });
  });

  it('JSON 坏 / version 不是 1 / gate 对不上 / 顶层不是对象 ⇒ null', () => {
    expect(parseRequirementClarifyVerdict(fence('{not json'))).toBeNull();
    expect(parseRequirementClarifyVerdict(fence('{"version":2,"restatement":"a","checklist":[{"question":"q"}]}'))).toBeNull();
    expect(parseRequirementClarifyVerdict(fence('{"version":"1","restatement":"a","checklist":[{"question":"q"}]}'))).toBeNull();
    expect(
      parseRequirementClarifyVerdict(fence('{"gate":"requirement-match","restatement":"a","checklist":[{"question":"q"}]}'))
    ).toBeNull();
    expect(parseRequirementClarifyVerdict(fence('[{"question":"q"}]'))).toBeNull();
    expect(parseRequirementClarifyVerdict(fence(''))).toBeNull();
    // gate 写对了本门 ⇒ 可
    expect(
      parseRequirementClarifyVerdict(fence('{"gate":"requirement-clarify","restatement":"a","checklist":[{"question":"q"}]}'))
    ).not.toBeNull();
  });

  it('restatement 空 ⇒ null；checklist 缺失 / 不是数组 / 全部无效 ⇒ null', () => {
    expect(parseRequirementClarifyVerdict(fence('{"restatement":"  ","checklist":[{"question":"q"}]}'))).toBeNull();
    expect(parseRequirementClarifyVerdict(fence('{"restatement":"a"}'))).toBeNull();
    expect(parseRequirementClarifyVerdict(fence('{"restatement":"a","checklist":"c1"}'))).toBeNull();
    expect(
      parseRequirementClarifyVerdict(fence('{"restatement":"a","checklist":[{"question":""},{"question":"  "},"x",null]}'))
    ).toBeNull();
  });

  it('questions：缺省为空；ask 为空的项丢弃；to 缺省 owner', () => {
    const verdict = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: 'a',
          checklist: [{ id: 'c1', question: 'q' }],
          questions: [
            { id: 'a1', ask: '交付到哪个分支？', to: 'owner' },
            { id: 'a2', ask: '用哪个实例？' },
            { id: 'a3', ask: '   ' },
            '不是对象',
          ],
        })
      )
    );
    expect(verdict?.questions).toEqual([
      { id: 'a1', ask: '交付到哪个分支？', to: 'owner' },
      { id: 'a2', ask: '用哪个实例？', to: 'owner' },
    ]);
  });

  it('超长文字按码点截到 MAX_REQUIREMENT_GATE_TEXT（400）', () => {
    const long = `${'😀'.repeat(MAX_REQUIREMENT_GATE_TEXT)}尾部`;
    const verdict = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: long,
          checklist: [{ id: 'c1', question: long, evidence: long }],
          questions: [{ id: 'a1', ask: long, to: long }],
        })
      )
    );
    expect(MAX_REQUIREMENT_GATE_TEXT).toBe(400);
    expect(cp(verdict!.restatement)).toBe(400);
    expect(verdict!.restatement.startsWith('😀')).toBe(true);
    expect(verdict!.restatement).not.toContain('尾部');
    expect(cp(verdict!.checklist[0].question)).toBe(400);
    expect(cp(verdict!.checklist[0].evidence)).toBe(400);
    expect(cp(verdict!.questions[0].ask)).toBe(400);
    expect(cp(verdict!.questions[0].to)).toBe(400);
  });

  it('非法 id 按序号重生成（q1、q2…）；合法 id 原样保留；重复 / 撞号避开', () => {
    const ids = ['ok-1', 'bad id', '', 'x'.repeat(33), 'ok-1', 42, undefined, '中文'];
    const verdict = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: 'a',
          checklist: ids.map((id) => ({ id, question: 'q' })),
          questions: ids.map((id) => ({ id, ask: 'a' })),
        })
      )
    );
    const expected = ['ok-1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8'];
    expect(verdict!.checklist.map((item) => item.id)).toEqual(expected);
    expect(verdict!.questions.map((item) => item.id)).toEqual(expected);

    // 重生成的 q1 撞上后面一条的显式 id ⇒ 顺延，不撞号
    const avoid = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: 'a',
          checklist: [
            { id: 'bad id', question: 'q' },
            { id: 'q1', question: 'q' },
          ],
        })
      )
    );
    expect(avoid!.checklist.map((item) => item.id)).toEqual(['q2', 'q1']);
    // 不撞号时就是按序号：第 2 条 ⇒ q2
    const plain = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: 'a',
          checklist: [
            { question: 'q' },
            { id: 'bad id', question: 'q' },
          ],
        })
      )
    );
    expect(plain!.checklist.map((item) => item.id)).toEqual(['q1', 'q2']);
  });

  it('有效项超过 MAX_REQUIREMENT_GATE_ITEMS 只留前 N 条', () => {
    const many = (count: number, extra: Record<string, string> = {}) =>
      Array.from({ length: count }, (_, index) => ({ id: `n${index + 1}`, ...extra }));
    const verdict = parseRequirementClarifyVerdict(
      fence(
        JSON.stringify({
          restatement: 'a',
          checklist: [{ id: 'dead', question: '' }, ...many(MAX_REQUIREMENT_GATE_ITEMS + 5, { question: 'q' })],
          questions: [{ id: 'dead', ask: '' }, ...many(MAX_REQUIREMENT_GATE_ITEMS + 5, { ask: 'a' })],
        })
      )
    );
    expect(MAX_REQUIREMENT_GATE_ITEMS).toBe(20);
    expect(verdict!.checklist).toHaveLength(20);
    expect(verdict!.checklist[0].id).toBe('n1');
    expect(verdict!.checklist[19].id).toBe('n20');
    expect(verdict!.questions).toHaveLength(20);
    expect(verdict!.questions[19].id).toBe('n20');
  });
});

describe('对照单 parseRequirementMatchVerdict', () => {
  it('最小合法单：evidence / expected / actual / gaps 缺省为空', () => {
    const verdict = parseRequirementMatchVerdict(
      fence(JSON.stringify({ items: [{ id: 'i1', verdict: 'pass' }], conclusion: 'pass' }), 'requirement-match')
    );
    expect(verdict).toEqual({
      version: 1,
      gate: 'requirement-match',
      items: [{ id: 'i1', verdict: 'pass', evidence: '', expected: '', actual: '' }],
      conclusion: 'pass',
      gaps: [],
    });
  });

  it('conclusion 缺失 / 非法 ⇒ null；items 缺失 / 全部无效 ⇒ null；JSON 坏 ⇒ null', () => {
    const body = (patch: Record<string, unknown>) => fence(JSON.stringify(patch), 'requirement-match');
    expect(parseRequirementMatchVerdict(body({ items: [{ verdict: 'pass' }] }))).toBeNull();
    expect(parseRequirementMatchVerdict(body({ items: [{ verdict: 'pass' }], conclusion: 'maybe' }))).toBeNull();
    expect(parseRequirementMatchVerdict(body({ conclusion: 'pass' }))).toBeNull();
    expect(parseRequirementMatchVerdict(body({ items: 'i1', conclusion: 'pass' }))).toBeNull();
    expect(parseRequirementMatchVerdict(body({ items: [], conclusion: 'reject' }))).toBeNull();
    expect(
      parseRequirementMatchVerdict(body({ items: [{ verdict: 'ok' }, { verdict: 1 }, 'x'], conclusion: 'pass' }))
    ).toBeNull();
    expect(parseRequirementMatchVerdict(fence('{oops', 'requirement-match'))).toBeNull();
    // gate 对不上本门 ⇒ null
    expect(
      parseRequirementMatchVerdict(
        fence(JSON.stringify({ gate: 'requirement-clarify', items: [{ verdict: 'pass' }], conclusion: 'pass' }))
      )
    ).toBeNull();
  });

  it('坏 verdict 项被丢弃，剩下的有效项保留并重生成 id', () => {
    const verdict = parseRequirementMatchVerdict(
      fence(
        JSON.stringify({
          items: [
            { id: 'ok', verdict: 'pass' },
            { id: 'bad-1', verdict: 'OK' },
            { id: 'ok2', verdict: 'fail', expected: '有', actual: '没有' },
            null,
          ],
          conclusion: 'reject',
        }),
        'requirement-match'
      )
    );
    expect(verdict?.items).toEqual([
      { id: 'ok', verdict: 'pass', evidence: '', expected: '', actual: '' },
      { id: 'ok2', verdict: 'fail', evidence: '', expected: '有', actual: '没有' },
    ]);
    expect(verdict?.conclusion).toBe('reject');
  });

  it('gaps 缺省 []；逐项清洗（trim + 截到 400 码点）、空项与非字符串丢弃', () => {
    const long = `g${'长'.repeat(500)}`;
    const verdict = parseRequirementMatchVerdict(
      fence(
        JSON.stringify({
          items: [{ verdict: 'pass' }],
          conclusion: 'reject',
          gaps: ['  差了一步  ', '', '   ', 7, null, long],
        }),
        'requirement-match'
      )
    );
    expect(verdict?.gaps).toHaveLength(2);
    expect(verdict?.gaps[0]).toBe('差了一步');
    expect(cp(verdict!.gaps[1])).toBe(MAX_REQUIREMENT_GATE_TEXT);
  });
});

describe('裁决 decideRequirementGate', () => {
  it('澄清单有问题 ⇒ awaiting_answers，问句带 id 与去向，备注以「[需求门·G0 待答]」开头', () => {
    const text = fence(
      JSON.stringify({
        ...CLARIFY_BODY,
        questions: [
          { id: 'a1', ask: '交付到哪个分支？', to: 'owner' },
          { id: 'a2', ask: '用哪个实例？', to: '织云' },
        ],
      })
    );
    const decision = decideRequirementGate('requirement-clarify', text);
    expect(decision.status).toBe('awaiting_answers');
    expect(decision.questions).toEqual(['「a1：交付到哪个分支？（问 owner）」', '「a2：用哪个实例？（问 织云）」']);
    expect(decision.gaps).toEqual([]);
    expect(decision.checkpointNote).toBe('[需求门·G0 待答] 「a1：交付到哪个分支？（问 owner）」；「a2：用哪个实例？（问 织云）」');
  });

  it('澄清单没有问题 ⇒ passed，无备注', () => {
    expect(decideRequirementGate('requirement-clarify', CLARIFY_TEXT)).toEqual({
      status: 'passed',
      questions: [],
      gaps: [],
      checkpointNote: null,
    });
  });

  it('没有可解析的块 ⇒ malformed（两道门各自的备注原文）', () => {
    expect(decideRequirementGate('requirement-clarify', '做完了，没写澄清单。')).toEqual({
      status: 'malformed',
      questions: [],
      gaps: [],
      checkpointNote: '[需求门·G0 需求澄清] 交付里没有可解析的需求澄清单（需要 ```requirement-clarify 代码块）',
    });
    expect(decideRequirementGate('requirement-match', '')).toEqual({
      status: 'malformed',
      questions: [],
      gaps: [],
      checkpointNote: '[需求门·G6 需求对照] 交付里没有可解析的需求对照单（需要 ```requirement-match 代码块）',
    });
  });

  const matchText = (items: unknown[], conclusion: 'pass' | 'reject', gaps?: string[]) =>
    fence(JSON.stringify({ items, conclusion, ...(gaps ? { gaps } : {}) }), 'requirement-match');

  it('对照单全 pass ⇒ passed，无备注', () => {
    const decision = decideRequirementGate(
      'requirement-match',
      matchText([matchItem('i1', 'pass', { evidence: '测试全绿' }), matchItem('i2', 'pass')], 'pass')
    );
    expect(decision).toEqual({ status: 'passed', questions: [], gaps: [], checkpointNote: null });
  });

  it('结论写 pass 但有条目判 fail ⇒ rejected，gaps 含「按打回处理」', () => {
    const decision = decideRequirementGate(
      'requirement-match',
      matchText(
        [matchItem('i1', 'pass'), matchItem('i2', 'fail', { expected: '有回滚', actual: '没有回滚' })],
        'pass'
      )
    );
    expect(decision.status).toBe('rejected');
    expect(decision.gaps).toEqual(['[i2] 期望「有回滚」实际「没有回滚」', '结论写 pass，但有条目判 fail，按打回处理']);
    expect(decision.checkpointNote).toBe(
      '[需求门·G6 打回] [i2] 期望「有回滚」实际「没有回滚」；结论写 pass，但有条目判 fail，按打回处理'
    );
  });

  it('fail 项的差距文案：期望 / 实际 / 证据，两者都空时退用证据，仍空写「未写明差距」', () => {
    const decision = decideRequirementGate(
      'requirement-match',
      matchText(
        [
          matchItem('i1', 'fail', { expected: '有 A', actual: '没有 A', evidence: '截图里没有' }),
          matchItem('i2', 'fail', { expected: '有 B', actual: '没有 B' }),
          matchItem('i3', 'fail', { evidence: '日志里没有 B 的记录' }),
          matchItem('i4', 'fail'),
        ],
        'reject'
      )
    );
    expect(decision.gaps).toEqual([
      '[i1] 期望「有 A」实际「没有 A」（证据：截图里没有）',
      '[i2] 期望「有 B」实际「没有 B」',
      '[i3] 日志里没有 B 的记录',
      '[i4] 未写明差距',
    ]);
    expect(decision.checkpointNote).toBe(`[需求门·G6 打回] ${(decision.gaps as string[]).join('；')}`);
  });

  it('结论 reject 但没写任何差距 ⇒ 补一条「打回但未写明差距」', () => {
    const decision = decideRequirementGate('requirement-match', matchText([matchItem('i1', 'pass')], 'reject'));
    expect(decision.status).toBe('rejected');
    expect(decision.gaps).toEqual(['打回但未写明差距']);
    expect(decision.checkpointNote).toBe('[需求门·G6 打回] 打回但未写明差距');
  });

  it('结论 reject：gaps = 条目差距 + 对照单 gaps 数组（去重）', () => {
    const itemGap = '[i1] 期望「有」实际「没有」';
    const decision = decideRequirementGate(
      'requirement-match',
      matchText([matchItem('i1', 'fail', { expected: '有', actual: '没有' })], 'reject', [itemGap, '还差一步', '还差一步'])
    );
    expect(decision.gaps).toEqual([itemGap, '还差一步']);
  });

  it('备注不超 MAX_REQUIREMENT_GATE_NOTE（500）码点；gaps 最多保留前 MAX_REQUIREMENT_GATE_ITEMS 条', () => {
    const longAsk = `问${'长'.repeat(MAX_REQUIREMENT_GATE_TEXT)}`;
    const clarify = decideRequirementGate(
      'requirement-clarify',
      fence(
        JSON.stringify({
          ...CLARIFY_BODY,
          questions: Array.from({ length: MAX_REQUIREMENT_GATE_ITEMS }, (_, index) => ({ id: `a${index}`, ask: longAsk })),
        })
      )
    );
    expect(MAX_REQUIREMENT_GATE_NOTE).toBe(500);
    // 单条问句 414 码点（没被备注上限误伤），20 条拼起来远超 500 ⇒ 备注被截到恰好 500，且是原文的前缀
    expect(cp(clarify.questions[0])).toBe(414);
    const fullNote = `[需求门·G0 待答] ${clarify.questions.join('；')}`;
    expect(cp(fullNote)).toBeGreaterThan(MAX_REQUIREMENT_GATE_NOTE);
    expect(cp(clarify.checkpointNote!)).toBe(MAX_REQUIREMENT_GATE_NOTE);
    expect(clarify.checkpointNote).toBe([...fullNote].slice(0, MAX_REQUIREMENT_GATE_NOTE).join(''));
    expect(clarify.checkpointNote!.startsWith('[需求门·G0 待答] 「a0：问长长长')).toBe(true);

    const failItems = Array.from({ length: MAX_REQUIREMENT_GATE_ITEMS }, (_, index) =>
      matchItem(`i${index}`, 'fail', { expected: '有', actual: '没有' })
    );
    const match = decideRequirementGate(
      'requirement-match',
      matchText(failItems, 'reject', ['单子里写的差距一', '单子里写的差距二'])
    );
    expect(match.gaps).toHaveLength(MAX_REQUIREMENT_GATE_ITEMS);
    expect(match.gaps[0]).toBe('[i0] 期望「有」实际「没有」');
    expect(match.gaps[19]).toBe('[i19] 期望「有」实际「没有」');
    // 这组差距短：备注不到上限，整段保留、不截
    const matchNote = `[需求门·G6 打回] ${(match.gaps as string[]).join('；')}`;
    expect(match.checkpointNote).toBe(matchNote);
    expect(cp(matchNote)).toBeLessThan(MAX_REQUIREMENT_GATE_NOTE);

    // 差距长 ⇒ 备注截到恰好 500，且是原文的前缀
    const clipped = [...`有${'长'.repeat(MAX_REQUIREMENT_GATE_TEXT)}`].slice(0, MAX_REQUIREMENT_GATE_TEXT).join('');
    const longMatch = decideRequirementGate(
      'requirement-match',
      matchText([matchItem('i1', 'fail', { expected: `有${'长'.repeat(MAX_REQUIREMENT_GATE_TEXT)}`, actual: `有${'长'.repeat(MAX_REQUIREMENT_GATE_TEXT)}` })], 'reject')
    );
    const longGap = `[i1] 期望「${clipped}」实际「${clipped}」`;
    expect(longMatch.gaps).toEqual([longGap]);
    const longNote = `[需求门·G6 打回] ${longGap}`;
    expect(cp(longNote)).toBeGreaterThan(MAX_REQUIREMENT_GATE_NOTE);
    expect(cp(longMatch.checkpointNote!)).toBe(MAX_REQUIREMENT_GATE_NOTE);
    expect(longMatch.checkpointNote).toBe([...longNote].slice(0, MAX_REQUIREMENT_GATE_NOTE).join(''));

    // 备注不到上限时整段保留、不截
    const short = decideRequirementGate(
      'requirement-match',
      matchText([matchItem('i1', 'fail', { expected: '有', actual: '没有' })], 'reject')
    );
    expect(short.checkpointNote).toBe('[需求门·G6 打回] [i1] 期望「有」实际「没有」');
  });

  it('未知的需求门类型 ⇒ malformed，不放行（自裁）', () => {
    const decision = decideRequirementGate('requirement-clarive' as RequirementGateKind, CLARIFY_TEXT);
    expect(decision.status).toBe('malformed');
    expect(decision.checkpointNote).toBe('[需求门] 未知的需求门类型：requirement-clarive');
  });
});

describe('需求门账本 createRequirementGateLedger', () => {
  const MATCH_PASSED = matchTextOf([{ id: 'i1', verdict: 'pass' }], 'pass');

  it('登记：建 open 状态；同 id 同 kind 同 parent 幂等（不追加事件）；kind / parent 不同返回 null', () => {
    const { ledger, lines } = makeLedger();
    const first = ledger.register({ missionId: ' mission_1 ', kind: 'requirement-clarify', parentMissionId: 'p1' });
    expect(first).toEqual({
      missionId: 'mission_1',
      kind: 'requirement-clarify',
      parentMissionId: 'p1',
      instanceId: null,
      status: 'open',
      questions: [],
      gaps: [],
      verdictCount: 0,
      lastTaskId: null,
      registeredAt: T0,
      updatedAt: null,
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      type: 'register',
      at: T0,
      missionId: 'mission_1',
      kind: 'requirement-clarify',
      parentMissionId: 'p1',
      instanceId: null,
    });

    expect(ledger.register({ missionId: 'mission_1', kind: 'requirement-clarify', parentMissionId: ' p1 ' })).toBe(first);
    expect(ledger.register({ missionId: 'mission_1', kind: 'requirement-clarify', parentMissionId: 'p1', instanceId: 'wsp_x' })).toBe(first);
    expect(lines).toHaveLength(1);

    expect(ledger.register({ missionId: 'mission_1', kind: 'requirement-match', parentMissionId: 'p1' })).toBeNull();
    expect(ledger.register({ missionId: 'mission_1', kind: 'requirement-clarify', parentMissionId: 'p2' })).toBeNull();
    expect(ledger.register({ missionId: 'mission_1', kind: 'requirement-clarify' })).toBeNull();
    expect(ledger.get('mission_1')).toBe(first);
    expect(lines).toHaveLength(1);
  });

  it('登记：missionId 空白 / 超过 128 码点、kind 非法 ⇒ null 且不写；空白 parent / instance 存 null', () => {
    const { ledger, lines } = makeLedger();
    expect(ledger.register({ missionId: '   ', kind: 'requirement-clarify' })).toBeNull();
    expect(ledger.register({ missionId: 'm'.repeat(129), kind: 'requirement-clarify' })).toBeNull();
    expect(ledger.register({ missionId: 'm1', kind: 'requirement-clarive' as RequirementGateKind })).toBeNull();
    expect(ledger.register({ missionId: 'm1', kind: undefined as unknown as RequirementGateKind })).toBeNull();
    expect(ledger.get('m1')).toBeNull();
    expect(lines).toHaveLength(0);

    const state = ledger.register({
      missionId: 'm2',
      kind: 'requirement-match',
      parentMissionId: '  ',
      instanceId: '',
    });
    expect(state).toMatchObject({ missionId: 'm2', parentMissionId: null, instanceId: null });
    expect(ledger.register({ missionId: 'm'.repeat(128), kind: 'requirement-match' })?.missionId).toHaveLength(128);
    expect(ledger.register({ missionId: 'm3', kind: 'requirement-clarify', parentMissionId: null, instanceId: ' inst-1 ' })).toMatchObject({
      parentMissionId: null,
      instanceId: 'inst-1',
    });
  });

  it('recordVerdict：未登记的 mission 返回 null，什么都不写', () => {
    const { ledger, lines } = makeLedger();
    expect(ledger.recordVerdict({ missionId: 'nope', taskId: 't1', resultText: CLARIFY_TEXT })).toBeNull();
    expect(lines).toHaveLength(0);
  });

  it('裁定后：状态 / questions / gaps / verdictCount / lastTaskId / updatedAt 按最近一次裁定更新', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    ledger.register({ missionId: 'm2', kind: 'requirement-match' });

    const awaiting = ledger.recordVerdict({
      missionId: 'm1',
      taskId: ' task_1 ',
      resultText: fence(
        JSON.stringify({
          ...CLARIFY_BODY,
          questions: [{ id: 'a1', ask: '交付到哪个分支？' }],
        })
      ),
    });
    expect(awaiting).toEqual({
      missionId: 'm1',
      kind: 'requirement-clarify',
      parentMissionId: null,
      instanceId: null,
      status: 'awaiting_answers',
      questions: ['「a1：交付到哪个分支？（问 owner）」'],
      gaps: [],
      verdictCount: 1,
      lastTaskId: 'task_1',
      registeredAt: T0,
      updatedAt: T0 + 2000,
    });
    expect(JSON.parse(lines[2])).toEqual({
      type: 'verdict',
      at: T0 + 2000,
      missionId: 'm1',
      status: 'awaiting_answers',
      questions: ['「a1：交付到哪个分支？（问 owner）」'],
      gaps: [],
      taskId: 'task_1',
    });

    const rejected = ledger.recordVerdict({
      missionId: 'm2',
      taskId: null,
      resultText: fence(
        JSON.stringify({
          items: [{ id: 'i1', verdict: 'fail', expected: '有', actual: '没有' }],
          conclusion: 'pass',
        }),
        'requirement-match'
      ),
    });
    expect(rejected).toMatchObject({
      status: 'rejected',
      gaps: ['[i1] 期望「有」实际「没有」', '结论写 pass，但有条目判 fail，按打回处理'],
      verdictCount: 1,
      lastTaskId: null,
      updatedAt: T0 + 3000,
    });
    expect(ledger.get('m2')).toEqual(rejected);
  });

  it('passed 之后再来一条裁定也能改（审计留痕：事件一条不少）', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    expect(ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: CLARIFY_TEXT })?.status).toBe('passed');
    expect(ledger.listOpen()).toEqual([]);

    const malformed = ledger.recordVerdict({ missionId: 'm1', taskId: 't2', resultText: '交付里没写' });
    expect(malformed).toMatchObject({ status: 'malformed', verdictCount: 2, lastTaskId: 't2' });
    expect(ledger.listOpen().map((state) => state.missionId)).toEqual(['m1']);
    expect(ledger.get('m1')).toBe(malformed);

    const passedAgain = ledger.recordVerdict({ missionId: 'm1', taskId: null, resultText: CLARIFY_TEXT });
    expect(passedAgain).toMatchObject({ status: 'passed', verdictCount: 3, lastTaskId: null });
    expect(ledger.listOpen()).toEqual([]);
    expect(lines).toHaveLength(4);
  });

  it('listOpen：不含 passed，按 registeredAt 升序', () => {
    const { ledger } = makeLedger();
    ledger.register({ missionId: 'late', kind: 'requirement-clarify' }); // T0
    ledger.register({ missionId: 'early', kind: 'requirement-clarify' }); // T0 + 1000
    ledger.register({ missionId: 'other', kind: 'requirement-match' }); // T0 + 2000
    ledger.recordVerdict({ missionId: 'early', taskId: null, resultText: '没写' }); // malformed
    ledger.recordVerdict({ missionId: 'late', taskId: null, resultText: CLARIFY_TEXT }); // passed
    ledger.recordVerdict({ missionId: 'other', taskId: null, resultText: MATCH_PASSED }); // passed

    expect(ledger.listOpen().map((state) => state.missionId)).toEqual(['early']);

    const fresh = makeLedger().ledger;
    fresh.register({ missionId: 'c', kind: 'requirement-match' });
    fresh.register({ missionId: 'a', kind: 'requirement-match' });
    fresh.register({ missionId: 'b', kind: 'requirement-clarify' });
    expect(fresh.listOpen().map((state) => state.missionId)).toEqual(['c', 'a', 'b']);
    expect(ledger.get('nobody')).toBeNull();
  });

  it('append 抛错不外抛：内存状态照常更新，lastWriteError 有值，下次写成功清空', () => {
    let failing = true;
    const lines: string[] = [];
    const { ledger } = makeLedger({
      lines,
      append: (line: string): void => {
        if (failing) throw new Error('disk full');
        lines.push(line);
      },
    });
    const state = ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    expect(state?.status).toBe('open');
    expect(ledger.lastWriteError()).toBe('disk full');
    expect(ledger.get('m1')).toEqual(state);
    expect(ledger.listOpen()).toHaveLength(1);

    const rejected = ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: '没写' });
    expect(rejected).toMatchObject({ status: 'malformed', verdictCount: 1 });
    expect(ledger.lastWriteError()).toBe('disk full');

    failing = false;
    const passed = ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: CLARIFY_TEXT });
    expect(passed).toMatchObject({ status: 'passed', verdictCount: 2 });
    expect(ledger.lastWriteError()).toBeNull();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ type: 'verdict', status: 'passed' });

    // 抛的不是 Error 也能描述
    const raw = makeLedger({
      append: (): void => {
        throw 'boom';
      },
    });
    raw.ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    expect(raw.ledger.lastWriteError()).toBe('boom');
  });

  it('序列化 → 解析往返：单行 JSON + 换行，解析结果与折叠后的现状逐字段相同', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify', parentMissionId: 'p1', instanceId: 'inst-1' });
    ledger.register({ missionId: 'm2', kind: 'requirement-match' });
    ledger.recordVerdict({
      missionId: 'm1',
      taskId: 't1',
      resultText: fence(JSON.stringify({ ...CLARIFY_BODY, questions: [{ id: 'a1', ask: '问一句' }] })),
    });
    ledger.recordVerdict({ missionId: 'm2', taskId: null, resultText: '没写' });

    const text = lines.join('');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.split('\n').filter((line) => line.length > 0)).toHaveLength(4);
    for (const line of lines) {
      expect(line.endsWith('\n')).toBe(true);
      expect(line.trim().includes('\n')).toBe(false);
      expect(serializeRequirementGateEvent(JSON.parse(line) as RequirementGateEvent)).toBe(line);
    }

    const parsed = parseRequirementGateText(text);
    expect(parsed.malformedLines).toBe(0);
    const folded = foldRequirementGateEvents(parsed.events);
    expect(folded.get('m1')).toEqual(ledger.get('m1'));
    expect(folded.get('m2')).toEqual(ledger.get('m2'));
    expect(folded.size).toBe(2);

    // 空文本 = 空账本
    expect(parseRequirementGateText('')).toEqual({ events: [], malformedLines: 0 });
  });

  it('坏行跳过并计入 malformedLines；空行跳过不计；好行照常生效', () => {
    const good = serializeRequirementGateEvent({
      type: 'register',
      at: T0,
      missionId: 'm1',
      kind: 'requirement-clarify',
      parentMissionId: null,
      instanceId: null,
    });
    const bad = [
      'not json',
      JSON.stringify({ type: 'nope', at: T0, missionId: 'm1' }),
      JSON.stringify({ type: 'register', at: T0, missionId: '   ', kind: 'requirement-clarify', parentMissionId: null, instanceId: null }),
      JSON.stringify({ type: 'register', at: T0, missionId: 'm1', kind: 'requirement-clarive', parentMissionId: null, instanceId: null }),
      JSON.stringify({ type: 'register', at: 'yesterday', missionId: 'm1', kind: 'requirement-clarify', parentMissionId: null, instanceId: null }),
      JSON.stringify({ type: 'verdict', at: T0, missionId: 'm1', status: 'done', questions: [], gaps: [], taskId: null }),
      JSON.stringify({ type: 'verdict', at: T0, missionId: 'm1', status: 'passed', questions: 'x', gaps: [], taskId: null }),
      JSON.stringify({ type: 'verdict', at: T0, missionId: 'm1', status: 'passed', questions: [], gaps: [], taskId: 7 }),
      JSON.stringify({ type: 'register', at: T0, missionId: 'm1', kind: 'requirement-clarify', parentMissionId: undefined }),
      JSON.stringify({ type: 'register', at: T0, missionId: 'm1', kind: 'requirement-clarify', parentMissionId: 'p' }),
      '[1, 2]',
      '"text"',
      'null',
    ];
    const parsed = parseRequirementGateText(
      ['', ...bad.map((line) => `${line}\n`), '   \n', good, '{"type":"verdict","at":1,"missionId":"m1","status":"passed","questions":[],"gaps":[],"taskId":null}'].join('')
    );
    expect(parsed.malformedLines).toBe(bad.length);
    expect(parsed.events).toHaveLength(2);
    // 末行没有换行收尾也照常解析
    expect(parsed.events[1]).toEqual({
      type: 'verdict',
      at: 1,
      missionId: 'm1',
      status: 'passed',
      questions: [],
      gaps: [],
      taskId: null,
    });
    // 多出来的字段不往内存里带
    const extra = parseRequirementGateText(
      `${JSON.stringify({ type: 'register', at: T0, missionId: 'm1', kind: 'requirement-clarify', parentMissionId: null, instanceId: null, secret: 'x' })}\n`
    );
    expect(extra.events[0]).not.toHaveProperty('secret');
  });

  it('孤儿 verdict 事件（未登记的 id）被忽略', () => {
    const events: RequirementGateEvent[] = [
      {
        type: 'verdict',
        at: T0,
        missionId: 'ghost',
        status: 'passed',
        questions: [],
        gaps: [],
        taskId: null,
      },
    ];
    expect(foldRequirementGateEvents(events).size).toBe(0);
    expect([...foldRequirementGateEvents(events).keys()]).toEqual([]);

    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: CLARIFY_TEXT });
    const reopened = makeLedger({
      initialEvents: [
        ...parseRequirementGateText(lines.join('')).events,
        { type: 'verdict', at: T0 + 9000, missionId: 'ghost', status: 'rejected', questions: [], gaps: ['x'], taskId: 't9' },
      ],
    }).ledger;
    expect(reopened.get('ghost')).toBeNull();
    expect(reopened.get('m1')).toEqual(ledger.get('m1'));
    expect(reopened.listOpen()).toEqual([]);
  });

  it('at 用注入的 now：登记与每条裁定各取一次，写死时间', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: '没写' });
    ledger.recordVerdict({ missionId: 'm1', taskId: 't2', resultText: CLARIFY_TEXT });
    const ats = lines.map((line) => (JSON.parse(line) as { at: number }).at);
    expect(ats).toEqual([T0, T0 + 1000, T0 + 2000]);
    expect(ledger.get('m1')).toMatchObject({ registeredAt: T0, updatedAt: T0 + 2000, verdictCount: 2 });
    const fromText = parseRequirementGateText(lines.join('')).events.map((event) => event.at);
    expect(fromText).toEqual([T0, T0 + 1000, T0 + 2000]);
  });

  it('账本不存原始交付文本：只存清洗后的 questions / gaps', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify' });
    const marker = 'SECRET-BODY-原始交付正文';
    ledger.recordVerdict({
      missionId: 'm1',
      taskId: 't1',
      resultText: fence(
        JSON.stringify({
          restatement: marker,
          checklist: [{ id: 'c1', question: marker, evidence: marker }],
          questions: [{ id: 'a1', ask: '交付到哪个分支？' }],
        })
      ),
    });
    ledger.register({ missionId: 'm2', kind: 'requirement-match' });
    ledger.recordVerdict({
      missionId: 'm2',
      taskId: 't1',
      resultText: fence(
        JSON.stringify({
          items: [
            { id: 'i1', verdict: 'pass', expected: marker, actual: marker, evidence: marker },
            { id: 'i2', verdict: 'fail', expected: '有', actual: '没有' },
          ],
          conclusion: 'pass',
        }),
        'requirement-match'
      ),
    });
    const dumped = lines.join('');
    expect(dumped).not.toContain(marker);
    expect(JSON.stringify(ledger.get('m1'))).not.toContain(marker);
    expect(JSON.stringify(ledger.get('m2'))).not.toContain(marker);
    expect(ledger.get('m1')?.questions).toEqual(['「a1：交付到哪个分支？（问 owner）」']);
    expect(ledger.get('m2')?.gaps).toEqual(['[i2] 期望「有」实际「没有」', '结论写 pass，但有条目判 fail，按打回处理']);
  });

  it('缺口账本桥接按逐字码认识 requirement-gate-not-passed（mission_1796698998842_32 R1 加进 VERBATIM_CODES，不再记成 illegal_transition）', () => {
    expect(gapCodeOfCoreRejection('mission.complete', 'requirement-gate-not-passed')).toBe('requirement-gate-not-passed');
  });

  it('initialEvents 折叠成现状；同 id 的第二条登记事件不重置现状', () => {
    const { ledger, lines } = makeLedger();
    ledger.register({ missionId: 'm1', kind: 'requirement-clarify', parentMissionId: 'p1' });
    ledger.recordVerdict({ missionId: 'm1', taskId: 't1', resultText: CLARIFY_TEXT });
    const events = parseRequirementGateText(lines.join('')).events;

    const reopened = makeLedger({ initialEvents: events });
    expect(reopened.ledger.get('m1')).toEqual(ledger.get('m1'));
    expect(reopened.ledger.listOpen()).toEqual([]);
    const next = reopened.ledger.recordVerdict({ missionId: 'm1', taskId: 't2', resultText: '没写' });
    expect(next).toMatchObject({ status: 'malformed', verdictCount: 2, updatedAt: T0 });
    expect(reopened.lines).toHaveLength(1);

    const duplicated = foldRequirementGateEvents([
      ...events,
      { type: 'register', at: T0 + 5000, missionId: 'm1', kind: 'requirement-match', parentMissionId: null, instanceId: null },
    ]);
    expect(duplicated.get('m1')).toEqual(ledger.get('m1'));
    expect(duplicated.size).toBe(1);
  });
});
