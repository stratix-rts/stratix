/**
 * 单测：Atlas 全局地图页已下线（task_226 / S7，docs/DEPRECATION-atlas.md）—— 页面源码与挂载点必须真的删干净，
 *   不留死引用；迁移说明文档必须在。手法：读仓内文件（同 layer-tokens 的硬编码 z-index 扫描）。
 *   扫描范围 = src 下的非测试源码 + scripts；测试文件里为了断言「不 import 它」而出现的字面量不算。
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..', '..');
const EXTENSIONS = ['.ts', '.tsx', '.vue', '.html', '.css'];
/** 页面名本身（atlas-screen 覆盖标签名 / 文件名 / 路径各写法）与它的导出名；迁移说明只许出现在 docs/ 里。 */
const DEAD_TOKENS = [
  'atlas-screen',
  'ATLAS_SCREEN_TAG',
  'mountAtlasScreen',
  'AtlasScreenPort',
] as const;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EXTENSIONS.some((ext) => entry.name.endsWith(ext)) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('task_226 / S7：Atlas 页面已删除', () => {
  test('页面源码与其测试文件不存在', () => {
    expect(fs.existsSync(path.join(ROOT, 'src', 'hud', 'screens', 'atlas-screen.ts'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'src', 'hud', '__tests__', 'atlas-screen.test.ts'))).toBe(false);
  });

  test('src（非测试源码）与 scripts 里没有 Atlas 页的死引用', () => {
    const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'scripts'))];
    expect(files.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const token of DEAD_TOKENS) {
        if (text.includes(token)) offenders.push(`${path.relative(ROOT, file)}: ${token}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('迁移说明文档在，项目视图模型迁到了 panels', () => {
    expect(fs.existsSync(path.join(ROOT, 'docs', 'DEPRECATION-atlas.md'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'src', 'hud', 'panels', 'atlas-catalog.ts'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'src', 'hud', 'lib', 'atlas-focus-event.ts'))).toBe(true);
  });
});
