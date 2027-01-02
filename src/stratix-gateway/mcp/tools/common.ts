/**
 * 文件职责：工具层共用的**角色守门**与在线位判定 —— 派单（task_assign）与对话（chat_send）
 *   走的是同一份判定口径，抄两份必然漂移，所以收在这里。
 * 输入：WorldState 快照 + 角色 id + 本次动作的意图。
 * 输出：守门通过的角色摘要；不通过则抛 McpToolError（守门错误码）。
 * 禁止事项：
 *   1. 在这里判"能不能做"之外的业务（相位、容量那些归各工具自己判）；
 *   2. 改判定口径 —— 本文件照抄 app 层 guardTaskCharacter 的四条（角色在档 / 绑了 agent /
 *      CLI 已检出 / 不离线），**不改变 app 层出队时的裁决权**（app 侧仍会再守一次）；
 *   3. 把守门失败写成静默回落 —— 守门失败必须让调用方看见错误码，不许悄悄换个角色。
 */

import { scopeOf } from '../../../core/project/entity-scope';
import type { CharacterView, ProjectInstanceId, WorldState } from '../../../core/types';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { optionalString } from '../args';
import { McpToolError } from '../envelope';
import type { McpErrorCode, McpHost } from '../types';

/**
 * **驾驶面读数**（@since task_1797315546311_14 · 路线 B）：按副本读世界态，缺省默认沙盒。
 *
 * why 缺省是 `wsp_sandbox`：MCP 驾驶面不持有「当前项目」视图态（docs/COMMAND-PARITY.md 的
 *   project.enter / project.exit 裁决：UI_ONLY —— 各工具显式传 instance）。owner 拍板路线 B：
 *   界面切副本 / 退大厅**不再影响**驾驶面读数；缺省读哪本副本由工具层说了算 —— 默认沙盒。
 *
 * why 有回落：宿主没接按副本取数的通路（夹具 / stdio 等）⇒ 回落 `getWorldState()`，
 *   行为逐字不变（既有单测不因本轮改动而变形）。
 *
 * 写后回读（命令下发后核对落地）**不走这里**：写落在 store 当前装的那本副本里，
 * 回读必须读同一处（详见各调用点的注释与报告的考据清单）。
 */
export function readWorldState(
  host: McpHost,
  instanceId: ProjectInstanceId = DEFAULT_INSTANCE_ID
): WorldState {
  return host.getWorldStateForInstance?.(instanceId) ?? host.getWorldState();
}

/**
 * **读面**的副本解析（@since task_1798717413810_4 · R3）—— 读哪本副本由它说了算。
 *
 * why 缺省是沙盒、**不是**界面当前所在的副本：MCP 驾驶面不持有界面视图态
 *   （docs/COMMAND-PARITY.md 的 project.enter / project.exit 裁决 = UI_ONLY）——
 *   读面若跟着界面走，界面一切副本 / 一退大厅，整份世界态就被换空：
 *   2026-12-31 真机事故（exit 到大厅后 `stratix_mission_ready` 从 7 条 pending 变 0，
 *   再 `project.enter` 回来同一 7 条立即恢复 ⇒ 持久事实没丢，是**读面绕过了按副本镜像**）。
 *   显式传 `instance_id` 才读别的副本 —— 与 `stratix_registry` / `stratix_world_snapshot` 同一口径。
 *
 * why 走 scopeOf 归一：缺省 / 空串 ⇒ 默认沙盒（core/project/entity-scope.ts 的 COALESCE 口径，
 *   三层同源，不在这里另写一份）。
 *
 * **写面不走这里**：写落在活 store 当前装的那本副本上，落点回读必须读同一处
 *   （写面自己的解析口径见各写工具；两处刻意分开，别合并）。
 */
export function readScopeInstanceId(args: Readonly<Record<string, unknown>>): ProjectInstanceId {
  return scopeOf(optionalString(args, 'instance_id') ?? DEFAULT_INSTANCE_ID);
}

/** 写面显式副本：缺省返回 null，由调用方保留各自的活跃副本旧语义。 */
export function requestedWriteInstanceId(
  args: Readonly<Record<string, unknown>>
): ProjectInstanceId | null {
  const given = args.instance_id !== undefined && args.instance_id !== null;
  const requested = optionalString(args, 'instance_id');
  if (given && requested === undefined) {
    throw new McpToolError('invalid_arguments', 'instance_id 不能是空字符串');
  }
  return requested === undefined ? null : scopeOf(requested);
}

/** 给 authorizeDriver 的目标副本适配器；只替换鉴权读取的上下文，不改 live store。 */
export function instanceDriverAuthorizationHost(host: McpHost, instanceId: ProjectInstanceId): McpHost {
  const state = readWorldState(host, instanceId);
  return {
    ...host,
    getWorldState: () => ({ ...state, activeInstanceId: instanceId }),
  };
}

