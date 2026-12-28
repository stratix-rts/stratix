/**
 * world **订阅契约**的消费端（@since task_1798448643902_1 · 契约正文 docs/design/world-subscription-contract.md）。
 *
 * ============ 口径（一句）============
 *   world 构建后向约定位置发布 manifest（构建指纹 / 产物路径 / 健康状态）；主仓**只读**它 ——
 *   有则消费（拿到 world 根），无则跳过（= 「world 不可达」档）。主仓**不探 world 仓、不读宿主 env**。
 *
 * ============ 约定位置（按序，§2）============
 *   ① `<dataDir>/.stratix/world-manifest.json`（运行时订阅槽：world 向它所依赖的服务实例发布）；
 *   ② `<repoRoot>/.stratix/world-manifest.json`（开发期订阅槽：本机手工放一份，零 env 即全功能）；
 *   ③ 显式 `manifestPath`（测试 / 显式装配）。
 *   `.stratix/` 已是网关运行时目录（.gitignore 已排除）⇒ manifest 不入库、不污染 worker 的 WIP 快照。
 *
 * ============ 为什么叶子模块、零仓内依赖 ============
 *   门禁（delivery-gate-service）、生命周期（task-workspace-lifecycle-node）、验收环境自持
 *   （task-delivery-node）三方共用同一份解析（./world-path.ts 再包一层）⇒ 这里只依赖 fs / path，
 *   谁都能 import，不成环。校验用到的 `src/hud` 标记层判据由调用方（world-path.ts）补 ——
 *   本模块只管 manifest 自身合法不合法，不碰磁盘上的 world 目录。
 */

import { readFileSync } from 'fs';
import * as path from 'path';

/** schema 字面量：不匹配 ⇒ 整份 manifest 不消费（不猜语义）。 */
export const WORLD_MANIFEST_SCHEMA = 'stratix.world-manifest/v1';

/** manifest 相对各基目录的落点（`.stratix/` 已在 .gitignore）。 */
export const WORLD_MANIFEST_RELATIVE = path.join('.stratix', 'world-manifest.json');

/** 健康状态：`failed` ⇒ 消费端视同「无 manifest」（跳过）；`degraded` ⇒ 仍消费。 */
export type WorldManifestHealth = 'ok' | 'degraded' | 'failed';

export interface WorldManifestBuild {
  /** world 仓 HEAD（发布时）。 */
  readonly commit: string;
  /** 构建指纹（sha256，64 位 hex）：world HEAD + 构建输入的摘要。 */
  readonly fingerprint: string;
  /** 构建完成时刻（ISO-8601）。 */
  readonly builtAt: string;
}

export interface WorldManifestArtifact {
  /** 产物类别（v1 约定值：source-tree / hud-dist / world-dist / sprites；未识别的原样保留）。 */
  readonly kind: string;
  /** 产物绝对路径。 */
  readonly path: string;
  readonly status: WorldManifestHealth;
}

/** 一份**已校验合法**的 manifest（`readWorldManifest` 的成功返回；字段形状见契约 §3）。 */
export interface WorldManifest {
  readonly schema: typeof WORLD_MANIFEST_SCHEMA;
  readonly publishedAt: string;
  readonly build: WorldManifestBuild;
  readonly health: WorldManifestHealth;
  /** world 仓根（绝对路径；是否真是 world 仓由 world-path.ts 的标记层判据再核一遍）。 */
  readonly worldRoot: string;
  readonly artifacts: readonly WorldManifestArtifact[];
  /** 读到的是哪一份文件（证据 / 日志用）。 */
  readonly manifestPath: string;
}

/** 读 manifest 的输入。 */
export interface WorldManifestOptions {
  /** 基目录候选（按序）：每个基目录探 `<base>/.stratix/world-manifest.json`。 */
  readonly manifestDirs?: readonly string[];
  /** 显式路径：给了就只读这一份（不探别的槽）。 */
  readonly manifestPath?: string;
  /** 日志口：只记「跳过 / 无效」这类事实，不回显文件内容。 */
  readonly logger?: (line: string) => void;
}

/** 读取结果：`status='absent'` = 没有可消费的 manifest（跳过档）；`status='invalid'` = 有文件但不合法。 */
export type WorldManifestReadResult =
  | { readonly status: 'consumed'; readonly manifest: WorldManifest }
  | { readonly status: 'absent' }
  | { readonly status: 'invalid'; readonly manifestPath: string; readonly reason: string };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isHealth(value: unknown): value is WorldManifestHealth {
  return value === 'ok' || value === 'degraded' || value === 'failed';
}

/**
 * 校验一份已 JSON.parse 的对象是不是合法 manifest（契约 §3「校验口径」）。
 * 任一必填缺失 / 类型不符 / schema 不符 ⇒ 返回人话原因；合法 ⇒ 返回规范化的 WorldManifest。
 * **不碰磁盘上的 world 目录**（标记层校验是 world-path.ts 的事）。
 */
