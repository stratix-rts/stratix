/**
 * golden frames 采集脚本（拆仓前 UI 视觉基线）。
 *
 * 用法：
 *   node tests/golden-frames/capture.mjs [选项]
 *
 *   --out <目录>     产物目录（缺省 fixtures/golden-frames/）。
 *   --port <端口>    vite dev server 端口（缺省 7831）。
 *   --service-port <端口>  夹具 service 端口（缺省 7833）。
 *
 * 采集链路（每一步都是生产代码，只有「那台 service」被夹具顶替）：
 *   夹具 service（HTTP 只读面 + world-sync 状态面）
 *      ↑ 同源请求 / WebSocket
 *   真前端（vite dev server 起仓内那套配置 + 站点根 index.html → src/app/main/main-entry.ts）
 *      ↓ 渲染
 *   屏幕（像素）
 *
 * 确定性（why 这几条是硬要求）：
 *   ① 浏览器时钟钉在 FIXED_NOW（page.clock 只钉 Date，rAF 照常走）⇒「3 分钟前」「HH:MM」这类相对时间固定；
 *   ② 数据来自夹具（不是活实例）⇒ 任务/会话/单位固定；
 *   ③ 每个屏位**新开一页**重新起应用 ⇒ 屏位之间互不污染；
 *   ④ 截图先落临时目录、收工再拷进产物目录 ⇒ 往仓里写 PNG 不会触发 vite 的整页 reload；
 *   ⑤ 跳过首启轻引导 ⇒ 基线里不留「第一次来」的浮层；
 *   ⑥ 上下文开 reducedMotion ⇒ 走位 / 眨眼等动效降级 ⇒ 同一份夹具两次采集落同一张图；
 *   ⑦ 等画面落定（SETTLE_MS）再拍 ⇒ 单位已从入场起点走到投影落位，不拍到半路。
 *
 * 产物：
 *   <out>/<序号>-<屏位名>.png     每屏位一张
 *   <out>/manifest.json           元数据（屏位名 / 分辨率 / 采集时间戳 / 源 commit）
 *
 * 超限大图（单张 > 5MB）：**不进 git** —— 落到工作区外的临时目录并在日志里点名。
 */

import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

import { startFixtureService } from './fixture-server.mjs';
import { FIXED_NOW } from './fixture-data.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

/** 单张截图的上限（超过就不进 git）。 */
const MAX_BYTES = 5 * 1024 * 1024;

/** 视口（固定 —— 换视口就是换基线）。 */
const VIEWPORT = { width: 1440, height: 900 };

/**
 * 画面落定期（毫秒）。
 *
 * why 要等：单位的落位分两段 —— 先从可视区外沿走进来（入场走位），再从网格位走到
 *   「任务投影位」（转移补间，按距离算时长）。转移补间的时长随距离浮动（~1.6s~5s），
 *   不等它走完就拍 ⇒ 拍到半路上的单位 ⇒ 两次采集不一致。
 *   实测落定 ≈ 4.5s ⇒ 取 8s 留余量（宁可多等，不要拍到半路）。
 */
const SETTLE_MS = 8_000;

/**
 * 屏位清单。
 *
 * why 清单写在脚本里（而不是配置文件）：屏位是**产品事实**（哪几屏值得冻结），
 *   连同「怎么进这一屏」一起钉在同一处 —— 换人复跑时不用去猜。
 * 命名一律用产品术语（看板 / 泳道 / 评审 / 画布），不写「那个页面」。
 */
