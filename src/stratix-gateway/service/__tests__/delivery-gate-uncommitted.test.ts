/**
 * 文件职责：**交付门禁的「未提交工作区」前置守卫**（@since task_1797555065214_35）——
 *   `service/delivery-commit-gate.ts` 的判据 + 生产探针 + MCP 交付入口（`stratix_task_complete`）
 *   的拒付行为。
 *
 * 钉住六件事：
 *   1. **未提交工作区交付被拒** —— HEAD 仍停在登记基点、工作区压着未提交改动 ⇒ 拒付；
 *      失败文案点名「没有新增 commit」，hint 里含「如何正确交付」的一行指引（先 git commit）；
 *   2. **拒付零副作用** —— 拒付发生在 `host.completePullTask` **之前** ⇒ 任务没有被收尾
 *      （不产生 completed、不跑交付门禁、不动登记处）；
 *   3. **豁免旗标放行** —— 合同带 `allowEmptyDelivery`（派单脚本的 `--allow-empty-delivery`）
 *      ⇒ 同一形态照常放行（零文件改动 / 不落提交的合法路径不回退）；
 *   4. **正常 commit 交付不受影响** —— HEAD 离开基点 ⇒ 放行，理由 = committed；
 *   5. **零改动与判不了不放行也不改口径** —— 工作区干净 ⇒ 放行（zero_change 门禁自己判，
 *      本守卫不重复管）；探针缺席（工作区不在 / 不是 git 仓 / 读不出基点）⇒ 放行（不猜）；
 *   6. **既有交付路径零回退** —— 宿主没挂 `host.deliveryCommitGate` ⇒ 行为逐字不变。
 *
 * 输入：真 git 临时仓（mkdtemp）+ 真登记处文件（`<dataDir>/task-workspaces/registry.json`）+
 *   真 MCP server（协议层入口，不绕开 server 直接调 handler 冒充入口）。
 * 禁止事项：不打桩 git 判据 —— 探针的取数与判定必须在真仓上跑一遍；
 *   不碰本仓（fixture 全在 mkdtemp 临时目录里）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { PullCompleteOutcome, PullCompleteRequest } from '../../../app/services/task-service';
import type { TaskDriverService } from '../../../app/services/task-driver';
import { createStore } from '../../../core/store';
import { createMcpServer, type McpServer } from '../../mcp/server';
import { buildToolRegistry } from '../../mcp/registry';
import { taskCompleteTool } from '../../mcp/tools/pull';
import type { DeliveryCommitGateVerdict, McpHost } from '../../mcp/types';
import {
  createDeliveryCommitGateNode,
  decideDeliveryCommitGate,
  parsePorcelainDirtyPaths,
} from '../delivery-commit-gate';

const TASK = 'task_delivery_gate_probe';

// ============================================================================
// 夹具临时目录登记处：mkdtemp 出来的**真实路径**登记在这里，afterEach 统一删。
// 不删「字面前缀」—— mkdtemp 带随机后缀，rmSync('<前缀>-') 对不存在的路径静默成功，
// 每跑一轮漏一棵（/tmp inode 危机主力，见 reports/weak-model/task_1798585993122_3.md）。
// ============================================================================

const CREATED_TMP_DIRS: string[] = [];

/** 建一棵临时目录并登记真实路径；用完由 afterEach 删。 */
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  CREATED_TMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 夹具：真 git 临时仓 + 真登记处
// ============================================================================

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

interface RepoFixture {
  readonly dir: string;
  /** 登记基点（HEAD 停在这里 = 没有新增 commit）。 */
  readonly base: string;
}

function makeRepo(): RepoFixture {
  const dir = makeTempDir('stratix-delivery-gate-');
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: git(dir, ['rev-parse', 'HEAD']) };
}

