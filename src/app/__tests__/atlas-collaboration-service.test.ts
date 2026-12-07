import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { renderAtlasContractInjection } from '../../core/project/atlas-collaboration';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import {
  MAX_TASK_PROMPT_LEN,
  type CharacterTask,
  type CharacterView,
  type ProjectInstanceView,
} from '../../core/types';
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

// ---------------------------------------------------------------------------
// task_276：Atlas 协作派单的长度闸门改按**码点**判（与 core / MCP 同一把尺子）
// ---------------------------------------------------------------------------

interface StubHarness extends Harness {
  /** 服务层每派一单都会调它 —— 用它断言「派了 / 没派」。 */
  readonly assignTask: jest.Mock;
}

/** 码点长度（与 core 的尺子一致）。 */
function codePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * 桩化任务管理器：只观察「服务层有没有真的派单」，把 core 自己的守门（长度 / 名额 / 档案）
 * 摘到断言之外 —— 本组用例要测的是**服务层那道长度闸门**的口径，不是 core 的守门。
 */
function stubHarness(): StubHarness {
  resetBus();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-collaboration-stub-'));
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
  const registry = createInMemoryInstanceRegistry(instances);
  const assignTask = jest.fn((input: { characterId: string; prompt: string }): CharacterTask => ({
    id: `task_stub_${assignTask.mock.calls.length}`,
    characterId: input.characterId,
    prompt: input.prompt,
    status: 'queued',
    createdAt: ++clock,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: 'wsp_beta',
  }));
  const service = createAtlasCollaborationService({
    registry,
    tasks: { assignTask } as unknown as TaskManager,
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
  return { dir, store, tasks: { assignTask } as unknown as TaskManager, service, assignTask };
}

describe('Atlas 协作派单长度按码点判（task_276）', () => {
  it('含星平面字符的指令按码点判：19999 个 emoji 放行、20001 个 emoji 拒（不再按 UTF-16 单元误拒）', () => {
    const h = stubHarness();
    try {
      // 19999 码点 / 39998 UTF-16 单元 —— 旧口径（按单元）会把它拒掉。
      const ok = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: '😀'.repeat(19999),
      });
      expect(ok.ok).toBe(true);
      expect(h.assignTask).toHaveBeenCalledTimes(1);

      const tooLong = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: '😀'.repeat(20001),
      });
      expect(tooLong.ok).toBe(false);
      if (tooLong.ok) throw new Error('超长指令应当被拒');
      expect(tooLong.code).toBe('invalid-input');
      expect(tooLong.error).toContain('码点');
      expect(h.assignTask).toHaveBeenCalledTimes(1);
    } finally {
      cleanup(h);
    }
  });

  it('BMP 边界不变：20000 个字符放行、20001 个字符拒', () => {
    const h = stubHarness();
    try {
      const ok = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: 'a'.repeat(MAX_TASK_PROMPT_LEN),
      });
      expect(ok.ok).toBe(true);
      expect(h.assignTask).toHaveBeenCalledTimes(1);

      const tooLong = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: 'a'.repeat(MAX_TASK_PROMPT_LEN + 1),
      });
      expect(tooLong.ok).toBe(false);
      if (tooLong.ok) throw new Error('超长指令应当被拒');
      expect(tooLong.code).toBe('invalid-input');
      expect(tooLong.error).toContain('码点');
      expect(h.assignTask).toHaveBeenCalledTimes(1);
    } finally {
      cleanup(h);
    }
  });

  it('真实派单路径：合计恰好 20000 码点的星平面指令放行（旧 UTF-16 口径下这批输入会被误拒）', () => {
    const h = harness();
    try {
      // 信封（契约快照 + 固定抬头）是本服务加的固定开销；指令 + 信封 = 20000 码点时
      // core 的守门放行 ⇒ 同一个上限在两条入口上同尺（此前这里按 UTF-16 单元判，
      // 这批输入会被误拒 —— 19999 个 emoji 在 core 放行、在协作派单这里被拒）。
      const alpha = instance('alpha', path.join(h.dir, 'alpha'));
      const contract = readNodeAtlasProjectContract(alpha, 'payment.ts');
      const overhead = codePoints(renderAtlasContractInjection(contract, ''));
      const ok = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: '😀'.repeat(MAX_TASK_PROMPT_LEN - overhead),
      });
      expect(ok.ok).toBe(true);
      if (!ok.ok) throw new Error('合计 20000 码点的指令应当放行');
      expect(codePoints(ok.task.prompt)).toBe(MAX_TASK_PROMPT_LEN);

      const tooLong = h.service.injectContract({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        targetCharacterId: 'agent-beta', contractPath: 'payment.ts',
        prompt: '😀'.repeat(MAX_TASK_PROMPT_LEN - overhead + 1),
      });
      expect(tooLong.ok).toBe(false);
      if (tooLong.ok) throw new Error('合计超上限的指令应当被拒');
      expect(tooLong.code).toBe('invalid-input');
      expect(tooLong.error).toContain('码点');
    } finally {
      cleanup(h);
    }
  });
});