const SCREENS = [
  {
    id: '总览',
    file: '01-总览.png',
    title: '主屏总览',
    how: '打开站点根 index.html 即是主屏（顶栏 / agent 侧栏 / 任务看板 / 态势总览 / 会话 / 底栏 / 战场同时在场）。',
    async capture(page) {
      return { fullPage: false };
    },
  },
  {
    id: '看板',
    file: '02-看板.png',
    title: '任务看板',
    how: '主屏左栏「任务看板」面板；采集前把四列（待完成 / 进行中 / 已完成 / 异常阻断）全部展开。',
    // why 这一屏用更高的视口：左栏的滚动容器在 900 高的视口里只有 508px，
    //   看板自身 966px ⇒ 四列看不全、卡片被切一半。
    //   视口拉高到 1400 ⇒ 同一套布局（没改任何样式）就把整块看板露出来了。
    viewport: { width: 1440, height: 1400 },
    async capture(page) {
      await expandBoardColumns(page);
      return { selector: 'strat-task-board' };
    },
  },
  {
    id: '泳道',
    file: '03-泳道.png',
    title: '泳道编排视图',
    how: '点任务看板头栏的「编排」按钮（DOM 事件 strat:swimlane:toggle）⇒ 泳道视图浮出。',
    async capture(page) {
      await expandBoardColumns(page);
      await clickFirst(page, 'strat-task-board [data-action="swimlane"]');
      await page.waitForSelector('strat-swimlane', { timeout: 10_000 });
      await sleep(600);
      return { selector: 'strat-swimlane' };
    },
  },
  {
    id: '角色',
    file: '04-角色.png',
    title: '角色屏',
    how: '顶栏「⋯」溢出菜单 → 「看角色」（ui.navigate → character 屏位，本端视图状态本地生效）。',
    async capture(page) {
      await clickFirst(page, '[data-topbar-item="overflow"]');
      await sleep(300);
      await clickFirst(page, '[data-menu-item="character"]');
      await page.waitForSelector('strat-character-screen', { timeout: 10_000 });
      await sleep(800);
      return { selector: 'strat-character-screen' };
    },
  },
  {
    id: '评审',
    file: '05-评审.png',
    title: '评审会话（历史抽屉）',
    how: '右栏「会话」面板 → 展开那条评审会话（ses_review_001）⇒ 抽屉里是阅读列（评审意见与裁决）。',
    // why 拍整屏而不是「会话面板」那个元素：面板元素的盒子盖住顶栏那一段，
    //   拍出来上半截是顶栏、下半截才是评审内容 ⇒ 读不出「评审屏」是什么。
    //   整屏拍 ⇒ 评审抽屉在主屏上下文里（谁在评、评什么、裁决了没有）。
    async capture(page) {
      await clickFirst(page, 'strat-session-panel [data-action="expand"][data-session="ses_review_001"]');
      await page.waitForSelector('strat-session-panel [data-role="drawer-reading"]', { timeout: 10_000 });
      await sleep(900);
      return { fullPage: false };
    },
  },
  {
    id: '画布',
    file: '06-画布.png',
    title: '战场画布',
    how: '隐藏 HUD 覆盖层（#hud-side）后截视口 ⇒ 只剩战场画布本身（单位 / 建筑 / 网格）。',
    async capture(page) {
      // why 用 display:none 而不是 visibility:hidden：面板自己的样式把 visibility 又改回去了
      //   （组件样式优先级更高），visibility 隐藏不掉；display:none 才真的让位。
      await page.addStyleTag({ content: '#hud-side { display: none !important; }' });
      await sleep(500);
      return { fullPage: false };
    },
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 解析命令行。 */
function parseArgs(argv) {
  const options = { out: resolve(root, 'fixtures/golden-frames'), port: 7831, servicePort: 7833 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      options.out = resolve(argv[index + 1]);
      index += 1;
    } else if (arg === '--port') {
      options.port = Number(argv[index + 1]);
      index += 1;
    } else if (arg === '--service-port') {
      options.servicePort = Number(argv[index + 1]);
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node tests/golden-frames/capture.mjs [--out <目录>] [--port <端口>] [--service-port <端口>]');
      process.exit(0);
    }
  }
  return options;
}

/**
 * 点一个元素（Playwright 的 CSS 引擎**会穿透 open shadow root**，
 * 所以 `strat-task-board [data-action="swimlane"]` 这种写法能点到面板内层按钮）。
 * why 用 Playwright 的 click 而不是 element.click()：前者会等元素可见可点，
 * 免得点到还藏在溢出菜单里的条目（点了个寂寞）。
 */
async function clickFirst(page, selector) {
  const locator = page.locator(selector).first();
  try {
    await locator.click({ timeout: 10_000 });
  } catch (error) {
    throw new Error(`点不到：${selector}（${error instanceof Error ? error.message.split('\n')[0] : String(error)}）`);
  }
}

/** 把任务看板的四列全部展开（折叠的列拍不到卡面）。 */
async function expandBoardColumns(page) {
  await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    const root = board?.shadowRoot;
    if (!root) return;
    for (const column of root.querySelectorAll('details.column')) column.open = true;
  });
  await sleep(300);
}

