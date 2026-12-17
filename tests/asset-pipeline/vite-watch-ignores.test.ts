/**
 * 单测：**vite watcher 排除大素材与上游缓存**（@since task_213 R3）。
 *
 * ★ 这条回归守的是什么：
 *   2026-12-06 父会话真启动候选 Vite UI 时拿到
 *     `Error: ENOSPC: System limit for number of file watchers reached`
 *   —— 候选 UI 起不来 ⇒ **连「真实 A/B 看一眼」都做不了**。
 *   根因：chokidar 3 对**每个文件**单独 `fs.watch` 一次，
 *   LPC 素材 304,155 张 PNG + 上游缓存里的第二份 ⇒ 六十多万个 inotify watch ⇒ 顶爆上限。
 *   修法：`server.watch.ignored` 把那三条路径整棵剪掉。
 *
 * ★ 为什么必须**可执行**（而不是读 `vite.config.ts` 找关键字）：
 *   源码里有 glob ≠ 规则进了 vite 配置 ≠ chokidar 认这个 glob —— 三件事。
 *   少一环就可能「看着配了、其实没生效」。
 *   所以这里**真起一个 vite dev server**，读它的 watcher **实际监听了哪些目录**。
 *
 * ★ 为什么「静态文件仍要 200」不在这条用例里断言：
 *   那是**运行时**事实，要真的发 HTTP 请求 —— 归本单的 Vite smoke（见实施记录）。
 *   这里只管「watcher 层面」：该排除的排干净、该 watch 的还在。
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '../..');
const PROBE_SCRIPT = join(REPO_ROOT, 'tests', 'asset-pipeline', 'vite-watch-probe.ts');
const TSX_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/** 探针输出（与 vite-watch-probe.ts 里的 ProbeOutcome 同构）。 */
interface ProbeOutcome {
  readonly watchedDirs: readonly string[];
  readonly leaked: readonly string[];
  readonly srcWatched: boolean;
  readonly ignored: readonly string[];
  readonly publicDir: string;
  readonly base: string;
  readonly proxy: Readonly<Record<string, unknown>>;
  readonly probesExisted: readonly boolean[];
  readonly inotifyWatches: number;
  readonly watcherErrors: readonly string[];
}

/** 这三条路径必须**不被 watch**（大素材 / 上游定义 / 上游缓存）。 */
const EXCLUDED_ROOTS = ['assets/spritesheets', 'assets/sheet_definitions', 'temp/lpc-upstream'];

describe('vite watcher 排除大素材与上游缓存（task_213 R3）', () => {
  let outcome: ProbeOutcome;
  let rawStdout = '';
  let rawStderr = '';

  beforeAll(() => {
    const result = spawnSync(TSX_BIN, [PROBE_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
    });
    rawStdout = result.stdout ?? '';
    rawStderr = result.stderr ?? '';

    if (result.status !== 0) {
      throw new Error(
        `vite watch 探针退出码 ${result.status}：\n${rawStderr}\n${rawStdout.slice(-4000)}`,
      );
    }

    const line = rawStdout
      .split('\n')
      .find((candidate) => candidate.startsWith('__VITE_WATCH_PROBE__'));
    if (!line) {
      throw new Error(
        `vite watch 探针没有输出结果标记：\n${rawStderr}\n${rawStdout.slice(-4000)}`,
      );
    }
    outcome = JSON.parse(line.slice('__VITE_WATCH_PROBE__'.length)) as ProbeOutcome;
  }, 200000);

  test('排除规则真的进了 vite 配置（不是只写在文档里）', () => {
    const ignored = outcome.ignored.join('\n');
    expect(ignored).toContain('spritesheets');
    expect(ignored).toContain('sheet_definitions');
    expect(ignored).toContain('lpc-upstream');
  });

  test('大素材 / 上游定义 / 上游缓存：**一个监听目录都不许有**', () => {
    expect(outcome.leaked).toEqual([]);
    // 顺带把「探针目录探测当时确实在盘上」钉住 ——
    // 不然「目录压根没建」也能得到一份空结论（自己骗自己）。
    expect(outcome.probesExisted).toEqual([true, true, true]);
  });

  test('代码目录仍在监听（不许把 HMR 一起关掉）', () => {
    expect(outcome.srcWatched).toBe(true);
    expect(outcome.watchedDirs.some((dir) => dir.startsWith('src/'))).toBe(true);
  });

  test('watcher 没有报错（ENOSPC 这类错误必须为零）', () => {
    expect(outcome.watcherErrors).toEqual([]);
  });

  // inotify 是 Linux 设施：非 Linux 平台没有 watch 计数口径，量级断言只在 Linux 跑。
  (process.platform === 'linux' ? test : test.skip)('inotify watch 数是「几千」量级，不是「几十万」量级', () => {
    // 装了素材时：LPC 素材 304,155 张 + 缓存里的第二份 ⇒ 没有排除就是 60 万+.
    // 排除之后只剩仓库自身的几千个文件。
    expect(outcome.inotifyWatches).toBeGreaterThan(0);
    expect(outcome.inotifyWatches).toBeLessThan(100000);
  });

  test('publicDir / base / 代理**没被动过**（本单只授权改 watch 排除）', () => {
    // publicDir 必须是 assets —— 动它就等于打断素材的静态服务（R2 的红线）。
    expect(outcome.publicDir.endsWith('/assets')).toBe(true);
    // base：配置里写的是 './'，vite 解析后会归一成 '/'（两种形态都认）。
    expect(['/', './']).toContain(outcome.base);
    expect(outcome.proxy['/api']).toBeDefined();
    expect(outcome.proxy['/textures']).toBeDefined();
    expect(outcome.proxy['/ws']).toBeDefined();

    // 再看一眼**配置源码**本身：这三样必须原样还在（不许借「修 watch」顺手改别的）。
    const source = readFileSync(join(REPO_ROOT, 'vite.config.ts'), 'utf-8');
    expect(source).toContain("publicDir: 'assets'");
    expect(source).toContain("base: './'");
    expect(source).toContain("target: 'http://127.0.0.1:7524'");
    expect(source).toContain("target: 'ws://127.0.0.1:7525'");
  });
});
