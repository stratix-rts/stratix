/**
 * 文件职责：**合同↔验收一致性预检的 declared_path 降噪**双向回归。
 *
 * 钉死两件事（缺一不可）：
 *   ① **降噪方向**：2026-12-20 双实证的 5 连误报重放 = **零误报告警**
 *      （纯读引用 / 目录级提及 / import_closure 连坐，都不该再进强制触点）；
 *   ② **不吞真漏列方向**：降噪不得把**历史真实漏列案例**一起吞掉 ——
 *      mission_1797713884137_13（adapters/dsh.ts）、mission_1797693619888_90
 *      （零残留验收 4 文件）、task_1797684978433_28（真机证据目录）三例仍要被抓到。
 *
 * why 这两件事必须**双向**钉：只钉① ⇒ 降噪降过头（真漏列被吞）没人发现；
 *   只钉② ⇒ 误报照旧（警报疲劳 + 派单方被诱导错误扩写域）。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 *   task.ts 的 git 视图提供（受理路径上的真身）。
 */

import {
  extractDeclaredPathTokens,
  extractDeclaredReadReferences,
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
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

describe('① 2026-12-20 两单 SPEC 重放 = 零误报告警', () => {
  // ── 2026-12-20 双实证的 5 连误报（原 SPEC 题面形态）────────────────────
  //   ① tsconfig.build-backend.json —— tsc --noEmit 只读，永不该进写域；
  //   ② docs/UBIQUITOUS-LANGUAGE.md —— 「术语按 XX」纯引用；
  //   ③ reports/design/whitebox-readiness-20261220.md —— 背景引用；
  //   ④ packages/task-engine —— 正文提及目录 ≠ 要写全目录
  //      （实际只写 packages/task-engine/package.json 且已在 allowed）；
  //   ⑤ import_closure 连坐 —— 把引用了 docs/UBIQUITOUS-LANGUAGE 的 src/ 下测试文件
  //      标成「强制触点落在 forbiddenPaths 内 —— 合同自相矛盾」，全为误报。
  const requirementTexts = [
    '# 白盒大扫除 R2/R3（mission_1797742345015_2 / mission_1797746386228_15）\n'
      + '## 0. 位置与基线\n'
      + '- 仓：/home/hotjp/Work/stratix 独立 worktree（派单自动建），基线=当前 master（453aadfe）。\n'
      + '- 禁 push/PR/merge；不写主检出；单 commit 禁 amend。\n'
      + '- worktree 本体重活：`rm node_modules`（软链）→ `env PATH="$(mise where node@23.11.1)/bin:$PATH" '
      + 'npm ci --ignore-scripts`（缓存只读时 -C /tmp/npm-cache-*）→ `npm run build:task-engine && '
      + 'npm run build:contracts`（rubric boot 闸需要本体 dist）。\n'
      + '- 动手前先读：`src/stratix-gateway/mcp/tools/contract-consistency.ts`（预检实现）、其测试 '
      + '`task-contract-consistency-acceptance.test.ts`、'
      + '`src/stratix-gateway/mcp/tools/deliverable-intent.ts`（读/写意图分档——预检判据同源）、'
      + '`src/app/services/dispatch-contract-question.ts`（回路落盘文件与预检的互斥约定，'
      + '已合并 d040f3e7）。\n'
      + '## 1. 背景（2026-12-20 双实证，5 连误报）\n'
      + '- tsconfig.build-backend.json——tsc --noEmit 只读，永不该进写域；\n'
      + '- docs/UBIQUITOUS-LANGUAGE.md——「术语按 XX」纯引用；\n'
      + '- reports/design/whitebox-readiness-20261220.md——背景引用；\n'
      + '- packages/task-engine——正文提及目录≠要写全目录（实际只写 '
      + 'packages/task-engine/package.json 且已在 allowed）；\n'
      + '- import_closure 连坐：把引用了 docs/UBIQUITOUS-LANGUAGE 的 src/ 下测试文件标成'
      + '「强制触点落在 forbiddenPaths 内——合同自相矛盾」，全为误报。\n'
      + '## 2. 目标\n'
      + '- 纯读动词短语（跑/读/参照/按 XX 文档/术语按/对照/实证引用）不再触发 declared_path；\n'
      + '- 回归双向钉住：① 2026-12-20 两单 SPEC 重放=零误报告警；② 历史真实漏列案例仍能抓到'
      + '（mission_1797713884137_13 adapters/dsh.ts、mission_1797693619888_90 零残留验收 4 文件、'
      + 'task_1797684978433_28 真机证据目录）。\n'
      + '## 4. 边界（合同）\n'
      + '- 只许动：`src/stratix-gateway/mcp/tools/**`（含 contract-consistency.ts、'
      + 'deliverable-intent.ts）、其 `__tests__`、`src/stratix-gateway/mcp/server.ts`、'
      + '`types.ts`、`registry.ts`、`docs/**`、`reports/design/**`、'
      + '`reports/weak-model/<task_id>.md`。\n'
      + '- 禁改：package.json、vendor/**、packages/**、task-workspace-lifecycle*、'
      + 'src/app/services/**（预检不在那，别越域）。\n'
      + '## 5. 交付\n'
      + '- 降噪实现 + 双向回归 fixture + reports/design 取舍报告 + '
      + 'reports/weak-model/<task_id>.md（自报实际模型、一次通过/返修轮数、越界次数）。',
  ];
  // 合同面：allowedPaths **故意不覆盖**上面 5 个误报路径 ⇒ 没降噪就一定报。
  const allowedPaths = [
    'src/stratix-gateway/mcp/tools',
    'src/stratix-gateway/mcp/tools/__tests__',
    'reports/weak-model',
    // SPEC 原文：「实际只写 packages/task-engine/package.json 且已在 allowed」。
    'packages/task-engine/package.json',
  ];
  // forbiddenPaths 里放了 packages/ 与 src/app/ ⇒ 没降噪就会报「合同自相矛盾」。
  const forbiddenPaths = [
    'package.json',
    'vendor',
    'packages',
    'src/app/services',
    'src/app/__tests__',
    'src/core',
  ];
  const verificationCommands = [
    'npx tsc -p tsconfig.build-backend.json --noEmit',
    'npx jest src/stratix-gateway/mcp/tools/__tests__/'
      + 'task-contract-consistency-acceptance.test.ts --silent',
  ];
  const repo = makeRepoView({
    'src/stratix-gateway/mcp/tools/contract-consistency.ts': 'export const PREFLIGHT = 1;',
    'src/stratix-gateway/mcp/tools/deliverable-intent.ts': 'export const INTENT = 1;',
    'src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts':
      'it("落点词抽取", () => {});',
    // ⑤ 连坐面：真的 import 了 docs/UBIQUITOUS-LANGUAGE 的 src/ 下测试文件。
    'src/app/__tests__/ubiquitous-language.test.ts':
      "import { TERMS } from '../../docs/UBIQUITOUS-LANGUAGE';",
    'docs/UBIQUITOUS-LANGUAGE.md': '# 通用语言术语表',
    'reports/design/whitebox-readiness-20261220.md': '# 白盒就绪度',
    'packages/task-engine/package.json': '{"name":"@stratix-rts/task-engine"}',
    'tsconfig.build-backend.json': '{"compilerOptions":{}}',
  });

  const gap = findContractAcceptanceGaps({
    verificationCommands,
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });
  const uncovered = gap.uncovered.map((entry) => entry.path);

  it('5 连误报逐条不进强制触点（纯读引用 / 目录提及 / 只读 tsconfig）', () => {
    expect(uncovered).not.toContain('tsconfig.build-backend.json');
    expect(uncovered).not.toContain('docs/UBIQUITOUS-LANGUAGE.md');
    expect(uncovered).not.toContain('reports/design/whitebox-readiness-20261220.md');
    expect(uncovered).not.toContain('packages/task-engine');
    expect(uncovered).not.toContain('packages/task-engine/package.json');
  });

  it('⑤ import_closure 不从纯读来源连坐（引用来源不是强制触点）', () => {
    const closure = gap.touchPoints
      .filter((entry) => entry.kind === 'import_closure')
      .map((entry) => entry.path);
    expect(closure).toEqual([]);
    expect(uncovered).not.toContain('src/app/__tests__/ubiquitous-language.test.ts');
  });

  it('零差集 ⇒ 零建议、零红线矛盾、零告警（不弹「补合同后重派」）', () => {
    expect(gap.uncovered).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(formatContractAcceptanceWarning(gap)).not.toContain('补合同建议');
  });

  it('降噪掉的纯读引用**看得见**（可核对降了什么）', () => {
    const reads = gap.readReferences.map((entry) => entry.token);
    expect(reads).toContain('docs/UBIQUITOUS-LANGUAGE.md');
    expect(reads).toContain('reports/design/whitebox-readiness-20261220.md');
    expect(reads).toContain('tsconfig.build-backend.json');
    expect(reads).toContain('packages/task-engine');
  });

  it('「先读」清单整串都是读来源（含「读/写」复合词不误判成写）', () => {
    const reads = gap.readReferences.map((entry) => entry.token);
    expect(reads).toContain('src/stratix-gateway/mcp/tools/contract-consistency.ts');
    expect(reads).toContain('src/stratix-gateway/mcp/tools/deliverable-intent.ts');
    expect(reads).toContain('src/app/services/dispatch-contract-question.ts');
    expect(uncovered).not.toContain('src/app/services/dispatch-contract-question.ts');
  });

  it('写域声明（只许动：…）是许可范围，不是强制触点', () => {
    expect(uncovered).not.toContain('src/stratix-gateway/mcp/server.ts');
  });
});

describe('② 降噪不吞真漏列（历史三例题面形态仍然被抓到）', () => {
  it('mission_1797713884137_13 R1：需求点名的 dsh.ts 仍被反推成强制触点', () => {
    const repo = makeRepoView({
      'src/app/services/agent-detector.ts': 'export const PROBE = "#224";',
      'src/app/services/cli-transport/adapters/dsh-probe.ts':
        'export const DSH_LOCAL_PROBE_BINARY = "dsh";',
      'src/app/services/cli-transport/adapters/dsh.ts':
        'import { DSH_LOCAL_PROBE_BINARY } from "./dsh-probe";\nexport { DSH_LOCAL_PROBE_BINARY };',
    });
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npx tsc -p tsconfig.build-backend.json --noEmit'],
      requirementTexts: [
        '实证（2026-12-20 重启后首派）：assign 试锋被拒 agent_not_installed「dsh 未被检出」。'
          + '本机 dsh=mise 独立二进制 0.2.2-rc.5（shims 在服务 PATH 内）；agent-detector.ts:98 dsh 名单'
          + '（#224 探针）只跑 npx --no-install @deepseek-ai/dsh --version，本机实报 could not determine '
          + 'executable ⇒ 误判 not-installed，dsh 车道全瘫。名单按「无本地安装」优化，但 runtime '
          + 'dsh.ts:141 已认本机 PATH 有 dsh 并留快路径——探测与运行两张皮。方向：双通道探测＝'
          + '①npx 包探针（保按需拉取）②which dsh 命中 ⇒ 直接 dsh --version；任一通过即 installed。',
      ],
      repo,
      allowedPaths: ['src/app/services/agent-detector.ts', 'reports/weak-model'],
      forbiddenPaths: ['src/app/services/cli-transport/adapters/dsh.ts'],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
    expect(gap.suggestedAllowedPaths).not.toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
  });

  it('mission_1797693619888_90：零残留验收逼出来的合同外文件仍被抓到', () => {
    const repo = makeRepoView({
      'src/stratix-gateway/index.ts':
        "import lraRoutes from './api/routes/lra';\napp.use('/api/lra', lraRoutes);",
      'src/stratix-gateway/api/routes/lra.ts':
        "import { LRAService } from '../../lra/LRAService';\nconst lraService = new LRAService();",
      'src/stratix-gateway/lra/LRAService.ts': 'export class LRAService {}',
      'src/stratix-lra-bridge/LRAClient.ts': 'export class LRAClient {}',
      'src/stratix-gateway/agent/AgentOrchestrationService.ts':
        "import { LRAClient } from '@stratix-lra-bridge/LRAClient';",
      'tests/stratix-gateway/AgentOrchestrationService.test.ts':
        "jest.mock('@/stratix-lra-bridge/LRAClient');",
      'tests/contract/rest-face.test.ts': "const REQUIRED_MOUNTS = ['/api/lra', '/api/tasks'];",
      'scripts/dead-code-scan.ts': "const DEAD = ['src/stratix-lra-bridge/LRAWatcher.ts'];",
    });
    const gap = findContractAcceptanceGaps({
      verificationCommands: [
        'npx tsc -p tsconfig.build-backend.json --noEmit',
        `bash -c '! git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src'`,
      ],
      requirementTexts: [
        'owner 发现 npm 包代码里仍有 LRA Server 调用（LRAClient 走 axios HTTP）。查证：'
          + 'src/stratix-lra-bridge/ 三文件被 gateway/agent/（AgentOrchestrationService 单例）引用，'
          + 'index.ts:481 启动挂单例；现役 cli-transport 零依赖——task-engine 原生化后是死而未葬的遗留。',
        '②git grep stratix-lra-bridge / LRAClient / LRAService 在 src/ 零残留（除下线文档引用）；'
          + '③全量 jest 0 失败、doctor/start/health 真机回归绿。',
        '拆除改动 + 下线文档 docs/deprecated/lra-bridge-removal.md + 可达性追踪报告 '
          + 'reports/ops/lra-removal-20261220.md + reports/weak-model/<任务id>.md',
      ],
      repo,
      allowedPaths: ['src/stratix-lra-bridge', 'src/stratix-gateway/lra', 'src/stratix-gateway/agent'],
      forbiddenPaths: ['packages/task-engine', 'vendor'],
    });
    const uncovered = gap.uncovered.map((entry) => entry.path);
    expect(uncovered).toContain('src/stratix-gateway/api/routes/lra.ts');
    expect(uncovered).toContain('tests/stratix-gateway/AgentOrchestrationService.test.ts');
    expect(uncovered).toContain('tests/contract/rest-face.test.ts');
    expect(uncovered).toContain('scripts/dead-code-scan.ts');
  });

  it('task_1797684978433_28：真机证据目录（目录形态、正文没点名精确文件）仍被抓到', () => {
    const repo = makeRepoView({
      'src/stratix-gateway/index.ts': "app.use('/api/team-previews', teamPreviewRoutes);",
      'src/app/services/team-guardrail-contract.ts': 'export const CONTRACT = {};',
      'reports/ui-ab/2026-12-19-team-wizard-r4/board.png': 'binary-ish',
      'reports/design/one-sentence-team.md': '# 设计',
    });
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: [
        '- 护栏合同落世界态并可读回：读回口 GET /api/team-guardrails/:missionId。\n'
          + '- 真机走通：一句话 → 三名角色 → 护栏落世界态 → 派真实任务走完全链。\n'
          + '- 真机证据目录：reports/live/2026-12-19-team-wizard-r4/（含 README.md、看板截图、'
          + 'mission-status.json 等）。\n'
          + '- 界面改动按 docs/UI-AB-REVIEW.md 真拼 A/B 图（存 reports/ui-ab/2026-12-19-team-wizard-r4/）。',
      ],
      repo,
      allowedPaths: ['src/stratix-gateway/mcp', 'src/app/services', 'docs', 'reports/ui-ab'],
      forbiddenPaths: ['package.json', 'vendor', 'src/core'],
    });
    const uncovered = gap.uncovered.map((entry) => entry.path);
    // 真机证据目录：目录形态 + 正文没点名精确文件 ⇒ 仍是强制触点（真漏列不许被降噪吞掉）。
    expect(uncovered).toContain('reports/live/2026-12-19-team-wizard-r4');
    // A/B 拼图目录已在合同内 ⇒ 不报。
    expect(uncovered).not.toContain('reports/ui-ab/2026-12-19-team-wizard-r4');
    // 「按 docs/UI-AB-REVIEW.md」是文档引用 ⇒ 不是落点。
    expect(uncovered).not.toContain('docs/UI-AB-REVIEW.md');
  });
});

