import { budgetController } from '@stratix-core/budget/BudgetController';
import type { TokenUsage } from '@stratix-core/budget/types';

import { StratixAgentConfig } from '../../../stratix-core';
import { createOpenClawAdapter, OpenClawAdapterInterface } from '../../../stratix-openclaw-adapter';
import { TaskQueueService } from '../../../stratix-orchestration/task-queue/TaskQueueService';

import { AgentInterface, AgentState } from './types';

/**
 * 文件职责：**Zone 编组任务的执行体**（任务源 = `TaskQueueService`）。
 *
 * ============ LRA 任务源已拆除（@since mission_90 / task_1797723473637_3）============
 *   本类此前有**两条**任务源：① Zone 编组任务（`TaskQueueService`，现役）
 *   ② 旧 LRA 任务（axios '/api/lra'，后端进程里恒抛「Invalid URL」⇒ 死的）。
 *   ②连同它的认领 / 心跳 / 状态回写 / publish 一并拆除；**①任务源逐字保留**。
 *   心跳（30s）原本只为续旧 LRA 的任务锁 ⇒ 随锁一起走，无锁无心跳。
 */
export class LLMAgent implements AgentInterface {
  private agentConfig: StratixAgentConfig;
  private zoneId: string;
  private adapter: OpenClawAdapterInterface;
  private _workDirOverride: string | undefined;
  private _effectiveInstancePath: string;

  private shouldStop = false;
  private isPaused = false;
  private currentTaskId: string | null = null;
  private startedAt?: Date;
  private totalTokenUsage: TokenUsage = { totalTokens: 0, promptTokens: 0, completionTokens: 0 };

  constructor(
    agentConfig: StratixAgentConfig,
    instancePath: string,
    zoneId: string
  ) {
    this.agentConfig = agentConfig;
    this.effectiveInstancePath = instancePath;
    this.zoneId = zoneId;

    if (!agentConfig.openClawConfig) {
      throw new Error('OpenClaw configuration is required for LLMAgent');
    }

    this.adapter = createOpenClawAdapter(agentConfig.openClawConfig);
  }

  /**
   * Override the working directory (e.g. worktree isolation).
   * Must be called before start().
   */
  setWorkingDirectory(dir: string): void {
    this._workDirOverride = dir;
  }

  private get effectiveInstancePath(): string {
    return this._workDirOverride ?? this._effectiveInstancePath;
  }

  private set effectiveInstancePath(value: string) {
    this._effectiveInstancePath = value;
  }

  getState(): AgentState {
    return {
      agentId: this.agentConfig.agentId,
      name: this.agentConfig.name,
      zoneId: this.zoneId,
      status: this.shouldStop ? 'stopping' : (this.isPaused ? 'paused' : 'working'),
      currentTaskId: this.currentTaskId || undefined,
      startedAt: this.startedAt
    };
  }
  
  async start(): Promise<void> {
    console.log(`[LLMAgent] ${this.agentConfig.name} starting`);

    await this.adapter.connect();
    this.startedAt = new Date();

    // Initialize TaskQueueService for Zone task polling
    const taskQueue = TaskQueueService.getInstance();

    while (!this.shouldStop) {
      try {
        while (this.isPaused && !this.shouldStop) {
          await this.sleep(1000);
        }

        if (this.shouldStop) break;

        // 任务源 = Zone 编组任务（TaskQueueService / ZoneCoordinator 派下来的）
        try {
          const zoneTasks = await taskQueue.getTasksByAgent(this.agentConfig.agentId);
          const pendingZoneTask = zoneTasks.find(t => t.status === 'assigned' || t.status === 'pending');

          if (pendingZoneTask) {
            this.currentTaskId = pendingZoneTask.taskId;
            console.log(`[LLMAgent] Processing Zone task ${pendingZoneTask.taskId}: ${pendingZoneTask.name}`);

            try {
              await this.processZoneTask(pendingZoneTask);
              await taskQueue.updateTask(pendingZoneTask.taskId, { status: 'completed' });
            } catch (taskError) {
              console.error(`[LLMAgent] Zone task failed:`, taskError);
              await taskQueue.updateTask(pendingZoneTask.taskId, { status: 'failed', error: String(taskError) });
            } finally {
              this.currentTaskId = null;
            }

            continue; // Process one task at a time
          }
        } catch (zoneError) {
          console.warn(`[LLMAgent] Zone task polling error:`, zoneError);
          // 问不动就歇一轮再问（不猜任务、不回落成别的真相源）
        }

        // 没有待办 Zone 任务 ⇒ 歇一轮再问（节流口径与拆除前的轮询节拍一致）
        await this.sleep(5000);

      } catch (error) {
        console.error('[LLMAgent] Error:', error);
        await this.sleep(5000);
      }
    }

    console.log(`[LLMAgent] ${this.agentConfig.name} stopped`);
  }

