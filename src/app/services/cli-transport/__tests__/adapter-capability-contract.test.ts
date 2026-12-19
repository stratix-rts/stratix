/**
 * 单测：**Adapter 能力声明 ↔ 代码事实**的契约钉子
 *   （@since task_1797400632662_18，mission_1797400544189_18 R1）。
 *
 * 覆盖四块：
 *   1. **声明 ↔ 代码**：从 adapter 实例反推的等级必须与声明逐项相等
 *      （改码不改表红；改表不改码红）；
 *   2. **固定版本样例**：每家内置 adapter ≥1 份**真实版本样例**在仓内，
 *      样例里的版本号必须与声明里的 cliVersion 相符（版本漂移红）；
 *   3. **CLI 侧旗标面**：schema / resume 这类「CLI 侧事实」由真实 help 样例佐证
 *      —— 声明说有，样例里就得能搜到那个旗标；声明说没有，样例里就不该有；
 *   4. **文档口径对齐**：docs/AGENT-MATRIX.md 里每家的行锚还在（文档被改名/删行 ⇒ 红）。
 *
 * why 这些断言要有：能力声明是一张**会被读**的表；表与代码漂移时，
 *   读表的人（运维、看板、后续任务）会被误导 —— 而这种漂移在代码评审里极难看出来。
 */

import * as fs from 'fs';
import * as path from 'path';

import { AGENT_KINDS, type BuiltinAgentKind } from '../../../../core/types';
import { CLI_ADAPTER_FACTORIES } from '../adapters';
import {
  ADAPTER_CAPABILITY_DECLARATIONS,
  CAPABILITY_SESSION_PROBE,
  deriveAdapterCapabilityFacts,
  verifyAdapterCapabilityConsistency,
} from '../adapters/capability-registry';
import {
  ADAPTER_CANCEL_LEVELS,
  ADAPTER_RESUME_LEVELS,
  ADAPTER_SCHEMA_LEVELS,
  ADAPTER_STEER_LEVELS,
  ADAPTER_STREAMING_LEVELS,
  type AdapterCapabilityDeclaration,
} from '../adapters/capability';
import { createCustomAdapter } from '../adapters/custom';
import { createOpenclawAdapter } from '../adapters/openclaw';
import { describeCustomAdapterCapability } from '../adapters/custom';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const AGENT_MATRIX = path.join(REPO_ROOT, 'docs/AGENT-MATRIX.md');

/** 读一份仓内证据文件（不存在 ⇒ 断言处直接炸，信息比「返回空串」清楚）。 */
function readEvidence(relativePath: string): string {
  const absolute = path.join(REPO_ROOT, relativePath);
  if (!fs.existsSync(absolute)) {
    throw new Error(`证据文件不存在：${relativePath}`);
  }
  return fs.readFileSync(absolute, 'utf8');
}

/** 七家内置 adapter 的实例（用各 adapter 的缺省选项）。 */
const ADAPTERS = Object.fromEntries(
  AGENT_KINDS.map((kind) => [kind, CLI_ADAPTER_FACTORIES[kind]({})])
) as Record<BuiltinAgentKind, ReturnType<(typeof CLI_ADAPTER_FACTORIES)[BuiltinAgentKind]>>;

// ============================================================================
// 1. 声明 ↔ 代码
// ============================================================================

