/**
 * 文件职责：**docs 线检出路径解析**（@since task_1798415991026_31）—— 与 world-path.ts 同款三梯：
 *   env `STRATIX_DOCS_PATH` → `<仓根>/../stratix-docs` → `<仓根>/stratix-docs`；
 *   判据 = 候选目录下有 `.git`（linked worktree 是**文件**、主检出是目录 —— 两种都算）。
 *
 * 背景：docs 线 = stratix **同仓**的长期分支 `docs/product-atlas`（git 事实单源 core/dispatch/target-repo.ts）。
 *   它的日常检出 `/home/hotjp/Work/stratix-docs` 是主仓的 linked worktree（`.git` 文件指向
 *   `<主仓>/.git/worktrees/stratix-docs`，HEAD 在 docs/product-atlas 上）。文档单的交付要并回这条线
 *   而不是 master ⇒ `stratix_delivery_merge` 需要知道「那条线的检出在哪」—— 这里只负责**找路**，
 *   找到以后要不要并、怎么并（守卫 / 同树幂等 / no-ff）由 delivery-merge-node.ts 的同一套合并流决定。
 *
 * 与 world-path.ts 的差异（别抹平）：world 的判据是 `src/hud` 目录（world 仓整仓镜像，含全部 src）；
 * docs 线的检出与主仓**同构**（同仓分支，文件树几乎一样）⇒ 不能拿源码目录当判据，只认 `.git` 的存在。
 * 由此带来的边界：回退链只认 `stratix-docs` 这个目录名（部署侧嫌不准 ⇒ 用 env 显式指路）。
 *
 * 分层纪律（与 world-path.ts 同款）：
 *   - 本文件只做**存在性探测**（existsSync / statSync），不跑 git、不读文件内容；
 *   - 解析**不中 ⇒ null**（调用方据此走「未配置」分支），**不抛**（探不到就是探不到）。
 *
 * 禁止事项：
 *   1. 不在这里判「HEAD 在不在 docs/product-atlas 上」—— 那是 git 事实，归 delivery-merge-node.ts
 *      的分支态守卫（同一把尺，不另立第二套分支态判定）；
 *   2. 不缓存解析结果（每次现探 —— env / 目录都可以在两次调用之间变，新鲜度赢过省一次 stat）。
 */

import { existsSync, statSync } from 'fs';
import * as path from 'path';

import { DOCS_LINE_CHECKOUT_ENV } from '../../core/dispatch/target-repo';

/** 回退链里 docs 线检出的目录名（主仓的兄弟目录 / 主仓下的子目录都探这一个名字）。 */
export const DOCS_LINE_CHECKOUT_DIRNAME = 'stratix-docs';

export interface ResolveDocsLinePathOptions {
  /** env 取值来源（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 显式配置：非空字符串 = 覆盖（不探测）；null / 空串 = 关闭（不路由）；缺省 = 走回退链探测。 */
  readonly docsPath?: string | null;
  /** 回退链的「仓根」候选（按序）：每个仓根探 `<root>/../stratix-docs` → `<root>/stratix-docs`。 */
  readonly repoRoots?: readonly string[];
}

/** 候选目录是不是一份 git 检出（`.git` 是文件或目录都算；别的都不是）。 */
export function isGitCheckout(candidate: string): boolean {
  try {
    if (!existsSync(path.join(candidate, '.git'))) return false;
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析 docs 线检出路径：显式配置 > env > 回退链；解析不中 ⇒ null（不抛）。
 *
 * @example
 * ```ts
 * resolveDocsLinePath({ repoRoots: ['/home/me/Work/stratix'] }); // '/home/me/Work/stratix-docs' | null
 * ```
 */
export function resolveDocsLinePath(options: ResolveDocsLinePathOptions): string | null {
  const explicit = options.docsPath;
  if (explicit !== undefined) {
    const trimmed = explicit === null ? '' : explicit.trim();
    if (trimmed === '') return null;
    return path.resolve(trimmed);
  }
  const source = options.env ?? process.env;
  const candidates: string[] = [];
  const fromEnv = source[DOCS_LINE_CHECKOUT_ENV];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') candidates.push(fromEnv.trim());
  for (const root of options.repoRoots ?? []) {
    if (typeof root !== 'string' || root.trim() === '') continue;
    // 兄弟目录优先（日常形态：Work/stratix 与 Work/stratix-docs 并排），再探主仓下子目录。
    candidates.push(path.join(path.dirname(path.resolve(root)), DOCS_LINE_CHECKOUT_DIRNAME));
    candidates.push(path.join(path.resolve(root), DOCS_LINE_CHECKOUT_DIRNAME));
  }
  for (const candidate of candidates) {
    if (isGitCheckout(candidate)) return path.resolve(candidate);
  }
  return null;
}
