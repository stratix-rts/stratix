/**
 * task worktree 的 @stratix 软链族供给（@since task_1797579133238_3）。
 *
 * 事故背景（2026-12-18 核实证据）：engine 给任务建的 worktree 里
 * `node_modules/@stratix/task-engine` 是**绝对链**，指向部署检出
 * （/home/hotjp/Work/stratix-autopilot/packages/task-engine）—— worktree 内构建/测试
 * 实际解析到**别的检出**的包，「独立 worktree」名不副实；主检出还出现过指向已删目录
 * （/tmp/master-ops）的坏链。
 *
 * 口径（四条，逐条都有出处）：
 * - **必需集合动态推导**：从 packages 下各包 package.json 的 `name` 字段取 `@stratix/` 前缀者，
 *   与 scripts/start-gateway-verified.mjs 门⑤**同口径**（同一份推导规则，不另立一套）。
 * - **一律相对本检出**：链的目标是 scope 目录 → 本检出 packages/<目录> 的**相对路径**
 *   （根级 scope 是 `../../packages/<短名>`，worktree src 级 scope 是 `../../../packages/<短名>`）——
 *   目录被复制/搬走后链仍指着自家包；绝对链在目录搬家后永远指着原处。
 * - **绝对链 / 坏链 / 指向别处的链自愈**：供给时重建为相对链（只摘链本身，不删链指向的目录）。
 * - **实目录原样保留**：链位置上是**真目录**（本地实装形态）时不动它 —— 门⑤也认目录形态，
 *   而删别人的实目录是破坏性动作。
 *
 * why scope 目录必须落在本检出内：`node_modules` 本身可能是指向**别的检出**的软链
 * （worktree 的根级 node_modules 就是这样），此时写进去的相对链会按**那个检出**解析 ——
 * 等于把别家的包链改坏（相对链的基准是链所在的真实目录）。故 scope 落在检出外 ⇒ 跳过并留日志。
 */

import { promises as fs } from 'fs';
import path from 'path';

const SCOPE_PREFIX = '@stratix/';

/** 一个 @stratix/ 前缀的仓内包（必需集合的元素）。 */
export interface StratixScopePackage {
  /** package.json 的 name 字段（如 `@stratix/task-engine`）。 */
  readonly name: string;
  /** scope 下的短名（`@stratix/` 之后那截，如 `task-engine`）。 */
  readonly shortName: string;
  /** packages 下的目录名（链目标的末段，如 `task-engine`）。 */
  readonly packageDir: string;
}

/** 单条链的处置结果。 */
export type StratixLinkAction = 'created' | 'healed' | 'kept' | 'skipped';

export interface StratixLinkFamilyEntry {
  readonly name: string;
  readonly shortName: string;
  readonly linkPath: string;
  readonly action: StratixLinkAction;
  /** 相对链目标（写入软链的那串）。 */
  readonly target?: string;
  /** 自愈前的旧链目标（读不出来时是 `<missing>`）。 */
  readonly previous?: string;
  /** 链解析到的绝对路径。 */
  readonly resolved?: string;
  /** 跳过原因（scope_outside_checkout / package_missing / real_directory / not_a_symlink）。 */
  readonly reason?: string;
}

export interface StratixLinkFamilyReport {
  readonly scopeDir: string;
  readonly packagesRoot: string;
  readonly entries: readonly StratixLinkFamilyEntry[];
}

export interface EnsureStratixLinkFamilyOptions {
  /** 链所在的 scope 目录（如 `<检出>/node_modules/@stratix`）。 */
  readonly scopeDir: string;
  /** 链要指向的那个检出（其 packages/ 下有 @stratix/ 包）。 */
  readonly packagesRoot: string;
  readonly logger?: (line: string) => void;
  /** 日志里的作用域称呼（共享检出 / 工作区）。 */
  readonly scopeLabel: string;
  /** 日志里的链称呼（链 / 软链）。 */
  readonly linkNoun: string;
  /**
   * 日志补充说明（如「工作区自有引擎」）。
   *
   * why 允许逐包给：引擎包与契约包的措辞不同（引擎 / 包），口径由调用方按包决定，
   * 免得这里硬编一套「包」的措辞把「引擎」这个词说泛了。
   */
  readonly note?: string | ((item: StratixScopePackage) => string | undefined);
  /**
   * 「链从无到有」时用的动词（缺省「已建立」）。
   *
   * why 需要可配：共享检出侧的旧口径把「缺链补建」也记成「链已纠正」（旧链读不出来 ⇒
   * `<missing>`），交付门禁与既有断言按那个措辞找日志行；工作区侧则是「已建立 / 已纠正」两分。
   */
  readonly createVerb?: string;
}