describe('能力声明 ↔ 代码事实', () => {
  test('roster 完整：AGENT_KINDS 七家一家不少，声明表逐家齐全', () => {
    expect(AGENT_KINDS).toHaveLength(7);
    expect(Object.keys(ADAPTER_CAPABILITY_DECLARATIONS).sort()).toEqual([...AGENT_KINDS].sort());
  });

  test('一致性自检通过：声明与代码反推的等级逐项相等', () => {
    const { ok, problems } = verifyAdapterCapabilityConsistency(ADAPTERS);
    expect(problems).toEqual([]);
    expect(ok).toBe(true);
  });

  test('等级词表固定（五个维度各自的合法值集合）', () => {
    expect(ADAPTER_STREAMING_LEVELS).toEqual(['line-events', 'whole-document', 'plain-text']);
    expect(ADAPTER_SCHEMA_LEVELS).toEqual(['wired', 'cli-supported-not-wired', 'unsupported']);
    expect(ADAPTER_RESUME_LEVELS).toEqual(['session-id-flag', 'server-persistent', 'none']);
    expect(ADAPTER_CANCEL_LEVELS).toEqual(['local-kill-plus-remote-stop', 'local-kill', 'none']);
    expect(ADAPTER_STEER_LEVELS).toEqual(['supported', 'none']);
  });

  test('每条声明的等级都在词表内、且带证据与口径', () => {
    for (const kind of AGENT_KINDS) {
      const declaration: AdapterCapabilityDeclaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
      expect(ADAPTER_STREAMING_LEVELS).toContain(declaration.streaming);
      expect(ADAPTER_SCHEMA_LEVELS).toContain(declaration.schema);
      expect(ADAPTER_RESUME_LEVELS).toContain(declaration.resume);
      expect(ADAPTER_CANCEL_LEVELS).toContain(declaration.cancel);
      expect(ADAPTER_STEER_LEVELS).toContain(declaration.steer);
      expect(declaration.evidence.length).toBeGreaterThan(0);
      expect(declaration.notes.length).toBeGreaterThan(0);
      expect(declaration.cliVersion.length).toBeGreaterThan(0);
    }
  });

  test('steer 声明「不支持」必须有代码为证（CliAdapter 契约里没有 steer 钩子）', () => {
    // 反推口径：steer='supported' 要求 adapter 实例上真有 steer 钩子。
    for (const kind of AGENT_KINDS) {
      const facts = deriveAdapterCapabilityFacts(ADAPTERS[kind]);
      expect(facts.steer).toBe('none');
      expect(ADAPTER_CAPABILITY_DECLARATIONS[kind].steer).toBe('none');
    }
  });

  test('openclaw 形态差异：网关形态能中止远端 run，--local / exec 形态没有远端可收', () => {
    // 网关形态（缺省）：有 buildStopArgs ⇒ 声明的 cancel 等级成立。
    expect(typeof ADAPTERS.openclaw.buildStopArgs).toBe('function');
    expect(ADAPTER_CAPABILITY_DECLARATIONS.openclaw.cancel).toBe('local-kill-plus-remote-stop');
    // --local 形态：没有远端 run ⇒ 没有中止钩子。
    const localAdapter = createOpenclawAdapter({ local: true });
    expect(localAdapter.buildStopArgs).toBeUndefined();
    // exec 形态：一轮一会话（argv 里没有任何会话旗标）⇒ 续接不了。
    const execAdapter = createOpenclawAdapter({ exec: true });
    const execArgs = execAdapter.buildArgs('probe', { sessionId: CAPABILITY_SESSION_PROBE });
    expect(execArgs).not.toContain(CAPABILITY_SESSION_PROBE);
  });

  test('schema「已接线」必须真有 schema 旗标进 argv（当前七家都不可能 wired）', () => {
    for (const kind of AGENT_KINDS) {
      const facts = deriveAdapterCapabilityFacts(ADAPTERS[kind]);
      if (ADAPTER_CAPABILITY_DECLARATIONS[kind].schema === 'wired') {
        expect(facts.schemaWired).toBe(true);
      }
    }
  });
});

// ============================================================================
// 2. 固定版本样例
// ============================================================================

