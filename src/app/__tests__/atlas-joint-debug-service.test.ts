import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type {
  CharacterTask,
  CharacterView,
  ProjectInstanceView,
} from '../../core/types';
import { createAtlasCollaborationService } from '../services/atlas-collaboration-service';
import {
  createAtlasJointDebugService,
  type AtlasJointDebugService,
  type AtlasJointDebugStartInput,
  type AtlasJointDebugStore,
  type AtlasJointDebugVerificationRecord,
  type AtlasJointDebugVerifierInput,
} from '../services/atlas-joint-debug-service';
import { createNodeAtlasJointDebugVerifier } from '../services/atlas-joint-debug-verifier-node';
import type {
  IntegrationPipelineInput,
  IntegrationPipelineReport,
} from '../services/integration-pipeline';
import { createNodeAtlasJointDebugStore } from '../services/persistence/atlas-joint-debug-store-node';
import {
  readNodeAtlasProjectContract,
  verifyAtlasProjectContract,
} from '../services/persistence/atlas-project-contract-node';
import { createInMemoryInstanceRegistry } from '../services/persistence/instance-loader';
import { createMemoryAtlasCrossProjectMessageStore } from '../services/atlas-xproject-message-store';

const SOURCE_CONTEXT_SECRET = 'SOURCE_FULL_CONTEXT_MUST_NOT_CROSS_PROJECT';
const CONTRACT_TEXT = 'export interface Payment { readonly id: string; }\n';

