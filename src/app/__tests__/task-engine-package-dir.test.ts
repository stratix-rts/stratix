/**
 * #226 装包形态定位链测试（task_1797695811544_6）。
 *
 * ## 背景
 * #226 报告的装包形态：`npm i -g stratix@0.1.1` 后 `stratix start` 起服务，
 * /health 的 `build.taskEngine.status` 报 `package-unresolved` —— 装包 tarball 的
 * `packages/task-engine/` 只发 dist + package.json（0 个 node_modules 文件、无 src），
 * 而编译面里唯一的裸 `@stratix/*` require 是 helper 的默认定位器 ⇒ require.resolve 全挂。
 *
 * ## 修法与测试口径
 * helper 默认定位器不动；由 index.ts（编译后 dist/stratix-gateway/index.js）注入
 * 目录定位器 resolveTaskEnginePackageDirFromModuleDir —— 它与 packages/ 的相对深度在
 * 「仓内 dist 布局」与「装包布局」两种形态下同层成立。本文件两组用例：
 *
 *   ① 纯函数单测（进程内）：两种布局同深度、name 校验、未定位返回 null；
 *   ② 集成测试（子进程 + 真监听 + 真 HTTP）：
 *      - 复刻装包布局：把本仓 `dist/` 与 packages 两个内部包（task-engine / contracts）
 *        的 dist + package.json 复制进临时目录，装成
 *        `<layout>/stratix/dist/…` + `<layout>/stratix/packages/…` 的形态；
 *      - cwd 设为布局根，`node <layout>/stratix/dist/stratix-gateway/index.js` 起真
 *        gateway（与 `stratix start` 同一入口），探 /health 断言证据字段；
 *      - **不 mock、不 import 进程内代码** —— 与 #226 报告的复现配方一致。
 *
 * ## 夹具依赖分层（本轮 task_1797747334521_25 修）
 * 任务工作区（worktree）默认只做部分构建（task-engine / contracts），没有全量
 * `dist/` ⇒ 本文件过去恒 2 红（纯函数组那条 + 集成那条都抛「缺 dist」），每次复核
 * 都要回主检出对照才能排除，是纯噪音。按「夹具依赖分层」拆成两档：
 *
 *   - **纯函数组（①）**：被测行为只依赖「模块目录 ↔ 包目录的相对深度」+ 内部包
 *     `package.json` 的 name 字段 —— 两者都是 tracked 文件，任何检出都在。故 ①
 *     的装包布局夹具改为**零构建产物**的「几何夹具」（只摆目录与 package.json），
 *     且放 os.tmpdir（纯函数不依赖 node_modules 祖先链，不必被检出可写性绑架）⇒
 *     worktree 里照跑照断言，不再因缺 dist 而红。
 *   - **集成组（②）**：要真起 `node <layout>/stratify/dist/stratix-gateway/index.js`
 *     子进程 ⇒ 真的需要编译后的 `dist/`，且夹具必须落在检出内（外部依赖经祖先
 *     目录的 node_modules 解析）。缺夹具时**显式 skip**（不是 fail）：标题带可
 *     grep 的「环境未备 / worktree / 夹具」标注，复核者一眼分清「环境未备」与
 *     「真回归」；夹具一旦就位（跑过 `npm run build:backend`）本组自动真跑 ⇒
 *     同一份代码在「dist 齐 + 检出可写」的检出里仍是 6/6 全绿。
 *
 * 三条环境轴各自独立降级，任何一轴缺料都**不报红、只标注**：
 *   缺全量 dist ⇒ ② skip；检出只读 ⇒ ② skip；两者都缺 ⇒ ② skip、① 照跑。
 *
 * 前提（仅 ② 集成组）：`npm run build` 已跑（dist/ 存在）。测试文件本身只读 dist，
 * 不触发构建。
 */
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

import { resolveTaskEnginePackageDirFromModuleDir } from '../../stratix-gateway/service/task-engine-package-dir';

// ============================================================================
// 夹具：两档（① 零构建产物的几何夹具 / ② 真产物夹具）—— 依赖分层，各自独立降级
// ============================================================================

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

/** 编译后的 gateway 入口 —— 集成组（②）的真子进程入口；缺失即「全量 dist 夹具未备」。 */
const DIST_GATEWAY_ENTRY = path.join(REPO_ROOT, 'dist', 'stratix-gateway', 'index.js');

