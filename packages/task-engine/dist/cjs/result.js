"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EMPTY_TASK_RESULT_CHANGES = exports.RESTART_RECONCILED_FAILURE_PREFIX = exports.RESTART_RECONCILED_FAILURE_CODE = exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX = exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE = exports.ZERO_CHANGE_FAILURE_PREFIX = exports.ZERO_CHANGE_FAILURE_CODE = exports.WORKSPACE_UNAVAILABLE_FAILURE_CODE = void 0;
exports.taskResultTiming = taskResultTiming;
exports.taskFailureCode = taskFailureCode;
exports.taskVerificationCounts = taskVerificationCounts;
function trustedTimestamp(value, now) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= now
        ? value
        : null;
}
/** 只投影 Stratix 任务记录的时间；worker 输出不是输入，也不能覆盖这些字段。 */
function taskResultTiming(record, now = Date.now()) {
    const referenceNow = Number.isSafeInteger(now) && now >= 0 ? now : 0;
    const queuedAt = trustedTimestamp(record.createdAt, referenceNow);
    const startedAt = trustedTimestamp(record.startedAt, referenceNow);
    const completedAt = trustedTimestamp(record.endedAt, referenceNow);
    return {
        queuedAt,
        startedAt,
        completedAt,
        durationMs: startedAt !== null && completedAt !== null && completedAt >= startedAt
            ? completedAt - startedAt
            : null,
    };
}
/**
 * 工作区创建失败（**基础设施相位**）的分类码（@since task_1797096446632_29）。
 *
 * why 单列一个常量：这条码被三处读 —— ① result.ts 的前缀表（人话 → 码）；
 *   ② mission-machine.ts 的编组处置判定（hold = 不连带 cancel）；
 *   ③ app 侧 task-service 的收尾分流。三处共用同一份定义，不各写一个字面量。
 */
exports.WORKSPACE_UNAVAILABLE_FAILURE_CODE = 'workspace_unavailable';
/** 挂单任务相对基线没有非空合并 diff 时的失败分类码。 */
exports.ZERO_CHANGE_FAILURE_CODE = 'zero_change';
exports.ZERO_CHANGE_FAILURE_PREFIX = '零改动交付';
/** worker 正常结束回合，但只有自动 WIP、没有 worker 提交与报告时的任务级失败分类码。 */
exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE = 'turn_ended_without_delivery';
exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX = '回合提前结束';
/** 开机对账确认任务无法续接或交还队列时的任务级失败分类码。 */
exports.RESTART_RECONCILED_FAILURE_CODE = 'reconciled_after_restart';
exports.RESTART_RECONCILED_FAILURE_PREFIX = '重启对账判死';
/**
 * 失败任务 → 失败分类码（**分类码**，不是任务相位；相位词表不变）。
 *
 * why 靠 output 的人话前缀判定：失败原因文本是各写入方的人话，前缀表把「人话」映射成
 *   机器可辨的码（下游分流用）。**前缀即判据** —— 写入方只要在 output 头部放对前缀，
 *   分类码就自动对；没放对 ⇒ 落成泛化的 task_failed。
 * why 顺序安全：匹配锚定在串首（startsWith），且表内任一前缀都不是另一个的前缀
 *   ⇒ 表内次序不影响判定结果；新前缀只与既有前缀**互不为前缀**即可安全加入。
 */
