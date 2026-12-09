/**
 * 文件职责：受控标签词表的 Node 落盘（调度代码化 A0）—— <dataDir>/label-vocabulary.json，原子替换。
 * 输入：dataDir 与纯逻辑（core/labels 的归一）。
 * 输出：LabelStore 的生产实现（load / save）。
 * 禁止事项：
 *   1. 非原子写 —— 一律同目录临时文件 + rename（照限流熔断快照的落盘实现：
 *      src/app/services/rate-limit-breaker-store-node.ts 的 save，`:80-98`）；进程被杀时不留半截 JSON；
 *   2. 把坏文件读成「词表是空的」还不吭声 —— 读不出来 / JSON 坏 / 形状不对 ⇒ 降级为起始词表
 *      **并打日志**（下一次成功落盘会把坏文件盖掉；日志是事后查「标签怎么没了」的唯一线索）；
 *   3. 写失败还让调用方报成功 —— 写失败清掉临时文件、打日志并**抛错**（与限流熔断快照的差别：
 *      那边落盘不许绑架结算，所以只记日志不抛；这边工具回执的语义是「词表已改」，没落盘就不能说改了）；
 *   4. 在这里做增删裁决 —— 加 / 删 / 查引用是 core/labels 的纯函数，本文件只管读与写。
 *
 * 单机单写：一个 service 进程拥有这份数据目录（与限流熔断快照同一前提），不做跨进程锁。
 * 每次工具调用整份读回（文件很小：四个命名空间各不超过 128 个名字）—— 不设内存缓存，
 * 免得缓存与磁盘漂移（词表是配置，读的频次低，读盘的成本可以忽略）。
 *
 * 「空」是什么：词表不是从零长出来的 —— 文件不存在（从没写过）与文件损坏都回到**起始词表**
 * （内置基线，core/labels 的 INITIAL_LABEL_VOCABULARY），而不是四个空清单：
 * 坏文件丢的是「后加的标签」，内置的那批还在。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  LABEL_NAMESPACES,
  createInitialVocabulary,
  normalizeVocabulary,
  type LabelNamespace,
  type LabelVocabulary,
} from '../../../core/labels';

/** 词表文件名（直接落在 dataDir 下，不建子目录）。 */
export const LABEL_VOCABULARY_FILENAME = 'label-vocabulary.json';

/** 词表文件版本号（形状演进靠它，旧版本不猜不迁）。 */
export const LABEL_VOCABULARY_FILE_VERSION = 1;

const LABEL_NAME_PATTERN = /^[a-z0-9-]+$/;

/** 落盘文件的样子（版本化：形状演进靠版本号）。 */
export interface LabelVocabularyFile {
  readonly version: typeof LABEL_VOCABULARY_FILE_VERSION;
  /** 写这份文件的时刻（ms；只做审计，不参与裁决）。 */
  readonly savedAt: number;
  readonly labels: Readonly<Record<LabelNamespace, readonly string[]>>;
}

/** 词表 ↔ 落盘之间的最小端口。 */
export interface LabelStore {
  /**
   * 读词表。文件不存在 ⇒ 起始词表；读不出来 / JSON 坏 / 形状不对 ⇒ 起始词表并打日志。
   * 每次调用返回新对象（调用方改不到内置常量）。
   */
  load(): LabelVocabulary;
  /** 原子写（临时文件 + rename）。写失败：清掉临时文件、打日志、抛错。 */
  save(vocabulary: LabelVocabulary): void;
}

export interface NodeLabelStoreOptions {
  /** Stratix 数据目录（与限流熔断快照、项目级上下文同源）。 */
  readonly dataDir: string;
  /** 日志口（缺省 console.warn，带 `[label-store]` 前缀）；单测注入收集。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 Date.now）；单测注入固定值。 */
  readonly now?: () => number;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 数值字段：有限且不为负（负数 / NaN / Infinity / 非数一律不合法）。 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * 把未知 JSON 校验成词表（纯函数；Node 实现与单测共用同一份口径）。
 *
 * 形状不合法 ⇒ null（= 这份文件损坏，由实现方降级并记日志）：
 *   不是对象 / 版本不是 1 / 缺 savedAt / labels 不是对象 / 某个命名空间的名字不是字符串数组 /
 *   名字不符合 `[a-z0-9-]+`。
 * 认识之外的多余字段不致命（版本号才是形状演进的闸）；缺席的命名空间按空清单；
 * 重复的名字去重。返回的是归一后的新词表（码位序）。
 */
export function parseLabelVocabularyFile(raw: unknown): LabelVocabulary | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== LABEL_VOCABULARY_FILE_VERSION) return null;
  if (!isNonNegativeNumber(raw.savedAt)) return null;
  if (!isPlainObject(raw.labels)) return null;
  for (const namespace of LABEL_NAMESPACES) {
    const names = raw.labels[namespace];
    if (names === undefined) continue;
    if (!Array.isArray(names)) return null;
    for (const name of names as readonly unknown[]) {
      if (typeof name !== 'string' || !LABEL_NAME_PATTERN.test(name)) return null;
    }
  }
  return normalizeVocabulary(raw.labels as unknown as LabelVocabulary);
}

/** 词表 → 落盘文件（键序固定：version / savedAt / labels{kind,lang,domain,skill}）。 */
export function toLabelVocabularyFile(vocabulary: LabelVocabulary, savedAt: number): LabelVocabularyFile {
  const normalized = normalizeVocabulary(vocabulary);
  return {
    version: LABEL_VOCABULARY_FILE_VERSION,
    savedAt,
    labels: {
      kind: [...normalized.kind],
      lang: [...normalized.lang],
      domain: [...normalized.domain],
      skill: [...normalized.skill],
    },
  };
}

export function createNodeLabelStore(options: NodeLabelStoreOptions): LabelStore {
  const target = path.join(options.dataDir, LABEL_VOCABULARY_FILENAME);
  const log = options.logger ?? ((line: string): void => {
    console.warn(`[label-store] ${line}`);
  });
  const now = options.now ?? ((): number => Date.now());

  return {
    load(): LabelVocabulary {
      let text: string;
      try {
        text = fs.readFileSync(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          // 从没写过 = 还只有内置基线（这是事实，不是故障，不打日志）。
          return createInitialVocabulary();
        }
        log(`标签词表读取失败，按起始词表启动（${target}）：${describe(error)}`);
        return createInitialVocabulary();
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (error) {
        log(`标签词表不是合法 JSON，按起始词表启动（${target}）：${describe(error)}`);
        return createInitialVocabulary();
      }
      const vocabulary = parseLabelVocabularyFile(raw);
      if (vocabulary === null) {
        log(`标签词表文件校验不过（版本或字段不合法），按起始词表启动（${target}）`);
        return createInitialVocabulary();
      }
      return vocabulary;
    },

    save(vocabulary: LabelVocabulary): void {
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        fs.mkdirSync(options.dataDir, { recursive: true });
        fs.writeFileSync(temporary, `${JSON.stringify(toLabelVocabularyFile(vocabulary, now()), null, 2)}\n`, {
          encoding: 'utf8',
          flag: 'wx',
        });
        fs.renameSync(temporary, target);
      } catch (error) {
        // 临时文件残留不能让目录留垃圾；清理失败不掩盖原始错误。
        try {
          fs.unlinkSync(temporary);
        } catch {
          // rename 成功时它已不存在；真的清不掉也不盖住原始错误。
        }
        log(`标签词表落盘失败（${target}）：${describe(error)}`);
        throw new Error(`写标签词表文件失败（${target}）：${describe(error)}`);
      }
    },
  };
}
