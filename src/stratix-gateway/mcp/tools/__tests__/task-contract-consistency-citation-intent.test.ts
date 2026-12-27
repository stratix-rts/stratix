/**
 * 文件职责：**合同↔验收一致性预检的「引文」降噪**（declared_path R2）契约测试。
 *
 * 钉死两件事（缺一不可）：
 *   ① **引文方向**：m4 派单实证（mission_1797884550449_4 · task_1797886639168_12）
 *      的正文**原样重放** = **零补合同建议** —— brief 里「交付信封 changes=[]、
 *      workspace.diff 空」这句**实证陈述**提到的裸词 workspace.diff，被预检的
 *      「裸词 ⇒ 仓内唯一同名文件」解析到一份**历史探针工件**
 *      （reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff）
 *      ⇒ 实为**引文非写落点**，不该被建议「补进 allowedPaths」（建议失真且诱导扩权）；
 *   ② **不吞真落点方向**：同一形态的路径**作为写落点**时（写标记**直接支配**它）
 *      仍要进补合同建议 —— 降噪不许降过头。
 *
 * why 这两件事必须**双向**钉：只钉① ⇒ 真漏列被吞没人发现；只钉② ⇒ 误报照旧
 *   （警报疲劳 ⇒ 真漏列警告被淹）。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 *   task.ts 的 git 视图提供（受理路径上的真身）。
 */

import {
  extractDeclaredPathTokens,
  extractDeclaredReadReferences,
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
  isHistoricalArtifactPath,
  type ContractAcceptanceRepoView,
} from '../contract-consistency';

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

/** m4 派单正文（task_1797886639168_12 的任务指令，原样重放）。 */
const M4_PROMPT = [
  '# m4 交付审计面吃进 extra_rw_paths 附加仓改动（审计留痕+信封+合同对齐）',
  '',
  '## 背景（实证必读）',
  '- 2026-12-22 发版探针 task_1797884483745_5（extra_rw_paths=[stratix-world]）实证：'
    + '探针在世界仓 touch/ls/rm 全程，交付信封 changes=[]、workspace.diff 空——m119 交付的'
    + '附加可写仓（workspace.extra_rw_paths）改动完全不进 g2 写域审计与交付快照。将来 LPC '
    + '素材类任务合法改世界仓时，要么交付失明（素材丢了），要么越界失察（乱改没人拦）。',
  '- 动手前必读：m119 的 extra_rw_paths 实现（src/stratix-gateway 派单面 checkExtraWritablePath '
    + '+ 沙箱面 bwrap）与交付信封组装面（task-delivery-node / workspace.diff 生成点）；'
    + '既有交付审计契约测试样式（src/stratix-gateway/service/__tests__/）。',
  '',
  '## 目标（按序）',
  '1. 交付/settle 时对 extra_rw_paths 各附加仓做改动扫描（git status/diff），进审计留痕与'
    + '交付信封：至少 untracked/modified 计数 + 明细路径；零改动如实记零。',
  '2. 与写域合同对齐：派单合同可声明 extra_rw_paths 仓内允许改动的子路径；审计按合同判定'
    + '越界/合法并留痕。',
  '3. 回收判据与零残留检查覆盖附加仓实况；探针型零改动任务的交付形状逐字不变。',
  '4. 契约测试钉：世界仓有改动 ⇒ 审计可见；无改动 ⇒ 形状不变零回归。',
  '5. docs/MISSION-GOVERNANCE.md 或 docs/UBIQUITOUS-LANGUAGE.md 补相应小节（附加仓审计语义'
    + '与既有写域审计的关系）。',
  '',
  '## 边界（红线）',
  '- 独立 worktree 从 origin/master 起分支；写域：src/stratix-gateway/**、src/core/**、'
    + 'docs/**、对应 __tests__/**、reports/weak-model/**。',
  '- packages/task-engine/** 与 package.json / package-lock.json 禁改；语义核心若必须动 '
    + 'task-engine ⇒ 走 .stratix-scratch/contract-question.json 提问，不硬写。',
  '- 禁 push / PR / merge / 写主检出；禁 npm ci；node 钉 23.11.1。',
  '- 术语按 docs/UBIQUITOUS-LANGUAGE.md；验收不依赖 gh；报告边跑边写 '
    + 'reports/weak-model/<taskId>.md。',
  '',
  '## 验收',
  '①带 extra_rw_paths 的任务交付时，信封/审计含各附加仓改动事实（计数+路径，零改动如实零）；'
    + '②契约测试钉：世界仓有改动⇒审计可见、无改动⇒形状不变零回归；③探针型零改动任务'
    + '（task_1797884483745_5）交付形状逐字不变；④双 typecheck 0 错 + 受影响套件 0 红；'
    + '⑤报告含 file:line 跳数。',
].join('\n');

