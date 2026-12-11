#!/usr/bin/env node
/**
 * check-asset-ledger.mjs —— LPC / OGA 素材台账离线校验
 *
 * 用法：
 *   node scripts/check-asset-ledger.mjs              # 校验 docs/assets/lpc-oga-ledger.md
 *   node scripts/check-asset-ledger.mjs --verbose    # 同上，额外打印分段明细
 *   node scripts/check-asset-ledger.mjs --selftest   # 内置样本自测（不读仓库文件）
 *
 * 解析口径：
 *   - 逐行扫描，命中 Markdown 表格行（行首为 `|`）才进解析；
 *   - 跳过表头行（首列 `包名`）与 `|---|` 分隔行；
 *   - 「现状说明」一节单独归类统计（那几行是**已装素材的 GPL 档登记**，
 *     结论一律「不用」），其余小节为候选包行；
 *   - 校验对**所有**解析到的行一视同仁（前 6 列非空 + 「可用」行的许可列落在白名单）。
 *
 * 校验规则：
 *   - 每行前 6 列（包名 / 作者 / 来源链接 / 许可 / 结论 / 可供合成器的层）必须非空；
 *   - 「结论」列只能是「可用」或「不用」；
 *   - 「可用」行的「许可」列必须整体落在白名单：CC0 / CC-BY / CC-BY-SA / OGA-BY / OGA-SA
 *     （前缀匹配，允许带版本号与 3.0+ 写法），出现 GPL 字样或非白名单档位一律拦下；
 *   - 「不用」行放行，只做计数；
 *   - 各列里引用上游原文的「」引文：括号必须成对、直双引号必须成对、不得残留弯引号
 *     （上游 HTML 里 `&quot;` 与弯引号混用，自动转换容易留下残渣）。
 *
 * 归一化顺序（**要紧**）：许可列先做实体 / 引号 / 省略号归一，**再**按分隔符切档位。
 * 先切后归一会把 `…` 留在记号里，既切不出档位、也比不上游原文，产生假阳性 mismatch。
 *
 * 本脚本**不联网**，只读本仓一个文件；`--selftest` 模式下连仓库文件都不读。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const LEDGER_REL = 'docs/assets/lpc-oga-ledger.md';

/** 可用档位白名单（前缀匹配；顺序有意义：长的写前面）。 */
const WHITELIST = ['CC0', 'CC-BY-SA', 'OGA-SA', 'OGA-BY', 'CC-BY'];

/** 结论列的合法取值。 */
const VERDICT_USABLE = '可用';
const VERDICT_UNUSABLE = '不用';

/** 台账固定 7 列；前 6 列要求非空。 */
const COLUMNS = [
  '包名',
  '作者',
  '来源链接',
  '许可（上游原文）',
  '结论（可用 / 不用）',
  '可供合成器的层',
  '依据或备注',
];

/** 「现状说明」一节的标题关键词——该节行单独归类，不按候选包口径统计。 */
const CURRENT_STATE_SECTION = '现状说明';

/**
 * 拆一行表格：去掉首尾竖线，按竖线切分并 trim。
 * @param {string} line
 * @returns {string[]}
 */
export function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

/**
 * 是否是 `| --- | --- |` 这类分隔行。
 * @param {string[]} cells
 */
export function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, '')));
}

/**
 * 是否是表头行：首列为「包名」，或「结论」列的列名就是表头文字。
 * @param {string[]} cells
 */
export function isHeaderRow(cells) {
  if (cells.length > 0 && cells[0] === COLUMNS[0]) return true;
  const verdictHeader = cells[4];
  return verdictHeader === COLUMNS[4] || verdictHeader === '结论';
}

/**
 * 解析台账正文，返回数据行与跳过统计。
 * @param {string} text
 */
