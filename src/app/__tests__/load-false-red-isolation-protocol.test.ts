/**
 * 负载伪红定性口径的**契约测试**（@since task_1797854254594_12）
 * -------------------------------------------------------------------------------------------
 * 干什么：把「判据入文档」与「口径可执行」钉成**机器可检的断言**——
 *   ① 治理文档里那一节还在、标题逐字一致、权威命令与脚本产出的命令**逐字同源**（不许漂移）；
 *   ② 三条硬条件与三态分叉没被删干净；
 *   ③ 两套目标套件**没有引入 skip / only / todo**（不许用放宽断言来换绿）；
 *   ④ 两套件的等待预算**随负载伸缩**（夹具真的加固了，而不是只在文档里写了一句话）。
 *
 * 判据的权威出处：docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）。
 *
 * why 必须是测试而不是文档说明：文档里的口径一旦与脚本/夹具漂移，
 *   「隔离复跑」就退回到「靠人记得做一遍」——2026-12-21 三例同族负载伪红正是这么来的。
 */

import { existsSync, readFileSync } from 'fs';
import path from 'path';

import {
  buildIsolationReplayPlan,
  ISOLATION_REPLAY_CANONICAL_COMMAND,
  ISOLATION_REPLAY_CRITERIA_MARKERS,
  ISOLATION_REPLAY_SECTION_HEADING,
  ISOLATION_REPLAY_SHARED_MUTABLE_PATHS,
  ISOLATION_REPLAY_TARGET_SUITES,
  ISOLATION_REPLAY_VERDICT_TERMS,
} from '../../../scripts/lib/isolation-replay-plan';
import { LOAD_BUDGET_FACTOR_ENV, resolveLoadBudget } from './helpers/load-budget';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const GOVERNANCE_DOC = path.join(REPO_ROOT, 'docs', 'MISSION-GOVERNANCE.md');
const REPLAY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'isolate-replay-check.mjs');

const governance = readFileSync(GOVERNANCE_DOC, 'utf8');
const replayScript = readFileSync(REPLAY_SCRIPT, 'utf8');

/**
 * 「不许 skip 放宽」的机器判据：任何形态的跳过/收窄都不许出现在这两套件里。
 * why 连 `.only` 一起钉：`.only` 会让套件**少跑**用例 ⇒ 看起来更绿、其实覆盖变窄。
 */