describe('固定版本样例（每家 ≥1 份真实版本样例）', () => {
  test('每家内置 adapter 至少一份版本样例在仓内，且版本号与声明相符', () => {
    for (const kind of AGENT_KINDS) {
      const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
      const versionFixtures = declaration.evidence.filter((item) => /version/i.test(item));
      expect(versionFixtures.length).toBeGreaterThanOrEqual(1);
      // 至少一份样例里能读到声明的 cliVersion（本单采集的 --version 样例）。
      const matched = versionFixtures.some((item) => readEvidence(item).includes(declaration.cliVersion));
      expect({ kind, matched }).toEqual({ kind, matched: true });
    }
  });

  test('本单采集的版本样例：解析出的版本号与文件名/声明一致', () => {
    // 样例目录：默认是 task_1797400632662_18 那批；opencode 已升到 2.6.4 ⇒ 换成
    // task_1797632946535_6 采集的真机样例（旧的 2.5.1 样例**不删**，那是历史证据）。
    const FIXTURE_DIRS: Partial<Record<BuiltinAgentKind, string>> = {
      opencode: 'task-1797632946535_6',
    };
    const cases: readonly [BuiltinAgentKind, string, string][] = [
      ['claude-code', 'claude-code-2.1.348-version.txt', '2.1.348'],
      ['codex', 'codex-0.178.0-version.txt', '0.178.0'],
      ['opencode', 'opencode-2.6.4-version.txt', '2.6.4'],
      ['kimi', 'kimi-2.10.1-version.txt', '2.10.1'],
      ['openclaw', 'openclaw-2026.12.1-version.txt', '2026.12.1'],
      ['dsh', 'dsh-0.3.0-rc.2-version.txt', '0.3.0-rc.2'],
      ['minimax', 'mcode-0.8.3-version.txt', '0.8.3'],
    ];
    for (const [kind, file, version] of cases) {
      const dir = FIXTURE_DIRS[kind] ?? 'task-1797400632662_18';
      const text = readEvidence(
        `src/app/services/cli-transport/adapters/__fixtures__/${dir}/${file}`
      );
      expect(text.trim()).toContain(version);
      expect(ADAPTER_CAPABILITY_DECLARATIONS[kind].cliVersion).toBe(version);
    }
  });
});

// ============================================================================
// 3. CLI 侧旗标面（真实 help 样例佐证）
// ============================================================================

describe('CLI 侧旗标面与声明一致（改样例不改表 ⇒ 红）', () => {
  /** 在证据集合里搜一个旗标（只看本单采集的 help 样例 + 仓内既有样例）。 */
  const hasFlag = (declaration: AdapterCapabilityDeclaration, flag: string): boolean =>
    declaration.evidence.some((item) => {
      if (!/help\.txt$/.test(item)) return false;
      return readEvidence(item).includes(flag);
    });

  test('schema 等级与 help 样例里的 schema 旗标一致（有的说 supported-not-wired，没的说 unsupported）', () => {
    for (const kind of AGENT_KINDS) {
      const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
      const cliHasSchema = hasFlag(declaration, '--output-schema') || hasFlag(declaration, '--json-schema');
      if (declaration.schema === 'unsupported') {
        expect({ kind, cliHasSchema }).toEqual({ kind, cliHasSchema: false });
      } else {
        expect({ kind, cliHasSchema }).toEqual({ kind, cliHasSchema: true });
      }
    }
  });

  test('resume 等级与 help 样例里的恢复旗标一致（session-id-flag ⇒ 样例里能搜到该旗标）', () => {
    const expected: readonly [BuiltinAgentKind, string][] = [
      ['claude-code', '--resume'],
      ['codex', 'resume'],
      ['opencode', '--session'],
      ['kimi', '--session'],
      ['openclaw', '--session-id'],
      ['dsh', '--session-id'],
      ['minimax', '--session'],
    ];
    for (const [kind, flag] of expected) {
      const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
      expect(declaration.resume).toBe('session-id-flag');
      expect({ kind, found: hasFlag(declaration, flag) }).toEqual({ kind, found: true });
    }
  });

  test('streaming 等级与样例形态一致：jsonl 家族逐行、json 家族整篇', () => {
    // codex 的 --json 是「Print events to stdout as JSONL」（help 实读）。
    expect(readEvidence(
      'src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/codex-0.178.0-exec-help.txt'
    )).toMatch(/--json\s+Print events to stdout as JSONL/);
    // openclaw 的 --json 是整篇 JSON 文档（Output result as JSON）。
    expect(readEvidence(
      'src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/openclaw-2026.12.1-agent-help.txt'
    )).toMatch(/--json\s+Output result as JSON/);
    expect(ADAPTER_CAPABILITY_DECLARATIONS.openclaw.streaming).toBe('whole-document');
  });
});

