/**
 * 文件职责：**claude-code 通道的 transport 包装层** —— 两件事，都发生在「拉起 CLI」这一层：
 *   ① **轻量/后台调用的模型映射**：把 CC 的轻量/后台模型环境变量钉成与主模型同一个 id
 *      （见 cc-channel.ts 的 {@link resolveCcLightweightModelEnv} 与它的取舍理由）；
 *   ② **通道级 transient 的重试**：失败原因里只剩 CC 的框架提示 ⇒ 归因不足 ⇒
 *      **不把这一轮判死**，按会话续接重试一次（重试用尽仍失败 ⇒ 照旧把错误上送，行为不变）。
 *
 * 输入：一条 transport（{@link TaskTransportPort}）+ spawn 入参（prompt / SpawnOptions）。
 * 输出：与被包 transport 同形态的事件流（message / tool_use / session / done / error）。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 本模块只做事件流的包装与重投；
 *   2. 改写事件内容 —— 事件原样上送（重试那一轮的失败事件**不上送**，只在日志里留一行）；
 *   3. 无界重试 —— 重试次数有上限（缺省 1 次），到顶就照旧上送失败；
 *   4. 吞掉证据 —— 每次重试都记一行日志（含会话 id 有没有），不静默。
 *
 * @since task_1797084849002_14（CC 适配器 unrecognized_model：轻模型映射修复 + 归类通道级 transient）。
 */

import type { SpawnOptions, TransportEvent } from '../../app/services/cli-transport/transport';
import type { TaskTransportPort } from '../../app/services/task-service';

import { classifyCcChannelFailure, resolveCcLightweightModelEnv } from './cc-channel';

/** 通道级瞬态的默认重试次数（缺省 1 —— 重试是补救，不是常规路径）。 */
export const DEFAULT_CC_CHANNEL_TRANSIENT_RETRIES = 1;

/** 包装层的可选参数。 */
export interface CcTransportWrapOptions {
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 通道级瞬态的重试次数上限（缺省 {@link DEFAULT_CC_CHANNEL_TRANSIENT_RETRIES}）。 */
  readonly maxChannelTransientRetries?: number;
  /** 主进程环境（缺省 process.env）—— 只用于判断某个轻量模型键是不是**已经**有人定了。 */
  readonly hostEnv?: Readonly<Record<string, string | undefined>>;
}

/**
 * 把一条 claude-code transport 包成「带轻量模型映射 + 通道级瞬态重试」的 transport。
 *
 * @param transport 被包的 transport（生产 = cli-transport 的 node-process 工厂产物）。
 * @param options 参数（都可注入 ⇒ 单测不必碰真实进程）。
 */
export function wrapCcTransport(
  transport: TaskTransportPort,
  options: CcTransportWrapOptions = {},
): TaskTransportPort {
  const log = options.logger ?? ((): void => {});
  const maxRetries = Math.max(0, options.maxChannelTransientRetries ?? DEFAULT_CC_CHANNEL_TRANSIENT_RETRIES);
  const hostEnv = options.hostEnv ?? (typeof process !== 'undefined' && process.env ? process.env : {});

  return {
    spawn: (prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        let attempt = 0;
        // 本次 spawn 的入参（每轮重投时只改 sessionId —— 其余原样）。
        let current: SpawnOptions = { ...(spawnOptions ?? {}) };
        // 已经上送过的会话 id（同一会话只上送一次 —— 重试那一轮会再报同一个 id）。
        let yieldedSessionId: string | null = null;

        for (;;) {
          const prepared = withLightweightModelEnv(current, hostEnv);
          let observedSessionId: string | null = prepared.sessionId ?? null;
          let retryReason: string | null = null;

          for await (const event of transport.spawn(prompt, prepared)) {
            if (event.type === 'session') {
              observedSessionId = event.sessionId;
              if (yieldedSessionId === event.sessionId) continue;
              yieldedSessionId = event.sessionId;
              yield event;
              continue;
            }
            if (event.type === 'error') {
              const classification = classifyCcChannelFailure(event.message);
              if (classification.kind === 'channel_transient' && attempt < maxRetries) {
                // 归因不足（只剩框架提示）⇒ 通道级瞬态 ⇒ 重试（保会话续接）。
                retryReason = event.message;
                break;
              }
            }
            yield event;
          }

          if (retryReason === null) return;

          attempt += 1;
          const resumed = observedSessionId !== null;
          log(
            `[service][cc] 通道级瞬态（unrecognized_model：失败原因里只剩框架提示，归因不足）` +
              `⇒ 第 ${attempt} 次重试（${resumed ? '保会话续接' : '新会话'}）`
          );
          // 保会话续接：有会话 id 就同会话续一轮（--resume 由 adapter 映射，见 cli-transport/adapters/claude.ts）；
          //   没有会话 id ⇒ 照旧重发原合同（新会话）。
          current = { ...current, sessionId: observedSessionId ?? undefined };
        }
      },
    }),
  };
}

/**
 * 把轻量/后台调用的模型环境变量钉成与主模型同一个 id。
 *
 * @param spawnOptions 本次 spawn 的入参（不改原对象 —— 返回新的一份）。
 * @param hostEnv 主进程环境（判断某个键是不是已经有人定了）。
 */
function withLightweightModelEnv(
  spawnOptions: SpawnOptions,
  hostEnv: Readonly<Record<string, string | undefined>>,
): SpawnOptions {
  const resolution = resolveCcLightweightModelEnv({
    mainModel: spawnOptions.model ?? null,
    // 「已经有人定了」的判定口径 = 主进程环境 ∪ 本次 spawn 显式给的环境。
    env: { ...hostEnv, ...(spawnOptions.env ?? {}) },
  });
  if (Object.keys(resolution.env).length === 0) return spawnOptions;
  return { ...spawnOptions, env: { ...resolution.env, ...(spawnOptions.env ?? {}) } };
}
