/**
 * 文件职责：**合同预检 B 分型（declared_path 推断）的否定禁令句式**双向回归。
 *
 * 事故形态（实证 task_1798177835749_12 派单 · mission_1798178011642_17）：
 *   SPEC 正文一句「**不要改 `src/stratix-gateway/mcp/types.ts`**（并行在途单占用）」
 *   被 B 分型判成 declared_path（必动触点）⇒ 该文件同时落在 forbiddenPaths 内
 *   ⇒ 预检反判「合同自相矛盾（要求动却禁改）」⇒ **危险方向**：诱导派单方错误
 *   扩大 forbidden 红线（或改需求）。
 *   根因：红线词表只认「禁改 / 不得改 / 禁止 / 勿动」这一簇，「不要改 / 不许动 /
 *   不要动」没进表 ⇒ 扫描器只认到禁令**里面的**写动词「改 / 动」⇒ 禁令句被当成
 *   授权句。
 *
 * 钉死两件事（缺一不可）：
 *   ① **禁改句零告警**：否定禁令句式里的路径不进 declared_path、不产矛盾告警、
 *      不进补写域建议（红线档留痕可见）；
 *   ② **真授权零变化**：「动 X」「改 X 实现」「修改 X」「扩展 X」照旧进
 *      declared_path、照旧产矛盾告警（降噪不许降过头）。
 *
 * R2 追加（@since task_1798202406040_41）：词表补齐后实测仍有**同类漏判** ——
 *   「不准改 X」「不能改 X」「无需改 X」在两侧仍被判成授权句 ⇒ 补进
 *   PROHIBITION_PHRASES_R2（硬禁令「不准 / 不能」+ 无需授权「无需 / 不必 /
 *   不用 / 不需要」），两侧镜像同源。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层。
 */

import {
  extractDeclaredPathTokens,
  extractDeclaredReadReferences,
  findContractAcceptanceGaps,
  type ContractAcceptanceRepoView,
} from '../contract-consistency';

/** 事故原型里的落点（并行在途单占用 ⇒ 落在 forbiddenPaths 内）。 */
const CONFLICT_PATH = 'src/stratix-gateway/mcp/types.ts';

/** 夹具仓视图：文件清单 + 内容表（grep = 内容含任一字面量）。 */
function makeRepoView(contents: Record<string, string>): ContractAcceptanceRepoView {
  const entries = Object.entries(contents);
  return {
    files: entries.map(([file]) => file),
    grep(literals: readonly string[]): readonly string[] {
      return entries
        .filter(([, content]) => literals.some((literal) => content.includes(literal)))
        .map(([file]) => file);
    },
    read(file: string): string | null {
      return contents[file] ?? null;
    },
  };
}

/** 否定禁令句式词表（SPEC 点名的七条 + 两条实证同形变体）。 */
const PROHIBITION_PHRASES: readonly string[] = [
  '不要改',
  '禁改',
  '禁止',
  '不许动',
  '不要动',
  '不得改',
  '勿动',
  '禁止修改',
  '不许改',
];

/**
 * R2 补齐的否定禁令句式（@since task_1798202406040_41）。
 *
 * why 这一簇：R1 把「不要改 / 不许动 / 不要动 / 不得改 / 勿动」补进词表后，实测
 *   **「不准改 X」「不能改 X」在两侧仍被判成授权句** ⇒ 与本文件要钉的事故形态
 *   完全同类（禁令句 ⇒ 必动触点 ⇒ 落点在 forbiddenPaths 内时反判「合同自相
 *   矛盾」⇒ 诱导扩 forbidden 红线）。
 * why 分两类，语义都是「**不是授权**」：① 硬禁令（不准 / 不能）；② 无需授权
 *   （无需 / 不必 / 不用 / 不需要 —— 「无需改 X」不是落点，判成落点同样是误报）。
 */
const PROHIBITION_PHRASES_R2: readonly string[] = [
  '不准改',
  '不准动',
  '不能改',
  '不能动',
  '无需改',
  '无需修改',
  '不必改',
  '不必动',
  '不用改',
  '不需要新增',
];

/** 真授权句式词表（降噪不许降过头：这几种照旧是落点）。 */
const AUTHORIZATION_PHRASES: readonly string[] = [
  '动',
  '改',
  '修改',
  '扩展',
];

