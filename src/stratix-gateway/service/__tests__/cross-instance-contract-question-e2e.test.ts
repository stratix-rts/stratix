/**
 * 文件职责：合同修订回路的**跨副本**端到端用例（@since task_1798733130055_10 ·
 *   SPEC R2 §5 / R3 §3「授权镜像写回 / G2 原命令 / contract-answer 回原 world」补口）。
 *
 * 事故背景（SPEC R2 §任务与事故）：
 *   `wsp_world task_1798690588748_82` 在 sandbox 默认 MCP 上补授权报 task_not_found ——
 *   旧 steer 只认 `host.getWorldState()` + `state.activeInstanceId`，跨副本那条任务它根本看不见；
 *   旧路子（world-sync project.enter）曾诱发 P0，PR#241/#242 已修快照、活任务与大厅读面，
 *   **禁止再切 UI 副本绕过**。
 *
 * 本文件钉的是**整条链在跨副本下走通**（R2 只钉到工具层三路；§5 那条链当时没有真用例）：
 *   ① worker 在 **world 工作区**落盘提问；
 *   ② 派单泵下一拍拾取 ⇒ **world 那条任务**（只在镜像里）挂上提问位；
 *   ③ sandbox 侧的 MCP steer **显式 instance_id = world** 补授权 ⇒
 *      合同写回 **world 那本副本**（镜像桶，不是 sandbox 的 live store）；
 *   ④ 授权审计落盘（path-authorizations.jsonl）+ **G2 原命令**在同一 worktree 复跑；
 *   ⑤ 派单泵下一拍把 granted 回执写回 **world 工作区**（contract-answer.json）——
 *      **不是** sandbox 的工作区。
 *
 * 输入：真的临时目录（工作区登记册 / 提问文件 / 回执 / 授权审计都真落盘）+ 真的 store +
 *   真的各副本镜像 + 真的派单泵 + 真的补授权服务 + 真的 MCP 工具。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock 扩域 —— 扩域那一段（合同 + 登记册 + 授权审计 + G2 复验）必须是真的；
 *   2. 切副本绕过 —— 全程不 project.enter（不切副本是本单的功能本身，不是测试手段的偏好）；
 *   3. 只测一段 —— §5 说的是「全链」，任何一段断掉，这条回路对跨副本 worker 就是死信。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { auditTaskWriteScope, type TaskDeliveryContract } from '@stratix-rts/task-engine';

import { createNodeTaskDeliveryReviewer } from '../../../app/services/task-delivery-node';

import { createDispatchPumpService } from '../../../app/services/dispatch-pump-service';
import {
  contractAnswerPath,
  contractQuestionPath,
} from '../../../app/services/dispatch-contract-question';
import {
  ensureInstanceMirror,
  publishInstanceEntities,
  readInstanceWorldState,
} from '../../../app/services/persistence/instance-loader-mirror';
import {
  readInstanceTaskRows,
  writeTaskRowInInstanceView,
} from '../../../app/services/task-service';
import { createCoreMcpHost } from '../../mcp/context';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { taskSteerTool } from '../../mcp/tools/task';
import { createStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type ProjectInstanceId,
} from '../../../core/types';

import { createTaskPathAuthorizationService } from '../task-path-authorization';

const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const WORLD: ProjectInstanceId = 'wsp_world';
const TASK_ID = 'task_cross_instance_e2e';
/** sandbox 那条任务（对照组：同链的**同副本**那一档 —— 回执该落它自己的工作区）。 */
const SANDBOX_TASK_ID = 'task_sandbox_e2e';
const DRIVER = 'external:mcp';
const WORLD_DRIVER = 'world-driver';
const SANDBOX_DRIVER = 'sandbox-driver';
const T0 = 1_765_500_000_000;

interface Rig {
  readonly dataDir: string;
  /** world 工作区（**原**工作区 —— 回执必须落在这儿）。 */
  readonly worldWorkspace: string;
  /** sandbox 工作区（界面当前站的那本副本的工作区 —— 回执**不该**落在这儿）。 */
  readonly sandboxWorkspace: string;
  readonly store: ReturnType<typeof createStore>;
  readonly pump: ReturnType<typeof createDispatchPumpService>;
  readonly host: Parameters<typeof taskSteerTool.handler>[1];
  readonly persisted: CharacterTask[];
}

