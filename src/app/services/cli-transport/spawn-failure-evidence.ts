/**
 * 文件职责：**启动失败（spawn failure）死因信封** —— 非 0 退出时把「为什么死的」拼成一条
 *   **有界**的失败原因（@since task_1797188376878_3）。
 *
 * 输入：CLI 的 stderr 全文（**未经截断**）+ 退出码 + 失败时刻。
 * 输出：一条失败原因文本（transport 的 error 事件 message）。
 * 禁止事项：
 *   1. 改写「失败归类」—— 失败码仍由 runtime 决定（限流 / 退出码翻译 / 诊断各占各的通道）；
 *   2. 碰限流留证 —— 限流路径**根本不经过这里**（runtime 在 nonzero_exit 之前就采纳限流并返回），
 *      限流 evidence 的既有截断口径（RATE_LIMIT_EVIDENCE_MAX_CHARS = 500）一字不动；
 *   3. 无界 —— 正文有硬上限（perf：一条失败原因不许把会话行撑爆）。
 *
 * ============ 为什么要有这个模块（真机事故链）============
 * 事故（2026-12-14 00:33，task_1797180017116_22）：minimax worker 起跑 5 秒即死，
 *   死因信封里只剩 200 码点：
 *     「CLI 异常退出：mise WARN tracking config: failed to ln -sf <路径>…」
 *   —— stderr 里**真正的退出根因**（第二行 `mcode exec failed: … EROFS: read-only file system …`）
 *   被整段丢掉，返修的人只能靠猜。
 *
 * 证据丢在哪（三段接力，每段都"看起来有界"）：
 *   ① 传输层：error.message = stderr 尾巴（MAX_STDERR_TAIL = 2000 码点）
 *      —— stderr 超过 2000 码点时**首行**先丢；
 *   ② app 层：给它加前缀「CLI 异常退出：」（app/services/task-service.ts 的 ERROR_LABELS）；
 *   ③ 会话层（core/session/machine.ts）：failed 事件的 reason 按 MAX_SESSION_TASK_SUMMARY_LEN
 *      = **200 码点**封顶 —— **不带留证行（`上游原文：`）的失败原因一律 200**，
 *      ⇒ 首行之外的一切（根因）都没了，session.log 与 rescue 工件里也只有那半句。
 *
 * ============ 本模块的口径（只补启动失败类的证据窗）============
 *   - reason = **完整首行** + **stderr 尾部有界摘录**（证据窗 ≤ 2000 码点）+ **时间戳** + **退出码**；
 *   - 摘录那一行用 core 的留证前缀（`上游原文：`）起头 ⇒ core 认得这是**留证类失败原因**
 *     ⇒ 走 2000 档而不是 200 档 ⇒ 证据**完整落进 session.log 的 failed 事件与 rescue 工件**；
 *   - 短 stderr ⇒ **原样透传**（逐字不变）：短失败原因本来就塞得下 200 档，补窗只会多一层
 *     包装文案，还会打乱「失败原因里只剩框架提示 ⇒ 通道级瞬态」那档归类
 *     （stratix-gateway/service/cc-channel.ts 的 classifyCcChannelFailure）；
 *   - 限流路径不经过这里 ⇒ 限流留证的既有截断口径一字不动。
 */

import { SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER } from '../../../core/session/types';

import {
  DEATH_OUTPUT_LABEL,
  formatDeathEvidenceLine,
  formatDeathOutputLines,
  type DeathEvidence,
} from './death-evidence';
import { OOMD_CONCLUSION_LABEL, type OomdKillEvidence } from './oomd-kill-evidence';

/**
 * 启动失败死因信封的**证据窗**上限（码点）。
 *
 * why 2000：与 core/session 的 MAX_SESSION_FAILED_REASON_LEN(2000) 同一档 ——
 *   带留证行（`上游原文：`）的失败原因走那一档（core/session/types.ts），
 *   这里把启动失败的 stderr 证据也按同一档封顶 ⇒ 两个端口径一致（各写一个数必然漂移）。
 */
export const MAX_SPAWN_FAILURE_EVIDENCE_CHARS = 2000;