export function parseWorldManifest(
  raw: unknown,
  manifestPath: string,
): { readonly ok: true; readonly manifest: WorldManifest } | { readonly ok: false; readonly reason: string } {
  const fail = (reason: string): { readonly ok: false; readonly reason: string } => ({ ok: false, reason });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('不是对象');
  const record = raw as Record<string, unknown>;
  if (record.schema !== WORLD_MANIFEST_SCHEMA) return fail(`schema 不是 ${WORLD_MANIFEST_SCHEMA}`);
  if (!isNonEmptyString(record.publishedAt)) return fail('publishedAt 缺失');
  const build = record.build;
  if (typeof build !== 'object' || build === null) return fail('build 缺失');
  const buildRecord = build as Record<string, unknown>;
  if (!isNonEmptyString(buildRecord.commit)) return fail('build.commit 缺失');
  if (!isNonEmptyString(buildRecord.fingerprint)) return fail('build.fingerprint 缺失');
  if (!isNonEmptyString(buildRecord.builtAt)) return fail('build.builtAt 缺失');
  if (!isHealth(record.health)) return fail('health 不在 ok/degraded/failed 内');
  const world = record.world;
  if (typeof world !== 'object' || world === null) return fail('world 缺失');
  const worldRoot = (world as { root?: unknown }).root;
  if (!isNonEmptyString(worldRoot)) return fail('world.root 缺失');
  if (!path.isAbsolute(worldRoot)) return fail('world.root 不是绝对路径');
  if (!Array.isArray(record.artifacts)) return fail('artifacts 不是数组');
  const artifacts: WorldManifestArtifact[] = [];
  for (const [index, item] of record.artifacts.entries()) {
    if (typeof item !== 'object' || item === null) return fail(`artifacts[${index}] 不是对象`);
    const entry = item as Record<string, unknown>;
    if (!isNonEmptyString(entry.kind)) return fail(`artifacts[${index}].kind 缺失`);
    if (!isNonEmptyString(entry.path)) return fail(`artifacts[${index}].path 缺失`);
    if (!path.isAbsolute(entry.path)) return fail(`artifacts[${index}].path 不是绝对路径`);
    if (!isHealth(entry.status)) return fail(`artifacts[${index}].status 不在 ok/degraded/failed 内`);
    artifacts.push({ kind: entry.kind, path: entry.path, status: entry.status });
  }
  return {
    ok: true,
    manifest: {
      schema: WORLD_MANIFEST_SCHEMA,
      publishedAt: record.publishedAt,
      build: {
        commit: buildRecord.commit,
        fingerprint: buildRecord.fingerprint,
        builtAt: buildRecord.builtAt,
      },
      health: record.health,
      worldRoot,
      artifacts,
      manifestPath,
    },
  };
}

/**
 * 按序查槽读 manifest（§2 / §5）：**不抛**。读不到 / 读坏 / `health: failed` 都落「跳过」档。
 * - `manifestPath` 给了 ⇒ 只读这一份；
 * - 否则按 `manifestDirs` 顺序探 `<base>/.stratix/world-manifest.json`，**第一份合法的胜出**。
 */
export function readWorldManifest(options: WorldManifestOptions = {}): WorldManifestReadResult {
  const log = options.logger ?? (() => undefined);
  const candidates: string[] = [];
  if (isNonEmptyString(options.manifestPath)) {
    candidates.push(path.resolve(options.manifestPath));
  } else {
    for (const dir of options.manifestDirs ?? []) {
      if (!isNonEmptyString(dir)) continue;
      candidates.push(path.join(path.resolve(dir), WORLD_MANIFEST_RELATIVE));
    }
  }
  let sawInvalid: { manifestPath: string; reason: string } | null = null;
  for (const manifestPath of candidates) {
    let text: string;
    try {
      text = readFileSync(manifestPath, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') continue; // 这个槽没发布 ⇒ 看下一槽
      if (!sawInvalid) sawInvalid = { manifestPath, reason: `读取失败（${code ?? '未知错误'}）` };
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!sawInvalid) sawInvalid = { manifestPath, reason: '不是合法 JSON' };
      continue;
    }
    const verdict = parseWorldManifest(parsed, manifestPath);
    if (!verdict.ok) {
      if (!sawInvalid) sawInvalid = { manifestPath, reason: verdict.reason };
      continue;
    }
    if (verdict.manifest.health === 'failed') {
      // 契约 §3：构建失败也发 manifest —— 消费端据此知道「world 在但坏了」，按跳过处理并留痕。
      log(`[world-manifest] health=failed，按「world 不可达」跳过：${manifestPath}`);
      if (!sawInvalid) sawInvalid = { manifestPath, reason: 'health=failed' };
      continue;
    }
    if (verdict.manifest.health === 'degraded') {
      log(`[world-manifest] health=degraded，仍消费：${manifestPath}`);
    }
    return { status: 'consumed', manifest: verdict.manifest };
  }
  if (sawInvalid) {
    log(`[world-manifest] 无可消费 manifest（${sawInvalid.reason}）：${sawInvalid.manifestPath}`);
    return { status: 'invalid', manifestPath: sawInvalid.manifestPath, reason: sawInvalid.reason };
  }
  return { status: 'absent' };
}
