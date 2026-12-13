/**
 * 单测：轻引导的**窄屏聚光几何**（@since task_1797203120291_23）。
 *
 * 背景（640×900 headless Chromium 实测）：窄屏下三步里至少一步的目标排在流的**下半截**
 *   （实测命令行面板 y=1569.86，视口只有 900 高），而遮罩几何没按视口裁剪 ⇒
 *   `.veil-t` 整屏压暗（遮罩覆盖率 1.00）+ 聚光环落在视口之外看不见 + 气泡跑到屏幕外（文本看不见）。
 *
 * 覆盖口径（SPEC 四条要求逐条钉住）：
 *   ① 目标**不可达**（不在视口内 / 露一半）⇒ 滚进视口；滚不动 ⇒ 退成居中气泡、
 *      **不开遮罩**（不整屏压暗），流程不中断；
 *   ② 遮罩几何**按视口裁剪**：四块遮罩加起来恒等于「视口减去洞」；
 *   ③ 气泡**不越出视口**（左右上下都夹回视口内）；
 *   ④ 桌面 1440×900：目标完整在视口内 ⇒ 遮罩形态与聚光位置逐字不变。
 *
 * @jest-environment jsdom
 */

import {
  mountOnboardingTour,
  type OnboardingTourStep,
} from '../components/onboarding-tour/onboarding-tour';

/** 造一个"可见"的假元素（jsdom 的 getBoundingClientRect 全是 0 —— 得手动喂）。 */
function boxAt(left: number, top: number, width: number, height: number): HTMLElement {
  const el = document.createElement('div');
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
    }) as DOMRect;
  return el;
}

/** 一步：目标就是那个假元素。 */
function stepWith(target: HTMLElement): OnboardingTourStep {
  return { id: 's', title: '一步', text: '一句话', target: () => target };
}

/** 挂一个引导（一个目标）。 */
function mount(steps: OnboardingTourStep[]) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return mountOnboardingTour(host, { steps });
}

/** 读遮罩 / 聚光环 / 气泡的行内几何（px 数值）。 */
function readGeometry(element: HTMLElement): {
  veils: Record<string, { display: string; left: number; top: number; width: number; height: number }>;
  ring: { display: string; left: number; top: number; width: number; height: number };
  bubble: { display: string; left: number; top: number; width: number; height: number; transform: string };
} {
  const root = element.shadowRoot;
  const read = (role: string) => {
    const el = root?.querySelector<HTMLElement>(`[data-role="${role}"]`);
    return {
      display: el?.style.display ?? '',
      left: Number.parseFloat(el?.style.left ?? '0'),
      top: Number.parseFloat(el?.style.top ?? '0'),
      width: Number.parseFloat(el?.style.width ?? '0'),
      height: Number.parseFloat(el?.style.height ?? '0'),
    };
  };
  const bubble = root?.querySelector<HTMLElement>('[data-role="bubble"]');
  return {
    veils: {
      'veil-t': read('veil-t'),
      'veil-b': read('veil-b'),
      'veil-l': read('veil-l'),
      'veil-r': read('veil-r'),
    },
    ring: read('ring'),
    bubble: {
      ...read('bubble'),
      transform: bubble?.style.transform ?? '',
    },
  };
}

/** 视口尺寸（jsdom 默认 1024×768）。 */
const VW = window.innerWidth;
const VH = window.innerHeight;

