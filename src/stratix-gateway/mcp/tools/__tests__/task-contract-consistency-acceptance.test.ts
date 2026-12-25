/**
 * 文件职责：**合同↔验收一致性预检**的判定单测（纯函数层，零 IO）。
 *
 * 钉死的是**三条历史实证**（SPEC mission_1797725381009_5 §3）：
 *   ① task_1797684978433_28（R4 一句话建队向导）：任务指令点名真机证据落
 *      reports/live/2026-12-19-team-wizard-r4/，合同 allowedPaths 只有 reports/design、
 *      reports/ui-ab、reports/weak-model ⇒ worker 写完被判 write_scope_violation
 *      （15 个文件越界），编组连坐 cancelled。
 *   ② mission_1797713884137_13 R1（task_1797712743974_1）：需求点名 dsh.ts 要改，
 *      合同却把 src/app/services/cli-transport/adapters/dsh.ts 放进 **forbiddenPaths**
 *      ⇒ 合同自相矛盾（R2 才补列）；本预检只报矛盾，**永不放宽红线**。
 *   ③ mission_1797693619888_90（task_1797723473637_3）：验收命令
 *      `git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src` 要求零残留
 *      +「全量 jest 0 失败」⇒ 强制改 api/routes/lra.ts、tests/contract/rest-face.test.ts、
 *      tests/stratix-gateway/AgentOrchestrationService.test.ts（另加 scripts/dead-code-scan.ts
 *      的台账 ratchet）—— 四个都在合同外。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 *   task.ts 的 git 视图提供（受理路径上的真身）。
 */

