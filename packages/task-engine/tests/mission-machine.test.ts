import {
  CLI_CRASH_BUT_GATES_GREEN,
  CLI_CRASH_FAILURE_CODES,
  GATE_SEMANTIC_FAILURE_CODES,
  IDLE_TIMEOUT_FAILURE_CODE,
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  cliCrashReviewReason,
  collectNewlyUnlocked,
  createMission,
  dropSettledMissions,
  findMissingDependencies,
  isDependencyStatusSatisfied,
  isMissionUnlocked,
  isTerminalPhase,
  missionDispositionForTaskFailure,
  missionBlocksTaskMount,
  missionHarvestDecision,
  missionSettleDecision,
  missionSettleEvidenceNote,
  missionTerminalMountRejection,
  missionWithdrawDecision,
  missionHoldNote,
  nextAutoReassignUnit,
  normalizeBrief,
  normalizeDependsOn,
  renameMission,
  resolveMissionDependencies,
  shortMissionId,
  SPAWN_FAILED_FAILURE_CODE,
  type MissionAction,
  type MissionPhase,
  type MissionView,
} from '@stratix-rts/task-engine';

function missionAt(phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1', title: 'mission', unitIds: ['unit_1'], createdAt: 1, phase, ...patch,
  };
}

describe('mission brief and state machine', () => {
  it('normalizes brief fields and omits an empty brief', () => {
    expect(normalizeBrief({ requirements: ' goal ', acceptance: ' ', deliverables: ' report ' }))
      .toEqual({ requirements: 'goal', deliverables: 'report' });
    expect(normalizeBrief({ constraints: ' ' })).toBeUndefined();
    expect(createMission({
      id: 'm', title: 't', unitIds: [], createdAt: 1, brief: { acceptance: ' ' },
    })).toEqual({ id: 'm', title: 't', unitIds: [], createdAt: 1, phase: 'draft' });
  });

  it('normalizes dependencies without changing the legacy limits', () => {
    expect(normalizeDependsOn(['a', 'a', '', 'self', 'b'], 'self')).toEqual(['a', 'b']);
    expect(normalizeDependsOn([], 'self')).toBeUndefined();
    const many = Array.from({ length: 100 }, (_, index) => `m${index}`);
    expect(normalizeDependsOn(many, 'self')).toHaveLength(MAX_MISSION_DEPENDENCIES);
  });

  it('walks draft -> pending -> confirmed -> running -> awaiting_review -> done', () => {
    let current = missionAt('draft', { unitIds: [] });
    const actions: readonly MissionAction[] = [
      { type: 'assign', unitIds: ['u1'] }, { type: 'decide', decision: 'accept' },
      { type: 'start' },
      { type: 'settle' },
      { type: 'complete' },
    ];
    for (const action of actions) current = applyMissionAction(current, action).next;
    expect(current.phase).toBe('done');
    expect(isTerminalPhase(current.phase)).toBe(true);
  });

  // @since task_1797009318241_10：done 只认复核后的显式关闭 —— 任务完成回报只到 awaiting_review。
  it('settle moves running -> awaiting_review and only awaiting_review can be completed', () => {
    const running = missionAt('running');
    const settled = applyMissionAction(running, { type: 'settle' });
    expect(settled.next.phase).toBe('awaiting_review');
    expect(settled.changed).toBe(true);

    // 验收条目 1：待复核不是终态（isActivePhase 口径：非终态即在办）。
    expect(isTerminalPhase('awaiting_review')).toBe(false);
    // 验收条目 1：待复核**不可移除**（canRemoveMission 仍只认 draft / pending）。
    expect(canRemoveMission(missionAt('awaiting_review'))).toBe(false);

    // 验收条目 3：running 上直接 complete 是非法迁移（空收尾关单的闸门）。
    expect(applyMissionAction(running, { type: 'complete' }).error).toBe('illegal-transition');
    // 验收条目 3：待复核上 complete 才放行。
    expect(applyMissionAction(settled.next, { type: 'complete' }).next.phase).toBe('done');
    // settle 只认 running（其它相位一律非法迁移）。
    for (const phase of ['draft', 'pending', 'confirmed', 'awaiting_review'] as const) {
      expect(applyMissionAction(missionAt(phase), { type: 'settle' }).error)
        .toBe('illegal-transition');
    }
  });

  // @since task_1797009318241_10：返修回路 —— 待复核上继续派任务拉回 running。
  it('reopen moves awaiting_review -> running and is rejected elsewhere', () => {
    const awaiting = missionAt('awaiting_review');
    const reopened = applyMissionAction(awaiting, { type: 'reopen' });
    expect(reopened.next.phase).toBe('running');
    expect(reopened.changed).toBe(true);
    for (const phase of ['draft', 'pending', 'confirmed', 'running', 'done', 'cancelled'] as const) {
      expect(applyMissionAction(missionAt(phase), { type: 'reopen' }).error).toBe('illegal-transition');
    }
  });

  it('models automatic reassignment limits without changing the review phase vocabulary', () => {
    let current = missionAt('awaiting_review');
    for (let index = 1; index <= 3; index += 1) {
      const retried = applyMissionAction(current, { type: 'retry-automatic', limit: 3 });
      expect(retried.next).toMatchObject({ phase: 'running', automaticReassignCount: index });
      current = applyMissionAction(retried.next, { type: 'settle' }).next;
    }
    const limited = applyMissionAction(current, { type: 'retry-limit', limit: 3 });
    expect(limited.next).toMatchObject({
      phase: 'awaiting_review',
      automaticReassignCount: 3,
      automaticReassignLimit: 3,
      manualReviewReason: 'automatic-reassign-limit',
    });
    expect(applyMissionAction(limited.next, { type: 'retry-automatic', limit: 3 }).error)
      .toBe('illegal-transition');
    const released = applyMissionAction(limited.next, { type: 'release-manual-review' });
    expect(released.next.phase).toBe('running');
    expect(released.next.manualReviewReason).toBeUndefined();
    expect(released.next.automaticReassignCount).toBe(3);
  });

  it('keeps reassignment, rejection and cancellation behavior unchanged', () => {
    const pending = missionAt('pending');
    expect(applyMissionAction(pending, { type: 'assign', unitIds: ['u2'] }).next.unitIds).toEqual(['u2']);
    expect(applyMissionAction(pending, { type: 'assign', unitIds: [] }).next.phase).toBe('draft');
    expect(applyMissionAction(pending, { type: 'decide', decision: 'reject' }).next.phase).toBe('cancelled');
    expect(applyMissionAction(missionAt('running'), { type: 'cancel' }).next.phase).toBe('cancelled');
  });

  it('rejects illegal transitions and all terminal actions by reference', () => {
    expect(applyMissionAction(missionAt('draft'), { type: 'decide', decision: 'accept' }).error)
      .toBe('illegal-transition');
    expect(applyMissionAction(missionAt('pending'), { type: 'start' }).error).toBe('illegal-transition');
    expect(applyMissionAction(missionAt('confirmed'), { type: 'complete' }).error).toBe('illegal-transition');
    expect(applyMissionAction(missionAt('running'), { type: 'complete' }).error).toBe('illegal-transition');
    for (const phase of ['done', 'cancelled'] as const) {
      const current = missionAt(phase);
      for (const action of [{ type: 'cancel' }, { type: 'complete' }, { type: 'start' }] as const) {
        expect(applyMissionAction(current, action)).toEqual({
          next: current, changed: false, error: 'illegal-transition',
        });
      }
    }
  });

  it('treats an equivalent assignment as unchanged', () => {
    const current = missionAt('pending', { unitIds: ['u1', 'u2'] });
    expect(applyMissionAction(current, { type: 'assign', unitIds: ['u2', 'u1', 'u1'] }))
      .toEqual({ next: current, changed: false });
  });

  it('bounds checkpoints and protects terminal history', () => {
    let current = missionAt('running');
    for (let index = 0; index < MAX_MISSION_CHECKPOINTS + 1; index += 1) {
      current = appendMissionCheckpoint(current, `n${index}`, index).next;
    }
    expect(current.checkpoints).toHaveLength(MAX_MISSION_CHECKPOINTS);
    expect(current.checkpoints?.[0].note).toBe('n1');
    expect(appendMissionCheckpoint(missionAt('done'), 'late', 1).changed).toBe(false);
    expect(renameMission(missionAt('running'), ' new ').next.title).toBe('new');
    expect(renameMission(missionAt('cancelled'), 'new').changed).toBe(false);
    expect(canRemoveMission(missionAt('draft'))).toBe(true);
    expect(canRemoveMission(missionAt('running'))).toBe(false);
    expect(dropSettledMissions([missionAt('done'), missionAt('running')], 1)[0].phase).toBe('running');
  });
});

