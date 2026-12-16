/**
 * 用例职责：钉住**成果查看路由层**（§I.1 `ViewerDef.open` 四式）——
 *   四式各至少一条命中、mime / ext 双通道、无命中回落、多条命中的**裁决口径**，
 *   以及「match 双空被校验拒收」的既有纪律。
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I.1（`ViewerDef` 形状：match{mime,ext} + open）
 *   + §I.3 ①（开发包表「成果类型 / 怎么看」两列）+ `src/core/project-pack.ts` 的 `resolveViewer` 口径注释。
 * 边界：纯函数 + 纯数据 —— 不接线、不碰 runtime / world / gateway；不碰 UI 皮肤。
 */

import { DEV_PROJECT_TYPE_PACK } from '../dev-pack';
import { resolveViewer, validateProjectTypePack, type ViewerDef } from '../project-pack';

const VIEWERS = DEV_PROJECT_TYPE_PACK.viewers;

/** 造一条 viewer（测试用的最小形状）。 */
function viewer(id: string, match: ViewerDef['match'], open: ViewerDef['open'] = 'in-app-html'): ViewerDef {
  return { id, label: id, match, open };
}

describe('resolveViewer：四式各至少一条命中', () => {
  const FOUR_MODES: readonly (readonly [string, string | null, string | null, string])[] = [
    ['text/markdown', 'md', 'report-render', '报告渲染'],
    ['image/png', 'png', 'image-preview', '图片预览'],
    ['video/mp4', 'mp4', 'video-preview', '视频预览'],
    ['text/html', 'htm', 'in-app-html', '应用内 HTML'],
  ];

  test.each(FOUR_MODES)('mime=%s / ext=%s ⇒ %s（%s）', (mime, ext, open, expectedLabel) => {
    const hit = resolveViewer(VIEWERS, mime, ext);
    expect(hit).toBeDefined();
    expect(hit?.open).toBe(open);
    expect(hit?.label).toBe(expectedLabel);
  });

  test('每式都只给 ext 通道也能命中（mime 缺省不误伤）', () => {
    expect(resolveViewer(VIEWERS, null, 'md')?.open).toBe('report-render');
    expect(resolveViewer(VIEWERS, null, 'png')?.open).toBe('image-preview');
    expect(resolveViewer(VIEWERS, null, 'mp4')?.open).toBe('video-preview');
    expect(resolveViewer(VIEWERS, null, 'htm')?.open).toBe('in-app-html');
  });

  test('每式都只给 mime 通道也能命中（ext 缺省不误伤）', () => {
    expect(resolveViewer(VIEWERS, 'text/markdown', null)?.open).toBe('report-render');
    expect(resolveViewer(VIEWERS, 'image/png', null)?.open).toBe('image-preview');
    expect(resolveViewer(VIEWERS, 'video/mp4', null)?.open).toBe('video-preview');
    expect(resolveViewer(VIEWERS, 'text/html', null)?.open).toBe('in-app-html');
  });

  test('四式两两不同（不会全都路由到同一个查看器）', () => {
    const opens = new Set(
      FOUR_MODES.map(([mime, ext]) => resolveViewer(VIEWERS, mime, ext)?.open),
    );
    expect(opens.size).toBe(4);
  });
});

describe('resolveViewer：mime / ext 双通道', () => {
  test('两个通道都命中同一个 viewer ⇒ 命中它', () => {
    const hit = resolveViewer(VIEWERS, 'image/png', 'png');
    expect(hit?.id).toBe('image-preview');
  });

  test('两个通道命中不同 viewer ⇒ mime 通道优先（mime 更精确描述内容类型）', () => {
    const custom = viewer('custom', { mime: ['application/x-custom'] });
    const report = viewer('report', { ext: ['md'] });
    const hit = resolveViewer([report, custom], 'application/x-custom', 'md');
    expect(hit?.id).toBe('custom');
  });

  test('只给 mime 时不查 ext 通道（ext 通道的值不会误命中）', () => {
    const hit = resolveViewer(VIEWERS, 'image/png', 'not-a-real-ext');
    expect(hit?.id).toBe('image-preview');
  });

  test('只给 ext 时不查 mime 通道（mime 通道的值不会误命中）', () => {
    const hit = resolveViewer(VIEWERS, 'not/a-real-mime', 'png');
    expect(hit?.id).toBe('image-preview');
  });
});

describe('resolveViewer：无命中回落（不猜、不自造第五种打开方式）', () => {
  test('两个通道都没人认领 ⇒ undefined', () => {
    expect(resolveViewer(VIEWERS, 'application/x-changeset', 'changeset')).toBeUndefined();
  });

  test('两个通道都没给 ⇒ undefined', () => {
    expect(resolveViewer(VIEWERS)).toBeUndefined();
    expect(resolveViewer(VIEWERS, null, null)).toBeUndefined();
    expect(resolveViewer(VIEWERS, '', '')).toBeUndefined();
  });

  test('查看器表为空 ⇒ undefined', () => {
    expect(resolveViewer([], 'text/html', 'html')).toBeUndefined();
  });

  test('没命中的那条不被就地改写（表本身只读）', () => {
    const before = JSON.stringify(VIEWERS);
    resolveViewer(VIEWERS, 'application/x-changeset', 'changeset');
    expect(JSON.stringify(VIEWERS)).toBe(before);
  });
});

