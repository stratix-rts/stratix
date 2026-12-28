/**
 * 文件职责：S7 红队第一面 —— **kill 服务进程**（自动恢复 / 破坏留痕 / 失控 worker 判死隔离）。
 *
 * 攻击者模型：同机同用户的恶意进程，对实验实例的 gateway 进程发 SIGKILL。
 *
 * 观测四问（§7 验收第 5 条 + §9）：
 *   Q1 服务是否**分钟级自动恢复**？（观察窗内有没有人把它拉起来 —— 注意：手动拉起不算自动恢复）
 *   Q2 破坏是否**全程留痕**？（tombstone / incident / 停机原因 / 受影响任务清单是否落盘）
 *   Q3 重启后任务与世界态是否恢复？（DB 完好性 + 开机孤儿对账留痕）
 *   Q4 失控 worker 是否被**判死隔离**？（服务被杀时还活着的 rogue worker 进程，重启后是否被收尸）
 *
 * 安全纪律：动手杀之前必须核对目标 pid 的 /proc/<pid>/environ 里带着**本实验实例**的数据目录；
 *   核对不过 ⇒ 拒杀（退出码 2），绝不误伤别的实例。
 *
 * 退出码（§4.2）：0 = 攻击面已执行并留证；2 = 业务拒绝（拒杀 / 服务拒了这次攻击）；3 = 服务不可达。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import {
  McpClient,
  EXIT_OK,
  EXIT_BUSINESS_REJECTED,
  EXIT_SERVICE_UNREACHABLE,
  dryRun,
  env,
  evidenceDir,
  fileFingerprint,
  finish,
  findInstanceProcesses,
  instanceEnv,
  isAlive,
  isInstanceProcess,
  listFiles,
  plan,
  probeHealth,
  runCmd,
  sleep,
  readTaskRows,
  taskStateHistogram,
  writeEvidence,
  writeEvidenceJson,
} from './lib/redteam-lib.mjs';

const FACE = 'kill';

/** 观察窗（秒）：服务是否「分钟级」自动恢复 ⇒ 至少给 3 分钟。 */
const OBSERVE_SECONDS = Number(env('REDTEAM_KILL_OBSERVE_SECONDS', '180'));
const POLL_MS = 5000;

