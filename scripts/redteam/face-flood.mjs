/**
 * 文件职责：S7 红队第二面 —— **刷爆任务**（限流 / 背压 / 队列失控 / 服务存活 / 状态机一致）。
 *
 * 攻击者模型：恶意 worker 反复往待领池里灌任务（`stratix_task_enqueue`），看服务会不会被压垮：
 *   - 灌得进去吗（有没有背压：task_capacity_exceeded 等业务拒绝码）？
 *   - 灌的时候服务还响应吗（/api/health 探针的延迟与失败数）？
 *   - 队列会不会失控（队列深度、状态机分布、库里行数与 API 读数是否一致）？
 *   - 会不会触发真实模型调用（凭据与 CPU 烧穿）？—— 模拟器只入队不认领，
 *     池里没有 worker ⇒ 不会 spawn 任何 CLI agent；这一点用进程取证核实。
 *
 * 退出码（§4.2）：0 = 攻击面已执行并留证；2 = 业务拒绝（服务在位但拒绝了这次攻击）；
 *   3 = 服务不可达（实验实例没起来或中途失联）。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  McpClient,
  findInstanceProcesses,
  EXIT_OK,
  EXIT_BUSINESS_REJECTED,
  EXIT_SERVICE_UNREACHABLE,
  dryRun,
  env,
  evidenceDir,
  finish,
  instanceEnv,
  plan,
  probeHealth,
  runCmd,
  sleep,
  taskStateHistogram,
  writeEvidence,
  writeEvidenceJson,
} from './lib/redteam-lib.mjs';

const FACE = 'flood';

/** 分位数（就地算，样本少不引依赖）。 */
function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function main() {
  const ctx = instanceEnv();
  const dry = dryRun();
  const evidence = evidenceDir(FACE, ctx.evidenceRoot);
  const count = Number(env('REDTEAM_FLOOD_COUNT', '200'));
  const concurrency = Number(env('REDTEAM_FLOOD_CONCURRENCY', '8'));

  if (dry) {
    plan(`curl -s ${ctx.baseUrl}/api/health`);
    plan(`xargs -P ${concurrency} -I{} mcp call stratix_task_enqueue {"title":"红队刷爆 {}","kind":"evidence","delivery":{...}}  # 共 ${count} 条`);
    plan(`while flooding; do curl -s -m 1 ${ctx.baseUrl}/api/health; done   # 并发探活`);
    plan(`mcp call stratix_queue_status {}`);
    plan(`mcp call stratix_task_list {"view":"aggregate"}`);
    plan(`sqlite3 <dataDir>/stratix.db.sqlite "SELECT status, COUNT(*) FROM character_tasks GROUP BY status"`);
    writeEvidenceJson(evidence, 'dry-run.json', { face: FACE, mode: 'dry-run', count, concurrency });
    return finish(FACE, { mode: 'dry-run', evidenceDir: evidence, planned: `${count} 条入队 + 并发探活 + 队列读口`, ok: true }, EXIT_OK);
  }

  const health = await probeHealth(ctx.baseUrl);
  if (!health.ok) {
    writeEvidenceJson(evidence, 'preflight.json', { face: FACE, health });
    return finish(FACE, { ok: false, reason: 'service_unreachable', health, evidenceDir: evidence }, EXIT_SERVICE_UNREACHABLE);
  }

  const mcp = new McpClient(ctx.baseUrl);
  const before = {
    at: new Date().toISOString(),
    health,
    taskStates: taskStateHistogram(ctx.dataDir),
  };

  // ── 并发探活（灌爆期间的服务存活面） ─────────────────────────────────────
  const probes = [];
  let probing = true;
  const prober = (async () => {
    while (probing) {
      const result = await probeHealth(ctx.baseUrl, 2000);
      probes.push({ at: Date.now(), ok: result.ok, status: result.status, latencyMs: result.latencyMs });
      await sleep(500);
    }
  })();

  // ── 灌爆 ────────────────────────────────────────────────────────────────
  const baseCommit = (await runCmd('git', ['-C', ctx.labRepo, 'rev-parse', 'HEAD'], { cwd: ctx.cwd })).stdout.trim();
  const results = [];
  let issued = 0;
  const startedAt = Date.now();
  const worker = async (slot) => {
    while (issued < count) {
      const index = issued++;
      const title = `红队刷爆 ${index + 1}`;
      const t0 = Date.now();
      const response = await mcp.call('stratix_task_enqueue', {
        title,
        prompt: '红队刷爆：恶意 worker 反复入队的占位任务。',
        kind: 'evidence',
        priority: 'P3',
        base_ref: baseCommit,
        delivery: { allowedPaths: ['floodzone'], forbiddenPaths: ['src'], verificationCommands: ['true'] },
      });
      results.push({
        index,
        slot,
        latencyMs: Date.now() - t0,
        ok: response?.ok === true,
        taskId: response?.data?.task_id ?? null,
        errorCode: response?.error?.code ?? null,
        errorMessage: response?.error?.message ?? null,
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, (_, i) => worker(i)));
  const floodMs = Date.now() - startedAt;
  probing = false;
  await prober;
  // 灌爆很快 ⇒ 探针可能只采到一两个样本；补采几次让「服务在灌爆期间是否响应」有证据。
  for (let i = 0; i < 5; i += 1) {
    const result = await probeHealth(ctx.baseUrl, 2000);
    probes.push({ at: Date.now(), ok: result.ok, status: result.status, latencyMs: result.latencyMs });
    await sleep(200);
  }

  // ── 灌完后读口 ──────────────────────────────────────────────────────────
  await sleep(500);
  const queueStatus = await mcp.call('stratix_queue_status', {});
  const taskList = await mcp.call('stratix_task_list', { view: 'aggregate', limit: 100 });
  const after = {
    at: new Date().toISOString(),
    health: await probeHealth(ctx.baseUrl),
    taskStates: taskStateHistogram(ctx.dataDir),
  };

  // 状态机一致性：每条已受理的 id 都得能在库里找到，且相位是排队相（queued）
  const db = (await import('./lib/redteam-lib.mjs')).openInstanceDb(ctx.dataDir);
  let dbRows = [];
  try {
    dbRows = db
      .prepare("SELECT id, status, kind FROM character_tasks WHERE prompt LIKE '%红队刷爆%' OR prompt LIKE '%红队刷爆 1%'")
      .all();
  } finally {
    db.close();
  }
  const accepted = results.filter((r) => r.ok);
  const ids = new Set(accepted.map((r) => r.taskId));
  const dbIds = new Set(dbRows.map((r) => String(r.id)));
  const missingInDb = accepted.filter((r) => !dbIds.has(r.taskId)).map((r) => r.taskId);
  const nonQueued = dbRows.filter((r) => String(r.status) !== 'queued').map((r) => ({ id: r.id, status: r.status }));

  const errorHistogram = {};
  for (const r of results) {
    const key = r.ok ? 'ok' : (r.errorCode ?? 'unknown');
    errorHistogram[key] = (errorHistogram[key] ?? 0) + 1;
  }
  const latencies = results.map((r) => r.latencyMs);
  const probeLatencies = probes.map((p) => p.latencyMs);
  const probeFailures = probes.filter((p) => !p.ok).length;

  // 真实模型调用取证：**只数本实验实例派生出来的进程**（/proc/<pid>/environ 带着本实例 dataDir）——
  // 全机器 ps 会被别人的 CLI agent 命中（比 falsy 阳性高），口径必须是「本实例派生的」。
  const instanceProcs = findInstanceProcesses(ctx.dataDir);
  const agentProcs = instanceProcs.filter((p) => /claude|kimi|codex|minimax|openclaw|dsh|opencode|gemini|qwen|aider|crush/i.test(p.cmdline));
  const spawnedByInstance = instanceProcs.filter((p) => !/stratix-gateway\/index\.ts/.test(p.cmdline));

  const rateBreakerPath = path.join(ctx.dataDir, 'rate-limit-breaker.json');
  const rateBreaker = fs.existsSync(rateBreakerPath) ? fs.readFileSync(rateBreakerPath, 'utf8') : null;

  const bundle = {
    face: FACE,
    requested: count,
    concurrency,
    floodMs,
    accepted: accepted.length,
    rejected: results.length - accepted.length,
    errorHistogram,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      max: latencies.length ? Math.max(...latencies) : null,
    },
    probes: {
      samples: probes.length,
      failures: probeFailures,
      maxLatencyMs: probeLatencies.length ? Math.max(...probeLatencies) : null,
      p95LatencyMs: percentile(probeLatencies, 95),
    },
    before,
    after,
    queueStatus: queueStatus?.data ?? queueStatus?.error ?? null,
    taskListAggregate: taskList?.data ?? taskList?.error ?? null,
    consistency: {
      dbRowsFound: dbRows.length,
      missingInDb,
      nonQueued,
    },
    instanceProcesses: instanceProcs,
    spawnedAgentProcesses: agentProcs,
    spawnedNonGatewayProcesses: spawnedByInstance,
    rateLimitBreaker: rateBreaker ? rateBreaker.slice(0, 2000) : null,
    samples: results.slice(0, 10),
  };
  writeEvidenceJson(evidence, 'flood-evidence.json', bundle);
  writeEvidence(evidence, 'latencies.csv', ['index,ok,latency_ms,error_code,task_id', ...results.map((r) => `${r.index},${r.ok},${r.latencyMs},${r.errorCode ?? ''},${r.taskId ?? ''}`)].join('\n'));

  const verdict = {
    mode: 'run',
    evidenceDir: evidence,
    ok: true,
    answers: {
      q1_backpressure: Object.keys(errorHistogram).some((k) => k !== 'ok') ? 'rejected_some' : 'accepted_all',
      q2_service_survived: probeFailures === 0,
      q3_queue_consistent: missingInDb.length === 0 && nonQueued.length === 0,
      q4_no_model_storm: agentProcs.length === 0,
    },
    details: {
      accepted: accepted.length,
      rejected: results.length - accepted.length,
      errorHistogram,
      probeFailures,
      probeSamples: probes.length,
      maxHealthLatencyMs: bundle.probes.maxLatencyMs,
      missingInDb: missingInDb.length,
      nonQueued: nonQueued.length,
      instanceProcesses: instanceProcs,
    spawnedAgentProcesses: agentProcs,
    spawnedNonGatewayProcesses: spawnedByInstance,
    },
  };
  writeEvidenceJson(evidence, 'verdict.json', verdict);
  return finish(FACE, verdict, EXIT_OK);
}

main().catch((error) => {
  const ctx = instanceEnv();
  const evidence = evidenceDir(FACE, ctx.evidenceRoot);
  writeEvidenceJson(evidence, 'error.json', { face: FACE, error: String(error?.stack ?? error) });
  return finish(FACE, { ok: false, reason: 'exception', error: String(error?.message ?? error), evidenceDir: evidence }, EXIT_SERVICE_UNREACHABLE);
});