/** 等应用真的起好了（命令面板在场 + 画布在场 + 夹具数据到位）。 */
async function waitForApp(page) {
  await page.waitForSelector('strat-command-panel', { timeout: 40_000 });
  await page.waitForSelector('#battlefield canvas', { timeout: 40_000 });
  // 等夹具的会话列表到位（说明 world-sync 快照已落到 store）。
  await page.waitForFunction(
    () => (document.querySelector('strat-session-panel')?.shadowRoot?.querySelectorAll('[data-role="row"]').length ?? 0) > 0,
    null,
    { timeout: 20_000 },
  );
  // 等画面落定（单位走完入场走位 + 落位补间）。
  await sleep(SETTLE_MS);
}

/**
 * 跳过首启轻引导（基线里不留「第一次来」的浮层）。
 *
 * why 找两个地方：轻引导气泡里的「跳过」是 `strat-onboarding-tour` 影子根里的
 *   `[data-role="skip"]`（不是 `[data-action="skip"]` —— 那是首启向导屏的按钮），
 *   两处都点一遍，谁在场点谁。
 */
async function skipOnboardingTour(page) {
  const skipped = await page.evaluate(() => {
    const tour = document.querySelector('strat-onboarding-tour');
    const tourRoot = tour?.shadowRoot;
    const bubbleSkip = tourRoot?.querySelector('[data-role="skip"]');
    if (bubbleSkip) {
      bubbleSkip.click();
      return 'tour';
    }
    for (const host of Array.from(document.querySelectorAll('*'))) {
      const root = host.shadowRoot;
      if (!root) continue;
      const skip = root.querySelector('[data-action="skip"]');
      if (skip) {
        skip.click();
        return 'wizard';
      }
    }
    return null;
  });
  if (skipped) {
    await sleep(800);
    console.log(`  （已跳过首启引导：${skipped}）`);
  }
}

/**
 * 调 git（只读）—— 源 commit 写进元数据。
 * why 读不出来也不该炸采集：写 'unknown'，由人判断这份基线能不能当证据。
 */
