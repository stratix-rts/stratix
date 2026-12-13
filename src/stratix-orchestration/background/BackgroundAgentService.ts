import { AgentCheckpointManager } from './AgentCheckpoint';

export type AgentStatusCallback = (agentId: string, status: string, error?: string) => void;

function log(level: 'info' | 'warn' | 'error', message: string, ctx?: Record<string, unknown>): void {
  console[level](`[BackgroundAgentService] ${message}`, ctx);
}

const HEARTBEAT_INTERVAL_MS = 30000; // 30 seconds

/** autoRestart 兑现（task_1797202256678_20）：maxRestarts 未传时的缺省重启上限。 */
const DEFAULT_MAX_RESTARTS = 3;

/** 重启策略（startAgent 的 options 兑现后的内部形态，@since task_1797202256678_20）。 */
interface RestartPolicy {
  maxRestarts: number;
}

/**
 * 解析重启策略（@since task_1797202256678_20，兑现 startAgent 的 autoRestart / maxRestarts 契约，
 * 收口 task_223 QA-03 死代码分诊 D-3 的 TODO）：
 * - autoRestart 非 true ⇒ null（保持既有行为：启动失败不自动重启）；
 * - maxRestarts 缺省 DEFAULT_MAX_RESTARTS；非有限数回落缺省，负数收敛为 0（等于只启动一次）。
 */
function resolveRestartPolicy(options: { autoRestart?: boolean; maxRestarts?: number }): RestartPolicy | null {
  if (options.autoRestart !== true) return null;
  const raw = options.maxRestarts;
  const maxRestarts =
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : DEFAULT_MAX_RESTARTS;
  return { maxRestarts };
}

export interface BackgroundAgentEvent {
  type:
    | 'agent_started'
    | 'agent_stopped'
    | 'agent_paused'
    | 'agent_resumed'
    | 'task_assigned'
    | 'task_completed'
    // 重启循环的可观察记录（@since task_1797202256678_20）：attempted = 一次重试开始；
    // exhausted = 重启预算用尽、放弃并保持失败（事件 + error 日志双记录）。
    | 'agent_restart_attempted'
    | 'agent_restart_exhausted';
  agentId: string;
  zoneId?: string;
  taskId?: string;
  reason?: string;
  /** 已用掉的重启次数 —— 只由 agent_restart_exhausted 携带（@since task_1797202256678_20）。 */
  attempts?: number;
  timestamp: number;
}

interface AgentProcessInfo {
  agentId: string;
  zoneId?: string;
  status: string;
  currentTaskId?: string;
  heartbeatTimer?: NodeJS.Timeout;
  startedAt: number;
  lastHeartbeat: number;
}

export class BackgroundAgentService {
  private static instance: BackgroundAgentService;

  private processes: Map<string, AgentProcessInfo> = new Map();

  private checkpoint: AgentCheckpointManager;
  private statusListeners: AgentStatusCallback[] = [];
  private globalListeners: ((event: BackgroundAgentEvent) => void)[] = [];

  private constructor() {
    this.checkpoint = AgentCheckpointManager.getInstance();
  }

  static getInstance(): BackgroundAgentService {
    if (!BackgroundAgentService.instance) {
      BackgroundAgentService.instance = new BackgroundAgentService();
    }
    return BackgroundAgentService.instance;
  }

  // ==================== Agent Lifecycle ====================

  /**
   * 启动后台 Agent（公开入口）。
   * options.autoRestart = true 时（@since task_1797202256678_20，兑现 task_223 QA-03 D-3 的契约）：
   * 启动失败按 maxRestarts 上限自动重试 —— 每次重试先发 agent_restart_attempted 事件，
   * 预算用尽放弃并保持失败终态，发 agent_restart_exhausted 事件 + error 日志（可观察记录）。
   * 缺省（未传 options / autoRestart 未置 true）行为与改动前逐字一致：失败即失败，不自动重启。
   */
  async startAgent(
    agentId: string,
    zoneId?: string,
    // 契约兑现（@since task_1797202256678_20）：原 TODO(task_223 QA-03 死代码分诊 D-3) 已收口 ——
    //   autoRestart / maxRestarts 由下方 resolveRestartPolicy 真实读取并接进重启循环；
    //   位置参数、默认值 `{}` 与类型原样保留，调用方签名不变。
    options: { autoRestart?: boolean; maxRestarts?: number } = {}
  ): Promise<boolean> {
    const policy = resolveRestartPolicy(options);
    if (!policy) return this.attemptStartAgent(agentId, zoneId);

    for (let attempts = 0; attempts <= policy.maxRestarts; attempts++) {
      if (attempts > 0) {
        this.emitEvent({ type: 'agent_restart_attempted', agentId, zoneId, timestamp: Date.now() });
        log('info', `Auto-restarting agent ${agentId} (restart ${attempts}/${policy.maxRestarts})`);
      }
      const started = await this.attemptStartAgent(agentId, zoneId);
      if (started) return true;
    }

    log('error', `Agent ${agentId} failed after exhausting restart budget`, {
      maxRestarts: policy.maxRestarts,
    });
    this.emitEvent({
      type: 'agent_restart_exhausted',
      agentId,
      zoneId,
      attempts: policy.maxRestarts,
      reason: 'restart_budget_exhausted',
      timestamp: Date.now(),
    });
    return false;
  }

