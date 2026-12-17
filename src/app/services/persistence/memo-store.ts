/**
 * 文件职责：备忘录（memo）的 Node 落盘 —— **三层分域各一份 JSON**，原子替换。
 *
 * ============ 这份文件是什么 ============
 *   备忘录 = 副驾写给 worker 看的「短结论 / 规范面」条目。数据形状固定六字段：
 *     { scope, audience, title, content, updated_at, updated_by }
 *   - scope    —— 归属层：`system` / `project:<projectId>` / `task:<taskId>`；
 *   - audience —— 受众：`copilot`（副驾专用）/ `worker`（可注入 worker）；
 *   - title    —— 标题（同 scope 内作主键，写入即 upsert）；
 *   - content  —— 正文（自由文本，无 schema 强制）；
 *   - updated_at / updated_by —— 最后写入时刻（ms）/ 写入者。
 *
 * ============ 三层分域落在哪（brief 的存储口径）============
 *   系统级 → **全局配置区**：`<dataDir>/memos/system.json`
 *     （与 capability-registry.json / label-vocabulary.json 同属 dataDir 根这一层 ——
 *       全局配置面不放项目分域里）。
 *   项目级 → **项目数据目录**：`<dataDir>/projects/<projectId>/memos.json`
 *     （项目数据根的既有布局，见 src/app/services/project-data-paths.ts 的分域表）。
 *   任务级 → **任务记录**：`<dataDir>/task-artifacts/<taskId>/memos.json`
 *     （与门禁证据 / 现场保存物同地盘 —— 任务级备忘录随任务记录走，回收任务时一起走）。
 *
 * ============ 为什么 scope 里带 id 而不是分三个文件 ============
 *   三层的**读写入口只有一处**（MCP 工具面 + 注入管线都按 scope 串寻址）⇒
 *   scope 是一个**值**（`project:<id>`），不是三个独立的通道。分域只体现在**落盘位置**上：
 *   同一段代码按 scope 解析路径，不按 scope 分叉实现。
 *
 * 禁止事项：
 *   1. 非原子写 —— 一律同目录临时文件 + rename（照 capability-store / label-store 的落盘实现）；
 *   2. 把坏文件读成「没有备忘录」还不吭声 —— 读不出来 / JSON 坏 / 校验不过 ⇒ 降级为空表
 *      **并打日志**（坏文件丢的是「副驾写过的规范」，日志是事后查的唯一线索）；
 *   3. 写失败还让调用方报成功 —— 写失败清掉临时文件、打日志并**抛错**；
 *   4. 让 scope 里的 id 直接拼进路径 —— 拼之前先过形状校验（`parseMemoScope`），
 *      路径穿越在这一层就被挡住；
 *   5. 无上限地长 —— 每个 scope 至多 MEMO_MAX_PER_SCOPE 条（写入时拒绝，不静默丢）。
 *
 * 单机单写：一个 service 进程拥有这份数据目录（与限流熔断快照、能力登记表同一前提），
 *   不做跨进程锁。**不设内存缓存** —— 每次读盘都整份读回（文件很小：单 scope 至多 200 条），
 *   免得缓存与磁盘漂移（备忘录是副驾随时在改的东西）。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  MEMO_AUDIENCES,
  MEMO_MAX_AUTHOR_CHARS,
  MEMO_MAX_CONTENT_CHARS,
  MEMO_MAX_TITLE_CHARS,
  MEMO_PROJECT_SCOPE_PREFIX,
  MEMO_SYSTEM_SCOPE,
  parseMemoScope,
  type MemoAudience,
  type MemoRecord,
} from '../memo-context-block';

/**
 * 域模型（scope 形状 / 受众词表 / 条目六字段 / 单字段上限）的**唯一出处**在
 *   src/app/services/memo-context-block.ts（纯模块）—— 本文件从那里取同一份，
 *   不在这里另立一份（另立一份 ⇒ 形状漂移）。
 * why 不把模型放在本文件（落盘侧）：渲染层跑在浏览器里，它 import 本文件就会把
 *   fs / path / crypto 带进客户端包 ⇒ 撞「客户端入口静态导入图不得含 Node 内建」的门禁。
 */

/** 单个 scope 的条数上限（数据不许无限长：写入时拒绝，不静默丢条）。 */
export const MEMO_MAX_PER_SCOPE = 200;

/** 落盘文件版本号（形状演进靠它，旧版本不猜不迁）。 */
export const MEMO_FILE_VERSION = 1;

/** 落盘文件的样子（版本化）。 */
export interface MemoFile {
  readonly version: typeof MEMO_FILE_VERSION;
  /** 这份 scope 的字面量（与文件里每条的 scope 必须一致 —— 不一致即判损坏）。 */
  readonly scope: string;
  /** 写这份文件的时刻（ms；只做审计，不参与裁决）。 */
  readonly savedAt: number;
  readonly memos: readonly MemoRecord[];
}