import {
  detectCompileConfigClosureHints,
  extractDeclaredPathTokens,
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
  parseGrepResidueCommands,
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

describe('零残留 grep 断言的抽取', () => {
  it('认否定式（! git grep / && exit 1 / -z "$(git grep …"）', () => {
    const parsed = parseGrepResidueCommands([
      `bash -c '! git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src'`,
      'git grep -n TODO -- src && exit 1',
      'test -z "$(git grep -n FIXME -- src)"',
    ]);
    expect(parsed).toHaveLength(3);
    expect(parsed[0].literals).toEqual(['stratix-lra-bridge', 'LRAClient', 'LRAService']);
    expect(parsed[0].scope).toEqual(['src']);
  });

  it('不把「列一下命中」形态当成零残留断言', () => {
    expect(parseGrepResidueCommands(['git grep -n TODO -- src'])).toEqual([]);
  });
});

describe('交付要求里的落点词抽取', () => {
  it('禁改语境不算落点（package.json、vendor、src/core 禁改）', () => {
    const tokens = extractDeclaredPathTokens([
      'constraints：禁 push/PR/merge；package.json、vendor、src/core 禁改。',
    ]).map((entry) => entry.token);
    expect(tokens).not.toContain('package.json');
    expect(tokens).not.toContain('src/core');
  });

  it('需求段点名的 dsh.ts 是落点（带行号也不怕）', () => {
    const tokens = extractDeclaredPathTokens([
      '…但 runtime dsh.ts:141 已认本机 PATH 有 dsh 并留快路径——探测与运行两张皮。方向：双通道探测。',
    ]).map((entry) => entry.token);
    expect(tokens).toContain('dsh.ts');
  });

  it('占位符与仓外路径不提取', () => {
    const tokens = extractDeclaredPathTokens([
      'reports/weak-model/<任务id>.md 与 /home/hotjp/x.ts 与 node@23.11.1',
    ]).map((entry) => entry.token);
    expect(tokens).not.toContain('reports/weak-model/<任务id>.md');
    expect(tokens.some((token) => token.includes('23.11.1'))).toBe(false);
  });
});

describe('实证① task_1797684978433_28（R4 一句话建队向导）', () => {
  // 合同原文（task-artifacts/task_1797684978433_28/delivery.json 的 allowedPaths）。
  const allowedPaths = [
    'src/stratix-gateway/mcp',
    'src/app/services',
    'src/hud',
    'src/world/scenes',
    'docs',
    'reports/design',
    'reports/ui-ab',
    'reports/weak-model',
    'src/app/__tests__',
    'src/__tests__',
    'src/stratix-gateway/__tests__',
    'src/world/__tests__',
    'reports/__tests__',
    'docs/rubric',
    'src/app/main/main-entry.ts',
    'src/electron/main.ts',
    'src/stratix-gateway/index.ts',
    '__tests__',
    'docs/__tests__',
    'src/stratix-gateway/service/boot.ts',
    'src/stratix-gateway/service/task-execution.ts',
  ];
  const forbiddenPaths = ['package.json', 'vendor', 'src/core'];
  const verificationCommands = [
    'env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck',
    'env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck:tests',
  ];
  // 任务指令原文的**相关片段**（R4 派单指令；历史原文只留了摘要片段，
  //   证据见 reports/ops/contract-acceptance-precheck.md §2.1 的取证说明）。
  const requirementTexts = [
    '# 一句话建队向导 R4：向导实现+护栏落盘+真机建队走通（mission_1797679815521_32）\n'
      + '返修背景：R1 task_1797679168747_7 / R2 task_1797679298001_10 三连均因 minimax 车道 mcode '
      + '原生依赖 ABI 混乱 0 改动失败（非内容问题；车道与预检治理已另立 mission_1797679730899_28），'
      + '三条编组任务连坐 cancelled。本单改走 dsh 车道重跑：docs/AGENT-LOOPS.md §5 M2 一句话建队向导。\n'
      + '- 护栏合同落世界态并可读回：读回口 GET /api/team-guardrails/:missionId。\n'
      + '- 真机走通：一句话 → 三名角色 → 护栏落世界态 → 派真实任务走完全链 ⇒ 队伍在 MCP 注册表 / '
      + '看板 / 项目抽屉同时可见。\n'
      + '- 真机证据目录：reports/live/2026-12-19-team-wizard-r4/（含 README.md、看板截图、'
      + 'mission-status.json 等）。\n'
      + '- 界面改动按 docs/UI-AB-REVIEW.md 真拼 A/B 图（存 reports/ui-ab/2026-12-19-team-wizard-r4/）。',
  ];
  const repo = makeRepoView({
    'src/stratix-gateway/index.ts': "app.use('/api/team-previews', teamPreviewRoutes);",
    'src/app/services/team-guardrail-contract.ts': 'export const CONTRACT = {};',
    'reports/ui-ab/2026-12-19-team-wizard-r4/board.png': 'binary-ish',
    'reports/design/one-sentence-team.md': '# 设计',
    'reports/weak-model/task_1797684978433_28.md': '# 自报',
  });

  const gap = findContractAcceptanceGaps({
    verificationCommands,
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });

  it('反推出真机证据目录（合同外）', () => {
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'reports/live/2026-12-19-team-wizard-r4',
    );
  });

  it('反推出需求点名的新路由文件（合同外）', () => {
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'src/stratix-gateway/api/routes/team-guardrails.ts',
    );
  });

  it('A/B 拼图目录已在合同内 ⇒ 不报（差集只报真差）', () => {
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain('reports/ui-ab');
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(
      'reports/ui-ab/2026-12-19-team-wizard-r4',
    );
  });

  it('红线目录（vendor / src/core / package.json）不因「禁改」被当成落点', () => {
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain('src/core');
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain('vendor');
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain('package.json');
  });

  it('补合同建议逐条点名差集', () => {
    expect(gap.suggestedAllowedPaths).toContain('reports/live/2026-12-19-team-wizard-r4');
    expect(formatContractAcceptanceWarning(gap)).toContain('reports/live/2026-12-19-team-wizard-r4');
  });
});