const SKIP_PATTERNS: readonly RegExp[] = [
  /(^|[^\w.$])(it|test|describe)\.(skip|only|todo)\s*\(/,
  /(^|[^\w.$])(xit|xdescribe)\s*\(/,
];

describe('负载伪红定性判据入文档（权威出处 = MISSION-GOVERNANCE 一节）', () => {
  it('治理文档里有这一节，标题逐字一致', () => {
    expect(governance).toContain(ISOLATION_REPLAY_SECTION_HEADING);
  });

  it('文档里的权威命令与计划器产出的命令逐字一致（口径不漂移）', () => {
    const plan = buildIsolationReplayPlan();
    expect(plan.canonicalCommand).toBe(ISOLATION_REPLAY_CANONICAL_COMMAND);
    expect(governance).toContain(ISOLATION_REPLAY_CANONICAL_COMMAND);
  });

  it('三条硬条件齐备（何时允许判负载伪红）', () => {
    for (const marker of ISOLATION_REPLAY_CRITERIA_MARKERS) {
      expect(governance).toContain(marker);
    }
  });

  it('伪红 / 真红 / 判不了 三态与后续动作分叉在文档里', () => {
    for (const term of ISOLATION_REPLAY_VERDICT_TERMS) {
      expect(governance).toContain(term);
    }
  });

  it('共享可变路径清单与执行器同源（改写检测面不许各写一份）', () => {
    // 执行器不许自己抄一份清单 ⇒ 它必须引用计划器里的那一份（单一事实源）。
    expect(replayScript).toContain('ISOLATION_REPLAY_SHARED_MUTABLE_PATHS');
    expect(replayScript).toContain('./lib/isolation-replay-plan.ts');
    // 清单本身必须盖住本仓两类共享可变路径（构建产物 + dev 回退物化副本）。
    expect(ISOLATION_REPLAY_SHARED_MUTABLE_PATHS).toContain('packages/task-engine/dist');
    expect(ISOLATION_REPLAY_SHARED_MUTABLE_PATHS).toContain('src/hud');
  });
});

describe('隔离复跑口径可执行（命令原样可跑）', () => {
  it('执行器在仓里，且入口自报同一条权威命令', () => {
    expect(existsSync(REPLAY_SCRIPT)).toBe(true);
    expect(replayScript).toContain(ISOLATION_REPLAY_CANONICAL_COMMAND);
  });

  it('计划：每轮 = 各套件单跑 + 合跑，且 jest 并发 ≤2', () => {
    const plan = buildIsolationReplayPlan({ rounds: 2 });
    expect(plan.rounds).toBe(2);
    expect(plan.maxWorkers).toBeLessThanOrEqual(2);
    expect(plan.steps).toHaveLength(2 * (ISOLATION_REPLAY_TARGET_SUITES.length + 1));
    const kinds = plan.steps.map((step) => step.kind);
    expect(kinds.filter((kind) => kind === 'single')).toHaveLength(2 * ISOLATION_REPLAY_TARGET_SUITES.length);
    expect(kinds.filter((kind) => kind === 'combined')).toHaveLength(2);
    for (const step of plan.steps) {
      expect(step.argv.join(' ')).toContain('--maxWorkers=');
    }
  });

  it('计划的目标套件就是那两套（判据指向的套件不得被换掉）', () => {
    expect([...buildIsolationReplayPlan().suites]).toEqual([...ISOLATION_REPLAY_TARGET_SUITES]);
  });
});

describe('夹具加固：不许 skip 放宽（机器可检）', () => {
  for (const suite of ISOLATION_REPLAY_TARGET_SUITES) {
    it(suite + '：没有 skip / only / todo', () => {
      const source = readFileSync(path.join(REPO_ROOT, suite), 'utf8');
      for (const pattern of SKIP_PATTERNS) {
        expect(source).not.toMatch(pattern);
      }
    });

    it(suite + '：等待预算随负载伸缩（夹具已加固）', () => {
      const source = readFileSync(path.join(REPO_ROOT, suite), 'utf8');
      expect(source).toContain('./helpers/load-budget');
      expect(source).toContain('resolveLoadBudget');
    });
  }
});

describe('负载感知预算助手（口径自洽）', () => {
  it('空载 ⇒ 系数取下限 1（不放宽成无限等待）', () => {
    const budget = resolveLoadBudget({ baseMs: 1000, loadavg1: 0, cpuCount: 8, envFactor: '' });
    expect(budget.factor).toBe(1);
    expect(budget.budgetMs).toBe(1000);
  });

  it('满载 ⇒ 系数按压力抬升且封顶', () => {
    const budget = resolveLoadBudget({ baseMs: 1000, loadavg1: 8, cpuCount: 8, envFactor: '', maxFactor: 3 });
    expect(budget.factor).toBe(3);
    expect(budget.budgetMs).toBe(3000);
  });

  it('环境覆盖夹在 [1, 上限] 内（覆盖不了无限等待）', () => {
    const budget = resolveLoadBudget({ baseMs: 1000, loadavg1: 0, cpuCount: 8, envFactor: '99', maxFactor: 3 });
    expect(budget.factor).toBe(3);
    expect(budget.source).toBe('env');
  });

  it('环境键名固定（脚本 / 文档 / 测试同源）', () => {
    expect(LOAD_BUDGET_FACTOR_ENV).toBe('STRATIX_LOAD_BUDGET_FACTOR');
  });
});
