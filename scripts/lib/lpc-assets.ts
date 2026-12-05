/**
 * 文件职责：**LPC 素材供应链的纯逻辑层** —— 从上游 `sheet_definitions/` 派生
 *   ① 运行时元数据（item-metadata.json + category-tree.json）
 *   ② 许可与署名（ATTRIBUTION.md + credits.json）
 *
 * 输入：`assets/sheet_definitions/`（上游真实定义，由 scripts/setup-lpc-assets.sh 安装）。
 * 输出：内存里的数据模型 + 可写盘的字符串。
 * 禁止事项：
 *   1. 在本文件里写盘 / 起进程 —— 写盘由 CLI（scripts/generate-*.ts）负责，纯逻辑层好单测；
 *   2. 自己造元数据字段 —— 字段形状必须与运行时 `PartMetadata`（src/world/appearance/types.ts）一致；
 *   3. 把许可「归一成一档」（如统统写 CC0）—— 上游每条 credits 的许可各不相同，
 *      署名必须**照实**保留（作者 / 许可 / 来源 URL 逐条留档）。
 *
 * ★ 为什么元数据生成要跟「装素材」绑在一起：
 *   运行时读的是 `assets/spritesheets/item-metadata.json`（vite `publicDir: 'assets'`
 *   把 assets/ 挂在站点根 ⇒ 素材根 = `/spritesheets`），
 *   而元数据必须由**同一份**上游 sheet_definitions 生成 —— 两份真相必漂移。
 *   所以：装素材的脚本（setup-lpc-assets.sh）装完就现生成元数据与署名，中间没有手抄环节。
 */

import * as fs from 'fs';
import * as path from 'path';

/** 上游 credits 里的一条署名记录。 */
export interface LpcCredit {
  /** 上游记的文件/目录前缀（如 'body/bodies/male'）。 */
  readonly file?: string;
  /** 上游作者写的备注。 */
  readonly notes?: string;
  /** 作者列表（上游原文，不做改写）。 */
  readonly authors: readonly string[];
  /** 许可列表（上游原文，如 'CC-BY-SA 3.0' / 'GPL 3.0'）。 */
  readonly licenses: readonly string[];
  /** 来源 URL（上游原文）。 */
  readonly urls?: readonly string[];
}

/** 上游 sheet 定义（只声明本仓要用到的字段，其余忽略）。 */
export interface LpcSheetDefinition {
  readonly name: string;
  readonly priority?: number;
  readonly type_name: string;
  readonly layer_1: Readonly<Record<string, string | number | undefined>>;
  readonly layer_2?: Readonly<Record<string, string | number | undefined>>;
  readonly layer_3?: Readonly<Record<string, string | number | undefined>>;
  readonly variants?: readonly string[];
  readonly animations?: readonly string[];
  readonly credits?: readonly LpcCredit[];
  readonly path?: readonly string[];
  readonly tags?: readonly string[];
  readonly required_tags?: readonly string[];
  readonly excluded_tags?: readonly string[];
  readonly replace_in_path?: Readonly<Record<string, string>>;
  readonly preview_row?: number;
  readonly preview_column?: number;
  readonly preview_x_offset?: number;
  readonly preview_y_offset?: number;
  readonly match_body_color?: boolean;
  readonly ignore?: boolean;
}

/** 一份 sheet 定义 + 它的来源路径。 */
export interface LpcSheetFile {
  /** 条目 id = 文件名（去 .json）。 */
  readonly itemId: string;
  /** 相对 sheet_definitions 根的路径（posix 风格，用作分类树路径）。 */
  readonly relativePath: string;
  readonly definition: LpcSheetDefinition;
}

/** 运行时元数据条目（字段名与 src/world/appearance/types.ts 的 PartMetadata 对齐）。 */
export interface ItemMetadata {
  readonly itemId: string;
  readonly name: string;
  readonly priority: number | null;
  readonly typeName: string;
  readonly required: readonly string[];
  readonly animations: readonly string[];
  readonly tags: readonly string[];
  readonly requiredTags: readonly string[];
  readonly excludedTags: readonly string[];
  readonly path: readonly string[];
  readonly replaceInPath: Readonly<Record<string, string>>;
  readonly variants: readonly string[];
  readonly layers: Readonly<Record<string, Readonly<Record<string, string | number | undefined>>>>;
  readonly credits: readonly LpcCredit[];
  readonly previewRow: number;
  readonly previewColumn: number;
  readonly previewXOffset: number;
  readonly previewYOffset: number;
  readonly matchBodyColor: boolean;
}

