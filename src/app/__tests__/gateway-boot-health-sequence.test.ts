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
 *
 * ============ 时序钉口径：预热 + 多轮采样（@since task_1797535652766_1 硬化）============
 *   起因：2026-12-18 在多车道并行 jest 负载下实测，单次 boot 的「spawn → 首个 listening 探针」
 *   有一次被咬到 **5173ms**（> 5s 预算），而同一文件独立复跑两轮 3/3 稳过 ⇒
 *   **单次采样把调度抖动当成了启动回归**（5000ms 预算对 3.5s 的典型 boot 只有 1.5s 余量）。
 *   现在口径改为：
 *     · **预热轮**（WARMUP_ROUNDS）：先完整 boot 一次，**不计入断言样本** —— 吸收模块加载 /
 *       JIT / tsx 转译的冷启动（一次性开销，与业务启动时长无关）。
 *     · **采样轮**（SAMPLE_ROUNDS）：随后各完整 boot 一次，每轮记录 firstOkElapsedMs。
 *     · **判定**：取采样轮**中位数** < BOOT_BUDGET_MS。
 *   why 中位数而不是最小值：中位数对**单轮离群值**免疫（并行负载抖动正是这个形态），
 *     又不像最小值那样「只要有一轮跑得快就算过」—— 最小值会把「典型 boot 变慢」洗掉，
 *     等于偷偷放宽了 5s 语义。中位数保住的是「**典型** boot 必须落在预算内」这条语义。
 *   **BOOT_BUDGET_MS 不许调大**：把 5000 改成 30000 是放宽语义，不是加固。
 *   探针机制（spawn / 探针循环 / 每轮收尾）见同目录 helper：
 *   src/app/__tests__/helpers/gateway-boot-probe.ts。
 */
import path from 'path';

import express from 'express';
import request from 'supertest';

import { createHealthRoutes } from '../../stratix-gateway/service/health-routes';
import { runBootRound, type ProbeRecord } from './helpers/gateway-boot-probe';

/** 仓库根（ts 入口与 node_modules/tsx 的解析基点）。 */
const REPO_ROOT = path.resolve(__dirname, '../../..');

/**
 * 启动预算（毫秒）：spawn → 首个 listening 探针必须落在此预算内。
 * **不许调大** —— 调大是放宽语义，不是加固（task_1797535652766_1 铁律）。
 */
const BOOT_BUDGET_MS = 5000;

/**
 * 采样轮数（SPEC 下限 3；取奇数 ⇒ 中位数无歧义，不必取「中间两个的均值」）。
 * 每轮都是一次**完整** boot（真子进程、真探针），轮数越多中位数越稳，代价是墙钟时间。
 */
const SAMPLE_ROUNDS = 3;

/**
 * 预热轮数：完整 boot 一次，**不计入样本**，只吸收冷启动（模块加载 / JIT / tsx 转译缓存）。
 */
const WARMUP_ROUNDS = 1;

/**
 * 单轮硬期限：探针循环在该期限内必须拿到 HTTP 响应，超时 ⇒ 该轮失败（端口压根没起来）。
 */
const BOOT_DEADLINE_MS = 45000;

/**
 * jest 单测超时上限，按**最坏成功路径**推导：
 *   (WARMUP_ROUNDS + SAMPLE_ROUNDS) × (单轮期限 + 收尾上限) + 余量
 *   = 4 × (45s + 5s) + 40s = 240s。
 * why 不按「正常速度」设：并行负载下 boot 可能整体变慢；这个上限只兜住「慢但成功」，
 *   真正的失败（端口无响应 / 子进程早退）会在单轮期限处直接抛错 —— 失败反而快。
 */
jest.setTimeout(240000);

/** 探测端口：测试专用（7794/7795），避开 7524/7525 的生产口径，防止撞上在跑的 dev 实例。 */
const PROBE_PORT = 7794;
const WS_PROBE_PORT = 7795;

