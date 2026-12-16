/**
 * 用例职责：钉住**开发包（dev pack）内置数据** —— 形状过校验器、六映射逐条、配方逐层齐全、
 *   viewer open 值合法。
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I.3 ①「开发包」表（:629 起）
 *   + `src/core/project-pack.ts` 校验器（§I.1 形状）。
 * 边界：只测纯数据，不接线、不碰 runtime / world / gateway。
 */

import { DEV_PROJECT_TYPE_PACK } from '../dev-pack';
import {
  PACK_BUILDING_LAYERS,
  VIEWER_OPEN_MODES,
  resolveKindOrFallback,
  validateProjectTypePack,
} from '../project-pack';

describe('DEV_PROJECT_TYPE_PACK：形状过校验器', () => {
  test('validateProjectTypePack 零错误、放行', () => {
    const result = validateProjectTypePack(DEV_PROJECT_TYPE_PACK);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test('六种 kind 全部进词表', () => {
    expect(DEV_PROJECT_TYPE_PACK.kinds.map((def) => def.kind).sort()).toEqual(
      ['code', 'design', 'release', 'research', 'review', 'test'].sort(),
    );
  });
});

describe('DEV_PROJECT_TYPE_PACK：六映射（kind→设施）逐条断言', () => {
  /** §I.3 ① 开发包表的权威原文：research→图书馆；design→画室；code→机房；test→实验室；review→评审室；release→发布台。 */
  const EXPECTED: ReadonlyArray<readonly [string, string, string]> = [
    ['research', 'library', '图书馆'],
    ['design', 'design-studio', '画室'],
    ['code', 'machine-room', '机房'],
    ['test', 'laboratory', '实验室'],
    ['review', 'review-room', '评审室'],
    ['release', 'release-dock', '发布台'],
  ];

  test.each(EXPECTED)('kind %s 落进设施 %s（%s）', (kind, facilityId, label) => {
    const facility = resolveKindOrFallback(DEV_PROJECT_TYPE_PACK, kind);
    expect(facility.id).toBe(facilityId);
    expect(facility.label).toBe(label);
    expect(facility.servesKinds).toEqual([kind]);
  });

  test('设施恰好六栋，且每栋只承接自己那一种 kind', () => {
    expect(DEV_PROJECT_TYPE_PACK.facilities).toHaveLength(6);
    for (const facility of DEV_PROJECT_TYPE_PACK.facilities) {
      expect(facility.servesKinds).toHaveLength(1);
      expect(DEV_PROJECT_TYPE_PACK.kinds.some((def) => def.kind === facility.servesKinds[0])).toBe(
        true,
      );
    }
  });
});

describe('DEV_PROJECT_TYPE_PACK：设施配方逐层齐全', () => {
  test.each(DEV_PROJECT_TYPE_PACK.facilities.map((f) => [f.id, f] as const))(
    '%s：六层 key 都在、占地恒 48',
    (_id, facility) => {
      expect(Object.keys(facility.recipe.layers).sort()).toEqual(
        [...PACK_BUILDING_LAYERS].sort(),
      );
      for (const layer of PACK_BUILDING_LAYERS) {
        // 素材包许可未核、未下载 ⇒ 六层 itemId 全为空串占位（schema 口径：空串 = 该层无素材）。
        expect(facility.recipe.layers[layer].itemId).toBe('');
      }
      expect(facility.recipe.footprintPx).toBe(48);
      expect(facility.recipe.packId).toBe(DEV_PROJECT_TYPE_PACK.id);
      expect(facility.recipe.facilityId).toBe(facility.id);
    },
  );
});

describe('DEV_PROJECT_TYPE_PACK：成果查看', () => {
  test('viewer 的 open 值都在合法词表内', () => {
    for (const viewer of DEV_PROJECT_TYPE_PACK.viewers) {
      expect(VIEWER_OPEN_MODES).toContain(viewer.open);
    }
  });

  test('§I.3 ① 表「怎么看」列直译：报告渲染 / 图片预览 / 应用内 HTML（diff 视图）都在', () => {
    const opens = new Set(DEV_PROJECT_TYPE_PACK.viewers.map((viewer) => viewer.open));
    expect(opens.has('report-render')).toBe(true);
    expect(opens.has('image-preview')).toBe(true);
    expect(opens.has('in-app-html')).toBe(true);
  });

  test('视频有出口：内置 video-preview 查看器认领常见视频容器', () => {
    // §I.3 ① 表没写视频的「怎么看」（原文只到报告 / 图 / HTML / diff），
    //   但 §I 硬约束明说「图与视频 = 落进项目文件夹的文件」⇒ 视频必须有打开方式，
    //   否则视频成果没有出口。open 取 VIEWER_OPEN_MODES 里的合法值 'video-preview'。
    const video = DEV_PROJECT_TYPE_PACK.viewers.find((viewer) => viewer.open === 'video-preview');
    expect(video).toBeDefined();
    expect(video?.match.ext).toEqual(expect.arrayContaining(['mp4', 'webm', 'mov']));
    expect(video?.match.mime).toEqual(
      expect.arrayContaining(['video/mp4', 'video/webm', 'video/quicktime']),
    );
  });

  test('release 的成果原文「怎么看」为「—」⇒ 不给变更集 viewer（不猜）', () => {
    // §I.3 ① 表 release 行「怎么看」列原文是「—」，本包不发明查看方式；
    // viewer 的 match 里也不得出现变更集类成果（changeset / release-notes 等）的认领规则。
    const exts = DEV_PROJECT_TYPE_PACK.viewers.flatMap((viewer) => viewer.match.ext ?? []);
    const mimes = DEV_PROJECT_TYPE_PACK.viewers.flatMap((viewer) => viewer.match.mime ?? []);
    expect(exts).not.toContain('changeset');
    expect(mimes).not.toContain('application/changeset');
    // 但 release 的设施存在（六映射的设施侧不受影响）：
    expect(resolveKindOrFallback(DEV_PROJECT_TYPE_PACK, 'release').id).toBe('release-dock');
  });
});
