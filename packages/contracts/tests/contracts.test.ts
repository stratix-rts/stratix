/**
 * M1-a 契约包冒烟测试：验证 @stratix/contracts 的导出面与运行时值。
 * 躺平断言不做——常量逐值对 app 层原文件；bus / 编解码走真实调用。
 */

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

  describe('类型面可赋值性（编译期契约）', () => {
    it('TaskResultService / TeamPlanService / EvalOptimizeStartInput 形状可用', () => {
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
});
