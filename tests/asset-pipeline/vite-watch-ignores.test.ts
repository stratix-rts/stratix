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
 *
 * ★ task_1798002811788_1 追加（R1 task_1797981093189_19 两处接线的落地）：
 *   · 排除表 / 结果形状 / 汇出守卫抽到纯模块 `./vite-watch-outcome`（判据单一事实源，
 *     探针与这里共享，不再各抄一份漂移）。
 *   · 泄漏树回归组：真布防自有命名域 `.tmp-repro/probe-leak-<mkdtemp>/`
 *     （task_1798013038998_7 迁入；R1 实测泄漏形态：整仓副本含 dist/frontend
 *     素材树 16509 目录 ⇒ outcome 219,244 码点）⇒ 探针必须把泄漏树
 *     **抓进 `leaked`**（判定域扩大真实生效 —— 抓出来，不是瞒报），且跑完必须清干净。
 *   · 汇出守卫回归：outcome 超 200,000 码点必须**显式报错**（进程 exit 1），
 *     不许回到「静默截断、jest parse 出看似成功的假结论」的旧行为。
 *   · 「泄漏树不计入 watchedDirs」的根治点在 `vite.config.ts` 的 `server.watch.ignored`
 *     （合同外，缺口已归 mission_1798004740389_5）：本套件先把探针侧判定与守卫钉死。
 *
 * ★ task_1798013038998_7（R2 返修：全量 jest 共存修复）：
 *   · 泄漏布防迁自有命名域：`.tmp-repro/probe-leak-<mkdtemp>/`（原借用
 *     `.tmp-repro/jest-226/`，那是 task-engine 集成夹具的地盘，afterAll 强清
 *     会删掉并行方正在用的夹具）；afterAll 只清自家子树，`.tmp-repro` 根仅在
 *     空时删，永不碰 jest-226。
 *   · 基线组的 jest-226 共存白名单：全量并行时对方夹具的 leaked 条目属合法共存
 *     （契约见「同族判定域」用例注释，交叉引用对方 file:line）。
 *
 * ★ task_1798051540855_20（= mission_1798004740389_5 收口）：配置面与判定域**同源**。
 *   · `vite.config.ts` 的 `server.watch.ignored` 追加了 `.tmp-repro / coverage /
 *     playwright-report / test-results` 四条 ⇒ 清单 = 判定域 EXCLUDED_ROOTS 的逐条像。
 *   · 本套件随之**口径翻转**（按上文各处「前提变更…请同步改口径」的内嵌指示）：
 *     playwright-report 由「如实上报」改为「真排除」；泄漏树由「被爬进 watchedDirs」
 *     改为「不在 watchedDirs」。翻转方向是**变强**（钉「根本不被 watch」），
 *     不是放松（没有一条断言被删掉或改松 —— 布防树仍在盘上，用例当场断言）。
 *   · 新增「排除清单与探针判定域逐条同源」用例（**可执行**面：vite 真实解析后的
 *     server.watch.ignored ≡ 判定域的像）；**静态**面与 R2 缺口的复现证据见
 *     tests/asset-pipeline/vite-watch-ignored-roots.test.ts。
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { join, resolve } from 'path';
import {
  EXCLUDED_ROOTS,
  PLANT_ROOTS,
  PROBE_OUTCOME_LINE_RE,
  PROBE_OUTCOME_MARKER,
  PROBE_OUTCOME_MAX_CODEPOINTS,
  buildProbeOutcomeLine,
} from './vite-watch-outcome';
import type { ProbeOutcome } from './vite-watch-outcome';

const REPO_ROOT = resolve(__dirname, '../..');
const PROBE_SCRIPT = join(REPO_ROOT, 'tests', 'asset-pipeline', 'vite-watch-probe.ts');
const TSX_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/**
 * 原始三条排除（task_213 R3：大素材 / 上游定义 / 上游缓存）。
 * 探针在**这三条**下布防（PLANT_ROOTS 同源）⇒ 用「布防目录不许泄漏」钉住它们；
 * `.tmp-repro` 及同族是生成型目录（探针不布防，见 vite-watch-outcome.ts 注释），
 * 由下面的泄漏树回归组专门钉。
 */
const ORIGINAL_EXCLUDED_ROOTS = PLANT_ROOTS;

