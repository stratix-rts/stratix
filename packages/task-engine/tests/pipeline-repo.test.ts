/**
 * 单测：流水线段仓归属与派发实例路由（mission_1798216997307_34 · 跨仓长链 R1）。
 *
 * 覆盖（brief.acceptance ② 的纯函数钉）：
 *   - 主仓段 → 默认沙盒实例（wsp_sandbox）；
 *   - world 段 → world 实例（wsp_world）；
 *   - 未声明 repo → 主仓缺省（向后兼容）；
 *   - 按仓解析承接人：目标仓实例上解析，不跨实例兜底；
 *   - 仓值 guard 与单站校验（非法值拒绝，reason 带可选值清单）。
 *
 * 驱动说明：纯函数零 IO，直调断言（与 pipeline.test.ts 同一面：import 不出现 bus/store）。
 */

import {
  DEFAULT_PIPELINE_REPO_ID,
  PIPELINE_REPO_IDS,
  PIPELINE_REPO_INSTANCE_MAP,
  WORLD_PIPELINE_REPO_ID,
  isPipelineRepoId,
  resolvePipelineRepo,
  resolvePipelineStepCharacterForRepo,
  resolvePipelineStepInstanceId,
  validatePipelineRepo,
} from '../src/pipeline';
import type { PipelineStepSpecLike } from '../src/pipeline';
import { DEFAULT_INSTANCE_ID, WORLD_INSTANCE_ID } from '../src/types';

// 角色夹具：同 kind（claude-code）各放一个在主仓与 world 实例上 —— 路由分歧一眼可见。
const mainCoder = {
  id: 'ch-main',
  name: '主仓实现者',
  persona: '',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
  instanceId: DEFAULT_INSTANCE_ID,
};
const worldCoder = {
  id: 'ch-world',
  name: 'world 实现者',
  persona: '',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
  instanceId: WORLD_INSTANCE_ID,
};
const legacyCoder = {
  // 未标注归属的老角色（instanceId 缺省）—— 主仓段要把它读作默认沙盒实例。
  id: 'ch-legacy',
  name: '老角色',
  persona: '',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};
const characters = [mainCoder, worldCoder, legacyCoder];

describe('resolvePipelineStepInstanceId（仓 → 派发实例路由单源）', () => {
  it('主仓段 → 默认沙盒实例（wsp_sandbox）', () => {
    expect(resolvePipelineStepInstanceId({ repo: 'stratix', promptTemplate: 'a' })).toBe(
      DEFAULT_INSTANCE_ID
    );
    expect(resolvePipelineStepInstanceId({ repo: 'stratix', promptTemplate: 'a' })).toBe('wsp_sandbox');
  });

  it('world 段 → world 实例（wsp_world）', () => {
    expect(resolvePipelineStepInstanceId({ repo: 'world', promptTemplate: 'a' })).toBe(
      WORLD_INSTANCE_ID
    );
    expect(resolvePipelineStepInstanceId({ repo: 'world', promptTemplate: 'a' })).toBe('wsp_world');
  });

  it('未声明 repo → 主仓缺省（向后兼容：既有规格零迁移）', () => {
    expect(resolvePipelineStepInstanceId({ promptTemplate: 'a' })).toBe(DEFAULT_INSTANCE_ID);
    expect(resolvePipelineStepInstanceId({ kind: 'dsh', promptTemplate: 'a' })).toBe(DEFAULT_INSTANCE_ID);
    expect(resolvePipelineStepInstanceId(null)).toBe(DEFAULT_INSTANCE_ID);
  });

  it('路由映射表只有词表内的键（映射 + 缺省 + 校验一处单源）', () => {
    expect(DEFAULT_PIPELINE_REPO_ID).toBe('stratix');
    expect(WORLD_PIPELINE_REPO_ID).toBe('world');
    expect(PIPELINE_REPO_IDS).toEqual(['stratix', 'world']);
    expect(PIPELINE_REPO_INSTANCE_MAP).toEqual({
      stratix: DEFAULT_INSTANCE_ID,
      world: WORLD_INSTANCE_ID,
    });
  });
});

