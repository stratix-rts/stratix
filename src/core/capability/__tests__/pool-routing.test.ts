/**
 * 文件职责：**角色 ⇒ 池**路由解析器的单测（@since task_1798447289537_53 · mission_1798433527648_19）。
 *   钉住共享解析器的两条口径与它们的**先后**：
 *   ① 按记录绑池（角色绑了模型 ⇒ 取那条记录的池）② 按通道回退折叠（池序最靠前）。
 * 输入：能力登记表的记录组 + 角色（通道种类 + 模型绑定）+ 池序。
 * 输出：jest 断言（纯函数，无 IO、无桩）。
 * 禁止事项：
 *   1. 不打桩任何 IO —— 本文件只验纯函数；
 *   2. 不断言「没抛」—— 每个用例都断言**具体结论**（哪个池 / undefined）；
 *   3. 不把「按记录绑池」与「按通道折叠」混成一条 —— 两条口径的先后就是本单的核心语义。
 */

import {
  resolveCharacterPool,
  resolveCharacterPools,
  type PoolRoutingCharacter,
} from '../pool-routing';
import { unknownCompetence, type CapabilityRecord } from '../types';

/** 一条能力记录（纯数据；池标注是本单的主角）。 */
function record(runtime: string, model: string, pool?: string): CapabilityRecord {
  return {
    key: `${runtime}+${model}`,
    runtime,
    model,
    competence: unknownCompetence(),
    evidence: {},
    modalities: {},
    labels: [],
    ...(pool !== undefined ? { pool } : {}),
  };
}

/** 一个角色（通道种类 + 模型绑定）。 */
function character(id: string, agentKind: string, model?: string | null): PoolRoutingCharacter {
  return { id, agentKind, ...(model !== undefined ? { model } : {}) };
}

/** 同一条 openclaw 通道下的两条记录：glm 池与 qwen 池（生产里的千问车道缺口就是这个形态）。 */
const TWO_POOL_RECORDS: readonly CapabilityRecord[] = [
  record('openclaw', 'newapi/glm-5.4', 'glm'),
  record('openclaw', 'newapi/qwen4-35b-a3b', 'qwen'),
];