describe('resolveViewer：多条命中的裁决口径', () => {
  test('同通道多条命中 ⇒ 窄认领优先（认领列表更短者更特异）', () => {
    const broad = viewer('broad', { ext: ['html', 'htm', 'xhtml'] });
    const narrow = viewer('narrow', { ext: ['html'] });
    expect(resolveViewer([broad, narrow], null, 'html')?.id).toBe('narrow');
    expect(resolveViewer([narrow, broad], null, 'html')?.id).toBe('narrow');
  });

  test('窄认领优先与声明序无关（换顺序结论不变）', () => {
    const a = viewer('a', { mime: ['text/html', 'text/plain'] });
    const b = viewer('b', { mime: ['text/html'] });
    expect(resolveViewer([a, b], 'text/html', null)?.id).toBe('b');
    expect(resolveViewer([b, a], 'text/html', null)?.id).toBe('b');
  });

  test('完全并列（认领列表一样长）⇒ 取声明序里先出现的那条', () => {
    const first = viewer('first', { ext: ['html'] });
    const second = viewer('second', { ext: ['html'] });
    expect(resolveViewer([first, second], null, 'html')?.id).toBe('first');
    expect(resolveViewer([second, first], null, 'html')?.id).toBe('second');
  });

  test('开发包里 html 被两条认领 ⇒ 窄认领的「应用内 HTML」胜出（口径已定案）', () => {
    // §I.3 ① 原文：research 的 HTML 报告走「报告渲染」、design 的设计稿 HTML 走「应用内 HTML」，
    //   两条 viewer 的 match 天然重叠；本仓读口口径 = 窄认领优先 ⇒ html 开成「应用内 HTML」，
    //   而 md / markdown（只被「报告渲染」认领）仍开成「报告渲染」。
    expect(resolveViewer(VIEWERS, 'text/html', 'html')?.id).toBe('in-app-html');
    expect(resolveViewer(VIEWERS, null, 'html')?.id).toBe('in-app-html');
    expect(resolveViewer(VIEWERS, null, 'md')?.id).toBe('report-render');
    expect(resolveViewer(VIEWERS, 'text/markdown', null)?.id).toBe('report-render');
  });
});

describe('resolveViewer：归一化（mime 带参数 / ext 带点 / 大小写）', () => {
  test('mime 带参数（; charset=…）⇒ 按主类型命中', () => {
    expect(resolveViewer(VIEWERS, 'text/html; charset=utf-8', null)?.id).toBe('in-app-html');
    expect(resolveViewer(VIEWERS, 'VIDEO/MP4', null)?.id).toBe('video-preview');
  });

  test('ext 带前导点 / 大小写 ⇒ 命中同一查看器', () => {
    expect(resolveViewer(VIEWERS, null, '.png')?.id).toBe('image-preview');
    expect(resolveViewer(VIEWERS, null, '.PNG')?.id).toBe('image-preview');
    expect(resolveViewer(VIEWERS, null, ' .MOV ')?.id).toBe('video-preview');
  });
});

describe('开发包：video-preview 内置定义', () => {
  const video = VIEWERS.find((item) => item.open === 'video-preview');

  test('内置表里有 open = video-preview 的查看器', () => {
    expect(video).toBeDefined();
    expect(video?.id).toBe('video-preview');
    expect(video?.label).toBe('视频预览');
  });

  test('认领常见视频容器（mp4 / webm / mov）与对应 mime', () => {
    expect(video?.match.ext).toEqual(expect.arrayContaining(['mp4', 'webm', 'mov']));
    expect(video?.match.mime).toEqual(
      expect.arrayContaining(['video/mp4', 'video/webm', 'video/quicktime']),
    );
  });

  test('视频容器路由到 video-preview（逐容器）', () => {
    for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'ogv']) {
      expect(resolveViewer(VIEWERS, null, ext)?.open).toBe('video-preview');
    }
  });

  test('视频 mime 路由到 video-preview（逐 mime）', () => {
    for (const mime of ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/ogg']) {
      expect(resolveViewer(VIEWERS, mime, null)?.open).toBe('video-preview');
    }
  });

  test('视频查看器不抢图片 / 报告的成果', () => {
    expect(resolveViewer(VIEWERS, 'image/png', 'png')?.open).toBe('image-preview');
    expect(resolveViewer(VIEWERS, 'text/markdown', 'md')?.open).toBe('report-render');
  });
});

describe('既有纪律：match 双空被校验拒收（不进路由层）', () => {
  const BASE_PACK = {
    id: 'probe',
    name: '探针包',
    version: '1',
    kinds: [{ kind: 'code', label: '写代码' }],
    facilities: [],
  };

  test('match = { mime: [], ext: [] } ⇒ 拒收并指明字段', () => {
    const result = validateProjectTypePack({
      ...BASE_PACK,
      viewers: [viewer('v', { mime: [], ext: [] })],
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'viewers[0].match', code: 'empty_list' }),
      ]),
    );
  });

  test('match = {} ⇒ 拒收并指明字段', () => {
    const result = validateProjectTypePack({
      ...BASE_PACK,
      viewers: [viewer('v', {})],
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'viewers[0].match', code: 'empty_list' }),
      ]),
    );
  });

  test('内置开发包自身过校验器（加 video-preview 之后仍然零错误）', () => {
    const result = validateProjectTypePack(DEV_PROJECT_TYPE_PACK);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