describe('resolvePipelineRepo / isPipelineRepoId（词表 guard 与缺省裁决）', () => {
  it('合法词值原样返回，非法值缺省主仓（显式拒绝在校验面）', () => {
    expect(resolvePipelineRepo({ repo: 'world', promptTemplate: 'a' })).toBe('world');
    expect(resolvePipelineRepo({ repo: 'stratix', promptTemplate: 'a' })).toBe('stratix');
    expect(resolvePipelineRepo({ repo: 'wsp_world', promptTemplate: 'a' })).toBe('stratix'); // 兼容别名不是段词表值
    expect(resolvePipelineRepo({ repo: '', promptTemplate: 'a' })).toBe('stratix');
    expect(isPipelineRepoId('world')).toBe(true);
    expect(isPipelineRepoId('nope')).toBe(false);
  });
});

describe('validatePipelineRepo（单站仓校验，validatePipelineSpec 同族）', () => {
  it('未声明 / 空 = 主仓放行', () => {
    expect(validatePipelineRepo({ promptTemplate: 'a' }, 0)).toEqual({ ok: true });
    expect(validatePipelineRepo({ repo: '', promptTemplate: 'a' }, 0)).toEqual({ ok: true });
    expect(validatePipelineRepo({ repo: '  ', promptTemplate: 'a' }, 0)).toEqual({ ok: true });
  });

  it('词表内值放行；非法值被拒绝且 reason 带可选值清单', () => {
    expect(validatePipelineRepo({ repo: 'world', promptTemplate: 'a' }, 1)).toEqual({ ok: true });
    const rejected = validatePipelineRepo({ repo: 'main', promptTemplate: 'a' }, 1);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.reason).toContain('第 2 站');
      expect(rejected.reason).toContain('main');
      expect(rejected.reason).toContain('stratix / world');
    }
  });
});

describe('resolvePipelineStepCharacterForRepo（承接人按仓路由解析）', () => {
  const stepOf = (partial: Partial<PipelineStepSpecLike>): PipelineStepSpecLike => ({
    promptTemplate: 'a {{task}}',
    ...partial,
  });

  it('主仓段：解析落在主仓实例的角色（同 kind 不窜到 world 角色）', () => {
    const target = resolvePipelineStepCharacterForRepo(stepOf({ kind: 'claude-code', repo: 'stratix' }), characters);
    expect(target?.id).toBe('ch-main');
  });

  it('world 段：解析落在 world 实例的角色（同 kind 不窜到主仓角色）', () => {
    const target = resolvePipelineStepCharacterForRepo(stepOf({ kind: 'claude-code', repo: 'world' }), characters);
    expect(target?.id).toBe('ch-world');
  });

  it('未声明 repo：老口径逐字 —— 未标注归属的老角色可承接（主仓缺省）', () => {
    const target = resolvePipelineStepCharacterForRepo(stepOf({ kind: 'claude-code' }), [legacyCoder, worldCoder]);
    expect(target?.id).toBe('ch-legacy');
  });

  it('world 段 + 显式 characterId 指到主仓角色 ⇒ 不跨实例兜底（返回 null）', () => {
    const target = resolvePipelineStepCharacterForRepo(
      stepOf({ characterId: 'ch-main', repo: 'world' }),
      characters
    );
    expect(target).toBeNull();
  });

  it('world 段 + 显式 characterId 指到 world 角色 ⇒ 命中', () => {
    const target = resolvePipelineStepCharacterForRepo(
      stepOf({ characterId: 'ch-world', repo: 'world' }),
      characters
    );
    expect(target?.id).toBe('ch-world');
  });

  it('目标仓实例上没有候选 ⇒ null（编排器记 skipped，不缺流程）', () => {
    expect(resolvePipelineStepCharacterForRepo(stepOf({ kind: 'claude-code', repo: 'world' }), [legacyCoder])).toBeNull();
  });

  it('kind / characterId 都没给 ⇒ null（规格缺口，validatePipelineSpec 已拒）', () => {
    expect(resolvePipelineStepCharacterForRepo(stepOf({ repo: 'world' }), characters)).toBeNull();
  });
});
