/**
 * 文件职责：合同外路径的**显式判定**纯函数单测（core/dispatch/delivery-contract.ts）。
 *
 * 钉住 mission_1798204962797_43 R1 的四条口径：
 *   ① 合同外路径显式判越界（对照案例 task_1798201245503_33 的 `scripts/tests/…` 形态）；
 *   ② 合同外路径显式放行留痕（缺省接线白名单 / import 贯通面派生，带放行理由）；
 *   ③ 合同内路径零变化（不产判定、不改形状）；
 *   ④ 禁写面（forbidden）另有归属 ⇒ 不产判定（既有 violations 判死面已给结论）。
 *
 * 纯函数测试（零 IO、不起 store、不碰总线）。
 */

import { decideTaskDeliveryScope } from '../dispatch/delivery-contract';

describe('合同外路径的显式判定（core/dispatch/delivery-contract.ts）', () => {
  it('① 合同外路径（既不在 allowed 也不在 forbidden）⇒ 显式判越界，带理由', () => {
    const decisions = decideTaskDeliveryScope({
      paths: ['scripts/tests/test_stratix_dispatch_negative_prohibition.py'],
      allowedPaths: ['src/stratix-gateway/mcp/tools/contract-consistency.ts'],
      forbiddenPaths: ['package.json', 'vendor', 'src/core'],
    });
    expect(decisions).toEqual([
      {
        path: 'scripts/tests/test_stratix_dispatch_negative_prohibition.py',
        verdict: 'rejected',
        basis: 'out_of_contract',
        reason: expect.stringContaining('合同外路径'),
      },
    ]);
  });

  it('② 命中组合根接线缺省白名单 ⇒ 显式放行留痕（此前是「无声混过」的那一格）', () => {
    // 复刻 task_1798201285815_37 的生效合同形态：派单面把缺省白名单自动并进 allowedPaths。
    const decisions = decideTaskDeliveryScope({
      paths: ['src/stratix-gateway/service/task-execution.ts'],
      allowedPaths: [
        'src/stratix-gateway/agent/AgentOrchestrationService.ts',
        'src/stratix-gateway/service/task-execution.ts',
      ],
      forbiddenPaths: ['package.json'],
    });
    expect(decisions).toEqual([
      {
        path: 'src/stratix-gateway/service/task-execution.ts',
        verdict: 'allowed',
        basis: 'default_wiring_scope',
        reason: expect.stringContaining('组合根接线缺省白名单'),
      },
    ]);
  });

  it('②-b import 贯通面派生覆盖 ⇒ 显式放行留痕，理由里带派生依据', () => {
    const decisions = decideTaskDeliveryScope({
      paths: ['src/app/services/derived-target.ts'],
      allowedPaths: ['src/app/services/seed.ts'],
      forbiddenPaths: [],
      derivedEntries: [
        {
          path: 'src/app/services/derived-target.ts',
          importedBy: 'src/app/services/seed.ts',
          specifier: './derived-target',
        },
      ],
    });
    expect(decisions).toEqual([
      {
        path: 'src/app/services/derived-target.ts',
        verdict: 'allowed',
        basis: 'derived_scope',
        reason: expect.stringContaining('src/app/services/seed.ts 引出'),
      },
    ]);
    expect(decisions[0]?.reason).toContain('./derived-target');
  });

  it('③ 合同内路径零变化：不产判定（合同本体目录前缀覆盖 ⇒ 整目录零判定）', () => {
    expect(decideTaskDeliveryScope({
      paths: ['src/app/services/task-delivery-node.ts'],
      allowedPaths: ['src/app/services'],
      forbiddenPaths: [],
    })).toEqual([]);
    // 路径段前缀口径：`src/application` 盖不住 `src/app/...`（兄弟目录不误伤）。
    expect(decideTaskDeliveryScope({
      paths: ['src/app/services/task-delivery-node.ts'],
      allowedPaths: ['src/application'],
      forbiddenPaths: [],
    }).map((decision) => decision.verdict)).toEqual(['rejected']);
  });

  it('④ 禁写面（forbidden）另有归属 ⇒ 不产判定（既有 violations 判死面已给结论）', () => {
    expect(decideTaskDeliveryScope({
      paths: ['src/core/types.ts', 'vendor/lib/x.js'],
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/core', 'vendor'],
    })).toEqual([]);
  });

  it('⑤ 既有单列口径（未跟踪腿 / 受保护路径升档）⇒ 判违例但留痕不判死', () => {
    expect(decideTaskDeliveryScope({
      paths: ['handoff-only.md'],
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      toleratedPaths: ['handoff-only.md'],
    })).toEqual([
      {
        path: 'handoff-only.md',
        verdict: 'recorded',
        basis: 'out_of_contract',
        reason: expect.stringContaining('单列留痕'),
      },
    ]);
  });

  it('⑥ 判定结果按路径升序、去重（同一路径只判一次）', () => {
    const decisions = decideTaskDeliveryScope({
      paths: ['b/outside.ts', 'a/outside.ts', 'b/outside.ts'],
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
    });
    expect(decisions.map((decision) => decision.path)).toEqual(['a/outside.ts', 'b/outside.ts']);
  });

  it('⑦ 合同条目写成 `dir/**` 与写成 `dir` 同效（合同归一同一把尺）', () => {
    expect(decideTaskDeliveryScope({
      paths: ['src/app/services/x.ts'],
      allowedPaths: ['src/app/**'],
      forbiddenPaths: [],
    })).toEqual([]);
  });
});
