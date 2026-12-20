import { budgetController } from '@stratix-core/budget/BudgetController';
import type { TokenUsage } from '@stratix-core/budget/types';

import { StratixAgentConfig } from '../../../stratix-core';
import { createOpenClawAdapter, OpenClawAdapterInterface } from '../../../stratix-openclaw-adapter';

import { AgentInterface, AgentState, ProjectChannelMessage } from './types';

/**
 * 文件职责：**OpenClaw 后端 agent 的生命周期体**（连接 / 状态 / channel @提及应答）。
 *
 * ============ LRA 任务源已拆除（@since mission_90 / task_1797723473637_3）============
 *   本类此前**唯一**的任务源是旧 LRA（axios '/api/lra'，后端进程里恒抛
 *   「Invalid URL」⇒ 死的）。它连同认领 / 心跳 / 状态回写 / publish 一并拆除；
 *   活职责（adapter 连接与断开、状态上报、channel @提及应答、预算守门）逐字保留。
 */
export class OpenClawAgent implements AgentInterface {
  private agentConfig: StratixAgentConfig;
  private instancePath: string;
  private zoneId: string;
  private adapter: OpenClawAdapterInterface;
  private _workDirOverride: string | undefined;

  private shouldStop = false;
  private isPaused = false;
  private startedAt?: Date;
  private totalTokenUsage: TokenUsage = { totalTokens: 0, promptTokens: 0, completionTokens: 0 };

  constructor(
    agentConfig: StratixAgentConfig,
    instancePath: string,
    zoneId: string
  ) {
    this.agentConfig = agentConfig;
    this.instancePath = instancePath;
    this.zoneId = zoneId;

    if (!agentConfig.openClawConfig) {
      throw new Error('OpenClaw configuration is required');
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
    return this._workDirOverride ?? this.instancePath;
  }

  getState(): AgentState {
    return {
      agentId: this.agentConfig.agentId,
      name: this.agentConfig.name,
      zoneId: this.zoneId,
      status: this.shouldStop ? 'stopping' : (this.isPaused ? 'paused' : 'working'),
      startedAt: this.startedAt
    };
  }

  async start(): Promise<void> {
    console.log(`[OpenClawAgent] ${this.agentConfig.name} starting`);

    await this.adapter.connect();
    console.log('[OpenClawAgent] Connected to OpenClaw');

    this.startedAt = new Date();

    // 订阅 channel 提及消息

    // LRA 任务源已拆（mission_90）⇒ 本类不再有轮询任务源，只守生命周期。
    //   活职责（连接 / 应答 @提及 / 断开）不变；没有任务源就不假装有。
    while (!this.shouldStop) {
      try {
        while (this.isPaused && !this.shouldStop) {
          await this.sleep(1000);
        }

        if (this.shouldStop) break;

        await this.sleep(5000);
      } catch (error) {
        console.error('[OpenClawAgent] Error in work loop:', error);
        await this.sleep(5000);
      }
    }

    console.log(`[OpenClawAgent] ${this.agentConfig.name} stopped`);
  }

  private async executeWithBudget(prompt: string, taskId: string): Promise<string> {
    // Check budget before executing
    const preCheck = budgetController.evaluate(this.totalTokenUsage, 0);
    if (preCheck.action === 'stop') {
      console.warn(`[OpenClawAgent] Budget exceeded before task ${taskId}: ${preCheck.nudgeMessage}`);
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
    console.log(`[OpenClawAgent] Task response:`, content.substring(0, 200));

    // Check budget after execution
    const postCheck = budgetController.evaluate(this.totalTokenUsage, 0);
    if (postCheck.action === 'stop') {
      console.warn(`[OpenClawAgent] Budget exhausted after task ${taskId}: ${postCheck.nudgeMessage}`);
      throw new Error(`Budget exhausted: ${postCheck.reason}. ${postCheck.nudgeMessage || ''}`);
    }

    return content;
  }
  
  async stop(): Promise<void> {
    console.log(`[OpenClawAgent] ${this.agentConfig.name} stopping`);
    this.shouldStop = true;

    // 取消订阅提及消息

    await this.adapter.disconnect();
  }
  
  async pause(): Promise<void> {
    console.log(`[OpenClawAgent] ${this.agentConfig.name} pausing`);
    this.isPaused = true;
  }
  
  async resume(): Promise<void> {
    console.log(`[OpenClawAgent] ${this.agentConfig.name} resuming`);
    this.isPaused = false;
  }

  /**
   * 处理 channel 消息（当 agent 被@提及时调用）
   */
  async handleMessage(message: ProjectChannelMessage): Promise<void> {
    console.log(`[OpenClawAgent] ${this.agentConfig.name} handling message:`, message.content.slice(0, 100));

    // 构建 prompt
    const prompt = `You are ${this.agentConfig.name}. A user mentioned you in a chat message.

User message: ${message.content}

Please respond to the user's message. Keep your response concise and helpful.`;

    try {
      const content = await this.executeWithBudget(prompt, 'mention-response');
      await this.sendMessageToChannel(message.channelId, content || 'I received your message.');
    } catch (error) {
      console.error(`[OpenClawAgent] ${this.agentConfig.name} failed to handle message:`, error);
      if (error instanceof Error && error.message.includes('Budget')) {
        await this.sendMessageToChannel(message.channelId, 'I apologize, but I have reached my operational budget limit for this session.').catch(() => {});
      }
    }
  }

  /**
   * 发送消息到 channel
   */
  private async sendMessageToChannel(channelId: string, content: string): Promise<void> {
    try {
      const apiPort = process.env.STRATIX_API_PORT || '7524';
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const response = await fetch(`http://127.0.0.1:${apiPort}/api/projects/${this.zoneId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId,
          sender: {
            id: this.agentConfig.agentId,
            type: 'agent' as const,
            name: this.agentConfig.name,
            role: this.agentConfig.soul?.identity || 'Agent'
          },
          content: content.trim(),
          source: 'local'
        }),
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (!response.ok) {
        console.error(`[OpenClawAgent] Failed to send message to channel: ${response.status}`);
      } else {
        console.log(`[OpenClawAgent] ${this.agentConfig.name} sent message to channel ${channelId}`);
      }
    } catch (error) {
      console.error(`[OpenClawAgent] ${this.agentConfig.name} failed to send message:`, error);
    }
  }
  
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

export default OpenClawAgent;