describe('mission dependencies and instance isolation', () => {
  it('centralizes LRA completion aliases and cancelled dependency settlement', () => {
    for (const status of ['completed', 'success', 'finalized', 'done', 'cancelled']) {
      expect(isDependencyStatusSatisfied(status)).toBe(true);
    }
    for (const status of ['pending', 'running', 'failed', 'skipped']) {
      expect(isDependencyStatusSatisfied(status)).toBe(false);
    }
  });

  it('resolves terminal, missing and self dependencies with the existing semantics', () => {
    const target = missionAt('pending', { dependsOn: ['done', 'running', 'gone'] });
    const all = [missionAt('done', { id: 'done' }), missionAt('running', { id: 'running' })];
    expect(findMissingDependencies(target, all)).toEqual(['running']);
    expect(isMissionUnlocked(target, all)).toBe(false);
    expect(isMissionUnlocked(missionAt('pending', { dependsOn: ['gone'] }), [])).toBe(true);
    const self = missionAt('pending', { id: 'self', dependsOn: ['self'] });
    expect(isMissionUnlocked(self, [self])).toBe(false);
  });

  it('does not resolve dependencies across instances and coalesces legacy rows to sandbox', () => {
    const target = missionAt('pending', { id: 'a', instanceId: 'wsp_a', dependsOn: ['dep'] });
    const foreign = missionAt('running', { id: 'dep', instanceId: 'wsp_b' });
    expect(resolveMissionDependencies(target, [foreign])).toEqual([{
      id: 'dep', shortId: 'dep', title: null, phase: null, satisfied: true,
    }]);
    const legacy = missionAt('pending', { id: 'legacy', dependsOn: ['legacy-dep'] });
    const running = missionAt('running', { id: 'legacy-dep' });
    expect(isMissionUnlocked(legacy, [running])).toBe(false);
  });

  it('collects only newly unlocked dependents', () => {
    const before = [missionAt('running', { id: 'dep' }), missionAt('pending', { id: 'm', dependsOn: ['dep'] })];
    const after = [missionAt('done', { id: 'dep' }), before[1]];
    expect(collectNewlyUnlocked(before, after, 'dep').map((mission) => mission.id)).toEqual(['m']);
    expect(collectNewlyUnlocked(after, after, 'dep')).toEqual([]);
    expect(shortMissionId('mission_123_4')).toBe('mission_4');
  });
});