describe('轻引导窄屏聚光几何（task_1797203120291_23）', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = '';
  });

  test('要求①：目标在视口外 ⇒ 不开遮罩（不整屏压暗）+ 聚光环收起 + 气泡居中', () => {
    // 目标排在流的下方（窄屏实测形态：命令行面板 y=1569.86，视口只有 900 高）。
    const target = boxAt(13, 1569, 614, 87);
    const element = mount([stepWith(target), { ...stepWith(target), id: 's2', title: '两步' }]);
    element.start();

    const geo = readGeometry(element);
    // 四块遮罩全收 ⇒ 屏幕**不**被压暗。
    for (const veil of Object.values(geo.veils)) expect(veil.display).toBe('none');
    expect(geo.ring.display).toBe('none');
    // 气泡居中（既有口径：目标不在 ⇒ 不挖洞、气泡居中、流程不中断）。
    expect(geo.bubble.transform).toBe('translate(-50%, -50%)');
    // 气泡居中且**不越出视口**（要求③）。
    expect(geo.bubble.left - 160).toBeGreaterThanOrEqual(12);
    expect(geo.bubble.left + 160).toBeLessThanOrEqual(VW - 12);
    expect(geo.bubble.top - 70).toBeGreaterThanOrEqual(12);
    expect(geo.bubble.top + 70).toBeLessThanOrEqual(VH - 12);
    // 流程不中断：还能走到下一步。
    element.shadowRoot?.querySelector<HTMLElement>('[data-role="next"]')?.click();
    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('2/2');
  });

  test('要求①：目标只露一半（露一半也没法当洞）⇒ 同样退成居中气泡、不开遮罩', () => {
    const target = boxAt(10, VH - 20, 100, 200); // 下半截在视口外
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    for (const veil of Object.values(geo.veils)) expect(veil.display).toBe('none');
    expect(geo.ring.display).toBe('none');
    expect(geo.bubble.transform).toBe('translate(-50%, -50%)');
  });

  test('要求①：目标能滚进视口 ⇒ 滚完再挖洞（聚光环落在视口内）', () => {
    const target = boxAt(13, 1569, 614, 87);
    // 假装的"可滚"目标：scrollIntoView 把自己的 rect 挪进视口内。
    (target as HTMLElement & { scrollIntoView: (arg: unknown) => void }).scrollIntoView = () => {
      target.getBoundingClientRect = () =>
        ({ left: 13, top: 400, width: 614, height: 87, right: 627, bottom: 487, x: 13, y: 400 }) as DOMRect;
    };
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    expect(geo.ring.display).toBe('block');
    // 聚光环落在视口内（y=400 那一档），不是原地的 1569。
    expect(geo.ring.top).toBe(396);
    expect(geo.ring.top + geo.ring.height).toBeLessThanOrEqual(VH);
  });

  test('要求①：目标滚不动（scrollIntoView 抛错）⇒ 不开遮罩 + 居中气泡，流程不中断', () => {
    const target = boxAt(13, 1569, 614, 87);
    (target as HTMLElement & { scrollIntoView: (arg: unknown) => void }).scrollIntoView = () => {
      throw new Error('滚不动（固定定位 / overflow:hidden）');
    };
    const element = mount([stepWith(target), { ...stepWith(target), id: 's2', title: '两步' }]);
    element.start();

    const geo = readGeometry(element);
    for (const veil of Object.values(geo.veils)) expect(veil.display).toBe('none');
    expect(geo.ring.display).toBe('none');
    expect(geo.bubble.transform).toBe('translate(-50%, -50%)');
    expect(geo.bubble.left + 160).toBeLessThanOrEqual(VW - 12);
    // 流程不中断：还能走到下一步。
    element.shadowRoot?.querySelector<HTMLElement>('[data-role="next"]')?.click();
    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('2/2');
  });

  test('要求②：遮罩按视口裁剪 —— 四块遮罩之和 = 视口减去洞', () => {
    const target = boxAt(10, 20, 100, 40); // 完整在视口内
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    // 洞 = 目标盒外扩 4px。
    expect(geo.ring.left).toBe(6);
    expect(geo.ring.top).toBe(16);
    expect(geo.ring.width).toBe(108);
    expect(geo.ring.height).toBe(48);
    // 四块遮罩不得超出视口。
    expect(geo.veils['veil-t'].top + geo.veils['veil-t'].height).toBeLessThanOrEqual(VH);
    expect(geo.veils['veil-b'].top + geo.veils['veil-b'].height).toBeLessThanOrEqual(VH);
    expect(geo.veils['veil-l'].left + geo.veils['veil-l'].width).toBeLessThanOrEqual(VW);
    expect(geo.veils['veil-r'].left + geo.veils['veil-r'].width).toBeLessThanOrEqual(VW);
    // 遮罩总面积 = 视口面积 - 洞面积（洞不被遮罩盖住）。
    const covered = Object.values(geo.veils).reduce(
      (sum, veil) => sum + veil.width * veil.height,
      0
    );
    expect(covered).toBe(VW * VH - 108 * 48);
  });

  test('要求②：目标贴着视口下沿 ⇒ 遮罩不得盖到视口外，洞的下边夹在视口内', () => {
    const target = boxAt(10, VH - 30, 100, 30); // 贴着下沿，完整在视口内
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    expect(geo.ring.display).toBe('block');
    expect(geo.ring.top + geo.ring.height).toBeLessThanOrEqual(VH);
    expect(geo.veils['veil-t'].height).toBeLessThanOrEqual(VH);
    expect(geo.veils['veil-b'].height).toBeGreaterThanOrEqual(0);
    expect(geo.veils['veil-b'].top).toBeLessThanOrEqual(VH);
  });

  test('要求③：气泡夹在视口内（目标贴右下角时也不越界）', () => {
    const target = boxAt(VW - 120, VH - 40, 100, 40);
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    // jsdom 量不到气泡实宽 ⇒ 按兜底 320×140 算。
    expect(geo.bubble.left).toBeGreaterThanOrEqual(12);
    expect(geo.bubble.left + 320).toBeLessThanOrEqual(VW - 12);
    expect(geo.bubble.top).toBeGreaterThanOrEqual(12);
    expect(geo.bubble.top + 140).toBeLessThanOrEqual(VH - 12);
  });

  test('要求④：目标完整在视口内（桌面形态）⇒ 遮罩形态与聚光位置逐字不变', () => {
    const target = boxAt(10, 20, 100, 40);
    const element = mount([stepWith(target)]);
    element.start();

    const geo = readGeometry(element);
    expect(geo.veils['veil-t'].display).toBe('block');
    expect(geo.veils['veil-t'].left).toBe(0);
    expect(geo.veils['veil-t'].top).toBe(0);
    expect(geo.veils['veil-t'].width).toBe(VW);
    expect(geo.veils['veil-t'].height).toBe(16);
    expect(geo.veils['veil-b'].top).toBe(64);
    expect(geo.veils['veil-b'].height).toBe(VH - 64);
    expect(geo.veils['veil-l'].left).toBe(0);
    expect(geo.veils['veil-l'].top).toBe(16);
    expect(geo.veils['veil-l'].width).toBe(6);
    expect(geo.veils['veil-l'].height).toBe(48);
    expect(geo.veils['veil-r'].left).toBe(114);
    expect(geo.veils['veil-r'].width).toBe(VW - 114);
    expect(geo.ring.display).toBe('block');
    expect(geo.ring.left).toBe(6);
    expect(geo.ring.top).toBe(16);
    expect(geo.ring.width).toBe(108);
    expect(geo.ring.height).toBe(48);
    // 气泡贴在洞下方（下方放得下）。
    expect(geo.bubble.top).toBe(72);
    expect(geo.bubble.left).toBe(12);
  });
});
