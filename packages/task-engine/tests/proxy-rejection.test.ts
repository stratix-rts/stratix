/**
 * 单测：代位拒收（task_1797772843838_10 · 拒收路径落地，方案 A）。
 *
 * 覆盖四个纯函数面：
 *   1. task-machine 的 reject 动作带 `by` ⇒ 落 rejectedBy（不给 `by` 不落键 —— 既有形状逐字不变）；
 *   2. isProxyRejectionExempted 四边界（completed + 在册 + 非活跃 ⇒ 豁免；其余三边全拒）；
 *   3. proxyRejectionOutput（reason 缺省标注 + 拒收方/活跃 driver 尾注）；
 *   4. taskFailureCode 对「父会话拒收」前缀的接线（proxy_rejected，且不在 hold/崩溃类名单 ——
 *      编组连坐走 abort，是方案 A 的落点）。
 *
 * 全部纯函数：不起 store、不碰总线（同 worker-result.test.ts 口径）。
 */

import {
  applyTaskAction,
  createQueuedTask,
  isTerminalTaskStatus,
  type TaskAction,
} from '../src/task-machine';
import type { CharacterTask } from '../src/types';
import {
  isProxyRejectionExempted,
  PROXY_REJECTED_FAILURE_CODE,
  PROXY_REJECTED_FAILURE_PREFIX,
  proxyRejectionOutput,
} from '../src/worker-result';
import { taskFailureCode } from '../src/result';
import {
  CLI_CRASH_FAILURE_CODES,
  missionDispositionForTaskFailure,
} from '../src/mission-machine';

function taskAt(status: CharacterTask['status'], patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    ...createQueuedTask({ id: 'task_1', characterId: 'character_1', prompt: 'implement', createdAt: 1 }),
    status,
    ...patch,
  };
}

