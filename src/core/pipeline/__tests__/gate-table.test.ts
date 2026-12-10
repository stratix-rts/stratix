/** SAC C07：门禁表的缺省表、校验、按 kind 取表、保护路径命中与风险升档。 */

import {
  CODE_LIGHT_GATES,
  DEFAULT_GATE_TIMEOUT_MS,
  DEFAULT_GATE_TABLE,
  DEFAULT_PROTECTED_PATHS,
  MAX_GATE_TIMEOUT_MS,
  defaultGateTableConfig,
  findProtectedPathHits,
  gatesForKind,
  gatesFromDeliveryContract,
  maxTaskRisk,
  raiseRiskToHigh,
  validateGateTableConfig,
} from '../gate-table';

describe('门禁表缺省值', () => {
  it('缺省表有三个 kind，code-light 是五条必过门禁（typecheck×3 + eslint + 定向 jest）', () => {
    expect(Object.keys(DEFAULT_GATE_TABLE).sort()).toStrictEqual(['code-full', 'code-light', 'docs-only']);
    expect(DEFAULT_GATE_TABLE['code-light']).toHaveLength(5);
    expect(CODE_LIGHT_GATES.map((gate) => gate.name)).toStrictEqual([
      'typecheck',
      'typecheck:app',
      'typecheck:tests',
      'eslint-changed',
      'jest-arch',
    ]);
    expect(DEFAULT_GATE_TABLE['code-light'].every((gate) => gate.required)).toBe(true);
  });

  it('eslint 门禁不把文件名拼进命令行：清单经环境变量指向的文件 + xargs -0 进 argv（防注入边界）', () => {
    const eslint = DEFAULT_GATE_TABLE['code-light'].find((gate) => gate.name === 'eslint-changed');
    expect(eslint?.command).toContain('SAC_CHANGED_FILES_FILE');
    expect(eslint?.command).toContain('xargs -0');
    // 命令里每一处对改动清单的引用都必须是「环境变量指向的清单文件」这一种形态，
    // 不允许出现文件名被 shell 展开 / 命令替换拼进命令行的写法（$SAC_CHANGED_FILES、$(SAC_CHANGED_FILES)）。
    const references = eslint?.command.match(/SAC_CHANGED_FILES\w*/g) ?? [];
    expect(references.length).toBeGreaterThan(0);
    expect(references.every((ref) => ref === 'SAC_CHANGED_FILES_FILE')).toBe(true);
  });

  it('code-full 只比 code-light 多一条全量 jest；docs-only 是行尾空白与链接检查', () => {
    expect(DEFAULT_GATE_TABLE['code-full']).toHaveLength(CODE_LIGHT_GATES.length + 1);
    expect(DEFAULT_GATE_TABLE['code-full'].at(-1)?.name).toBe('jest-full');
    expect(DEFAULT_GATE_TABLE['docs-only'].map((gate) => gate.name)).toStrictEqual([
      'diff-whitespace',
      'md-links',
    ]);
    expect(DEFAULT_GATE_TABLE['docs-only'][0].command).toContain('git diff --check');
  });

  it('缺省超时 600000、超时上限 30 分钟；缺省保护路径非空', () => {
    expect(DEFAULT_GATE_TIMEOUT_MS).toBe(600_000);
    expect(MAX_GATE_TIMEOUT_MS).toBe(30 * 60_000);
    expect(DEFAULT_PROTECTED_PATHS.length).toBeGreaterThan(0);
  });

  it('缺省配置能过自己的校验（knownKinds 不给 = 只查形状）', () => {
    const verdict = validateGateTableConfig(defaultGateTableConfig());
    expect(verdict.ok).toBe(true);
  });
});