describe('角色 ⇒ 池：按记录绑池（①）与按通道回退折叠（②）', () => {
  it('① 同一条通道下的两个角色各绑各的模型 ⇒ 各取各的池（不串池）', () => {
    const poolOrder = ['qwen', 'glm'];

    const glmCharacter = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-glm', 'openclaw', 'newapi/glm-5.4'),
      poolOrder,
    });
    const qwenCharacter = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      poolOrder,
    });

    // 池序把 qwen 排前面，但**绑了 glm 模型**的角色仍然落 glm 池（按记录绑池优先于池序）。
    expect(glmCharacter).toBe('glm');
    expect(qwenCharacter).toBe('qwen');
  });

  it('① 池序不影响「按记录绑池」的结论（池序只管回退折叠）', () => {
    const forward = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      poolOrder: ['qwen', 'glm'],
    });
    const backward = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      poolOrder: ['glm', 'qwen'],
    });
    expect(forward).toBe('qwen');
    expect(backward).toBe('qwen');
  });

  it('② 角色没绑模型 ⇒ 回退折叠：该通道下池序最靠前的那条记录的池', () => {
    const pool = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-unbound', 'openclaw'),
      poolOrder: ['qwen', 'glm'],
    });
    expect(pool).toBe('qwen');

    const reversed = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-unbound', 'openclaw'),
      poolOrder: ['glm', 'qwen'],
    });
    expect(reversed).toBe('glm');
  });

  it('② 角色绑了模型但登记表里查无此记录 ⇒ 回退折叠（不是 undefined）', () => {
    const pool = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-unknown-model', 'openclaw', 'newapi/never-registered'),
      poolOrder: ['qwen', 'glm'],
    });
    expect(pool).toBe('qwen');
  });

  it('② 命中的那条记录**没有池标注** ⇒ 继续回退折叠（按记录绑池要「带 pool 的记录」才算数）', () => {
    const records: readonly CapabilityRecord[] = [
      record('openclaw', 'newapi/glm-5.4', 'glm'),
      record('openclaw', 'newapi/qwen4-35b-a3b'),
    ];
    const pool = resolveCharacterPool({
      records,
      character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      poolOrder: ['qwen', 'glm'],
    });
    expect(pool).toBe('glm');
  });

  it('③ 登记表里没有这个通道的记录 ⇒ undefined（不在任何已登记的池里）', () => {
    const pool = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: character('ch-other', 'dsh', 'dsh/default'),
      poolOrder: ['qwen', 'glm'],
    });
    expect(pool).toBeUndefined();
  });

  it('③ 角色没绑通道 ⇒ undefined（没有 runtime 就无从对上号）', () => {
    const pool = resolveCharacterPool({
      records: TWO_POOL_RECORDS,
      character: { id: 'ch-nokind', agentKind: null, model: 'newapi/glm-5.4' },
      poolOrder: ['qwen', 'glm'],
    });
    expect(pool).toBeUndefined();
  });

  it('② 策略里没挂的池名按 MAX_SAFE_INTEGER 垫底：垫底的那条排在**有池序**的后面', () => {
    const records: readonly CapabilityRecord[] = [
      record('openclaw', 'newapi/glm-5.4', 'glm'),
      record('openclaw', 'newapi/qwen4-35b-a3b', 'qwen'),
    ];
    // 池序只有 glm ⇒ qwen 垫底 ⇒ 折叠取 glm。
    expect(
      resolveCharacterPool({
        records,
        character: character('ch-unbound', 'openclaw'),
        poolOrder: ['glm'],
      })
    ).toBe('glm');
    // 池序为空 ⇒ 两条都垫底 ⇒ **先出现**的那条算数（与既有折叠逐字一致：等号不换人）。
    expect(
      resolveCharacterPool({
        records,
        character: character('ch-unbound', 'openclaw'),
        poolOrder: [],
      })
    ).toBe('glm');
  });

  it('批量版：两个同通道角色各取各池 ⇒ 映射里两个 id 各挂各的池', () => {
    const pools = resolveCharacterPools({
      records: TWO_POOL_RECORDS,
      characters: [
        character('ch-glm', 'openclaw', 'newapi/glm-5.4'),
        character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      ],
      poolOrder: ['qwen', 'glm'],
    });

    expect(pools.get('ch-glm')).toBe('glm');
    expect(pools.get('ch-qwen')).toBe('qwen');
    expect(pools.size).toBe(2);
  });

  it('批量版：不在任何已登记的池里的角色**不进这张表**（调用方按「没有标注」兜底）', () => {
    const pools = resolveCharacterPools({
      records: TWO_POOL_RECORDS,
      characters: [
        character('ch-glm', 'openclaw', 'newapi/glm-5.4'),
        character('ch-other', 'dsh', 'dsh/default'),
      ],
      poolOrder: ['qwen', 'glm'],
    });

    expect(pools.get('ch-glm')).toBe('glm');
    expect(pools.has('ch-other')).toBe(false);
    expect(pools.size).toBe(1);
  });

  it('变异抽检：只改一行登记（qwen 记录的 pool 改标 glm）⇒ 单角色与批量解析**同步翻转**（登记表是唯一事实源）', () => {
    // 基准：qwen 记录标 qwen 池 ⇒ 绑 qwen 模型的角色落 qwen 池（池序不动、角色绑定不动）。
    expect(
      resolveCharacterPool({
        records: TWO_POOL_RECORDS,
        character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
        poolOrder: ['qwen', 'glm'],
      })
    ).toBe('qwen');

    // 变异：只改那一行登记（qwen 记录 pool: qwen → glm），其余一切不动 ⇒ 结论跟着翻。
    //   为什么这就证明了「同源」：泵面与改道面吃的是**同一个解析器 + 同一份登记表**，
    //   登记表上这一行变了，两面对同一个角色解析出的池必然同时变（不存在各说各话的第二套映射）。
    const mutated: readonly CapabilityRecord[] = [
      record('openclaw', 'newapi/glm-5.4', 'glm'),
      record('openclaw', 'newapi/qwen4-35b-a3b', 'glm'),
    ];
    expect(
      resolveCharacterPool({
        records: mutated,
        character: character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
        poolOrder: ['qwen', 'glm'],
      })
    ).toBe('glm');

    // 批量版同拍翻转：同一份变异登记表下，两个同通道角色（各绑各模型）都落 glm 池。
    const pools = resolveCharacterPools({
      records: mutated,
      characters: [
        character('ch-glm', 'openclaw', 'newapi/glm-5.4'),
        character('ch-qwen', 'openclaw', 'newapi/qwen4-35b-a3b'),
      ],
      poolOrder: ['qwen', 'glm'],
    });
    expect(pools.get('ch-glm')).toBe('glm');
    expect(pools.get('ch-qwen')).toBe('glm');
    expect(pools.size).toBe(2);
  });
});