/** 备忘录存储的最小端口（读 / 写 / 删；列表按 scope）。 */
export interface MemoStore {
  /** 读某个 scope 的全部条目。文件不存在 ⇒ 空表（不记日志：从没写过是事实，不是故障）。 */
  list(scope: string): readonly MemoRecord[];
  /**
   * 读**全部**可枚举 scope 的条目（系统级 + 各级项目级）。
   * why 不含任务级：任务级条目随任务走、数量随运行涨 ⇒ 「全量清单」只收系统级与项目级
   *   两层（任务级要读按 scope 显式寻址）。
   */
  listAll(): readonly MemoRecord[];
  /** 写一条（同 scope 同 title 即 upsert）。写失败：清临时文件、打日志、抛错。 */
  put(record: MemoRecord): void;
  /** 删一条（同 scope 同 title）。返回是否真的删掉了（本来就没有 ⇒ false，不报错）。 */
  remove(scope: string, title: string): boolean;
}

export interface NodeMemoStoreOptions {
  /** Stratix 数据目录（与能力登记表、标签词表同源）。 */
  readonly dataDir: string;
  /** 日志口（缺省 console.warn，带 `[memo-store]` 前缀）；单测注入收集。 */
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

/** 数值字段：有限且不为负。 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 码点长度（上限按码点算 —— emoji 不占两个）。 */
function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * 单条备忘录的形状校验（纯函数；返回 null = 不合法）。
 *
 * 校验项：scope 形状合法 / audience 在词表内 / title 非空且不超长 /
 *   content 非空且不超长 / updated_at 是有限非负数 / updated_by 非空且不超长。
 */
export function parseMemoRecord(raw: unknown): MemoRecord | null {
  if (!isPlainObject(raw)) return null;
  const scope = parseMemoScope(typeof raw.scope === 'string' ? raw.scope : null);
  if (!scope) return null;
  const audience = raw.audience;
  if (typeof audience !== 'string' || !MEMO_AUDIENCES.includes(audience as MemoAudience)) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length === 0 || codePointLength(title) > MEMO_MAX_TITLE_CHARS) return null;
  const content = typeof raw.content === 'string' ? raw.content.trim() : '';
  if (content.length === 0 || codePointLength(content) > MEMO_MAX_CONTENT_CHARS) return null;
  if (!isNonNegativeNumber(raw.updated_at)) return null;
  const updatedBy = typeof raw.updated_by === 'string' ? raw.updated_by.trim() : '';
  if (updatedBy.length === 0 || codePointLength(updatedBy) > MEMO_MAX_AUTHOR_CHARS) return null;
  return {
    scope: scope.scope,
    audience: audience as MemoAudience,
    title,
    content,
    updated_at: raw.updated_at,
    updated_by: updatedBy,
  };
}

/**
 * 把未知 JSON 校验成一份 scope 的条目表（纯函数；Node 实现与单测共用同一份口径）。
 *
 * 形状不合法 ⇒ **null**（这份文件损坏，由实现方降级为空表并记日志）：
 *   不是对象 / 版本不是 1 / scope 与文件所在 scope 不一致 / memos 不是数组 / 超条数上限 /
 *   任意一条校验不过 / 同一个标题出现两次（自相矛盾 ⇒ 整份判损坏）。
 * 认识之外的多余字段不致命（版本号才是形状演进的闸）。
 */
export function parseMemoFile(raw: unknown, expectedScope: string): readonly MemoRecord[] | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== MEMO_FILE_VERSION) return null;
  if (typeof raw.scope !== 'string' || raw.scope !== expectedScope) return null;
  if (!isNonNegativeNumber(raw.savedAt)) return null;
  if (!Array.isArray(raw.memos)) return null;
  if (raw.memos.length > MEMO_MAX_PER_SCOPE) return null;
  const memos: MemoRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw.memos as readonly unknown[]) {
    const record = parseMemoRecord(item);
    if (record === null) return null;
    if (record.scope !== expectedScope) return null;
    if (seen.has(record.title)) return null;
    seen.add(record.title);
    memos.push(record);
  }
  return memos;
}

/** 条目表 → 落盘文件（键序固定：version / scope / savedAt / memos）。 */
export function toMemoFile(scope: string, memos: readonly MemoRecord[], savedAt: number): MemoFile {
  return {
    version: MEMO_FILE_VERSION,
    scope,
    savedAt,
    memos: memos.map((memo) => ({ ...memo })),
  };
}

/**
 * scope → 落盘文件路径（纯函数；scope 不合法 ⇒ null）。
 *
 * 三层分域（见文件头）：
 *   system → `<dataDir>/memos/system.json`
 *   project:<id> → `<dataDir>/projects/<id>/memos.json`
 *   task:<id> → `<dataDir>/task-artifacts/<id>/memos.json`
 */
export function memoScopeFilePath(dataDir: string, scope: string): string | null {
  const parsed = parseMemoScope(scope);
  if (!parsed) return null;
  if (parsed.kind === 'system') return path.join(dataDir, 'memos', 'system.json');
  if (parsed.kind === 'project') {
    return path.join(dataDir, 'projects', projectDirName(parsed.id as string), 'memos.json');
  }
  return path.join(dataDir, 'task-artifacts', parsed.id as string, 'memos.json');
}

