/**
 * 启动序列钉子（task_1797291938262_10 / mission「/api/health 启动缺口 R2 返修」）：
 * **端口开始监听 ⇒ GET /api/health 立即 200** —— 监听与活体健康路由注册之间零时序缺口。
 *
 * why 子进程跑真实启动链（与 scripts/dev.mjs 的 dev:backend 同一姿势：tsx 直跑 ts 入口）：
 *   - 抽象 express 拼装（service/__tests__/health-routes.test.ts）只能钉「路由注册次序」，
 *     钉不住「listen 时刻与路由栈的真实时序」—— 真机 404 两连（fb0972d6 /
 *     81452cfe→575d4f59 两次发版）的缺口恰恰要在这条真实链上证伪；
 *   - 进程内 import src/stratix-gateway/index.ts 在 jest 的 CJS 运行时里有两处地雷：
 *     openclaw 子树的 @noble/ed25519（纯 ESM）与 index.ts 底部的 standalone 自启动块
 *     （jest 下 module.parent 为 undefined ⇒ 误触发）。子进程方案把两处一起规避，
 *     且 direct execution 走的正是生产 `npm start` 的同一条自启动路径。
 *
 * boot 环境全走降级注入口：DATA_DIR 指向一次性临时目录、WS_PORT 用测试专用端口、
 * NOCO 关闭、不 serve 前端 —— 不调真实模型、不碰真实数据目录；
 * 活体探测（agent 探测）保持生产缺省（只做 PATH 存在性探测，不 spawn 会话）。
 */
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import express from 'express';
import request from 'supertest';

import { createHealthRoutes } from '../../stratix-gateway/service/health-routes';

/** 仓库根（ts 入口与 node_modules/tsx 的解析基点）。 */
const REPO_ROOT = path.resolve(__dirname, '../../..');

jest.setTimeout(60000);

/** 探测端口：测试专用（7794/7795），避开 7524/7525 的生产口径，防止撞上在跑的 dev 实例。 */
const PROBE_PORT = 7796;
const WS_PROBE_PORT = 7797;

interface ProbeRecord {
  readonly phase: 'pre-listen' | 'listening' | 'listening-immediate';
  readonly elapsedMs: number;
  readonly status: number | null;
}

/** 一次 GET /api/health；连接被拒 / 超时（端口没人听）⇒ null，不抛。 */
function probeHealthStatus(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 1500 },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? null);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

function probeHealthBody(
  port: number
): Promise<{ status: number | null; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 3000 },
      (res) => {
        let raw = '';
        res.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
        });
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode ?? null,
              body: JSON.parse(raw) as Record<string, unknown>,
            });
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('probe timeout'));
    });
    req.on('error', reject);
  });
}

/** 启 gateway 子进程（standalone 自启动路径，dev:backend 同款），返回进程与输出尾部取用器。 */
function spawnGateway(dataDir: string): { child: ChildProcess; stdoutTail: () => string } {
  const chunks: string[] = [];
  const child = spawn(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/stratix-gateway/index.ts'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(PROBE_PORT),
        WS_PORT: String(WS_PROBE_PORT),
        DATA_DIR: dataDir,
        NOCO_ENABLED: 'false',
        // 显式清掉可能的共享数据目录覆盖（活体探针必须落在一次性临时目录里）。
        STRATIX_DATA_DIR: '',
      },
    }
  );
  child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
  return { child, stdoutTail: () => chunks.join('').slice(-2000) };
}

async function stopGateway(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5000).unref();
  });
}

describe('startGatewayService 启动序列：监听就绪 ⇒ /api/health 已注册', () => {
  let dataDir: string;
  let child: ChildProcess | null = null;
  let stdoutTail: () => string = () => '';
  const probes: ProbeRecord[] = [];

  beforeAll(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gw-health-'));
  });

  afterEach(async () => {
    if (child) {
      await stopGateway(child);
      child = null;
    }
  });

  afterAll(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('第一个能收到 HTTP 响应的时刻起，GET /api/health 立即 200（监听与注册零时序缺口）', async () => {
    const bootStartedAt = Date.now();
    const spawned = spawnGateway(dataDir);
    child = spawned.child;
    stdoutTail = spawned.stdoutTail;

    // 探测循环与 boot 赛跑：监听前连接被拒（null）；首个非 null 即「开始监听」的时刻，
    // 它必须就是 200，并立即复探一次钉死「不是过几秒才通」。
    const deadline = bootStartedAt + 45000;
    let listeningSeen = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`gateway 子进程提前退出（code=${child.exitCode}）：\n${stdoutTail()}`);
      }
      const status = await probeHealthStatus(PROBE_PORT);
      if (status !== null && !listeningSeen) {
        listeningSeen = true;
        probes.push({ phase: 'listening', elapsedMs: Date.now() - bootStartedAt, status });
        const immediate = await probeHealthStatus(PROBE_PORT);
        probes.push({
          phase: 'listening-immediate',
          elapsedMs: Date.now() - bootStartedAt,
          status: immediate,
        });
        break;
      }
      probes.push({ phase: 'pre-listen', elapsedMs: Date.now() - bootStartedAt, status });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!listeningSeen) {
      throw new Error(`45s 内端口 ${PROBE_PORT} 无任何 HTTP 响应：\n${stdoutTail()}`);
    }

    // 钉子 1：监听前没有任何 HTTP 响应可收（连接被拒 ⇒ null）。
    const preListen = probes.filter((probe) => probe.phase === 'pre-listen');
    expect(preListen.length).toBeGreaterThan(0);
    expect(preListen.every((probe) => probe.status === null)).toBe(true);
    // 钉子 2：开始监听的**首个**响应与紧随的复探都是 200 —— 不存在「先 404 后 200」的窗口。
    const firstListening = probes.find((probe) => probe.phase === 'listening');
    const immediate = probes.find((probe) => probe.phase === 'listening-immediate');
    expect(firstListening?.status).toBe(200);
    expect(immediate?.status).toBe(200);
    // 钉子 3（SPEC「boot 后 5 秒内」的启动侧口径）：从拉起进程到首探 200 在 5s 内。
    const firstOkElapsedMs = firstListening?.elapsedMs ?? Number.POSITIVE_INFINITY;
    expect(firstOkElapsedMs).toBeLessThan(5000);

    // boot 完成后的完整信封：200 + booted=true + version/commit 运行身份字段。
    const final = await probeHealthBody(PROBE_PORT);
    expect(final.status).toBe(200);
    expect(final.body.status).toBe('ok');
    expect(final.body.booted).toBe(true);
    const expectedVersion = (require('../../../package.json') as { version: string }).version;
    expect(final.body.version).toBe(expectedVersion);
    expect(final.body.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(typeof final.body.timestamp).toBe('number');
  });
});

describe('GET /api/health 信封字段（createHealthRoutes 单元面）', () => {
  it('注入口缺席 ⇒ version 回退 unknown、commit 回退 null，字段恒在', async () => {
    const app = express();
    app.use(createHealthRoutes({ isBooted: () => false }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      booted: false,
      version: 'unknown',
      commit: null,
    });
  });

  it('注入口给出即透传（version / commit 不另造事实）', async () => {
    const app = express();
    const commit = 'a'.repeat(40);
    app.use(
      createHealthRoutes({
        isBooted: () => true,
        version: () => '9.9.9-probe',
        commit: () => commit,
      })
    );
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      booted: true,
      version: '9.9.9-probe',
      commit,
    });
  });
});