// task_1797096446632_29：基础设施相位失败 ⇒ 编组任务**不**被连带取消。
describe('mission disposition on task failure', () => {
  it('holds the mission for workspace creation failures (infrastructure phase)', () => {
    expect(missionDispositionForTaskFailure('workspace_unavailable')).toBe('hold');
  });

  it('holds the mission for zero-change delivery so it can be reassigned', () => {
    expect(missionDispositionForTaskFailure('zero_change')).toBe('hold');
  });

  // task_1797691693486_44：CLI 拉起失败（车道起不来）归**基础设施相位** ⇒ 编组任务不连带 cancel。
  it('holds the mission for spawn failures (the lane could not start the CLI)', () => {
    expect(missionDispositionForTaskFailure(SPAWN_FAILED_FAILURE_CODE)).toBe('hold');
    expect(missionDispositionForTaskFailure('spawn_failed')).toBe('hold');
    // 未知码不放行成 hold（fail-closed：只有名单里的码才 hold）。
    expect(missionDispositionForTaskFailure('spawn_failed_typo')).toBe('abort');
  });

  it('never treats spawn failures as a CLI crash (the crash-rejudge enum stays untouched)', () => {
    // 合同硬要求：崩溃改判**禁碰** spawn_failed —— CLI 压根没起来 ⇒ 无进程可崩 ⇒ 无验尸现场。
    expect(CLI_CRASH_FAILURE_CODES.has(SPAWN_FAILED_FAILURE_CODE)).toBe(false);
    // 带崩溃标注也**不**改判成 awaiting_review（hold 优先，编组留在原相位等重派）。
    expect(missionDispositionForTaskFailure(SPAWN_FAILED_FAILURE_CODE, CLI_CRASH_BUT_GATES_GREEN))
      .toBe('hold');
    expect(cliCrashReviewReason(SPAWN_FAILED_FAILURE_CODE, {
      status: 'passed', failureCode: null, changes: ['src/feature.ts'],
    })).toBeNull();
  });

  it('writes one shared hold trail for every hold code (lane failure included)', () => {
    // 车道拉起失败 ⇒ 留痕写明「车道拉起失败」与「可对同一编组任务重派」。
    const spawnNote = missionHoldNote({
      code: SPAWN_FAILED_FAILURE_CODE,
      taskId: 'task_spawn_1',
      missionId: 'mission_spawn_1',
    });
    expect(spawnNote).toContain('基础设施相位失败');
    expect(spawnNote).toContain('车道拉起失败');
    expect(spawnNote).toContain('可对同一编组任务重派');
    expect(spawnNote).toContain('task_spawn_1');
    expect(spawnNote).toContain('mission_spawn_1');
    // 工作区不可用档逐字不变（既有口径的钉子）。
    expect(missionHoldNote({
      code: 'workspace_unavailable',
      taskId: 'task_ws_1',
      missionId: 'mission_ws_1',
    })).toContain('工作区未建出来');
  });

  it('keeps the abort disposition for every other failure code', () => {
    // 防回归钉子：worker 干砸了（交付门不过 / CLI 报错 / 超时 …）照旧中止编组任务。
    //   （idle_timeout 已移出本名单：它是通道病，走 reassign —— 见下一个用例。）
    for (const code of ['task_failed', 'verification_failed', 'write_scope_violation',
      'cli_error', 'nonzero_exit', 'timeout', 'aborted',
      'restart_interrupted', 'character_unbound', 'rejected']) {
      expect(missionDispositionForTaskFailure(code)).toBe('abort');
    }
    // 没有分类码（null）也是既有口径。
    expect(missionDispositionForTaskFailure(null)).toBe('abort');
    // 未知码不放行成 hold（fail-closed：只有名单里的码才 hold）。
    expect(missionDispositionForTaskFailure('workspace_unavailable_typo')).toBe('abort');
  });

  it('reassigns the mission on idle_timeout channel failures', () => {
    // 通道病（task_1797464840163_27）：idle_timeout = 执行体判死零产出 —— 那不是这单做砸了，
    //   是通道死了 ⇒ reassign（编组不整单 cancelled，落 awaiting_review 记一次自动改道）。
    expect(missionDispositionForTaskFailure(IDLE_TIMEOUT_FAILURE_CODE)).toBe('reassign');
    // 内容类失败码逐字不变（防「顺手放宽」）。
    expect(missionDispositionForTaskFailure('timeout')).toBe('abort');
    expect(missionDispositionForTaskFailure('rate_limited')).toBe('abort');
    expect(missionDispositionForTaskFailure('task_failed')).toBe('abort');
    // 基础设施相位与零改动交付仍 hold（既有名单零变更）。
    expect(missionDispositionForTaskFailure('workspace_unavailable')).toBe('hold');
    expect(missionDispositionForTaskFailure('zero_change')).toBe('hold');
    // null / 未知码仍 abort（既有口径零变更）。
    expect(missionDispositionForTaskFailure(null)).toBe('abort');
    expect(missionDispositionForTaskFailure('idle_timeout_typo')).toBe('abort');
    // 崩溃改判优先于通道病改道：idle_timeout 不在崩溃类枚举里，即便带标注也不改判。
    expect(missionDispositionForTaskFailure(IDLE_TIMEOUT_FAILURE_CODE, CLI_CRASH_BUT_GATES_GREEN))
      .toBe('reassign');
  });

  it('applies the settle-channel-reassign mission action', () => {
    // running → awaiting_review，记一次自动改道。
    const first = applyMissionAction(missionAt('running'), { type: 'settle-channel-reassign', limit: 3 });
    expect(first.changed).toBe(true);
    expect(first.next.phase).toBe('awaiting_review');
    expect(first.next.automaticReassignCount).toBe(1);
    expect(first.next.automaticReassignLimit).toBe(3);
    expect(first.next.manualReviewReason).toBeUndefined();
    // 第二次：计数累加，仍未达限。
    const second = applyMissionAction(first.next, { type: 'settle-channel-reassign', limit: 3 });
    expect(second.next.phase).toBe('awaiting_review');
    expect(second.next.automaticReassignCount).toBe(2);
    // 第三次（达限）：落转人工章，相位仍是 awaiting_review —— **不是 cancelled**。
    const third = applyMissionAction(second.next, { type: 'settle-channel-reassign', limit: 3 });
    expect(third.next.phase).toBe('awaiting_review');
    expect(third.next.automaticReassignCount).toBe(3);
    expect(third.next.manualReviewReason).toBe('automatic-reassign-limit');
    // 达限待人工上重复改道 ⇒ 拒绝（改道账不许盖过转人工的章）。
    expect(applyMissionAction(third.next, { type: 'settle-channel-reassign', limit: 3 }).error)
      .toBe('illegal-transition');
  });
});

