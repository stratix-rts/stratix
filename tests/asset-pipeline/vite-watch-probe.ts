/**
 * 可执行探针（task_213 R3）：**真起一个 vite dev server**，读它的 watcher
 * **实际**监听了哪些目录 —— 用事实回答「watcher 排除规则真的生效了吗」。
 *
 * ★ 为什么必须是「可执行」而不是「读配置源码找关键字」：
 *   `vite.config.ts` 里写一行 `ignored: [...]` 是一回事，
 *   chokidar **真的不进去递归**是另一回事 —— 后者才决定 30 万 PNG 会不会顶爆
 *   inotify 的 watcher 上限（父会话实测 `ENOSPC: System limit for number of
 *   file watchers reached`，dev server 直接起不来）。
 *   源码里有 glob ≠ 规则进了 vite 配置 ≠ chokidar 认这个 glob —— 三件事，
 *   这里只认最后一件事的**可观测后果**（watcher 实际监听了哪些目录）。
 *
 * ★ 怎么做到「确定性」：
 *   先在**真实运行时路径**上放探针目录（`assets/spritesheets/`、
 *   `assets/sheet_definitions/`、`temp/lpc-upstream/`），
 *   再起 server 看这些目录**有没有**被监听 ——
 *   装了素材的机器上是「整棵 16k 目录子树」，没装素材的机器上是探针目录，
 *   两种情况下结论都一样：**不该被监听的就一个都不许被监听**。
 *
 * 用法：`npx tsx tests/asset-pipeline/vite-watch-probe.ts`
 * 输出：最后一行 `__VITE_WATCH_PROBE__<JSON>`（给 jest 用例解析）。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createServer, resolveConfig } from 'vite';

/** 仓库根（探针在 tests/asset-pipeline/ 下）。 */
const ROOT = resolve(__dirname, '../..');

/** 探针目录名（放在真实运行时路径下，证明「那条路径」被排除了）。 */
const PROBE_DIR_NAME = '__vite_watch_probe__';

/**
 * 必须被 watch 排除的三条路径（相对仓库根，posix 风格）。
 * why 是这三条：LPC 素材本体（304k PNG）、上游素材定义、上游浅克隆缓存（第二份素材）。
 */
const EXCLUDED_ROOTS = [
  'assets/spritesheets',
  'assets/sheet_definitions',
  'temp/lpc-upstream',
] as const;

/** chokidar 的 watcher 表面（只用到我们需要的几个方法）。 */
interface WatcherLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  getWatched(): Record<string, string[]>;
  close(): Promise<void>;
}

/** 探针结果（给 jest 断言用）。 */
interface ProbeOutcome {
  /** 仓库相对路径的监听目录（posix 风格）。 */
  readonly watchedDirs: readonly string[];
  /** 落在被排除路径里、却仍被监听的目录（**必须为空**）。 */
  readonly leaked: readonly string[];
  /** 代码目录是否仍在监听（**必须为 true** —— 不能把 HMR 一起关掉）。 */
  readonly srcWatched: boolean;
  /** vite 解析后 `server.watch.ignored` 的全部内容。 */
  readonly ignored: readonly string[];
  /** vite 解析后的 `publicDir`（绝对路径）—— 必须仍是 assets（R2 的红线：动它就打断素材服务）。 */
  readonly publicDir: string;
  /** vite 解析后的 `base`。 */
  readonly base: string;
  /** vite 解析后的 dev server 代理表（必须与本单之前一致）。 */
  readonly proxy: Readonly<Record<string, unknown>>;
  /** 探针目录在**探测当时**是否真的存在（存在 ⇒ 结论不是「目录压根没建」的空结论）。 */
  readonly probesExisted: readonly boolean[];
  /** 进程当前的 inotify watch 数（对象级证据，不靠目录计数推测）。 */
  readonly inotifyWatches: number;
  /** watcher 报错（ENOSPC 等）—— 非空即失败。 */
  readonly watcherErrors: readonly string[];
}

/** 把绝对路径转成相对仓库根的 posix 风格；不在仓库内则原样返回。 */
function toRepoRelative(absolutePath: string): string {
  const rel = relative(ROOT, absolutePath);
  if (!rel || rel.startsWith('..')) return absolutePath.split(sep).join('/');
  return rel.split(sep).join('/');
}

