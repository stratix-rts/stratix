/**
 * 生成运行时用的 LPC 元数据：`item-metadata.json` + `category-tree.json`。
 *
 * ★ 输出位置（task_213 修的断裂）：
 *   运行时读的是 **`assets/spritesheets/item-metadata.json`**
 *   （vite `publicDir: 'assets'` 把 assets/ 挂在站点根 ⇒ 素材根 = `/spritesheets`
 *     ⇒ `PartRegistry` 请求 `/spritesheets/item-metadata.json`；
 *    electron 正式包走 file:// 相对基址 ⇒ 同一路径落在 `dist/frontend/spritesheets/`）。
 *   旧版把结果写到 `public/spritesheets/` —— 那条路**运行时读不到**
 *   （public/ 是另一个静态根，与 assets/ 不同源），是典型的「生成了一处、读的是另一处」。
 *   现在生成与读取**同一处**（assets/spritesheets/），由 scripts/setup-lpc-assets.sh 串起来。
 *
 * 用法：
 *   npx tsx scripts/generate-metadata.ts
 *   npx tsx scripts/generate-metadata.ts --sheet-definitions <dir> --out-dir <dir>
 */

import * as path from 'path';

import {
  buildMetadata,
  readSheetDefinitions,
  writeJsonFile,
} from './lib/lpc-assets';

const PROJECT_ROOT = path.resolve(__dirname, '..');

/** 解析 `--key value` 形式的命令行参数。 */
function readArg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && index + 1 < process.argv.length) {
    return process.argv[index + 1];
  }
  return fallback;
}

function main(): void {
  const sheetDefinitionsDir = path.resolve(
    PROJECT_ROOT,
    readArg('sheet-definitions', path.join('assets', 'sheet_definitions')),
  );
  const outDir = path.resolve(PROJECT_ROOT, readArg('out-dir', path.join('assets', 'spritesheets')));

  console.log(`[generate-metadata] sheet_definitions = ${sheetDefinitionsDir}`);

  const { files, errors } = readSheetDefinitions(sheetDefinitionsDir);
  for (const error of errors) {
    console.error(`[generate-metadata] 解析失败：${error}`);
  }
  if (files.length === 0) {
    console.error(`[generate-metadata] 没有找到任何 sheet 定义：${sheetDefinitionsDir}`);
    console.error('   先跑 scripts/setup-lpc-assets.sh 装素材。');
    process.exit(1);
  }

  const { items, categoryTree } = buildMetadata(files);

  const metadataPath = path.join(outDir, 'item-metadata.json');
  const categoryPath = path.join(outDir, 'category-tree.json');
  writeJsonFile(metadataPath, items);
  writeJsonFile(categoryPath, categoryTree);

  console.log(`[generate-metadata] 生成 ${metadataPath}（${Object.keys(items).length} 个条目）`);
  console.log(`[generate-metadata] 生成 ${categoryPath}`);

  if (errors.length > 0) {
    console.error(`[generate-metadata] 有 ${errors.length} 个定义解析失败（已跳过）。`);
    process.exit(1);
  }
}

main();