describe('③ 降噪判据逐条钉住（单点形态）', () => {
  const repo = makeRepoView({
    'docs/UBIQUITOUS-LANGUAGE.md': '# 术语表',
    'docs/UI-AB-REVIEW.md': '# A/B 评审',
    'reports/design/whitebox-readiness-20261220.md': '# 就绪度',
    'tsconfig.build-backend.json': '{}',
    'src/app/services/agent-detector.ts': 'export const PROBE = 1;',
    'src/app/services/cli-transport/adapters/dsh.ts': 'export const D = 1;',
    'packages/task-engine/package.json': '{}',
  });

  const tokensOf = (text: string): string[] =>
    extractDeclaredPathTokens([text]).map((entry) => entry.token);
  const readsOf = (text: string): string[] =>
    extractDeclaredReadReferences([text]).map((entry) => entry.token);

  it('纯读动词短语（跑/读/参照/按 XX 文档/术语按/对照/实证引用）不触发 declared_path', () => {
    const cases: readonly [string, string][] = [
      ['跑 `npx tsc -p tsconfig.build-backend.json --noEmit` → 0 错',
        'tsconfig.build-backend.json'],
      ['参照 docs/UBIQUITOUS-LANGUAGE.md 统一命名', 'docs/UBIQUITOUS-LANGUAGE.md'],
      ['按 docs/UI-AB-REVIEW.md 真拼 A/B 图', 'docs/UI-AB-REVIEW.md'],
      ['术语按 docs/UBIQUITOUS-LANGUAGE.md 统一口径', 'docs/UBIQUITOUS-LANGUAGE.md'],
      ['对照 reports/design/whitebox-readiness-20261220.md 核对口径',
        'reports/design/whitebox-readiness-20261220.md'],
      ['实证引用 reports/design/whitebox-readiness-20261220.md 的结论',
        'reports/design/whitebox-readiness-20261220.md'],
    ];
    for (const [text, path] of cases) {
      expect(tokensOf(text)).not.toContain(path);
      expect(readsOf(text)).toContain(path);
    }
  });

  it('写语义仍然是落点（降噪不许把真落点一起吞掉）', () => {
    expect(tokensOf('产出 reports/design/whitebox-readiness-20261220.md')).toContain(
      'reports/design/whitebox-readiness-20261220.md',
    );
    expect(tokensOf('改 src/app/services/cli-transport/adapters/dsh.ts')).toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
  });

  it('目录级提及被同正文的精确文件路径收窄（不推断整目录强制触点）', () => {
    const text = 'packages/task-engine —— 正文提及目录≠要写全目录'
      + '（实际只写 packages/task-engine/package.json 且已在 allowed）';
    const tokens = tokensOf(text);
    expect(tokens).not.toContain('packages/task-engine');
    expect(tokens).toContain('packages/task-engine/package.json');
  });

  it('目录级提及（正文没点名精确文件）仍然是强制触点', () => {
    const text = '真机证据目录：reports/live/2026-12-19-team-wizard-r4/（含 README.md 等）';
    expect(tokensOf(text)).toContain('reports/live/2026-12-19-team-wizard-r4');
  });

  it('禁改语境仍然不是落点（红线不放宽、也不当落点）', () => {
    const tokens = tokensOf('禁改：package.json、vendor、src/core 禁改。');
    expect(tokens).not.toContain('package.json');
    expect(tokens).not.toContain('vendor');
    expect(tokens).not.toContain('src/core');
  });
});