export function parseLedger(text) {
  const rows = [];
  const skipped = { header: 0, separator: 0 };
  let section = '(前言)';
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, index) => {
    const line = raw.trim();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      section = heading[1].trim();
      return;
    }
    if (!line.startsWith('|')) return;
    const cells = splitRow(line);
    if (isSeparatorRow(cells)) {
      skipped.separator += 1;
      return;
    }
    // 紧跟在分隔行上面的那一行是表头（Markdown 结构判定，不靠列名硬猜）
    const next = (lines[index + 1] || '').trim();
    const nextIsSeparator = next.startsWith('|') && isSeparatorRow(splitRow(next));
    if (isHeaderRow(cells) || nextIsSeparator) {
      skipped.header += 1;
      return;
    }
    rows.push({
      line: index + 1,
      section,
      isCurrentState: section.includes(CURRENT_STATE_SECTION),
      cells,
    });
  });

  return { rows, skipped };
}

/** HTML 实体对照表（台账里可能出现的那些；数值实体另走 decodeHtmlEntities）。 */
const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

/**
 * 解码 HTML 实体：命名实体查表，数值实体（`&#NN;` / `&#xHH;`）走码点。
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  return String(text ?? '').replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (match, name) => {
      if (name[0] === '#') {
        const code =
          name[1] === 'x' || name[1] === 'X'
            ? Number.parseInt(name.slice(2), 16)
            : Number.parseInt(name.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, key)
        ? HTML_ENTITIES[key]
        : match;
    },
  );
}

/**
 * 归一化许可列文本：**实体 → 引号样式 → 省略号**，最后才轮到切分。
 *
 * 顺序不能倒：上游 HTML 里 `&quot;` / `&ldquo;` / `…` 混用，
 * 自动转换到台账时可能留下未解码实体、弯引号、以及 U+2026 省略号。
 * 若先按分隔符切分、后归一化，省略号会留在记号里——既切不出档位、
 * 也比不上游原文，于是报出**假阳性** mismatch。归一化必须先于切分。
 *
 * @param {string} cell
 * @returns {string}
 */
export function normalizeLicenseCell(cell) {
  let s = decodeHtmlEntities(cell);
  // 弯引号 → 直引号
  s = s.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"');
  // 省略号 → 三个点（U+2026 / U+22EF / 中文连用句点）
  s = s.replace(/[…⋯]/g, '...').replace(/。{2,}/g, '...');
  // 零宽与不换行空格
  s = s.replace(/[\u00a0\u200b\u200c\u200d\u2060\ufeff]/g, ' ');
  return s.trim();
}

/**
 * 把许可列按分隔符切成档位记号。
 *
 * 切分前一定先过 `normalizeLicenseCell`；省略号（`…` / `...`）也是分隔符，
 * 这样「CC-BY-SA 3.0 … 某档」这种写法里的每一档都会被独立判定，
 * 而不是被前面的档位前缀顺带放行。
 *
 * @param {string} cell
 * @returns {string[]}
 */