describe('validateGateTableConfig', () => {
  it('合法配置被规范化：命令去首尾空白、保护路径归一化并去重排序', () => {
    const verdict = validateGateTableConfig({
      gates: {
        'code-light': [{ name: ' lint ', command: '  npx eslint .  ', required: true, weight: 0.5 }],
      },
      protectedPaths: ['docs/rubric/', 'package-lock.json', 'docs/rubric'],
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.config.gates['code-light']).toStrictEqual([
      { name: 'lint', command: 'npx eslint .', required: true, weight: 0.5 },
    ]);
    expect(verdict.config.protectedPaths).toStrictEqual(['docs/rubric', 'package-lock.json']);
  });

  it('gates 与 protectedPaths 都缺省 ⇒ 空表 + 缺省保护路径', () => {
    const verdict = validateGateTableConfig({});
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.config.gates).toStrictEqual({});
    expect(verdict.config.protectedPaths).toStrictEqual(DEFAULT_PROTECTED_PATHS);
  });

  it('命令为空 / required 不是布尔 / weight 越界 / timeout 越界都判废', () => {
    const cases: unknown[] = [
      { gates: { k: [{ name: 'a', command: '   ', required: true }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: 'yes' }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: true, weight: 1.5 }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: true, weight: -0.1 }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: true, timeoutMs: 0 }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: true, timeoutMs: MAX_GATE_TIMEOUT_MS + 1 }] } },
      { gates: { k: [{ name: '', command: 'true', required: true }] } },
      { gates: { k: [{ name: 'a', command: 'true', required: true }, { name: 'a', command: 'true', required: false }] } },
      { gates: 'code-light' },
      { protectedPaths: 'package-lock.json' },
      { protectedPaths: ['/absolute/path'] },
      { protectedPaths: ['..'] },
      { protectedPaths: ['a/../b'] },
      { protectedPaths: ['.git'] },
      '不是对象',
      null,
    ];
    for (const input of cases) {
      const verdict = validateGateTableConfig(input);
      expect(verdict.ok).toBe(false);
    }
  });

  it('knownKinds 注入后：表里出现词表外的 kind 整份判废；词表内的放行', () => {
    const bad = validateGateTableConfig(
      { gates: { 'code-light': [{ name: 'a', command: 'true', required: true }] } },
      { knownKinds: ['bugfix', 'docs'] },
    );
    expect(bad.ok).toBe(false);
    const good = validateGateTableConfig(
      { gates: { docs: [{ name: 'a', command: 'true', required: true }] } },
      { knownKinds: ['bugfix', 'docs'] },
    );
    expect(good.ok).toBe(true);
  });
});

describe('gatesForKind / gatesFromDeliveryContract', () => {
  const config = defaultGateTableConfig();

  it('有表的 kind 回表；没有的回 null（落 delivery 验证命令）', () => {
    expect(gatesForKind(config, 'code-light')).toBe(CODE_LIGHT_GATES);
    expect(gatesForKind(config, 'bugfix')).toBeNull();
    expect(gatesForKind(config, null)).toBeNull();
    expect(gatesForKind(config, '')).toBeNull();
  });

  it('delivery 验证命令全部变成 required 门禁，名字按序编号', () => {
    const gates = gatesFromDeliveryContract({
      allowedPaths: ['src'],
      forbiddenPaths: [],
      verificationCommands: ['npm test', 'npm run lint'],
    });
    expect(gates).toStrictEqual([
      { name: 'verification:1', command: 'npm test', required: true },
      { name: 'verification:2', command: 'npm run lint', required: true },
    ]);
  });
});

describe('保护路径命中与风险升档', () => {
  const paths = ['.github', 'package-lock.json', 'docs/rubric'];

  it('前缀命中（全等或子路径）；不相关的不算', () => {
    expect(findProtectedPathHits(['.github/workflows/ci.yml', 'src/a.ts'], paths)).toStrictEqual([
      '.github/workflows/ci.yml',
    ]);
    expect(findProtectedPathHits(['package-lock.json'], paths)).toStrictEqual(['package-lock.json']);
    expect(findProtectedPathHits(['githubish/x', 'docs/rubric-extra/y'], paths)).toStrictEqual([]);
    expect(findProtectedPathHits([], paths)).toStrictEqual([]);
  });

  it('多个命中去重排序', () => {
    expect(
      findProtectedPathHits(['docs/rubric/SOLO_OBE_RUBRIC.md', '.github/workflows/a.yml'], paths),
    ).toStrictEqual(['.github/workflows/a.yml', 'docs/rubric/SOLO_OBE_RUBRIC.md']);
  });

  it('风险升档：碰了保护路径至少 high；已是 critical 不降；未给按 low 起', () => {
    expect(raiseRiskToHigh(undefined)).toBe('high');
    expect(raiseRiskToHigh('low')).toBe('high');
    expect(raiseRiskToHigh('medium')).toBe('high');
    expect(raiseRiskToHigh('high')).toBe('high');
    expect(raiseRiskToHigh('critical')).toBe('critical');
    expect(maxTaskRisk('low', 'critical')).toBe('critical');
    expect(maxTaskRisk('medium', 'high')).toBe('high');
  });
});
