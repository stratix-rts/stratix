/**
 * 文件职责：**编组相位机契约**（hold 档 vs abort 档）的一致性 —— 失联探测 timeout 判死
 *   纳入可重派失败名单（@since task_1798398900664_22）之后的**包内契约**。
 *
 * why 这个文件落在 `packages/task-engine/src/__tests__/`：
 *   本单 SPEC 的验收命令第 3 条指名的就是这个路径
 *   （`npx jest --silent packages/task-engine/src/__tests__/mission-rollback-phase-consistency.test.ts`）——
 *   包内判据面的改动就在包内，契约测试也放在包内这一侧（根 jest 的 roots 需要把
 *   `<rootDir>/packages/task-engine/src` 纳进来才跑得到，见本单合同修订回执）。
 *
 * what 钉四件事：
 *   ① **包内分类码维逐字不变**：`idle_timeout` 仍判 `reassign`。
 *      why：本单**不在包内复制判据** —— 「登记处该任务有非空 WIP 快照」是一条**交付事实**，
 *      只有 src 侧 `failed-delivery-disposition.ts`（判据单源）拿得到；
 *      包内这一层（只有失败分类码）一个字不动 ⇒ 两处各写一份判据必然漂的老毛病不会复发。
 *   ② **包内 hold 档留痕对 `idle_timeout` 是实话**：写明「不连带中止 / 留在原相位」，
 *      **不写**「失败发生在干活之前」—— worker 明明干了活儿（登记处还留着非空 WIP 快照），
 *      那句话是假话（审计链不许说假话）。
 *   ③ **既有 hold 档文案逐字不变**（本单没顺手改别的档的措辞）。
 *   ④ **相位词表没多一格**：`hold` 不是新相位 —— 编组**留在原相位**，
 *      不落 `cancelled`（连坐）也不落 `pending`（改道）⇒ 相位机契约一个字没动。
 *
 * 禁止事项：不在本文件另写一份判据表 —— 判据只有实现里那一份（`../mission-machine.ts`）。
 */

import { describe, expect, it } from '@jest/globals';

import {
  IDLE_TIMEOUT_FAILURE_CODE,
  missionDispositionForTaskFailure,
  missionHoldNote,
} from '../src/mission-machine';
import { MISSION_PHASES } from '../src/types';

describe('编组相位机契约（hold 档 vs abort 档）· 失联探测 timeout 判死纳入可重派失败名单', () => {
  it('① 包内分类码维逐字不变：idle_timeout 仍判 reassign（新档不在包内复制）', () => {
    // 失联探测 timeout 判死的分类码字面量（包内单源）：`idle_timeout`。
    expect(IDLE_TIMEOUT_FAILURE_CODE).toBe('idle_timeout');
    // 包内这一层只认分类码 ⇒ 仍判 `reassign`（既有通道病改道档，逐字不变）。
    expect(missionDispositionForTaskFailure(IDLE_TIMEOUT_FAILURE_CODE)).toBe('reassign');
    expect(missionDispositionForTaskFailure(IDLE_TIMEOUT_FAILURE_CODE, null)).toBe('reassign');
    // 既有 hold 名单与兜底也逐字不变（包内这一层没被本单碰过）。
    expect(missionDispositionForTaskFailure('workspace_unavailable')).toBe('hold');
    expect(missionDispositionForTaskFailure('execution_body_lost')).toBe('hold');
    expect(missionDispositionForTaskFailure('nonzero_exit')).toBe('abort');
  });

  it('② 包内 hold 档留痕对 idle_timeout 是实话（不连带中止 / 留在原相位 / 不说假话）', () => {
    const note = missionHoldNote({
      code: IDLE_TIMEOUT_FAILURE_CODE,
      taskId: 'task_1798397072645_9',
      missionId: 'mission_1798370385200_16',
    });
    expect(note).toContain('不连带中止');
    expect(note).toContain('留在原相位');
    expect(note).toContain('失联探测');
    // 兜底文案「失败发生在干活之前」对这一码是**假话**（worker 干了 628 行活儿）⇒ 不许出现。
    expect(note).not.toContain('失败发生在干活之前');
    // 门禁字样（「基础设施相位失败」）也不许出现：这一档是通道病，不是基础设施相位失败。
    expect(note).not.toContain('基础设施相位失败');
  });

  it('③ 既有 hold 档文案逐字不变（本单没顺手改别的档的措辞）', () => {
    const spawnNote = missionHoldNote({
      code: 'spawn_failed',
      taskId: 'task_x',
      missionId: 'mission_y',
    });
    expect(spawnNote).toContain('基础设施相位失败');
    expect(spawnNote).toContain('失败发生在干活之前');
    const zeroNote = missionHoldNote({ code: 'zero_change', taskId: 'task_x', missionId: 'mission_y' });
    expect(zeroNote).toContain('零改动交付');
  });

  it('④ 相位词表：hold 处置档仍不是相位；halted 是 S3 T4 新增的挂起相位（八格）', () => {
    // 相位词表八格 —— `halted` 是本单（task_1798476695694_22 · §6 组 5）新增的**可逆挂起**相位
    //   （confirmed/running/awaiting_review ⇄ halted(resume)），与既有 `hold` **处置档**（任务
    //   failed 但编组留在原相位、不迁移）是两回事：hold 至今不是相位，词表里没有它的字。
    expect([...MISSION_PHASES]).toEqual([
      'draft',
      'pending',
      'confirmed',
      'running',
      'halted',
      'awaiting_review',
      'done',
      'cancelled',
    ]);
    // hold 档的语义（mission-machine.ts 的 abort / hold 两档注释）：
    //   「任务如实落 failed，但不把编组任务打成 cancelled —— 编组任务留在原相位（可重派 / 等上层重试）」。
    //   ⇒ `hold` 与 `abort` 两值仍在（词表没少一格），且 hold ≠ aborted。
    expect(missionDispositionForTaskFailure('workspace_unavailable')).not.toBe('abort');
  });
});