export function splitLicenseTokens(cell) {
  return normalizeLicenseCell(cell)
    .split(/[/、，,;；]|\s+and\s+|\.\.\./i)
    .map((token) => token.replace(/^[\s"']+|[\s"']+$/g, '').trim())
    .filter((token) => token.length > 0);
}

/**
 * 判断一个档位记号是否落在白名单（前缀匹配）。
 * @param {string} token
 * @returns {string|null} 命中的白名单项，未命中返回 null
 */
export function matchWhitelist(token) {
  const upper = token.toUpperCase();
  for (const prefix of WHITELIST) {
    if (!upper.startsWith(prefix)) continue;
    const rest = upper.slice(prefix.length);
    // 前缀后面不能紧跟字母或数字（否则 "CC-BYZ" 会被误当成 "CC-BY"）
    if (rest === '' || !/[A-Z0-9]/.test(rest[0])) return prefix;
  }
  return null;
}

/**
 * 校验「可用」行的许可列。
 * @param {string} cell
 * @param {string} label 行标签
 * @returns {string[]} 问题列表
 */
export function checkLicenseCell(cell, label) {
  const problems = [];
  const value = normalizeLicenseCell(cell);

  if (/gpl/i.test(value)) {
    problems.push(`${label}：「可用」行的许可列出现 GPL 字样（原文「${value}」），GPL 档不收`);
  }

  const tokens = splitLicenseTokens(cell);
  if (tokens.length === 0) {
    problems.push(`${label}：「可用」行的许可列没有可识别的档位`);
    return problems;
  }

  for (const token of tokens) {
    if (matchWhitelist(token)) continue;
    problems.push(
      `${label}：许可档位「${token}」不在白名单（${WHITELIST.join(' / ')}）`,
    );
  }
  return problems;
}

/**
 * 校验各列里引用上游原文的「」引文：
 *   - 「」必须成对闭合（自动转换常把闭引号吃掉）；
 *   - 引文里不得残留弯引号（弯引号一律归一为直引号）；
 *   - 引文里的直双引号必须成对——上游原文的 `"..."` 是一对，
 *     只剩半个引号就是转换残渣。
 * @param {string[]} cells
 * @param {string} label
 * @returns {string[]}
 */
export function checkQuotedSegments(cells, label) {
  const problems = [];
  cells.forEach((cell, index) => {
    const text = cell || '';
    const open = (text.match(/「/g) || []).length;
    const close = (text.match(/」/g) || []).length;
    if (open !== close) {
      problems.push(
        `${label}：第 ${index + 1} 列的引用括号不成对（「×${open} / 」×${close}），上游原文引号必须成对闭合`,
      );
    }
    const re = /「([^」]*)」/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const segment = m[1];
      if (/[‘’‚‛′“”„‟″]/.test(segment)) {
        problems.push(
          `${label}：第 ${index + 1} 列的引文里残留弯引号，样式要归一为直引号`,
        );
      }
      const straight = (segment.match(/"/g) || []).length;
      if (straight % 2 !== 0) {
        problems.push(
          `${label}：第 ${index + 1} 列的引文里直双引号不成对（${straight} 个），上游原文的成对引号不能只留一半`,
        );
      }
    }
  });
  return problems;
}

/**
 * 校验单行。
 * @param {{line:number, section:string, cells:string[]}} row
 * @returns {string[]} 问题列表
 */
export function validateRow(row) {
  const problems = [];
  const cells = row.cells;
  const label = `第 ${row.line} 行（${cells[0] || '(空包名)'}）`;

  if (cells.length < COLUMNS.length) {
    problems.push(`${label}：列数不足，期望 ${COLUMNS.length} 列，实际 ${cells.length} 列`);
  }

  for (let i = 0; i < 6; i += 1) {
    const cell = cells[i] || '';
    if (cell.trim() === '') {
      problems.push(`${label}：第 ${i + 1} 列「${COLUMNS[i]}」为空`);
    }
  }

  const verdict = (cells[4] || '').trim();
  if (verdict !== VERDICT_USABLE && verdict !== VERDICT_UNUSABLE) {
    problems.push(
      `${label}：结论列只能是「${VERDICT_USABLE}」或「${VERDICT_UNUSABLE}」，实际「${verdict}」`,
    );
  }

  if (verdict === VERDICT_USABLE) {
    problems.push(...checkLicenseCell(cells[3] || '', label));
  }

  problems.push(...checkQuotedSegments(cells, label));

  return problems;
}

/**
 * 跑一次完整校验（正常模式与 selftest 共用同一条代码路径）。
 * @param {string} text 台账正文
 */
export function runCheck(text) {
  const { rows, skipped } = parseLedger(text);
  const problems = [];
  for (const row of rows) {
    problems.push(...validateRow(row));
  }

  let usable = 0;
  let unusable = 0;
  const bySection = new Map();
  for (const row of rows) {
    const verdict = (row.cells[4] || '').trim();
    if (verdict === VERDICT_USABLE) usable += 1;
    if (verdict === VERDICT_UNUSABLE) unusable += 1;
    const key = row.isCurrentState ? `${CURRENT_STATE_SECTION}（已装素材登记）` : row.section;
    bySection.set(key, (bySection.get(key) || 0) + 1);
  }

  return {
    rows: rows.length,
    usable,
    unusable,
    problems,
    skipped,
    bySection,
    exitCode: problems.length > 0 ? 1 : 0,
  };
}

/**
 * 内置样本自测：不读任何仓库文件，只用内存里的样本文本。
 * @returns {number} 退出码
 */
export function selftest() {
  const header = `| ${COLUMNS.join(' | ')} |\n| ${COLUMNS.map(() => '---').join(' | ')} |`;
  const samples = [
    {
      name: '合法「可用」行（CC-BY-SA 两档并列）',
      expect: 'pass',
      text: `${header}\n| [LPC] Terrains | bluecarrot16 | https://opengameart.org/content/lpc-terrains | CC-BY-SA 4.0 / CC-BY-SA 3.0 | 可用 | 地形层 | 上游原文抄录 |`,
    },
    {
      name: '合法「不用」行（许可列含 GPL 仍放行，只计数）',
      expect: 'pass',
      text: `${header}\n| 已装条目 · GPL 3.0 档 | 上游作者 | https://example.invalid/LICENSE | GPL 3.0 | 不用 | — | 已装但 GPL |`,
    },
    {
      name: '「可用」行却标了 GPL（必须拦下）',
      expect: 'block',
      mustMention: 'GPL',
      text: `${header}\n| [LPC] Misc | Lanea Zimmerman | https://opengameart.org/content/lpc-misc | CC-BY 3.0 / GPL 3.0 | 可用 | 道具层 | 混档 |`,
    },
    {
      name: '「可用」行的许可列整格都是 GPL（必须拦下）',
      expect: 'block',
      mustMention: 'GPL',
      text: `${header}\n| [LPC] Mountains from The Mana World | bluecarrot16 | https://opengameart.org/content/lpc-mountains-from-the-mana-world | GPL 2.0 | 可用 | 地形层 | 纯 GPL 档 |`,
    },
    {
      name: '「可用」行用了非白名单档位（必须拦下）',
      expect: 'block',
      text: `${header}\n| 某包 | 某作者 | https://example.invalid/x | Permission granted by author | 可用 | 建筑层 | 许可不明 |`,
    },
    {
      name: '前 6 列有空列（必须拦下）',
      expect: 'block',
      text: `${header}\n| [LPC] Walls | bluecarrot16 |  | CC-BY-SA 3.0 | 可用 | 建筑层 | 来源链接为空 |`,
    },
    {
      name: '结论列写错（必须拦下）',
      expect: 'block',
      text: `${header}\n| [LPC] Floors | bluecarrot16 | https://opengameart.org/content/lpc-floors | CC-BY-SA 4.0 | 可能可用 | 建筑层 | 结论取值非法 |`,
    },
    {
      name: '表头行与分隔行不计入解析行数',
      expect: 'rows:1',
      text: `${header}\n| [LPC] Terrains | bluecarrot16 | https://opengameart.org/content/lpc-terrains | CC-BY-SA 3.0 | 可用 | 地形层 | 依据 |`,
    },
    {
      name: '许可列的省略号归一后再切分（尾随「…」不得造成假阳性 mismatch）',
      expect: 'pass',
      text: `${header}\n| [LPC] Terrains | bluecarrot16 | https://opengameart.org/content/lpc-terrains | CC-BY-SA 3.0 … | 可用 | 地形层 | 上游原文抄录 |`,
    },
    {
      name: '许可列的省略号后面藏着非白名单档位（必须拦下）',
      expect: 'block',
      text: `${header}\n| 某包 | 某作者 | https://example.invalid/x | CC-BY-SA 3.0 … Permission granted by author | 可用 | 建筑层 | 省略号后那档要被独立判定 |`,
    },
    {
      name: '许可列的 HTML 实体与弯引号归一（&quot; / &ldquo;）',
      expect: 'pass',
      text: `${header}\n| [LPC] Terrains | bluecarrot16 | https://opengameart.org/content/lpc-terrains | &quot;CC-BY-SA 4.0&quot; / &ldquo;CC-BY-SA 3.0&rdquo; | 可用 | 地形层 | 上游原文抄录 |`,
    },
    {
      name: '引文里直双引号不成对（必须拦下）',
      expect: 'block',
      text: `${header}\n| [LPC] Walls | bluecarrot16 | https://opengameart.org/content/lpc-walls | CC-BY-SA 3.0 | 可用 | 建筑层 | 署名原文：「"[LPC] Walls" by bluecarrot16, "See CREDITS-walls.txt」 |`,
    },
    {
      name: '引文括号不成对（必须拦下）',
      expect: 'block',
      text: `${header}\n| [LPC] Walls | bluecarrot16 | https://opengameart.org/content/lpc-walls | CC-BY-SA 3.0 | 可用 | 建筑层 | 署名原文：「"[LPC] Walls" by bluecarrot16. See CREDITS-walls.txt |`,
    },
  ];

  let failed = 0;

  for (const sample of samples) {
    const result = runCheck(sample.text);

    if (sample.expect === 'pass') {
      if (result.problems.length > 0) {
        failed += 1;
        console.error(`✗ 样本「${sample.name}」应通过，却报出：${result.problems.join('；')}`);
      } else {
        console.log(`✓ 样本「${sample.name}」通过（rows: ${result.rows}, usable: ${result.usable}）`);
      }
      continue;
    }

    if (sample.expect === 'rows:1') {
      if (result.rows === 1 && result.problems.length === 0) {
        console.log(`✓ 样本「${sample.name}」通过（rows: ${result.rows}, usable: ${result.usable}）`);
      } else {
        failed += 1;
        console.error(
          `✗ 样本「${sample.name}」解析行数应为 1，实际 ${result.rows}，问题：${result.problems.join('；') || '(无)'}`,
        );
      }
      continue;
    }

    // expect === 'block'
    if (result.problems.length === 0) {
      failed += 1;
      console.error(`✗ 样本「${sample.name}」应被拦下，却通过了`);
      continue;
    }
    if (result.exitCode === 0) {
      failed += 1;
      console.error(`✗ 样本「${sample.name}」被拦下时退出码应为非零，实际 ${result.exitCode}`);
      continue;
    }
    const joined = result.problems.join('；');
    if (sample.mustMention && !joined.includes(sample.mustMention)) {
      failed += 1;
      console.error(`✗ 样本「${sample.name}」的拦截原因里应出现「${sample.mustMention}」，实际：${joined}`);
      continue;
    }
    console.log(`✓ 样本「${sample.name}」被拦下（退出码 ${result.exitCode}）`);
    for (const problem of result.problems) {
      console.log(`    拦截原因：${problem}`);
    }
  }

  if (failed > 0) {
    console.error(`selftest 失败：${failed} 个样本未通过`);
    return 1;
  }
  console.log(`selftest 全部通过（${samples.length} 个样本）`);
  return 0;
}

function main(argv) {
  if (argv.includes('--selftest')) {
    process.exit(selftest());
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledgerPath = path.resolve(here, '..', LEDGER_REL);
  const verbose = argv.includes('--verbose');

  let text;
  try {
    text = readFileSync(ledgerPath, 'utf8');
  } catch (error) {
    console.error(`读不到台账文件：${ledgerPath}`);
    console.error(error && error.message ? error.message : String(error));
    return 2;
  }

  const result = runCheck(text);

  if (result.problems.length > 0) {
    console.error(`台账校验未通过，共 ${result.problems.length} 处问题：`);
    for (const problem of result.problems) {
      console.error(`  - ${problem}`);
    }
    return 1;
  }

  console.log(`rows: ${result.rows}`);
  console.log(`usable: ${result.usable}`);

  if (verbose) {
    console.log(`unusable: ${result.usable === result.rows ? 0 : result.rows - result.usable}`);
    console.log(`skipped-header-rows: ${result.skipped.header}`);
    console.log(`skipped-separator-rows: ${result.skipped.separator}`);
    for (const [section, count] of result.bySection) {
      console.log(`section ${section}: ${count}`);
    }
  }

  return 0;
}

process.exit(main(process.argv.slice(2)));