describe('实证② mission_1797713884137_13 R1（合同漏列 adapters/dsh.ts）', () => {
  const allowedPaths = [
    'src/app/services/agent-detector.ts',
    'src/app/services/cli-transport/adapters/dsh-probe.ts',
    'src/app/__tests__',
    'src/app/main/__tests__',
    'reports/weak-model',
    'src/app/services/cli-transport/__tests__',
    'reports/__tests__',
    'docs/rubric',
  ];
  // ★ 事故本体：R1 合同把要改的文件列进了 **forbiddenPaths**（R2 才补列）。
  const forbiddenPaths = ['src/app/services/cli-transport/adapters/dsh.ts'];
  const verificationCommands = [
    'npx tsc -p tsconfig.build-backend.json --noEmit',
    'npx jest src/app/__tests__/agent-detector.test.ts src/app/__tests__/cli-transport-dsh.test.ts '
      + 'src/app/main/__tests__/client-import-graph.test.ts src/app/__tests__/browser-node-build-gate.test.ts',
  ];
  const requirementTexts = [
    '实证（2026-12-20 b79bad9a 重启后首派）：assign 试锋被拒 agent_not_installed「dsh 未被检出」。'
      + '本机 dsh=mise 独立二进制 0.2.2-rc.5（shims 在服务 PATH 内）；agent-detector.ts:98 dsh 名单'
      + '（#224 探针）只跑 npx --no-install @deepseek-ai/dsh --version，本机实报 could not determine '
      + 'executable ⇒ 误判 not-installed，dsh 车道全瘫。名单按「无本地安装」优化，但 runtime '
      + 'dsh.ts:141 已认本机 PATH 有 dsh 并留快路径——探测与运行两张皮。方向：双通道探测＝'
      + '①npx 包探针（保按需拉取）②which dsh 命中 ⇒ 直接 dsh --version；任一通过即 installed。',
    '④回归测试钉死三形态；守 client 图纪律（dsh-probe.ts 纯常量叶子），不连坐 node 图。',
  ];
  const repo = makeRepoView({
    'src/app/services/agent-detector.ts': 'export const PROBE = "#224";',
    'src/app/services/cli-transport/adapters/dsh-probe.ts': 'export const DSH_LOCAL_PROBE_BINARY = "dsh";',
    'src/app/services/cli-transport/adapters/dsh.ts':
      'import { DSH_LOCAL_PROBE_BINARY } from "./dsh-probe";\nexport { DSH_LOCAL_PROBE_BINARY };',
    'src/app/__tests__/agent-detector.test.ts': 'it("探测三形态", () => {});',
  });

  const gap = findContractAcceptanceGaps({
    verificationCommands,
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });

  it('反推出被漏列的 adapters/dsh.ts', () => {
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
  });

  it('★ forbidden 永不被预检放宽：既不进建议，也不进并入清单', () => {
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
    expect(gap.suggestedAllowedPaths).not.toContain(
      'src/app/services/cli-transport/adapters/dsh.ts',
    );
    expect(formatContractAcceptanceWarning(gap)).toContain('合同自相矛盾');
  });

  it('已在合同内的探测面文件不报', () => {
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(
      'src/app/services/agent-detector.ts',
    );
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(
      'src/app/services/cli-transport/adapters/dsh-probe.ts',
    );
  });
});

describe('实证③ mission_1797693619888_90（零残留验收强制改合同外文件）', () => {
  const allowedPaths = [
    'src/stratix-lra-bridge',
    'src/stratix-gateway/lra',
    'src/stratix-gateway/agent',
    'src/stratix-gateway/index.ts',
    'src/app/__tests__',
    'package.json',
    'package-lock.json',
    'docs/deprecated',
    'reports/ops',
    'reports/weak-model',
    'src/__tests__',
    'src/stratix-gateway/__tests__',
    'docs/__tests__',
    'reports/__tests__',
    'docs/rubric',
  ];
  const forbiddenPaths = ['packages/task-engine', 'packages/contracts', 'vendor'];
  const verificationCommands = [
    'npx tsc -p tsconfig.build-backend.json --noEmit',
    `bash -c '! git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src'`,
    'npm run build',
  ];
  const requirementTexts = [
    'owner 发现 npm 包代码里仍有 LRA Server 调用（LRAClient 走 axios HTTP）。查证：'
      + 'src/stratix-lra-bridge/ 三文件被 gateway/agent/（AgentOrchestrationService 单例、LLMAgent、'
      + 'OpenClawAgent）与 gateway/lra/LRAService 引用，index.ts:481 启动挂单例；现役 cli-transport '
      + '零依赖——task-engine 原生化后是死而未葬的遗留，npm 用户没有 LRA Server。',
    '②git grep stratix-lra-bridge / LRAClient / LRAService 在 src/ 零残留（除下线文档引用）；'
      + '③全量 jest 0 失败、doctor/start/health 真机回归绿；④npm 包重装后装完体积较 362MB 有可见下降。',
    '拆除改动 + 下线文档 docs/deprecated/lra-bridge-removal.md + 可达性追踪报告 '
      + 'reports/ops/lra-removal-20261220.md + reports/weak-model/<任务id>.md',
  ];
  // 基线提交 c29e7313 的相关仓内片段（夹具）。
  const repo = makeRepoView({
    'src/stratix-gateway/index.ts':
      "import lraRoutes from './api/routes/lra';\napp.use('/api/lra', lraRoutes);",
    'src/stratix-gateway/api/routes/lra.ts':
      "import { LRAService } from '../../lra/LRAService';\nconst lraService = new LRAService();",
    'src/stratix-gateway/lra/LRAService.ts': 'export class LRAService {}',
    'src/stratix-lra-bridge/LRAClient.ts': 'export class LRAClient {}',
    'src/stratix-lra-bridge/LRAWatcher.ts': 'export class LRAWatcher {}',
    'src/stratix-gateway/agent/AgentOrchestrationService.ts':
      "import { LRAClient } from '@stratix-lra-bridge/LRAClient'; // '/api/lra' 死链",
    'src/stratix-gateway/agent/agents/LLMAgent.ts': "// 旧 LRA 任务（axios '/api/lra'）",
    'src/stratix-gateway/agent/agents/OpenClawAgent.ts': "// '/api/lra'",
    'tests/stratix-gateway/AgentOrchestrationService.test.ts':
      "jest.mock('@/stratix-lra-bridge/LRAClient');",
    'tests/contract/rest-face.test.ts': "const REQUIRED_MOUNTS = ['/api/lra', '/api/tasks'];",
    'scripts/dead-code-scan.ts': "const DEAD = ['src/stratix-lra-bridge/LRAWatcher.ts'];",
    'scripts/repo-split/manifest.json': '{"package":"src/stratix-lra-bridge"}',
    'tsconfig.electron.json': '{"paths":{"@lra":["src/stratix-lra-bridge/*"]}}',
    'docs/deprecated/lra-bridge-removal.md': '# lra-bridge 下线（LRAClient / LRAService 清单）',
  });

  const gap = findContractAcceptanceGaps({
    verificationCommands,
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });
  const uncovered = gap.uncovered.map((entry) => entry.path);

  it('反推出零残留验收逼出来的四个合同外文件', () => {
    expect(uncovered).toContain('src/stratix-gateway/api/routes/lra.ts');
    expect(uncovered).toContain('tests/stratix-gateway/AgentOrchestrationService.test.ts');
    expect(uncovered).toContain('tests/contract/rest-face.test.ts');
    expect(uncovered).toContain('scripts/dead-code-scan.ts');
  });

  it('合同内的链文件不报（lra-bridge / gateway/lra / agent 面）', () => {
    expect(uncovered).not.toContain('src/stratix-lra-bridge/LRAClient.ts');
    expect(uncovered).not.toContain('src/stratix-gateway/lra/LRAService.ts');
    expect(uncovered).not.toContain('src/stratix-gateway/agent/AgentOrchestrationService.ts');
    expect(uncovered).not.toContain('src/stratix-gateway/index.ts');
  });

  it('散文（docs/reports）不判零残留面', () => {
    expect(uncovered).not.toContain('docs/deprecated/lra-bridge-removal.md');
  });

  it('交付物落点都在合同内 ⇒ 不进差集', () => {
    expect(uncovered).not.toContain('docs/deprecated/lra-bridge-removal.md');
    expect(uncovered).not.toContain('reports/ops/lra-removal-20261220.md');
  });
});

