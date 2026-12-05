/**
 * 生成 LPC 素材的**许可与署名**文件（task_213）。
 *
 * 输入：`assets/sheet_definitions/`（上游真实定义）+ 上游 commit（由安装脚本传入）。
 * 输出：
 *   - `assets/spritesheets/ATTRIBUTION.md` —— 人读的署名清单（许可档位 / 作者索引 / 逐条署名）。
 *   - `assets/spritesheets/credits.json`    —— 机器读的同一份数据（供程序消费）。
 *
 * ★ 为什么署名要**逐条照抄上游**：
 *   LPC 素材一件多许可是常态（上游 credits 里常见 `OGA-BY 3.0` + `CC-BY-SA 3.0` + `GPL 3.0`），
 *   作者也有几十位。把它们统统写成 CC0 或只留一句「LPC 素材」= 违反上游许可条款。
 *   所以：作者 / 许可 / 来源 URL 全部按上游原文留档，许可档位**逐档统计**（不合并、不取最宽松）。
 *
 * 用法：
 *   npx tsx scripts/generate-lpc-attribution.ts --commit <sha> --upstream-url <url>
 */

import * as path from 'path';

import {
  buildAttribution,
  readSheetDefinitions,
  renderAttributionMarkdown,
  writeJsonFile,
  writeTextFile,
} from './lib/lpc-assets';

const PROJECT_ROOT = path.resolve(__dirname, '..');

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
  const upstreamUrl = readArg(
    'upstream-url',
    'https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator',
  );
  const commit = readArg('commit', 'unknown');
  const generatedAt = readArg('generated-at', new Date().toISOString());

  const { files, errors } = readSheetDefinitions(sheetDefinitionsDir);
  for (const error of errors) {
    console.error(`[generate-attribution] 解析失败：${error}`);
  }
  if (files.length === 0) {
    console.error(`[generate-attribution] 没有找到任何 sheet 定义：${sheetDefinitionsDir}`);
    process.exit(1);
  }

  const model = buildAttribution(files);

  const attributionPath = path.join(outDir, 'ATTRIBUTION.md');
  writeTextFile(
    attributionPath,
    renderAttributionMarkdown(model, { upstreamUrl, commit, generatedAt }),
  );

  const creditsPath = path.join(outDir, 'credits.json');
  writeJsonFile(creditsPath, {
    upstream: { url: upstreamUrl, commit },
    generatedAt,
    creditedItems: model.creditedItems,
    creditEntries: model.creditEntries,
    authorCount: model.authorCount,
    licenses: model.licenses,
    authors: model.authors,
    items: model.items,
  });

  console.log(
    `[generate-attribution] ${model.creditedItems} 个条目 / ${model.creditEntries} 条 credits / ` +
      `${model.authorCount} 位作者 / ${model.licenses.length} 档许可`,
  );
  console.log(`[generate-attribution] 生成 ${attributionPath}`);
  console.log(`[generate-attribution] 生成 ${creditsPath}`);

  if (errors.length > 0) {
    console.error(`[generate-attribution] 有 ${errors.length} 个定义解析失败（已跳过）。`);
    process.exit(1);
  }
}

main();