describe('代位拒收（方案 A）', () => {
  describe('task-machine：reject 落 rejectedBy', () => {
    it('reject 带 by ⇒ rejectedBy 落盘', () => {
      const awaiting = applyTaskAction(taskAt('running'), {
        type: 'requestApproval', at: 2, plan: 'plan',
      }).next;
      const step = applyTaskAction(awaiting, { type: 'reject', at: 4, by: 'external:reviewer' });
      expect(step.changed).toBe(true);
      expect(step.next).toMatchObject({
        status: 'awaiting_approval',
        rejectedAt: 4,
        rejectedBy: 'external:reviewer',
      });
    });

    it('reject 不带 by ⇒ 不落 rejectedBy 键（既有形状逐字不变）', () => {
      const awaiting = applyTaskAction(taskAt('running'), {
        type: 'requestApproval', at: 2, plan: 'plan',
      }).next;
      const step = applyTaskAction(awaiting, { type: 'reject', at: 4 });
      expect(step.changed).toBe(true);
      expect(step.next).toMatchObject({ status: 'awaiting_approval', rejectedAt: 4 });
      expect('rejectedBy' in step.next).toBe(false);
    });
  });

  describe('task-machine：proxyReject 受控终态开口', () => {
    it('completed → failed：唯一放行的代位拒收迁移（rejectedBy 落契约）', () => {
      const done = taskAt('completed', { endedAt: 3, output: '交付了' });
      const step = applyTaskAction(done, {
        type: 'proxyReject', at: 9, reason: '父会话拒收：复核说不行；拒收方=a；活跃 driver=b', by: 'external:reviewer',
      });
      expect(step.changed).toBe(true);
      expect(step.next).toMatchObject({
        status: 'failed',
        endedAt: 9,
        rejectedBy: 'external:reviewer',
        output: '父会话拒收：复核说不行；拒收方=a；活跃 driver=b',
      });
      // 落点仍是终态：「终态不可迁出」的安全论证不破坏（不回到 queued/running）。
      expect(isTerminalTaskStatus(step.next.status)).toBe(true);
    });

    it('非 completed 相位一律拒（计划面 reject 一字不松，历史不改写）', () => {
      for (const status of ['queued', 'running', 'awaiting_approval', 'failed', 'cancelled'] as const) {
        const current = taskAt(status);
        const step = applyTaskAction(current, {
          type: 'proxyReject', at: 9, reason: 'x', by: 'external:reviewer',
        });
        expect(step).toEqual({ next: current, changed: false, error: 'illegal-transition' });
      }
    });

    it('空 reason ⇒ 落既有兜底文案（同 fail 口径）', () => {
      const done = taskAt('completed', { endedAt: 3, output: '交付了' });
      const step = applyTaskAction(done, { type: 'proxyReject', at: 9, reason: '', by: 'a' });
      expect(step.next).toMatchObject({ status: 'failed', output: '任务失败（未提供原因）' });
    });
  });

  describe('isProxyRejectionExempted：四边界', () => {
    it('completed + 在册 + 非活跃 caller ⇒ 豁免成立', () => {
      expect(isProxyRejectionExempted({
        status: 'completed',
        activeDriver: 'external:xunji',
        callerDriver: 'external:reviewer',
      })).toBe(true);
    });

    it('非 completed（awaiting_approval 计划面）⇒ 不豁免', () => {
      expect(isProxyRejectionExempted({
        status: 'awaiting_approval',
        activeDriver: 'external:xunji',
        callerDriver: 'external:reviewer',
      })).toBe(false);
    });

    it('活跃 driver 缺省占位（null）⇒ 不豁免（没有可代位的人）', () => {
      expect(isProxyRejectionExempted({
        status: 'completed',
        activeDriver: null,
        callerDriver: 'external:reviewer',
      })).toBe(false);
    });

    it('caller 就是活跃 driver ⇒ 不豁免（名册内裁决面本来就在）', () => {
      expect(isProxyRejectionExempted({
        status: 'completed',
        activeDriver: 'external:xunji',
        callerDriver: 'external:xunji',
      })).toBe(false);
    });
  });

  describe('proxyRejectionOutput：正文形状', () => {
    it('带 reason ⇒ 前缀 + reason + 拒收方/活跃 driver 尾注', () => {
      const output = proxyRejectionOutput('复核说方案不对', 'external:reviewer', 'external:xunji');
      expect(output).toBe(
        '父会话拒收：复核说方案不对；拒收方=external:reviewer；活跃 driver=external:xunji'
      );
    });

    it('空 reason ⇒ 落默认标注，不空转', () => {
      const output = proxyRejectionOutput('  ', 'external:reviewer', 'external:xunji');
      expect(output).toBe(
        '父会话拒收：未提供原因（默认标注：调用方未携带）；拒收方=external:reviewer；活跃 driver=external:xunji'
      );
    });

    it('正文以 PROXY_REJECTED_FAILURE_PREFIX 开头（分类码的钥匙）', () => {
      const output = proxyRejectionOutput('', 'a', 'b');
      expect(output.startsWith(PROXY_REJECTED_FAILURE_PREFIX)).toBe(true);
    });
  });

  describe('taskFailureCode：前缀接线', () => {
    it('failed + 「父会话拒收」前缀 ⇒ proxy_rejected', () => {
      const output = proxyRejectionOutput('验证没红，复核说不行', 'external:reviewer', 'external:xunji');
      expect(taskFailureCode({ status: 'failed', output })).toBe(PROXY_REJECTED_FAILURE_CODE);
    });

    it('非 failed 相位 ⇒ null（分类码只认失败）', () => {
      expect(taskFailureCode({ status: 'completed', output: '父会话拒收：x' })).toBeNull();
    });

    it('proxy_rejected 不在 hold 名单 ⇒ 编组连坐走 abort（方案 A 落点）', () => {
      // hold 名单未导出（模块私有）—— 走判据函数断言：hold 档的码可重派，
      // proxy_rejected 不在其中 ⇒ 判 abort（整单 cancelled 的连坐语义）。
      expect(missionDispositionForTaskFailure(PROXY_REJECTED_FAILURE_CODE, null)).toBe('abort');
    });

    it('proxy_rejected 不在崩溃类名单（不触发 CLI 崩溃改判）', () => {
      expect(CLI_CRASH_FAILURE_CODES.has(PROXY_REJECTED_FAILURE_CODE)).toBe(false);
    });
  });
});
