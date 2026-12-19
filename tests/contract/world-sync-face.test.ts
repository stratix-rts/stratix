/**
 * 文件职责：**world-sync 面**契约测试（拆仓 M2 准备② / task_1797648876305_27）。
 *
 * 钉的是**契约形状**（派单原话：入口存在、关键消息清单与版本协商矩阵守卫一致）：
 *   1. 入口文件在位（契约包协议层 + gateway 侧 shim + 会话 + 端点）；
 *   2. 契约包是**唯一事实源**：gateway 侧的 shim 与契约包逐项同值；
 *   3. 版本协商矩阵（world-sync 层）：MIN ≤ v ≤ CURRENT 逐值判定，高于当前版即越界；
 *   4. 封闭词表：消息型 7 项、错误码 6 项，且规范文档（docs/WORLD-SYNC.md）逐项在册、
 *      文档声明的当前版本与实现一致；
 *   5. 会话级版本裁决：越界 hello ⇒ `unsupported_version` + 关闭码 1002（响亮地失败，不静默降级）。
 *
 * 不做行为深测：world-sync 的消息级行为由 src/stratix-gateway/api/websocket/world-sync/__tests__/
 *   下的既有用例负责；这里只钉**跨仓契约面**。
 */

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  WORLD_SYNC_ACK_TIMEOUT_MS,
  WORLD_SYNC_ERROR_CODES,
  WORLD_SYNC_MESSAGE_TYPES,
  WORLD_SYNC_MIN_PROTOCOL_VERSION,
  WORLD_SYNC_PATH,
  WORLD_SYNC_PROTOCOL_VERSION,
  WORLD_SYNC_SEQ_START,
  createOkAck,
  createSnapshotMessage,
  isSupportedProtocolVersion,
  type WorldState,
} from '@stratix/contracts';
import * as gatewayProtocol from '../../src/stratix-gateway/api/websocket/world-sync/protocol';
import {
  WorldSyncSession,
  type WorldSyncEndpointPort,
  type WorldSyncSocket,
} from '../../src/stratix-gateway/api/websocket/world-sync/session';

const ROOT = path.resolve(__dirname, '..', '..');
const DOC_PATH = path.join(ROOT, 'docs', 'WORLD-SYNC.md');

/** 空世界态（契约测试不碰业务数据）。 */
const EMPTY_WORLD: WorldState = {
  units: [],
  missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [],
  notices: [],
  links: [],
  messages: [],
};

/** 内存 socket 替身（不起真端口）。 */
class FakeSocket implements WorldSyncSocket {
  readonly readyState = 1;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
  }

  on(_event: string, _listener: (...args: any[]) => void): void {
    // 契约测试不订阅事件。
  }
}

/** 端点端口替身：只回一份 snapshot（hello 应答）。 */
const ENDPOINT: WorldSyncEndpointPort = {
  attached: true,
  issueSnapshot: () => createSnapshotMessage(WORLD_SYNC_SEQ_START, EMPTY_WORLD),
  dispatchCommand: async (commandId: string) => createOkAck(commandId, WORLD_SYNC_SEQ_START),
  dispatchWorldEvent: () => {
    // 契约测试不投递世界事件。
  },
  releaseSession: () => {
    // 契约测试不释放会话。
  },
};

function parseFrame(raw: string): { type: string; code?: string; seq?: number } {
  return JSON.parse(raw) as { type: string; code?: string; seq?: number };
}