// task_1797268131392_88：崩溃类绿验尸改判（cli_crash_but_gates_green）——
//   唯一判据在引擎侧：崩溃类分类码 + 验尸真门禁绿 + 交付非空 ⇒ 受信标注 ⇒ 处置 awaiting_review。
describe('cli crash adjudication on green post-mortem', () => {
  const greenPostMortem = {
    status: 'passed' as const, failureCode: null, changes: ['src/feature.ts'],
  };

  it('pins the crash enum to exactly the two transport crash codes', () => {
    // 逐个列明依据（合同要求）：nonzero_exit = CLI 进程异常退出；cli_error = transport/适配器报错。
    // 两者正是既有 postMortem 触发面 —— 崩溃类与「可验尸」是同一集合。
    expect([...CLI_CRASH_FAILURE_CODES].sort()).toEqual(['cli_error', 'nonzero_exit']);
  });

  it('keeps gate-semantic failure codes out of the crash enum', () => {
    // 合同硬要求：门禁语义类 failureCode 一律不进崩溃枚举（否则等于用崩溃改判覆盖门禁红）。
    for (const code of GATE_SEMANTIC_FAILURE_CODES) {
      expect(CLI_CRASH_FAILURE_CODES.has(code)).toBe(false);
    }
    // 两组互斥（将来有人往崩溃枚举里加码时，这条断言会先红）。
    for (const code of CLI_CRASH_FAILURE_CODES) {
      expect(GATE_SEMANTIC_FAILURE_CODES.has(code)).toBe(false);
    }
  });

  it('grants the trusted annotation only for crash + green post-mortem + non-empty delivery', () => {
    expect(cliCrashReviewReason('nonzero_exit', greenPostMortem)).toBe(CLI_CRASH_BUT_GATES_GREEN);
    expect(cliCrashReviewReason('cli_error', greenPostMortem)).toBe(CLI_CRASH_BUT_GATES_GREEN);
  });

  it('refuses the annotation for gate-semantic codes and other failure paths', () => {
    // 门禁语义类：真门禁红是「不通过」的结论，崩溃改判不许覆盖它。
    for (const code of GATE_SEMANTIC_FAILURE_CODES) {
      expect(cliCrashReviewReason(code, greenPostMortem)).toBeNull();
    }
    // 门禁红（status failed）⇒ 无标注。
    expect(cliCrashReviewReason('nonzero_exit', { ...greenPostMortem, status: 'failed' }))
      .toBeNull();
    // 红门禁带码：status 过了但 failureCode 非空 ⇒ 仍然不算「真门禁绿」（显式判全，不靠下游不变量）。
    expect(cliCrashReviewReason('nonzero_exit', { ...greenPostMortem, failureCode: 'verification_failed' }))
      .toBeNull();
    // 空交付 ⇒ 无交付物可复核 ⇒ 无标注。
    expect(cliCrashReviewReason('nonzero_exit', { ...greenPostMortem, changes: [] })).toBeNull();
    // 没有验尸证据 ⇒ 保守不改判。
    expect(cliCrashReviewReason('nonzero_exit', null)).toBeNull();
    // 未知 / 空分类码 ⇒ 无标注。
    expect(cliCrashReviewReason(null, greenPostMortem)).toBeNull();
    expect(cliCrashReviewReason('task_failed', greenPostMortem)).toBeNull();
  });

  it('routes only trusted crash annotations to awaiting_review', () => {
    for (const code of ['nonzero_exit', 'cli_error']) {
      expect(missionDispositionForTaskFailure(code, CLI_CRASH_BUT_GATES_GREEN)).toBe('awaiting_review');
    }
    // 门禁语义类即便带标注也不改判（标注不该单方面决定编组相位）。
    for (const code of GATE_SEMANTIC_FAILURE_CODES) {
      expect(missionDispositionForTaskFailure(code, CLI_CRASH_BUT_GATES_GREEN)).not.toBe('awaiting_review');
    }
    // 其余失败路径逐字照旧（无标注 ⇒ abort / hold）。
    expect(missionDispositionForTaskFailure('nonzero_exit')).toBe('abort');
    expect(missionDispositionForTaskFailure('cli_error')).toBe('abort');
    expect(missionDispositionForTaskFailure('zero_change', CLI_CRASH_BUT_GATES_GREEN)).toBe('hold');
    expect(missionDispositionForTaskFailure('workspace_unavailable', CLI_CRASH_BUT_GATES_GREEN)).toBe('hold');
    // 伪造的标注值（不是受信字面量）不放行。
    expect(missionDispositionForTaskFailure('nonzero_exit', 'crash')).toBe('abort');
    expect(missionDispositionForTaskFailure('nonzero_exit', '')).toBe('abort');
  });
});

