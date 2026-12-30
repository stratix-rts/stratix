/**
 * 文件职责：`registerCharacterInInstance` 端口的**组合根透传**集成测试
 *   （@since task_1798585902517_1 · R2 返修：context.ts 白名单丢键）。
 *
 * 上轮为什么漏了（这份测试存在的理由）：
 *   上轮的 `src/app/__tests__/character-instance-registration.test.ts` **手工拼 host 对象字面量**，
 *   绕过了组合根的构造路径 ⇒ 组合根把口传进 options、而 `createCoreMcpHost` 的返回对象是
 *   **显式键清单**构造（options 里多出的键不会自动透传）这件事，测试根本没经过 ⇒ 真机上
 *   `host.registerCharacterInInstance` 是 undefined ⇒ `stratix_character_create` 带 instance_id
 *   如实报 internal_error「本进程没有『登记到指定副本』这条通道」。
 *
 * 本文件的纪律：
 *   1. **走真实构造路径** —— host 一律由 `createCoreMcpHost(...)` 造，构造形态与
 *      `src/stratix-gateway/index.ts`（组合根）逐字同款：端口进 options，宿主对象再展开一次；
 *   2. **缺省宿主行为逐字不变** —— 不传口 ⇒ host 上**没有**这个键（不是 undefined 值），
 *      缺省宿主那份 internal_error 的口径不变；
 *   3. 不打桩 core —— 本用例只走「登记到指定副本」这条窄口（不进世界态、不发命令），
 *      core 侧只有一份隔离 store 兜底。
 */

import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, WorldState } from '../../../core/types';
import type {
  ProjectCharacterRegistration,
  ProjectCharacterSpec,
} from '../../../app/services/project-role-materializer';
import type {
  ProjectRegistration,
  ProjectRegistryService,
} from '../../../app/services/project-registry';
import { createCoreMcpHost } from '../context';
import { characterCreateTool } from '../tools/character';

/** 已登记项目 id（与真机实证现场同一个：stratix_character_create {instance_id: "wsp_world"}）。 */
const REGISTERED_PROJECT_ID = 'wsp_world';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [],
    detectedAgents: [],
    units: [],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

/** 项目注册表测试桩（只提供「哪些副本已登记」这一条事实）。 */
function makeProjectRegistryStub(projectIds: readonly string[]): ProjectRegistryService {
  const rows: ProjectRegistration[] = projectIds.map((projectId) => ({
    projectId,
    name: projectId,
    checkoutPath: `/repos/${projectId}`,
    status: 'active',
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
  }));
  return {
    list: () => rows,
    get: (projectId: string) => rows.find((row) => row.projectId === projectId),
    register: () => ({ ok: false, code: 'invalid_arguments', error: '测试桩不受理登记' }),
    update: () => ({ ok: false, code: 'not_found', error: '测试桩不受理更新' }),
    archive: () => ({ ok: false, code: 'not_found', error: '测试桩不受理归档' }),
  };
}

/**
 * 组合根构造形态（与 `src/stratix-gateway/index.ts` 逐字同款）：
 *   端口进 `createCoreMcpHost(options)`，宿主对象再展开一次
 *   （组合根那边是 `{ ...createCoreMcpHost({...}), ... }` —— 展开只搬运**自有可枚举**属性，
 *   所以「口挂在返回对象的原型上」这种写法在这一步就会被丢掉 ⇒ 这里必须同样展开一次）。
 */
function makeHost(
  options: {
    readonly store: CoreStore;
    readonly projectRegistry: ProjectRegistryService;
    readonly registerCharacterInInstance?: (
      spec: ProjectCharacterSpec,
    ) => ProjectCharacterRegistration;
  },
): ReturnType<typeof createCoreMcpHost> {
  return {
    ...createCoreMcpHost({
      store: options.store,
      dispatch: () => undefined,
      projectRegistry: options.projectRegistry,
      ...(options.registerCharacterInInstance
        ? { registerCharacterInInstance: options.registerCharacterInInstance }
        : {}),
    }),
  };
}

describe('组合根透传：registerCharacterInInstance 端口（task_1798585902517_1 · R2）', () => {
  const store = makeStore();
  const projectRegistry = makeProjectRegistryStub([REGISTERED_PROJECT_ID]);

  it('① 传入端口 ⇒ host 上挂得到这个口（工具的 instance_id 分支有落点）', () => {
    const port = (): ProjectCharacterRegistration => ({
      ok: true,
      character: {
        id: 'char_probe',
        name: 'x',
        persona: '',
        level: 1,
        experience: 0,
      } satisfies CharacterView,
    });
    const host = makeHost({
      store,
      projectRegistry,
      registerCharacterInInstance: port,
    });

    expect(typeof host.registerCharacterInInstance).toBe('function');
  });

  it('② 不传端口 ⇒ 键**不存在**（缺省宿主行为逐字不变）', () => {
    const host = makeHost({ store, projectRegistry });

    expect('registerCharacterInInstance' in host).toBe(false);
  });

  it('③ 带端口的宿主 ⇒ 建档走端口（登记到指定副本，回执 ok）', async () => {
    const calls: ProjectCharacterSpec[] = [];
    const host = makeHost({
      store,
      projectRegistry,
      registerCharacterInInstance: (spec: ProjectCharacterSpec): ProjectCharacterRegistration => {
        calls.push(spec);
        const known = projectRegistry.list().some((row) => row.projectId === spec.instanceId);
        if (!known) {
          return {
            ok: false,
            code: 'not_found',
            error: `副本「${spec.instanceId}」不存在（既不是已注册项目，也不是既有实例）`,
          };
        }
        return {
          ok: true,
          character: {
            id: 'char_x',
            name: spec.name,
            persona: spec.persona ?? '',
            level: 1,
            experience: 0,
            agentKind: 'claude-code',
            skinId: spec.skinId ?? 'default',
          } satisfies CharacterView,
        };
      },
    });

    const result = await characterCreateTool.handler(
      { name: 'x', instance_id: REGISTERED_PROJECT_ID },
      host,
    );
    const envelope = result.structuredContent as {
      readonly ok: boolean;
      readonly data?: {
        readonly character_id: string;
        readonly unit_id: string | null;
        readonly instance_id: string;
        readonly character: { readonly id: string; readonly name: string };
      };
      readonly error?: { readonly code: string; readonly message: string };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data?.character_id).toBe('char_x');
    expect(envelope.data?.instance_id).toBe(REGISTERED_PROJECT_ID);
    // 登记到副本的角色**不上场** ⇒ unit_id 如实为 null（不编造战场单位）。
    expect(envelope.data?.unit_id).toBeNull();
    // 登记确实走了端口（而不是工具层自己造的结果）。
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      instanceId: REGISTERED_PROJECT_ID,
      name: 'x',
      agentKind: 'claude-code',
      skinId: 'default',
    });
  });

  it('④ 缺省宿主带 instance_id ⇒ 如实报 internal_error（端口缺位不装作成功）', async () => {
    const host = makeHost({ store, projectRegistry });

    // handler 是**同步抛**（不是 rejected promise）⇒ 用 async 包一层，把抛错转成 rejection。
    await expect(
      (async (): Promise<unknown> =>
        characterCreateTool.handler({ name: 'x', instance_id: REGISTERED_PROJECT_ID }, host))(),
    ).rejects.toThrow('本进程没有「登记到指定副本」这条通道');
  });
});