/** 从探针 stdout 里找结果标记行（正则单一事实源在共享契约模块）。 */
function findOutcomeLine(stdout: string): string | undefined {
  return stdout.split('\n').find((candidate) => PROBE_OUTCOME_LINE_RE.test(candidate));
}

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

    const line = findOutcomeLine(rawStdout);
    if (!line) {
      throw new Error(
        `vite watch 探针没有输出结果标记：\n${rawStderr}\n${rawStdout.slice(-4000)}`,
      );
    }
    outcome = JSON.parse(line.slice(PROBE_OUTCOME_MARKER.length)) as ProbeOutcome;
  }, 200000);

  test('排除规则真的进了 vite 配置（不是只写在文档里）', () => {
    const ignored = outcome.ignored.join('\n');
    expect(ignored).toContain('spritesheets');
    expect(ignored).toContain('sheet_definitions');
    expect(ignored).toContain('lpc-upstream');
  });

  test('排除清单与探针判定域**逐条同源**（配置面 = EXCLUDED_ROOTS 的像）', () => {
    // ★ 本单（task_1798051540855_20）收口的正是「两处不同源」：
    //   判定域（EXCLUDED_ROOTS）决定「报不报」，配置面（server.watch.ignored）决定
    //   「vite 爬不爬」—— 不同源时泄漏树照旧进 watch 表（R2 实测基线：
    //   reports/weak-model/task_1798011399418_1.md:62）。
    //   这里钉的是**可执行**的那一面：outcome.ignored 是 vite **真实解析后**的
    //   server.watch.ignored（探针从 resolveConfig 读出来的），不是源码文本 ——
    //   源码里有 glob ≠ 规则进了 vite 配置 ≠ chokidar 认这个 glob。
    //   逐条 + 顺序敏感：判定域扩族时配置面必须**同步**跟上，少一条即红。
    expect(outcome.ignored).toEqual(EXCLUDED_ROOTS.map((root) => `**/${root}/**`));
  });

  test('大素材 / 上游定义 / 上游缓存：**一个监听目录都不许有**', () => {
    // 断言口径 = 本用例标题的原始三条（与布防域 PLANT_ROOTS 同源，task_213 R3 原始语义）。
    // why 不再断言整个判定域为空：判定域（EXCLUDED_ROOTS）里的同族生成目录包含
    //   **tracked 基线**（playwright-report/index.html 在 git 树里，f1c85800 线；
    //   .gitignore 的 playwright-report/ 对 tracked 文件不生效）⇒ 它必然被 watch、
    //   也必然被判定域如实抓进 leaked —— 这是「抓出来不瞒报」的正确行为，
    //   不是回归。同族目录的口径由下面两条用例分别钉死；根治点（把 tracked 基线
    //   移出 watch 面）在 vite.config.ts 的 server.watch.ignored，
    //   归 mission_1798004740389_5（合同外，本单不动）。
    const leakedUnderOriginal = outcome.leaked.filter((dir) =>
      ORIGINAL_EXCLUDED_ROOTS.some(
        (originalRoot) => dir === originalRoot || dir.startsWith(`${originalRoot}/`),
      ),
    );
    expect(leakedUnderOriginal).toEqual([]);
    // 顺带把「探针目录探测当时确实在盘上」钉住 ——
    // 不然「目录压根没建」也能得到一份空结论（自己骗自己）。
    // 布防域随 PLANT_ROOTS 走（不再写死 [true, true, true]）。
    expect(outcome.probesExisted).toEqual(PLANT_ROOTS.map(() => true));
  });

  test('同族判定域：无残留的生成目录一个都不报；tracked 基线已真排除', () => {
    // ① .tmp-repro / coverage / test-results 在干净基线（跑前无残留）下必须一个都不报
    //   —— 它们不该被 watch；报了 = 有残留 = 如实红。
    //   ★ 收口后（task_1798051540855_20 = mission_1798004740389_5 落了 vite.config.ts 的
    //   server.watch.ignored）：这族目录整棵不在 watch 面 ⇒ 判定域根本扫不到它们
    //   （断言方向不变、强度不变：一条都不许出现）。
    const untrackedGenResidue = outcome.leaked.filter((dir) =>
      (['.tmp-repro', 'coverage', 'test-results'] as const).some(
        (genRoot) => dir === genRoot || dir.startsWith(`${genRoot}/`),
      ),
    );
    //   ★ 共存口径（task_1798013038998_7）：`.tmp-repro/jest-226/` 是
    //   src/app/__tests__/task-engine-package-dir.test.ts:76-77 的集成夹具命名域
    //   （`INTEGRATION_FIXTURE_BASE = .tmp-repro/jest-226`）。该套件起真 gateway
    //   子进程，夹具存活数分钟；全量 jest 并行跑时，探针基线跑可能恰逢其共存窗口
    //   ⇒ 该命名域里的 leaked 条目属**合法共存**，非泄漏（对方 afterAll
    //   同文件 :175-184 强清 jest-226 整目录兜底，跑后必清，不留残）。
    //   ★ 收口后这条白名单退成**双保险**（真排除 ⇒ `.tmp-repro` 整族不再进 watch 面），
    //   保留不动：哪天有人把 watch.ignored 的那条删了，白名单还能挡住并发互扰的红。
    //   白名单只认两个形态：
    //     a) `.tmp-repro/jest-226/…` 子树 —— 上面的集成夹具命名域；
    //     b) 裸壳 `.tmp-repro` —— 对方模块求值期的同步 mkdirSync
    //        （同文件 :79-92 repoLayoutDirWritable，jest 用例注册发生在 beforeAll
    //        之前 ⇒ 基目录在建套件时就被递归建出）与 afterAll 的强清边界
    //        （只清 jest-226、留壳）都会让 `.tmp-repro` 以**空目录**形态短暂存在
    //        —— 父会话红点 `Received: [".tmp-repro"]` 正是裸壳形态。
    //   `coverage` / `test-results` 与 jest-226 **之外**的 `.tmp-repro/**`（含
    //   自家 probe-leak-* 残留）照旧**如实红**，一个都不许出现。
    const legalCoexistResidue = untrackedGenResidue.filter(
      (dir) => dir === '.tmp-repro/jest-226' || dir.startsWith('.tmp-repro/jest-226/'),
    );
    const illegalResidue = untrackedGenResidue.filter(
      (dir) => !legalCoexistResidue.includes(dir),
    );
    const illegalNonShell = illegalResidue.filter((dir) => dir !== '.tmp-repro');
    expect(illegalNonShell).toEqual([]);
    // ② playwright-report 含 tracked 基线文件（index.html）⇒ **收口前**必然出现在 leaked。
    //   ★ 前提变更**已发生**：本组所属 mission_1798004740389_5（= 本单
    //   task_1798051540855_20）把 vite.config.ts 的 server.watch.ignored 收口到与
    //   判定域同源 ⇒ playwright-report 整棵被剪出 watch 面。按原注释的指示改口径：
    //   断言 leaked **不含** playwright-report（真排除）。
    //   why 这是「变强」不是「放松」：收口前它钉的是「如实报出」，收口后它钉的是
    //   「根本不会被 watch」——判据（EXCLUDED_ROOTS）一条没少，只是 watch 面干净了。
    const trackedBaseline = outcome.leaked.filter(
      (dir) => dir === 'playwright-report' || dir.startsWith('playwright-report/'),
    );
    expect(trackedBaseline).toEqual([]);
  });

  test('判定域含 .tmp-repro 及同族临时目录（R1 泄漏树的收口接线，不许回退）', () => {
    // 判据单一事实源在 vite-watch-outcome.ts：排除表扩族后，探针的 leaked
    // 扫描范围必须覆盖生成型目录 —— 这条把「表里真的有」钉死，防止哪天被悄悄删掉。
    for (const genRoot of ['.tmp-repro', 'coverage', 'playwright-report', 'test-results'] as const) {
      expect(EXCLUDED_ROOTS).toContain(genRoot);
    }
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

// ============================================================================
// 泄漏树回归：布防的泄漏树**不进** vite 的 watch 表，跑完必须清干净
//   （task_1798002811788_1 布防 → task_1798051540855_20 收口）
// ============================================================================
//
// R1（task_1797981093189_19）实测的泄漏形态：布防 scratch 下的整仓副本
// 含 dist/frontend 素材树 16509 目录 ⇒ chokidar 爬入 ⇒ watchedDirs 计入泄漏树 ⇒
// outcome 219,244 码点。R2（task_1798002811788_1）把断言钉成两层：
//   ① 布防泄漏后探针 `leaked` **非空**（判定域扩大真实生效 —— 抓出来，不瞒报）；
//   ② 布防目录确实被爬进 watchedDirs（钉死「vite 默认排除不含 .tmp-repro」这个前提）。
// ★ 收口后（= 本单 task_1798051540855_20 = mission_1798004740389_5）：
//   按上面 ② 那条内嵌指示改口径 —— 断言从「被爬进 watchedDirs」翻成
//   「**不在** watchedDirs」（真排除 = 根治形态），①同时翻成「leaked 不再有它」。
//   翻转是变强不是放松：布防树仍在盘上（用例当场断言树在），只是不再被 watch。
// 「跑完清干净」在 afterAll 里删完即断言（测试体内盘上还有 ⇒ 只能在清理后判）。

/**
 * 泄漏布防域的宿主根（task_1798013038998_7 起固定为 `.tmp-repro`）：布防目录
 * 落在 `<本常量>/probe-leak-<mkdtemp>/layout-<mkdtemp>/` 下。
 * ★ why 不再借用 `.tmp-repro/jest-226/`（R1 以来的旧 scratch 约定）：那是
 *   src/app/__tests__/task-engine-package-dir.test.ts:76-77 的集成夹具专用命名域
 *   （该套件起真 gateway 子进程，夹具存活数分钟）。全量 jest 并行跑时两套件共存，
 *   探针 afterAll 若强清 jest-226 整目录，会把对方**正在用的夹具整树删掉**
 *   ⇒ 对方套件连锁假红。故布防迁到自有 `probe-leak-` 前缀命名域 —— 谁的孩子谁抱走：
 *   afterAll 只清自家 probe-leak-<mkdtemp> 子树，`.tmp-repro` 根仅在空时删，
 *   **永不碰 jest-226**。
 */
const LEAK_PLANT_PARENT = join(REPO_ROOT, '.tmp-repro');

/** 布防出来的泄漏目录（mkdtemp 保证并发/重跑不撞名）。 */
let leakDir: string | null = null;

/**
 * 本套件本轮布防用的 `probe-leak-<mkdtemp>` 根（beforeAll 里 mkdtemp 实例化；
 * afterAll 整目录清掉 —— task_1798013038998_7 的「谁的孩子谁抱走」收尾边界）。
 */
let probeLeakRoot: string | null = null;

describe('泄漏树回归：探针抓出 .tmp-repro 泄漏 + 跑完清干净（task_1798002811788_1）', () => {
  let leakOutcome: ProbeOutcome;

  beforeAll(() => {
    // ① 布防泄漏：`.tmp-repro/probe-leak-<mkdtemp>/layout-XXXX/dist/<1000 假目录>`。
    //   why 1,000（task_1798011399418_1 按实测重钉，R2 草案的 3,000 超守卫）：
    //   每个泄漏目录的路径在 outcome 里是**双份携带**（watchedDirs 一份 + leaked 一份，
    //   实测每目录 ≈106 码点）。真实探针实测：3,000 目录 ⇒ outcome 342,118 码点，
    //   已超 200,000 守卫上限（探针 exit 1，本组 parse 不到 outcome、套件自红）——
    //   「守卫在超长场景显式报错」正好由那次实跑单独钉死（留档 reports/weak-model）；
    //   本组的布防规模必须停在守卫内：1,000 目录 ⇒ ≈13 万码点（干净基线 23,963 +
    //   1,000 × ≈106），留有裕量。1,000 目录足以证明「泄漏树被爬进 watchedDirs /
    //   leaked 抓出来」这两件事。
    //   布防域迁自有命名域（task_1798013038998_7）：先递归建出 `.tmp-repro` 宿主根
    //   （定向单跑时它可能不存在；mkdtempSync 不建缺失的父目录 —— 首版迁移丢了
    //   这步被定向复跑抓出 ENOENT，恢复），再 mkdtemp 出 `probe-leak-` 前缀的
    //   套件专属根，再在其下布防 layout —— 与 task-engine 集成夹具命名域 jest-226
    //   （src/app/__tests__/task-engine-package-dir.test.ts:77）互不相交，收尾各清各的。
    mkdirSync(LEAK_PLANT_PARENT, { recursive: true });
    probeLeakRoot = mkdtempSync(join(LEAK_PLANT_PARENT, 'probe-leak-'));
    leakDir = mkdtempSync(join(probeLeakRoot, 'layout-'));
    const fakeDist = join(leakDir, 'dist');
    mkdirSync(fakeDist, { recursive: true });
    for (let index = 0; index < 1_000; index += 1) {
      mkdirSync(join(fakeDist, `chunk-${String(index).padStart(5, '0')}`), { recursive: true });
    }

    // ② 带着泄漏跑探针（同一探针、同一口径；退出码非 0 直接报布防现场）。
    const result = spawnSync(TSX_BIN, [PROBE_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const stdout = result.stdout ?? '';
    if (result.status !== 0) {
      throw new Error(
        `泄漏布防（${leakDir}）下探针退出码 ${result.status}：\n${result.stderr ?? ''}\n${stdout.slice(-4000)}`,
      );
    }
    const line = findOutcomeLine(stdout);
    if (!line) {
      throw new Error(
        `泄漏布防下探针没有输出结果标记：\n${result.stderr ?? ''}\n${stdout.slice(-4000)}`,
      );
    }
    leakOutcome = JSON.parse(line.slice(PROBE_OUTCOME_MARKER.length)) as ProbeOutcome;
  }, 200000);

  test('判定域仍覆盖 .tmp-repro，但泄漏树已**不再**进 leaked（watch 面真排除）', () => {
    // 收口前（mission_1798004740389_5 之前）：布防树必须被**抓进** leaked（抓出来不瞒报）。
    // 收口后（= 本单 task_1798051540855_20，vite.config.ts 的 server.watch.ignored
    // 已与判定域同源）：watch 面整棵剪掉 ⇒ leaked 里不再有它。
    // ★ 判据**没收窄**（EXCLUDED_ROOTS 仍覆盖这族目录，见下一条用例单独钉住），
    //   变的是 watch 面 —— 这正是本单收口的差。
    const leakedUnderLeak = leakOutcome.leaked.filter(
      (dir) => dir === '.tmp-repro' || dir.startsWith('.tmp-repro/'),
    );
    expect(leakedUnderLeak).toEqual([]);
    // 原始三条不许被同族目录「陪绑」污染（它们的绿结论要保持独立）。
    const leakedUnderOriginal = leakOutcome.leaked.filter((dir) =>
      ORIGINAL_EXCLUDED_ROOTS.some(
        (originalRoot) => dir === originalRoot || dir.startsWith(`${originalRoot}/`),
      ),
    );
    expect(leakedUnderOriginal).toEqual([]);
  });

  test('泄漏目录**不在** watchedDirs（watch.ignored 真排除 —— 根治后的正确形态）', () => {
    // 收口前的形态：`.tmp-repro` 泄漏副本**在** watchedDirs 里（R2 实测基线：
    //   reports/weak-model/task_1798011399418_1.md:62）。
    // 收口后：整棵子树不进 watch 表（chokidar 靠 `**/.tmp-repro/**` 命中目录本身
    //   把整棵剪掉）—— 这才是根治形态。
    const watchedUnderLeak = leakOutcome.watchedDirs.filter(
      (dir) => dir === '.tmp-repro' || dir.startsWith('.tmp-repro/'),
    );
    expect(watchedUnderLeak).toEqual([]);
    // 反向钉住「不是树压根没布防成功」：布防的树此刻确实在盘上。
    expect(leakDir).not.toBeNull();
    expect(existsSync(leakDir as string)).toBe(true);
  });

  afterAll(() => {
    // ③ 跑完清干净 + 当场断言（不把泄漏留给下一轮的真实 dev server —— R1 的教训）。
    //   收尾职责归测试自身（探针无义务动别人家的 scratch）；afterAll 里 throw
    //   会把整套件判红 ⇒ 「清不掉」逃不过门禁。
    if (leakDir) {
      rmSync(leakDir, { recursive: true, force: true });
      expect(existsSync(leakDir)).toBe(false);
    }
    // 自家 probe-leak-<mkdtemp> 根整目录清掉（task_1798013038998_7）。
    //   ★ 不碰 `.tmp-repro/jest-226/`：那是
    //   src/app/__tests__/task-engine-package-dir.test.ts:76-77 的集成夹具命名域，
    //   共存窗口里对方夹具可能正活着（存活数分钟）—— 删它 = 删别人正在用的家。
    if (probeLeakRoot) {
      rmSync(probeLeakRoot, { recursive: true, force: true });
      expect(existsSync(probeLeakRoot)).toBe(false);
    }
    // 本组 mkdirSync 递归建出的 `.tmp-repro/` 父壳也要还回去（跑后无残留 ——
    // 留个空壳会让下一轮探针在判定域里抓到一个「没人认领」的泄漏）。
    // 只在**空**的时候删：非空说明有别人（并发 worker / 人工）的内容，不碰。
    const leakParent = join(REPO_ROOT, '.tmp-repro');
    if (existsSync(leakParent) && readdirSync(leakParent).length === 0) {
      rmSync(leakParent, { recursive: true, force: true });
    }
    // jest-226 是 task-engine 集成夹具的地盘（src/app/__tests__/
    //   task-engine-package-dir.test.ts:76-77），本套件**永不碰、不断言其存在性**
    //   —— 共存窗口里它该在就得在；只保证自家 probe-leak-* 不留残。
    const probeLeakResidue = existsSync(leakParent)
      ? readdirSync(leakParent).filter((entry) => entry.startsWith('probe-leak-'))
      : [];
    expect(probeLeakResidue).toEqual([]);
    leakDir = null;
  });
});

// ============================================================================
// 汇出守卫：outcome 超长必须显式报错，绝不静默截断（task_1798002811788_1）
// ============================================================================
//
// R1 实测：泄漏树规模下 outcome 219,244 码点，旧代码「写多少算多少」静默放行，
// stdout 管道消费侧只截头部 ⇒ jest parse 出看似成功的假结论（六例连锁假红的根源之一）。
// 守卫语义钉三层：干净规模放行 / 泄漏规模显式 throw（带实测码点与上限）/
// 探针进程在超长场景 exit 1 且不产出结果标记（jest 消费侧的显式报错兜底接得住）。

describe('汇出守卫：outcome 超长必须显式报错，绝不静默截断（task_1798002811788_1）', () => {
  /** 构造一份能过类型检查的最小 outcome（watchedDirs 由用例灌注）。 */
  function minimalOutcome(watchedDirs: readonly string[]): ProbeOutcome {
    return {
      watchedDirs,
      leaked: [],
      srcWatched: true,
      ignored: [],
      publicDir: '/assets',
      base: '/',
      proxy: {},
      probesExisted: PLANT_ROOTS.map(() => true),
      inotifyWatches: 1,
      watcherErrors: [],
    };
  }

  test('干净规模（2 万码点级）正常放行，输出带标记行', () => {
    const fillers = Array.from({ length: 300 }, (_, index) => `src/mod-${String(index).padStart(3, '0')}`);
    const line = buildProbeOutcomeLine(minimalOutcome(fillers));
    expect(line.startsWith(PROBE_OUTCOME_MARKER)).toBe(true);
    expect(line.endsWith('\n')).toBe(true);
    expect([...line].length).toBeLessThanOrEqual(PROBE_OUTCOME_MAX_CODEPOINTS);
  });

  test('泄漏规模（≈22 万码点 > 200,000 上限）显式 throw，报实测码点与上限', () => {
    // 用假目录名把 outcome 撑过上限（不真布防 16k 目录 —— 守卫只关心序列化长度）。
    const fillers = Array.from(
      { length: 16_000 },
      (_, index) =>
        `.tmp-repro/probe-leak-X/layout-leak/dist/chunk-${String(index).padStart(5, '0')}`,
    );
    expect(() => buildProbeOutcomeLine(minimalOutcome(fillers))).toThrow(
      `${PROBE_OUTCOME_MAX_CODEPOINTS}`,
    );
  });

  test('探针进程在超长场景 exit 1 且不输出结果标记（消费侧显式报错兜底接得住）', () => {
    // 真起一次 vite 只为验 exit 码代价太高 ⇒ spawnSync 跑一段复刻探针
    // 「buildProbeOutcomeLine → stdout」链路的 tsx 内联脚本：超长 ⇒ throw ⇒ exit 1。
    const inline = [
      `import { buildProbeOutcomeLine } from ${JSON.stringify(join(__dirname, 'vite-watch-outcome'))};`,
      `const outcome = { watchedDirs: [], leaked: [], srcWatched: true, ignored: [],`,
      `  publicDir: '/assets', base: '/', proxy: {}, probesExisted: [], inotifyWatches: 1,`,
      `  watcherErrors: [], filler: 'x'.repeat(300000) };`,
      `process.stdout.write(buildProbeOutcomeLine(outcome as never));`,
    ].join('\n');
    const result = spawnSync(TSX_BIN, ['--eval', inline], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 60000,
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(result.status).toBe(1);
    expect(result.stdout ?? '').not.toContain(PROBE_OUTCOME_MARKER);
    expect(result.stderr ?? '').toContain(String(PROBE_OUTCOME_MAX_CODEPOINTS));
  });
});