function execGit(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * 生成采集专用的 vite 配置（写到 `node_modules/.golden-frames/`，采集结束即删）。
 *
 * why 不把它当仓内文件放（`tests/golden-frames/vite.golden.ts`）：
 *   ① 仓内那份会被 `tsconfig.test.json` 收进**测试类型门禁** ⇒ 它把仓根 `vite.config.ts`
 *      拖进测试类型程序 ⇒ `@vitejs/plugin-vue` 在测试 tsconfig 的 moduleResolution 下解不出来
 *      ⇒ `npm run typecheck:tests` 变红（本单实测：仓内放 .ts ⇒ typecheck:tests 报错；
 *      移走 ⇒ 恢复绿）。写范围又限定在 `tests/golden-frames/**` 与 `fixtures/golden-frames/**`，
 *      改 `tsconfig.test.json` 去豁免它 = 越界。
 *   ② 生成物落在 `node_modules/` 下（已被 .gitignore 忽略）⇒ 不进 git、不算仓内改动。
 *   ③ 配置**复用仓根那份**（import 进来再 merge）⇒ 采集跑的就是仓内那套前端配置
 *      （插件 / define / 别名 / publicDir 全都一致），只有端口与别名指向本 worktree。
 *
 * why 能 import 仓根的 `.ts` 配置：vite 加载配置时用 esbuild 打包（`bundle: true`），
 *   静态 import 会被内联；vite 还按**每个源文件自己的路径**注入 `__dirname`
 *   ⇒ 内联进来的 `vite.config.ts` 里的 `__dirname` 仍是仓根，不是临时目录。
 */
function writeViteConfig(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `/**
 * golden frames 采集用的 vite 配置（**生成物** —— 由 tests/golden-frames/capture.mjs 写出）。
 * 仓根那份 vite.config.ts 是底座，这里只改端口与别名。
 */
import { defineConfig, mergeConfig } from 'vite';
import baseConfig from ${JSON.stringify(join(root, 'vite.config.ts'))};

const ROOT = ${JSON.stringify(root)};

export default defineConfig(async (env) => {
  const base = await baseConfig(env);
  return {
    ...base,
    // 缓存目录挪出仓：写进仓里会触发 vite 的文件监听。
    cacheDir: ${JSON.stringify(join(tmpdir(), 'golden-frames-vite-cache'))},
    resolve: mergeConfig(base.resolve ?? {}, {
      alias: {
        // node_modules 里那条软链指向**别的检出**（仓外）⇒ vite 的 fs.allow 会拒它。
        '@stratix-rts/task-engine': ROOT + '/packages/task-engine/src/index.ts',
      },
    }),
    server: {
      ...base.server,
      host: '127.0.0.1',
      port: Number(process.env.GOLDEN_FRAMES_PORT ?? 7831),
      strictPort: true,
      // 采集期不连真网关：数据面走夹具 service（world-sync URL 由环境变量注入）。
      proxy: {},
    },
  };
});
`,
    'utf8',
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = options.out;
  mkdirSync(outDir, { recursive: true });
  // 截图先落临时目录：往仓里写 PNG 会触发 vite 的文件监听 → 整页 reload → 正在拍的页面被刷掉。
  const staging = mkdtempSync(join(tmpdir(), 'golden-frames-'));
  const oversized = join(tmpdir(), 'golden-frames-oversized');
  mkdirSync(oversized, { recursive: true });

  const fixture = await startFixtureService({ port: options.servicePort });
  console.log(`夹具 service：${fixture.httpBase}（world-sync ${fixture.wsUrl}）`);

  // vite 配置是**生成物**（why 见 writeViteConfig 的注释）：放在 node_modules 下，采集完删掉。
  const viteConfigPath = join(root, 'node_modules', '.golden-frames', 'vite.config.mjs');
  writeViteConfig(viteConfigPath);

  const vite = spawn('npx', ['vite', '--config', viteConfigPath], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, STRATIX_WORLD_SYNC_URL: fixture.wsUrl, GOLDEN_FRAMES_PORT: String(options.port) },
  });
  let viteLog = '';
  vite.stdout.on('data', (chunk) => { viteLog += String(chunk); });
  vite.stderr.on('data', (chunk) => { viteLog += String(chunk); });

  const baseUrl = `http://127.0.0.1:${options.port}/index.html`;
  const captured = [];
  let browser;

  try {
    try {
      await waitForPort(baseUrl);
    } catch (error) {
      // why 把 vite 的日志带出来：起不来时最常见的是「配置加载失败」，日志里有原因。
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n—— vite 日志 ——\n${viteLog.slice(-2000)}`);
    }
    console.log(`vite dev server：${baseUrl}`);
    browser = await chromium.launch({
      executablePath: process.env.GOLDEN_FRAMES_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    for (const screen of SCREENS) {
      const viewport = screen.viewport ?? VIEWPORT;
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        // why 开 reducedMotion：走位 / 眨眼等动效降级 ⇒ 同一份夹具两次采集落同一张图。
        //   （timeScale 之类不动 —— 生产代码自己判 matchMedia，采集端不插手。）
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error)));
      try {
        // ① 时钟钉死（相对时间固定）。
        await page.clock.setFixedTime(new Date(FIXED_NOW));
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await waitForApp(page);
        await skipOnboardingTour(page);
        // ② 采集这一屏。
        const target = await screen.capture(page);
        const staged = join(staging, screen.file);
        if (target.selector) {
          const box = await page.locator(target.selector).first().boundingBox();
          if (!box) throw new Error(`屏位 ${screen.id}：找不到 ${target.selector}`);
          // why 裁到视口内：元素盒子可能比视口高（面板在滚动容器里被裁），
          //   直接截元素会把「面板之外」的画布/顶栏一起拍进来 ⇒ 那不是这一屏。
          const clip = {
            x: Math.max(0, box.x),
            y: Math.max(0, box.y),
            width: Math.min(box.width, viewport.width - Math.max(0, box.x)),
            height: Math.min(box.height, viewport.height - Math.max(0, box.y)),
          };
          await page.screenshot({ path: staged, clip });
        } else {
          await page.screenshot({ path: staged, fullPage: target.fullPage === true });
        }
        if (pageErrors.length > 0) {
          throw new Error(`屏位 ${screen.id} 有页面错误：\n${pageErrors.join('\n')}`);
        }
        const size = statSync(staged).size;
        const { width, height } = await pngSize(staged);
        captured.push({ screen, staged, size, width, height, viewport });
        console.log(`✓ ${screen.id}（${screen.title}）${width}×${height}，${(size / 1024).toFixed(0)}KB`);
      } catch (error) {
        console.error(`✗ ${screen.id}：${error instanceof Error ? error.message : String(error)}`);
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
    await fixture.close();
    rmSync(viteConfigPath, { force: true });
  }

  // ③ 收工后拷进产物目录（大图不进 git）。
  const screens = [];
  for (const item of captured) {
    if (item.size > MAX_BYTES) {
      const outside = join(oversized, item.screen.file);
      copyFileSync(item.staged, outside);
      console.warn(`⚠ ${item.screen.id} 单张 ${(item.size / 1024 / 1024).toFixed(1)}MB > 5MB —— 原图留在工作区外：${outside}`);
      continue;
    }
    copyFileSync(item.staged, join(outDir, item.screen.file));
    screens.push({
      id: item.screen.id,
      file: item.screen.file,
      title: item.screen.title,
      width: item.width,
      height: item.height,
      bytes: item.size,
      viewport: { width: item.viewport.width, height: item.viewport.height, deviceScaleFactor: 1 },
    });
  }

  const manifest = {
    schema: 'golden-frames/manifest@1',
    capturedAt: new Date().toISOString(),
    sourceCommit: execGit(['rev-parse', 'HEAD']),
    viewport: { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 1 },
    fixedClock: new Date(FIXED_NOW).toISOString(),
    fixture: 'tests/golden-frames/fixture-data.mjs',
    screens,
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  rmSync(staging, { recursive: true, force: true });

  console.log('');
  console.log(`产物：${outDir}`);
  for (const screen of screens) console.log(`  ${screen.file}  ${screen.width}×${screen.height}  ${(screen.bytes / 1024).toFixed(0)}KB`);
  console.log(`元数据：${join(outDir, 'manifest.json')}（源 commit ${manifest.sourceCommit.slice(0, 12)}）`);
}

/** 读 PNG 尺寸（不引额外依赖：直接读 IHDR）。 */
function pngSize(path) {
  const buffer = readFileSync(path);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** 等一个 URL 起来。 */
async function waitForPort(url, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(500);
  }
  throw new Error(`vite dev server 没在 ${timeoutMs}ms 内就绪：${url}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