/** 分类树节点。 */
export interface CategoryTree {
  readonly label?: string;
  readonly priority?: number | null;
  readonly required?: readonly string[];
  readonly animations?: readonly string[];
  readonly items: readonly string[];
  readonly children: Readonly<Record<string, CategoryTree>>;
}

/** 元数据 + 分类树（生成结果）。 */
export interface MetadataBundle {
  readonly items: Readonly<Record<string, ItemMetadata>>;
  readonly categoryTree: CategoryTree;
}

/** 素材支持但本仓用不到的体型（上游事实：素材目录里没有 teen/muscular/pregnant 各自的头部层）。 */
const SEXES = ['male', 'female', 'teen', 'child', 'muscular', 'pregnant'] as const;

/** 上游没写 animations 时的缺省值（与旧版 generate-metadata.ts 一致）。 */
const DEFAULT_ANIMATIONS = [
  'spellcast',
  'thrust',
  'walk',
  'slash',
  'shoot',
  'hurt',
  'watering',
];

/** 递归列出 sheet_definitions 下所有 .json 文件。 */
export function listSheetDefinitionFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        out.push(full);
      }
    }
  };
  if (!fs.existsSync(rootDir)) return out;
  walk(rootDir);
  return out.sort();
}

/** 读出全部 sheet 定义（解析失败的记进 errors，不静默吞掉）。 */
export function readSheetDefinitions(rootDir: string): {
  readonly files: readonly LpcSheetFile[];
  readonly errors: readonly string[];
} {
  const files: LpcSheetFile[] = [];
  const errors: string[] = [];

  for (const fullPath of listSheetDefinitionFiles(rootDir)) {
    let definition: LpcSheetDefinition;
    try {
      definition = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as LpcSheetDefinition;
    } catch (error) {
      errors.push(`${fullPath}: ${(error as Error).message}`);
      continue;
    }
    const relativePath = path.relative(rootDir, fullPath).split(path.sep).join('/');
    files.push({
      itemId: path.basename(fullPath, '.json'),
      relativePath,
      definition,
    });
  }

  return { files, errors };
}

/**
 * 从 sheet 定义派生运行时元数据 + 分类树。
 *
 * why 分类树的路径用「定义里的 path 字段，缺省用文件所在目录」：
 *   上游把同类素材放在同一目录（sheet_definitions/body/…），
 *   分类树要反映这个结构 —— 于是路径取目录部分，条目本身挂到该目录的 items 上。
 */