function contract(allowedPaths: string[]): TaskDeliveryContract {
  return {
    allowedPaths,
    forbiddenPaths: [],
    verificationCommands: ['node -e "process.exit(0)"'],
  };
}

/**
 * 双副本现场（真 store + 真镜像）：
 *   - live store 装的是 **sandbox** 那本副本（界面当前站的这本）；
 *   - world 那条任务**只在 world 那本副本的镜像桶里**（live store 里没有它 —— 事故现场）。
 */
function makeRig(): Rig {
  const dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-cross-instance-e2e-'));
  const worldWorkspace = path.join(dataDir, 'task-workspaces', TASK_ID, 'worktree');
  const sandboxWorkspace = path.join(dataDir, 'task-workspaces', `${TASK_ID}-sandbox`, 'worktree');
  fs.mkdirSync(worldWorkspace, { recursive: true });
  fs.mkdirSync(sandboxWorkspace, { recursive: true });

  const delivery = contract(['src/a']);
  const worldTask: CharacterTask = {
    id: TASK_ID,
    characterId: 'ch_kimi',
    prompt: '# 实现 HUD\n\n合同只列了 src/a，但 HUD 落点在 src/hud。',
    status: 'running',
    createdAt: T0,
    startedAt: T0,
    endedAt: null,
    output: '',
    source: 'push',
    instanceId: WORLD,
    pipeline: { stage: 'implementing', attempts: 1 },
    workspace: { baseRef: 'origin/master', branch: `stratix/${TASK_ID}`, delivery },
  };
  // 对照组：sandbox 那条任务（**在** live store 里 —— 界面当前站的这本副本）。
  const sandboxTask: CharacterTask = {
    id: SANDBOX_TASK_ID,
    characterId: 'ch_kimi',
    prompt: '# 实现 HUD（沙盒那条）\n\n合同只列了 src/a，但 HUD 落点在 src/hud。',
    status: 'running',
    createdAt: T0,
    startedAt: T0,
    endedAt: null,
    output: '',
    source: 'push',
    instanceId: SANDBOX,
    pipeline: { stage: 'implementing', attempts: 1 },
    workspace: {
      baseRef: 'origin/master',
      branch: `stratix/${SANDBOX_TASK_ID}`,
      delivery: contract(['src/a']),
    },
  };

  // live store 装的是 sandbox 那本副本（**没有** world 那条任务）。
  const store = createStore({ tasks: [sandboxTask], activeInstanceId: SANDBOX });
  // 各副本镜像（组合根开机即装）—— world 那条任务只在这里。
  ensureInstanceMirror(store);
  publishInstanceEntities(store, WORLD, {
    missions: [],
    tasks: [worldTask],
    sessions: [],
    characters: [],
    units: [],
  });

  // 工作区登记册（派单泵按它找提问文件；补授权服务按它改合同）。
  // 注意：两条登记各自指向**各自的工作区** —— 回执要落回**那条任务原本的工作区**
  //   （world 那条 ⇒ world 工作区；sandbox 那条 ⇒ sandbox 工作区）。
  //   两条都在册 ⇒ 「回原 world」才有对照（不是「只有一个可能的目标」）。
  const registryDirectory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(registryDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(registryDirectory, 'registry.json'),
    `${JSON.stringify({
      version: 1,
      tasks: [{
        taskId: TASK_ID,
        sourceRoot: worldWorkspace,
        directory: worldWorkspace,
        branch: `stratix/${TASK_ID}`,
        baseRef: 'origin/master',
        baseCommit: 'abc123',
        retainRequested: true,
        state: 'active',
        createdAt: '2026-12-31T00:00:00.000Z',
        delivery,
      }, {
        taskId: SANDBOX_TASK_ID,
        sourceRoot: sandboxWorkspace,
        directory: sandboxWorkspace,
        branch: `stratix/${SANDBOX_TASK_ID}`,
        baseRef: 'origin/master',
        baseCommit: 'abc123',
        retainRequested: true,
        state: 'active',
        createdAt: '2026-12-31T00:00:00.000Z',
        delivery: contract(['src/a']),
      }],
    }, null, 2)}\n`,
    'utf8',
  );

  const persisted: CharacterTask[] = [];
  const authorization = createTaskPathAuthorizationService({
    dataDir,
    store,
    persistTask: (snapshot) => persisted.push(snapshot),
    now: () => T0,
  });

  const pump = createDispatchPumpService({
    dataDir,
    holderId: 'pump-cross-instance-e2e',
    now: () => T0,
    logger: () => {},
    warn: () => {},
    env: { STRATIX_DISPATCH_WAKE: '0' },
    ports: {
      getState: () => store.getState(),
      issueWakeTicket: () => {
        throw new Error('夹具前置不成立：本用例不该签票');
      },
      readPolicy: () => ({ pools: {}, priority: { default: [], byKind: {} } }) as never,
      readRegistry: () => [],
    },
    // 跨副本读口 / 写口（与组合根 boot.ts 同一份接线口径）。
    readInstanceTasks: () => readInstanceTaskRows(store),
    writeInstanceTaskPipeline: (taskId, pipeline) => {
      writeTaskRowInInstanceView(store, taskId, (task) => ({ ...task, pipeline }));
    },
  });

  // 驱动按**任务归属副本**鉴权（world 那本副本的活跃 driver 是它自己）。
  const drivers = createTaskDriverService();
  drivers.claim(WORLD, WORLD_DRIVER);
  drivers.claim(SANDBOX, SANDBOX_DRIVER);

  const host = {
    ...createCoreMcpHost({ store, drivers }),
    authorizeTaskPaths: (input: Parameters<typeof authorization.authorize>[0]) =>
      authorization.authorize(input),
  };

  return {
    dataDir,
    worldWorkspace,
    sandboxWorkspace,
    store,
    pump,
    host,
    persisted,
  };
}