/**
 * 补证据窗的**触发阈值**（码点）：stderr 短于此 ⇒ 失败原因原样透传（逐字不变）。
 *
 * why 要有阈值（而不是一律补窗）：
 *   ① 短 stderr 的失败原因整个塞得进会话的 200 档（core 的 MAX_SESSION_TASK_SUMMARY_LEN），
 *      本来就不会丢 ⇒ 补窗只是多一层包装文案；
 *   ② 一律补窗会打乱**失败归类**——「失败原因里只剩框架提示 ⇒ 通道级瞬态」那档
 *      （stratix-gateway/service/cc-channel.ts）靠「去掉提示行后还剩不剩东西」判断，
 *      补窗加的头部会让它把通道级瞬态误判成任务级失败。
 */
export const SPAWN_FAILURE_EVIDENCE_THRESHOLD = 200;

/**
 * 给上层留的余量（码点）：app 层的失败原因前缀（「CLI 异常退出：」那一档 ≈ 9 码点）
 *   + 收尾通知（工作区结算 / 验尸门禁那一行，≤ 250 码点）。
 *
 * why 要留：core 的证据窗 2000 码点是**从头截**（capText）⇒ 死因信封正文必须比它更短，
 *   否则被截掉的是**尾部**（stderr 最后那几行 —— 根因通常就在那儿）。
 */
const SPAWN_FAILURE_OVERHEAD_RESERVE = 320;

/** 死因信封正文（transport 层 error.message）的上限（码点）。 */
export const MAX_SPAWN_FAILURE_BODY_CHARS =
  MAX_SPAWN_FAILURE_EVIDENCE_CHARS - SPAWN_FAILURE_OVERHEAD_RESERVE;

/** 首行上限（码点）—— 首行是「上下文那一句」，不是正文；超长就截并标明（不许静默丢）。 */
const MAX_SPAWN_FAILURE_FIRST_LINE_CHARS = 400;

/** 尾部省略标记的**预算**（码点）—— 标记本身带字数，实际长度 ≤ 该值 ⇒ 预算一次算清。 */
const ELISION_RESERVE = 24;

/** 首行段的标签。 */
const FIRST_LINE_LABEL = '首行：';

/** 尾部摘录段的标签 —— **必须**与 core 的留证前缀逐字相同（core 据此放行 2000 档）。 */
const TAIL_LABEL = SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER;

/** 造死因信封的入参。 */
export interface SpawnFailureReasonInput {
  /** CLI 二进制名（stderr 为空时的兜底文案用）。 */
  readonly binary: string;
  /** 退出码（非 0）。 */
  readonly exitCode: number;
  /** CLI 的 stderr 全文（**未经截断**）—— 首行与尾部摘录都从这里取。 */
  readonly stderr: string;
  /** 失败时刻（epoch 毫秒）—— 信封里的时间戳。 */
  readonly failedAt: number;
  /**
   * **死亡证据**（@since task_1797237493981_51）—— 信号死亡时带（信号名 / 来源判定 /
   *   存活时长 / 死前输出）；普通非 0 退出**不带**（⇒ 既有信封逐字不变）。
   *
   * why 只有信号死亡才带：普通非 0 退出的既有信封（首行 + stderr 尾部）逐字不变，
   *   失败归类（gateway 的 classifyCcChannelFailure）与截断口径都不受影响；
   *   而「exit=143」这种信号死亡的既有 reason 只有一个数字 ——
   *   正是本单事故（2026-12-14 16:32，task_1797235389754_46）的形态。
   */
  readonly death?: DeathEvidence | null;
  /**
   * **oomd 根因证据**（@since task_1797812985830_6 · mission_1797810656313_32）——
   *   exit ∈ [128,192]（信号死亡族）时带上：结论句进失败原因
   *   （「worker cgroup 被 systemd-oomd 以内存压力击杀：…」/「读不到 oomd 证据（…）」）。
   *
   * why 需要：真机两单（task_1797807603173_21 / task_1797807627021_23）交付全绿却被
   *   systemd-oomd 以内存压力杀掉 —— 任务面只有「exit=137」，根因要人肉翻 journal。
   *   读不到证据时**如实说读不到**（本模块不编造）。
   *
   * 其它退出码 ⇒ 不给（null / 缺省）⇒ 既有信封**逐字不变**。
   */
  readonly oomd?: OomdKillEvidence | null;
}

