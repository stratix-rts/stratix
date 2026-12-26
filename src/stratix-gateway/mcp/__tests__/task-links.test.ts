/**
 * 单测：**交付外链回填**（`stratix_task_attach_link`）与**结果读口 links 投影装饰器**——
 *   @since task_1798285067365_129（演示 M1-C：信封 PR 字段 + attach-link 回填）。
 *
 * 钉住六件事：
 *   ① 回填生效：合法 https URL 挂上 ⇒ 账本落盘 + 回执 attached_new_link=true + 审计一行；
 *   ② 同 URL 幂等：重复挂同一 URL ⇒ 不追加条目、attachedAt 保持首次、审计如实记幂等命中；
 *   ③ 非法 URL 拒收：ftp / 非 URL / 空串 ⇒ invalid_arguments，且**零落盘**（账本文件都不建）；
 *   ④ 任务不存在 ⇒ task_not_found，零落盘；
 *   ⑤ 幂等命中给 label ⇒ label 更新、attachedAt 不变；
 *   ⑥ 装饰器：账本有 PR ⇒ get/wait 信封折进 links.pr；没挂 dataDir ⇒ 恒等；
 *      信封已带 links ⇒ 不覆盖；list 不折。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CharacterTask, WorldState } from '../../../core/types';
import { McpToolError } from '../envelope';
import { taskAttachLinkTool } from '../tools/task';
import {
  appendTaskLinkAudit,
  decorateTaskResultServiceWithLinks,
  emptyTaskLinkLedger,
  loadTaskLinkLedger,
  TASK_LINK_AUDIT_FILE_NAME,
  TASK_LINKS_FILENAME,
  taskLinkPrUrlFromLedger,
  type TaskResultServicePort,
} from '../tools/task-links';
import type { McpHost } from '../types';

/** 一条任务的最小形状（本工具只读 id 做存在性判定）。 */
function makeTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'ch_1',
    prompt: '跑个活',
    status: 'completed',
    createdAt: 1,
    startedAt: 1,
    endedAt: 2,
    output: '',
    ...overrides,
  } as CharacterTask;
}

/** 造一个只带本工具用到的那几个端口的宿主（worldState 一条任务 + dataDir 临时目录）。 */
function makeHost(options: { readonly task?: CharacterTask | null } = {}): {
  readonly host: McpHost;
  readonly dataDir: string;
} {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-links-test-'));
  const task = options.task === undefined ? makeTask() : options.task;
  const host: McpHost = {
    dataDir,
    getWorldState: () =>
      ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters: [],
        notices: [],
        links: [],
        messages: [],
        tasks: task ? [task] : [],
      }) as unknown as WorldState,
    dispatchCommand: () => undefined,
  } as unknown as McpHost;
  return { host, dataDir };
}

/** 调一次工具，取回执数据。 */
async function callTool(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await taskAttachLinkTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调一次工具（期望抛错）。 */
async function callToolExpectError(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpToolError> {
  try {
    await taskAttachLinkTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('应当抛错');
}

describe('stratix_task_attach_link：回填 / 幂等 / 拒收 / 审计（task_1798285067365_129）', () => {
  afterEach(() => {
    // 清掉本用例建过的临时目录（mkdtemp 的前缀目录只进不出会积垃圾）。
    for (const item of fs.readdirSync(os.tmpdir())) {
      if (item.startsWith('task-links-test-')) {
        fs.rmSync(path.join(os.tmpdir(), item), { recursive: true, force: true });
      }
    }
  });

  it('① 回填生效：合法 URL 落账本，回执 attached_new_link=true，审计留一行', async () => {
    const { host, dataDir } = makeHost();
    const data = await callTool(host, {
      task_id: 'task_1',
      url: 'https://github.com/stratix-rts/stratix/pull/233',
      label: '修复 PR',
    });
    expect(data.attached_new_link).toBe(true);
    expect(data.links_total).toBe(1);
    const ledger = loadTaskLinkLedger(dataDir);
    expect(ledger.tasks.task_1?.links).toHaveLength(1);
    expect(ledger.tasks.task_1?.links[0]?.url).toBe('https://github.com/stratix-rts/stratix/pull/233');
    expect(ledger.tasks.task_1?.links[0]?.label).toBe('修复 PR');
    const audit = fs.readFileSync(path.join(dataDir, TASK_LINK_AUDIT_FILE_NAME), 'utf8');
    const lines = audit.split('\n').filter((line) => line.trim() !== '');
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] as string) as { kind: string; attachedNewLink: boolean; taskId: string };
    expect(line.kind).toBe('task_link_attached');
    expect(line.attachedNewLink).toBe(true);
    expect(line.taskId).toBe('task_1');
  });

  it('② 同 URL 幂等：重复挂同一 URL 不追加条目，attachedAt 保持首次，审计记幂等命中', async () => {
    const { host, dataDir } = makeHost();
    await callTool(host, { task_id: 'task_1', url: 'https://example.com/pull/1' });
    const first = loadTaskLinkLedger(dataDir).tasks.task_1?.links[0];
    const data = await callTool(host, { task_id: 'task_1', url: 'https://example.com/pull/1' });
    expect(data.attached_new_link).toBe(false);
    expect(data.links_total).toBe(1);
    const second = loadTaskLinkLedger(dataDir).tasks.task_1?.links[0];
    expect(second?.attachedAt).toBe(first?.attachedAt);
    const audit = fs.readFileSync(path.join(dataDir, TASK_LINK_AUDIT_FILE_NAME), 'utf8');
    const lines = audit.split('\n').filter((line) => line.trim() !== '');
    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[1] as string) as { attachedNewLink: boolean }).attachedNewLink).toBe(false);
  });

  it('③ 非法 URL 拒收：ftp / 非 URL / 空串 ⇒ invalid_arguments，零落盘', async () => {
    const { host, dataDir } = makeHost();
    for (const bad of ['ftp://example.com/file', 'not-a-url', '   ', 'javascript:alert(1)']) {
      const error = await callToolExpectError(host, { task_id: 'task_1', url: bad });
      expect(error.code).toBe('invalid_arguments');
    }
    expect(fs.existsSync(path.join(dataDir, TASK_LINKS_FILENAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, TASK_LINK_AUDIT_FILE_NAME))).toBe(false);
  });

  it('④ 任务不存在 ⇒ task_not_found，零落盘', async () => {
    const { host, dataDir } = makeHost({ task: null });
    const error = await callToolExpectError(host, {
      task_id: 'task_missing',
      url: 'https://example.com/pull/2',
    });
    expect(error.code).toBe('task_not_found');
    expect(fs.existsSync(path.join(dataDir, TASK_LINKS_FILENAME))).toBe(false);
  });

  it('⑤ 幂等命中给 label ⇒ label 更新、attachedAt 不变', async () => {
    const { host, dataDir } = makeHost();
    await callTool(host, { task_id: 'task_1', url: 'https://example.com/pull/3' });
    const first = loadTaskLinkLedger(dataDir).tasks.task_1?.links[0];
    await callTool(host, { task_id: 'task_1', url: 'https://example.com/pull/3', label: '补个标签' });
    const second = loadTaskLinkLedger(dataDir).tasks.task_1?.links[0];
    expect(second?.label).toBe('补个标签');
    expect(second?.attachedAt).toBe(first?.attachedAt);
  });
});