/** m4 派单的合同面写域（任务指令「边界」段原文）。 */
const M4_ALLOWED_PATHS = [
  'src/stratix-gateway',
  'src/core',
  'docs',
  'reports/weak-model',
];

/**
 * m4 派单时的仓视图夹具。
 *
 * why 要放那份**历史探针工件**：它是仓里**唯一**叫 workspace.diff 的文件
 *   ⇒ 裸词 workspace.diff 会被「唯一同名」解析到它身上（误报的根）。
 */
const M4_REPO = makeRepoView({
  'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff':
    'diff --git a/r4-live-proof.txt b/r4-live-proof.txt',
  'src/stratix-gateway/service/__tests__/extra-rw-delivery.test.ts': 'it("信封带改动事实", () => {});',
  'docs/MISSION-GOVERNANCE.md': '# 编组治理',
  'docs/UBIQUITOUS-LANGUAGE.md': '# 通用语言术语表',
  'packages/task-engine/package.json': '{"name":"@stratix-rts/task-engine"}',
});

describe('① m4 派单原样重放 = 引文不进补合同建议', () => {
  const gap = findContractAcceptanceGaps({
    verificationCommands: [
      'echo "step0: $(node -v)"',
      'env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck',
    ],
    requirementTexts: [M4_PROMPT],
    repo: M4_REPO,
    allowedPaths: M4_ALLOWED_PATHS,
    forbiddenPaths: ['packages/task-engine', 'package.json', 'package-lock.json'],
  });
  const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';

  it('★ 历史探针工件不进强制触点（引文非写落点）', () => {
    expect(gap.touchPoints.map((entry) => entry.path)).not.toContain(artifact);
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(artifact);
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).not.toContain(artifact);
  });

  it('★ 零补合同建议（不弹「补进 allowedPaths」—— 建议本身就是错误信号）', () => {
    expect(gap.suggestedAllowedPaths).not.toContain(artifact);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(gap.uncovered).toEqual([]);
    expect(formatContractAcceptanceWarning(gap)).not.toContain('补合同建议');
  });

  it('引文降为只读引用记录（readReferences 看得见，且带引文标记）', () => {
    const entry = gap.readReferences.find((reference) => reference.token === 'workspace.diff');
    expect(entry).toBeDefined();
    expect(entry?.citation).toBe(true);
  });

  it('告警文案不出现这份历史工件（降噪不靠「少说一句」蒙混）', () => {
    expect(formatContractAcceptanceWarning(gap)).not.toContain('workspace.diff');
    expect(formatContractAcceptanceWarning(gap)).not.toContain('pull-reserve-r4');
  });
});

