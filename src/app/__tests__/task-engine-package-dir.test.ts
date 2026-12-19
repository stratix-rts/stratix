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
 * 前提：`npm run build` 已跑（dist/ 存在）。测试文件本身只读 dist，不触发构建；
 * dist 缺失时集成用例 fail（报明缺料，不静默跳过）。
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
// 夹具：复刻装包布局（一次性建目录 + 复制，集成用例只读共享）
// ============================================================================

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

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

let layoutRoot: string | null = null;

beforeAll(async () => {
  if (!fsSync.existsSync(path.join(REPO_ROOT, 'dist', 'stratix-gateway', 'index.js'))) return;
  // 布局放在仓内 .tmp-repro/（worktree 的祖先链上有 node_modules）—— 集成测试与
  // 真装包布局的唯一偏差点：外部依赖经祖先目录解析而非包根 node_modules。这一偏差
  // 不影响被测的「task-engine 包目录定位」行为（外部依赖与 @stratix/* 都不在该链上
  // 决定定位结果）；真「包根 node_modules」布局由 #223 的隔离安装冒烟覆盖。
  // 收尾口径：afterAll 整删；.tmp-repro/ 在任务收尾清理，jest 自身不在 os.tmpdir 留痕。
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
});

// ============================================================================
// ① 纯函数单测
// ============================================================================

describe('resolveTaskEnginePackageDirFromModuleDir（#226）', () => {
  it('装包布局：dist/stratix-gateway 的模块目录上溯定位到 packages/task-engine', () => {
    if (!layoutRoot) throw new Error('缺 dist（先 npm run build）—— 集成夹具没有建起来');
    const resolved = resolveTaskEnginePackageDirFromModuleDir(
      path.join(layoutRoot, 'stratix', 'dist', 'stratix-gateway')
    );
    expect(resolved).toBe(path.join(layoutRoot, 'stratix', 'packages', 'task-engine'));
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

describe('#226 集成：装包布局起真 gateway ⇒ /health 的 build.taskEngine 不再 package-unresolved', () => {
  it('node <layout>/stratix/dist/stratix-gateway/index.js ⇒ status=source-missing / fresh=null', async () => {
    if (!layoutRoot) throw new Error('缺 dist（先 npm run build）—— 集成夹具没有建起来');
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
  }, 60_000);
});
