/**
 * M1-a 契约包冒烟测试：验证 @stratix/contracts 的导出面与运行时值。
 * 躺平断言不做——常量逐值对 app 层原文件；bus / 编解码走真实调用。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  emitState,
  onState,
  resetBus,
  WORLD_SYNC_PROTOCOL_VERSION,
  WORLD_SYNC_PATH,
  encodeMessage,
  decodeMessage,
  DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  MAX_EVAL_OPTIMIZE_ATTEMPTS,
  MAX_TEAM_PLANS,
  MAX_TEAM_PLAN_RESPONSE_BYTES,
  DEFAULT_SESSION_HISTORY_BASE_URL,
  SESSION_HISTORY_MAX_BACKOFF_MS,
  sessionHistoryBackoffMs,
  httpBaseFromWorldSyncUrl,
  type TaskResultService,
  type TeamPlanService,
  type EvalOptimizeStartInput,
  type WorldSyncMessage,
  type UnmergedDeliveriesRequest,
  filterByExcludedTaskIds,
  UNMERGED_DELIVERIES_DEFAULT_LIMIT,
  UNMERGED_DELIVERIES_MAX_LIMIT,
  BUILDING_COMPOSER_VERSION,
  BUILDING_COMPOSER_VERSION_SOURCE_FILES,
  TASK_ENGINE_PACKAGE_VERSION,
  currentTimelineVersion,
  resolveByPriority,
  resolveTimelineVersion,
  timelineVersionAt,
  withTimelineVersionFields,
  type TaskTimelineEntry,
} from '@stratix/contracts';

describe('@stratix/contracts 冒烟面', () => {
  describe('core/bus（运行时单例）', () => {
    it('emitState → onState 收到同一状态；退订与 resetBus 生效', () => {
      resetBus();
      const received: string[] = [];
      const handler = (state: unknown): void => {
        received.push((state as { activeInstanceId: string | null }).activeInstanceId ?? 'null');
      };
      const unsub = onState(handler);
      emitState({ activeInstanceId: null } as never);
      unsub();
      emitState({ activeInstanceId: 'instance-2' } as never);
      expect(received).toEqual(['null']);
      resetBus();
    });
  });

  describe('world-sync/protocol', () => {
    it('协议常量与 wire 版本冻结值一致', () => {
      expect(WORLD_SYNC_PROTOCOL_VERSION).toBe(3);
      expect(WORLD_SYNC_PATH).toBe('/ws/world-sync');
    });

    it('encodeMessage → decodeMessage 往返一致（hello 帧）', () => {
      const msg: WorldSyncMessage = {
        type: 'hello',
        protocolVersion: WORLD_SYNC_PROTOCOL_VERSION,
        clientId: 'contracts-smoke',
      };
      const wire = encodeMessage(msg);
      expect(wire).not.toBeNull();
      const parsed = decodeMessage(wire as string);
      expect(parsed.ok).toBe(true);
      if (parsed.ok && parsed.message.type === 'hello') {
        expect(parsed.message.protocolVersion).toBe(WORLD_SYNC_PROTOCOL_VERSION);
        expect(parsed.message.clientId).toBe('contracts-smoke');
      } else {
        throw new Error('hello 帧往返失配');
      }
    });
  });

  describe('rest-dto 常量与纯函数（逐值对齐 app 层原文件）', () => {
    it('eval-optimize 有界常量', () => {
      expect(DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS).toBe(3);
      expect(MAX_EVAL_OPTIMIZE_ATTEMPTS).toBe(20);
    });

    it('team-plan 有界常量', () => {
      expect(MAX_TEAM_PLANS).toBe(64);
      expect(MAX_TEAM_PLAN_RESPONSE_BYTES).toBe(262_144);
    });

    it('session-history 退避曲线封顶于 60s', () => {
      expect(SESSION_HISTORY_MAX_BACKOFF_MS).toBe(60_000);
      expect(sessionHistoryBackoffMs(100)).toBe(60_000);
      expect(DEFAULT_SESSION_HISTORY_BASE_URL).toBe('http://127.0.0.1:7524');
    });

    it('httpBaseFromWorldSyncUrl 提取 http 基址；坏输入回缺省', () => {
      expect(httpBaseFromWorldSyncUrl('ws://127.0.0.1:7524/ws/world-sync')).toBe('http://127.0.0.1:7524');
      expect(httpBaseFromWorldSyncUrl('not-a-url')).toBe(DEFAULT_SESSION_HISTORY_BASE_URL);
    });
  });

  describe('类型面可赋值性（编译期契约）', () => {    it('TaskResultService / TeamPlanService / EvalOptimizeStartInput 形状可用', () => {
      const service: Pick<TaskResultService, 'get'> = { get: async () => null };
      const input: EvalOptimizeStartInput = {
        taskId: 't1',
        prompt: 'p',
        implementerId: 'a',
        reviewerId: 'b',
        workspace: { cwd: '/tmp/wt', branch: 'main', baseCommit: 'abc' },
        verificationCommands: ['npm test'],
      };
      const planService: Pick<TeamPlanService, 'get'> = { get: () => null };
      expect(service).toBeDefined();
      expect(planService).toBeDefined();
      expect(input.taskId).toBe('t1');
    });
  });

  describe('rest-dto/unmerged-deliveries（未并回交付清单的请求契约与处置过滤）', () => {
    it('分页常量：缺省 50、上限 200', () => {
      expect(UNMERGED_DELIVERIES_DEFAULT_LIMIT).toBe(50);
      expect(UNMERGED_DELIVERIES_MAX_LIMIT).toBe(200);
    });

    it('请求形状：excluded_task_ids 是可选的字符串数组（不带键 = 现状）', () => {
      const plain: UnmergedDeliveriesRequest = { instance_id: 'project-a', limit: 10 };
      expect(plain.excluded_task_ids).toBeUndefined();
      const filtered: UnmergedDeliveriesRequest = {
        instance_id: 'project-a',
        excluded_task_ids: ['task-a', 'task-b'],
      };
      expect(filtered.excluded_task_ids).toEqual(['task-a', 'task-b']);
    });

    it('处置过滤：被点名的条目整条不进清单，排除条数如实报；空数组 / 不带键 = 不过滤', () => {
      const entries = [{ task_id: 'task-a' }, { task_id: 'task-b' }];

      const filtered = filterByExcludedTaskIds(entries, ['task-a']);
      expect(filtered.kept.map((entry) => entry.task_id)).toEqual(['task-b']);
      expect(filtered.excludedCount).toBe(1);

      // 空数组 = 不带键（不过滤，且不改条目顺序）。
      const empty = filterByExcludedTaskIds(entries, []);
      expect(empty.kept.map((entry) => entry.task_id)).toEqual(['task-a', 'task-b']);
      expect(empty.excludedCount).toBe(0);

      const absent = filterByExcludedTaskIds(entries, undefined);
      expect(absent.kept).toBe(entries);
      expect(absent.excludedCount).toBe(0);

      // 重复的任务号只算一次（集合匹配，不按出现次数计）。
      expect(filterByExcludedTaskIds(entries, ['task-a', 'task-a']).excludedCount).toBe(1);
    });
  });

  describe('world/replay-priority + building-composer-version（G2 下沉，task_1797695801906_4）', () => {
    /**
     * 与 world 侧 __tests__/helpers/composer-version-hash.ts 同款的离线哈希
     * （sha256 前 8 位；清单相对 src/world/appearance/）。测试内联同一算法，
     * 把 contracts 持有的清单声明与 world 侧真实源码对账。
     */
    const appearanceDir = join(__dirname, '..', '..', '..', 'src', 'world', 'appearance');
    const sourceHash = (): string => {
      const hash = createHash('sha256');
      for (const file of BUILDING_COMPOSER_VERSION_SOURCE_FILES) {
        hash.update(readFileSync(join(appearanceDir, file)));
      }
      return hash.digest('hex').slice(0, 8);
    };

    it('建筑合成器版本号冻结值 r2-05282343；哈希位与 world 侧源码对账', () => {
      expect(BUILDING_COMPOSER_VERSION).toBe('r2-05282343');
      expect(BUILDING_COMPOSER_VERSION).toBe(`r2-${sourceHash()}`);
      expect(BUILDING_COMPOSER_VERSION_SOURCE_FILES).toEqual([
        'building-composer.ts',
        'building-part-registry.ts',
        'building-bake-cache-key.ts',
        'scenery-generators.ts',
      ]);
    });

    it('三档优先级仲裁：事件 > 快照兜底 > 双缺省底；null/undefined 才算缺省', () => {
      expect(resolveByPriority({ event: 'e', snapshot: 's', fallback: 'f' })).toEqual({ value: 'e', source: 'event' });
      expect(resolveByPriority({ event: null, snapshot: 's', fallback: 'f' })).toEqual({ value: 's', source: 'snapshot' });
      expect(resolveByPriority({ fallback: 'f' })).toEqual({ value: 'f', source: 'fallback-default' });
      // 空串是合法值（只有 null / undefined 算缺省）。
      expect(resolveByPriority({ event: '', fallback: 'f' })).toEqual({ value: '', source: 'event' });
    });

    it('包版本常量 + 回退当前事实源（fallback-current）', () => {
      expect(TASK_ENGINE_PACKAGE_VERSION).toBe('0.1.0');
      expect(currentTimelineVersion()).toEqual({
        packageVersion: '0.1.0',
        recipeVersion: 'r2-05282343',
        versionSource: 'fallback-current',
      });
    });

    it('读侧版本解析：事件档 / 只带一半键缺半回退 / 坏 JSON 整条回退', () => {
      const base: TaskTimelineEntry = {
        taskId: 't1', characterId: 'c1', type: 'queued', at: 1, day: '2026-01-01',
      };
      const withPayload = (payload?: string): TaskTimelineEntry => ({ ...base, payload });

      expect(resolveTimelineVersion(withPayload(JSON.stringify({ packageVersion: '9.9.9' })))).toEqual({
        packageVersion: '9.9.9',
        recipeVersion: 'r2-05282343',
        versionSource: 'event',
      });
      expect(resolveTimelineVersion(withPayload(JSON.stringify({ recipeVersion: 'r9-hash' })))).toEqual({
        packageVersion: '0.1.0',
        recipeVersion: 'r9-hash',
        versionSource: 'event',
      });
      expect(resolveTimelineVersion(withPayload('not-json{'))).toEqual({
        packageVersion: '0.1.0',
        recipeVersion: 'r2-05282343',
        versionSource: 'fallback-current',
      });
      expect(resolveTimelineVersion(null)).toEqual(currentTimelineVersion());
    });

    it('写侧版本盖章：保留既有键；坏 payload 原样保留不毁证', () => {
      const base: TaskTimelineEntry = {
        taskId: 't1', characterId: 'c1', type: 'queued', at: 1, day: '2026-01-01',
      };
      const stamped = withTimelineVersionFields({
        ...base,
        payload: JSON.stringify({ kind: 'queued', resubmissionCount: 2 }),
      });
      const parsed = JSON.parse(stamped.payload ?? '{}') as Record<string, unknown>;
      expect(parsed.kind).toBe('queued');
      expect(parsed.resubmissionCount).toBe(2);
      expect(parsed.packageVersion).toBe('0.1.0');
      expect(parsed.recipeVersion).toBe('r2-05282343');

      const broken = { ...base, payload: 'not-json{' };
      expect(withTimelineVersionFields(broken)).toBe(broken);
    });

    it('t 时刻版本三档：同刻取靠后 / 早于流首回退流首并重标 fallback-current / 空集 undefined', () => {
      const at = (at: number, packageVersion: string): { at: number; packageVersion: string; recipeVersion: string; versionSource: 'event' } => ({
        at, packageVersion, recipeVersion: 'r2-05282343', versionSource: 'event',
      });
      const stream = [at(100, '0.1.0'), at(200, '0.2.0'), at(200, '0.3.0')];

      expect(timelineVersionAt(stream, 250)?.packageVersion).toBe('0.3.0');
      expect(timelineVersionAt(stream, 100)?.packageVersion).toBe('0.1.0');
      expect(timelineVersionAt(stream, 50)).toEqual({ ...stream[0], versionSource: 'fallback-current' });
      expect(timelineVersionAt([], 999)).toBeUndefined();
      expect(timelineVersionAt(undefined, 999)).toBeUndefined();
    });
  });
});