function instance(id: string, root: string): ProjectInstanceView {
  return {
    instanceId: `wsp_${id}`,
    projectId: `spx_${id}`,
    path: root,
    title: id.toUpperCase(),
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

function report(input: IntegrationPipelineInput, status: IntegrationPipelineReport['status']): IntegrationPipelineReport {
  const failed = status === 'test_failed';
  return {
    version: 1,
    integrationId: input.integrationId,
    status,
    startedAt: '2026-12-04T00:00:00.000Z',
    endedAt: '2026-12-04T00:00:01.000Z',
    sourceRoot: input.sourceCwd,
    sourceBefore: { head: 'a'.repeat(40), status: '' },
    sourceAfter: { head: 'a'.repeat(40), status: '' },
    sourceUnchanged: true,
    baseRef: input.baseRef ?? 'HEAD',
    baseCommit: 'a'.repeat(40),
    integrationBranch: input.integrationBranch ?? `stratix/integration/${input.integrationId}`,
    headCommit: 'b'.repeat(40),
    worktree: path.join(input.dataDir, 'integration-worktrees', input.integrationId, 'worktree'),
    merges: input.branches.map((branch) => ({
      branch,
      sourceCommit: 'c'.repeat(40),
      headBefore: 'a'.repeat(40),
      headAfter: 'b'.repeat(40),
      status: 'merged',
      output: `merged ${branch}`,
    })),
    tests: input.testCommands.map((command) => ({
      command,
      status: failed ? 'failed' : 'passed',
      exitCode: failed ? 9 : 0,
      timedOut: false,
      durationMs: 12,
      stdout: failed ? 'FULL_FAILURE_STDOUT: payment.id expected string, received number' : 'cross-project smoke passed',
      stderr: failed ? 'FULL_FAILURE_STDERR: Beta page still sends numeric id' : '',
    })),
    errors: failed ? ['集成测试失败（exit=9）'] : [],
    remainingRisks: failed ? ['不得合入目标分支'] : [],
    reportJsonPath: path.join(input.dataDir, 'integration-reports', input.integrationId, 'report.json'),
    reportMarkdownPath: path.join(input.dataDir, 'integration-reports', input.integrationId, 'report.md'),
  };
}

interface Harness {
  readonly dir: string;
  readonly store: CoreStore;
  readonly tasks: TaskManager;
  readonly service: AtlasJointDebugService;
  readonly states: AtlasJointDebugStore;
  readonly verifierRun: jest.MockedFunction<(
    input: AtlasJointDebugVerifierInput,
  ) => Promise<readonly AtlasJointDebugVerificationRecord[]>>;
  readonly pipelineRun: jest.MockedFunction<(
    input: IntegrationPipelineInput,
  ) => Promise<IntegrationPipelineReport>>;
  readonly input: AtlasJointDebugStartInput;
}

function harness(): Harness {
  resetBus();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-joint-debug-'));
  const alpha = instance('alpha', path.join(dir, 'alpha'));
  const beta = instance('beta', path.join(dir, 'beta'));
  fs.mkdirSync(path.join(alpha.path, '.stratix', 'contracts'), { recursive: true });
  fs.mkdirSync(beta.path, { recursive: true });
  const instances = [alpha, beta];
  const characters = [character('agent-alpha', alpha.instanceId), character('agent-beta', beta.instanceId)];
  const store = createStore({ characters, tasks: [], projectInstances: instances });
  let clock = 1_700_000_000_000;
  const tasks = createTaskManager({ store, now: () => ++clock });
  const registry = createInMemoryInstanceRegistry(instances);
  const collaboration = createAtlasCollaborationService({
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
  const verifierRun = jest.fn(async (
    input: AtlasJointDebugVerifierInput,
  ): Promise<readonly AtlasJointDebugVerificationRecord[]> => input.commands.map((command) => ({
    command,
    status: 'passed',
    exitCode: 0,
    timedOut: false,
    durationMs: 1,
    stdout: `PASS ${command}`,
    stderr: '',
  })));
  const pipelineRun = jest.fn(async (
    input: IntegrationPipelineInput,
  ): Promise<IntegrationPipelineReport> => report(input, 'succeeded'));
  const states = createNodeAtlasJointDebugStore(path.join(dir, 'orchestration-store'));
  const service = createAtlasJointDebugService({
    registry,
    tasks,
    getTask: (taskId) => store.getState().tasks?.find((task) => task.id === taskId) ?? null,
    listCharacters: (instanceId) => characters.filter((item) => item.instanceId === instanceId),
    collaboration,
    verifier: { run: verifierRun },
    integrationPipeline: { run: pipelineRun },
    store: states,
    now: () => ++clock,
  });
  const input: AtlasJointDebugStartInput = {
    title: '支付接口与页面联调',
    producer: {
      instanceId: 'wsp_alpha',
      characterId: 'agent-alpha',
      prompt: `修改 Alpha 支付接口。${SOURCE_CONTEXT_SECRET}`,
      contractPath: 'payment.ts',
      changeSummary: 'payment.id 从 number 改为 string；金额字段不变。',
      verificationCommands: ['alpha typecheck', 'alpha contract test'],
    },
    consumer: {
      instanceId: 'wsp_beta',
      characterId: 'agent-beta',
      prompt: '按契约更新 Beta 支付页面并自测。',
      verificationCommands: ['beta page test'],
    },
    integration: {
      sourceCwd: alpha.path,
      dataDir: path.join(dir, 'integration-data'),
      baseRef: 'main',
      branches: [
        { name: 'task/alpha', repairInstanceId: 'wsp_alpha' },
        { name: 'task/beta', repairInstanceId: 'wsp_beta' },
      ],
      testCommands: [{ command: 'cross-project smoke', repairInstanceId: 'wsp_beta' }],
      fallbackRepairInstanceId: 'wsp_alpha',
    },
  };
  return { dir, store, tasks, service, states, verifierRun, pipelineRun, input };
}

function cleanup(h: Harness): void {
  fs.rmSync(h.dir, { recursive: true, force: true });
  resetBus();
}

function task(h: Harness, taskId: string | null): CharacterTask {
  const found = h.store.getState().tasks?.find((item) => item.id === taskId);
  if (!found) throw new Error(`任务不存在：${taskId}`);
  return found;
}

function complete(h: Harness, taskId: string, output: string): void {
  h.tasks.startTask(taskId);
  h.tasks.completeTask(taskId, output);
}

function writeContract(h: Harness): void {
  fs.writeFileSync(path.join(h.dir, 'alpha', '.stratix', 'contracts', 'payment.ts'), CONTRACT_TEXT);
}

describe('Atlas 跨项目联调三段式编排（task_176）', () => {
  it('产出验证→契约消费与自测→独立集成严格按序，地图与落盘状态可审计', async () => {
    const h = harness();
    try {
      const started = await h.service.start(h.input);
      expect(started.stages.map((stage) => stage.status)).toEqual(['queued', 'blocked', 'blocked']);
      expect(h.store.getState().tasks).toHaveLength(1);
      expect(h.pipelineRun).not.toHaveBeenCalled();
      expect(h.service.list()[0]).toMatchObject({
        orchestrationId: started.orchestrationId,
        currentStage: 'produce',
        stages: [
          { kind: 'produce', projectName: 'ALPHA', instanceId: 'wsp_alpha' },
          { kind: 'consume', projectName: 'BETA', instanceId: 'wsp_beta' },
          { kind: 'integrate', projectName: '独立集成工作区', instanceId: null },
        ],
      });

      await h.service.advance(started.orchestrationId);
      expect(h.store.getState().tasks).toHaveLength(1);
      writeContract(h);
      const producerTask = task(h, started.stages[0].taskId);
      complete(h, producerTask.id, `来源完整输出不得转发：${SOURCE_CONTEXT_SECRET}`);
      const consuming = await h.service.advance(started.orchestrationId);
      expect(consuming?.stages.map((stage) => stage.status)).toEqual(['completed', 'queued', 'blocked']);
      expect(h.store.getState().tasks).toHaveLength(2);
      expect(h.pipelineRun).not.toHaveBeenCalled();
      const consumerTask = task(h, consuming?.stages[1].taskId ?? null);
      expect(consumerTask.instanceId).toBe('wsp_beta');
      expect(consumerTask.prompt).toContain(CONTRACT_TEXT);
      expect(consumerTask.prompt).toContain(h.input.producer.changeSummary);
      expect(consumerTask.prompt).toContain('PASS exit=0 command=alpha typecheck');
      expect(consumerTask.prompt).not.toContain(SOURCE_CONTEXT_SECRET);
      expect(consumerTask.prompt).not.toContain('来源完整输出不得转发');

      complete(h, consumerTask.id, 'Beta 页面修改和自测完成');
      const integrated = await h.service.advance(started.orchestrationId);
      expect(integrated?.status).toBe('completed');
      expect(integrated?.stages.map((stage) => stage.status)).toEqual(['completed', 'completed', 'completed']);
      expect(h.pipelineRun).toHaveBeenCalledTimes(1);
      expect(h.pipelineRun.mock.calls[0]?.[0]).toMatchObject({
        integrationId: started.orchestrationId,
        branches: ['task/alpha', 'task/beta'],
        testCommands: ['cross-project smoke'],
      });
      expect(integrated?.stages[2].integrationReport?.worktree).toContain('integration-worktrees');

      const reloaded = h.states.get(started.orchestrationId);
      expect(reloaded?.status).toBe('completed');
      expect(reloaded?.transitions.map((entry) => entry.stage)).toEqual(expect.arrayContaining([
        'produce', 'consume', 'integrate',
      ]));
      expect(fs.existsSync(path.join(
        h.dir, 'orchestration-store', `${started.orchestrationId}.json`,
      ))).toBe(true);
      expect(h.service.list()[0]?.currentStage).toBe('integrate');
    } finally {
      cleanup(h);
    }
  });

  it('产出任务完成但验证失败：不创建消费任务，集成永不开始', async () => {
    const h = harness();
    try {
      h.verifierRun.mockResolvedValue([{
        command: 'alpha typecheck', status: 'failed', exitCode: 2, timedOut: false,
        durationMs: 1, stdout: '', stderr: 'Alpha contract type error',
      }]);
      const started = await h.service.start(h.input);
      writeContract(h);
      complete(h, started.stages[0].taskId!, 'Alpha 代码写完，但测试未通过');
      const failed = await h.service.advance(started.orchestrationId);
      expect(failed?.status).toBe('failed');
      expect(failed?.currentStageIndex).toBe(0);
      expect(failed?.stages.map((stage) => stage.status)).toEqual(['failed', 'blocked', 'blocked']);
      expect(failed?.stages[0].verification[0]?.stderr).toContain('Alpha contract type error');
      expect(h.store.getState().tasks).toHaveLength(1);
      expect(h.pipelineRun).not.toHaveBeenCalled();
    } finally {
      cleanup(h);
    }
  });

  it('消费任务完成但项目内自测失败：不进入集成段', async () => {
    const h = harness();
    try {
      const started = await h.service.start(h.input);
      writeContract(h);
      complete(h, started.stages[0].taskId!, 'Alpha done');
      const consuming = await h.service.advance(started.orchestrationId);
      h.verifierRun.mockImplementation(async (input) => input.commands.map((command) => ({
        command,
        status: command === 'beta page test' ? 'failed' : 'passed',
        exitCode: command === 'beta page test' ? 4 : 0,
        timedOut: false,
        durationMs: 1,
        stdout: '',
        stderr: command === 'beta page test' ? 'Beta page assertion failed' : '',
      })));
      complete(h, consuming?.stages[1].taskId!, 'Beta 代码写完');
      const failed = await h.service.advance(started.orchestrationId);
      expect(failed?.status).toBe('failed');
      expect(failed?.stages.map((stage) => stage.status)).toEqual(['completed', 'failed', 'blocked']);
      expect(failed?.stages[1].summary).toContain('beta page test');
      expect(h.pipelineRun).not.toHaveBeenCalled();
    } finally {
      cleanup(h);
    }
  });

  it('集成测试失败：完整原始现场落库，并按测试显式路由回消费项目返修', async () => {
    const h = harness();
    try {
      h.pipelineRun.mockImplementation(async (input) => report(input, 'test_failed'));
      const started = await h.service.start(h.input);
      writeContract(h);
      complete(h, started.stages[0].taskId!, SOURCE_CONTEXT_SECRET);
      const consuming = await h.service.advance(started.orchestrationId);
      complete(h, consuming?.stages[1].taskId!, 'Beta done');
      const failed = await h.service.advance(started.orchestrationId);

      expect(failed?.status).toBe('failed');
      expect(failed?.stages[2].status).toBe('failed');
      expect(failed?.stages[2].integrationReport?.tests[0]).toMatchObject({
        status: 'failed', exitCode: 9,
        stdout: 'FULL_FAILURE_STDOUT: payment.id expected string, received number',
        stderr: 'FULL_FAILURE_STDERR: Beta page still sends numeric id',
      });
      expect(failed?.stages[2].repair).toMatchObject({
        instanceId: 'wsp_beta', characterId: 'agent-beta', projectName: 'BETA',
      });
      const repairTask = task(h, failed?.stages[2].repair?.taskId ?? null);
      expect(repairTask.instanceId).toBe('wsp_beta');
      expect(repairTask.prompt).toContain('FULL_FAILURE_STDOUT');
      expect(repairTask.prompt).toContain('FULL_FAILURE_STDERR');
      expect(repairTask.prompt).toContain(failed?.stages[2].integrationReport?.reportJsonPath);
      expect(repairTask.prompt).toContain(failed?.stages[2].integrationReport?.worktree);
      expect(repairTask.prompt).not.toContain(SOURCE_CONTEXT_SECRET);
      expect(h.service.list()[0]?.stages[2]).toMatchObject({
        repairInstanceId: 'wsp_beta', status: 'failed',
      });
      const persisted = h.states.get(started.orchestrationId);
      expect(persisted?.stages[2].integrationReport?.tests[0]?.stderr).toBe(
        'FULL_FAILURE_STDERR: Beta page still sends numeric id',
      );
    } finally {
      cleanup(h);
    }
  });
});

describe('Node 联调验证器', () => {
  it('真实执行命令并保留退出码/stdout/stderr，失败后不执行后续命令', async () => {
    const h = harness();
    try {
      const verifier = createNodeAtlasJointDebugVerifier({ timeoutMs: 5_000 });
      const node = JSON.stringify(process.execPath);
      const records = await verifier.run({
        cwd: h.dir,
        commands: [
          `${node} -e ${JSON.stringify("console.log('producer checks passed')")}`,
          `${node} -e ${JSON.stringify("console.error('real verification boom');process.exit(7)")}`,
          `${node} -e ${JSON.stringify("throw new Error('不得执行')")}`,
        ],
      });
      expect(records).toHaveLength(2);
      expect(records[0]).toMatchObject({ status: 'passed', exitCode: 0 });
      expect(records[0]?.stdout).toContain('producer checks passed');
      expect(records[1]).toMatchObject({ status: 'failed', exitCode: 7 });
      expect(records[1]?.stderr).toContain('real verification boom');
    } finally {
      cleanup(h);
    }
  });
});