describe('② 真写落点仍被正常建议（降噪不许降过头）', () => {
  const repo = makeRepoView({
    'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff':
      'diff --git a/x b/x',
    'reports/weak-model/task_1797893597171_1.md': '# 自报',
  });
  const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';

  it('写标记**直接支配**历史工件形态的路径 ⇒ 仍是强制触点（照常建议补合同）', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['产出 ' + artifact + ' 并提交。'],
      repo,
      allowedPaths: ['src/stratix-gateway'],
      forbiddenPaths: [],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain(artifact);
    expect(gap.suggestedAllowedPaths).toContain(artifact);
  });

  it('本轮自己的弱模型报告落点仍是写落点（形状同源，靠语气与支配关系区分）', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['产出 reports/weak-model/task_1797893597171_1.md（自报模型与轮数）。'],
      repo,
      allowedPaths: ['src/stratix-gateway'],
      forbiddenPaths: [],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'reports/weak-model/task_1797893597171_1.md',
    );
    expect(gap.suggestedAllowedPaths).toContain('reports/weak-model/task_1797893597171_1.md');
  });

  it('真机证据目录（reports/live/<日期-*>/，非 artifacts 之下）仍被抓到', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['真机证据目录：reports/live/2026-12-22-team-wizard-r8/（含 README.md）。'],
      repo,
      allowedPaths: ['src/stratix-gateway'],
      forbiddenPaths: [],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'reports/live/2026-12-22-team-wizard-r8',
    );
  });
});

describe('③ 引文档判据逐条钉住（单点形态）', () => {
  const writesOf = (text: string): string[] =>
    extractDeclaredPathTokens([text]).map((entry) => entry.token);
  const readsOf = (text: string): string[] =>
    extractDeclaredReadReferences([text]).map((entry) => entry.token);

  it('历史工件形态只认两条窄规则（真机证据目录与普通产物不算）', () => {
    expect(isHistoricalArtifactPath(
      'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff',
    )).toBe(true);
    expect(isHistoricalArtifactPath('reports/weak-model/task_1797793062273_1.md')).toBe(true);
    // 真机证据目录（**本轮要写**的落点形态）⇒ 不算历史工件。
    expect(isHistoricalArtifactPath('reports/live/2026-12-19-team-wizard-r4')).toBe(false);
    expect(isHistoricalArtifactPath('reports/live/2026-12-19-team-wizard-r4/board.png')).toBe(false);
    expect(isHistoricalArtifactPath('reports/design/whitebox-readiness-20261220.md')).toBe(false);
    expect(isHistoricalArtifactPath('src/stratix-gateway/mcp/tools/contract-consistency.ts')).toBe(false);
    expect(isHistoricalArtifactPath('reports/live/2026-12-21-pull-reserve-r4/artifacts/gates.json')).toBe(false);
  });

  it('实证 / 背景语气 + 历史工件形态 ⇒ 引文（降为只读引用，不进写落点）', () => {
    const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';
    const text = '2026-12-22 实证：历史探针工件 ' + artifact + ' 记录了当时的改动。';
    expect(writesOf(text)).not.toContain(artifact);
    expect(readsOf(text)).toContain(artifact);
  });

  it('没有实证 / 背景语气 ⇒ 仍是写落点（形态相同，语气不同，判定不同）', () => {
    const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';
    const text = '把 ' + artifact + ' 同步进本轮证据目录。';
    expect(writesOf(text)).toContain(artifact);
  });

  it('写标记「非支配」（中间隔着别的词）⇒ 可判引文；「直接支配」⇒ 写落点', () => {
    const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';
    // 非支配：「交付」支配的是「信封」，不是那个工件路径。
    expect(writesOf('2026-12-22 实证：交付信封 changes=[]、' + artifact + ' 为历史留痕。'))
      .not.toContain(artifact);
    // 直接支配：「产出」直接支配该路径 ⇒ 真写落点。
    expect(writesOf('产出 ' + artifact)).toContain(artifact);
  });

  it('引文标记只在引文那一摞（readReferences 带 citation 标记）', () => {
    const artifact = 'reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff';
    const references = extractDeclaredReadReferences([
      '2026-12-22 实证：历史探针工件 ' + artifact + ' 记录了当时的改动。',
    ]);
    const entry = references.find((reference) => reference.token === artifact);
    expect(entry?.citation).toBe(true);
  });
});