function writeQuestion(workspace: string, taskId: string): void {
  const target = contractQuestionPath(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    JSON.stringify({
      task_id: taskId,
      question: '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？',
      blocking: true,
      assumption: '若不扩域就只改 src/a',
      requested_paths: ['src/hud'],
    }),
    'utf8',
  );
}

/** world 那条任务在镜像桶里的当前行（live store 里没有它）。 */
function worldRow(rig: Rig): CharacterTask | undefined {
  return readInstanceWorldState(rig.store, WORLD).tasks?.find((item) => item.id === TASK_ID);
}

describe('合同修订回路（跨副本：world 工作区提问 → sandbox steer(instance=world) → 回执回原 world）', () => {
  let rig: Rig;

  beforeEach(() => {
    rig = makeRig();
  });

  afterEach(() => {
    fs.rmSync(rig.dataDir, { recursive: true, force: true });
  });

  it('全链走通：world 那条任务（只在镜像里）挂上提问位 → 扩域写回 world → G2 复验 → 回执落 world 工作区', async () => {
    // 前置事实：world 那条任务**不在** live store 里（只在 world 那本副本的镜像桶）。
    expect(rig.store.getState().tasks?.map((item) => item.id)).not.toContain(TASK_ID);
    expect(worldRow(rig)?.id).toBe(TASK_ID);

    // ① worker 在**各自**的工作区落盘提问（world 那条在 world 工作区，sandbox 那条在 sandbox 工作区）。
    writeQuestion(rig.worldWorkspace, TASK_ID);
    writeQuestion(rig.sandboxWorkspace, SANDBOX_TASK_ID);

    // ② 派单泵一拍：拾取并抬升 —— 提问位挂到 **world 那条任务**（镜像桶里那条）。
    await rig.pump.tick(T0);
    const asked = worldRow(rig);
    expect(asked).toMatchObject({
      status: 'running',
      pipeline: {
        stage: 'needs_copilot',
        question: {
          text: '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？',
          assumption: '若不扩域就只改 src/a',
        },
      },
    });
    // 界面当前站的那本副本的 live store 照旧没有这条任务（不切副本 ⇒ 不插进 live）。
    expect(rig.store.getState().tasks?.map((item) => item.id)).not.toContain(TASK_ID);

    // ③ sandbox 侧的 MCP steer **显式 instance_id = world** 补授权。
    //    驱动按**任务归属副本**鉴权（world 的 driver，不是 sandbox 的）。
    const steered = await taskSteerTool.handler(
      {
        task_id: TASK_ID,
        allowed_paths: ['src/hud'],
        reason: 'SPEC 漏列 HUD 落点',
        by: WORLD_DRIVER,
        instance_id: WORLD,
      },
      rig.host,
    );
    expect((steered.structuredContent as { ok: boolean }).ok).toBe(true);

    // ③b 对照组：sandbox 那条任务走**缺省**口径（旧路径 —— 零参数老调用逐字不变）。
    const steeredSandbox = await taskSteerTool.handler(
      {
        task_id: SANDBOX_TASK_ID,
        allowed_paths: ['src/hud'],
        reason: 'SPEC 漏列 HUD 落点',
        by: SANDBOX_DRIVER,
      },
      rig.host,
    );
    expect((steeredSandbox.structuredContent as { ok: boolean }).ok).toBe(true);

    // ④ 合同写回 **world 那本副本**（镜像桶的那一行），**不是** sandbox 的 live store。
    const expanded = worldRow(rig)?.workspace?.delivery;
    expect(expanded?.allowedPaths).toEqual(['src/a', 'src/hud']);
    expect(rig.store.getState().tasks?.map((item) => item.id)).not.toContain(TASK_ID);
    // 对照组那条照旧写它自己的 live store 行（缺省口径没被本单改动）。
    expect(
      rig.store.getState().tasks?.find((item) => item.id === SANDBOX_TASK_ID)
        ?.workspace?.delivery?.allowedPaths,
    ).toEqual(['src/a', 'src/hud']);

    // ④b 授权审计落盘（查得到谁批的、批了哪几条）。
    const audit = path.join(rig.dataDir, 'task-artifacts', TASK_ID, 'path-authorizations.jsonl');
    const lines = fs.readFileSync(audit, 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({
      taskId: TASK_ID,
      by: WORLD_DRIVER,
      reason: 'SPEC 漏列 HUD 落点',
      addedPaths: ['src/hud'],
    });

    // ④c **G2 原命令**复跑（同一 worktree、verificationCommands 逐字不变）。
    //     合同扩域后写 src/hud 不再越界；扩域前那个落点确实是越界的（否则这条用例证明不了任何事）。
    expect(
      auditTaskWriteScope(['src/hud/HUD.tsx'], {
        allowedPaths: expanded?.allowedPaths ?? [],
        forbiddenPaths: expanded?.forbiddenPaths ?? [],
      }),
    ).toMatchObject({ status: 'passed', violations: [] });
    expect(
      auditTaskWriteScope(['src/hud/HUD.tsx'], { allowedPaths: ['src/a'], forbiddenPaths: [] }),
    ).toMatchObject({ status: 'failed' });

    // ⑤ 泵下一拍把回执写回 **world 工作区**（原工作区 —— 不是 sandbox 的）。
    await rig.pump.tick(T0 + 10_000);
    const answer = JSON.parse(
      fs.readFileSync(contractAnswerPath(rig.worldWorkspace), 'utf8'),
    ) as Record<string, unknown>;
    expect(answer).toMatchObject({
      task_id: TASK_ID,
      verdict: 'granted',
      granted_paths: ['src/hud'],
      missing_paths: [],
    });
    // 提问文件收口（不重复抬升）。
    expect(fs.existsSync(contractQuestionPath(rig.worldWorkspace))).toBe(false);
    // 收口后提问位清掉（stage 回 implementing）。
    expect(worldRow(rig)?.pipeline?.stage).toBe('implementing');

    // ⑤b **差分**判据：回执**回各自那条任务原本的工作区** ——
    //     world 那条 ⇒ world 工作区（跨副本补授权的闭环落点）；
    //     sandbox 那条 ⇒ sandbox 工作区（对照组）。
    //     why 要对照组：只有一条登记时，「回原 world」和「回唯一那个目录」分不开。
    const sandboxAnswer = JSON.parse(
      fs.readFileSync(contractAnswerPath(rig.sandboxWorkspace), 'utf8'),
    ) as Record<string, unknown>;
    expect(sandboxAnswer).toMatchObject({
      task_id: SANDBOX_TASK_ID,
      verdict: 'granted',
      granted_paths: ['src/hud'],
    });
    // 两边互不串（world 工作区里没有 sandbox 那条的回执，反之亦然）。
    expect(JSON.stringify(answer)).not.toContain(SANDBOX_TASK_ID);
    expect(JSON.stringify(sandboxAnswer)).not.toContain(TASK_ID);
  });

  it('缺省口径不碰跨副本：world 那条任务在缺省读面里查不到 ⇒ task_not_found（零参数老调用逐字不变）', async () => {
    writeQuestion(rig.worldWorkspace, TASK_ID);
    await expect(
      taskSteerTool.handler(
        {
          task_id: TASK_ID,
          allowed_paths: ['src/hud'],
          reason: 'SPEC 漏列 HUD 落点',
          by: WORLD_DRIVER,
        },
        rig.host,
      ),
    ).rejects.toMatchObject({ code: 'task_not_found' });
    // world 那条任务的合同一个字都没动。
    expect(worldRow(rig)?.workspace?.delivery?.allowedPaths).toEqual(['src/a']);
  });

  it('越权负例：借显式 world 副本补授权一条**别的副本**的任务 ⇒ not-found（不越权扩域）', async () => {
    // 造一条**属于 sandbox** 的任务（live store 里那条），拿 world 的显式副本去补授权。
    const sandboxTask: CharacterTask = {
      id: 'task_sandbox_other',
      characterId: 'ch_kimi',
      prompt: 'sandbox 那本副本的活儿',
      status: 'running',
      createdAt: T0,
      startedAt: T0,
      endedAt: null,
      output: '',
      source: 'push',
      instanceId: SANDBOX,
      pipeline: { stage: 'implementing', attempts: 1 },
      workspace: { baseRef: 'origin/master', branch: 'stratix/sandbox-other', delivery: contract(['src/a']) },
    };
    rig.store.setState((state) => ({ ...state, tasks: [sandboxTask] }));

    await expect(
      taskSteerTool.handler(
        {
          task_id: 'task_sandbox_other',
          allowed_paths: ['src/hud'],
          reason: '借显式副本越权',
          by: WORLD_DRIVER,
          instance_id: WORLD,
        },
        rig.host,
      ),
    ).rejects.toMatchObject({ code: 'task_not_found' });
    // sandbox 那条任务的合同没被扩（没越权）。
    expect(
      rig.store.getState().tasks?.find((item) => item.id === 'task_sandbox_other')
        ?.workspace?.delivery?.allowedPaths,
    ).toEqual(['src/a']);
  });
});

/**
 * 跨副本的 **G2 原命令**复验（SPEC R2 §4「同一 worktree 原验收命令复跑」在跨副本口径下那一档）。
 *
 * why 单列一个用例：主链那条用例里的任务**没有交付审计** ⇒ G2 复验那一段压根没跑
 *   （只增补合同，不伪造尚未发生的复验结果）⇒ 「G2 原命令」在跨副本口径下没被钉住。
 * 这里补一条**真有原违例**的：真 git worktree + 真复核器 + 真 `verificationCommands` ⇒
 *   跨副本补授权后，**同一 worktree** 复跑**同一套命令**，G2 从 failed 转 passed。
 */
describe('跨副本 G2 补授权复验（原命令 · 同一 worktree）', () => {
  const G2_TASK_ID = 'task_cross_instance_g2';
  const G2_DRIVER = 'external:mcp';
  const OUT_OF_CONTRACT = 'src/app/__tests__/helpers/fixture.ts';

  function git(cwd: string, args: readonly string[]): string {
    return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
  }

  it('扩域后 G2 在**同一 worktree** 用**原 verificationCommands** 复跑并转 passed；world 副本的合同写回镜像桶', async () => {
    const dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-cross-instance-g2-'));
    const workspace = path.join(dataDir, 'worktree');
    fs.mkdirSync(workspace, { recursive: true });
    try {
      // 真 git worktree：base 提交 + 一个**合同外**的 committed 文件（= 原违例）。
      git(workspace, ['init', '-b', 'main']);
      git(workspace, ['config', 'user.email', 'stratix@example.invalid']);
      git(workspace, ['config', 'user.name', 'Stratix Test']);
      fs.writeFileSync(path.join(workspace, 'README.md'), 'base\n');
      git(workspace, ['add', 'README.md']);
      git(workspace, ['commit', '-m', 'base']);
      const baseCommit = git(workspace, ['rev-parse', 'HEAD']);
      fs.mkdirSync(path.dirname(path.join(workspace, OUT_OF_CONTRACT)), { recursive: true });
      fs.writeFileSync(path.join(workspace, OUT_OF_CONTRACT), 'export const fixture = true;\n');
      git(workspace, ['add', OUT_OF_CONTRACT]);
      git(workspace, ['commit', '-m', 'fixture: 补授权前置违例（committed 腿）']);

      const deliveryContract: TaskDeliveryContract = {
        allowedPaths: ['src/app/services'],
        forbiddenPaths: ['src/app/__tests__/helpers/blocked.ts'],
        verificationCommands: ['node -e "process.exit(0)"'],
      };
      // 真复核器先跑一遍 ⇒ 拿到**原违例**（write_scope_violation）的审计。
      const reviewDelivery = createNodeTaskDeliveryReviewer();
      const initialAuditPath = path.join(dataDir, 'task-artifacts', G2_TASK_ID, 'gates', 'delivery.json');
      const initialReview = await reviewDelivery({
        taskId: G2_TASK_ID,
        cwd: workspace,
        baseCommit,
        contract: deliveryContract,
        auditPath: initialAuditPath,
        executionEnvironment: {},
      });
      expect(initialReview.audit.failureCode).toBe('write_scope_violation');

      // 那条任务**属于 world 副本**（只在镜像桶里；live store 装的是 sandbox 那本）。
      const task: CharacterTask = {
        id: G2_TASK_ID,
        characterId: 'ch_kimi',
        prompt: '跨副本补授权复验',
        status: 'failed',
        createdAt: 1,
        startedAt: 2,
        endedAt: 3,
        output: '',
        driver: G2_DRIVER,
        instanceId: WORLD,
        workspace: {
          baseRef: 'HEAD',
          branch: 'stratix/task_cross_instance_g2',
          retain: true,
          delivery: deliveryContract,
        },
      };
      const store = createStore({ tasks: [], activeInstanceId: SANDBOX });
      ensureInstanceMirror(store);
      publishInstanceEntities(store, WORLD, {
        missions: [],
        tasks: [task],
        sessions: [],
        characters: [],
        units: [],
      });

      // 登记册：world 那条任务登记的仍是**它自己的工作区**（跨副本不改登记坐标）。
      const registryDirectory = path.join(dataDir, 'task-workspaces');
      fs.mkdirSync(registryDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(registryDirectory, 'registry.json'),
        `${JSON.stringify({
          version: 1,
          tasks: [{
            taskId: G2_TASK_ID,
            sourceRoot: workspace,
            directory: workspace,
            branch: 'stratix/task_cross_instance_g2',
            baseRef: 'HEAD',
            baseCommit,
            retainRequested: true,
            state: 'retained',
            createdAt: '2026-12-31T00:00:00.000Z',
            outcome: 'failed',
            headCommit: baseCommit,
            delivery: deliveryContract,
            deliveryAudit: initialReview.audit,
          }],
        }, null, 2)}\n`,
        'utf8',
      );

      const persisted: CharacterTask[] = [];
      const service = createTaskPathAuthorizationService({
        dataDir,
        store,
        persistTask: (snapshot) => persisted.push(snapshot),
        reviewDelivery,
        now: () => T0,
      });

      // 跨副本补授权（显式 instance_id = world）。
      const outcome = await service.authorize({
        taskId: G2_TASK_ID,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: 'SPEC 漏授权共享测试夹具',
        by: G2_DRIVER,
        instanceId: WORLD,
      });

      // G2 在**同一 worktree** 复跑**原 verificationCommands** ⇒ 转 passed。
      expect(outcome).toMatchObject({
        ok: true,
        taskId: G2_TASK_ID,
        addedPaths: ['src/app/__tests__/helpers'],
        allowedPaths: ['src/app/services', 'src/app/__tests__/helpers'],
        forbiddenPaths: ['src/app/__tests__/helpers/blocked.ts'],
        workspace: { path: workspace, branch: 'stratix/task_cross_instance_g2', baseCommit },
        g2: { status: 'passed', failureCode: null, violations: [] },
      });
      // 合同写回 **world 那本副本**（镜像桶那行），live store 里**没有**这条任务。
      expect(
        readInstanceWorldState(store, WORLD).tasks?.find((item) => item.id === G2_TASK_ID)
          ?.workspace?.delivery?.allowedPaths,
      ).toEqual(['src/app/services', 'src/app/__tests__/helpers']);
      expect(store.getState().tasks?.map((item) => item.id)).not.toContain(G2_TASK_ID);

      // 授权审计留痕：原 G2 失败码 → 新 G2 通过（**原命令复跑**，不是改判据）。
      const audit = path.join(dataDir, 'task-artifacts', G2_TASK_ID, 'path-authorizations.jsonl');
      const line = JSON.parse(fs.readFileSync(audit, 'utf8').trim().split('\n')[0]!) as Record<string, unknown>;
      expect(line).toMatchObject({
        taskId: G2_TASK_ID,
        by: G2_DRIVER,
        addedPaths: ['src/app/__tests__/helpers'],
        previousG2: { failureCode: 'write_scope_violation' },
        g2: { status: 'passed', failureCode: null },
      });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
