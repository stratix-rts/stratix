/**
 * 文件职责：**组合根接线缺省写域**的守卫（@since task_1797513034002_65）。
 *
 * 背景：2026-12-17 四案写范围冤杀（备忘录单 4 文件 / 通道病改道单 2 文件 / 装配接线单 1 文件）——
 *   worker 按架构自然发现组合根接线文件（渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、
 *   MCP 工具注册与端口类型），SPEC 写域没列 ⇒ G2 判 write_scope_violation ⇒ 首轮交付判死、
 *   编组任务连带 cancelled。本单把「接线常客」变成**派单时的合同缺省**。
 *
 * 本文件钉住四条：
 *   ① 派单面装配：落库的交付合同含缺省接线条目（接线常客不再因漏列而判死）；
 *   ② 幂等：显式清单已盖住某条 ⇒ 落库合同里它只出现一次（不重复追加）；
 *   ③ forbidden 压制优先：forbidden 盖住缺省条目 ⇒ 该条不进合同；
 *   ④ **不放松显式 forbidden 判死语义**：缺省只补白名单 —— 禁写文件照旧判越界，
 *      清单外的普通文件照旧判越界（失败码 `write_scope_violation` 词表逐字不变）。
 *
 * 夹具：真 core 运行时（createCoreRuntime）+ 真 core MCP host + 真 `stratix_task_assign` handler
 *   —— 装配发生在合同归一那一步，只有跑真 handler 才测得到「落库的合同长什么样」。
 *   门禁侧用 @stratix-rts/task-engine 的 `auditTaskWriteScope`（G2 写范围审计的真源，纯函数）。
 */

import { auditTaskWriteScope } from '@stratix-rts/task-engine';

import { emitCommand, resetBus } from '../../../core/bus';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../core/dispatch';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterView,
  type ProjectInstanceId,
  type UnitView,
} from '../../../core/types';
import { createCoreMcpHost } from '../../mcp/context';
import { taskAssignTool } from '../../mcp/tools/task';
import type { McpHost } from '../../mcp/types';

const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const CHARACTER_ID = 'ch_zhiyun';

function character(id: string, instanceId: ProjectInstanceId): CharacterView {
  return {
    id,
    name: '织云',
    persona: '织云的人设',
    level: 1,
    experience: 0,
    instanceId,
    roleId: null,
    agentKind: 'kimi',
  };
}

function unit(id: string, characterId: string, instanceId: ProjectInstanceId): UnitView {
  return { id, name: '织云', status: 'idle', missionId: null, power: 0, characterId, instanceId };
}

/** 装一份「装着某副本实体」的 store（与 MCP 派单夹具同款：角色 + 已检出通道）。 */
function storeWithCharacter(): CoreStore {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    activeInstanceId: SANDBOX,
    characters: [character(CHARACTER_ID, SANDBOX)],
    units: [unit('un_zhiyun', CHARACTER_ID, SANDBOX)],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
  }));
  return store;
}

describe('组合根接线缺省写域（task_1797513034002_65）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    resetBus();
    store = storeWithCharacter();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const host = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  const assign = async (args: Record<string, unknown>): Promise<readonly string[]> => {
    const result = await taskAssignTool.handler(
      {
        workspace: {},
        allowedPaths: ['src/app/services'],
        verificationCommands: ['npm test'],
        character: CHARACTER_ID,
        prompt: '接线常客缺省授权守卫',
        ...args,
      },
      host(),
    );
    const envelope = result.structuredContent as { data: { task_id: string } };
    const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
    return task?.workspace?.delivery?.allowedPaths ?? [];
  };

  it('① 派单面装配：落库的交付合同含组合根接线缺省条目（接线常客不再因漏列判死）', async () => {
    const allowedPaths = await assign({});

    expect(allowedPaths).toEqual(['src/app/services', ...DEFAULT_WIRING_SCOPE_PATHS]);
    // 缺省里点名的正是四案越界的那些接线文件。
    expect(allowedPaths).toContain('src/app/main/main-entry.ts');
    expect(allowedPaths).toContain('src/stratix-gateway/service/task-execution.ts');
    expect(allowedPaths).toContain('src/stratix-gateway/mcp/copilot.ts');
    expect(allowedPaths).toContain('src/stratix-gateway/mcp/types.ts');
  });

  it('② 幂等：显式清单已盖住某条缺省条目 ⇒ 落库合同里它只出现一次', async () => {
    const allowedPaths = await assign({ allowedPaths: ['src/app/main/main-entry.ts', 'src/app/services'] });

    expect(allowedPaths.filter((entry) => entry === 'src/app/main/main-entry.ts')).toHaveLength(1);
    expect(allowedPaths).toEqual([
      'src/app/main/main-entry.ts',
      'src/app/services',
      ...DEFAULT_WIRING_SCOPE_PATHS.filter((entry) => entry !== 'src/app/main/main-entry.ts'),
    ]);
  });

  it('③ forbidden 压制优先：forbidden 盖住缺省条目 ⇒ 该条不进合同（不制造自相矛盾的合同）', async () => {
    const allowedPaths = await assign({ forbiddenPaths: ['src/app/main'] });

    expect(allowedPaths).not.toContain('src/app/main/main-entry.ts');
    expect(allowedPaths).toContain('src/stratix-gateway/service/boot.ts');
  });

  it('④ 不放松显式 forbidden 判死语义：禁写的接线文件照旧判越界，失败码词表不变', async () => {
    const allowedPaths = await assign({ forbiddenPaths: ['src/app/main/main-entry.ts'] });

    // 合同面：被禁的那条既没被显式放行，也没被缺省补上。
    expect(allowedPaths).not.toContain('src/app/main/main-entry.ts');
    // 交付面（G2 写范围审计真源）：改了禁写文件 ⇒ 照旧越界。
    const audit = auditTaskWriteScope(['src/app/main/main-entry.ts'], {
      allowedPaths,
      forbiddenPaths: ['src/app/main/main-entry.ts'],
    });
    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual(['src/app/main/main-entry.ts']);
  });

  it('⑤ 缺省只补白名单：清单外的普通文件照旧判越界（判死语义不缩）', async () => {
    const allowedPaths = await assign({});

    const audit = auditTaskWriteScope(['src/foo.ts'], { allowedPaths, forbiddenPaths: [] });
    expect(audit.status).toBe('failed');
    expect(audit.violations).toEqual(['src/foo.ts']);

    // 组合根接线文件本身在合同内 ⇒ 改动照旧放行（缺省白名单与显式白名单同形）。
    const allowed = auditTaskWriteScope(['src/stratix-gateway/service/boot.ts'], {
      allowedPaths,
      forbiddenPaths: [],
    });
    expect(allowed.status).toBe('passed');
    expect(allowed.violations).toEqual([]);
  });
});