function taskFailureCode(record) {
    if (record.status === 'cancelled')
        return 'cancelled';
    if (record.status !== 'failed')
        return null;
    const output = record.output;
    const prefixes = [
        [exports.ZERO_CHANGE_FAILURE_PREFIX, exports.ZERO_CHANGE_FAILURE_CODE],
        [exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX, exports.TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE],
        [exports.RESTART_RECONCILED_FAILURE_PREFIX, exports.RESTART_RECONCILED_FAILURE_CODE],
        ['写范围越界', 'write_scope_violation'],
        ['交付验证失败', 'verification_failed'],
        ['交付证据不完整', 'delivery_evidence_incomplete'],
        ['空闲超时', 'idle_timeout'],
        ['输出预算耗尽', 'output_budget_exceeded'],
        ['CLI 拉起失败', 'spawn_failed'],
        // 「隔离工作区创建失败」前缀 = **基础设施相位**失败（@since task_1797096446632_29）：
        //   工作区（git worktree）建不出来 —— 分支已被占用 / 基点不可达 / 目录不可写。
        //   why 单列一档：那不是 worker 干砸了，是干活的地方没腾出来 ⇒ 编组任务**不连带 cancel**
        //   （判据见 mission-machine.ts 的 missionDispositionForTaskFailure）。
        //   顺序安全：匹配锚定在串首且带「：」，本前缀与表内其余前缀**互不为前缀**
        //   （「隔离工作区创建失败」既不是别的前缀、别的也不是它的前缀）⇒ 表内次序不影响判定。
        ['隔离工作区创建失败', exports.WORKSPACE_UNAVAILABLE_FAILURE_CODE],
        ['执行超时', 'timeout'],
        ['CLI 异常退出', 'nonzero_exit'],
        ['CLI 报错', 'cli_error'],
        ['CLI 触发上游限流', 'rate_limited'],
        // 「重启中断：」前缀 = 开机对账把 running 行落成 failed 时的中断原因（@since task_1797093090600_11 · S1）。
        // why 挨着「已中断」放：两者都是「人话可辨的中断码」——「已中断」= 人工停止（既有 aborted 口径不动），
        //   「重启中断」= 网关重启打断（新增分类码）；相邻放便于对照，且顺序**不影响**判定
        //   （匹配锚定串首 + 两个前缀互不为前缀）。
        ['重启中断', 'restart_interrupted'],
        ['已中断', 'aborted'],
    ];
    for (const [label, code] of prefixes) {
        if (output.startsWith(`${label}：`))
            return code;
    }
    if (output.includes('未绑定 CLI agent'))
        return 'character_unbound';
    if (output.includes('CLI 未安装'))
        return 'agent_not_installed';
    if (output.includes('未找到该角色的档案'))
        return 'unknown_character';
    if (output.includes('当前离线'))
        return 'character_offline';
    if (output === '计划被驳回')
        return 'rejected';
    return 'task_failed';
}
function total(matches, index = 1) {
    let found = false;
    let sum = 0;
    for (const match of matches) {
        const value = Number(match[index]);
        if (!Number.isSafeInteger(value))
            continue;
        found = true;
        sum += value;
    }
    return found ? sum : null;
}
const JEST_TESTS_SUMMARY_LINE = /^[^\S\n]*Tests:[^\n]*$/gm;
const JEST_SUMMARY_HAS_COUNTS = /\b\d+\s+(?:passed|failed|skipped|pending)\b/i;
function taskVerificationCounts(text) {
    const matchesIn = (source, word) => [
        ...source.matchAll(new RegExp(`\\b(\\d+)\\s+${word}\\b`, 'gi')),
    ];
    // 同一条 Jest 日志里 `Test Suites:` 与 `Tests:` 都含 "N passed"，把套件数无差别求和会把
    // 套件数混进用例数（真实事故：59+833=892）。只要出现带计数的 Jest `Tests:` 汇总行，
    // passed/failed/skipped 就只从该行投影；多条汇总行（多次运行拼接的日志）取最后一条。
    const summaryLine = [...text.matchAll(JEST_TESTS_SUMMARY_LINE)]
        .map((match) => match[0])
        .filter((line) => JEST_SUMMARY_HAS_COUNTS.test(line))
        .pop();
    const source = summaryLine ?? text;
    return {
        passed: total(matchesIn(source, 'passed')),
        failed: total(matchesIn(source, 'failed')),
        skipped: total(matchesIn(source, '(?:skipped|pending)')),
    };
}
exports.EMPTY_TASK_RESULT_CHANGES = { files: [], untracked: [] };