/** 落一份真登记处（生命周期读的就是这个文件）。 */
function writeRegistry(
  dataDir: string,
  entry: {
    readonly taskId: string;
    readonly directory: string;
    readonly baseCommit: string;
    readonly allowEmptyDelivery?: boolean;
  },
): void {
  const directory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'registry.json'),
    `${JSON.stringify(
      {
        version: 1,
        tasks: [
          {
            taskId: entry.taskId,
            sourceRoot: entry.directory,
            directory: entry.directory,
            branch: `stratix/${entry.taskId}`,
            baseRef: 'master',
            baseCommit: entry.baseCommit,
            retainRequested: true,
            state: 'active',
            createdAt: new Date().toISOString(),
            ...(entry.allowEmptyDelivery === undefined
              ? {}
              : {
                  delivery: {
                    allowedPaths: ['src/**'],
                    forbiddenPaths: [],
                    verificationCommands: ['npm test'],
                    allowEmptyDelivery: entry.allowEmptyDelivery,
                  },
                }),
          },
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

// ============================================================================
// 判据（纯函数）
// ============================================================================

describe('交付门禁前置：判据（纯函数）', () => {
  const base = 'base0000000000000000000000000000000000';

  it('未提交工作区（HEAD == 基点 + 有改动）⇒ 拒付，文案含指引', () => {
    const verdict = decideDeliveryCommitGate({
      taskId: TASK,
      headCommit: base,
      baseCommit: base,
      dirtyPaths: ['src/app/services/cli-transport/cgroup-limit.ts'],
      allowEmptyDelivery: false,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('uncommitted_workspace');
    // 文案要说清「没有新增 commit」这件事（不是别的命令的锅）。
    expect(verdict.message).toContain(TASK);
    expect(verdict.message).toContain('没有新增 commit');
    expect(verdict.message).toContain('src/app/services/cli-transport/cgroup-limit.ts');
    // hint 必须含「如何正确交付」的一行指引。
    expect(verdict.hint).toContain('如何正确交付');
    expect(verdict.hint).toContain('git commit');
  });

  it('豁免旗标（allowEmptyDelivery）⇒ 同一形态放行', () => {
    const verdict = decideDeliveryCommitGate({
      taskId: TASK,
      headCommit: base,
      baseCommit: base,
      dirtyPaths: ['src/app/services/cli-transport/cgroup-limit.ts'],
      allowEmptyDelivery: true,
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('exempted');
    expect(verdict.message).toBeNull();
  });

  it('正常 commit 交付（HEAD != 基点）⇒ 放行', () => {
    const verdict = decideDeliveryCommitGate({
      taskId: TASK,
      headCommit: 'head111111111111111111111111111111111111',
      baseCommit: base,
      dirtyPaths: [],
      allowEmptyDelivery: false,
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('committed');
  });

  it('零改动（HEAD == 基点 + 工作区干净）⇒ 放行（zero_change 门禁自己判，本守卫不重复管）', () => {
    const verdict = decideDeliveryCommitGate({
      taskId: TASK,
      headCommit: base,
      baseCommit: base,
      dirtyPaths: [],
      allowEmptyDelivery: false,
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('clean_workspace');
  });

  it('判不了（读不出 HEAD / 基点）⇒ 放行并如实标 probe_unavailable（不猜）', () => {
    for (const input of [
      { headCommit: null, baseCommit: base },
      { headCommit: base, baseCommit: null },
    ]) {
      const verdict = decideDeliveryCommitGate({
        taskId: TASK,
        headCommit: input.headCommit,
        baseCommit: input.baseCommit,
        dirtyPaths: ['src/x.ts'],
        allowEmptyDelivery: false,
      });
      expect(verdict.ok).toBe(true);
      expect(verdict.reason).toBe('probe_unavailable');
    }
  });
});

// ============================================================================
// porcelain 解析
// ============================================================================

describe('交付门禁前置：未提交改动清单的解析', () => {
  it('tracked 修改 / 暂存 / 未跟踪都算未提交改动', () => {
    const paths = parsePorcelainDirtyPaths(
      ' M src/app/a.ts\0A  src/app/b.ts\0?? src/app/c.ts\0',
    );
    expect(paths).toEqual(['src/app/a.ts', 'src/app/b.ts', 'src/app/c.ts']);
  });

  it('改名条目只留新路径（原路径成对吃掉，不当成第二个改动）', () => {
    const paths = parsePorcelainDirtyPaths('R  src/app/new.ts\0src/app/old.ts\0');
    expect(paths).toEqual(['src/app/new.ts']);
  });
});

// ============================================================================
// 生产探针（真 git + 真登记处）
// ============================================================================

describe('交付门禁前置：生产探针（真 git + 真登记处）', () => {
  it('未提交工作区 ⇒ 探针判出拒付（改动清单来自真 git status）', async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: repo.dir,
      baseCommit: repo.base,
    });
    // 改动全留在工作区：tracked 修改 + 未跟踪新文件（实证 task_1797552253533_23 的形状）。
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'changed\n', 'utf8');
    fs.writeFileSync(path.join(repo.dir, 'new-file.ts'), 'export const x = 1;\n', 'utf8');

    const probe = createDeliveryCommitGateNode({ dataDir: () => dataDir });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('uncommitted_workspace');
    expect(verdict.headCommit).toBe(repo.base);
    expect(verdict.baseCommit).toBe(repo.base);
    expect(verdict.dirtyPaths).toEqual(expect.arrayContaining(['README.md', 'new-file.ts']));
    expect(verdict.hint).toContain('如何正确交付');
  });

  it('改动落成提交 ⇒ 放行（HEAD 离开基点）', async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: repo.dir,
      baseCommit: repo.base,
    });
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'changed\n', 'utf8');
    git(repo.dir, ['add', 'README.md']);
    git(repo.dir, ['commit', '-q', '-m', 'deliver']);

    const probe = createDeliveryCommitGateNode({ dataDir: () => dataDir });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('committed');
    expect(verdict.headCommit).not.toBe(repo.base);
  });

  it('豁免旗标写在合同里 ⇒ 未提交工作区照常放行（零提交交付的合法路径不回退）', async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: repo.dir,
      baseCommit: repo.base,
      allowEmptyDelivery: true,
    });
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'changed\n', 'utf8');

    const probe = createDeliveryCommitGateNode({ dataDir: () => dataDir });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('exempted');
  });

  it('零改动（工作区干净）⇒ 放行，理由是 clean_workspace', async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: repo.dir,
      baseCommit: repo.base,
    });

    const probe = createDeliveryCommitGateNode({ dataDir: () => dataDir });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('clean_workspace');
  });

  it('判不了（登记处没这条任务 / 目录不在）⇒ 放行并标 probe_unavailable（不猜、不打死链路）', async () => {
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: '/nonexistent/worktree',
      baseCommit: 'base0000000000000000000000000000000000',
    });

    const probe = createDeliveryCommitGateNode({ dataDir: () => dataDir });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('probe_unavailable');
  });

  it('豁免位读口（世界态的活合同）为真 ⇒ 放行（登记条目没带旗标也认）', async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir('stratix-delivery-gate-data-');
    writeRegistry(dataDir, {
      taskId: TASK,
      directory: repo.dir,
      baseCommit: repo.base,
    });
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'changed\n', 'utf8');

    const probe = createDeliveryCommitGateNode({
      dataDir: () => dataDir,
      resolveAllowEmptyDelivery: () => true,
    });
    const verdict = await probe({ taskId: TASK });
    expect(verdict.ok).toBe(true);
    expect(verdict.reason).toBe('exempted');
  });
});

// ============================================================================
// MCP 交付入口（stratix_task_complete）
// ============================================================================

interface Ports {
  readonly complete: PullCompleteRequest[];
}

function stubHost(options: {
  readonly verdict?: DeliveryCommitGateVerdict | null;
  readonly withGate?: boolean;
}): { readonly host: McpHost; readonly ports: Ports } {
  const ports: Ports = { complete: [] };
  const state = createStore({ activeInstanceId: 'project-a' }).getState();
  const drivers = {
    authorize: () => null,
  } as unknown as TaskDriverService;
  const host: McpHost = {
    getWorldState: () => state,
    dispatchCommand: () => undefined,
    defaultDriver: 'external:mcp',
    drivers,
    ...(options.withGate === false
      ? {}
      : {
          deliveryCommitGate: async () =>
            options.verdict ?? {
              ok: true,
              reason: 'committed',
              message: null,
              hint: null,
              headCommit: 'head',
              baseCommit: 'base',
              dirtyPaths: [],
            },
        }),
    completePullTask: (request: PullCompleteRequest): PullCompleteOutcome => {
      ports.complete.push(request);
      return {
        ok: true,
        task_id: request.taskId,
        status: 'completed',
        stage: 'delivered',
        commit: request.commit ?? null,
        claim_epoch: 1,
        identity: 'driver-fallback',
      };
    },
  };
  return { host, ports };
}

function serverOf(host: McpHost): McpServer {
  return createMcpServer({ host, registry: buildToolRegistry([taskCompleteTool]) });
}

interface Envelope {
  readonly ok: boolean;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint: string;
    readonly details?: Record<string, unknown>;
  };
}

let sequence = 0;

async function callComplete(
  server: McpServer,
  args: Readonly<Record<string, unknown>>,
): Promise<Envelope> {
  const frame = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++sequence,
    method: 'tools/call',
    params: { name: 'stratix_task_complete', arguments: args },
  });
  if (!frame || !('result' in frame)) throw new Error('期望 JSON-RPC 成功帧（工具失败走信封）');
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

const COMPLETE_ARGS = {
  taskId: TASK,
  summary: '做完了，42 条用例全过',
  commit: 'abc1234',
  workerId: 'worker-a',
};

describe('交付门禁前置：MCP 交付入口（stratix_task_complete）', () => {
  it('未提交工作区 ⇒ 拒付（illegal_transition），文案含「如何正确交付」', async () => {
    const { host, ports } = stubHost({
      verdict: {
        ok: false,
        reason: 'uncommitted_workspace',
        message: `任务「${TASK}」的交付被拒：工作区还压着 1 个未提交改动（src/app/a.ts），但 HEAD 仍停在登记基点 abc123（没有新增 commit）`,
        hint: '如何正确交付：在任务工作区里 git add <改动> && git commit（改动必须落成提交才算交付），然后重新调 stratix_task_complete。',
        headCommit: 'abc123',
        baseCommit: 'abc123',
        dirtyPaths: ['src/app/a.ts'],
      },
    });
    const envelope = await callComplete(serverOf(host), COMPLETE_ARGS);
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('illegal_transition');
    expect(envelope.error?.message).toContain('没有新增 commit');
    expect(envelope.error?.hint).toContain('如何正确交付');
    expect(envelope.error?.hint).toContain('git commit');
    // 拒付零副作用：结局口一次都没被调（任务没有被收尾）。
    expect(ports.complete).toHaveLength(0);
  });

  it('拒付信封带结构化 details（改动清单 / 基点 / HEAD 都带得出来）', async () => {
    const { host } = stubHost({
      verdict: {
        ok: false,
        reason: 'uncommitted_workspace',
        message: '交付被拒',
        hint: '如何正确交付：先 git commit。',
        headCommit: 'abc123',
        baseCommit: 'abc123',
        dirtyPaths: ['src/app/a.ts', 'src/app/b.ts'],
      },
    });
    const envelope = await callComplete(serverOf(host), COMPLETE_ARGS);
    expect(envelope.error?.details?.reason).toBe('uncommitted_workspace');
    expect(envelope.error?.details?.dirty_count).toBe(2);
    expect(envelope.error?.details?.dirty_paths).toEqual(['src/app/a.ts', 'src/app/b.ts']);
    expect(envelope.error?.details?.head_commit).toBe('abc123');
  });

  it('正常 commit 交付 ⇒ 不受影响（结局口照常被调，任务照常 completed）', async () => {
    const { host, ports } = stubHost({});
    const envelope = await callComplete(serverOf(host), COMPLETE_ARGS);
    expect(envelope.ok).toBe(true);
    expect(ports.complete).toHaveLength(1);
    expect(ports.complete[0]?.taskId).toBe(TASK);
  });

  it('宿主没挂这道闸 ⇒ 行为逐字不变（既有交付路径零回退）', async () => {
    const { host, ports } = stubHost({ withGate: false });
    const envelope = await callComplete(serverOf(host), COMPLETE_ARGS);
    expect(envelope.ok).toBe(true);
    expect(ports.complete).toHaveLength(1);
  });
});