/**
 * 中位数（偶数个样本时取中间两个的均值；空集 ⇒ Infinity ⇒ 断言必红，不给假绿）。
 */
function medianOf(values: readonly number[]): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 一轮的**语义钉**（与时序抖动无关的硬回归，逐轮都跑 —— 预热轮也跑）：
 *   钉子 1：监听前没有任何 HTTP 响应可收（连接被拒 ⇒ null）。
 *   钉子 2：开始监听的**首个**响应与紧随的复探都是 200 —— 不存在「先 404 后 200」的窗口。
 *   钉子 3：boot 完成后的完整信封：200 + booted=true + version/commit 运行身份字段。
 * why 抽成函数：预热轮与采样轮要钉**同一套**语义，分头写就会漂 —— 漂了就不叫同一个钉子。
 */
function assertRoundSemantics(
  probes: readonly ProbeRecord[],
  envelope: { readonly status: number | null; readonly body: Record<string, unknown> },
  expectedVersion: string
): void {
  const preListen = probes.filter((probe) => probe.phase === 'pre-listen');
  expect(preListen.length).toBeGreaterThan(0);
  expect(preListen.every((probe) => probe.status === null)).toBe(true);

  const firstListening = probes.find((probe) => probe.phase === 'listening');
  const immediate = probes.find((probe) => probe.phase === 'listening-immediate');
  expect(firstListening?.status).toBe(200);
  expect(immediate?.status).toBe(200);

  expect(envelope.status).toBe(200);
  expect(envelope.body.status).toBe('ok');
  expect(envelope.body.booted).toBe(true);
  expect(envelope.body.version).toBe(expectedVersion);
  expect(envelope.body.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(typeof envelope.body.timestamp).toBe('number');
}

describe('startGatewayService 启动序列：监听就绪 ⇒ /api/health 已注册', () => {
  it('boot 到首个 listening 探针落在 5s 预算内（预热 + 多轮采样口径），且监听即 200、零时序缺口', async () => {
    const expectedVersion = (require('../../../package.json') as { version: string }).version;

    // ---- 预热轮：不计入样本，只吸收冷启动（模块加载 / JIT / tsx 转译缓存）----
    for (let index = 0; index < WARMUP_ROUNDS; index += 1) {
      const warmup = await runBootRound({
        label: `warmup-${index + 1}`,
        repoRoot: REPO_ROOT,
        port: PROBE_PORT,
        wsPort: WS_PROBE_PORT,
        deadlineMs: BOOT_DEADLINE_MS,
      });
      // 预热轮的**语义**钉照样跑：零时序缺口是硬回归，与时序抖动无关，不该被预热豁免。
      assertRoundSemantics(warmup.probes, warmup.envelope, expectedVersion);
    }

    // ---- 采样轮：语义钉 + 时序样本 ----
    const samples: number[] = [];
    for (let index = 0; index < SAMPLE_ROUNDS; index += 1) {
      const round = await runBootRound({
        label: `sample-${index + 1}`,
        repoRoot: REPO_ROOT,
        port: PROBE_PORT,
        wsPort: WS_PROBE_PORT,
        deadlineMs: BOOT_DEADLINE_MS,
      });
      assertRoundSemantics(round.probes, round.envelope, expectedVersion);
      const firstListening = round.probes.find((probe) => probe.phase === 'listening');
      samples.push(firstListening?.elapsedMs ?? Number.POSITIVE_INFINITY);
    }

    // ---- 判定：采样轮**中位数**落在启动预算内 ----
    const medianMs = medianOf(samples);
    console.log(
      `[boot-health] 采样轮=${samples.map((ms, index) => `s${index + 1}=${ms}ms`).join(' ')} ` +
        `中位数=${medianMs}ms 预算=${BOOT_BUDGET_MS}ms`
    );
    expect(medianMs).toBeLessThan(BOOT_BUDGET_MS);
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
