/**
 * 文件职责：**service 进程内的本地 CLI agent 探测接线**（前后端分离 A4 / task_080）——
 *   探测本机装了哪些 CLI（claude / codex / kimi …），结果并入 WorldState.detectedAgents。
 * 输入：世界态持有者（CoreStore）+ 可选的执行器注入（单测用假 execFn）。
 * 输出：一个可停的探测句柄（逐条出结果 → 写 store）；已探到的结果快照；
 *   以及 Adapter Manifest 投影（task_217_03_01：内置七家，逐条随探测读回更新）；
 *   以及**探测档案**（@since task_1797894913622_12：逐条落盘 ⇒ auth 观测与逐阶段耗时 /
 *   降级路径在生产上可见；此前只有测试调用落盘器）。
 * 禁止事项：
 *   1. 自己写探测逻辑 —— 名单与判定口径只有一份，在 app/services/agent-detector.ts
 *      （渲染侧主进程与 service 侧共用同一份探测）；
 *   2. 在探测里 spawn 子进程 —— 命令执行一律经注入的 execFn（真实实现 = node-exec）；
 *   3. 阻塞启动 —— 探测逐条最坏 11×10s，**不得**挡住 boot：它在后台跑，
 *      结果边到边写 store（谁读状态谁看到最新快照）；
 *   4. 探测失败时假装「没装」以外的任何结论 —— 超时就是超时（status='timeout'），如实报。
 *
 * why 归 A4（接线单）：任务执行环的出队守门读 WorldState.detectedAgents（真相源 = store），
 *   渲染侧由主进程探测经 IPC 并入；service 进程里没有那条 IPC 链 ——
 *   不接探测，守门会判「该 CLI 未安装」并把任务直接 failed（如实失败，但不干活）。
 *   A2（task_078）把这条接线明确留给了 A4。
 *
 * @since v3.43（task_080 / service-split A4）。
 */

import {
  AGENT_DETECTION_TARGETS,
  detectAllAgents,
  type AgentProbeReadback,
  type AgentProbeRecord,
  type ExecFn,
} from '../../app/services/agent-detector';
import type { ExistsFn } from '../../app/services/agent-detector-auth';
import { tryPersistProbeRecord } from '../../app/services/agent-detector-record';
import {
  manifestForKind,
  withAuthObservation,
  withProbeFacts,
  type AdapterManifest,
} from '../../app/services/cli-transport/manifest';
import { createNodeExec } from '../../app/services/node-exec';
import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import type { CoreStore } from '../../core/store';
import { AGENT_KINDS, type BuiltinAgentKind, type DetectedAgent } from '../../core/types';

/** 探测句柄（可停、可等）。 */
export interface ServiceAgentDetection {
  /** 已探到的结果（逐条累加，顺序 = 名单顺序）。 */
  readonly results: readonly DetectedAgent[];
  /**
   * Adapter Manifest 投影（@since task_217_03_01）：内置七家，顺序恒与 AGENT_KINDS 一致。
   *
   * why 是**读侧投影**而不是新事实源：能力证据（drivability / machineEvents / …）与
   *   auth 状态完全来自 app/services/cli-transport/manifest.ts 的既有合同，
   *   这里只把**本机事实**（launch path / installSource / version / 诊断）用真实探测读回填进去。
   * why 只有七家：T2/T3 与自定义段没有 Adapter Manifest（静态证据表只盖内置七家），
   *   投影里绝不为它们编一条。
   */
  readonly manifests: readonly AdapterManifest[];
  /** 等这一轮探测跑完（测试用；生产不 await —— 探测不该挡住 boot）。 */
  wait(): Promise<void>;
  /** 停止后续探测（已在跑的那条由它自己的超时兜底）。幂等。 */
  stop(): void;
}

/** 探测接线的参数。 */
export interface ServiceAgentDetectionOptions {
  /** 命令执行器（单测注入假 execFn；缺省 = node-exec 的真实实现）。 */
  readonly execFn?: ExecFn;
  /** 单项超时（ms）。缺省 = 检测器自身的缺省（10s）。 */
  readonly timeoutMs?: number;
  /** 日志口。缺省 = console.log（与检测器缺省同一口径）。 */
  readonly logger?: (line: string) => void;
  /**
   * 探测档案的数据根（@since task_1797894913622_12）。
   *
   * 缺省 = `resolveRuntimePaths().dataDir`（与 gateway 组合根同一份）；档案落
   * `<dataDir>/agent-probes/<kind>.json`（一 kind 一文件 ⇒ 条数天然封顶）。
   *
   * why 单测默认不落盘：探测单测不传 dataDir，而单测环境（NODE_ENV=test）不该往用户真实
   * 数据目录写文件（仓库既有口径见 gateway/index.ts：NODE_ENV=test ⇒ 跳过生产自动动作）；
   * 显式传了 dataDir 的一律落（测试用临时目录）。
   */
  readonly dataDir?: string;
  /**
   * 认证观测的存在性判定器（单测注入假实现；缺省 = fs.existsSync）。
   * why 单独开这个口：认证观测读的是**用户家目录**——单测必须自足，绝不真碰真家目录。
   *
   * @since task_1797894913622_12：**单测环境（NODE_ENV=test）下缺省走封闭世界**
   *   （existsFn 恒 false / env 空）—— 见接线处的说明。
   */
  readonly existsFn?: ExistsFn;
  /** 认证观测的环境（只看变量**名**在不在，绝不读值）；缺省 = process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 认证观测的 home 目录（解析 `~/` 前缀）；缺省 = os.homedir()。 */
  readonly homeDir?: string;
}

