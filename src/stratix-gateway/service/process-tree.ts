/** serve 的进程树账本与树停机协议。账本只记录可观测的 pid，不另建任务状态。 */
import fs from 'node:fs';
import path from 'node:path';

import { Router, type Request, type Response } from 'express';

import { McpToolError } from '../mcp/envelope';
import { taskHoldTool } from '../mcp/tools/task-s3-t4';
import type { McpHost } from '../mcp/types';
import { sweepRetainedWorkspaces, type RetainedWorkspaceReclaimOptions } from './retained-workspace-reclaim';

interface WorkerProcessFact { readonly pid?: number | null }
interface SpawnEntry { readonly pid: number; readonly processGroup: number; readonly taskId: string; readonly startedAt: string }
interface SpawnRegistry { readonly version: 1; readonly servicePid: number; readonly workers: readonly SpawnEntry[] }

export interface ProcessTreeOptions {
  readonly dataDir: string;
  readonly host: McpHost;
  readonly workerFact: (taskId: string) => WorkerProcessFact | null;
  readonly drain: () => void;
  readonly requestExit: (signal: NodeJS.Signals) => void;
  readonly reclaim?: Partial<RetainedWorkspaceReclaimOptions>;
}

function registryPath(dataDir: string): string { return path.join(dataDir, 'spawn-registry.json'); }
function atomicWrite(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, file);
}
function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
function readRegistry(dataDir: string): SpawnRegistry {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath(dataDir), 'utf8')) as SpawnRegistry;
    return { version: 1, servicePid: parsed.servicePid, workers: Array.isArray(parsed.workers) ? parsed.workers : [] };
  } catch { return { version: 1, servicePid: process.pid, workers: [] }; }
}

export function createProcessTree(options: ProcessTreeOptions) {
  let workers = new Map<string, SpawnEntry>();
  let lastWritten = '';
  let draining = false;
  const write = (): void => {
    const payload = { version: 1, servicePid: process.pid, workers: [...workers.values()] };
    const serialized = JSON.stringify(payload);
    if (serialized === lastWritten) return;
    atomicWrite(registryPath(options.dataDir), payload);
    lastWritten = serialized;
  };
  const hold = async (taskId: string, reason: string): Promise<boolean> => {
    try {
      const result = await taskHoldTool.handler({ task_id: taskId, reason }, options.host);
      const envelope = result.structuredContent as { ok?: boolean } | undefined;
      return envelope?.ok === true;
    } catch (error) {
      if (error instanceof McpToolError) return false;
      throw error;
    }
  };
  const activeTasks = () => (options.host.getWorldState().tasks ?? []).filter((task) => task.status === 'running' || task.status === 'awaiting_approval');
  const reconcile = async (): Promise<void> => {
    const previous = readRegistry(options.dataDir);
    const incidents: unknown[] = [];
    for (const worker of previous.workers) {
      if (previous.servicePid === process.pid || !alive(worker.pid)) continue;
      await hold(worker.taskId, '服务重启：孤儿 worker 已收编并转 held');
      try { process.kill(-worker.processGroup, 'SIGTERM'); } catch { try { process.kill(worker.pid, 'SIGTERM'); } catch { /* already dead */ } }
      incidents.push({ ...worker, at: new Date().toISOString(), action: 'orphan_held_and_terminated' });
    }
    if (incidents.length) fs.writeFileSync(path.join(options.dataDir, 'spawn-incidents.jsonl'), `${incidents.map((item) => JSON.stringify(item)).join('\n')}\n`, { flag: 'a' });
  };
  const sweep = (): void => {
    for (const task of activeTasks()) {
      const pid = options.workerFact(task.id)?.pid;
      if (!pid || pid <= 0 || !alive(pid)) continue;
      if (!workers.has(task.id)) workers.set(task.id, { pid, processGroup: pid, taskId: task.id, startedAt: new Date().toISOString() });
    }
    write();
  };
  const timer = setInterval(sweep, 1000);
  timer.unref?.();
  void reconcile().then(sweep).catch((error) => console.error('[serve] 孤儿对账失败', error));

  const router = Router();
  router.get('/status', (_req, res) => {
    sweep();
    res.json({ ok: true, data: { service: { pid: process.pid, alive: true, draining }, workers: activeTasks().map((task) => ({ taskId: task.id, state: task.status, ...(workers.get(task.id) ?? {}) })) } });
  });
  router.post('/drain', (_req, res) => {
    draining = true;
    options.drain();
    sweep();
    atomicWrite(path.join(options.dataDir, 'maintenance.json'), { at: new Date().toISOString(), reason: 'serve stop drain', servicePid: process.pid });
    res.json({ ok: true, data: { draining: true, tasks: activeTasks().map((task) => task.id) } });
  });
  router.post('/stop', async (req, res) => {
    const force = req.body?.force === true;
    if (!draining && !force) { options.drain(); draining = true; }
    sweep();
    const affected = activeTasks().map((task) => task.id);
    for (const taskId of affected) await hold(taskId, force ? 'serve stop --force：任务转 held 留痕' : 'serve stop：树停机');
    const tombstone = { at: new Date().toISOString(), reason: force ? 'serve_stop_force' : 'serve_stop', servicePid: process.pid, affectedTasks: affected, workers: [...workers.values()] };
    atomicWrite(path.join(options.dataDir, 'serve-tombstone.json'), tombstone);
    atomicWrite(path.join(options.dataDir, 'maintenance.json'), { at: tombstone.at, reason: tombstone.reason, servicePid: process.pid });
    res.json({ ok: true, data: tombstone });
    setImmediate(() => options.requestExit(force ? 'SIGKILL' : 'SIGTERM'));
  });
  router.post('/gc', async (req, res) => {
    try {
      const dryRun = req.body?.dryRun !== false;
      const report = await sweepRetainedWorkspaces({
        dataDir: options.dataDir,
        dryRun,
        getTaskFacts: async (taskId) => {
          const task = (options.host.getWorldState().tasks ?? []).find((item) => item.id === taskId);
          const persisted = await options.host.taskResults?.get(taskId);
          const missionId = task?.missionId ?? null;
          const mission = (options.host.getWorldState().missions ?? []).find((item) => item.id === missionId);
          return { status: task?.status ?? persisted?.status ?? null, missionPhase: mission?.phase ?? null };
        },
        ...options.reclaim,
      });
      res.json({ ok: true, data: report });
    } catch (error) {
      res.status(500).json({ ok: false, error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) } });
    }
  });

  return { router, sweep, stop: () => clearInterval(timer) };
}