/**
 * **角色归属副本的解析**（@since task_1797315546311_14 · 路线 B）—— 守门 / 回执读**哪本副本**由它说了算。
 *
 * why 要解析而不是一律读缺省沙盒：守门问的是「**这个角色**能不能干活」，不是「驾驶面名册里有什么」——
 *   一律读沙盒会把「角色在别的副本、界面正好停在那本副本」这种**本来能用**的派单误判成
 *   unknown_character（既有事实：src/app/__tests__/task-driver.test.ts 的 driver 口径就是
 *   「角色在活 store 里 ⇒ 按它归属的副本判 driver」）。所以口径是**先认活 store，再认驾驶面**：
 *   ① 活 store 里有 ⇒ 它就在活 store 现在装的那本副本里（读数逐字不变，零漂移）；
 *   ② 活 store 里没有（界面切副本 / 退大厅把它**整份换**出去了 —— 2026-12-07 事故正面）
 *      ⇒ 驾驶面那份（缺省沙盒）—— 这正是本轮修复要恢复的那条路；
 *   ③ 还没有 ⇒ 在档角色回查（host.findCharacterRecord）—— 在档但没进世界态的那档；
 *   ④ 都没有 ⇒ 缺省沙盒（守门自己会报 unknown_character —— 这里**不编造**归属）。
 *
 * why 用 scopeOf 归一：缺省 / null ⇒ 默认沙盒（core/project/entity-scope.ts 的 COALESCE 口径，
 *   三层同源，不在这里另写一份）。
 */
export function resolveCharacterInstance(host: McpHost, characterId: string): ProjectInstanceId {
  return resolveCharacterInstanceOrNull(host, characterId) ?? DEFAULT_INSTANCE_ID;
}

/**
 * 同上，但**分得清「查到了」与「查不到」**（@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * why 要这一档：写路径参数化要问「这个角色到底归属哪本副本」——
 *   查不到角色时**不能**拿「缺省沙盒」当归属去比（「角色不存在」与「角色在沙盒」是两件事，
 *   混起来会把 unknown_character 误报成 character_instance_mismatch）。查不到就回 null，
 *   由守门自己报「未找到角色」。
 */
export function resolveCharacterInstanceOrNull(
  host: McpHost,
  characterId: string
): ProjectInstanceId | null {
  const live = host.getWorldState();
  const inLive = live.characters.find((item) => item.id === characterId);
  if (inLive) return scopeOf(inLive.instanceId ?? live.activeInstanceId);
  const driving = readWorldState(host);
  const inDriving = driving.characters.find((item) => item.id === characterId);
  if (inDriving) return scopeOf(inDriving.instanceId);
  const record = host.findCharacterRecord?.(characterId);
  if (record) return scopeOf(record.instanceId);
  return null;
}

/**
 * 守门 / 回执要读的那份世界态 —— **角色归属副本**的读数（解析口径见 resolveCharacterInstance）。
 *
 * why 不是缺省沙盒一刀切：见上函数的 ①②③④。沙盒只是**缺省**（角色在驾驶面那份里时的归属），
 *   不是**唯一**可读的副本。
 */
export function readCharacterWorldState(host: McpHost, characterId: string): WorldState {
  return readWorldState(host, resolveCharacterInstance(host, characterId));
}

/** 守门通过后的角色摘要（只带工具回执要用的字段，不带人设全文）。 */
export interface GuardedCharacter {
  readonly id: string;
  readonly name: string;
  readonly agentKind: string | null;
}

/** 本次动作的意图 —— 只影响提示文案，不影响判定本身。 */
export type GuardIntent = 'assign' | 'chat';

/** 意图 → 下一步提示的措辞（"派单" / "对话"）。 */
const INTENT_HINTS: Readonly<Record<GuardIntent, { readonly offline: string; readonly unbound: string }>> =
  {
    assign: {
      offline: '等 CLI 恢复在线后重新派单，或换一位在线角色',
      unbound: '先在角色档案里绑定 agent，再派单',
    },
    chat: {
      offline: '等 CLI 恢复在线后重发，或换一位在线角色',
      unbound: '先在角色档案里绑定 agent，再对话',
    },
  };

/**
 * 错误码 `character_not_in_active_instance`（@since mission_1796650494948_11 R2；R3 task_1796762516479_22 登记进错误码目录）：
 * 角色**在档**，但不在当前活跃副本的世界态里 —— 有界面客户端切走了副本（或退到大厅），整份替换把它换出了 store。
 * 已登记附录 A 的代码侧镜像 `MCP_ERROR_CATALOG`（`McpErrorCode` 联合同步加了一支）⇒ 不带文案的 `fail(code)`
 * 也取得到默认值，不会崩成 -32603。
 */