function isInside(child: string, parent: string): boolean {
  if (child === parent) return false;
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 不创建任何东西地求「将来建出来」的目录的真实路径。
 *
 * why 需要它：scope 目录可能还不存在，而**判断它落在哪个检出**必须在 mkdir 之前做
 * （mkdir 到检出外就是副作用）。故先解析最近的已存在祖先，再把剩余段拼回去。
 */
async function prospectiveRealPath(target: string): Promise<string> {
  const pending: string[] = [];
  let current = target;
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return path.join(real, ...pending.slice().reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return target;
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * 必需集合：packages 下各包 package.json 的 name 字段（@stratix/ 前缀者）。
 *
 * 与 scripts/start-gateway-verified.mjs 门⑤**同口径**：目录读不动 / manifest 读不动 /
 * JSON 坏 / name 不带前缀 ⇒ 一律跳过（不硬猜；起不来时另有报错兜底）。
 */
export async function listStratixScopePackages(packagesRoot: string): Promise<StratixScopePackage[]> {
  const packagesDirectory = path.join(packagesRoot, 'packages');
  let dirents;
  try {
    dirents = await fs.readdir(packagesDirectory, { withFileTypes: true });
  } catch {
    return [];
  }
  const packages: StratixScopePackage[] = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    let name: unknown;
    try {
      const raw = await fs.readFile(path.join(packagesDirectory, dirent.name, 'package.json'), 'utf8');
      name = (JSON.parse(raw) as { name?: unknown }).name;
    } catch {
      continue;
    }
    if (typeof name !== 'string' || !name.startsWith(SCOPE_PREFIX)) continue;
    const shortName = name.slice(SCOPE_PREFIX.length);
    if (shortName.length === 0) continue;
    packages.push({ name, shortName, packageDir: dirent.name });
  }
  packages.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return packages;
}

/**
 * 装齐 @stratix 软链族：缺则建、绝对/坏/别处的链则**自愈**为相对链。
 *
 * 返回处置清单（逐条链），供调用方留痕与守卫测试断言。
 */
export async function ensureStratixLinkFamily(
  options: EnsureStratixLinkFamilyOptions,
): Promise<StratixLinkFamilyReport> {
  const logger = options.logger ?? ((): void => undefined);
  const entries: StratixLinkFamilyEntry[] = [];
  const packages = await listStratixScopePackages(options.packagesRoot);
  if (packages.length === 0) {
    return { scopeDir: options.scopeDir, packagesRoot: options.packagesRoot, entries };
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(options.packagesRoot);
  } catch {
    return { scopeDir: options.scopeDir, packagesRoot: options.packagesRoot, entries };
  }
  const prospectiveScope = await prospectiveRealPath(options.scopeDir);
  if (!isInside(prospectiveScope, realRoot)) {
    for (const item of packages) {
      entries.push({
        name: item.name,
        shortName: item.shortName,
        linkPath: path.join(options.scopeDir, item.shortName),
        action: 'skipped',
        reason: 'scope_outside_checkout',
      });
    }
    logger(
      `[task-workspace] ${options.scopeLabel} @stratix 软链族跳过：scope 目录落在本检出外`
      + `（${prospectiveScope} ∉ ${realRoot}）`
    );
    return { scopeDir: options.scopeDir, packagesRoot: options.packagesRoot, entries };
  }

  await fs.mkdir(options.scopeDir, { recursive: true });
  const realScopeDir = await fs.realpath(options.scopeDir);
  const noteFor = (item: StratixScopePackage): string => {
    const text = typeof options.note === 'function' ? options.note(item) : options.note;
    return text ? `；${text}` : '';
  };

  for (const item of packages) {
    const linkPath = path.join(options.scopeDir, item.shortName);
    const packagePath = path.join(options.packagesRoot, 'packages', item.packageDir);
    let realPackage: string;
    try {
      realPackage = await fs.realpath(packagePath);
    } catch {
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'skipped', reason: 'package_missing',
      });
      continue;
    }
    // 相对目标：scope 目录 → 本检出的包目录（链所在真实目录为基准）。
    const relativeTarget = path.relative(realScopeDir, realPackage);
    const target = relativeTarget.split(path.sep).join('/');

    let existing = null;
    try {
      existing = await fs.lstat(linkPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (existing && !existing.isSymbolicLink()) {
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'skipped',
        reason: existing.isDirectory() ? 'real_directory' : 'not_a_symlink',
      });
      continue;
    }

    if (existing) {
      const previous = await fs.readlink(linkPath);
      let resolved: string | null = null;
      try {
        resolved = await fs.realpath(linkPath);
      } catch {
        resolved = null;
      }
      if (!path.isAbsolute(previous) && resolved === realPackage) {
        entries.push({
          name: item.name, shortName: item.shortName, linkPath, action: 'kept', target, resolved,
        });
        continue;
      }
      // 自愈：只摘链本身（不动它原来指向的目录），重建为相对链。
      await fs.unlink(linkPath);
      await fs.symlink(target, linkPath, 'dir');
      const nowResolved = await fs.realpath(linkPath);
      if (nowResolved !== realPackage) {
        throw new Error(
          `@stratix/${item.shortName} 软链指向异常：期望 ${realPackage}，实得 ${nowResolved}`
        );
      }
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'healed',
        target, previous, resolved: nowResolved,
      });
      logger(
        `[task-workspace] ${options.scopeLabel} @stratix/${item.shortName} ${options.linkNoun}已纠正：`
        + `${previous} -> ${target}（解析到 ${nowResolved}${noteFor(item)}）`
      );
      continue;
    }

    await fs.symlink(target, linkPath, 'dir');
    const resolved = await fs.realpath(linkPath);
    if (resolved !== realPackage) {
      throw new Error(`@stratix/${item.shortName} 软链指向异常：期望 ${realPackage}，实得 ${resolved}`);
    }
    entries.push({
      name: item.name, shortName: item.shortName, linkPath, action: 'created', target, resolved,
    });
    logger(
      `[task-workspace] ${options.scopeLabel} @stratix/${item.shortName} ${options.linkNoun}`
      + `${options.createVerb ?? '已建立'}：<missing> -> ${target}（解析到 ${resolved}${noteFor(item)}）`
    );
  }

  return { scopeDir: options.scopeDir, packagesRoot: options.packagesRoot, entries };
}
