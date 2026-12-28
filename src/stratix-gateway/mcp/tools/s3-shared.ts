/**
 * 文件职责：S3 T2（task_1798466215231_11）新增 / 增强实现件的**共用小件** —— 三样东西：
 *   ① `withAddedDataKeys` / `mapToolResultData`：对旧面回执 `{ok:true, data:{…}}` **只增键 / 只改嵌套段**的
 *      回执后处理（content 文本块与 structuredContent 同步重排，两处不漂移；失败信封原样透传）；
 *   ② `resolveIdentity`：双拼写身份参数（characterId/character、driverName/driver）的归一 —— 两种拼写都给
 *      且不一致 ⇒ invalid_arguments；
 *   ③ `hostWithDriver`：把发起方身份换进宿主缺省 driver（旧面写工具读 `host.defaultDriver` 当身份，活跃性闸
 *      仍在旧面那道 driver_not_active —— 这里不另写一道闸）。
 * 输入：ToolCallResult / 入参 / 宿主。输出：同形状的新对象（不改入参）。
 * 禁止事项：
 *   1. 改失败信封 —— ok:false 的回执一个字节不动（错误码 / 文案 / details 都是旧面的）；
 *   2. 在这里做业务判定 —— 本文件只有键搬运与拼写归一，没有任何相位 / 容量 / 依赖裁决。
 *
 * @since task_1798466215231_11（S3 T2）。
 */

import { normalizeTaskDriver } from '../../../core/task';
import { optionalString } from '../args';
import { McpToolError } from '../envelope';
import type { McpHost, ToolCallResult } from '../types';

type Structured = Record<string, unknown>;

/** 旧面成功回执的 data 段（读不到 / 不是成功信封 ⇒ null）。 */
function successDataOf(result: ToolCallResult): Structured | null {
  const structured = result.structuredContent;
  if (!structured || typeof structured !== 'object' || Array.isArray(structured)) return null;
  const envelope = structured as Structured;
  if (envelope['ok'] !== true) return null;
  const data = envelope['data'];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data as Structured;
}

/** 用 mapper 改写成功回执的 data 段（返回新 data）；失败信封 / 形状不对 ⇒ 原样返回。 */
export function mapToolResultData(
  result: ToolCallResult,
  mapper: (data: Structured) => Structured,
): ToolCallResult {
  const data = successDataOf(result);
  if (data === null) return result;
  const structured = result.structuredContent as Structured;
  const next = { ...structured, data: mapper(data) };
  return {
    ...result,
    content: result.content.map((block) => (block.type === 'text' ? { ...block, text: JSON.stringify(next) } : block)),
    structuredContent: next,
  };
}

/** 成功回执只**增**键（extra 并进 data 段；同名键以 extra 为准 —— 只用于本批新增的具名字段）。 */
export function withAddedDataKeys(
  result: ToolCallResult,
  extra: Readonly<Record<string, unknown>>,
): ToolCallResult {
  if (Object.keys(extra).length === 0) return result;
  return mapToolResultData(result, (data) => ({ ...data, ...extra }));
}

/**
 * 双拼写身份参数归一：`identityKeys` 里任一键有值即取（trim）；多个键都有值且不一致 ⇒ invalid_arguments。
 * 返回 undefined = 一个都没给。
 */
export function resolveIdentity(
  args: Readonly<Record<string, unknown>>,
  identityKeys: readonly string[],
): string | undefined {
  const given: Array<{ key: string; value: string }> = [];
  for (const key of identityKeys) {
    const value = optionalString(args, key)?.trim();
    if (value !== undefined && value.length > 0) given.push({ key, value });
  }
  if (given.length === 0) return undefined;
  const distinct = new Set(given.map((item) => item.value));
  if (distinct.size > 1) {
    throw new McpToolError(
      'invalid_arguments',
      `参数 ${identityKeys.join(' / ')} 只能给一个身份（实得 ${[...distinct].join(' vs ')}）`,
      { hint: `${identityKeys.join(' / ')} 是同一个身份的两种拼写，给一个即可` },
    );
  }
  return given[0]!.value;
}

/** 把发起方身份换进宿主缺省 driver；undefined = 不换（沿用端点身份）。 */
export function hostWithDriver(host: McpHost, driverName: string | undefined): McpHost {
  if (driverName === undefined) return host;
  const driver = normalizeTaskDriver(driverName);
  if (!driver) throw new McpToolError('invalid_arguments', 'driverName 不能含空白或控制字符，且最长 100 字');
  return { ...host, defaultDriver: driver };
}
