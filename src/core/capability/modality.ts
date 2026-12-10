/**
 * 文件职责：模态能力的判定（调度代码化 A0）—— 具备 / 此刻可用，以及一条模态声明的落盘校验。
 * 输入：一条能力记录的 `modalities`、模态名、通道此刻通不通。
 * 输出：布尔结论 / 具备清单 / 校验后的声明。
 * 禁止事项：
 *   1. 把「声明具备」与「此刻可用」合成一个函数 —— 可用 = 具备 ∧ 它依赖的通道此刻可用
 *      （DESIGN.md §4.2）：额度到顶或熔断时，具备看图的 worker 这会儿也看不见，需要看图的任务排队等，
 *      不派给看不见的 worker。通道通不通是泵 / 调度那一侧的事实，这里只认入参；
 *   2. 把「只声明了工具、没授权」算作具备 —— 经工具支持必须 `viaTool` 非空且 `granted === true`；
 *   3. IO —— core 零 IO。
 *
 * 声明形状 `ModalitySupport` 定义在 ./types.ts（记录类型要引用它，放这里会成环）：
 *   `{ native: boolean; viaTool?: string | null; granted?: boolean; probe?: string | null }`。
 */

import { MODALITIES, type CapabilityRecord, type Modality, type ModalitySupport } from './types';

/** 只看模态声明的那部分记录（调用方不必造整条记录）。 */
export type ModalityHolder = Readonly<Pick<CapabilityRecord, 'modalities'>>;

/** `viaTool`（工具名）的长度上限。 */
export const MAX_VIA_TOOL_LENGTH = 128;
/** `probe`（探针证据）的长度上限。 */
export const MAX_PROBE_LENGTH = 500;

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 可选文本：缺席 / null / 非空且不超长的字符串。 */
function isOptionalText(value: unknown, maxLength: number): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.length > 0 && value.length <= maxLength)
  );
}

/**
 * 具备某项模态：原生支持，或经工具授权支持（`viaTool` 非空且 `granted === true`）。
 * 没声明 / 只声明了工具但没授权 ⇒ 不具备。
 */
export function hasModality(record: ModalityHolder, modality: Modality): boolean {
  const support = record.modalities[modality];
  if (!support) return false;
  if (support.native === true) return true;
  return typeof support.viaTool === 'string' && support.viaTool.length > 0 && support.granted === true;
}

/**
 * 某项模态此刻可用：具备 **且** 它依赖的通道此刻可用。
 * `routeUp` = 这项模态所依赖的通道（视觉模型所在的池 / 被授权的工具）此刻通不通，由调用方给。
 */
export function isModalityAvailable(record: ModalityHolder, modality: Modality, routeUp: boolean): boolean {
  return routeUp && hasModality(record, modality);
}

/** 记录里具备的模态（按 `MODALITIES` 的词表顺序；同一份记录两次读到的顺序必须一致）。 */
export function supportedModalities(record: ModalityHolder): Modality[] {
  return MODALITIES.filter((modality) => hasModality(record, modality));
}

/**
 * 把未知 JSON 校验成一条模态声明（落盘读回用；纯函数）。
 * 形状不合法返回 null：不是对象 / `native` 不是布尔 / `viaTool` `probe` 不是缺席、null 或非空字符串 /
 * `granted` 不是布尔。认识之外的多余字段不致命（版本号才是形状演进的闸）。
 * 返回的是归一后的新对象：缺席的可选字段不出键。
 */
export function parseModalitySupport(raw: unknown): ModalitySupport | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.native !== 'boolean') return null;
  if (raw.granted !== undefined && typeof raw.granted !== 'boolean') return null;

  const support: { native: boolean; viaTool?: string; granted?: boolean; probe?: string } = { native: raw.native };
  if (raw.viaTool !== undefined && raw.viaTool !== null) {
    if (!isOptionalText(raw.viaTool, MAX_VIA_TOOL_LENGTH)) return null;
    support.viaTool = raw.viaTool as string;
  }
  if (raw.granted !== undefined) support.granted = raw.granted;
  if (raw.probe !== undefined && raw.probe !== null) {
    if (!isOptionalText(raw.probe, MAX_PROBE_LENGTH)) return null;
    support.probe = raw.probe as string;
  }
  return support;
}