// ============================================================================
// 4. 文档口径对齐
// ============================================================================

describe('文档口径对齐（docs/AGENT-MATRIX.md）', () => {
  const matrix = fs.readFileSync(AGENT_MATRIX, 'utf8');

  test('每家的文档行锚仍在文档里（文档改名/删行 ⇒ 红）', () => {
    for (const kind of AGENT_KINDS) {
      const anchor = ADAPTER_CAPABILITY_DECLARATIONS[kind].docAnchor;
      expect({ kind, found: matrix.includes(anchor) }).toEqual({ kind, found: true });
    }
  });

  test('文档里每家至少有一行提到它（不许只剩代码里的声明、文档没跟上）', () => {
    const rows = matrix.split('\n').filter((line) => line.trim().startsWith('|'));
    for (const kind of AGENT_KINDS) {
      const anchor = ADAPTER_CAPABILITY_DECLARATIONS[kind].docAnchor;
      const hit = rows.some((row) => row.includes(anchor));
      expect({ kind, hit }).toEqual({ kind, hit: true });
    }
  });
});

// ============================================================================
// 5. R2 补钉（task_1797401755288_30）
// ============================================================================

describe('R2 补钉：证据死链与自定义段口径', () => {
  test('全部声明的证据引用逐条存在（死链 ⇒ 红）', () => {
    for (const kind of AGENT_KINDS) {
      const declaration = ADAPTER_CAPABILITY_DECLARATIONS[kind];
      for (const item of declaration.evidence) {
        // 探针报告引用（reports/...#片段）取 # 前的文件部分校验；其余按完整路径校验。
        const filePath = item.includes('#') ? item.slice(0, item.indexOf('#')) : item;
        expect({ kind, evidence: item, exists: fs.existsSync(path.join(REPO_ROOT, filePath)) })
          .toEqual({ kind, evidence: item, exists: true });
      }
    }
  });

  test('resumeFlag 逐家钉到旗标字面量（与真实 help 样例里的恢复旗标一致）', () => {
    const expected: readonly [BuiltinAgentKind, string | null][] = [
      ['claude-code', '--resume'],
      ['codex', 'resume'],
      ['opencode', '--session'],
      ['kimi', '--session'],
      ['openclaw', '--session-id'],
      ['dsh', '--session-id'],
      ['minimax', '--session'],
    ];
    for (const [kind, flag] of expected) {
      expect(ADAPTER_CAPABILITY_DECLARATIONS[kind].resumeFlag).toBe(flag);
    }
  });

  test('自定义段能力口径：由 describeCustomAdapterCapability 从实现推导（整段收下 / 无会话 / 可本地取消）', () => {
    const spec = { id: 'probe-check', runCmdTemplate: 'echo {prompt}', outputParser: 'json' as const };
    const adapter = createCustomAdapter(spec);
    const capability = describeCustomAdapterCapability(adapter, spec);
    expect(capability.kind).toBe(adapter.kind);
    expect(capability.binary).toBe(adapter.binary);
    expect(capability.streaming).toBe('plain-text');
    expect(capability.schema).toBe('unsupported');
    expect(capability.resume).toBe('none');
    expect(capability.cancel).toBe('local-kill');
    expect(capability.steer).toBe('none');
    expect(capability.notes.length).toBeGreaterThan(0);
    // 反推交叉验证：buildArgs 忽略探针 sessionId ⇒ resume=none 是代码事实不是口头承诺。
    expect(adapter.buildArgs('probe', { sessionId: CAPABILITY_SESSION_PROBE })).not.toContain(
      CAPABILITY_SESSION_PROBE
    );
  });
});