// mission_1796755167290_8（治理口径 B）：pending 编组任务不可被挂 mission_id 角色 ——
// 校验前移、零副作用拒收；判据只有 missionBlocksTaskMount 一份，工具侧接线只调它。
describe('pending mission blocks mission_id task mount', () => {
  it('blocks the mount on an unconfirmed (pending) mission', () => {
    // 事故形状（2026-12-09 02:38，master 1363a9c3）：mission_1796739446230_10 未 confirm
    // 就被挂了收尾任务 task_1796754678899_10；任务 completed 后板上仍停在 pending。
    expect(missionBlocksTaskMount('pending')).toBe(true);
  });

  it('keeps every legal mount path open (draft / confirmed / running / awaiting_review / terminal)', () => {
    // running 挂载是常态；awaiting_review 挂载是返修回路（reopen）；draft 可先挂单再给名单；
    // 终态挂载不归这道闸（存在性 / 终态另有各自的拒绝口径）。
    for (const phase of [
      'draft', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled',
    ] as const) {
      expect(missionBlocksTaskMount(phase)).toBe(false);
    }
  });

  it('leaves the phase machine untouched: settle still rejects pending (no new edge, none removed)', () => {
    // 口径 B 的契约底线：相位机迁移规则不新增不删除 —— pending 上 settle（任务完成回报）
    // 仍是非法迁移，闸门拦在挂载之前，回报无路可走的局面从源头不存在。
    const pending = missionAt('pending');
    expect(applyMissionAction(pending, { type: 'settle' })).toMatchObject({
      changed: false,
      error: 'illegal-transition',
    });
  });
});

// task_1797877176498_81（方案①：拒收）：终态（done / cancelled）编组任务同样不可被挂
// mission_id 角色 —— 终态没有「任务终态回报」的迁移边（settle 只认 running），检查点也对
// 终态拒写 ⇒ 交付与回报无处可落（task_1797861844521_48 实证：m68 22:37 被连坐取消后
// 22:45 仍受理挂载）。方案②（要求显式 reopen）不取：相位机没有终态 → 非终态的迁移边。
describe('terminal mission blocks mission_id task mount', () => {
  it('rejects mounting onto a cancelled mission (m68 incident shape)', () => {
    const verdict = missionTerminalMountRejection('cancelled');
    expect(verdict).not.toBeNull();
    expect(verdict?.code).toBe('mission_terminal_cancelled');
    expect(verdict?.label).toContain('cancelled');
    expect(verdict?.hint).toContain('stratix_mission_create');
  });

  it('rejects mounting onto a done mission', () => {
    const verdict = missionTerminalMountRejection('done');
    expect(verdict).not.toBeNull();
    expect(verdict?.code).toBe('mission_terminal_done');
    expect(verdict?.label).toContain('done');
  });

  it('keeps every non-terminal phase mountable (pending handled by the pending gate)', () => {
    for (const phase of [
      'draft', 'pending', 'confirmed', 'running', 'awaiting_review',
    ] as const) {
      expect(missionTerminalMountRejection(phase)).toBeNull();
    }
  });

  it('matches the phase-machine terminal word list exactly (isTerminalPhase)', () => {
    // 判据与相位机共用一份终态词表：isTerminalPhase 判真 ⇔ 本守卫拒收，两处不漂。
    for (const phase of [
      'draft', 'pending', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled',
    ] as const) {
      expect(missionTerminalMountRejection(phase) !== null).toBe(isTerminalPhase(phase));
    }
  });

  it('leaves the phase machine untouched: terminal stays rejected for settle (no new edge, none removed)', () => {
    // 口径 B 的契约底线（与 pending 闸同款）：相位机迁移规则不新增不删除 ——
    //   终态上 settle（任务完成回报）仍是非法迁移；闸门拦在挂载之前，
    //   「回报无路可走」的局面从源头不存在，终态历史也不改写。
    for (const phase of ['done', 'cancelled'] as const) {
      expect(applyMissionAction(missionAt(phase), { type: 'settle' })).toMatchObject({
        changed: false,
        error: 'illegal-transition',
      });
    }
  });
});