  private async executeWithBudget(prompt: string, taskId: string): Promise<string> {
    // Check budget before executing
    const preCheck = budgetController.evaluate(this.totalTokenUsage, 0);
    if (preCheck.action === 'stop') {
      console.warn(`[LLMAgent] Budget exceeded before task ${taskId}: ${preCheck.nudgeMessage}`);
      throw new Error(`Budget exceeded: ${preCheck.reason}. ${preCheck.nudgeMessage || ''}`);
    }

    const response = await this.adapter.openaiChatCompletion({
      model: 'openclaw',
      messages: [{ role: 'user', content: prompt }],
    });

    const usage = response.usage;
    if (usage) {
      this.totalTokenUsage = {
        totalTokens: this.totalTokenUsage.totalTokens + usage.total_tokens,
        promptTokens: this.totalTokenUsage.promptTokens + usage.prompt_tokens,
        completionTokens: this.totalTokenUsage.completionTokens + usage.completion_tokens,
      };
    }

    const content = response.choices[0]?.message?.content || '';
    console.log(`[LLMAgent] Response:`, content.substring(0, 200));

    // Check budget after execution
    const postCheck = budgetController.evaluate(this.totalTokenUsage, 0);
    if (postCheck.action === 'stop') {
      console.warn(`[LLMAgent] Budget exhausted after task ${taskId}: ${postCheck.nudgeMessage}`);
      throw new Error(`Budget exhausted: ${postCheck.reason}. ${postCheck.nudgeMessage || ''}`);
    }

    return content;
  }

  /**
   * Process a task delegated via ZoneCoordinator / TaskQueueService
   */
  private async processZoneTask(task: { taskId: string; zoneId: string; name: string; description?: string; type?: string }): Promise<void> {
    const soul = this.agentConfig.soul?.identity || 'You are a helpful assistant.';
    const taskDescription = task.description || task.name;
    const prompt = `${soul}\n\nZone Task: ${task.name}\n\nDescription: ${taskDescription}\n\nZone: ${task.zoneId}\nProject: ${this.effectiveInstancePath}\n\nPlease complete this task and report the results.`;

    const content = await this.executeWithBudget(prompt, task.taskId);

    // Notify ZoneCoordinator via the agentTask API
    try {
      const apiPort = process.env.STRATIX_API_PORT || '7524';
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      await fetch(`http://127.0.0.1:${apiPort}/api/agent/${this.agentConfig.agentId}/tasks/${task.taskId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ result: { output: content } }),
        signal: controller.signal
      });
      clearTimeout(timeout);
    } catch (notifyError) {
      console.warn(`[LLMAgent] Failed to notify task completion:`, notifyError);
    }
  }

  async stop(): Promise<void> {
    this.shouldStop = true;
    await this.adapter.disconnect();
  }
  
  async pause(): Promise<void> {
    this.isPaused = true;
  }
  
  async resume(): Promise<void> {
    this.isPaused = false;
  }
  
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}