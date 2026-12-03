import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type { CharacterView, ProjectInstanceView } from '../../core/types';
import {
  createAtlasCollaborationService,
  type AtlasCollaborationService,
} from '../services/atlas-collaboration-service';
import { createMemoryAtlasCrossProjectMessageStore } from '../services/atlas-xproject-message-store';
import { createInMemoryInstanceRegistry } from '../services/persistence/instance-loader';
import {
  readNodeAtlasProjectContract,
  verifyAtlasProjectContract,
} from '../services/persistence/atlas-project-contract-node';

const SOURCE_CONTEXT_SECRET = 'SOURCE_FULL_CONTEXT_MUST_NOT_LEAK';

interface Harness {
  readonly dir: string;
  readonly store: CoreStore;
  readonly tasks: TaskManager;
  readonly service: AtlasCollaborationService;
}

function instance(id: string, root: string): ProjectInstanceView {
  return {
    instanceId: `wsp_${id}`,
    projectId: `spx_${id}`,
    path: root,
    title: id,
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
  };
}

function character(id: string, instanceId: string): CharacterView {
  return {
    id,
    name: id,
    persona: instanceId === 'wsp_alpha' ? SOURCE_CONTEXT_SECRET : '',
    level: 1,
    experience: 0,
    agentKind: 'claude-code',
    instanceId,
  };
}

function harness(): Harness {
  resetBus();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-collaboration-'));
  const alpha = instance('alpha', path.join(dir, 'alpha'));
  const beta = instance('beta', path.join(dir, 'beta'));
  fs.mkdirSync(path.join(alpha.path, '.stratix', 'contracts'), { recursive: true });
  fs.mkdirSync(beta.path, { recursive: true });
  fs.writeFileSync(
    path.join(alpha.path, '.stratix', 'contracts', 'payment.ts'),
    'export interface Payment { readonly id: string; readonly amount: number; }\n',
  );
  const instances = [alpha, beta];
  const characters = [character('agent-alpha', alpha.instanceId), character('agent-beta', beta.instanceId)];
  const store = createStore({ characters, tasks: [], projectInstances: instances });
  let clock = 1_700_000_000_000;
  const tasks = createTaskManager({ store, now: () => ++clock });
  const registry = createInMemoryInstanceRegistry(instances);
  const service = createAtlasCollaborationService({
    registry,
    tasks,
    listCharacters: (instanceId) => characters.filter((item) => item.instanceId === instanceId),
    readContract: (sourceInstanceId, contractPath) => {
      const source = registry.get(sourceInstanceId);
      if (!source) throw new Error('来源项目不存在');
      return readNodeAtlasProjectContract(source, contractPath);
    },
    verifyContract: verifyAtlasProjectContract,
    mailbox: createMemoryAtlasCrossProjectMessageStore(),
    now: () => ++clock,
  });
  return { dir, store, tasks, service };
}

function cleanup(h: Harness): void {
  fs.rmSync(h.dir, { recursive: true, force: true });
  resetBus();
}

describe('Atlas 跨项目契约与消息（task_175）', () => {
  it('契约只读快照带真实 sha256；注入后可独立验篡改且不带来源完整上下文', () => {
    const h = harness();
    try {
      // 来源项目自己的任务只属于来源进程，不应被契约通道读取或复制。
      h.tasks.assignTask({ characterId: 'agent-alpha', prompt: SOURCE_CONTEXT_SECRET });
      const result = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha',
        targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta',
        contractPath: 'payment.ts',
        prompt: '请按这份接口形状实现 Beta 的调用方',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const expectedSha = createHash('sha256').update(result.contract.content, 'utf8').digest('hex');
      expect(result.contract).toMatchObject({
        sourceInstanceId: 'wsp_alpha', contractPath: 'payment.ts', readOnly: true, sha256: expectedSha,
      });
      expect(Object.isFrozen(result.contract)).toBe(true);
      expect(verifyAtlasProjectContract(result.contract)).toBe(true);
      expect(verifyAtlasProjectContract(result.contract, `${result.contract.content}\n// tampered`)).toBe(false);
      expect(result.task.instanceId).toBe('wsp_beta');
      expect(result.task.prompt).toContain('readOnly: true');
      expect(result.task.prompt).toContain(`sha256: ${expectedSha}`);
      expect(result.task.prompt).toContain('export interface Payment');
      expect(result.task.prompt).not.toContain(SOURCE_CONTEXT_SECRET);
    } finally {
      cleanup(h);
    }
  });

  it('拒绝路径逃逸和跨项目错投，不创建任务', () => {
    const h = harness();
    try {
      const escaped = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta', targetCharacterId: 'agent-beta',
        contractPath: '../project.json', prompt: '读取契约',
      });
      expect(escaped).toMatchObject({ ok: false, code: 'invalid-input' });
      const wrongAgent = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta', targetCharacterId: 'agent-alpha',
        contractPath: 'payment.ts', prompt: '读取契约',
      });
      expect(wrongAgent).toMatchObject({ ok: false, code: 'forbidden' });
      expect(h.store.getState().tasks).toEqual([]);
    } finally {
      cleanup(h);
    }
  });

  it('xproject 消息按目标检索；只把结构化信封投进接收方任务并留下投递回执', () => {
    const h = harness();
    try {
      h.tasks.assignTask({ characterId: 'agent-alpha', prompt: SOURCE_CONTEXT_SECRET });
      const sent = h.service.sendMessage({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        subject: '支付字段联调', body: 'payment.id 将改为字符串，请更新调用方。',
        artifactPath: '.stratix/artifacts/payment-diff.patch',
      });
      const reverse = h.service.sendMessage({
        sourceInstanceId: 'wsp_beta', targetInstanceId: 'wsp_alpha',
        subject: '反向消息', body: '这封不应出现在 Beta 信箱。',
      });
      expect(sent.ok && reverse.ok).toBe(true);
      if (!sent.ok) return;
      expect(sent.message).toMatchObject({
        kind: 'xproject', sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        deliveredAt: null, deliveredTaskId: null,
      });
      expect(h.service.listMessages('wsp_beta').map((message) => message.id)).toEqual([sent.message.id]);

      const delivered = h.service.deliverMessage({
        messageId: sent.message.id, targetCharacterId: 'agent-beta', prompt: '请评估改动并回复联调结论',
      });
      expect(delivered.ok).toBe(true);
      if (!delivered.ok) return;
      expect(delivered.task.instanceId).toBe('wsp_beta');
      expect(delivered.task.prompt).toContain('kind: xproject');
      expect(delivered.task.prompt).toContain('subject: 支付字段联调');
      expect(delivered.task.prompt).toContain('artifactPath: .stratix/artifacts/payment-diff.patch');
      expect(delivered.task.prompt).toContain('payment.id 将改为字符串');
      expect(delivered.task.prompt).not.toContain(SOURCE_CONTEXT_SECRET);
      expect(delivered.task.prompt).not.toContain('反向消息');
      expect(delivered.message).toMatchObject({
        deliveredTaskId: delivered.task.id, deliveredAt: expect.any(Number),
      });
      expect(h.service.getMessage(sent.message.id)?.deliveredTaskId).toBe(delivered.task.id);
      expect(h.service.deliverMessage({ messageId: sent.message.id, targetCharacterId: 'agent-beta' }))
        .toMatchObject({ ok: false, code: 'already-delivered' });
    } finally {
      cleanup(h);
    }
  });
});