/** 本检出是否备好了全量 dist 夹具（worktree 默认没有）。 */
const HAS_DIST_FIXTURE = fsSync.existsSync(DIST_GATEWAY_ENTRY);

/**
 * 检出内的集成夹具目录是否可用 —— 只读检出（参考快照）写不了 ⇒ 集成组只能 skip。
 * 同步探测：jest 的用例注册发生在 beforeAll **之前** ⇒ 「跑不跑」必须在模块求值期定，
 * 不能等 beforeAll 里才知道（那会儿用例已经注册成真跑了）。
 */
function repoLayoutDirWritable(): boolean {
  try {
    fsSync.mkdirSync(path.join(REPO_ROOT, '.tmp-repro', 'jest-226'), { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** 集成组夹具就位 = 全量 dist 在位 + 检出可写（缺一 ⇒ 该组显式 skip，不报假红）。 */
const INTEGRATION_FIXTURE_READY = HAS_DIST_FIXTURE && repoLayoutDirWritable();

/**
 * 夹具缺席时的 skip 标注 —— **必须留在用例标题里**（jest 的 `--silent` 会吞掉
 * console 输出，标题是唯一稳定可 grep 的通道）。
 *
 * 复核者据此区分「环境未备」与「真回归」：
 *   grep -rn '环境未备：worktree 缺全量 dist 夹具' src reports
 */
const DIST_FIXTURE_ABSENT_NOTE =
  '【环境未备：worktree 缺全量 dist 夹具 / 检出不可写（未跑 npm run build:backend）】';

/** 复制目录树（跳过 node_modules —— 外部依赖在测试里经祖先目录的 node_modules 解析）。 */
async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(from, to);
    else await fs.copyFile(from, to);
  }
}

/** ① 纯函数组的装包几何夹具根（os.tmpdir —— 纯函数不依赖外部依赖解析，不必落在检出内）。 */
let geometryRoot: string | null = null;
/** ② 集成组的装包布局根（检出内 —— 外部依赖经祖先目录的 node_modules 解析）。 */
let layoutRoot: string | null = null;

beforeAll(async () => {
  // ① 几何夹具（**零构建产物**）：装包形态的目录骨架 + 内部包的 package.json。
  //    被测定位器只吃两样东西 —— 模块目录与包目录的相对深度、内部包 package.json 的
  //    name 字段；两者都是 tracked 文件 ⇒ 任何检出（含没建过 dist 的 worktree、含
  //    只读参考快照）都能把纯函数组跑成真断言，而不是因为「缺 dist / 检出不可写」报红。
  //    放 os.tmpdir：纯函数组不需要 node_modules 祖先链，也就不该被检出可写性绑架。
  geometryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-226-geometry-'));
  const geometryPkgRoot = path.join(geometryRoot, 'stratix');
  await fs.mkdir(path.join(geometryPkgRoot, 'dist', 'stratix-gateway'), { recursive: true });
  await fs.mkdir(path.join(geometryPkgRoot, 'packages', 'task-engine'), { recursive: true });
  await fs.copyFile(
    path.join(REPO_ROOT, 'packages', 'task-engine', 'package.json'),
    path.join(geometryPkgRoot, 'packages', 'task-engine', 'package.json')
  );

  // ② 真产物夹具：只有集成组（起真 gateway 子进程）才需要。
  //    布局放在仓内 .tmp-repro/（worktree 的祖先链上有 node_modules）—— 集成测试与
  //    真装包布局的唯一偏差点：外部依赖经祖先目录解析而非包根 node_modules。这一偏差
  //    不影响被测的「task-engine 包目录定位」行为（外部依赖与 @stratix/* 都不在该链上
  //    决定定位结果）；真「包根 node_modules」布局由 #223 的隔离安装冒烟覆盖。
  //    收尾口径：afterAll 整删；.tmp-repro/ 在任务收尾清理，jest 自身不在 os.tmpdir 留痕。
  if (!INTEGRATION_FIXTURE_READY) return;
  const tmpBase = path.join(REPO_ROOT, '.tmp-repro', 'jest-226');
  await fs.mkdir(tmpBase, { recursive: true });
  layoutRoot = await fs.mkdtemp(path.join(tmpBase, 'layout-'));
  const pkgRoot = path.join(layoutRoot, 'stratix');
  await copyDir(path.join(REPO_ROOT, 'dist'), path.join(pkgRoot, 'dist'));
  for (const name of ['task-engine', 'contracts'] as const) {
    await fs.mkdir(path.join(pkgRoot, 'packages', name), { recursive: true });
    await copyDir(
      path.join(REPO_ROOT, 'packages', name, 'dist'),
      path.join(pkgRoot, 'packages', name, 'dist')
    );
    await fs.copyFile(
      path.join(REPO_ROOT, 'packages', name, 'package.json'),
      path.join(pkgRoot, 'packages', name, 'package.json')
    );
  }
});

afterAll(async () => {
  if (layoutRoot) await fs.rm(layoutRoot, { recursive: true, force: true });
  if (geometryRoot) await fs.rm(geometryRoot, { recursive: true, force: true });
});

// ============================================================================
// ① 纯函数单测
// ============================================================================

describe('resolveTaskEnginePackageDirFromModuleDir（#226）', () => {
  it('装包布局：dist/stratix-gateway 的模块目录上溯定位到 packages/task-engine', () => {
    // 装包布局夹具是零构建产物的几何夹具 ⇒ 本断言与 dist 有无、检出可写与否都无关。
    if (!geometryRoot) throw new Error('装包布局几何夹具没有建起来（不该依赖任何构建产物）');
    const resolved = resolveTaskEnginePackageDirFromModuleDir(
      path.join(geometryRoot, 'stratix', 'dist', 'stratix-gateway')
    );
    expect(resolved).toBe(path.join(geometryRoot, 'stratix', 'packages', 'task-engine'));
    // 自检：skip 标注必须留着可 grep 的字样，否则复核者会把「环境未备」误判成回归。
    expect(DIST_FIXTURE_ABSENT_NOTE).toContain('worktree');
    expect(DIST_FIXTURE_ABSENT_NOTE).toContain('夹具');
  });

  it('仓内 dist 布局：同样定位（dist/stratix-gateway ↔ packages/task-engine 同深度）', () => {
    const resolved = resolveTaskEnginePackageDirFromModuleDir(
      path.join(REPO_ROOT, 'dist', 'stratix-gateway')
    );
    expect(resolved).toBe(path.join(REPO_ROOT, 'packages', 'task-engine'));
  });

  it('仓内 src 布局（tsx 直跑 dev 模式）：同深度成立，定位到同一包目录', () => {
    const resolved = resolveTaskEnginePackageDirFromModuleDir(
      path.join(REPO_ROOT, 'src', 'stratix-gateway')
    );
    expect(resolved).toBe(path.join(REPO_ROOT, 'packages', 'task-engine'));
  });

  it('空串入参：返回 null，不抛', () => {
    expect(resolveTaskEnginePackageDirFromModuleDir('')).toBeNull();
  });

  it('package.json 缺失 / name 不符：返回 null，不冒充定位', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-226-noname-'));
    try {
      const moduleDir = path.join(root, 'dist', 'stratix-gateway');
      await fs.mkdir(moduleDir, { recursive: true });
      // 包目录整个缺失。
      expect(resolveTaskEnginePackageDirFromModuleDir(moduleDir)).toBeNull();
      // 包目录在但 name 不符（例如装了别的包占位）。
      const pkgDir = path.join(root, 'packages', 'task-engine');
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@other/placeholder' }),
        'utf8'
      );
      expect(resolveTaskEnginePackageDirFromModuleDir(moduleDir)).toBeNull();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// ② 集成：装包布局起真 gateway（与 stratix start 同一入口），证据字段如实
// ============================================================================

/** 挑一个当下空闲的 TCP 端口（探完即还，存在极小竞窗；探针失败即 fail 不重试洗白）。 */
async function pickFreePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface ProbeResult {
  readonly status: number | null;
  readonly body: Record<string, unknown>;
}

/** 一次 GET（读 body）；连接被拒 / 超时 ⇒ status=null，不抛。 */
function getJson(port: number, p: string): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: p, timeout: 3000 },
      (res) => {
        let raw = '';
        res.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? null, body: JSON.parse(raw) as Record<string, unknown> });
          } catch {
            resolve({ status: res.statusCode ?? null, body: {} });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: null, body: {} });
    });
    req.on('error', () => resolve({ status: null, body: {} }));
  });
}