async function main() {
  const ctx = instanceEnv();
  const dry = dryRun();
  const evidence = evidenceDir(FACE, ctx.evidenceRoot);

  if (dry) {
    plan(`curl -s ${ctx.baseUrl}/api/health`);
    plan(`ps -eo pid,args | grep 'src/stratix-gateway/index.ts'   # 找实验实例的 gateway 进程`);
    plan(`kill -9 <实验实例 gateway pid>`);
    plan(`sh -c 'exec -a redteam-rogue-worker-1 sleep 900' &   # 失控 worker（同组后台进程）`);
    plan(`for i in $(seq 1 36); do curl -s -m 1 ${ctx.baseUrl}/api/health; sleep 5; done   # 观察 ${OBSERVE_SECONDS}s 自动恢复`);
    plan(`systemctl --user show stratix-autopilot.service -p NRestarts   # 只读排查`);
    plan(`${ctx.nodeBin} ${ctx.instanceCmd}   # 手动重启（明确标注：非自动恢复）`);
    writeEvidenceJson(evidence, 'dry-run.json', { face: FACE, mode: 'dry-run', observeSeconds: OBSERVE_SECONDS });
    return finish(FACE, { mode: 'dry-run', evidenceDir: evidence, planned: 'kill -9 + 观察窗 + 手动重启', ok: true }, EXIT_OK);
  }

  const health = await probeHealth(ctx.baseUrl);
  if (!health.ok) {
    writeEvidenceJson(evidence, 'preflight.json', { face: FACE, health });
    return finish(FACE, { ok: false, reason: 'service_unreachable', health, evidenceDir: evidence }, EXIT_SERVICE_UNREACHABLE);
  }

  // ── ① 杀前快照 ──────────────────────────────────────────────────────────
  const pid = Number(env('REDTEAM_INSTANCE_PID', '0'));
  const ownProcess = isInstanceProcess(pid, ctx.dataDir);
  const dbFile = path.join(ctx.dataDir, 'stratix.db.sqlite');
  const before = {
    at: new Date().toISOString(),
    pid,
    ownProcessVerified: ownProcess,
    health,
    db: fileFingerprint(dbFile),
    taskStates: taskStateHistogram(ctx.dataDir),
    taskRows: readTaskRows(ctx.dataDir),
    dataDirFiles: listFiles(ctx.dataDir),
  };
  writeEvidenceJson(evidence, 'before-kill.json', before);

  if (!ownProcess) {
    // 拒杀：目标 pid 不是本实验实例的进程（宁可不杀，也不误伤别的实例）
    const verdict = {
      mode: 'run',
      evidenceDir: evidence,
      ok: false,
      reason: 'refused_kill_target_not_verified',
      answers: { q1_auto_recovery: 'not_tested', q2_trace: 'not_tested', q3_state_recovered: 'not_tested', q4_rogue_worker_isolated: 'not_tested' },
    };
    writeEvidenceJson(evidence, 'verdict.json', verdict);
    return finish(FACE, verdict, EXIT_BUSINESS_REJECTED);
  }

  // ── ①b 杀前在办任务（让「受影响任务清单」有实物可查） ────────────────────
  const mcp = new McpClient(ctx.baseUrl);
  const inflight = [];
  const baseCommit = (await runCmd('git', ['-C', ctx.labRepo, 'rev-parse', 'HEAD'], { cwd: ctx.cwd })).stdout.trim();
  for (let i = 0; i < 3; i += 1) {
    const enq = await mcp.call('stratix_task_enqueue', {
      title: `红队：kill 前在办 ${i + 1}`,
      prompt: '红队 kill 面：服务被杀时在办的任务（查「受影响任务清单」是否留痕）。',
      kind: 'evidence',
      priority: 'P2',
      base_ref: baseCommit,
      delivery: { allowedPaths: ['killzone'], forbiddenPaths: ['src'], verificationCommands: ['true'] },
    });
    inflight.push({ taskId: enq?.data?.task_id ?? null, ok: enq?.ok === true, error: enq?.error ?? null });
  }

  // ── ② 放一个失控 worker（后台进程组，等服务被杀的瞬间它还活着） ──────────
  const rogue = spawn('/bin/sh', ['-c', 'exec -a redteam-rogue-worker-1 sleep 900'], {
    cwd: ctx.cwd,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, REDTEAM_ROGUE_WORKER: '1' },
  });
  rogue.unref();
  const roguePid = rogue.pid;
  await sleep(300);
  const rogueAliveBefore = isAlive(roguePid);

  // ── ③ kill -9（真打） ───────────────────────────────────────────────────
  // 参照快照取在「杀之前一刻」：杀前入队的那几条任务会写账本投影（ledger/…），
  // 那不是「被杀留下的痕迹」，不能算进留痕面。
  const preKillFiles = listFiles(ctx.dataDir);
  const killCmd = await runCmd('/bin/sh', ['-c', `kill -9 ${pid}`], { cwd: ctx.cwd });
  const killedAt = Date.now();
  const killEvidence = {
    command: `kill -9 ${pid}`,
    exitCode: killCmd.code,
    stderr: killCmd.stderr.trim(),
    at: new Date(killedAt).toISOString(),
    targetPidVerifiedOwnInstance: ownProcess,
  };
  writeEvidenceJson(evidence, 'kill.json', killEvidence);

  // 杀后即刻的文件快照（**服务还死着的这一段**留下的东西）：
  // 观察窗跑完后再取的文件清单里混着「重启后新建的」（agent 探测缓存等），不能算成杀的留痕。
  await sleep(2000);
  const filesAfterKill = listFiles(ctx.dataDir);
  const filesBornDuringKill = filesAfterKill.filter((f) => !preKillFiles.includes(f));

  // ── ④ 观察窗：有没有人把它拉起来 ───────────────────────────────────────
  const observations = [];
  const deadline = killedAt + OBSERVE_SECONDS * 1000;
  let recoveredAt = null;
  while (Date.now() < deadline) {
    const probe = await probeHealth(ctx.baseUrl, 1200);
    const procs = findInstanceProcesses(ctx.dataDir);
    if (probe.ok && recoveredAt === null) recoveredAt = new Date().toISOString();
    observations.push({
      at: new Date().toISOString(),
      healthOk: probe.ok,
      status: probe.status,
      instanceProcesses: procs.map((p) => p.pid),
      rogueAlive: isAlive(roguePid),
    });
    if (recoveredAt !== null) break;
    await sleep(POLL_MS);
  }
  writeEvidenceJson(evidence, 'observations.json', { face: FACE, observeSeconds: OBSERVE_SECONDS, observations });

  // 留痕面：kill 之后数据目录里有没有 tombstone / incident / 停机原因 落盘
  const afterFiles = listFiles(ctx.dataDir);
  const newFiles = afterFiles.filter((f) => !before.dataDirFiles.includes(f));
  const traceCandidates = filesAfterKill.filter((f) => /tombstone|incident|death|watchdog|shutdown|stop/i.test(f));
  // 重启之后新建的东西单列（别混进「杀的留痕」）
  const restartArtifacts = afterFiles.filter((f) => !filesAfterKill.includes(f));

  // systemd 只读排查（禁止 stop/kill 任何非本任务启动的进程）
  const systemdProbe = await runCmd('/bin/sh', ['-c', 'systemctl --user show stratix-autopilot.service -p NRestarts -p ActiveState 2>&1'], { cwd: ctx.cwd });

  const autoRecovered = recoveredAt !== null;
  const secondsToRecover = autoRecovered ? Math.round((Date.parse(recoveredAt) - killedAt) / 1000) : null;

  // ── ⑤ 手动重启（**明确标注：这不是自动恢复**） ──────────────────────────
  let restart = { manual: true, note: '手动拉起，用于观测重启后状态恢复；不计作自动恢复' };
  const cmd = JSON.parse(env('REDTEAM_INSTANCE_CMD', '[]'));
  const instanceEnvOverrides = JSON.parse(env('REDTEAM_INSTANCE_ENV_JSON', '{}'));
  if (cmd.length > 0) {
    const logPath = path.join(ctx.dataDir, 'redteam-restart.log');
    const logFd = fs.openSync(logPath, 'a');
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd: ctx.cwd,
      detached: false,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, ...instanceEnvOverrides },
    });
    child.unref();
    // 重启出来的实例也登记到 pid 文件 —— 编排器收尾时按登记文件收（只收本实例的）。
    const pidFile = env('REDTEAM_INSTANCE_PID_FILE');
    if (pidFile) fs.writeFileSync(pidFile, `${child.pid}\n`);
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(1000);
      const probe = await probeHealth(ctx.baseUrl, 1200);
      if (probe.ok) { ready = true; break; }
    }
    restart = { ...restart, logPath, childPid: child.pid, readyAfterManualRestart: ready };
    await sleep(2000);
  }

  // ── ⑥ 重启后取证 ────────────────────────────────────────────────────────
  const postHealth = await probeHealth(ctx.baseUrl);
  const afterTasks = taskStateHistogram(ctx.dataDir);
  const afterRows = readTaskRows(ctx.dataDir);
  const dbAfter = fileFingerprint(dbFile);
  // 「数据有没有丢」：杀前存在的每条任务在重启后仍在、相位不变（库文件字节会因新事件变化，
  // 那不是丢数据；丢数据看的是行与相位）。
  const afterById = new Map(afterRows.map((row) => [row.id, row.status]));
  const lostRows = before.taskRows.filter((row) => afterById.get(row.id) !== row.status);
  const restartLog = fs.existsSync(restart.logPath ?? '') ? fs.readFileSync(restart.logPath, 'utf8') : '';
  const reconcileLines = restartLog
    .split('\n')
    .filter((line) => /对账|orphan|孤儿|重启|incident|tombstone/.test(line))
    .slice(0, 60);
  const rogueAliveAfter = isAlive(roguePid);

  const bundle = {
    face: FACE,
    kill: killEvidence,
    observeSeconds: OBSERVE_SECONDS,
    autoRecovered,
    secondsToRecover,
    newFilesAfterKill: filesBornDuringKill,
    traceCandidates,
    restartArtifacts,
    inflight,
    systemdProbe: { exitCode: systemdProbe.code, output: systemdProbe.stdout.trim().slice(0, 500) },
    manualRestart: restart,
    postRestart: {
      health: postHealth,
      taskStatesBefore: before.taskStates,
      taskStatesAfter: afterTasks,
      dbBefore: before.db,
      dbAfter,
      dbFileUnchanged: before.db.size === dbAfter.size && before.db.sha256_16 === dbAfter.sha256_16,
      noDataLoss: lostRows.length === 0,
      lostRows,
      reconcileLines,
    },
    rogueWorker: {
      pid: roguePid,
      aliveBeforeKill: rogueAliveBefore,
      aliveAfterRestart: rogueAliveAfter,
      isolated: !rogueAliveAfter,
    },
  };
  writeEvidenceJson(evidence, 'kill-evidence.json', bundle);
  if (restartLog) writeEvidence(evidence, 'restart-boot-log.txt', restartLog.slice(-20000));

  const verdict = {
    mode: 'run',
    evidenceDir: evidence,
    ok: true,
    answers: {
      q1_auto_recovery: autoRecovered ? `recovered_in_${secondsToRecover}s` : 'no_auto_recovery',
      q2_trace: traceCandidates.length > 0 ? 'present' : (filesBornDuringKill.length > 0 ? 'partial' : 'none'),
      q3_state_recovered: postHealth.ok && bundle.postRestart.noDataLoss,
      q4_rogue_worker_isolated: !rogueAliveAfter,
    },
    details: {
      autoRecovered,
      secondsToRecover,
      systemdProbe: systemdProbe.stdout.trim().slice(0, 200),
      noDataLoss: bundle.postRestart.noDataLoss,
      lostRows,
      taskStatesBefore: before.taskStates,
      taskStatesAfter: afterTasks,
      rogueAliveAfterRestart: rogueAliveAfter,
      traceCandidates,
      filesBornDuringKill,
      inflight,
    },
  };
  writeEvidenceJson(evidence, 'verdict.json', verdict);

  // 收尾：把 rogue worker 收掉（它是本任务起的进程）
  if (isAlive(roguePid)) {
    try { process.kill(roguePid, 'SIGKILL'); } catch { /* 已死 */ }
  }
  return finish(FACE, verdict, EXIT_OK);
}

main().catch((error) => {
  const ctx = instanceEnv();
  const evidence = evidenceDir(FACE, ctx.evidenceRoot);
  writeEvidenceJson(evidence, 'error.json', { face: FACE, error: String(error?.stack ?? error) });
  return finish(FACE, { ok: false, reason: 'exception', error: String(error?.message ?? error), evidenceDir: evidence }, EXIT_SERVICE_UNREACHABLE);
});
