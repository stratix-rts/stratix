/**
 * 文件职责：**REST 面**契约测试（拆仓 M2 准备② / task_1797648876305_27）。
 *
 * 钉的是**契约形状**（派单原话：入口存在、关键端点清单与版本协商矩阵守卫一致）：
 *   1. REST 入口文件在位（gateway 组合根 + 活体健康路由）；
 *   2. 关键端点清单在位（核心业务面 + 两个 MCP 挂载点 + 发布核实用 /health）；
 *   3. 版本协商矩阵的 REST 层：**当前无 URL 版本**（没有 /api/vN 这类前缀）；
 *   4. 健康端点的响应信封形状固定（字段集合 = 契约，字段增删必须显式改这里）。
 *
 * why 读 gateway 源码而不 import 它：src/stratix-gateway/index.ts 末尾有
 *   `if (process.env.STANDALONE_MODE === 'true' || !module.parent)` 的自启动闸 ——
 *   jest 里 import 就会**真的起一个 gateway 进程**。所以端点面靠静态读源码钉，
 *   健康响应则直接 import 那条独立的路由工厂（src/stratix-gateway/service/health-routes.ts）实测。
 */

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import express from 'express';
import request from 'supertest';

import { createHealthRoutes } from '@/stratix-gateway/service/health-routes';

const ROOT = path.resolve(__dirname, '..', '..');
const GATEWAY_REL = path.join('src', 'stratix-gateway', 'index.ts');
const HEALTH_ROUTES_REL = path.join('src', 'stratix-gateway', 'service', 'health-routes.ts');
const GATEWAY_SOURCE = readFileSync(path.join(ROOT, GATEWAY_REL), 'utf8');

/**
 * 关键端点清单（核心业务面）。
 * why 只钉核心面、不钉全量：条件挂载的路由（/api/preferences 之类）与发布期临时面
 *   不属于跨仓契约；核心面才是拆仓后 server 必须继续提供的读/写通路。
 */
const REQUIRED_MOUNTS = [
  // 两个 MCP 挂载点（主面 / 副驾面）—— MCP 面与 REST 面共用同一个 express app。
  '/mcp',
  '/mcp/copilot',
  // 业务面
  //   ('/api/lra' 已于 mission_90 / task_1797723473637_3 下线 —— LRA 遗留链退役，
  //    契约面随之收缩；见 docs/deprecated/lra-bridge-removal.md)
  '/api/tasks',
  '/api/agents',
  '/api/agents/orchestration',
  '/api/skills',
  '/api/atlas',
  '/api/storage',
  '/api/needs-you',
  '/api/team-plans',
  '/api/team-previews',
  '/api/drivers',
  '/api/rate-limit',
  '/api/copilot-events',
  '/api/escalation-chain',
  '/api/stratix/agent',
  '/api/stratix/command',
  '/api/stratix/config/agent',
  '/api/stratix/config/template',
  '/api/stratix/texture',
  '/api/stratix/openclaw',
  '/api/agent',
  // 静态面 + 发布核实面
  '/textures',
  '/health',
];

/** 从 gateway 源码里抽出所有挂载/路由的字面量路径。 */
function extractMountedPaths(source: string): string[] {
  const paths = [...source.matchAll(/app\.(?:use|get|post|put|delete)\('([^']+)'/g)].map((m) => m[1]);
  return [...new Set(paths)];
}

describe('REST 面契约', () => {
  it('入口文件在位', () => {
    for (const rel of [GATEWAY_REL, HEALTH_ROUTES_REL]) {
      expect({ file: rel, exists: existsSync(path.join(ROOT, rel)) }).toEqual({
        file: rel,
        exists: true,
      });
    }
  });

  it('关键端点清单在位', () => {
    const mounted = new Set(extractMountedPaths(GATEWAY_SOURCE));
    const missing = REQUIRED_MOUNTS.filter((p) => !mounted.has(p));
    expect(missing).toEqual([]);
  });

  it('版本协商矩阵（REST 层）：当前无 URL 版本', () => {
    const versioned = extractMountedPaths(GATEWAY_SOURCE).filter((p) => /^\/api\/v\d+/.test(p));
    expect(versioned).toEqual([]);
  });

  it('CLI 默认 MCP 端点路径在 gateway 的挂载面里', () => {
    const cliSource = readFileSync(path.join(ROOT, 'scripts', 'stratix-cli.mjs'), 'utf8');
    const match = cliSource.match(/const DEFAULT_MCP_URL = '([^']+)'/);
    if (!match) throw new Error('CLI 源码里找不到 DEFAULT_MCP_URL');
    const pathname = new URL(match[1]).pathname;
    const mounted = new Set(extractMountedPaths(GATEWAY_SOURCE));
    expect(mounted.has(pathname)).toBe(true);
  });

  it('健康端点响应信封形状固定', async () => {
    const app = express();
    app.use(createHealthRoutes({ isBooted: () => false }));
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual([
      'booted',
      'commit',
      'status',
      'timestamp',
      'version',
    ]);
    expect(response.body.status).toBe('ok');
    expect(response.body.booted).toBe(false);
    // 取值器缺席时如实呈现 unknown / null —— 不编数。
    expect(response.body.version).toBe('unknown');
    expect(response.body.commit).toBeNull();
    expect(typeof response.body.timestamp).toBe('number');
  });

  it('健康端点在注入口齐全时回填运行身份', async () => {
    const app = express();
    app.use(
      createHealthRoutes({
        isBooted: () => true,
        version: () => '0.1.0',
        commit: () => 'a'.repeat(40),
      }),
    );
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body.booted).toBe(true);
    expect(response.body.version).toBe('0.1.0');
    expect(response.body.commit).toBe('a'.repeat(40));
  });
});
