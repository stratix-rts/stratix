/**
 * 守卫测试：**调度策略文件里的 app 自有段 `preheat.degradeAllowed`**
 *   （@since task_1797807603173_21 · mission_1797807517607_21）。
 *
 * ============ 钉住的（验收 §1）============
 *   ① **缺省 = 关**：文件里没有这一段 ⇒ 读出来是 false（⇒ 预热失败即拒派）；
 *   ② **这一段不进 core 的策略词表**：文件里带这一段，其余是合法策略 ⇒ 读得出来
 *      （core 的严格 unknown-key 校验不误伤）；
 *   ③ **落盘只在为 true 时写这一段**（缺省时落盘字节与 core 面逐字相同）；
 *   ④ **变更进审计**：这一段的增删照常进审计行的 diff（路径 `preheat.degradeAllowed`）；
 *   ⑤ **没点名这一段 ⇒ 沿用文件里已有的值**（这一段与 core 的策略面正交）；
 *   ⑥ **形状不合法 ⇒ 当坏策略拒收**（不是对象 / 未知键 / 取值不是布尔），
 *      且**不落盘**（不静默兜底）；
 *   ⑦ **对外形状逐字不变**：快照 / 落盘回执里**没有**这一段（这一段只由专用读口暴露）。
 *
 * 手法：真临时目录 + 真文件系统（落盘语义只有真文件系统验得出）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { defaultPolicy } from '../../../core/dispatch-policy';
import {
  DISPATCH_POLICY_AUDIT_FILE_NAME,
  DISPATCH_POLICY_FILE_NAME,
  DISPATCH_POLICY_PREHEAT_DEGRADE_KEY,
  DISPATCH_POLICY_PREHEAT_SECTION,
  DispatchPolicyError,
  createDispatchPolicyService,
  createPreheatDegradePolicyReader,
  readPreheatDegradeAllowed,
  setPreheatDegradeAllowed,
  type DispatchPolicyAuditEntry,
  type DispatchPolicyService,
  type DispatchPolicySetMeta,
} from '../dispatch-policy-service';

const AT = Date.UTC(2026, 11, 21, 2, 3, 4);
const META: DispatchPolicySetMeta = { actor: 'ui-copilot', reason: '预热失败也要派单' };

type Policy = Record<string, unknown>;

/** 一份合法的 core 策略面（两池，缩成最小形态）。 */
function corePolicy(): Policy {
  return {
    ...defaultPolicy(),
    pools: {
      local: { modelFamilies: ['qwen'], concurrency: 2 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
    },
    priority: { default: ['local', 'glm'], byKind: {} },
    balance: 'weighted',
    weights: { local: 3, glm: 1 },
  };
}

const temporaryDirectories: string[] = [];
let directory: string;
let policyPath: string;
let auditPath: string;
let warnings: string[];
let service: DispatchPolicyService;

function freshDirectory(): string {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-preheat-policy-'));
  temporaryDirectories.push(created);
  return created;
}

function readAudit(): DispatchPolicyAuditEntry[] {
  if (!fs.existsSync(auditPath)) return [];
  return fs
    .readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as DispatchPolicyAuditEntry);
}

/** 落盘文件里的原始 JSON。 */
function readPolicyFile(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
}

/** 把这一段拼进一份策略里（true / false）。 */
function withPreheat(value: boolean): Policy {
  return {
    ...corePolicy(),
    [DISPATCH_POLICY_PREHEAT_SECTION]: { [DISPATCH_POLICY_PREHEAT_DEGRADE_KEY]: value },
  };
}

beforeEach(() => {
  directory = freshDirectory();
  policyPath = path.join(directory, DISPATCH_POLICY_FILE_NAME);
  auditPath = path.join(directory, DISPATCH_POLICY_AUDIT_FILE_NAME);
  warnings = [];
  service = createDispatchPolicyService({
    dataDir: directory,
    now: () => AT,
    warn: (message) => {
      warnings.push(message);
    },
  });
});

afterEach(() => {
  temporaryDirectories.splice(0).forEach((created) => {
    fs.rmSync(created, { recursive: true, force: true });
  });
});