// mission_1797317009199_101（确认撤回）：confirmed → pending 的受控回退 —— 相位机只认 confirmed，
// 「名下有没有未结算的挂载任务」这道守门在 manager 层（相位机不知道 tasks）。
// @since task_1798201273578_35：裁决表加 pending 分支 —— pending 且**零挂载**（建单后未派工）
//   ⇒ 直接撤单（pending → cancelled，留墓碑）；pending 有挂载 / 缺事实仍拒（fail-closed）。
describe('withdraw-confirm rewinds confirmed -> pending', () => {
  it('moves confirmed back to pending (no new phase value, reversible edge)', () => {
    const confirmed = missionAt('confirmed');
    const step = applyMissionAction(confirmed, { type: 'withdraw-confirm' });
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    // 落点必须是既有 pending 相位 —— 词表一个字没加。
    expect(step.next.phase).toBe('pending');
    // task_1798201273578_35：confirmed 的既有语义**不回归** —— 撤回确认仍是可逆回退
    // （回 pending、可再次 confirm、不留终态墓碑），不被 pending 分支的撤单语义带跑。
    expect(isTerminalPhase(step.next.phase)).toBe(false);
    // 其余字段原样保留（回退不是重置：检查点 / 预算 / 标签都还在）。
    expect(step.next.id).toBe(confirmed.id);
    expect(step.next.unitIds).toEqual(confirmed.unitIds);
  });

  it('task_1798201273578_35: pending + zero mounted tasks can be withdrawn (建单后未派工 → 撤单留墓碑)', () => {
    // 死路（真机：mission_1798087854415_7 一类纯报告类单）：pending 相位上「父会话代跑」的
    // 编组单没有任何挂载凭据（口径 B：pending 的编组任务不可被挂 mission_id 角色 ⇒ 零挂载
    // = 从未派工），而 complete 只认 awaiting_review ⇒ 旧口径下既关不掉、也撤不回，
    // 逼父会话「confirm 占 WIP 再 withdraw」两步绕（两步回原地，等于没走）。
    const pending = missionAt('pending');
    const step = applyMissionAction(pending, { type: 'withdraw-confirm', mountedTaskCount: 0 });
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    // 落点是**既有** cancelled 相位（墓碑：这条单建了但从未派工、被撤了）—— 词表一个字没加。
    expect(step.next.phase).toBe('cancelled');
    expect(isTerminalPhase(step.next.phase)).toBe(true);
    // 撤单不是重置：brief / 名单 / 检查点都原样保留（留痕得住来龙去脉）。
    expect(step.next.id).toBe(pending.id);
    expect(step.next.unitIds).toEqual(pending.unitIds);
  });

  it('task_1798201273578_35: pending with mounted tasks stays put (名下有活儿不许撤)', () => {
    // 与 running 同一条纪律：已开工的活儿不跟着撤；有挂载（含缺省 = 没喂事实）一律非法迁移。
    for (const mountedTaskCount of [1, 3, undefined]) {
      expect(
        applyMissionAction(missionAt('pending'), { type: 'withdraw-confirm', mountedTaskCount })
      ).toMatchObject({ changed: false, error: 'illegal-transition' });
    }
    // 相位纹丝不动（拒了就是拒了，不半途改相位）。
    const rejected = applyMissionAction(missionAt('pending'), { type: 'withdraw-confirm', mountedTaskCount: 2 });
    expect(rejected.next.phase).toBe('pending');
  });

  it('task_1797796910300_1: rewinds a running mission with zero mounted tasks back to pending', () => {
    // 缺口：confirm 是 decide+start 合并迁移 —— start 被车道熔断拒后 decide 已生效，
    // 编组任务停在 running 且名下零挂载；旧口径「撤回只认 confirmed」让这单既派不出
    // 又撤不回，白占在制名额。零挂载 running 是同一张既有回退边（→ pending）。
    const running = missionAt('running');
    const step = applyMissionAction(running, { type: 'withdraw-confirm', mountedTaskCount: 0 });
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    expect(step.next.phase).toBe('pending');
    // 词表不变：落点是既有 pending，其余字段原样保留。
    expect(step.next.id).toBe(running.id);
    expect(step.next.unitIds).toEqual(running.unitIds);
  });

  it('task_1797796910300_1: running with mounted tasks stays put (work does not rewind)', () => {
    // 已开工的活儿不跟着回退：有挂载（含缺省 = 没喂事实）一律非法迁移。
    for (const mountedTaskCount of [1, 3, undefined]) {
      expect(
        applyMissionAction(missionAt('running'), { type: 'withdraw-confirm', mountedTaskCount })
      ).toMatchObject({ changed: false, error: 'illegal-transition' });
    }
  });

  it('rejects withdraw-confirm on every other phase (pending needs the explicit zero-mount fact)', () => {
    // pending 分支（@since task_1798201273578_35）只认「有意喂事实的零挂载」——
    //   这里没喂 mountedTaskCount ⇒ 按「账未结算」处理（fail-closed）⇒ 仍是非法迁移。
    for (const phase of ['draft', 'pending', 'awaiting_review', 'done', 'cancelled'] as const) {
      expect(applyMissionAction(missionAt(phase), { type: 'withdraw-confirm' })).toMatchObject({
        changed: false,
        error: 'illegal-transition',
      });
    }
  });

  it('missionWithdrawDecision: the ruling table in one place (manager feeds the facts)', () => {
    // confirmed 一律放行（与挂载无关 —— 挂载守门另行在 manager）。
    expect(missionWithdrawDecision({ phase: 'confirmed' })).toBe('yes');
    expect(missionWithdrawDecision({ phase: 'confirmed', mountedTaskCount: 2 })).toBe('yes');
    // running 只认零挂载；没喂事实按「未结算」处理（fail-closed，宁拒不放）。
    expect(missionWithdrawDecision({ phase: 'running', mountedTaskCount: 0 })).toBe('yes');
    expect(missionWithdrawDecision({ phase: 'running', mountedTaskCount: 1 })).toBe('no');
    expect(missionWithdrawDecision({ phase: 'running' })).toBe('no');
    // pending 只认零挂载（建单后未派工，@since task_1798201273578_35）；同样 fail-closed。
    expect(missionWithdrawDecision({ phase: 'pending', mountedTaskCount: 0 })).toBe('yes');
    expect(missionWithdrawDecision({ phase: 'pending', mountedTaskCount: 1 })).toBe('no');
    expect(missionWithdrawDecision({ phase: 'pending' })).toBe('no');
    // 其余相位不认。
    for (const phase of ['draft', 'awaiting_review', 'done', 'cancelled'] as const) {
      expect(missionWithdrawDecision({ phase })).toBe('no');
    }
  });

  it('keeps the machine reversible: pending -> confirm -> withdraw -> confirm again', () => {
    // 可逆性：撤回不进终态、不留墓碑 —— 回到 pending 后同一个决定可以再做一遍。
    const pending = missionAt('pending');
    const confirmed = applyMissionAction(pending, { type: 'decide', decision: 'accept' }).next;
    expect(confirmed.phase).toBe('confirmed');
    const rewound = applyMissionAction(confirmed, { type: 'withdraw-confirm' }).next;
    expect(rewound.phase).toBe('pending');
    const again = applyMissionAction(rewound, { type: 'decide', decision: 'accept' }).next;
    expect(again.phase).toBe('confirmed');
  });

  // @since task_1797474456779_50（通道病自动改道「真换道」）：派单入口的下一拍选人纯函数。
  describe('nextAutoReassignUnit', () => {
    const everyoneOnline = (): boolean => true;

    it('picks the next available unit in mission order, skipping the just-failed character', () => {
      // 编组顺序 unit_a（刚失败）→ unit_b：跳过 a 选 b（「下一优先 unit」= unitIds 顺序第一个可接者）。
      const mission = missionAt('awaiting_review', {
        unitIds: ['unit_a', 'unit_b'],
        automaticReassignCount: 1,
        automaticReassignLimit: 3,
      });
      expect(
        nextAutoReassignUnit(mission, { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toEqual({ characterId: 'b', unitId: 'unit_b' });
      // 失败角色不在编组名单里（占位 / 其他副本）⇒ 不用跳，顺序第一个可接者就是它。
      expect(
        nextAutoReassignUnit(mission, { failedCharacterId: 'zz', isCharacterAvailable: everyoneOnline })
      ).toEqual({ characterId: 'a', unitId: 'unit_a' });
      // unit id 不带 `unit_` 前缀（不映射到角色）⇒ 跳过，不硬派给它。
      const withStray = missionAt('awaiting_review', {
        unitIds: ['stray', 'unit_b'],
        automaticReassignCount: 1,
        automaticReassignLimit: 3,
      });
      expect(
        nextAutoReassignUnit(withStray, { failedCharacterId: null, isCharacterAvailable: everyoneOnline })
      ).toEqual({ characterId: 'b', unitId: 'unit_b' });
    });

    it('does not reassign when the limit is reached or the count is zero', () => {
      const base = { unitIds: ['unit_a', 'unit_b'] };
      // 达限那拍相位机已落 manualReviewReason（转人工）——两道闸各挡各的，这里验计数道。
      expect(
        nextAutoReassignUnit(missionAt('awaiting_review', {
          ...base, automaticReassignCount: 3, automaticReassignLimit: 3,
        }), { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toBeNull();
      // 普通复核（计数 0）：这一拍待复核不是通道病记的账，不改道。
      expect(
        nextAutoReassignUnit(missionAt('awaiting_review', {
          ...base, automaticReassignCount: 0, automaticReassignLimit: 3,
        }), { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toBeNull();
      // 相位不在 awaiting_review（running = 已有新任务在手）⇒ 不改道。
      expect(
        nextAutoReassignUnit(missionAt('running', {
          ...base, automaticReassignCount: 1, automaticReassignLimit: 3,
        }), { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toBeNull();
    });

    it('does not reassign past a manual review stamp, and refuses unavailable units instead of forcing one', () => {
      const base = { unitIds: ['unit_a', 'unit_b'], automaticReassignCount: 1, automaticReassignLimit: 3 };
      // 转人工的章在位（达限落章 / 人工复核挂起）⇒ 只等人，不许再自动派。
      expect(
        nextAutoReassignUnit(missionAt('awaiting_review', {
          ...base, manualReviewReason: 'automatic-reassign-limit',
        }), { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toBeNull();
      // 下一 unit 离线 ⇒ null（保持待复核，不硬派）。
      const offline = new Set(['b']);
      expect(
        nextAutoReassignUnit(missionAt('awaiting_review', {
          ...base, unitIds: ['unit_a', 'unit_b'],
        }), {
          failedCharacterId: 'a',
          isCharacterAvailable: (id) => !offline.has(id),
        })
      ).toBeNull();
      // 空编组（unitIds 空）⇒ 没有人可派。
      expect(
        nextAutoReassignUnit(missionAt('awaiting_review', {
          unitIds: [], automaticReassignCount: 1, automaticReassignLimit: 3,
        }), { failedCharacterId: 'a', isCharacterAvailable: everyoneOnline })
      ).toBeNull();
    });
  });
});

describe('harvest-complete · 收割收尾（@since task_1797829722931_18）', () => {
  it('pending 且有并回事实 ⇒ 关单（done，既有终态词，不添新相位）', () => {
    const step = applyMissionAction(missionAt('pending'), {
      type: 'harvest-complete',
      mergedDeliveryCount: 2,
    });
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    expect(step.next.phase).toBe('done');
    expect(step.next.id).toBe('mission_1');
    expect(step.next.unitIds).toEqual(['unit_1']);
  });

  it('判据单源 missionHarvestDecision：pending + count>0 才放行，没喂事实 fail-closed', () => {
    expect(missionHarvestDecision({ phase: 'pending', mergedDeliveryCount: 1 })).toBe('yes');
    expect(missionHarvestDecision({ phase: 'pending', mergedDeliveryCount: 0 })).toBe('no');
    // 没喂事实 = 没证据：宁关不了不空关。
    expect(missionHarvestDecision({ phase: 'pending' })).toBe('no');
    // 其余相位不认 —— running 有活儿在跑属 cancel 的领地；awaiting_review 走 complete。
    for (const phase of ['draft', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled'] as const) {
      expect(missionHarvestDecision({ phase, mergedDeliveryCount: 3 })).toBe('no');
    }
  });

  it('count=0 / 缺事实 ⇒ 拒（illegal-transition，不空关）', () => {
    expect(
      applyMissionAction(missionAt('pending'), { type: 'harvest-complete', mergedDeliveryCount: 0 })
    ).toMatchObject({ changed: false, error: 'illegal-transition' });
    expect(
      applyMissionAction(missionAt('pending'), { type: 'harvest-complete' })
    ).toMatchObject({ changed: false, error: 'illegal-transition' });
  });

  it('running / awaiting_review 等相位 ⇒ 拒（动作只开 pending 一条边）', () => {
    for (const phase of ['draft', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled'] as const) {
      expect(
        applyMissionAction(missionAt(phase), { type: 'harvest-complete', mergedDeliveryCount: 2 })
      ).toMatchObject({ changed: false, error: 'illegal-transition' });
    }
  });
});

// mission_1798134155778_25（进待复核必带凭据）：进待复核（awaiting_review）这件事在编组履历上
//   必须留下**凭据** —— 名下挂载任务记录（任务 id），或聚合放行证据（decompose 父单：子单已全部结算）；
//   两者都没有（零挂载）时也必须**明写「零挂载」**，不许静默躺在待复核里。
//   真机双例：mission_1798065268677_3 / mission_1798087854245_4 —— 编组任务躺在待复核，
//   板上看不出它凭什么在这儿，父会话只能走「外部落账 → 显式关单」的兜底。
//   判据单源 = missionSettleDecision / missionSettleEvidenceNote（@stratix-rts/task-engine）。
describe('进待复核的任务凭据（@since mission_1798134155778_25）', () => {
  it('判据单源 missionSettleDecision：挂载任务记录>0 或聚合证据 ⇒ 有凭据', () => {
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 1 })).toBe('yes');
    // 名下有任务但已终态 —— 任务**仍是**挂载记录（它是这次回报的凭据）⇒ 照样有凭据。
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 3 })).toBe('yes');
    // 零挂载且无聚合证据 ⇒ 没有凭据。
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 0 })).toBe('no');
    // 没喂事实 = 没凭据（宁不说有，不空说有）。
    expect(missionSettleDecision({ phase: 'running' })).toBe('no');
    // 聚合放行：decompose 父单名下本来就没有角色任务（那是形态，不是缺口）。
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 0, aggregateSettled: true })).toBe('yes');
    // 其余相位不认 —— settle 只开 running 这一条边。
    for (const phase of ['draft', 'pending', 'confirmed', 'awaiting_review', 'done', 'cancelled'] as const) {
      expect(missionSettleDecision({ phase, mountedTaskCount: 3 })).toBe('no');
    }
  });

  it('凭据留痕文案：挂载任务记录 ⇒ 点名任务 id；零挂载 ⇒ 明写零挂载', () => {
    expect(missionSettleEvidenceNote({
      decision: 'yes',
      mountedTaskIds: ['task_a', 'task_b'],
    })).toContain('task_a');
    const zero = missionSettleEvidenceNote({ decision: 'no', mountedTaskIds: [] });
    expect(zero).toContain('零挂载');
    expect(zero).toContain('awaiting_review');
  });

  it('放行口径不动：running 上 settle 仍落 awaiting_review（既有相位机契约逐字不变）', () => {
    // @since task_1797009318241_10：任务完成回报只到待复核，收尾留痕由 core 侧落。
    // 本单只加「凭据留痕」，不改迁移规则 —— 既有夹具（零挂载 running 编组可落待复核）不受影响。
    const step = applyMissionAction(missionAt('running'), { type: 'settle' });
    expect(step.changed).toBe(true);
    expect(step.next.phase).toBe('awaiting_review');
  });
});