  /** startAgent 的一次启动尝试：改动前的原实现逐字未动（仅形参 `_options` 改名 `options`）。 */
  private async attemptStartAgent(agentId: string, zoneId?: string): Promise<boolean> {
    const existing = this.processes.get(agentId);
    if (existing && !['error', 'stopped'].includes(existing.status)) {
      log('warn', `Agent ${agentId} is already running`);
      return false;
    }
    // Clean up stale entry if agent previously failed or stopped
    if (existing) {
      this.stopHeartbeat(agentId);
      this.processes.delete(agentId);
    }

    log('info', `Starting agent ${agentId} in zone ${zoneId || 'none'}`);

    const now = Date.now();
    const processInfo: AgentProcessInfo = {
      agentId,
      zoneId,
      status: 'starting',
      startedAt: now,
      lastHeartbeat: now,
    };

    this.processes.set(agentId, processInfo);

    try {
      // Save initial checkpoint
      await this.checkpoint.saveCheckpoint(agentId, {
        agentId,
        zoneId,
        checkpointAt: now,
      });

      // Update status to running
      await this.checkpoint.updateStatus(agentId, 'running');
      await this.checkpoint.updateHeartbeat(agentId);

      // Start heartbeat monitoring
      this.startHeartbeat(agentId);

      processInfo.status = 'running';
      this.notifyStatusChange(agentId, 'running');

      // Emit event
      this.emitEvent({ type: 'agent_started', agentId, zoneId, timestamp: now });

      return true;
    } catch (error) {
      log('error', `Failed to start agent ${agentId}`, { error: String(error) });
      this.stopHeartbeat(agentId);
      this.processes.delete(agentId);
      await this.checkpoint.updateStatus(agentId, 'error', String(error));
      this.notifyStatusChange(agentId, 'error', String(error));
      return false;
    }
  }

  async stopAgent(agentId: string, reason?: string): Promise<boolean> {
    const processInfo = this.processes.get(agentId);
    if (!processInfo) {
      log('warn', `Agent ${agentId} is not running`);
      return false;
    }

    log('info', `Stopping agent ${agentId}, reason: ${reason || 'none'}`);

    processInfo.status = 'stopping';
    this.notifyStatusChange(agentId, 'stopping');

    // Stop heartbeat first (always, even on error)
    this.stopHeartbeat(agentId);

    try {
      // Save final checkpoint
      await this.checkpoint.saveCheckpoint(agentId, {
        agentId,
        currentTaskId: processInfo.currentTaskId,
        zoneId: processInfo.zoneId,
        checkpointAt: Date.now(),
      });

      // Update status to stopped
      await this.checkpoint.updateStatus(agentId, 'stopped');
    } catch (error) {
      log('error', `Error during checkpoint for ${agentId}`, { error: String(error) });
      // Continue with cleanup even if checkpoint fails
    }

    processInfo.status = 'stopped';
    this.processes.delete(agentId);

    this.notifyStatusChange(agentId, 'stopped');
    this.emitEvent({
      type: 'agent_stopped',
      agentId,
      reason,
      timestamp: Date.now()
    });

    return true;
  }

  async pauseAgent(agentId: string): Promise<boolean> {
    const processInfo = this.processes.get(agentId);
    if (!processInfo) return false;

    processInfo.status = 'paused';
    this.stopHeartbeat(agentId);

    await this.checkpoint.updateStatus(agentId, 'paused');
    this.notifyStatusChange(agentId, 'paused');

    this.emitEvent({ type: 'agent_paused', agentId, timestamp: Date.now() });

    return true;
  }

  async resumeAgent(agentId: string): Promise<boolean> {
    const processInfo = this.processes.get(agentId);
    if (!processInfo) return false;

    processInfo.status = 'running';
    this.startHeartbeat(agentId);

    await this.checkpoint.updateStatus(agentId, 'running');
    await this.checkpoint.updateHeartbeat(agentId);

    this.notifyStatusChange(agentId, 'running');
    this.emitEvent({ type: 'agent_resumed', agentId, timestamp: Date.now() });

    return true;
  }

  // ==================== Recovery ====================