export function buildMetadata(sheetFiles: readonly LpcSheetFile[]): MetadataBundle {
  const items: Record<string, ItemMetadata> = {};
  const rootChildren: Record<string, CategoryTree> = {};
  /** 条目 id → 来源文件（撞车检测用）。 */
  const seenItemIds = new Map<string, string>();

  for (const sheetFile of sheetFiles) {
    const definition = sheetFile.definition;

    // meta_*.json 是分类元数据（label / priority / required / animations），不是素材条目。
    if (sheetFile.itemId.startsWith('meta_')) continue;
    if (definition.ignore === true) continue;
    if (typeof definition.type_name !== 'string' || definition.type_name.length === 0) continue;

    const layers: Record<string, Readonly<Record<string, string | number | undefined>>> = {};
    for (let i = 1; i < 10; i += 1) {
      const layer = (definition as unknown as Record<string, unknown>)[`layer_${i}`] as
        | Readonly<Record<string, string | number | undefined>>
        | undefined;
      if (!layer) break;
      layers[`layer_${i}`] = layer;
    }

    const required: string[] = [];
    for (const sex of SEXES) {
      if (definition.layer_1?.[sex]) required.push(sex);
    }

    const treePath = sheetFile.relativePath.split('/');
    treePath.pop();
    const itemPath = definition.path ?? [...treePath, sheetFile.itemId];

    // 条目 id = 文件名 —— 同名就是**撞车**（后写覆盖先写 ⇒ 素材凭空少一个）。
    // 宁可报错，也不让「少了一条素材」静悄悄发生。
    const previous = seenItemIds.get(sheetFile.itemId);
    if (previous !== undefined) {
      throw new Error(
        `[lpc-assets] 条目 id 撞车：「${sheetFile.itemId}」同时出现在 ${previous} 与 ${sheetFile.relativePath}`,
      );
    }
    seenItemIds.set(sheetFile.itemId, sheetFile.relativePath);

    items[sheetFile.itemId] = {
      itemId: sheetFile.itemId,
      name: definition.name,
      priority: definition.priority ?? null,
      typeName: definition.type_name,
      required,
      animations: definition.animations ?? DEFAULT_ANIMATIONS,
      tags: definition.tags ?? [],
      requiredTags: definition.required_tags ?? [],
      excludedTags: definition.excluded_tags ?? [],
      path: itemPath,
      replaceInPath: definition.replace_in_path ?? {},
      variants: definition.variants ?? [],
      layers,
      credits: definition.credits ?? [],
      previewRow: definition.preview_row ?? 2,
      previewColumn: definition.preview_column ?? 0,
      previewXOffset: definition.preview_x_offset ?? 0,
      previewYOffset: definition.preview_y_offset ?? 0,
      matchBodyColor: definition.match_body_color ?? false,
    };
  }

  // ===== 分类树 =====
  // why 根节点要先建出来：上游的 sheet_definitions 是**平铺**的（条目都在根目录），
  //   分类路径为空 ⇒ 条目要挂在**根节点**的 items 上（不是某个子目录）。
  const rootNode: MutableCategoryNode = { items: [], children: {} };

  const ensureNode = (segments: readonly string[]): MutableCategoryNode => {
    let current = rootNode;
    for (const segment of segments) {
      let node = current.children[segment];
      if (!node) {
        node = { items: [], children: {} };
        current.children[segment] = node;
      }
      current = node;
    }
    return current;
  };

  // 分类元数据（meta_*.json）→ 节点的 label / priority / required / animations。
  for (const sheetFile of sheetFiles) {
    if (!sheetFile.itemId.startsWith('meta_')) continue;
    const definition = sheetFile.definition as unknown as {
      label?: string;
      priority?: number;
      required?: string[];
      animations?: string[];
    };
    const segments = sheetFile.relativePath.split('/');
    segments.pop();
    const node = ensureNode(segments);
    node.label = definition.label;
    node.priority = definition.priority ?? null;
    node.required = definition.required ?? [];
    node.animations = definition.animations ?? [];
  }

  // 素材条目 → 挂到其分类目录的 items 上。
  for (const [itemId, item] of Object.entries(items)) {
    const categoryPath = item.path.slice(0, -1);
    const node = ensureNode(categoryPath);
    node.items.push(itemId);
  }

  const sortNode = (node: MutableCategoryNode): void => {
    for (const child of Object.values(node.children)) sortNode(child);
    node.children = Object.fromEntries(
      Object.entries(node.children).sort(([keyA, a], [keyB, b]) => {
        const pa = a.priority ?? Number.POSITIVE_INFINITY;
        const pb = b.priority ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return (a.label ?? keyA).localeCompare(b.label ?? keyB);
      })
    );
    node.items.sort((idA, idB) => {
      const a = items[idA];
      const b = items[idB];
      const pa = a?.priority ?? Number.POSITIVE_INFINITY;
      const pb = b?.priority ?? Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      return (a?.name ?? idA).localeCompare(b?.name ?? idB);
    });
  };

  const root: MutableCategoryNode = rootNode;
  sortNode(root);

  return { items, categoryTree: freezeNode(root) };
}

/** 可变分类树节点（构造期用）。 */
interface MutableCategoryNode {
  label?: string;
  priority?: number | null;
  required?: string[];
  animations?: string[];
  items: string[];
  children: Record<string, MutableCategoryNode>;
}

