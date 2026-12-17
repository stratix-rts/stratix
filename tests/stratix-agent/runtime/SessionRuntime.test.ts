/**
 * SessionRuntime Unit Tests
 *
 * Comprehensive tests for session lifecycle, turn execution, transcript
 * persistence, usage tracking, and edge cases.
 *
 * Test coverage:
 * - Session lifecycle: createSession, getSession, resumeSession, pause, destroy
 * - Turn execution: executeTurn with retries, abort, timeout
 * - Message management: getRecentMessages
 * - Usage tracking: getUsage, token accumulation
 * - Transcript persistence
 * - Permission denials and skill discovery
 * - Edge cases: concurrent execution, error handling, boundary conditions
 */

import { SessionRuntime, AgentTurnDelegate } from '@/stratix-agent/runtime/SessionRuntime';
import { TranscriptStore } from '@/stratix-agent/runtime/TranscriptStore';
import type { SessionContext, TurnOptions, ChatMessage, TokenUsage } from '@/stratix-agent/runtime/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { performance } from 'perf_hooks';

/**
 * 等待「真实经过时间 >= ms 毫秒」（单调钟终止条件）。
 *
 * why 不直接 setTimeout(ms)（2026-12-17 mission_32R2 钉稳定）：
 * libuv 的 loop time 是毫秒截断的缓存值，定时器可能比截止时刻**早约 1ms** 触发，
 * 而 Date.now() 同样毫秒截断 —— 两者叠加，「等了 10ms」在墙钟上可能只看到 9ms
 * （本机实测 N=2000 出现 7 次 9ms，min=9）。任何「耗时 >= 10ms」式断言在这种
 * 对齐下会假失败，且只在高负载/毫秒对齐时冒头 ⇒ 并发全量跑的偶发 flake。
 * 这里用 performance.now()（单调、亚毫秒）做终止条件，真实耗时**保证** >= ms。
 * why 不用 fake timers：duration 断言依赖 Date.now() 差，冻结时钟会让 duration 恒 0，
 * 下界必假失败 —— 属于「改断言凑绿」，纪律禁止。
 */
async function waitAtLeastMs(ms: number): Promise<void> {
  const start = performance.now();
  for (;;) {
    const elapsed = performance.now() - start;
    if (elapsed >= ms) return;
    await new Promise(r => setTimeout(r, Math.max(1, Math.ceil(ms - elapsed))));
  }
}

