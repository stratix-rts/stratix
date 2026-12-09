/**
 * 文件职责：模态能力判定（core/capability/modality）的单测 —— 具备 / 此刻可用 / 未具备三种结论、
 *   「只声明了工具但没授权」不算具备、声明的落盘校验。
 * 输入：纯数据（模态声明、通道通不通）。
 * 输出：jest 断言。
 * 禁止事项：打桩 —— 被测对象是纯函数，直接调。
 */

import {
  MAX_PROBE_LENGTH,
  MAX_VIA_TOOL_LENGTH,
  hasModality,
  isModalityAvailable,
  parseModalitySupport,
  supportedModalities,
} from '../modality';
import type { ModalitySupport } from '../types';

const NATIVE_VISION: ModalitySupport = { native: true, probe: 'probe-48 @ 2026-12-09 通过' };
const TOOL_IMAGE_GEN: ModalitySupport = { native: false, viaTool: 'image_generate', granted: true };

describe('hasModality：具不具备', () => {
  it('原生支持 ⇒ 具备', () => {
    expect(hasModality({ modalities: { vision: NATIVE_VISION } }, 'vision')).toBe(true);
  });

  it('经工具授权支持（viaTool 非空且 granted=true）⇒ 具备', () => {
    expect(hasModality({ modalities: { image_gen: TOOL_IMAGE_GEN } }, 'image_gen')).toBe(true);
  });

  it('只声明了工具但没授权 ⇒ 不具备（granted 缺席或 false）', () => {
    expect(hasModality({ modalities: { video_gen: { native: false, viaTool: 'video_generate' } } }, 'video_gen')).toBe(
      false
    );
    expect(
      hasModality({ modalities: { video_gen: { native: false, viaTool: 'video_generate', granted: false } } }, 'video_gen')
    ).toBe(false);
  });

  it('授权了但没说经哪个工具 ⇒ 不具备', () => {
    expect(hasModality({ modalities: { video_gen: { native: false, granted: true } } }, 'video_gen')).toBe(false);
    expect(
      hasModality({ modalities: { video_gen: { native: false, viaTool: '', granted: true } } }, 'video_gen')
    ).toBe(false);
    expect(
      hasModality({ modalities: { video_gen: { native: false, viaTool: null, granted: true } } }, 'video_gen')
    ).toBe(false);
  });

  it('明确声明不支持（native=false、viaTool=null）与没声明 ⇒ 都不具备', () => {
    expect(hasModality({ modalities: { video_gen: { native: false, viaTool: null } } }, 'video_gen')).toBe(false);
    expect(hasModality({ modalities: {} }, 'vision')).toBe(false);
    expect(hasModality({ modalities: { vision: NATIVE_VISION } }, 'image_gen')).toBe(false);
  });
});

describe('isModalityAvailable：可用 = 具备 ∧ 通道此刻可用', () => {
  const record = { modalities: { vision: NATIVE_VISION, image_gen: TOOL_IMAGE_GEN } };

  it('具备且通道可用 ⇒ 可用', () => {
    expect(isModalityAvailable(record, 'vision', true)).toBe(true);
  });

  it('具备但通道不可用（额度到顶 / 熔断）⇒ 不可用', () => {
    expect(isModalityAvailable(record, 'vision', false)).toBe(false);
  });

  it('未具备 ⇒ 通道再通也不可用', () => {
    expect(isModalityAvailable(record, 'video_gen', true)).toBe(false);
    expect(isModalityAvailable(record, 'video_gen', false)).toBe(false);
  });
});

describe('supportedModalities：按词表顺序列出具备的模态', () => {
  it('只列具备的，顺序跟 MODALITIES 走（不跟声明时的键序走）', () => {
    expect(
      supportedModalities({
        modalities: {
          computer_use: { native: true },
          image_gen: TOOL_IMAGE_GEN,
          video_gen: { native: false, viaTool: 'video_generate' },
          vision: NATIVE_VISION,
        },
      })
    ).toEqual(['vision', 'image_gen', 'computer_use']);
  });
});

describe('parseModalitySupport：声明的落盘校验', () => {
  it('合法声明归一后返回；缺席的可选字段不出键；多余字段丢弃', () => {
    expect(parseModalitySupport({ native: true })).toEqual({ native: true });
    expect(parseModalitySupport({ native: true, probe: 'p', extra: 1 })).toEqual({ native: true, probe: 'p' });
    expect(parseModalitySupport({ native: false, viaTool: null, granted: true, probe: null })).toEqual({
      native: false,
      granted: true,
    });
  });

  it('形状不对 ⇒ null', () => {
    expect(parseModalitySupport(null)).toBeNull();
    expect(parseModalitySupport('native')).toBeNull();
    expect(parseModalitySupport([])).toBeNull();
    expect(parseModalitySupport({})).toBeNull(); // 缺 native
    expect(parseModalitySupport({ native: 'yes' })).toBeNull();
    expect(parseModalitySupport({ native: true, granted: 'true' })).toBeNull();
    expect(parseModalitySupport({ native: true, viaTool: '' })).toBeNull();
    expect(parseModalitySupport({ native: true, viaTool: 42 })).toBeNull();
    expect(parseModalitySupport({ native: true, probe: '' })).toBeNull();
    expect(
      parseModalitySupport({ native: false, viaTool: 'x'.repeat(MAX_VIA_TOOL_LENGTH + 1), granted: true })
    ).toBeNull();
    expect(parseModalitySupport({ native: true, probe: 'x'.repeat(MAX_PROBE_LENGTH + 1) })).toBeNull();
    // 恰好到上限是合法的。
    expect(
      parseModalitySupport({ native: false, viaTool: 'x'.repeat(MAX_VIA_TOOL_LENGTH), granted: true })
    ).not.toBeNull();
  });
});