/**
 * 起一轮后台探测，结果逐条并入 store。
 *
 * why 逐条写整份快照（而不是增量）：store 的 detectedAgents 语义是**整份替换**
 *   （core/store.ts 的 setDetectedAgents 注释）—— 读方不必自己拼两份真相。
 *   故这里维护一份累加表，每探到一条就把当前全量写回 store。
 */
export function startAgentDetection(
  store: CoreStore,
  options: ServiceAgentDetectionOptions = {}
): ServiceAgentDetection {
  const logger = options.logger ?? ((line: string): void => console.log(line));
  const execFn = options.execFn ?? createNodeExec();
  const controller = new AbortController();
  const results: DetectedAgent[] = [];
  // Adapter Manifest 投影（task_217_03_01）：初始 = 内置七家的 manifestForKind
  //   （静态能力证据 + 待填的本机事实）。Map 保插入序 ⇒ 取值顺序恒与 AGENT_KINDS 一致。
  const manifests = new Map<BuiltinAgentKind, AdapterManifest>(
    AGENT_KINDS.map((kind) => [kind, manifestForKind(kind)])
  );
  // 探测档案的数据根（@since task_1797894913622_12）：缺省与 gateway 组合根同一份。
  const persistDir = options.dataDir ?? resolveRuntimePaths().dataDir;
  // 单测环境（NODE_ENV=test）且没显式给 dataDir ⇒ 不落盘：单测不该往用户真实数据目录写文件
  //   （显式给了 dataDir 的一律落 —— 测试用临时目录，见选项注释）。
  const persistEnabled = options.dataDir !== undefined || process.env.NODE_ENV !== 'test';
  // 认证观测的输入（@since task_1797894913622_12）：显式注入优先；否则按环境取 ——
  //   **单测环境（NODE_ENV=test）走封闭世界**（existsFn 恒 false / env 空）：认证观测读的是
  //   **用户家目录**，单测必须自足（仓库纪律：见 cli-transport-compat-contract-p0.test.ts 的
  //   注入纪律「不真碰用户家目录（临时目录 + 注入 existsFn）」）——
  //   否则单测结论会随测试机的登录态漂移（同一台机器上「有 ~/.claude.json」与「没有」跑出不同结果）。
  //   生产（NODE_ENV 非 test）取真实家目录 / 真实环境变量名。
  const hermeticAuth = process.env.NODE_ENV === 'test';
  const authExistsFn: ExistsFn | undefined =
    options.existsFn ?? (hermeticAuth ? () => false : undefined);
  const authEnv: NodeJS.ProcessEnv | undefined = options.env ?? (hermeticAuth ? {} : undefined);

  const running = detectAllAgents({
    execFn,
    targets: process.env.STRATIX_DEMO === '1'
      ? AGENT_DETECTION_TARGETS.filter((target) => target.kind === 'claude-code')
      : AGENT_DETECTION_TARGETS,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(authExistsFn !== undefined ? { existsFn: authExistsFn } : {}),
    ...(authEnv !== undefined ? { env: authEnv } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    signal: controller.signal,
    logger,
    onReadback: (readback: AgentProbeReadback) => {
      // 只更新内置七家：T2/T3 与自定义段没有 Adapter Manifest（静态证据表只盖内置七家），
      //   硬调 manifestForKind 会抛 —— 这里按名单守卫跳过，绝不伪造。
      const kind = readback.detection.kind;
      if (!isBuiltinKind(kind)) return;
      const current = manifests.get(kind);
      if (!current) return;
      manifests.set(kind, withProbeFacts(current, readback));
    },
    onRecord: (record: AgentProbeRecord) => {
      // —— 记录面（@since task_1797894913622_12）：auth 观测 + 逐阶段耗时 / 降级路径 ——
      // ① 落盘：`<dataDir>/agent-probes/<kind>.json`（一 kind 一文件 ⇒ 条数天然封顶 13 份）。
      //    why 不抛错中断探测：落盘失败只记日志（不许静默丢档），探测继续跑完。
      if (persistEnabled) {
        const persisted = tryPersistProbeRecord(record, { dataDir: persistDir });
        if (!persisted.ok) {
          logger(`[agent-detection] 探测档案落盘失败（${record.detection.kind}）：${persisted.error}`);
        }
      }
      // ② Manifest 的 auth 面观测化（只更新内置七家；T2/T3 与自定义段没有 Manifest）。
      //    why 另走 withAuthObservation 而不是塞进 withProbeFacts：既有三字段读回面必须逐字节不变。
      const kind = record.detection.kind;
      if (!isBuiltinKind(kind)) return;
      const current = manifests.get(kind);
      if (!current) return;
      manifests.set(kind, withAuthObservation(current, record.auth));
    },
    onResult: (result) => {
      results.push(result);
      store.setDetectedAgents([...results]);
    },
  });

  return {
    get results(): readonly DetectedAgent[] {
      return results;
    },
    get manifests(): readonly AdapterManifest[] {
      return [...manifests.values()];
    },
    wait: async () => {
      await running;
    },
    stop: () => {
      controller.abort();
    },
  };
}

/** kind 是否是内置七家之一（T2/T3 与自定义段一律 false）。 */
function isBuiltinKind(kind: string): kind is BuiltinAgentKind {
  return (AGENT_KINDS as readonly string[]).includes(kind);
}
