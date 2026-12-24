/**
 * 文件职责：**编组任务改指派名单**（`stratix_mission_update` 的 units 入参）——
 *   运营死因（上游限流 / 车道故障）重派换车道的正路（名单钉死了点名角色时改道一律不许）。
 *
 * 四组钉子：
 *   ① 改 units 后按新 units 派单**零 reroute_notice**（改名单真的换了车道，不是回执自说自话）；
 *   ② 非法 unit（不存在 / 非 unit id 形状 / 角色查不到）⇒ invalid_arguments 且**零副作用**；
 *   ③ 未改 units 而角色不匹配的派单维持 R1 新缺省（reject + occupants 明细）；
 *   ④ 两入口不许各说各话：改完名单后 `stratix_mission_confirm` 的回执 units 与改后名单逐字一致。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore + emitCommand，不打桩 core）——
 *   名单落地只经 core 的 mission.assign 命令，桩掉 core 就测不到「名单有没有真的换」。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真派任务 —— 派单只走 handler 夹具（隔离 store 里落一条任务行，不起任何真进程）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不用桩替身冒充 core —— 相位与名单都要真过一遍状态机。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, CharacterView, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { createMcpServer } from '../server';
import { taskAssignTool } from '../tools/task';
import type { McpHost, ToolCallResult } from '../types';

/** 旧车道（执矩）—— 上游限流死掉的那条。 */
const OLD_LANE = 'character_1753000000000_1';
const OLD_UNIT = 'unit_character_1753000000000_1';
/** 新车道（试墨）—— 重派要换过去的那条。 */
const NEW_LANE = 'character_1753000000000_2';
const NEW_UNIT = 'unit_character_1753000000000_2';
/** 局外人（既不在名单里、也不点名）—— 用来验「角色不匹配」的派单面。 */
const OUTSIDER = 'character_1753000000000_3';

const CHARACTERS: CharacterView[] = [
  { id: OLD_LANE, name: '执矩', persona: '你是执矩', level: 7, experience: 900, agentKind: 'claude-code' },
  { id: NEW_LANE, name: '试墨', persona: '你是试墨', level: 8, experience: 1000, agentKind: 'claude-code' },
  { id: OUTSIDER, name: '局外人', persona: '你是局外人', level: 5, experience: 100, agentKind: 'claude-code' },
];

const UNITS = [
  { id: OLD_UNIT, name: '执矩', status: 'idle' as const, missionId: null, power: 1, characterId: OLD_LANE, online: true },
  { id: NEW_UNIT, name: '试墨', status: 'idle' as const, missionId: null, power: 1, characterId: NEW_LANE, online: true },
  { id: 'unit_character_1753000000000_3', name: '局外人', status: 'idle' as const, missionId: null, power: 1, characterId: OUTSIDER, online: true },
];

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: CHARACTERS,
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/claude' },
    ],
    units: UNITS,
    missions: [],
    tasks: [],
    ...overrides,
  });
}

/** 一条挂在某角色名下的在办任务（用来把那条角色顶到在办上限）。 */
function taskOf(id: string, characterId: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId,
    prompt: `活儿 ${id}`,
    status,
    createdAt: 1,
    startedAt: status === 'running' ? 2 : null,
    endedAt: null,
    output: '',
    missionId: null,
    instanceId: 'wsp_sandbox',
  } as unknown as CharacterTask;
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: {
    mission_id?: string;
    phase?: string;
    units?: Array<{ id: string; name: string | null }>;
    updated?: Array<{
      id: string;
      phase: string;
      units?: Array<{ id: string; name: string | null }>;
    }>;
    updated_count?: number;
    confirmed?: boolean;
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
    readonly details?: Record<string, unknown>;
  };
}