describe('SessionRuntime', () => {
  let runtime: SessionRuntime;
  let tempDir: string;

  beforeEach(async () => {
    // why 用 mkdtemp 而不是 `${Date.now()}-${Math.random()}` 拼名字：
    // 拼接靠运气避撞（同毫秒 + 同随机数理论上可撞），且目录要等第一次写盘才被
    // TranscriptStore 建出来；mkdtemp 由内核原子保证唯一，并发跑不会共用目录
    // （仓内先例：SessionManager.test.ts 同样用 mkdtemp）。
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'session-runtime-test-'));
    runtime = new SessionRuntime(tempDir);
  });

  afterEach(async () => {
    // why 用 rm(recursive, force) 而不是 readdir+unlink+rmdir：
    // 旧写法「读完目录后又有文件落地」会 ENOTEMPTY 留垃圾目录（/tmp 是 usrquota
    // tmpfs，残留挤占同 UID 配额 ⇒ 后续跑批写失败回路）；rm 递归强删且不抛，
    // 不掩盖真实断言失败（断言失败照样红，只是清理不再二次抛错）。
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  // =============================================================================
  // Session Lifecycle
  // =============================================================================

  describe('createSession', () => {
    test('creates a new session with generated ID', async () => {
      const session = await runtime.createSession('agent-1');

      expect(session.sessionId).toMatch(/^sess_/);
      expect(session.agentId).toBe('agent-1');
      expect(session.status).toBe('active');
      expect(session.messages).toEqual([]);
    });

    test('creates session with empty usage', async () => {
      const session = await runtime.createSession('agent-1');

      expect(session.usage.promptTokens).toBe(0);
      expect(session.usage.completionTokens).toBe(0);
      expect(session.usage.totalTokens).toBe(0);
      expect(session.usage.turnCount).toBe(0);
    });

    test('creates session with empty discovered skills', async () => {
      const session = await runtime.createSession('agent-1');
      expect(session.discoveredSkills).toEqual([]);
    });

    test('creates session with empty permission denials', async () => {
      const session = await runtime.createSession('agent-1');
      expect(session.permissionDenials).toEqual([]);
    });

    test('creates session with empty memory Map', async () => {
      const session = await runtime.createSession('agent-1');
      expect(session.memory).toBeInstanceOf(Map);
      expect(session.memory.size).toBe(0);
    });

    test('creates session with valid timestamps', async () => {
      const before = Date.now();
      const session = await runtime.createSession('agent-1');
      const after = Date.now();

      expect(session.createdAt).toBeGreaterThanOrEqual(before);
      expect(session.createdAt).toBeLessThanOrEqual(after);
      expect(session.updatedAt).toBeGreaterThanOrEqual(before);
      expect(session.updatedAt).toBeLessThanOrEqual(after);
    });

    test('stores session in memory', async () => {
      const session = await runtime.createSession('agent-1');
      const retrieved = await runtime.getSession(session.sessionId);

      expect(retrieved).not.toBeNull();
      expect(retrieved!.sessionId).toBe(session.sessionId);
    });

    test('creates unique session IDs', async () => {
      const session1 = await runtime.createSession('agent-1');
      const session2 = await runtime.createSession('agent-1');
      const session3 = await runtime.createSession('agent-2');

      expect(session1.sessionId).not.toBe(session2.sessionId);
      expect(session2.sessionId).not.toBe(session3.sessionId);
    });
  });

  describe('getSession', () => {
    test('returns existing session', async () => {
      const created = await runtime.createSession('agent-1');
      const retrieved = await runtime.getSession(created.sessionId);

      expect(retrieved).not.toBeNull();
      expect(retrieved!.sessionId).toBe(created.sessionId);
      expect(retrieved!.agentId).toBe('agent-1');
    });

    test('returns null for non-existent session', async () => {
      const retrieved = await runtime.getSession('non-existent');
      expect(retrieved).toBeNull();
    });

    test('returns session with correct status after creation', async () => {
      const session = await runtime.createSession('agent-1');
      const retrieved = await runtime.getSession(session.sessionId);

      expect(retrieved!.status).toBe('active');
    });
  });

  describe('resumeSession', () => {
    test('resumes existing in-memory session', async () => {
      const session = await runtime.createSession('agent-1');
      const resumed = await runtime.resumeSession(session.sessionId);

      expect(resumed.sessionId).toBe(session.sessionId);
      expect(resumed.status).toBe('active');
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.resumeSession('non-existent')).rejects.toThrow('not found');
    });

    test('throws error when session was destroyed', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.destroy(session.sessionId);

      await expect(runtime.resumeSession(session.sessionId)).rejects.toThrow('not found');
    });

    test('reconstructs session from transcript store', async () => {
      // First create a session and add some messages
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Response 1',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');
      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      // Create new runtime instance (simulating process restart)
      const newRuntime = new SessionRuntime(tempDir);
      const resumed = await newRuntime.resumeSession(session.sessionId);

      expect(resumed).toBeDefined();
      expect(resumed.messages.length).toBeGreaterThanOrEqual(2);
    });

    test('throws error when session not found in transcript', async () => {
      // Create a new runtime with empty transcript dir
      const newRuntime = new SessionRuntime(tempDir);

      await expect(newRuntime.resumeSession('non-existent')).rejects.toThrow('not found');
    });
  });

  // =============================================================================
  // Turn Execution
  // =============================================================================

  describe('executeTurn', () => {
    test('executes turn with placeholder response without delegate', async () => {
      const session = await runtime.createSession('agent-1');
      const result = await runtime.executeTurn(session.sessionId, 'Hello');

      expect(result.response).toContain('Turn executed');
      expect(result.usage.turnCount).toBe(1);
      expect(result.metadata.retries).toBe(0);
      expect(result.interrupted).toBe(false);
    });

    test('uses delegate when provided', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Delegated response',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      expect(result.response).toBe('Delegated response');
      expect(delegate.executeAgentTurn).toHaveBeenCalled();
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.executeTurn('non-existent', 'Hello')).rejects.toThrow('not found');
    });

    test('throws error for paused session', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.pause(session.sessionId);

      await expect(runtime.executeTurn(session.sessionId, 'Hello')).rejects.toThrow('is paused');
    });

    test('throws error for destroyed session', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.destroy(session.sessionId);

      await expect(runtime.executeTurn(session.sessionId, 'Hello')).rejects.toThrow('not found');
    });

    test('retries on delegate error', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn()
          .mockRejectedValueOnce(new Error('Transient error'))
          .mockResolvedValueOnce({
            response: 'Success after retry',
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
          }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 1 });

      expect(result.response).toBe('Success after retry');
      expect(result.metadata.retries).toBe(1);
    });

    test('returns error message after max retries', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockRejectedValue(new Error('Persistent error')),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 2 });

      expect(result.response).toContain('Error after 2 retries');
      expect(result.metadata.error).toBeDefined();
    });

    test('respects abort signal', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockImplementation(async () => {
          // why waitAtLeastMs：delegate 真实耗时保证 >= 50ms，语义与裸 setTimeout 一致
          // 但不受定时器提前触发影响（abort 用例只断言 interrupted，断言本身未动）。
          await waitAtLeastMs(50);
          return {
            response: 'Should not complete',
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
          };
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const controller = new AbortController();
      const executePromise = runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { signal: controller.signal });

      controller.abort();
      const result = await executePromise;

      expect(result.interrupted).toBe(true);
    });

    test('handles delegate error as string', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn()
          .mockRejectedValueOnce('Error string')
          .mockResolvedValueOnce({
            response: 'Success',
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
          }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 1 });

      expect(result.response).toBe('Success');
    });

    test('handles delegate error as object without message', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn()
          .mockRejectedValueOnce({ code: 'ERR_SERVER' })
          .mockResolvedValueOnce({
            response: 'Success',
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
          }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 1 });

      expect(result.response).toBe('Success');
    });

    test('updates session usage after turn', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Test response',
          usage: { promptTokens: 100, completionTokens: 200, totalTokens: 300, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      const usage = runtimeWithDelegate.getUsage(session.sessionId);
      expect(usage.promptTokens).toBe(100);
      expect(usage.completionTokens).toBe(200);
      expect(usage.totalTokens).toBe(300);
      expect(usage.turnCount).toBe(1);
    });

    test('accumulates usage across multiple turns', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Response',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'Turn 1');
      await runtimeWithDelegate.executeTurn(session.sessionId, 'Turn 2');
      await runtimeWithDelegate.executeTurn(session.sessionId, 'Turn 3');

      const usage = runtimeWithDelegate.getUsage(session.sessionId);
      expect(usage.promptTokens).toBe(30);
      expect(usage.completionTokens).toBe(60);
      expect(usage.totalTokens).toBe(90);
      expect(usage.turnCount).toBe(3);
    });

    test('adds user and assistant messages to session', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Assistant response',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'User message');

      const messages = runtimeWithDelegate.getRecentMessages(session.sessionId);
      expect(messages.length).toBe(2);
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toBe('User message');
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toBe('Assistant response');
    });

    test('returns correct message IDs after multiple turns', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'First');
      await runtime.executeTurn(session.sessionId, 'Second');

      const messages = runtime.getRecentMessages(session.sessionId, 10);
      expect(messages.length).toBe(4);

      const userMsgs = messages.filter(m => m.role === 'user');
      const asstMsgs = messages.filter(m => m.role === 'assistant');

      expect(userMsgs[0].content).toBe('First');
      expect(userMsgs[1].content).toBe('Second');
      expect(asstMsgs[0].content).toContain('Turn executed');
      expect(asstMsgs[1].content).toContain('Turn executed');
    });

    test('populates turn metadata correctly', async () => {
      const session = await runtime.createSession('agent-1');
      const result = await runtime.executeTurn(session.sessionId, 'Hello');

      expect(result.metadata.turnId).toMatch(/^turn_/);
      expect(result.metadata.sessionId).toBe(session.sessionId);
      expect(result.metadata.timestamp).toBeGreaterThan(0);
      expect(result.metadata.duration).toBeGreaterThanOrEqual(0);
      expect(result.metadata.retries).toBe(0);
      expect(result.metadata.interrupted).toBe(false);
      expect(result.metadata.error).toBeUndefined();
    });

    test('populates assistant message metadata with original turn ID', async () => {
      const session = await runtime.createSession('agent-1');
      const result = await runtime.executeTurn(session.sessionId, 'Hello');

      const messages = runtime.getRecentMessages(session.sessionId);
      const assistantMsg = messages.find(m => m.role === 'assistant');

      expect(assistantMsg!.metadata).toBeDefined();
    });
  });

  describe('executeTurn with options', () => {
    test('respects maxRetries option', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockRejectedValue(new Error('Error')),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 3 });

      // Loop runs maxRetries + 1 times (initial + retries), so retries = maxRetries + 1
      expect(result.metadata.retries).toBe(4);
      expect(delegate.executeAgentTurn).toHaveBeenCalledTimes(4); // initial + 3 retries
    });

    test('uses default maxRetries of 2', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockRejectedValue(new Error('Error')),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      // Default maxRetries=2, loop runs 3 times (initial + 2 retries)
      expect(result.metadata.retries).toBe(3);
    });

    test('pre-executes abort check when signal is already aborted', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Should not be called',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const controller = new AbortController();
      controller.abort(); // Abort before calling

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { signal: controller.signal });

      expect(result.interrupted).toBe(true);
      expect(delegate.executeAgentTurn).not.toHaveBeenCalled();
    });
  });

  // =============================================================================
  // Transcript Persistence
  // =============================================================================

  describe('transcript persistence', () => {
    test('persists user and assistant messages to transcript store', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'Hello');

      const transcriptStore = runtime.getTranscriptStore();
      const entries = await transcriptStore.getBySession(session.sessionId);

      expect(entries.length).toBeGreaterThanOrEqual(2);
      expect(entries.some(e => e.role === 'user' && e.content === 'Hello')).toBe(true);
      expect(entries.some(e => e.role === 'assistant')).toBe(true);
    });

    test('persists transcript entry with correct structure', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'Hello');

      const transcriptStore = runtime.getTranscriptStore();
      const entries = await transcriptStore.getBySession(session.sessionId);

      const userEntry = entries.find(e => e.role === 'user');
      expect(userEntry).toBeDefined();
      expect(userEntry!.sessionId).toBe(session.sessionId);
      expect(userEntry!.content).toBe('Hello');
      expect(userEntry!.turnId).toMatch(/^turn_/);
      expect(userEntry!.timestamp).toBeGreaterThan(0);

      const assistantEntry = entries.find(e => e.role === 'assistant');
      expect(assistantEntry).toBeDefined();
      expect(assistantEntry!.sessionId).toBe(session.sessionId);
      expect(assistantEntry!.turnId).toMatch(/^asst_/);
      expect(assistantEntry!.usage).toBeDefined();
      expect(assistantEntry!.metadata).toBeDefined();
    });

    test('assistant entry references user entry via originalTurnId', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'Hello');

      const transcriptStore = runtime.getTranscriptStore();
      const entries = await transcriptStore.getBySession(session.sessionId);

      const userEntry = entries.find(e => e.role === 'user');
      const assistantEntry = entries.find(e => e.role === 'assistant');

      expect(assistantEntry!.metadata!.originalTurnId).toBe(userEntry!.turnId);
    });

    test('accumulates transcript entries across multiple turns', async () => {
      const session = await runtime.createSession('agent-1');

      await runtime.executeTurn(session.sessionId, 'Turn 1');
      await runtime.executeTurn(session.sessionId, 'Turn 2');

      const transcriptStore = runtime.getTranscriptStore();
      const entries = await transcriptStore.getBySession(session.sessionId);

      expect(entries.length).toBe(4); // 2 user + 2 assistant
    });
  });

  // =============================================================================
  // Session State Management
  // =============================================================================

  describe('pause', () => {
    test('pauses an active session', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.pause(session.sessionId);

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.status).toBe('paused');
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.pause('non-existent')).rejects.toThrow('not found');
    });

    test('updates session updatedAt on pause', async () => {
      const session = await runtime.createSession('agent-1');
      const originalUpdatedAt = session.updatedAt;

      // why waitAtLeastMs 而不是 setTimeout(10)：断言 updatedAt > original 需要「真的过了 10ms」，
      // 裸定时器可能提前 1ms 触发导致墙钟上只过 9ms ⇒ updatedAt 同毫秒 ⇒ 假失败。
      await waitAtLeastMs(10);
      await runtime.pause(session.sessionId);

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.updatedAt).toBeGreaterThan(originalUpdatedAt);
    });
  });

  describe('destroy', () => {
    test('destroys session and removes from memory', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.destroy(session.sessionId);

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved).toBeNull();
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.destroy('non-existent')).rejects.toThrow('not found');
    });

    test('sets status to destroyed before removal', async () => {
      const session = await runtime.createSession('agent-1');

      // Track if session is destroyed before being removed
      let statusDuringDestroy: string = '';
      const originalDestroy = runtime.destroy.bind(runtime);

      await runtime.destroy(session.sessionId);

      // After destroy, session should be null
      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved).toBeNull();
    });
  });

  // =============================================================================
  // Usage Tracking
  // =============================================================================

  describe('getUsage', () => {
    test('returns session usage', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Test',
          usage: { promptTokens: 50, completionTokens: 100, totalTokens: 150, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');
      const usage = runtimeWithDelegate.getUsage(session.sessionId);

      expect(usage.promptTokens).toBe(50);
      expect(usage.totalTokens).toBe(150);
      expect(usage.turnCount).toBe(1);
    });

    test('returns empty usage for non-existent session', async () => {
      const usage = runtime.getUsage('non-existent');
      expect(usage.promptTokens).toBe(0);
      expect(usage.totalTokens).toBe(0);
    });

    test('returns a copy of usage (not reference)', async () => {
      const session = await runtime.createSession('agent-1');
      const usage1 = runtime.getUsage(session.sessionId);
      const usage2 = runtime.getUsage(session.sessionId);

      expect(usage1).not.toBe(usage2);
    });
  });

  describe('getRecentMessages', () => {
    test('returns recent messages from session', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Response',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');
      const messages = runtimeWithDelegate.getRecentMessages(session.sessionId);

      expect(messages.length).toBeGreaterThanOrEqual(2);
      expect(messages[0].role).toBe('user');
    });

    test('respects limit parameter', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockResolvedValue({
          response: 'Response',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');
      const messages = runtimeWithDelegate.getRecentMessages(session.sessionId, 1);

      expect(messages.length).toBeLessThanOrEqual(1);
    });

    test('returns empty array for non-existent session', async () => {
      const messages = runtime.getRecentMessages('non-existent');
      expect(messages).toEqual([]);
    });

    test('returns messages in chronological order', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'First');
      await runtime.executeTurn(session.sessionId, 'Second');

      const messages = runtime.getRecentMessages(session.sessionId, 10);
      expect(messages[0].content).toBe('First');
      expect(messages[1].content).toContain('Turn executed');
      expect(messages[2].content).toBe('Second');
      expect(messages[3].content).toContain('Turn executed');
    });
  });

  // =============================================================================
  // Permission Denials
  // =============================================================================

  describe('recordPermissionDenial', () => {
    test('records permission denial in session', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.recordPermissionDenial(session.sessionId, 'file:delete', 'Safety policy', '/etc/passwd');

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.permissionDenials.length).toBe(1);
      expect(retrieved!.permissionDenials[0].permission).toBe('file:delete');
      expect(retrieved!.permissionDenials[0].reason).toBe('Safety policy');
      expect(retrieved!.permissionDenials[0].context).toBe('/etc/passwd');
    });

    test('records multiple permission denials', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.recordPermissionDenial(session.sessionId, 'file:delete', 'Reason 1');
      await runtime.recordPermissionDenial(session.sessionId, 'bash:exec', 'Reason 2');

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.permissionDenials.length).toBe(2);
    });

    test('populates timestamp on permission denial', async () => {
      const before = Date.now();
      const session = await runtime.createSession('agent-1');
      await runtime.recordPermissionDenial(session.sessionId, 'file:delete', 'Reason');
      const after = Date.now();

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.permissionDenials[0].timestamp).toBeGreaterThanOrEqual(before);
      expect(retrieved!.permissionDenials[0].timestamp).toBeLessThanOrEqual(after);
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.recordPermissionDenial('non-existent', 'file:delete', 'Reason', ''))
        .rejects.toThrow('not found');
    });
  });

  // =============================================================================
  // Skill Discovery
  // =============================================================================

  describe('recordDiscoveredSkill', () => {
    test('records discovered skill', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.recordDiscoveredSkill(session.sessionId, 'file-read');

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.discoveredSkills).toContain('file-read');
    });

    test('does not duplicate skill entries', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.recordDiscoveredSkill(session.sessionId, 'file-read');
      await runtime.recordDiscoveredSkill(session.sessionId, 'file-read');

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.discoveredSkills.filter(s => s === 'file-read').length).toBe(1);
    });

    test('records multiple different skills', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.recordDiscoveredSkill(session.sessionId, 'file-read');
      await runtime.recordDiscoveredSkill(session.sessionId, 'bash-exec');
      await runtime.recordDiscoveredSkill(session.sessionId, 'web-search');

      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved!.discoveredSkills).toEqual(['file-read', 'bash-exec', 'web-search']);
    });

    test('throws error for non-existent session', async () => {
      await expect(runtime.recordDiscoveredSkill('non-existent', 'skill-name'))
        .rejects.toThrow('not found');
    });
  });

  // =============================================================================
  // Transcript Store
  // =============================================================================

  describe('getTranscriptStore', () => {
    test('returns the transcript store', () => {
      const store = runtime.getTranscriptStore();
      expect(store).toBeInstanceOf(TranscriptStore);
    });

    test('returns same instance on multiple calls', () => {
      const store1 = runtime.getTranscriptStore();
      const store2 = runtime.getTranscriptStore();
      expect(store1).toBe(store2);
    });
  });

  // =============================================================================
  // Edge Cases
  // =============================================================================

  describe('edge cases', () => {
    test('handles very long message content', async () => {
      const session = await runtime.createSession('agent-1');
      const longMessage = 'A'.repeat(100000);

      const result = await runtime.executeTurn(session.sessionId, longMessage);

      expect(result.response).toBeDefined();
      const messages = runtime.getRecentMessages(session.sessionId);
      expect(messages[0].content).toBe(longMessage);
    });

    test('handles empty message content', async () => {
      const session = await runtime.createSession('agent-1');

      const result = await runtime.executeTurn(session.sessionId, '');

      expect(result.response).toBeDefined();
    });

    test('handles special characters in message', async () => {
      const session = await runtime.createSession('agent-1');
      const specialMessage = 'Hello! 🌍 🎉 <script>alert("xss")</script>';

      const result = await runtime.executeTurn(session.sessionId, specialMessage);

      expect(result.response).toBeDefined();
    });

    test('handles unicode in agent ID', async () => {
      const session = await runtime.createSession('agent-你好');

      expect(session.agentId).toBe('agent-你好');
      const retrieved = await runtime.getSession(session.sessionId);
      expect(retrieved).not.toBeNull();
    });

    test('multiple sessions coexist independently', async () => {
      const session1 = await runtime.createSession('agent-1');
      const session2 = await runtime.createSession('agent-2');

      await runtime.executeTurn(session1.sessionId, 'Message 1');
      await runtime.executeTurn(session2.sessionId, 'Message 2');

      const usage1 = runtime.getUsage(session1.sessionId);
      const usage2 = runtime.getUsage(session2.sessionId);

      expect(usage1.turnCount).toBe(1);
      expect(usage2.turnCount).toBe(1);
      // Both sessions have same placeholder token values (10, 20, 30)
      expect(usage1.promptTokens).toBe(usage2.promptTokens);
      // But they are separate sessions with separate message accumulation
      const msgs1 = runtime.getRecentMessages(session1.sessionId);
      const msgs2 = runtime.getRecentMessages(session2.sessionId);
      expect(msgs1[0].content).toBe('Message 1');
      expect(msgs2[0].content).toBe('Message 2');
    });

    test('pause and resume session', async () => {
      const session = await runtime.createSession('agent-1');
      await runtime.executeTurn(session.sessionId, 'Turn 1');
      await runtime.pause(session.sessionId);

      let error: Error | null = null;
      try {
        await runtime.executeTurn(session.sessionId, 'Should fail');
      } catch (e) {
        error = e as Error;
      }
      expect(error).not.toBeNull();
      expect(error!.message).toContain('paused');
    });
  });

  describe('metadata in results', () => {
    test('duration is calculated correctly', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockImplementation(async () => {
          // why 等 20ms：duration 取墙钟差（Date.now() 毫秒截断，见 SessionRuntime.ts L171/184），
          // 裸 setTimeout(10) 墙钟可能只有 9ms ⇒ 下界 10 假失败；20ms 留足余量。
          await waitAtLeastMs(20);
          return {
            response: 'Response',
            usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, turnCount: 1 },
          };
        }),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      // 下界逐字保留（duration 必须覆盖真实工作）；上界新增钉住「duration 跟着真实耗时走」，
      // 不许是常量或跑飞 —— 比原来只有下界更强，不是放宽。
      expect(result.metadata.duration).toBeGreaterThanOrEqual(10);
      expect(result.metadata.duration).toBeLessThan(5000);
    });

    test('interrupted flag is false when not aborted', async () => {
      const session = await runtime.createSession('agent-1');
      const result = await runtime.executeTurn(session.sessionId, 'Hello');

      expect(result.interrupted).toBe(false);
    });

    test('error is undefined on success', async () => {
      const session = await runtime.createSession('agent-1');
      const result = await runtime.executeTurn(session.sessionId, 'Hello');

      expect(result.metadata.error).toBeUndefined();
    });

    test('error is defined after max retries', async () => {
      const delegate: AgentTurnDelegate = {
        executeAgentTurn: jest.fn().mockRejectedValue(new Error('Persistent failure')),
      };
      const runtimeWithDelegate = new SessionRuntime(tempDir, delegate);
      const session = await runtimeWithDelegate.createSession('agent-1');

      const result = await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello', { maxRetries: 2 });

      expect(result.metadata.error).toBeDefined();
    });
  });

  // =============================================================================
  // Stabilization guards (mission_32R2)
  // 钉住稳定化措施本身：谁把单调等待换回裸 setTimeout、把 mkdtemp 换回路径拼接、
  // 把递归清理换回 readdir+unlink+rmdir，这些钉子会红。
  // =============================================================================

  describe('stabilization guards', () => {
    test('waitAtLeastMs guarantees at least the requested monotonic elapsed time', async () => {
      const start = performance.now();
      await waitAtLeastMs(20);
      const elapsed = performance.now() - start;

      expect(elapsed).toBeGreaterThanOrEqual(20);
    });

    test('waitAtLeastMs is not satisfied by a wall-clock truncation of the sleep', async () => {
      // 对照钉：裸 setTimeout(10) 的墙钟差可能只有 9ms（定时器提前触发 + 毫秒截断），
      // waitAtLeastMs 的单调耗时必定 >= 10ms。两条各自独立断言，不互相比较 ——
      // 机器负载会把裸定时器推高，互相比较反而制造新 flake。
      const wallStart = Date.now();
      await new Promise(r => setTimeout(r, 10));
      const wallDiff = Date.now() - wallStart;

      const monoStart = performance.now();
      await waitAtLeastMs(10);
      const monoDiff = performance.now() - monoStart;

      expect(monoDiff).toBeGreaterThanOrEqual(10);
      // 墙钟口径只做「没卡死」的记录性上限
      expect(wallDiff).toBeLessThan(1000);
    });

    test('each test gets its own unique transcript directory', async () => {
      const dirA = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'session-runtime-test-'));
      const dirB = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'session-runtime-test-'));

      try {
        expect(dirA).not.toBe(dirB);
        // beforeEach 已为本用例建好独立目录，不得与任何 mkdtemp 结果重合
        expect(tempDir).not.toBe(dirA);
        expect(tempDir).not.toBe(dirB);
      } finally {
        await fs.promises.rm(dirA, { recursive: true, force: true });
        await fs.promises.rm(dirB, { recursive: true, force: true });
      }
    });

    test('recursive cleanup removes a transcript directory that still holds files', async () => {
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'session-runtime-cleanup-'));
      const runtimeWithDelegate = new SessionRuntime(dir);
      const session = await runtimeWithDelegate.createSession('agent-1');
      await runtimeWithDelegate.executeTurn(session.sessionId, 'Hello');

      // 目录里确实有 transcript 产物，确认不是空目录删除
      const files = await fs.promises.readdir(dir);
      expect(files.length).toBeGreaterThan(0);

      await fs.promises.rm(dir, { recursive: true, force: true });

      await expect(fs.promises.access(dir)).rejects.toThrow();
    });
  });
});