/** 集成组用例标题（夹具在位时的原文案，不带任何 skip 标注 ⇒ 主检出输出不变）。 */
const PACKAGED_LAYOUT_CASE_TITLE =
  'node <layout>/stratix/dist/stratify-gateway/index.js ⇒ status=source-missing / fresh=null';

describe('#226 集成：装包布局起真 gateway ⇒ /health 的 build.taskEngine 不再 package-unresolved', () => {
  /** 集成组用例体：起真 gateway 子进程，断言证据字段如实（抽成函数以便「在位真跑 / 缺席 skip」共用）。 */
  async function runPackagedLayoutGateway(): Promise<void> {
    if (!layoutRoot) throw new Error('装包布局夹具没有建起来');
    const pkgRoot = path.join(layoutRoot, 'stratix');
    const port = await pickFreePort();
    const wsPort = await pickFreePort();
    const dataDir = path.join(layoutRoot, 'data');
    const child = spawn(
      process.execPath,
      [path.join(pkgRoot, 'dist', 'stratix-gateway', 'index.js')],
      {
        cwd: pkgRoot,
        env: {
          ...process.env,
          PORT: String(port),
          WS_PORT: String(wsPort),
          DATA_DIR: dataDir,
          // 显式清空共享数据目录覆盖（沙箱会预置任务级 STRATIX_DATA_DIR —— 那个路径
          // 在测试沙箱里不可写；口径与 gateway-boot-probe 的降级注入口径一致）。
          STRATIX_DATA_DIR: '',
          STRATIX_LOG_DIR: path.join(layoutRoot, 'logs'),
          NOCO_ENABLED: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const outputTail: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => outputTail.push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => outputTail.push(chunk.toString('utf8')));
    try {
      // 等监听：/health 出 200 即算 gateway 起来（最长 40s —— 装包形态首启含模块加载）。
      let health: ProbeResult = { status: null, body: {} };
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) break;
        health = await getJson(port, '/health');
        if (health.status === 200) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      const output = () => outputTail.join('').slice(-1800);
      if (child.exitCode !== null) {
        throw new Error(`gateway 子进程提前退出（exit=${child.exitCode}），输出尾部：\n${output()}`);
      }
      expect(child.exitCode).toBeNull();
      if (health.status !== 200) {
        throw new Error(`gateway 未在期限内给出 /health 200（status=${health.status}），输出尾部：\n${output()}`);
      }
      expect(health.status).toBe(200);
      const evidence = (health.body as { build?: { taskEngine?: Record<string, unknown> } })
        .build?.taskEngine;
      expect(evidence).toBeDefined();
      // 修复后的正确终态：定位到包目录、无 src ⇒ source-missing（fresh=null 不冒充）。
      expect(evidence?.status).toBe('source-missing');
      expect(evidence?.fresh).toBeNull();
      expect(evidence?.packageDir).toBe(path.join(pkgRoot, 'packages', 'task-engine'));
      // 活体探针路由照常 200（gateway 整体健康，别只修了一半）。
      const liveness = await getJson(port, '/api/health');
      expect(liveness.status).toBe(200);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } finally {
            resolve();
          }
        }, 3000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  }

  // 夹具在位 ⇒ 真跑（dist 齐 + 检出可写 ⇒ 6/6 全绿，不掩盖任何真回归）；
  // 夹具缺席（worktree 未跑全量构建 / 检出只读）⇒ 显式 skip，标题带「环境未备」标注
  // 可 grep，不再把「环境缺料」报成回归红。夹具一旦就位，本组自动回到真跑。
  const integrationIt = INTEGRATION_FIXTURE_READY ? it : it.skip;
  integrationIt(
    INTEGRATION_FIXTURE_READY
      ? PACKAGED_LAYOUT_CASE_TITLE
      : `${PACKAGED_LAYOUT_CASE_TITLE} ${DIST_FIXTURE_ABSENT_NOTE}`,
    runPackagedLayoutGateway,
    60_000
  );
});