/**
 * 造**启动失败死因信封**（@since task_1797188376878_3）—— 非 0 退出时的那条失败原因。
 *
 * 口径：
 *   - stderr 为空 ⇒ 没有证据可留 ⇒ 退回既有兜底文案「<binary> 退出码 <code>」（逐字不变）；
 *   - stderr 短（≤ {@link SPAWN_FAILURE_EVIDENCE_THRESHOLD} 码点）⇒ 原样透传（逐字不变）：
 *     既有断言、失败归类、限流通道都不受本模块影响；
 *   - stderr 长 ⇒ 补证据窗：**完整首行** + **尾部有界摘录** + 时间戳 + 退出码，
 *     尾部那一行用 core 的留证前缀起头 ⇒ core 放行 2000 档（不再 200 档拦腰截断）。
 *
 * @param input 入参（见 {@link SpawnFailureReasonInput}）。
 * @returns 失败原因文本（≤ {@link MAX_SPAWN_FAILURE_BODY_CHARS} 码点，除非 stderr 本来就短）。
 */
export function buildSpawnFailureReason(input: SpawnFailureReasonInput): string {
  // —— oomd 根因段（@since task_1797812985830_6）——
  //   有证据才挂（调用方只在 exit ∈ [128,192] 时给）⇒ 其它退出码的既有信封逐字不变。
  const oomdSection =
    input.oomd !== undefined && input.oomd !== null
      ? `${OOMD_CONCLUSION_LABEL}${input.oomd.conclusion}`
      : '';
  // —— 信号死亡（@since task_1797237493981_51）——
  //   走「死亡证据」信封：既有记录格式（信封头 + 段 + 留证行）不变，只是多挂一段
  //   「死亡证据 + 死前输出」。普通非 0 退出**不走这里**（既有信封逐字不变）。
  if (input.death !== undefined && input.death !== null) {
    return buildDeathEnvelope(input, input.death, oomdSection);
  }
  const stderr = input.stderr.trim();
  // stderr 为空 ⇒ 没有证据可留（不编造）：退回既有兜底文案。
  if (stderr.length === 0) {
    const fallback = `${input.binary} 退出码 ${input.exitCode}`;
    return oomdSection.length > 0 ? `${fallback}\n${oomdSection}` : fallback;
  }
  // 短 stderr ⇒ 原样透传（零变化钉子：既有文案、既有归类、既有断言都不动）。
  //   例外：带了 oomd 根因证据 ⇒ 追加那一行（根因不能被「透传」吞掉）。
  if (stderr.length <= SPAWN_FAILURE_EVIDENCE_THRESHOLD) {
    return oomdSection.length > 0 ? `${stderr}\n${oomdSection}` : stderr;
  }

  const header = `启动失败留证 ts=${new Date(input.failedAt).toISOString()} exit=${input.exitCode}`;
  const firstLineFull = stderr.split('\n', 1)[0] ?? '';
  const firstLineKept =
    firstLineFull.length <= MAX_SPAWN_FAILURE_FIRST_LINE_CHARS
      ? firstLineFull
      : `${firstLineFull.slice(0, MAX_SPAWN_FAILURE_FIRST_LINE_CHARS)}…（首行超长，已截）`;

  // 尾部摘录的**最大**预算（先按「没有首行段」算 ⇒ 尾部能拿到最多）。
  const oomdBudget = oomdSection.length > 0 ? oomdSection.length + 1 : 0;
  const maxTailBudget =
    MAX_SPAWN_FAILURE_BODY_CHARS -
    header.length -
    1 -
    TAIL_LABEL.length -
    ELISION_RESERVE -
    oomdBudget;

  // 首行**已经落在尾部摘录里**（stderr 整体塞得下）⇒ 不再单列一段：
  //   同一段证据抄两遍只会白占预算（真机上就是 mise WARN 那行出现两次）。
  const candidateTail =
    maxTailBudget > 0 ? stderr.slice(stderr.length - maxTailBudget) : '';
  const firstLineInsideTail = firstLineFull.length > 0 && candidateTail.includes(firstLineFull);

  const tailBudget = firstLineInsideTail
    ? maxTailBudget
    : Math.max(0, maxTailBudget - (firstLineKept.length + FIRST_LINE_LABEL.length + 1));
  const dropped = stderr.length - tailBudget;
  const elision = dropped > 0 ? `…（前略 ${dropped} 码点）` : '';
  const tail = tailBudget > 0 ? stderr.slice(stderr.length - tailBudget) : '';

  const sections = [header];
  if (!firstLineInsideTail) sections.push(`${FIRST_LINE_LABEL}${firstLineKept}`);
  if (oomdSection.length > 0) sections.push(oomdSection);
  sections.push(`${TAIL_LABEL}${elision}${tail}`);
  const body = sections.join('\n');
  // 兜底闸：预算算错时也不许越界（正常路径到不了这里 —— 上面已把标签/换行都算进预算）。
  return body.length <= MAX_SPAWN_FAILURE_BODY_CHARS
    ? body
    : body.slice(0, MAX_SPAWN_FAILURE_BODY_CHARS);
}