/** 冻结分类树（对外只读）。 */
function freezeNode(node: MutableCategoryNode): CategoryTree {
  const children: Record<string, CategoryTree> = {};
  for (const [key, child] of Object.entries(node.children)) {
    children[key] = freezeNode(child);
  }
  return {
    ...(node.label !== undefined ? { label: node.label } : {}),
    ...(node.priority !== undefined ? { priority: node.priority } : {}),
    ...(node.required !== undefined ? { required: node.required } : {}),
    ...(node.animations !== undefined ? { animations: node.animations } : {}),
    items: node.items,
    children,
  };
}

// ============================================================================
// 许可与署名
// ============================================================================

/** 许可归一：上游原文 → （家族, 规范链接, 规范全称）。 */
export interface LicenseInfo {
  /** 家族（CC0 / CC-BY / CC-BY-SA / OGA-BY / OGA-SA / GPL）。 */
  readonly family: string;
  /** 规范全称。 */
  readonly title: string;
  /** 许可全文链接（指向官方文本，不复述全文）。 */
  readonly url: string;
}

/** 上游许可原文 → 归一信息。归一只用于**分类统计**，署名正文一律保留上游原文。 */
const LICENSE_CANON: Readonly<Record<string, LicenseInfo>> = {
  CC0: {
    family: 'CC0',
    title: 'Creative Commons Zero v1.0 Universal（公有领域奉献）',
    url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  'CC-BY': {
    family: 'CC-BY',
    title: 'Creative Commons Attribution（上游 README 未标版本，其链接指向 4.0）',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  'CC-BY 3.0': {
    family: 'CC-BY',
    title: 'Creative Commons Attribution 3.0 Unported',
    url: 'https://creativecommons.org/licenses/by/3.0/',
  },
  'CC-BY 3.0+': {
    family: 'CC-BY',
    title: 'Creative Commons Attribution 3.0 Unported 或更高版本',
    url: 'https://creativecommons.org/licenses/by/3.0/',
  },
  'CC-BY 4.0': {
    family: 'CC-BY',
    title: 'Creative Commons Attribution 4.0 International',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  'CC-BY 4.0+': {
    family: 'CC-BY',
    title: 'Creative Commons Attribution 4.0 International 或更高版本',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  'CC-BY-SA': {
    family: 'CC-BY-SA',
    title: 'Creative Commons Attribution-ShareAlike',
    url: 'https://creativecommons.org/licenses/by-sa/3.0/',
  },
  'CC-BY-SA 3.0': {
    family: 'CC-BY-SA',
    title: 'Creative Commons Attribution-ShareAlike 3.0 Unported',
    url: 'https://creativecommons.org/licenses/by-sa/3.0/',
  },
  'CC-BY-SA 3.0+': {
    family: 'CC-BY-SA',
    title: 'Creative Commons Attribution-ShareAlike 3.0 Unported 或更高版本',
    url: 'https://creativecommons.org/licenses/by-sa/3.0/',
  },
  'CC-BY-SA 4.0': {
    family: 'CC-BY-SA',
    title: 'Creative Commons Attribution-ShareAlike 4.0 International',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
  },
  'OGA-BY 3.0': {
    family: 'OGA-BY',
    title: 'OpenGameArt Attribution 3.0',
    url: 'https://static.opengameart.org/OGA-BY-3.0.txt',
  },
  'OGA-BY 3.0+': {
    family: 'OGA-BY',
    title: 'OpenGameArt Attribution 3.0 或更高版本',
    url: 'https://static.opengameart.org/OGA-BY-3.0.txt',
  },
  'OGA-BY 4.0': {
    family: 'OGA-BY',
    title: 'OpenGameArt Attribution 4.0（上游未给独立全文直链 → 链接指向 OGA 条款说明页）',
    url: 'https://opengameart.org/content/faq#q-proprietary',
  },
  'OGA-SA 3.0': {
    family: 'OGA-SA',
    title: 'OpenGameArt ShareAlike 3.0',
    url: 'https://opengameart.org/content/faq#q-proprietary',
  },
  'GPL 2.0': {
    family: 'GPL',
    title: 'GNU General Public License v2.0',
    url: 'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
  },
  'GPL 2.0+': {
    family: 'GPL',
    title: 'GNU General Public License v2.0 或更高版本',
    url: 'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
  },
  'GPL 3.0': {
    family: 'GPL',
    title: 'GNU General Public License v3.0',
    url: 'https://www.gnu.org/licenses/gpl-3.0.html',
  },
  'GPL 3.0+': {
    family: 'GPL',
    title: 'GNU General Public License v3.0 或更高版本',
    url: 'https://www.gnu.org/licenses/gpl-3.0.html',
  },
};

/** 查归一信息（未知许可原样保留，只是不给链接 —— 不编造）。 */
export function canonLicense(raw: string): LicenseInfo {
  return (
    LICENSE_CANON[raw] ?? {
      family: raw,
      title: raw,
      url: '',
    }
  );
}

/** 许可清单的一行统计。 */
export interface LicenseTally {
  /** 上游原文（如 'CC-BY-SA 3.0'）。 */
  readonly raw: string;
  readonly family: string;
  readonly title: string;
  readonly url: string;
  /** 出现该许可的 credits 条数。 */
  readonly entries: number;
}

/** 作者索引的一行。 */
export interface AuthorTally {
  readonly author: string;
  readonly items: readonly string[];
  readonly licenses: readonly string[];
}

/** 署名模型（机器可读 + 可渲染成 Markdown）。 */
export interface AttributionModel {
  /** 有署名的素材条目数。 */
  readonly creditedItems: number;
  /** credits 记录条数。 */
  readonly creditEntries: number;
  /** 作者总数。 */
  readonly authorCount: number;
  /** 许可清单（按出现次数降序）。 */
  readonly licenses: readonly LicenseTally[];
  /** 作者索引（按署名条目数降序）。 */
  readonly authors: readonly AuthorTally[];
  /** 逐条署名（条目 id → credits）。 */
  readonly items: Readonly<Record<string, readonly LpcCredit[]>>;
}

/** 从 sheet 定义派生署名模型。 */
export function buildAttribution(sheetFiles: readonly LpcSheetFile[]): AttributionModel {
  const items: Record<string, readonly LpcCredit[]> = {};
  const licenseCounts = new Map<string, number>();
  const authorItems = new Map<string, Set<string>>();
  const authorLicenses = new Map<string, Set<string>>();
  let creditEntries = 0;

  for (const sheetFile of sheetFiles) {
    if (sheetFile.itemId.startsWith('meta_')) continue;
    const credits = sheetFile.definition.credits ?? [];
    if (credits.length === 0) continue;
    items[sheetFile.itemId] = credits;

    for (const credit of credits) {
      creditEntries += 1;
      for (const license of credit.licenses ?? []) {
        licenseCounts.set(license, (licenseCounts.get(license) ?? 0) + 1);
      }
      for (const author of credit.authors ?? []) {
        if (!authorItems.has(author)) authorItems.set(author, new Set());
        authorItems.get(author)!.add(sheetFile.itemId);
        if (!authorLicenses.has(author)) authorLicenses.set(author, new Set());
        for (const license of credit.licenses ?? []) authorLicenses.get(author)!.add(license);
      }
    }
  }

  const licenses: LicenseTally[] = Array.from(licenseCounts.entries())
    .map(([raw, entries]) => {
      const canon = canonLicense(raw);
      return { raw, family: canon.family, title: canon.title, url: canon.url, entries };
    })
    .sort((a, b) => b.entries - a.entries || a.raw.localeCompare(b.raw));

  const authors: AuthorTally[] = Array.from(authorItems.entries())
    .map(([author, itemSet]) => ({
      author,
      items: Array.from(itemSet).sort(),
      licenses: Array.from(authorLicenses.get(author) ?? []).sort(),
    }))
    .sort((a, b) => b.items.length - a.items.length || a.author.localeCompare(b.author));

  return {
    creditedItems: Object.keys(items).length,
    creditEntries,
    authorCount: authors.length,
    licenses,
    authors,
    items,
  };
}

/** 渲染署名 Markdown（运行时资产目录里的署名文件）。 */
export function renderAttributionMarkdown(
  model: AttributionModel,
  context: { readonly upstreamUrl: string; readonly commit: string; readonly generatedAt: string }
): string {
  const lines: string[] = [];

  lines.push('# LPC 素材署名与许可');
  lines.push('');
  lines.push('> 本文件由 `scripts/generate-lpc-attribution.ts` 从上游 `sheet_definitions/` 的');
  lines.push('> 每条 `credits` 自动生成 —— **不要手改**（重跑安装脚本即覆盖）。');
  lines.push('');
  lines.push('| 项 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 上游仓库 | ${context.upstreamUrl} |`);
  lines.push(`| 上游 commit | \`${context.commit}\` |`);
  lines.push(`| 生成时间 | ${context.generatedAt} |`);
  lines.push(`| 有署名的素材条目 | ${model.creditedItems} |`);
  lines.push(`| credits 记录条数 | ${model.creditEntries} |`);
  lines.push(`| 作者数 | ${model.authorCount} |`);
  lines.push('');

  lines.push('## 1. 许可清单（按上游原文统计）');
  lines.push('');
  lines.push('上游同一件素材常常**同时**挂多种许可（如 `OGA-BY 3.0` + `CC-BY-SA 3.0` + `GPL 3.0`），');
  lines.push('下表按**上游原文**逐档统计 —— 不做合并、不做"取最宽松"的换算。');
  lines.push('');
  lines.push('| 上游原文 | 家族 | 规范全称 | 许可全文 | 出现次数 |');
  lines.push('|---|---|---|---|---|');
  for (const license of model.licenses) {
    const url = license.url ? `[链接](${license.url})` : '（上游未给链接）';
    lines.push(
      `| \`${license.raw}\` | ${license.family} | ${license.title} | ${url} | ${license.entries} |`,
    );
  }
  lines.push('');

  lines.push('## 2. 作者索引');
  lines.push('');
  lines.push('| 作者 | 涉及素材条目 | 相关许可 |');
  lines.push('|---|---|---|');
  for (const author of model.authors) {
    const licenses = author.licenses.map((l) => `\`${l}\``).join(' / ');
    lines.push(`| ${author.author} | ${author.items.length} | ${licenses} |`);
  }
  lines.push('');

  lines.push('## 3. 逐条署名（按素材条目）');
  lines.push('');
  for (const [itemId, credits] of Object.entries(model.items)) {
    lines.push(`### ${itemId}`);
    lines.push('');
    for (const credit of credits) {
      if (credit.file) lines.push(`- 文件/目录：\`${credit.file}\``);
      if (credit.notes) lines.push(`- 备注：${credit.notes}`);
      lines.push(`- 作者：${(credit.authors ?? []).join('、')}`);
      lines.push(
        `- 许可：${(credit.licenses ?? []).map((l) => `\`${l}\``).join(' / ') || '（上游未标注）'}`,
      );
      for (const url of credit.urls ?? []) {
        lines.push(`- 来源：<${url}>`);
      }
    }
    lines.push('');
  }

  lines.push('## 4. 使用义务（上游 README「Licensing and Attribution」口径）');
  lines.push('');
  lines.push('- 除 CC0 素材外，使用这些素材**必须署名**作者。');
  lines.push('- `CC-BY-SA` 素材的衍生作品必须以 CC-BY-SA 或更高版本发布。');
  lines.push('- `GPL 2.0 / 3.0` 素材的衍生作品必须按 GPL 发布。');
  lines.push('- `OGA-BY` 素材允许带 DRM 发布（CC-BY / CC-BY-SA 的加密条款见上游 README 的脚注）。');
  lines.push('- 上游逐图明细另有 `CREDITS.csv`（随安装脚本一并落到 `assets/spritesheets/CREDITS.csv`）。');
  lines.push('');

  return `${lines.join('\n')}\n`;
}

/** 写 JSON 文件（统一 2 空格缩进 + 结尾换行）。 */
export function writeJsonFile(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/** 写文本文件。 */
export function writeTextFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}