describe('world-sync 面契约', () => {
  it('入口文件在位', () => {
    const entries = [
      path.join('packages', 'contracts', 'src', 'world-sync', 'protocol.ts'),
      path.join('src', 'stratix-gateway', 'api', 'websocket', 'world-sync', 'protocol.ts'),
      path.join('src', 'stratix-gateway', 'api', 'websocket', 'world-sync', 'session.ts'),
      path.join('src', 'stratix-gateway', 'api', 'websocket', 'world-sync', 'endpoint.ts'),
    ];
    const missing = entries.filter((rel) => !existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('契约包是唯一事实源：gateway 侧 shim 与契约包逐项同值', () => {
    expect(gatewayProtocol.WORLD_SYNC_PROTOCOL_VERSION).toBe(WORLD_SYNC_PROTOCOL_VERSION);
    expect(gatewayProtocol.WORLD_SYNC_MIN_PROTOCOL_VERSION).toBe(WORLD_SYNC_MIN_PROTOCOL_VERSION);
    expect(gatewayProtocol.WORLD_SYNC_PATH).toBe(WORLD_SYNC_PATH);
    expect(gatewayProtocol.WORLD_SYNC_SEQ_START).toBe(WORLD_SYNC_SEQ_START);
    expect(gatewayProtocol.WORLD_SYNC_ACK_TIMEOUT_MS).toBe(WORLD_SYNC_ACK_TIMEOUT_MS);
    expect([...gatewayProtocol.WORLD_SYNC_MESSAGE_TYPES]).toEqual([
      ...WORLD_SYNC_MESSAGE_TYPES,
    ]);
    expect([...gatewayProtocol.WORLD_SYNC_ERROR_CODES]).toEqual([...WORLD_SYNC_ERROR_CODES]);
  });

  it('版本协商矩阵：MIN ≤ v ≤ CURRENT 逐值判定（越界即不受支持）', () => {
    expect(WORLD_SYNC_MIN_PROTOCOL_VERSION).toBe(1);
    for (let version = 0; version <= WORLD_SYNC_PROTOCOL_VERSION + 2; version += 1) {
      const supported = version >= WORLD_SYNC_MIN_PROTOCOL_VERSION && version <= WORLD_SYNC_PROTOCOL_VERSION;
      expect({ version, supported: isSupportedProtocolVersion(version) }).toEqual({
        version,
        supported,
      });
    }
  });

  it('封闭词表：消息型 7 项、错误码 6 项', () => {
    expect(WORLD_SYNC_MESSAGE_TYPES.length).toBe(7);
    expect(WORLD_SYNC_ERROR_CODES.length).toBe(6);
    expect(new Set(WORLD_SYNC_MESSAGE_TYPES).size).toBe(WORLD_SYNC_MESSAGE_TYPES.length);
    expect(new Set(WORLD_SYNC_ERROR_CODES).size).toBe(WORLD_SYNC_ERROR_CODES.length);
    expect(WORLD_SYNC_ERROR_CODES).toContain('unsupported_version');
  });

  it('规范文档逐项在册（消息表 / 错误码表）', () => {
    const doc = readFileSync(DOC_PATH, 'utf8');
    const undocumentedMessages = WORLD_SYNC_MESSAGE_TYPES.filter(
      (type) => !new RegExp(`^\\|\\s*\`${type}\`\\s*\\|`, 'm').test(doc),
    );
    expect(undocumentedMessages).toEqual([]);
    const undocumentedCodes = WORLD_SYNC_ERROR_CODES.filter(
      (code) => !new RegExp(`^\\|\\s*\`${code}\`\\s*\\|`, 'm').test(doc),
    );
    expect(undocumentedCodes).toEqual([]);
  });

  it('规范文档声明的当前版本与实现一致', () => {
    const doc = readFileSync(DOC_PATH, 'utf8');
    const current = doc.match(/当前版本：(\d+)/);
    expect(current).not.toBeNull();
    expect(current ? Number(current[1]) : -1).toBe(WORLD_SYNC_PROTOCOL_VERSION);
    const min = doc.match(/`WORLD_SYNC_MIN_PROTOCOL_VERSION` 仍是 \*\*(\d+)\*\*/);
    expect(min).not.toBeNull();
    expect(min ? Number(min[1]) : -1).toBe(WORLD_SYNC_MIN_PROTOCOL_VERSION);
  });

  it('越界 hello：回 unsupported_version 并以 1002 关闭（不静默降级）', async () => {
    const socket = new FakeSocket();
    const session = new WorldSyncSession({ socket, endpoint: ENDPOINT });
    await session.handleMessage(
      JSON.stringify({
        type: 'hello',
        protocolVersion: WORLD_SYNC_PROTOCOL_VERSION + 1,
        clientId: 'contract-client',
      }),
    );
    expect(socket.sent.length).toBe(1);
    const frame = parseFrame(socket.sent[0]);
    expect(frame.type).toBe('error');
    expect(frame.code).toBe('unsupported_version');
    expect(socket.closedWith?.code).toBe(1002);
    expect(session.registered).toBe(false);
  });

  it('区间内的 hello：注册并立刻回一份 snapshot（MIN 与 CURRENT 都认）', async () => {
    for (const version of [WORLD_SYNC_MIN_PROTOCOL_VERSION, WORLD_SYNC_PROTOCOL_VERSION]) {
      const socket = new FakeSocket();
      const session = new WorldSyncSession({ socket, endpoint: ENDPOINT });
      await session.handleMessage(
        JSON.stringify({ type: 'hello', protocolVersion: version, clientId: 'contract-client' }),
      );
      expect(session.registered).toBe(true);
      expect(socket.closedWith).toBeNull();
      expect(socket.sent.length).toBe(1);
      const frame = parseFrame(socket.sent[0]);
      expect(frame.type).toBe('snapshot');
      expect(frame.seq).toBe(WORLD_SYNC_SEQ_START);
    }
  });
});
