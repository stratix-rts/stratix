/**
 * 文件职责：chat 落库接线的单测（前后端分离 A4 收尾 / task_158）—— 验三件事：
 *   ① 组合根接上了 chat 落库口（存储件在 → 组合根接管；显式给了以显式为准；两者都缺 = 不落库）；
 *   ② service 落一条对话消息 → **真进库**（character_chat_messages）；
 *   ③ 任务报告回流（任务终态 → 报告消息）也走同一个口落库（远程模式下任务跑在 service 里，
 *      渲染侧那份执行环不参与 —— 没人接线的话报告只在内存里，重启即失）。
 * 输入：真 SQLite（临时目录）+ 假 transport（echo 型测试替身）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 —— 这里验的就是「真落库」；
 *   2. 只断言「回调被调过」—— 必须回到库里读出来才算数（库是真相）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { destroyDatabase } from '../../../stratix-database';
import { createServiceStorage, type ServiceStorage } from '../storage';
import { createStratixService } from '../stratix-service';

/** 读一张表的行数（自报家门：直接从库里数 —— 证明落的是库，不是内存假象）。 */
function countRows(table: string): number {
  const row = require('../../../stratix-database')
    .getDatabase()
    .getDatabase()
    .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
    .get() as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

/** echo 型脚本：把 prompt 原样吐回来，然后收尾（假 CLI 测试替身）。 */
async function* echoScript(prompt: string): AsyncGenerator<TransportEvent> {
  yield { type: 'message', text: `echo:${prompt}` };
  yield { type: 'done', exitCode: 0, text: `echo:${prompt}`, sessionId: null };
}

/** 等条件成立（执行环是 fire-and-forget 的异步链路，只能靠条件轮询推进）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('service 侧 chat 落库接线（A4 收尾 / task_158）', () => {
  let dir: string;
  let storage: ServiceStorage;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-chat-persist-'));
    storage = await createServiceStorage({ dataDir: dir, logger: () => undefined });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  it('组合根接线：存储件在 → chat 落库口被接管（就是存储件的写口）', () => {
    const service = createStratixService({ store: createStore(), storage });
    expect(service.chatPersister).toBe(storage.persistChatMessage);
    service.stop();
  });

  it('组合根接线：显式注入的 persistChatMessage 优先于存储件（显式覆盖缺省）', () => {
    const explicit: string[] = [];
    const service = createStratixService({
      store: createStore(),
      storage,
      persistChatMessage: (message) => explicit.push(message.text),
    });
    service.chatPersister?.({ characterId: 'c1', role: 'user', text: '显式口', sessionRef: null });
    expect(explicit).toEqual(['显式口']);
    service.stop();
  });

  it('组合根接线：两者都缺 → 不落库（如实说没有，不假装落库成功）', () => {
    const service = createStratixService({ store: createStore() });
    expect(service.chatPersister).toBeNull();
    service.stop();
  });

  it('service 落一条对话消息 → 真进库且读得回来（单一真相源）', () => {
    const before = countRows('character_chat_messages');
    storage.persistChatMessage({
      characterId: 'char-x',
      role: 'user',
      text: '在吗',
      sessionRef: null,
    });
    expect(countRows('character_chat_messages')).toBe(before + 1);
    const rows = storage.loadChatMessages('char-x');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ characterId: 'char-x', role: 'user', content: '在吗' });
  });

  it('任务报告回流：任务在 service 里跑完 → 报告消息落进 character_chat_messages', async () => {
    const service = createStratixService({
      store: createStore(),
      storage,
      // 落盘面隔离（@since task_1798560149141_1）：执行环的熔断持久化等缺省真盘口
      //   （dataDir 缺省 = 机器真实数据目录）钉进本套件临时目录。
      taskExecution: {
        dataDir: dir,
        createTransport: () => ({
          spawn: (prompt: string): AsyncIterable<TransportEvent> => {
            const run = echoScript(prompt);
            return { [Symbol.asyncIterator]: () => run };
          },
        }),
      },
    });
    const created = service.character.createCharacter({
      name: '阿尔法',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '冷静的战术分析师。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    const characterId = created.character.id;
    // 出队守门读 WorldState.detectedAgents（真相源 = store）—— 这里直接写「已装」。
    service.store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);

    const task = service.task.assignTask({ characterId, prompt: '干一件事' });
    if (!task) throw new Error('派发失败');

    await waitFor(
      () => storage.loadChatMessages(characterId).some((row) => row.content.includes('任务报告')),
      '任务报告落库'
    );
    const rows = storage.loadChatMessages(characterId);
    expect(rows.some((row) => row.role === 'assistant' && row.content.includes('任务报告'))).toBe(true);

    service.stop();
  });
});