/**
 * 数本进程当前占用的 inotify watch 数。
 * why 要这个数：「目录数」只是间接指标，**watch 数**才是系统上限真正卡的东西
 *   （父会话的 ENOSPC 就是这个数顶爆的）。
 */
function countInotifyWatches(): number {
  const fdinfoDir = '/proc/self/fdinfo';
  if (!existsSync(fdinfoDir)) return -1;
  let count = 0;
  let entries: string[];
  try {
    entries = readdirSync(fdinfoDir);
  } catch {
    return -1;
  }
  for (const entry of entries) {
    try {
      const text = readFileSync(join(fdinfoDir, entry), 'utf-8');
      const matches = text.match(/^inotify wd:/gm);
      if (matches) count += matches.length;
    } catch {
      // fd 可能在枚举过程中被关掉 —— 跳过，不影响结论。
    }
  }
  return count;
}

/** 探针目录（真实运行时路径下）。 */
function probePathFor(excludedRoot: string): string {
  return join(ROOT, excludedRoot, PROBE_DIR_NAME);
}

/**
 * 建探针目录，并记下「哪些上级目录是我们顺手建的」（收尾时要还回去 ——
 * 不能在没装素材的干净 clone 上留下 `assets/spritesheets/` 这种空壳）。
 */
function createProbes(): { created: string[]; toRemove: string[] } {
  const created: string[] = [];
  const toRemove: string[] = [];

  for (const excludedRoot of EXCLUDED_ROOTS) {
    const probeDir = probePathFor(excludedRoot);
    // 上级目录链：assets/spritesheets、assets、temp/lpc-upstream、temp …
    const chain: string[] = [];
    let current: string = excludedRoot;
    while (current && current !== '.') {
      chain.unshift(join(ROOT, current));
      const parent = join(ROOT, current, '..');
      current = parent === ROOT ? '' : relative(ROOT, parent);
    }
    for (const dir of chain) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
        created.push(dir);
      }
    }
    mkdirSync(probeDir, { recursive: true });
    // 用 .txt 而不是 .json：sheet 定义目录会被元数据生成器扫描，
    // 放个 .json 进去会污染「元数据确定性」那条回归用例。
    writeFileSync(join(probeDir, 'probe.txt'), 'vite watch 探针（用完即删）\n', 'utf-8');
    toRemove.push(probeDir);
  }

  return { created, toRemove };
}

/** 收尾：删探针目录；顺手建出来的上级目录若已空也删掉。 */
function removeProbes(created: readonly string[]): void {
  // 深的先删（浅的目录里有深的那层，不空 ⇒ 删不掉）。
  for (const dir of [...created].reverse()) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响结论（收尾尽力而为）。
    }
  }
}

/**
 * 等 watcher **把初始目录树爬完**。
 *
 * ★ why 不能只等 chokidar 的 'ready'（踩过的坑，写下来免得再踩）：
 *   chokidar 3 的 `_handleRead` 里，子项是**不 await** 就丢进 `_addToNodeFs` 的
 *   （`nodefs-handler.js:498`），而 'ready' 的计数只跟**顶层**条目有关 ⇒
 *   **'ready' 可能在整棵树还没爬完时就响了**。
 *   实测：只等 'ready' 就去读 `getWatched()`，拿到的是**半棵树**（5 个目录 / 8 个 watch）
 *   —— 而那正是**最容易骗过自己**的时刻（「一个泄漏目录都没有 ⇒ 通过」）。
 *   所以这里改成「等监听集合**不再变化**」：连续 stableMs 内目录数/条目数都不变，
 *   才算爬完；再叠加 'ready' 已响、且 watcher 没报错。
 */
async function waitForWatcherSettled(
  watcher: WatcherLike,
  options: { timeoutMs: number; stableMs: number; pollMs: number },
): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  let lastSignature = '';
  let lastChangeAt = Date.now();

  for (;;) {
    const readyEmitted = (watcher as unknown as { _readyEmitted?: boolean })._readyEmitted === true;
    const watched = watcher.getWatched();
    const dirs = Object.keys(watched);
    const children = dirs.reduce((total, dir) => total + watched[dir].length, 0);
    const signature = `${dirs.length}:${children}`;

    if (signature !== lastSignature) {
      lastSignature = signature;
      lastChangeAt = Date.now();
    } else if (readyEmitted && Date.now() - lastChangeAt >= options.stableMs) {
      return;
    }

    if (Date.now() > deadline) {
      throw new Error(
        `watcher 在 ${options.timeoutMs}ms 内没有稳定下来（最后签名 ${lastSignature}）`,
      );
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, options.pollMs));
  }
}