describe('① 否定禁令句式 = 零告警（不进 declared_path / 不产矛盾告警）', () => {
  it('★ 事故原型：SPEC 正文「不要改 X」⇒ X 不进 declared_path', () => {
    const requirementTexts = [
      '## 边界（合同已写）\n'
        + '- **不要改 `src/stratix-gateway/mcp/types.ts`**（并行在途单占用）；\n'
        + '- 改 `src/stratix-gateway/mcp/tools/contract-consistency.ts` 的分型判定段。',
    ];
    // 事故原型里 X 落在 forbiddenPaths 内 ⇒ 旧口径反判「合同自相矛盾」。
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npx jest src/stratix-gateway/mcp/tools/__tests__/'],
      requirementTexts,
      repo: makeRepoView({
        [CONFLICT_PATH]: 'export interface Foo {}\n',
        'src/stratix-gateway/mcp/tools/contract-consistency.ts': 'export const x = 1;\n',
      }),
      allowedPaths: ['src/stratix-gateway/mcp/tools/**'],
      forbiddenPaths: [CONFLICT_PATH],
    });
    // 禁令句里的 X：不是强制触点、不是差集、不是矛盾、不进补写域建议。
    expect(gap.touchPoints.map((point) => point.path)).not.toContain(CONFLICT_PATH);
    expect(gap.uncovered.map((point) => point.path)).not.toContain(CONFLICT_PATH);
    expect(gap.forbiddenConflicts.map((point) => point.path)).not.toContain(CONFLICT_PATH);
    expect(gap.suggestedAllowedPaths).not.toContain(CONFLICT_PATH);
    // 同句里的**真授权落点**照旧被抓到（禁令不许吞真落点）。
    expect(gap.touchPoints.map((point) => point.path)).toContain(
      'src/stratix-gateway/mcp/tools/contract-consistency.ts',
    );
  });

  it('★ 否定禁令句式全谱：路径一律不进 declared_path，且带红线标记留痕', () => {
    for (const phrase of PROHIBITION_PHRASES) {
      const text = `**${phrase} \`${CONFLICT_PATH}\`**（并行在途单占用）`;
      expect(extractDeclaredPathTokens([text])).toEqual([]);
      const reads = extractDeclaredReadReferences([text]);
      expect(reads.map((entry) => entry.token)).toEqual([CONFLICT_PATH]);
      expect(reads[0].redline).toBe(true);
    }
  });

  it('★ 禁令句不进补写域建议（红线不放宽：照做会把禁改的东西授权出去）', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: [],
      requirementTexts: [`不要改 \`${CONFLICT_PATH}\``],
      repo: makeRepoView({ [CONFLICT_PATH]: 'export interface Foo {}\n' }),
      allowedPaths: [],
      forbiddenPaths: [CONFLICT_PATH],
    });
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(gap.uncovered).toEqual([]);
  });

  it('★ 同句混合：禁令句的路径降红线，同句真授权的路径照旧进 declared_path', () => {
    const text =
      `不要改 \`${CONFLICT_PATH}\`，但请修改 \`src/stratix-gateway/mcp/tools/deliverable-intent.ts\``;
    const writes = extractDeclaredPathTokens([text]).map((entry) => entry.token);
    const reads = extractDeclaredReadReferences([text]).map((entry) => entry.token);
    expect(writes).toEqual(['src/stratix-gateway/mcp/tools/deliverable-intent.ts']);
    expect(reads).toEqual([CONFLICT_PATH]);
  });

  it('★ R2 补齐簇：「不准改 / 不能改 / 无需改 …」一律不进 declared_path（红线留痕）', () => {
    for (const phrase of PROHIBITION_PHRASES_R2) {
      const text = `**${phrase} \`${CONFLICT_PATH}\`**（并行在途单占用）`;
      expect(extractDeclaredPathTokens([text])).toEqual([]);
      const reads = extractDeclaredReadReferences([text]);
      expect(reads.map((entry) => entry.token)).toEqual([CONFLICT_PATH]);
      expect(reads[0].redline).toBe(true);
    }
  });

  it('★ R2 补齐簇：禁令句落在 forbiddenPaths 内 ⇒ 零矛盾告警（不诱导扩红线）', () => {
    for (const phrase of PROHIBITION_PHRASES_R2) {
      const gap = findContractAcceptanceGaps({
        verificationCommands: [],
        requirementTexts: [`**${phrase} \`${CONFLICT_PATH}\`**（并行在途单占用）`],
        repo: makeRepoView({ [CONFLICT_PATH]: 'export interface Foo {}\n' }),
        allowedPaths: [],
        forbiddenPaths: [CONFLICT_PATH],
      });
      expect(gap.touchPoints.map((point) => point.path)).not.toContain(CONFLICT_PATH);
      expect(gap.forbiddenConflicts).toEqual([]);
      expect(gap.uncovered).toEqual([]);
      expect(gap.suggestedAllowedPaths).toEqual([]);
    }
  });

  it('★ R2 补齐簇不许吞真落点：同句里真授权的路径照旧进 declared_path', () => {
    const text =
      `不准改 \`${CONFLICT_PATH}\`，但请修改 \`src/stratix-gateway/mcp/tools/deliverable-intent.ts\``;
    expect(extractDeclaredPathTokens([text]).map((entry) => entry.token)).toEqual([
      'src/stratix-gateway/mcp/tools/deliverable-intent.ts',
    ]);
    expect(extractDeclaredReadReferences([text]).map((entry) => entry.token)).toEqual([
      CONFLICT_PATH,
    ]);
  });
});

describe('② 真授权提及 = 零变化（照旧进 declared_path / 照旧产矛盾告警）', () => {
  it('★ 真授权句式全谱：路径照旧是强制触点', () => {
    for (const phrase of AUTHORIZATION_PHRASES) {
      const text = `${phrase} \`${CONFLICT_PATH}\` 的实现`;
      expect(extractDeclaredPathTokens([text]).map((entry) => entry.token)).toEqual([
        CONFLICT_PATH,
      ]);
    }
  });

  it('★ 真授权落点落在 forbiddenPaths 内 ⇒ 照旧反判「合同自相矛盾」', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: [],
      requirementTexts: [`改 \`${CONFLICT_PATH}\` 的实现`],
      repo: makeRepoView({ [CONFLICT_PATH]: 'export interface Foo {}\n' }),
      allowedPaths: [],
      forbiddenPaths: [CONFLICT_PATH],
    });
    expect(gap.touchPoints.map((point) => point.path)).toEqual([CONFLICT_PATH]);
    expect(gap.forbiddenConflicts.map((point) => point.path)).toEqual([CONFLICT_PATH]);
  });
});