describe('编组任务改指派名单（stratix_mission_update · units）', () => {
  let dataDir: string;
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-units-update-'));
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      dataDir,
      labelStore: createNodeLabelStore({ dataDir }),
    });

  /** 走完整协议路径（schema 门 + 信封）—— 错误码只看信封里的 error.code。 */
  async function call(
    host: McpHost,
    name: string,
    args: Record<string, unknown>
  ): Promise<Envelope> {
    const server = createMcpServer({ host });
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return (response as { result: ToolCallResult }).result.structuredContent as Envelope;
  }

  const create = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_create', args);
  const update = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_update', args);
  const confirm = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_confirm', args);

  /** 派单只走 handler 夹具（不起真进程；隔离 store 里落一条任务行）。 */
  async function assign(
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<{ readonly data?: Record<string, unknown> }> {
    return (await taskAssignTool.handler(
      {
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        ...args,
      },
      host
    )) as { readonly data?: Record<string, unknown> };
  }

  /** 旧车道满载（两条排队 = 在办深度上限 2）⇒ 点名它就进改道面。 */
  function saturateOldLane(): void {
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        taskOf('task_old_1', OLD_LANE, 'queued'),
        taskOf('task_old_2', OLD_LANE, 'queued'),
      ],
    }));
  }

  /** 建一条停在 pending 的编组任务（名单钉旧车道）。 */
  async function pendingMission(host: McpHost): Promise<string> {
    const created = await create(host, {
      title: '运营死因重派',
      units: [OLD_UNIT],
      auto_confirm: false,
    });
    expect(created.ok).toBe(true);
    return created.data!.mission_id!;
  }

  it('① 改 units 后按新 units 派单零 reroute_notice（名单真的换了车道）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);
    saturateOldLane();

    // 改名单：旧车道（满载）→ 新车道。
    const updated = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(updated.ok).toBe(true);
    expect(updated.data?.updated_count).toBe(1);
    expect(updated.data?.updated?.[0].units?.map((unit) => unit.id)).toEqual([NEW_UNIT]);
    // 名单的真相在 core 世界态（不是回执自说自话）。
    const roster = (store.getState().missions ?? []).find((item) => item.id === missionId)?.unitIds;
    expect(roster).toEqual([NEW_UNIT]);

    // 放行（pending → running）—— 确认口的名单与改后名单同一份（口径不漂移）。
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.data?.phase).toBe('running');
    expect(confirmed.data?.units?.map((unit) => unit.id)).toEqual([NEW_UNIT]);

    // 按新名单派单：落在点名的新车道上，**零 reroute_notice**。
    const result = await assign(host, {
      character: NEW_LANE,
      prompt: '换车道后的活儿',
      mission_id: missionId,
    });
    const data = result.data ?? {};
    expect(data.reroute_notice).toBeUndefined();
    expect(data.landed_character).toBeUndefined();
    const created = (store.getState().tasks ?? []).filter((task) => task.prompt === '换车道后的活儿');
    expect(created).toHaveLength(1);
    expect(created[0]?.characterId).toBe(NEW_LANE);
    expect(created[0]?.missionId).toBe(missionId);
  });

  it('① 补：名单钉死旧车道时点名旧车道一律不许改道（改名单之前的样子）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);
    saturateOldLane();
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);

    let blocked: McpToolError | null = null;
    try {
      await assign(host, {
        character: OLD_LANE,
        prompt: '钉死时的派单',
        mission_id: missionId,
        allow_reroute: true,
      });
    } catch (error) {
      blocked = error as McpToolError;
    }
    expect(blocked?.code).toBe('invalid_arguments');
    expect(blocked?.details?.reason).toBe('reroute_blocked_by_mission_units');
    // 零副作用：没建单。
    expect((store.getState().tasks ?? []).filter((task) => task.prompt === '钉死时的派单')).toHaveLength(0);
  });

  it('① 补：改完名单（旧车道出局）后，点名旧车道不再被 units 钉死（落到 R1 缺省那一档）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);
    saturateOldLane();

    // 改名单：旧车道 → 新车道（此时任务还在 pending，改得了）。
    const updated = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(updated.ok).toBe(true);
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);

    // 点名满载的旧车道：它已不在名单里 ⇒ 钉死判定不成立 ⇒ 走 R1 缺省（拒收 + 占用明细）。
    let thrown: McpToolError | null = null;
    try {
      await assign(host, {
        character: OLD_LANE,
        prompt: '出局车道的派单',
        mission_id: missionId,
      });
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('reroute_rejected');
    const occupants = (thrown?.details?.occupants ?? []) as ReadonlyArray<{ id: string }>;
    expect(occupants.map((item) => item.id)).toEqual(['task_old_1', 'task_old_2']);
  });

  it('② 非法 unit 拒收（不存在 / 非 unit id 形状 / 角色查不到），且零副作用', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);

    // 形状对但战场上没有这个单位 ⇒ 拒收（改名单**不静默剔除**）。
    const ghost = await update(host, {
      mission_id: missionId,
      units: ['unit_character_1753000000000_99'],
    });
    expect(ghost.ok).toBe(false);
    expect(ghost.error?.code).toBe('invalid_arguments');
    expect(ghost.error?.message).toContain('不存在');

    // 不像单位 id 的形状 ⇒ 拒收。
    const wrongShape = await update(host, { mission_id: missionId, units: ['试墨'] });
    expect(wrongShape.ok).toBe(false);
    expect(wrongShape.error?.code).toBe('invalid_arguments');
    expect(wrongShape.error?.message).toContain('不是战场单位 id');

    // 角色 id 在名册里查不到 ⇒ 拒收（并列出候选）。
    const unknownCharacter = await update(host, {
      mission_id: missionId,
      units: ['character_9999999999999_9'],
    });
    expect(unknownCharacter.ok).toBe(false);
    expect(unknownCharacter.error?.code).toBe('invalid_arguments');
    expect(unknownCharacter.error?.message).toContain('查不到');

    // 零副作用：三次拒收后名单一个字都没动。
    const roster = (store.getState().missions ?? []).find((item) => item.id === missionId)?.unitIds;
    expect(roster).toEqual([OLD_UNIT]);
  });

  it('③ 未改 units 而角色不匹配的派单维持 R1 新缺省（缺省拒收 + 占用明细）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);
    // 局外人满载（两条排队 = 在办深度上限 2）—— 名单里没有他 ⇒ 钉死判定不成立。
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        taskOf('task_out_1', OUTSIDER, 'queued'),
        taskOf('task_out_2', OUTSIDER, 'queued'),
      ],
    }));
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);

    let thrown: McpToolError | null = null;
    try {
      await assign(host, {
        character: OUTSIDER,
        prompt: '角色不匹配的派单',
        mission_id: missionId,
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    // R1 新缺省：缺省**拒收**（不静默改道），错误码沿用 invalid_arguments，机器码在 details.reason。
    expect(thrown).not.toBeNull();
    expect(thrown?.code).toBe('invalid_arguments');
    expect(thrown?.details?.reason).toBe('reroute_rejected');
    expect(thrown?.details?.requested_character).toBe(OUTSIDER);
    expect(thrown?.details?.landed_character).toBeNull();
    // 占用明细点名「谁占着」。
    const occupants = (thrown?.details?.occupants ?? []) as ReadonlyArray<{ id: string; status: string }>;
    expect(occupants.map((item) => item.id)).toEqual(['task_out_1', 'task_out_2']);
    expect(occupants.every((item) => item.status === 'queued')).toBe(true);
    // 零副作用：没建单。
    expect((store.getState().tasks ?? []).filter((task) => task.prompt === '角色不匹配的派单')).toHaveLength(0);
  });

  it('④ 两入口不许各说各话：改完名单后 confirm 的回执 units 与改后名单逐字一致', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);

    const updated = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(updated.ok).toBe(true);
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);

    // update 回执的名单 ≡ confirm 回执的名单（同一个形状、同一批人）。
    expect(confirmed.data?.units).toEqual(updated.data?.updated?.[0].units);
    expect(confirmed.data?.units?.map((unit) => unit.id)).toEqual([NEW_UNIT]);
    expect(confirmed.data?.units?.map((unit) => unit.name)).toEqual(['试墨']);

    // status 的读回面也读到同一份名单（工具描述里承诺「改完用 status 读回」）。
    const read = await call(host, 'stratix_mission_status', { mission_id: missionId });
    expect(read.ok).toBe(true);
    expect((read.data as unknown as { mission?: { units?: Array<{ id: string }> } })?.mission?.units?.map((unit) => unit.id)).toEqual([NEW_UNIT]);
  });

  it('名单已生效（running / confirmed）时改名单被拒（details.code=mission_units_locked），零副作用', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);
    const confirmed = await confirm(host, { mission_id: missionId });
    expect(confirmed.ok).toBe(true);

    const rejected = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('invalid_arguments');
    expect(rejected.error?.details?.code).toBe('mission_units_locked');
    // 零副作用：名单一个字都没动。
    const roster = (store.getState().missions ?? []).find((item) => item.id === missionId)?.unitIds;
    expect(roster).toEqual([OLD_UNIT]);
  });

  it('只改名单不碰账本（priority / labels / brief 的文件面一个字都不写）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);

    const updated = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(updated.ok).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'mission-metadata.json'))).toBe(false);
  });

  it('给 draft 补名单 ⇒ 从待指派草稿变成待确认（补上名单才有编组可确认）', async () => {
    const host = makeHost();
    // 建一条没有名单的草稿（auto_confirm=false + 不给 units）。
    const created = await create(host, { title: '待指派草稿', auto_confirm: false });
    expect(created.ok).toBe(true);
    const missionId = created.data!.mission_id!;
    expect(created.data?.phase).toBe('draft');

    const updated = await update(host, { mission_id: missionId, units: [NEW_UNIT] });
    expect(updated.ok).toBe(true);
    // 相位随名单从 draft 走到 pending（core 的指派口径）—— 回执回的是**改完之后**的相位。
    expect(updated.data?.updated?.[0].phase).toBe('pending');
    const mission = (store.getState().missions ?? []).find((item) => item.id === missionId);
    expect(mission?.phase).toBe('pending');
    expect(mission?.unitIds).toEqual([NEW_UNIT]);
  });

  it('清空名单（units: []）⇒ 退回待指派草稿（名单空了就没人能接单）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);

    const updated = await update(host, { mission_id: missionId, units: [] });
    expect(updated.ok).toBe(true);
    expect(updated.data?.updated?.[0].phase).toBe('draft');
    expect(updated.data?.updated?.[0].units).toEqual([]);
    const mission = (store.getState().missions ?? []).find((item) => item.id === missionId);
    expect(mission?.phase).toBe('draft');
    expect(mission?.unitIds).toEqual([]);
  });

  it('角色 id 也能传（唯一命中 ⇒ 映射成它的战场单位，回执留映射说明）', async () => {
    const host = makeHost();
    const missionId = await pendingMission(host);

    const updated = await update(host, { mission_id: missionId, units: [NEW_LANE] });
    expect(updated.ok).toBe(true);
    const roster = (store.getState().missions ?? []).find((item) => item.id === missionId)?.unitIds;
    expect(roster).toEqual([NEW_UNIT]);
    const mapped = (updated.data as unknown as { units_mapped?: Array<{ from: string; to: string }> })?.units_mapped;
    expect(mapped?.[0]).toMatchObject({ from: NEW_LANE, to: NEW_UNIT });
  });
});