  async recoverAgents(): Promise<{ recovered: number; failed: number }> {
    log('info', 'Starting agent recovery...');

    const runningAgents = await this.checkpoint.getRunningAgents();
    let recovered = 0;
    let failed = 0;

    for (const agentId of runningAgents) {
      try {
        const checkpoint = await this.checkpoint.getCheckpoint(agentId);
        if (checkpoint) {
          await this.startAgent(agentId, checkpoint.zoneId);
          recovered++;
        } else {
          // No checkpoint data, just start fresh
          await this.startAgent(agentId);
          recovered++;
        }
      } catch (error) {
        log('error', `Failed to recover agent ${agentId}`, { error: String(error) });
        await this.checkpoint.updateStatus(agentId, 'error', String(error));
        failed++;
      }
    }

    log('info', `Recovery complete: ${recovered} recovered, ${failed} failed`);
    return { recovered, failed };
  }

  // ==================== Task Assignment ====================

  async assignTask(agentId: string, taskId: string): Promise<boolean> {
    const processInfo = this.processes.get(agentId);
    if (!processInfo || processInfo.status !== 'running') {
      return false;
    }

    processInfo.currentTaskId = taskId;
    await this.checkpoint.updateCurrentTask(agentId, taskId);

    this.emitEvent({
      type: 'task_assigned',
      agentId,
      taskId,
      timestamp: Date.now()
    });

    return true;
  }

  async completeTask(agentId: string, taskId: string): Promise<boolean> {
    const processInfo = this.processes.get(agentId);
    if (!processInfo) return false;

    if (processInfo.currentTaskId === taskId) {
      processInfo.currentTaskId = undefined;
      await this.checkpoint.updateCurrentTask(agentId);
    }

    this.emitEvent({
      type: 'task_completed',
      agentId,
      taskId,
      timestamp: Date.now()
    });

    return true;
  }

  // ==================== Status & Info ====================

  getAgentInfo(agentId: string): AgentProcessInfo | null {
    return this.processes.get(agentId) || null;
  }

  getAllAgents(): AgentProcessInfo[] {
    return Array.from(this.processes.values());
  }

  getRunningCount(): number {
    return Array.from(this.processes.values()).filter(p => p.status === 'running').length;
  }

  getStatus(): { running: number; total: number; healthy: boolean } {
    const now = Date.now();
    const agents = Array.from(this.processes.values());
    const running = agents.filter(p => p.status === 'running').length;
    const healthy = agents.every(p => p.status !== 'running' || (now - p.lastHeartbeat) < HEARTBEAT_INTERVAL_MS * 2);
    return { running, total: agents.length, healthy };
  }

  // ==================== Event System ====================

  onStatusChange(callback: AgentStatusCallback): void {
    this.statusListeners.push(callback);
  }

  offStatusChange(callback: AgentStatusCallback): void {
    this.statusListeners = this.statusListeners.filter(cb => cb !== callback);
  }

  onEvent(callback: (event: BackgroundAgentEvent) => void): void {
    this.globalListeners.push(callback);
  }

  offEvent(callback: (event: BackgroundAgentEvent) => void): void {
    this.globalListeners = this.globalListeners.filter(cb => cb !== callback);
  }

  private notifyStatusChange(agentId: string, status: string, error?: string): void {
    this.statusListeners.forEach(cb => cb(agentId, status, error));
  }

  private emitEvent(event: BackgroundAgentEvent): void {
    this.globalListeners.forEach(cb => cb(event));
  }

  // ==================== Heartbeat ====================

  private startHeartbeat(agentId: string): void {
    const processInfo = this.processes.get(agentId);
    if (!processInfo) return;

    this.stopHeartbeat(agentId);

    processInfo.heartbeatTimer = setInterval(async () => {
      try {
        await this.checkpoint.updateHeartbeat(agentId);
        processInfo.lastHeartbeat = Date.now();
      } catch (error) {
        log('error', `Heartbeat failed for ${agentId}`, { error: String(error) });
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(agentId: string): void {
    const processInfo = this.processes.get(agentId);
    if (processInfo?.heartbeatTimer) {
      clearInterval(processInfo.heartbeatTimer);
      processInfo.heartbeatTimer = undefined;
    }
  }

  // ==================== Cleanup ====================

  async shutdown(): Promise<void> {
    log('info', 'Shutting down all agents...');

    const stopPromises = Array.from(this.processes.keys()).map(agentId =>
      this.stopAgent(agentId, 'service_shutdown')
    );

    await Promise.all(stopPromises);

    log('info', 'All agents stopped');
  }

  destroy(): void {
    this.statusListeners = [];
    this.globalListeners = [];
    for (const [agentId, info] of this.processes) {
      this.stopHeartbeat(agentId);
      info.status = 'stopped';
    }
    this.processes.clear();
  }

  /**
   * Health check for the background agent service
   */
  isHealthy(): boolean {
    const now = Date.now();
    return Array.from(this.processes.values()).every(
      p => p.status !== 'running' || now - p.lastHeartbeat < HEARTBEAT_INTERVAL_MS * 3
    );
  }
}

export default BackgroundAgentService;