describe('零差集 ⇒ 零干扰', () => {
  it('差集为空时没有 findings、没有建议、没有红线冲突', () => {
    const repo = makeRepoView({
      'src/app/services/agent-detector.ts': 'export const PROBE = 1;',
    });
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npx tsc -p tsconfig.build-backend.json --noEmit'],
      requirementTexts: ['只动 src/app/services/agent-detector.ts 及其测试。'],
      repo,
      allowedPaths: ['src/app/services', 'src/app/__tests__'],
      forbiddenPaths: ['src/core'],
    });
    expect(gap.uncovered).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
  });
});

describe('编译配置面闭包提示（@since task_1798039631194_26 · mission_1798039631194_26）', () => {
  // SPEC：验收命令含 typecheck / jest / tsc 类命令 ⇒ tsconfig*.json / jest.config.js
  // 进强制触点闭包**提示**（警告级：不进差集 / 不判红线 / 不建议补合同条目）。
  const buildGap = (verificationCommands: readonly string[]) =>
    findContractAcceptanceGaps({
      verificationCommands,
      requirementTexts: ['只动 src/app/services/agent-detector.ts 及其测试。'],
      repo: makeRepoView({
        'src/app/services/agent-detector.ts': 'export const PROBE = 1;',
      }),
      allowedPaths: ['src/app/services', 'src/app/__tests__'],
      forbiddenPaths: ['src/core'],
    });

  it('验收命令含 typecheck ⇒ 提示 tsconfig*.json / jest.config.js（警告级：不进差集）', () => {
    const gap = buildGap(['npm run -s typecheck']);
    expect(gap.compileConfigHints).toEqual([{
      command: 'npm run -s typecheck',
      configPaths: ['tsconfig*.json', 'jest.config.js'],
    }]);
    // 警告级：编译配置文件不因本提示进差集 / 红线 / 补合同建议。
    const uncoveredPaths = gap.uncovered.map((entry) => entry.path);
    expect(uncoveredPaths).not.toContain('tsconfig*.json');
    expect(uncoveredPaths).not.toContain('jest.config.js');
    expect(gap.suggestedAllowedPaths.join('\n')).not.toContain('tsconfig');
    expect(gap.forbiddenConflicts).toEqual([]);
    // 文案段可见（派单入口必须看得见），并点名强制读入配置词形。
    const text = formatContractAcceptanceWarning(gap);
    expect(text).toContain('编译配置面提示');
    expect(text).toContain('tsconfig*.json');
    expect(text).toContain('jest.config.js');
    expect(text).toContain('npm run -s typecheck');
  });

  it('jest / tsc 命令同样命中；命中命令逐条带出', () => {
    const gap = buildGap(['npx jest src/app/__tests__/x.test.ts', 'npx tsc --noEmit']);
    expect(gap.compileConfigHints.map((hint) => hint.command)).toEqual([
      'npx jest src/app/__tests__/x.test.ts',
      'npx tsc --noEmit',
    ]);
    for (const hint of gap.compileConfigHints) {
      expect(hint.configPaths).toEqual(['tsconfig*.json', 'jest.config.js']);
    }
    expect(detectCompileConfigClosureHints(['npm test'])).toEqual([]);
  });

  it('词边界：子串不误伤（build:task-engine 单独出现不命中；命令词命中整条命中）', () => {
    expect(detectCompileConfigClosureHints([
      'node scripts/repo-split/backend-face.mjs --prune --verify',
      'npm run build:task-engine',
    ])).toEqual([]);
    // 切段后看词形：jest 段命中整条命令；build:task-engine 段不含独立词形。
    const hints = detectCompileConfigClosureHints(['npx jest src/a.test.ts && npm run build:task-engine']);
    expect(hints).toHaveLength(1);
    expect(hints[0].configPaths).toEqual(['tsconfig*.json', 'jest.config.js']);
  });

  it('零回归：无 typecheck / jest / tsc 命令 ⇒ 字段为空、文案无编译配置面段', () => {
    const gap = buildGap(['node scripts/check-python-selftests.mjs', 'npm test']);
    expect(gap.compileConfigHints).toEqual([]);
    expect(formatContractAcceptanceWarning(gap)).not.toContain('编译配置面提示');
  });

  it('纯命中命令不碰既有判定面：差集依旧为空（零差集 ⇒ 零干扰不被新段污染）', () => {
    const gap = buildGap(['npm run -s typecheck']);
    expect(gap.uncovered).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(gap.impactAdvisories).toEqual([]);
  });
});

