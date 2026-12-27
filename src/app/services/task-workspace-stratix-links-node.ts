/**
 * task worktree 的 @stratix 软链族供给（@since task_1797579133238_3）。
 *
 * 事故背景（2026-12-18 核实证据）：engine 给任务建的 worktree 里
 * `node_modules/@stratix-rts/task-engine` 是**绝对链**，指向部署检出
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
 * - **并发自愈不互踩**：共享 scope 是全局位置且有多个供给入口 ⇒ 摘链/建链都容忍并发
 *   （ENOENT/EEXIST 先核对现场再决定），一次供给失败不牵连另一次。
 *
 * why scope 目录必须落在本检出内：`node_modules` 本身可能是指向**别的检出**的软链
 * （worktree 的根级 node_modules 就是这样），此时写进去的相对链会按**那个检出**解析 ——
 * 等于把别家的包链改坏（相对链的基准是链所在的真实目录）。故 scope 落在检出外 ⇒ 跳过并留日志。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 软链族认的仓内包 scope 前缀（contracts=@stratix、task-engine=@stratix-rts，12-27 发包改名后两 scope 并存）。 */
const SCOPE_PREFIXES = ['@stratix/', '@stratix-rts/'] as const;

/** 一个 @stratix/ 前缀的仓内包（必需集合的元素）。 */
export interface StratixScopePackage {
  /** package.json 的 name 字段（如 `@stratix-rts/task-engine`）。 */
  readonly name: string;
  /** 包名里的 scope（不含尾斜杠，如 `@stratix-rts`）——真 scope 链要落在 node_modules/<scope>/ 下。 */
  readonly scope: string;
  /** scope 之后的短名（如 `task-engine`）。 */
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

/** 放链时的并发重试上限（每次重试都重新核对现场，不盲目重试）。 */
const LINK_PLACE_MAX_ATTEMPTS = 4;

/**
 * 放链的结果：`placed` = 链已就位；`occupied` = 链位置上出现了**非链内容**（实目录）。
 */
type LinkPlacement = 'placed' | 'occupied';

/**
 * 把链位置变成「指向 realPackage 的相对链」，**容忍并发供给**。
 *
 * why 需要容忍并发：共享检出侧的 scope 是**全局共享位置**（`<检出>/node_modules/@stratix`），
 * 而供给函数有多个入口会同时跑（任务工作区创建 / 集成流水线 / MCP 基线预检）——
 * 两个进程同时自愈同一条链时，「摘链」与「建链」之间会互相踩：
 * 一方摘完另一方再摘 ⇒ ENOENT 抛错；一方建好另一方再建 ⇒ EEXIST 抛错。
 * 旧实现用 `fs.rm(path, { force: true })`（ENOENT 容忍）+ 裸 `fs.symlink`（EEXIST 不容忍），
 * 这里一并补上：摘链容忍 ENOENT、建链遇 EEXIST 时**先核对现状**（别人建对了就收工，
 * 建错了才再来一轮），并对「链位置上变成实目录」明确拒绝覆盖（不删别人的实装）。
 */
async function placeRelativeLink(
  linkPath: string,
  target: string,
  realPackage: string,
): Promise<LinkPlacement> {
  for (let attempt = 1; attempt <= LINK_PLACE_MAX_ATTEMPTS; attempt += 1) {
    const current = await fs.lstat(linkPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (current && !current.isSymbolicLink()) {
      // 链位置上出现实目录/实文件 ⇒ 原样保留（删别人的实装是破坏性动作）。
      return 'occupied';
    }
    if (current) {
      // 只摘链本身（不动它指向的目录）；ENOENT = 别人刚摘掉，属正常。
      await fs.unlink(linkPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
    }
    try {
      await fs.symlink(target, linkPath, 'dir');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        // 别人刚建好：先核对它对不对，对 ⇒ 收工，不对 ⇒ 下一轮重来。
        const resolved = await fs.realpath(linkPath).catch(() => null);
        if (resolved === realPackage) return 'placed';
        continue;
      }
      throw error;
    }
    const check = await resolvePlacedLink(linkPath, realPackage);
    if (check.kind === 'missing') {
      // 链被**同伴供给**摘走（摘链与建链之间的并发窗口）⇒ 重新核对现场再决定，不当失败。
      continue;
    }
    if (check.kind === 'mismatch') {
      throw new Error(`@stratix 软链指向异常：期望 ${realPackage}，实得 ${check.resolved}`);
    }
    return 'placed';
  }
  throw new Error(
    `@stratix 软链建立失败（并发重试 ${LINK_PLACE_MAX_ATTEMPTS} 次仍未就位）：${linkPath}`,
  );
}

/**
 * 放链后的核对次数上限（链被同伴供给摘走时重核）。
 */
const LINK_VERIFY_MAX_ATTEMPTS = 4;

/** 放链后核对的结论。 */
type PlacedLinkCheck =
  /** 链在位且落在期望的包上。 */
  | { readonly kind: 'ok'; readonly resolved: string }
  /** 链不在（被同伴供给摘走 / 尚未建出）—— 并发窗口，不是失败。 */
  | { readonly kind: 'missing' }
  /** 链在位但指向别处 —— 真异常，重核无意义。 */
  | { readonly kind: 'mismatch'; readonly resolved: string };

/**
 * 放链后核对链是否落在本检出的包上，**容忍并发摘链**。
 *
 * why 需要它：摘链与建链**不是原子的**（`placeRelativeLink` 先 unlink 再 symlink），
 * 同伴供给在窗口里把链摘走时，`realpath` 读到的链**不存在**（ENOENT）——
 * 旧实现不容忍 ENOENT，当场抛「软链指向异常」，把**别人的摘链**算成自己的失败。
 * 这里改成**有界重核**：链不在就稍后再核（同伴多半会把它建回去），
 * 核到位为止；确实不在 ⇒ 交回调用方按「链确实没了」处理（重放一次放链再核）。
 */
async function resolvePlacedLink(linkPath: string, realPackage: string): Promise<PlacedLinkCheck> {
  for (let attempt = 1; attempt <= LINK_VERIFY_MAX_ATTEMPTS; attempt += 1) {
    const resolved = await fs.realpath(linkPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (resolved !== null) {
      return resolved === realPackage
        ? { kind: 'ok', resolved }
        : { kind: 'mismatch', resolved };
    }
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  return { kind: 'missing' };
}

/** 收尾核对的结论（供供给主流程记处置）。 */
type FinalizeLinkResult =
  /** 链在位且落在期望的包上。 */
  | { readonly kind: 'ok'; readonly resolved: string }
  /** 链位置上出现了非链内容（实目录）⇒ 原样保留。 */
  | { readonly kind: 'occupied' }
  /** 重放放链后链仍不在位 —— 链确实没了，如实报「不在位」。 */
  | { readonly kind: 'missing' };

/**
 * 收尾核对：链不在 ⇒ **重放一次放链再核**；链在但指向别处 ⇒ 真异常（抛）。
 *
 * why 需要重放放链：`placeRelativeLink` 内部已经核过一次，但摘链与建链**不是原子的** ——
 * 同伴供给在「自己核完」之后、「这里再核」之前把链摘走时，收尾核对读到的是「链不在」。
 * 旧实现（裸 `fs.realpath`）不容忍 ENOENT，当场抛「软链指向异常」，
 * 把**别人的摘链**算成自己的失败；这里改成：链不在 ⇒ 重放一次放链（放链自身容忍并发）再核，
 * 核到位才收工。
 *
 * @param label 链的称呼（错误信息用，如 `@stratix-rts/task-engine`）。
 */
async function finalizePlacedLink(
  linkPath: string,
  target: string,
  realPackage: string,
  label: string,
): Promise<FinalizeLinkResult> {
  let check = await resolvePlacedLink(linkPath, realPackage);
  if (check.kind === 'missing') {
    // 链被同伴供给摘走（并发窗口）⇒ 重放一次放链再核。
    const replay = await placeRelativeLink(linkPath, target, realPackage);
    if (replay === 'occupied') return { kind: 'occupied' };
    check = await resolvePlacedLink(linkPath, realPackage);
  }
  if (check.kind === 'mismatch') {
    throw new Error(`${label} 软链指向异常：期望 ${realPackage}，实得 ${check.resolved}`);
  }
  if (check.kind === 'missing') return { kind: 'missing' };
  return { kind: 'ok', resolved: check.resolved };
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
    if (typeof name !== 'string') continue;
    const prefix = SCOPE_PREFIXES.find((candidate) => name.startsWith(candidate));
    if (prefix === undefined) continue;
    const shortName = name.slice(prefix.length);
    if (shortName.length === 0) continue;
    packages.push({ name, scope: prefix.slice(0, -1), shortName, packageDir: dirent.name });
  }
  packages.sort((left, right) => {
    if (left.scope !== right.scope) return left.scope < right.scope ? -1 : 1;
    if (left.shortName !== right.shortName) return left.shortName < right.shortName ? -1 : 1;
    return 0;
  });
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
    // 真 scope 解析链（12-27 改名后包可跨 scope）：包名真 scope ≠ 传入 scopeDir 的 scope 时，
    // 额外在同级 node_modules/<真scope>/<短名> 放一条链——node/tsc 的模块解析按真包名找，
    // 别名族（scopeDir/<短名>）只保证软链族形态不变，不参与解析。
    if (item.scope !== path.basename(options.scopeDir)) {
      const resolutionScopeDir = path.join(path.dirname(options.scopeDir), item.scope);
      try {
        await fs.mkdir(resolutionScopeDir, { recursive: true });
        const realResolutionDir = await fs.realpath(resolutionScopeDir);
        const resolutionTarget = path.relative(realResolutionDir, realPackage).split(path.sep).join('/');
        const resolutionPlacement = await placeRelativeLink(
          path.join(resolutionScopeDir, item.shortName), resolutionTarget, realPackage,
        );
        if (resolutionPlacement === 'placed') {
          logger(`[task-workspace] ${options.scopeLabel} ${item.name} 解析链就位（${item.scope}/${item.shortName}）`);
        }
      } catch (error) {
        // 解析链建不起来不拖垮主链族：主链（别名）照常供给，缺失在门⑤/套件里另有校验。
        logger(`[task-workspace] ${options.scopeLabel} ${item.name} 解析链供给失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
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
      // 读链文本也可能踩到并发（别人刚摘掉链）⇒ ENOENT 当作「链已不在」。
      const previous = await fs.readlink(linkPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '<missing>';
        throw error;
      });
      // 收尾核对（@since task_1797974053482_23）：走 resolvePlacedLink 的**有界重核**，
      // 链在并发窗口里被同伴摘走又放回时能认回「链仍在」⇒ 记 kept（不必多一次自愈 churn）。
      const check = await resolvePlacedLink(linkPath, realPackage);
      if (!path.isAbsolute(previous) && check.kind === 'ok') {
        entries.push({
          name: item.name, shortName: item.shortName, linkPath, action: 'kept', target,
          resolved: check.resolved,
        });
        continue;
      }
      // 自愈：只摘链本身（不动它原来指向的目录），重建为相对链。
      const placement = await placeRelativeLink(linkPath, target, realPackage);
      if (placement === 'occupied') {
        entries.push({
          name: item.name, shortName: item.shortName, linkPath, action: 'skipped', reason: 'real_directory',
        });
        continue;
      }
      // 收尾核对（@since task_1797974053482_23）：链被同伴摘走 ⇒ 重放一次放链再核，
      // 不再把**别人的摘链**算成自己的失败（旧的裸 realpath 在 ENOENT 上直接抛）。
      const finalized = await finalizePlacedLink(
        linkPath, target, realPackage, `${item.name}`,
      );
      if (finalized.kind === 'occupied') {
        entries.push({
          name: item.name, shortName: item.shortName, linkPath, action: 'skipped', reason: 'real_directory',
        });
        continue;
      }
      if (finalized.kind === 'missing') {
        throw new Error(
          `${item.name} 软链建立失败：并发摘链后重放放链仍不在位（${linkPath}）`
        );
      }
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'healed',
        target, previous, resolved: finalized.resolved,
      });
      logger(
        `[task-workspace] ${options.scopeLabel} ${item.name} ${options.linkNoun}已纠正：`
        + `${previous} -> ${target}（解析到 ${finalized.resolved}${noteFor(item)}）`
      );
      continue;
    }

    const placement = await placeRelativeLink(linkPath, target, realPackage);
    if (placement === 'occupied') {
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'skipped', reason: 'real_directory',
      });
      continue;
    }
    // 收尾核对（@since task_1797974053482_23）：同上，链被同伴摘走 ⇒ 重放一次放链再核。
    const finalized = await finalizePlacedLink(
      linkPath, target, realPackage, `${item.name}`,
    );
    if (finalized.kind === 'occupied') {
      entries.push({
        name: item.name, shortName: item.shortName, linkPath, action: 'skipped', reason: 'real_directory',
      });
      continue;
    }
    if (finalized.kind === 'missing') {
      throw new Error(
        `${item.name} 软链建立失败：并发摘链后重放放链仍不在位（${linkPath}）`
      );
    }
    entries.push({
      name: item.name, shortName: item.shortName, linkPath, action: 'created', target,
      resolved: finalized.resolved,
    });
    logger(
      `[task-workspace] ${options.scopeLabel} ${item.name} ${options.linkNoun}`
      + `${options.createVerb ?? '已建立'}：<missing> -> ${target}（解析到 ${finalized.resolved}${noteFor(item)}）`
    );
  }

  return { scopeDir: options.scopeDir, packagesRoot: options.packagesRoot, entries };
}