/**
 * 「异常退出留证」的信封头（@since task_1797237493981_51）——
 *   与既有的「启动失败留证」**同族但不同名**：既有那个说的是「拉起来就死了」，
 *   这个说的是「跑着跑着被信号杀了」—— 标签不能说谎（证据的第一要件是准确）。
 */
const DEATH_ENVELOPE_LABEL = '异常退出留证';

/** stderr 尾部摘录给留的**最小**预算（码点）—— 死前输出与死因判定优先。 */
const DEATH_TAIL_RESERVE = 400;

/**
 * 造**信号死亡**的死因信封（@since task_1797237493981_51）。
 *
 * 段序（与既有信封同族）：
 *   1. 信封头：`异常退出留证 ts=<ISO> exit=<退出码>`；
 *   2. `死亡证据：signal=… 来源=… 存活=… 死前输出=N 条`（四要素齐全）；
 *   3. `oomd 结论：…`（@since task_1797812985830_6 · 有 oomd 根因证据时才有这一段）——
 *      真机两单就是被 systemd-oomd 以内存压力杀的，根因必须落在失败原因里；
 *   4. `死前输出：` + 死前最后 N 条原文（编号列出）；
 *   5. `上游原文：` + stderr 尾部有界摘录（**必须**用 core 的留证前缀 ——
 *      core 据此放行 2000 档 ⇒ 整份证据一字不丢地落进 session.log 的 failed 事件）。
 *
 * why 段 4 保留 stderr 尾部：信号死亡前 CLI 打在 stderr 上的最后几行
 *   （如「shutting down」）常是唯一的现场线索。
 */
function buildDeathEnvelope(
  input: SpawnFailureReasonInput,
  death: DeathEvidence,
  oomdSection: string
): string {
  const stderr = input.stderr.trim();
  const header = `${DEATH_ENVELOPE_LABEL} ts=${new Date(input.failedAt).toISOString()} exit=${input.exitCode}`;
  const evidenceLine = formatDeathEvidenceLine(death);

  // —— 预算：先给「死前输出」段留够（≥10 条），剩下的给 stderr 尾部 ——
  //   oomd 根因段（@since task_1797812985830_6）**先扣掉**：它是根因，
  //   比 stderr 尾巴更该留在失败原因里。
  const tailReserve = Math.min(stderr.length, DEATH_TAIL_RESERVE);
  const oomdBudget = oomdSection.length > 0 ? oomdSection.length + 1 : 0;
  const outputBudget =
    MAX_SPAWN_FAILURE_BODY_CHARS -
    header.length -
    1 -
    evidenceLine.length -
    1 -
    DEATH_OUTPUT_LABEL.length -
    1 -
    1 -
    TAIL_LABEL.length -
    ELISION_RESERVE -
    tailReserve -
    oomdBudget;
  const outputSection =
    death.lastOutput.length > 0
      ? formatDeathOutputLines(death.lastOutput, Math.max(0, outputBudget))
      : '';

  const sections: string[] = [header, evidenceLine];
  // —— oomd 根因段（@since task_1797812985830_6）：紧跟死亡证据行（根因优先于现场输出）——
  if (oomdSection.length > 0) sections.push(oomdSection);
  if (outputSection.length > 0) sections.push(`${DEATH_OUTPUT_LABEL}\n${outputSection}`);

  // —— stderr 尾部摘录（与既有信封同一段、同一留证前缀 ⇒ core 走 2000 档）——
  const head = sections.join('\n');
  const tailBudget =
    MAX_SPAWN_FAILURE_BODY_CHARS - head.length - 1 - TAIL_LABEL.length - ELISION_RESERVE;
  const tail = tailBudget > 0 && stderr.length > 0 ? stderr.slice(stderr.length - tailBudget) : '';
  const dropped = stderr.length - tail.length;
  const elision = dropped > 0 ? `…（前略 ${dropped} 码点）` : '';
  sections.push(`${TAIL_LABEL}${elision}${tail}`);
  const body = sections.join('\n');
  // 兜底闸：预算算错时也不许越界（正常路径到不了这里 —— 上面已把标签/换行都算进预算）。
  return body.length <= MAX_SPAWN_FAILURE_BODY_CHARS
    ? body
    : body.slice(0, MAX_SPAWN_FAILURE_BODY_CHARS);
}