describe('与 worker 侧「合同修订回路」的接口（互为兜底、互不重叠）', () => {
  // 职责边界（钉死，别漂）：
  //   预检管**派单方**的合同缺口 —— 派单那一刻就能从验收命令 / 交付要求反推强制触点；
  //   回路管**worker 侧**才发现的缺口 —— 合同漏列的落点要等干活时才知道。
  //   两者的输入（仓视图 vs 工作区里的提问文件）与产出（建议 vs 裁决后扩开的合同）各不相干。
  const repo = makeRepoView({
    'src/app/services/agent-detector.ts': 'export const PROBE = 1;',
    // 回路的传声筒：worker 写提问 / 泵写回执（这两个文件不是预检的强制触点）。
    '.stratix-scratch/contract-question.json':
      '{"task_id":"task_x","question":"q","blocking":true}',
    '.stratix-scratch/contract-answer.json': '{"task_id":"task_x","verdict":"granted"}',
  });
  const gap = findContractAcceptanceGaps({
    verificationCommands: ['npx tsc -p tsconfig.build-backend.json --noEmit'],
    requirementTexts: ['落点落在 src/app/services/agent-detector.ts，要改它。'],
    repo,
    allowedPaths: ['src/app/__tests__'],
    forbiddenPaths: ['src/core'],
  });

  it('预检文案点名运行时兜底回路（接口写在代码里，不会悄悄烂掉）', () => {
    const text = formatContractAcceptanceWarning(gap);
    expect(text).toContain('合同修订回路');
    expect(text).toContain('contract-question.json');
    expect(text).toContain('contract-answer.json');
  });

  it('预检仍然只建议、不改合同（与回路的「裁决后扩域」职责不重叠）', () => {
    expect(gap.uncovered.map((entry) => entry.path)).toContain(
      'src/app/services/agent-detector.ts',
    );
    expect(formatContractAcceptanceWarning(gap)).toContain('本预检不自动改合同');
  });

  it('回路的落盘文件不进预检的强制触点（两套机制各自的输入不重叠）', () => {
    const paths = gap.touchPoints.map((entry) => entry.path);
    expect(paths).not.toContain('.stratix-scratch/contract-question.json');
    expect(paths).not.toContain('.stratix-scratch/contract-answer.json');
    expect(gap.suggestedAllowedPaths.join('\n')).not.toContain('.stratix-scratch');
  });
});