describe('decorateTaskResultServiceWithLinks：结果读口的 links 投影（task_1798285067365_129）', () => {
  afterEach(() => {
    for (const item of fs.readdirSync(os.tmpdir())) {
      if (item.startsWith('task-links-test-')) {
        fs.rmSync(path.join(os.tmpdir(), item), { recursive: true, force: true });
      }
    }
  });

  it('⑥a 账本有 PR ⇒ get/wait 的信封折进 links.pr；已带 links 的信封不覆盖', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-links-test-'));
    const ledger = emptyTaskLinkLedger();
    // 直接写账本（装饰器只读）：
    fs.writeFileSync(
      path.join(dataDir, TASK_LINKS_FILENAME),
      `${JSON.stringify({
        version: 1,
        savedAt: 1,
        tasks: {
          task_1: {
            taskId: 'task_1',
            links: [{ url: 'https://example.com/pull/9', attachedAt: 1 }],
            updatedAt: 1,
          },
        },
      })}\n`,
      'utf8',
    );
    const envelopeWithoutLinks = { taskId: 'task_1', status: 'completed' };
    const envelopeWithLinks = { taskId: 'task_1', status: 'completed', links: { pr: 'https://keep.me' } };
    const other = { taskId: 'task_other', status: 'completed' };
    const inner: TaskResultServicePort = {
      get: async (id: string) => (id === 'task_1' ? envelopeWithLinks : id === 'task_other' ? other : null),
      list: async () => ({ tasks: [envelopeWithoutLinks, envelopeWithLinks], nextCursor: null }),
      wait: async (id: string) => (id === 'task_1' ? { result: envelopeWithoutLinks, timedOut: false } : null),
    };
    const decorated = decorateTaskResultServiceWithLinks(inner, { dataDir });
    // 已带 links ⇒ 原样（不覆盖调用方既有的信封形状）。
    expect(await decorated.get('task_1')).toBe(envelopeWithLinks);
    // 账本没这条任务 ⇒ 原样引用（不新增 links 键）。
    expect(await decorated.get('task_other')).toBe(other);
    // list ⇒ 批量面也折（勋章脚注数 PR 回填数的读数面）。
    const page = (await decorated.list({})) as { tasks: Array<{ taskId: string; links?: { pr?: string } }> };
    expect(page.tasks[0]?.links?.pr).toBe('https://example.com/pull/9');
    expect(page.tasks[1]?.links?.pr).toBe('https://keep.me');
    // wait ⇒ result 折进 links.pr。
    const waited = await decorated.wait('task_1', 0);
    expect(waited?.timedOut).toBe(false);
    expect((waited?.result as { links?: { pr?: string } }).links?.pr).toBe('https://example.com/pull/9');
    // 装饰器读口投影与账本读数一致。
    expect(taskLinkPrUrlFromLedger(loadTaskLinkLedger(dataDir), 'task_1')).toBe('https://example.com/pull/9');
  });

  it('⑥b 没挂 dataDir ⇒ 恒等装饰（原对象原样返回）；账本坏 ⇒ 读口不炸、不带 links', async () => {
    const inner: TaskResultServicePort = {
      get: async () => ({ taskId: 'task_1', status: 'completed' }),
      list: async () => ({ tasks: [], nextCursor: null }),
      wait: async () => null,
    };
    expect(decorateTaskResultServiceWithLinks(inner, { dataDir: null })).toBe(inner);
    const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-links-test-'));
    fs.writeFileSync(path.join(brokenDir, TASK_LINKS_FILENAME), 'not-json', 'utf8');
    const decorated = decorateTaskResultServiceWithLinks(inner, { dataDir: brokenDir });
    const envelope = await decorated.get('task_1');
    expect((envelope as { links?: unknown }).links).toBeUndefined();
  });
});
