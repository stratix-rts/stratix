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
 *
 * task_1798002811788_1 两处接线上移：
 *   · EXCLUDED_ROOTS（判定域，扩入 .tmp-repro / coverage / playwright-report /
 *     test-results 同族临时目录）与 ProbeOutcome 形状抽到纯模块
 *     `./vite-watch-outcome` —— jest 用例与探针共享同一份，不再各抄一份漂移；
 *     本文件一被 import 就会跑 main()（可执行探针），消费者只许 import 那个纯模块。
 *   · 结果汇出行改走 `buildProbeOutcomeLine()`：超 200,000 码点**显式报错**（exit 1），
 *     绝不静默截断 —— R1（task_1797981093189_19）实测泄漏树规模 219,244 码点曾被静默放行。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createServer, resolveConfig } from 'vite';
import { EXCLUDED_ROOTS, PLANT_ROOTS, buildProbeOutcomeLine } from './vite-watch-outcome';
import type { ProbeOutcome } from './vite-watch-outcome';

/** 仓库根（探针在 tests/asset-pipeline/ 下）。 */
const ROOT = resolve(__dirname, '../..');

/** 探针目录名（放在真实运行时路径下，证明「那条路径」被排除了）。 */
const PROBE_DIR_NAME = '__vite_watch_probe__';

/**
 * vite 依赖预构建的缓存目录（探针内联指定，task_1798011399418_1 环境适配）。
 * why 不能用默认的 `node_modules/.vite`：任务 worktree 的 node_modules 是指向
 *   共享检出的**只读软链**，预构建写入 `node_modules/.vite/deps` 直接 EROFS
 *   （探针起不来）。把缓存重定向进仓库内 scratch（gitignored，收尾自动清理），
 *   预构建写入不落在共享检出上；只影响预构建产物的落盘位置，
 *   不影响 watcher 排除 / publicDir / base / proxy 这四类被断言的解析结果。
 */
const PROBE_CACHE_DIR = join(ROOT, '.stratix-scratch', 'vite-cache');

/** chokidar 的 watcher 表面（只用到我们需要的几个方法）。 */
interface WatcherLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  getWatched(): Record<string, string[]>;
  close(): Promise<void>;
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

  // 布防域（PLANT_ROOTS）≠ 判定域（EXCLUDED_ROOTS）：探针只往「稳定路径」放探针目录；
  // 生成型目录（.tmp-repro 及同族）只进判定域 —— 往里布防等于自己制造要防的泄漏，
  // 干净仓库也会凭空红。对生成目录的正确姿势是「真有残留 ⇒ leaked 抓出来显式红」。
  for (const excludedRoot of PLANT_ROOTS) {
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
      { configFile: join(ROOT, 'vite.config.ts'), root: ROOT, cacheDir: PROBE_CACHE_DIR },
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
      cacheDir: PROBE_CACHE_DIR,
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
      probesExisted: PLANT_ROOTS.map((excludedRoot) => existsSync(probePathFor(excludedRoot))),
      inotifyWatches: countInotifyWatches(),
      watcherErrors,
    };

    // 汇出守卫：超 PROBE_OUTCOME_MAX_CODEPOINTS 在这里显式 throw（进程 exit 1），
    // 绝不静默截断 —— 截断会让 jest 侧 parse 出一份看似成功的假结论（R1 的教训）。
    process.stdout.write(buildProbeOutcomeLine(outcome));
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