async function main(): Promise<void> {
  // ① 探针目录先建好（证明「那条路径存在，只是不该被监听」）。
  const { created, toRemove } = createProbes();
  const watcherErrors: string[] = [];
  let server: Awaited<ReturnType<typeof createServer>> | null = null;

  try {
    // ② 解析仓库的 vite 配置 —— 证明排除规则**真的进了 vite 配置**。
    const resolved = await resolveConfig(
      { configFile: join(ROOT, 'vite.config.ts'), root: ROOT },
      'serve',
    );
    const ignoredRaw = resolved.server.watch?.ignored;
    const ignoredList =
      ignoredRaw == null
        ? []
        : Array.isArray(ignoredRaw)
          ? ignoredRaw.map(String)
          : [String(ignoredRaw)];

    // ③ 真起一个 dev server（middleware 模式：不占端口，探针不与别人的服务打架）。
    server = await createServer({
      configFile: join(ROOT, 'vite.config.ts'),
      root: ROOT,
      server: { middlewareMode: true },
    });

    const watcher = server.watcher as unknown as WatcherLike;
    watcher.on('error', (error: unknown) => {
      watcherErrors.push(error instanceof Error ? error.message : String(error));
    });

    try {
      await waitForWatcherSettled(watcher, {
        timeoutMs: 120000,
        stableMs: 2000,
        pollMs: 250,
      });
    } catch (error) {
      watcherErrors.push((error as Error).message);
    }

    const watched = watcher.getWatched();
    // 按仓库相对路径重建一张表（键与 toRepoRelative 同源，避免拼路径对不上）。
    const watchedByRel = new Map<string, string[]>();
    for (const [absolute, children] of Object.entries(watched)) {
      watchedByRel.set(toRepoRelative(absolute), children);
    }
    const watchedDirs = [...watchedByRel.keys()];

    // ④ 结论：被排除的三条路径下，一个监听目录都不许有。
    const leaked = watchedDirs.filter((dir) =>
      EXCLUDED_ROOTS.some(
        (excludedRoot) => dir === excludedRoot || dir.startsWith(`${excludedRoot}/`),
      ),
    );

    // ⑤ 代码目录必须**仍在**监听，而且要看到**源码文件本身**（不许把 HMR 一起关掉）。
    //   why 查「文件」而不只是查「目录」：目录在 ≠ 文件被 watch ——
    //   只等目录出现的话，爬一半的假象也能骗过这条断言（这坑踩过，见 waitForWatcherSettled）。
    const srcWatched = watchedDirs.some((dir) => {
      if (dir !== 'src' && !dir.startsWith('src/')) return false;
      const children = watchedByRel.get(dir) ?? [];
      return children.some((child) => child.endsWith('.ts') || child.endsWith('.vue'));
    });

    const outcome: ProbeOutcome = {
      watchedDirs,
      leaked,
      srcWatched,
      ignored: ignoredList,
      publicDir: resolved.publicDir,
      base: resolved.base,
      proxy: (resolved.server.proxy ?? {}) as Readonly<Record<string, unknown>>,
      // 探测当时探针目录确实在盘上（收尾才删）—— 空结论要不得。
      probesExisted: EXCLUDED_ROOTS.map((excludedRoot) => existsSync(probePathFor(excludedRoot))),
      inotifyWatches: countInotifyWatches(),
      watcherErrors,
    };

    process.stdout.write(`__VITE_WATCH_PROBE__${JSON.stringify(outcome)}\n`);
  } finally {
    // ⑥ 收尾：关掉 server（释放 watcher）+ 删掉探针目录（不留残渣）。
    if (server) {
      try {
        await server.close();
      } catch {
        // 关不掉也要继续删探针 —— 收尾尽力而为。
      }
    }
    for (const dir of toRemove) {
      rmSync(dir, { recursive: true, force: true });
    }
    removeProbes(created);
  }
}

main().then(
  () => {
    process.exit(0);
  },
  (error: unknown) => {
    process.stderr.write(`[vite-watch-probe] 失败：${(error as Error).stack ?? String(error)}\n`);
    process.exit(1);
  },
);
