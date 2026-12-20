// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import { allPresets, getPresetById } from './presets';
import type { WorkflowDefinition } from './types';

export interface StoredWorkflow {
  id: string;
  name: string;
  description?: string;
  definition: WorkflowDefinition;
  createdAt: number;
  updatedAt: number;
  isPreset?: boolean;
}

class WorkflowStore {
  private workflows: Map<string, StoredWorkflow> = new Map();
  private loaded: boolean = false;
  private loadingPromise: Promise<void> | null = null;

  async load(): Promise<void> {
    if (this.loaded) return;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = this.doLoad();
    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  private getElectronAPI() {
    const win = typeof window !== 'undefined' ? window : undefined;
    return (win as unknown as { electronAPI?: { workflow?: { list?: () => Promise<{ success: boolean; data?: StoredWorkflow[] }>; save?: (w: StoredWorkflow) => Promise<{ success: boolean; error?: string }>; delete?: (id: string) => Promise<{ success: boolean; error?: string }> } } })?.electronAPI;
  }

  private async doLoad(): Promise<void> {
    const electronAPI = this.getElectronAPI();
    if (electronAPI?.workflow?.list) {
      try {
        const result = await electronAPI.workflow.list();
        if (result.success && result.data) {
          for (const workflow of result.data) {
            this.workflows.set(workflow.id, workflow);
          }
        }
      } catch (error) {
        console.error('[WorkflowStore] Failed to load workflows:', error);
      }
    }

    for (const preset of allPresets) {
      if (!this.workflows.has(preset.id)) {
        this.workflows.set(preset.id, {
          id: preset.id,
          name: preset.name,
          description: preset.description,
          definition: preset.definition,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          isPreset: true,
        });
      }
    }

    this.loaded = true;
  }

  getAll(): StoredWorkflow[] {
    return Array.from(this.workflows.values());
  }

  get(id: string): StoredWorkflow | undefined {
    return this.workflows.get(id);
  }

  getUserWorkflows(): StoredWorkflow[] {
    return this.getAll().filter((w) => !w.isPreset);
  }

  getPresets(): StoredWorkflow[] {
    return this.getAll().filter((w) => w.isPreset);
  }

  async save(workflow: StoredWorkflow): Promise<{ success: boolean; error?: string }> {
    const existing = this.workflows.get(workflow.id);
    const toSave: StoredWorkflow = {
      ...workflow,
      updatedAt: Date.now(),
      createdAt: existing?.createdAt ?? Date.now(),
    };

    const electronAPI = this.getElectronAPI();
    if (electronAPI?.workflow?.save) {
      try {
        const result = await electronAPI.workflow.save(toSave);
        if (!result.success) {
          return { success: false, error: result.error };
        }
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }

    this.workflows.set(toSave.id, toSave);
    return { success: true };
  }

  async delete(id: string): Promise<{ success: boolean; error?: string }> {
    const workflow = this.workflows.get(id);
    if (workflow?.isPreset) {
      return { success: false, error: 'Cannot delete preset workflow' };
    }

    const electronAPI = this.getElectronAPI();
    if (electronAPI?.workflow?.delete) {
      try {
        const result = await electronAPI.workflow.delete(id);
        if (!result.success) {
          return { success: false, error: result.error };
        }
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }

    this.workflows.delete(id);
    return { success: true };
  }

  private generateSecureId(): string {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
      return globalThis.crypto.randomUUID();
    }
    // Fallback for environments without crypto.randomUUID
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  createFromPreset(presetId: string, newName?: string): StoredWorkflow {
    const preset = getPresetById(presetId);
    if (!preset) {
      throw new Error(`Preset not found: ${presetId}`);
    }

    const id = `workflow_${Date.now()}_${this.generateSecureId().slice(0, 9)}`;
    const workflow: StoredWorkflow = {
      id,
      name: newName ?? `${preset.name} (副本)`,
      description: preset.description,
      definition: JSON.parse(JSON.stringify(preset.definition)),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      isPreset: false,
    };

    return workflow;
  }
}

export const workflowStore = new WorkflowStore();
export { WorkflowStore };