describe('调度策略：app 自有段 preheat.degradeAllowed（task_1797807603173_21）', () => {
  test('① 缺省（没有文件 / 文件里没有这一段）⇒ 读出来是关（false）', () => {
    // 没有文件 ⇒ 缺省策略 + 这一段关。
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(false);
    expect(service.get().source).toBe('default');

    // 文件里有合法策略、但没有这一段 ⇒ 仍然关。
    fs.writeFileSync(policyPath, `${JSON.stringify(corePolicy(), null, 2)}\n`, 'utf8');
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(false);
    expect(service.get().source).toBe('file');
  });

  test('② 这一段不进 core 的策略词表：文件里带这一段也能读出来（core 校验不误伤）', () => {
    fs.writeFileSync(policyPath, `${JSON.stringify(withPreheat(true), null, 2)}\n`, 'utf8');
    const snapshot = service.get();
    expect(snapshot.source).toBe('file');
    expect(warnings).toEqual([]);
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(true);
  });

  test('③ 落盘只在为 true 时写这一段；关掉时这一段从落盘里消失', () => {
    // 为 true ⇒ 落盘带这一段。
    service.set(withPreheat(true), META);
    expect(readPolicyFile()[DISPATCH_POLICY_PREHEAT_SECTION]).toEqual({
      [DISPATCH_POLICY_PREHEAT_DEGRADE_KEY]: true,
    });

    // 关掉（点名为 false）⇒ 这一段从落盘里消失（core 的策略面逐字不变）。
    service.set(withPreheat(false), META);
    expect(readPolicyFile()[DISPATCH_POLICY_PREHEAT_SECTION]).toBeUndefined();
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(false);
  });

  test('④ 变更进审计账本：diff 里有 preheat.degradeAllowed（added / removed）', () => {
    const outcome = service.set(withPreheat(true), META);
    expect(outcome.diff).toContainEqual({
      path: `${DISPATCH_POLICY_PREHEAT_SECTION}.${DISPATCH_POLICY_PREHEAT_DEGRADE_KEY}`,
      kind: 'added',
      after: true,
    });

    const audit = readAudit();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.diff).toContainEqual({
      path: `${DISPATCH_POLICY_PREHEAT_SECTION}.${DISPATCH_POLICY_PREHEAT_DEGRADE_KEY}`,
      kind: 'added',
      after: true,
    });

    // 再关掉 ⇒ 审计里多一行 removed。
    service.set(withPreheat(false), META);
    const audit2 = readAudit();
    expect(audit2).toHaveLength(2);
    expect(audit2[1]?.diff).toContainEqual({
      path: `${DISPATCH_POLICY_PREHEAT_SECTION}.${DISPATCH_POLICY_PREHEAT_DEGRADE_KEY}`,
      kind: 'removed',
      before: true,
    });
  });

  test('⑤ 没点名这一段 ⇒ 沿用文件里已有的值（不提它 ≠ 想把它关掉）', () => {
    service.set(withPreheat(true), META);
    // 第二次 set 只改 core 的策略面，没提这一段 ⇒ 这一段的生效值不变。
    service.set(corePolicy(), META);
    expect(readPolicyFile()[DISPATCH_POLICY_PREHEAT_SECTION]).toEqual({
      [DISPATCH_POLICY_PREHEAT_DEGRADE_KEY]: true,
    });
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(true);
  });

  test('⑥ 形状不合法 ⇒ 当坏策略拒收（invalid_policy），且不落盘', () => {
    const badInputs: Array<[string, unknown]> = [
      ['这一段不是对象', { ...corePolicy(), [DISPATCH_POLICY_PREHEAT_SECTION]: true }],
      ['这一段是数组', { ...corePolicy(), [DISPATCH_POLICY_PREHEAT_SECTION]: [] }],
      [
        '这一段有未知键',
        {
          ...corePolicy(),
          [DISPATCH_POLICY_PREHEAT_SECTION]: {
            [DISPATCH_POLICY_PREHEAT_DEGRADE_KEY]: true,
            乱写的键: 1,
          },
        },
      ],
      [
        '取值不是布尔',
        {
          ...corePolicy(),
          [DISPATCH_POLICY_PREHEAT_SECTION]: { [DISPATCH_POLICY_PREHEAT_DEGRADE_KEY]: '是' },
        },
      ],
    ];
    for (const [label, input] of badInputs) {
      expect(() => service.set(input, META)).toThrow(DispatchPolicyError);
      try {
        service.set(input, META);
      } catch (error) {
        expect((error as DispatchPolicyError).code).toBe('invalid_policy');
      }
      // 没落盘（文件压根没建起来）。
      expect(fs.existsSync(policyPath)).toBe(false);
      // 也没记账。
      expect(readAudit()).toHaveLength(0);
      expect(label.length).toBeGreaterThan(0);
    }
  });

  test('⑦ 对外形状逐字不变：快照 / 落盘回执里没有这一段（只由专用读口暴露）', () => {
    const outcome = service.set(withPreheat(true), META);
    // 快照的键集没多（core 策略面 + 来路 + 降级原因）。
    expect(Object.keys(service.get()).sort()).toEqual(['policy', 'problem', 'source']);
    // 落盘回执的键集也没多。
    expect(Object.keys(outcome).sort()).toEqual([
      'diff',
      'policy',
      'previous',
      'previousSource',
      'problem',
    ]);
  });

  test('⑧ 配置层读口：读盘 ⇒ 生效值；文件坏了 ⇒ false（fail closed）', () => {
    const reader = createPreheatDegradePolicyReader({ dataDir: directory });
    // 没有文件 ⇒ 关。
    expect(reader()).toBe(false);
    // 文件里放 true ⇒ 开。
    fs.writeFileSync(policyPath, `${JSON.stringify(withPreheat(true), null, 2)}\n`, 'utf8');
    expect(reader()).toBe(true);
    // 文件坏了 ⇒ 这一层当关处理（⇒ 预热失败即拒派，不放行）。
    fs.writeFileSync(policyPath, '{ 这不是 JSON', 'utf8');
    expect(reader()).toBe(false);
  });

  test('⑨ app 自有段的写口：开 / 关都只动这一段（core 的策略面逐字不动），且进审计', () => {
    // 先落一份合法策略面（模拟运维已经在用的配置）。
    service.set(corePolicy(), META);
    const coreBefore = readPolicyFile();
    delete coreBefore[DISPATCH_POLICY_PREHEAT_SECTION];

    // 打开这一段。
    setPreheatDegradeAllowed(
      { dataDir: directory, allowed: true },
      { actor: 'operator', reason: '预热失败也要派单' }
    );
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(true);
    // core 的策略面逐字不动（只多了 app 自有段）。
    const coreAfter = readPolicyFile();
    delete coreAfter[DISPATCH_POLICY_PREHEAT_SECTION];
    expect(coreAfter).toEqual(coreBefore);

    // 关掉 ⇒ 这一段从落盘里消失。
    setPreheatDegradeAllowed(
      { dataDir: directory, allowed: false },
      { actor: 'operator', reason: '恢复缺省（预热失败即拒派）' }
    );
    expect(readPreheatDegradeAllowed({ dataDir: directory })).toBe(false);
    expect(readPolicyFile()[DISPATCH_POLICY_PREHEAT_SECTION]).toBeUndefined();

    // 两次改动都进审计（改了不记账 = 改了没人查得到）。
    const audit = readAudit();
    expect(audit).toHaveLength(3);
    expect(audit[1]?.diff).toContainEqual({
      path: `${DISPATCH_POLICY_PREHEAT_SECTION}.${DISPATCH_POLICY_PREHEAT_DEGRADE_KEY}`,
      kind: 'added',
      after: true,
    });
    expect(audit[2]?.diff).toContainEqual({
      path: `${DISPATCH_POLICY_PREHEAT_SECTION}.${DISPATCH_POLICY_PREHEAT_DEGRADE_KEY}`,
      kind: 'removed',
      before: true,
    });
  });
});