/** 项目数据根下的项目 id 目录名（照 project-data-paths.ts 的 projectDirName 口径 —— 逃逸防护）。 */
function projectDirName(projectId: string): string {
  const safe = projectId.replace(/[^A-Za-z0-9._-]/g, '_');
  if (safe.length === 0 || safe === '.' || safe === '..') return '_';
  return safe;
}

/** 构造 Node 落盘实现（照 capability-store / label-store 的范式）。 */
export function createNodeMemoStore(options: NodeMemoStoreOptions): MemoStore {
  const log = options.logger ?? ((line: string): void => {
    console.warn(`[memo-store] ${line}`);
  });
  const now = options.now ?? ((): number => Date.now());

  /** 读一份 scope 文件（ENOENT ⇒ 空表；坏了 ⇒ 空表 + 日志）。 */
  const readScope = (scope: string): readonly MemoRecord[] => {
    const target = memoScopeFilePath(options.dataDir, scope);
    if (!target) {
      log(`scope 形状不合法，按空表读：${scope}`);
      return [];
    }
    let text: string;
    try {
      text = fs.readFileSync(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // 从没写过 = 还没有这条 scope 的备忘录（这是事实，不是故障，不打日志）。
        return [];
      }
      log(`备忘录读取失败，按空表启动（${target}）：${describe(error)}`);
      return [];
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      log(`备忘录不是合法 JSON，按空表启动（${target}）：${describe(error)}`);
      return [];
    }
    const memos = parseMemoFile(raw, scope);
    if (memos === null) {
      log(`备忘录文件校验不过（版本 / 字段 / scope 不合法），按空表启动（${target}）`);
      return [];
    }
    return memos;
  };

  /** 原子写（临时文件 + rename）。失败：清临时文件、打日志、抛错。 */
  const persist = (scope: string, memos: readonly MemoRecord[]): void => {
    const target = memoScopeFilePath(options.dataDir, scope);
    if (!target) throw new Error(`scope 形状不合法，写不了：${scope}`);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(
        temporary,
        `${JSON.stringify(toMemoFile(scope, memos, now()), null, 2)}\n`,
        { encoding: 'utf8', flag: 'wx' },
      );
      fs.renameSync(temporary, target);
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // rename 成功时它已不存在；真的清不掉也不盖住原始错误。
      }
      log(`备忘录落盘失败（${target}）：${describe(error)}`);
      throw new Error(`写备忘录文件失败（${target}）：${describe(error)}`);
    }
  };

  /** 已存在条目的下标（同 scope 同 title ⇒ upsert 的主键）。 */
  const indexOfTitle = (memos: readonly MemoRecord[], title: string): number =>
    memos.findIndex((memo) => memo.title === title);

  return {
    list(scope: string): readonly MemoRecord[] {
      const parsed = parseMemoScope(scope);
      if (!parsed) return [];
      return readScope(parsed.scope);
    },

    listAll(): readonly MemoRecord[] {
      const all: MemoRecord[] = [...readScope(MEMO_SYSTEM_SCOPE)];
      // 项目级：逐个项目数据根读一份（项目数有限 ⇒ 一次全量扫描的代价可控）。
      const projectsRoot = path.join(options.dataDir, 'projects');
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(projectsRoot);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          log(`项目目录读取失败（${projectsRoot}）：${describe(error)}`);
        }
        return all;
      }
      for (const entry of entries) {
        const file = path.join(projectsRoot, entry, 'memos.json');
        let text: string;
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch {
          continue; // 该项目没有备忘录（正常情况，不打日志）。
        }
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch (error) {
          log(`备忘录不是合法 JSON，跳过（${file}）：${describe(error)}`);
          continue;
        }
        const scope = `${MEMO_PROJECT_SCOPE_PREFIX}${entry}`;
        const memos = parseMemoFile(raw, scope);
        if (memos === null) {
          log(`备忘录文件校验不过，跳过（${file}）`);
          continue;
        }
        all.push(...memos);
      }
      return all;
    },

    put(record: MemoRecord): void {
      const parsed = parseMemoScope(record.scope);
      if (!parsed) throw new Error(`scope 形状不合法：${record.scope}`);
      const existing = readScope(parsed.scope);
      const index = indexOfTitle(existing, record.title);
      const next = index >= 0
        ? [...existing.slice(0, index), { ...record, scope: parsed.scope }, ...existing.slice(index + 1)]
        : [...existing, { ...record, scope: parsed.scope }];
      if (next.length > MEMO_MAX_PER_SCOPE) {
        throw new Error(
          `备忘录条数已达上限（${MEMO_MAX_PER_SCOPE}）：先删旧条再写（scope=${parsed.scope}）`,
        );
      }
      persist(parsed.scope, next);
    },

    remove(scope: string, title: string): boolean {
      const parsed = parseMemoScope(scope);
      if (!parsed) return false;
      const existing = readScope(parsed.scope);
      const index = indexOfTitle(existing, title);
      if (index < 0) return false;
      persist(
        parsed.scope,
        [...existing.slice(0, index), ...existing.slice(index + 1)],
      );
      return true;
    },
  };
}
