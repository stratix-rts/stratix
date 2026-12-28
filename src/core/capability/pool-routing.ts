/**
 * 文件职责：**角色 ⇒ 池**的共享解析器（调度代码化 A0 的路由面）—— 判「这个角色所在的通道池是哪一个」。
 *   泵面（按池均衡派单）与改道面（车道预热 / 启动崩溃改道）**共用这一份解析**：
 *   同一份能力登记表 + 同一份策略池序 ⇒ 同一个角色在两处解析出**同一个池**（泵与改道同源）。
 * 输入：能力登记表的一组记录（纯数据）+ 角色（通道种类 + 模型绑定）+ 池序（策略给的池优先序）。
 * 输出：池名 | undefined（单角色）；`Map<角色 id, 池名>`（批量）。
 * 禁止事项：
 *   1. IO —— 能力登记表的读在 app / gateway 层（capability-store.ts），本文件只认数据；
 *   2. 自己判「池序」 —— 池序由调用方给（策略的 priority），本文件只按它排序，不另抄一份序；
 *   3. 猜模型 —— 角色没绑模型就是没绑（走回退口径），本文件不替角色编一个模型名；
 *   4. 把「按记录绑池」与「按通道折叠」并成一条 —— 两条口径的**先后**就是本文件的核心语义（见下）。
 *
 * ============ 口径（两条，按序判）============
 *   ① **按记录绑池**（@since task_1798447289537_53）：角色**绑了模型**，且 `<通道>+<模型>` 命中
 *      一条**带 pool 的**能力记录 ⇒ 取**那条记录的池**。
 *      why：能力登记表是逐「通道 + 模型」记的（A0：角色引用某个模型就继承这份记录）；
 *      同一个通道下**可以有多条记录**（`openclaw+newapi/glm-5.4` 与 `openclaw+newapi/qwen4-35b-a3b`
 *      是两条）⇒ 池归属必须**按记录**判。按通道折叠会把该通道下的所有角色塞进同一个池 ——
 *      生产里 openclaw 通道被 glm 池占住，千问池表达不出来（该车道整条不可用）。
 *   ② **按通道回退折叠**（现行行为，逐字保留）：角色**没绑模型**，或它绑的模型在登记表里查无此记录 ⇒
 *      取该通道下**带 pool 的**记录里**池序最靠前**的那条（策略里没挂的池名按 MAX_SAFE_INTEGER 垫底 ⇒
 *      同为垫底时取**先出现**的那条 —— 与既有折叠逐字一致）。
 *   ③ 两条都没有 ⇒ undefined（这个角色不在任何已登记的池里；调用方按「没有标注」口径兜底）。
 *
 * 分层：types（契约）→ tier / modality / registry（纯函数）→ **pool-routing（路由解析）** → match / patch。
 *   落盘在 app 层（`src/app/services/persistence/capability-store.ts`）。
 */

import { formatCapabilityKey, findCapability } from './registry';
import type { CapabilityRecord } from './types';

/**
 * 池路由解析的入参角色（**结构化子集** —— core 不认角色的全形，只认这三样）。
 * why 不直接吃 `CharacterView`：core/capability 是叶子模块（不认 app / gateway 的契约包），
 *   角色视图加字段不该逼这里改签名 —— 结构化子集让两边都能塞进来。
 */
export interface PoolRoutingCharacter {
  /** 角色 id（批量版的键）。 */
  readonly id: string;
  /** 角色绑定的通道种类（= 能力记录的 runtime）；未绑定 = 缺省 / null。 */
  readonly agentKind?: string | null;
  /** 角色绑定的模型标识（= 名义模型）；未绑定 = 缺省 / null / 空串。 */
  readonly model?: string | null;
}

/** 池序里查不到的池名排在哪儿（垫底）—— 与既有折叠逐字一致。 */
const POOL_NOT_IN_ORDER_RANK = Number.MAX_SAFE_INTEGER;

/** 池名在池序里的位次；池序里没有 ⇒ 垫底（MAX_SAFE_INTEGER）。 */
function poolRank(pool: string, poolOrder: readonly string[]): number {
  const index = poolOrder.indexOf(pool);
  return index === -1 ? POOL_NOT_IN_ORDER_RANK : index;
}

/**
 * 该通道下带 pool 的记录里，**池序最靠前**那条记录的池（回退口径②）。
 *
 * why 严格小于号：同为垫底（同 rank）时**先出现**的那条算数 —— 与既有折叠逐字一致
 * （既有折叠用的是 `rankOf(新) < rankOf(旧)`，等号不换人）。
 */
function foldedPoolForRuntime(
  records: readonly CapabilityRecord[],
  runtime: string,
  poolOrder: readonly string[]
): string | undefined {
  let best: string | undefined;
  let bestRank = POOL_NOT_IN_ORDER_RANK;
  for (const record of records) {
    if (record.pool === undefined) continue;
    if (record.runtime !== runtime) continue;
    const rank = poolRank(record.pool, poolOrder);
    if (best === undefined || rank < bestRank) {
      best = record.pool;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * 一个角色所在的池（纯函数、零 IO）。
 *
 * 口径两条按序判（见文件头）：① 按记录绑池（角色绑了模型且命中带 pool 的记录）② 按通道回退折叠。
 *
 * @param records 能力登记表的一组记录（纯数据，不读盘）。
 * @param character 角色（通道种类 + 模型绑定）。
 * @param poolOrder 策略给的池优先序（策略里没挂的池名垫底）。
 * @returns 池名；这个角色不在任何已登记的池里 ⇒ undefined。
 */
export function resolveCharacterPool(input: {
  readonly records: readonly CapabilityRecord[];
  readonly character: PoolRoutingCharacter;
  readonly poolOrder: readonly string[];
}): string | undefined {
  const { records, character, poolOrder } = input;
  const runtime = character.agentKind;
  // 没绑通道的角色不在任何池里（登记表按 runtime 记池，没有 runtime 就无从对上号）。
  if (typeof runtime !== 'string' || runtime.length === 0) return undefined;

  // ① 按记录绑池：角色绑了模型，且 `<通道>+<模型>` 命中一条带 pool 的记录。
  const model = typeof character.model === 'string' ? character.model.trim() : '';
  if (model.length > 0) {
    const key = formatCapabilityKey(runtime, model);
    if (key !== null) {
      const matched = findCapability({ records }, key);
      if (matched !== undefined && matched.pool !== undefined) return matched.pool;
    }
  }

  // ② 回退：按通道折叠（现行行为逐字保留）。
  return foldedPoolForRuntime(records, runtime, poolOrder);
}

/**
 * 一组角色各自的池（纯函数、零 IO）—— **两侧共用同一次解析**（泵面与改道面同源）。
 *
 * why 批量版：一次解析给一批角色 ⇒ 泵面（候选名单）与改道面（改道候选）拿到的池归属**必然一致**
 *   （同一份登记表 + 同一份池序 + 同一个解析器 ⇒ 逐角色结论相同）。
 *
 * @returns 角色 id ⇒ 池名；不在任何已登记的池里的角色**不进这张表**（调用方按「没有标注」兜底）。
 */
export function resolveCharacterPools(input: {
  readonly records: readonly CapabilityRecord[];
  readonly characters: readonly PoolRoutingCharacter[];
  readonly poolOrder: readonly string[];
}): Map<string, string> {
  const pools = new Map<string, string>();
  for (const character of input.characters) {
    const pool = resolveCharacterPool({
      records: input.records,
      character,
      poolOrder: input.poolOrder,
    });
    if (pool !== undefined) pools.set(character.id, pool);
  }
  return pools;
}