export const CHARACTER_NOT_IN_ACTIVE_INSTANCE: McpErrorCode = 'character_not_in_active_instance';

/**
 * 守门拒绝：在档但不在活跃副本（守门照旧拒绝，只是把理由说对）—— 一个普通的 McpToolError，不带子类。
 * 失败信封 = 四元组 + `details`（信封的一等字段，v1.22 起；目前仅此一码带）：
 *   `character_id` 被拒的角色 id；`character_instance` 角色归属的副本（档案没标注 = null）；
 *   `active_instance` 当前活跃副本（大厅态 = null）。
 * hint 里「重启服务」的事实依据：`service/boot.ts` 的「⓪-ter 开机即大厅态」—— 开机**显式**落大厅态
 * （`activeInstanceId = null`），随后从快照与库**整份恢复**名册与编组任务；不是「自动进入默认沙盒」。
 */
export function characterNotInActiveInstanceError(
  characterId: string,
  owner: string | null,
  active: string | null
): McpToolError {
  const details: Readonly<Record<string, unknown>> = {
    character_id: characterId,
    character_instance: owner,
    active_instance: active,
  };
  return new McpToolError(
    CHARACTER_NOT_IN_ACTIVE_INSTANCE,
    `角色「${characterId}」在档，但不在当前活跃副本的世界态里（活跃副本：${active ?? '大厅'}；角色归属：${owner ?? '未标注'}）—— 世界态跟着界面进入的副本走，有客户端切走了副本`,
    {
      retryable: false,
      hint: '让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试',
      details,
    }
  );
}

/**
 * 角色守门（四条，与 app 层 guardTaskCharacter 同口径；「在档但被换出活跃副本」单列一档）。
 * 不通过即抛对应错误码：unknown_character / character_not_in_active_instance /
 * character_unbound / agent_not_installed / character_offline。
 *
 * `findRecord`（可选）：按 id 回查在档角色（store 没有 ⇒ characters 表）。给了它，「不在
 * state.characters」这一档才分得成两半 —— 回查得到 ⇒ character_not_in_active_instance；
 * 回查不到 ⇒ 照旧 unknown_character（文案逐字不变）。不给 ⇒ 行为逐字不变。
 * 两档都是拒绝：本函数不放宽守门，只把拒绝的理由说对。
 */
export function guardCharacter(
  state: WorldState,
  characterId: string,
  intent: GuardIntent,
  findRecord?: (characterId: string) => CharacterView | undefined
): GuardedCharacter {
  const hints = INTENT_HINTS[intent];

  const character = state.characters.find((c) => c.id === characterId);
  if (!character) {
    const record = findRecord?.(characterId);
    if (record) {
      // 在档，但这一轮整份替换没把它带进当前活跃副本的世界态 ⇒ 拒绝，并说清是哪两处对不上。
      throw characterNotInActiveInstanceError(
        characterId,
        record.instanceId ?? null,
        state.activeInstanceId ?? null
      );
    }
    throw new McpToolError('unknown_character', `未找到角色「${characterId}」的档案`, {
      hint: '用 stratix_registry 查可用的角色 id',
    });
  }
  if (!character.agentKind) {
    throw new McpToolError('character_unbound', `角色「${character.name}」未绑定 CLI agent`, {
      hint: hints.unbound,
    });
  }
  const detected = (state.detectedAgents ?? []).some(
    (agent) => agent.kind === character.agentKind && agent.installed
  );
  if (!detected) {
    throw new McpToolError(
      'agent_not_installed',
      `角色「${character.name}」绑定的 CLI（${character.agentKind}）未被检出`,
      { hint: '安装该 CLI 或换一个已装好的角色' }
    );
  }
  if (state.units.some((unit) => unit.characterId === characterId && unit.online === false)) {
    throw new McpToolError('character_offline', `角色「${character.name}」当前离线`, {
      hint: hints.offline,
    });
  }

  return { id: character.id, name: character.name, agentKind: character.agentKind };
}

/**
 * 角色的在线位：看它的战场单位（缺省即在线；没有单位则 null —— 不编造）。
 * why null 而不是 true：角色还没上场（没单位）与"单位在线"是两件事，混成一个布尔会骗人。
 */
export function characterOnline(state: WorldState, characterId: string): boolean | null {
  const unit = state.units.find((u) => u.characterId === characterId);
  if (!unit) return null;
  return unit.online !== false;
}

/** 角色名（查不到就是 null —— 不编造；回执里角色可能已被删）。 */
export function characterName(state: WorldState, characterId: string): string | null {
  const character: CharacterView | undefined = state.characters.find((c) => c.id === characterId);
  return character?.name ?? null;
}
