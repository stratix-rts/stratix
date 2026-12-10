/**
 * 限流熔断快照的 Node 落盘实现（@since task_1796755150215_15）：<dataDir>/rate-limit-breaker.json。
 *
 * ============ 落盘纪律（照 task-continuation-store-node） ============
 * - **原子替换**：先写同目录临时文件再 rename ⇒ 进程被杀时不会留下半截 JSON
 *   （半截 JSON 会被读成"损坏"⇒ 冷却保护随重启消失；原子写让"损坏"只来自真正的外部破坏）。
 * - **一个文件**：整份快照（全部 open / half_open 通道）一次写完 —— 不按通道拆文件，
 *   免得多文件之间写到一半被杀、恢复出半份。
 * - **只写 dataDir 下这一个文件**：不建子目录、不写第二份状态（文件是熔断器的快照）。
 * - **损坏降级、不抛**：读不出来 / JSON 坏 / 校验不过 ⇒ 记一行日志并返回 null
 *   （= 没有可恢复的状态，熔断器按全通启动）；写失败只记日志不抛（落盘不许绑架结算）。
 *
 * 单机单写：一个 service 进程拥有这份数据目录（与 task-continuations 同一前提），不做跨进程锁。
 */

import fs from 'fs';
import path from 'path';

import {
  parseRateLimitBreakerSnapshot,
  type RateLimitBreakerPersistence,
  type RateLimitBreakerSnapshot,
} from './rate-limit-breaker-store';

export interface NodeRateLimitBreakerPersistenceOptions {
  /** Stratix 数据目录（与 task-continuations 同源）。 */
  readonly dataDir: string;
  /** 日志口；缺省静默。 */
  readonly logger?: (line: string) => void;
}

/** 快照文件名（直接落在 dataDir 下，不建子目录）。 */
export const RATE_LIMIT_BREAKER_FILENAME = 'rate-limit-breaker.json';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createNodeRateLimitBreakerPersistence(
  options: NodeRateLimitBreakerPersistenceOptions
): RateLimitBreakerPersistence {
  const target = path.join(options.dataDir, RATE_LIMIT_BREAKER_FILENAME);

  return {
    load(): RateLimitBreakerSnapshot | null {
      let text: string;
      try {
        text = fs.readFileSync(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          // 首次启动 / 从没熔断过：没有文件不是故障，但照实记一行（重启后查日志分得清
          //   「没有快照」与「读快照出错」）。
          options.logger?.(`[rate-limit-breaker] 限流熔断无快照可恢复（${target}）：文件不存在`);
          return null;
        }
        options.logger?.(
          `[rate-limit-breaker] 限流熔断快照读取失败，按无快照启动（${target}）：${describe(error)}`
        );
        return null;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (error) {
        options.logger?.(
          `[rate-limit-breaker] 限流熔断快照不是合法 JSON，按无快照启动（${target}）：${describe(error)}`
        );
        return null;
      }
      const snapshot = parseRateLimitBreakerSnapshot(raw);
      if (snapshot === null) {
        options.logger?.(
          `[rate-limit-breaker] 限流熔断快照校验不过（版本或字段不合法），按无快照启动（${target}）`
        );
        return null;
      }
      return snapshot;
    },

    save(snapshot: RateLimitBreakerSnapshot): void {
      const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        fs.mkdirSync(options.dataDir, { recursive: true });
        fs.writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
        fs.renameSync(temporary, target);
      } catch (error) {
        // 临时文件残留不能让目录留垃圾。
        try {
          fs.unlinkSync(temporary);
        } catch {
          // 残留清理失败不掩盖原始错误。
        }
        // 写失败只记日志、**不抛**：落盘只影响「重启后能不能恢复」，不许绑架本轮结算。
        options.logger?.(
          `[rate-limit-breaker] 限流熔断快照落盘失败（不影响本轮结算）（${target}）：${describe(error)}`
        );
      }
    },
  };
}
