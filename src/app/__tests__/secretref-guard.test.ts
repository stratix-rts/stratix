/**
 * 单测：**凭据红线守卫** —— 凭据**值**不许出现在四个出口（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * ============ 守卫什么（派单原文）============
 * 「凭据**值**不进 argv、不进日志、不进回执、不进事件序列化。解析服务产出值只允许流向
 *   驱动进程环境/请求头的最小通道；守卫测试要钉死这一点。」
 *
 * 四条出口逐条钉：
 *   1. **argv**（buildArgs 的产物）—— 命令行会进 `ps` / 审计日志；
 *   2. **日志输出**（runtime 的 logger 行）；
 *   3. **回执 JSON**（`accepted` 事件的 receipt）；
 *   4. **事件序列化**（整条事件流的 JSON）。
 *
 * ============ 守卫不许是空转============
 * 每条用例都额外断言「值**确实**到了唯一允许的通道（子进程环境）」——
 *   否则「值根本没解析出来」也会让这四条断言全绿（假绿）。
 *
 * ============ 覆盖的形状============
 *   - `file`：临时文件首行 = 哨兵（真读盘 ⇒ 真走生产解析路径）；
 *   - `exec`：假解析口返回哨兵（值从命令 stdout 来）；
 *   - `exec` **失败路径**：命令先吐哨兵再非 0 退出 ⇒ 错误文案与 error 事件里**也不许**有值。
 *
 * 夹具纪律：文件用临时目录；命令用 `node -e`（不碰用户凭据）。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

import {
  createCliTransport,
  createDshAdapter,
  parseDshModelEndpoint,
  type DshModelEndpoint,
  type TransportEvent,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 哨兵串 = 凭据值。任何一条出口里出现它 ⇒ 红线破了。 */
const SENTINEL = 'sk-SENTINEL-GUARD-VALUE';

/** dsh 的 NDJSON 夹具（一轮正常对话）。 */
const RUN_LINES = [
  '{"type":"session","sessionId":"session-1","cwd":"/x"}',
  '{"type":"text","text":"我看一下目录"}',
  '{"type":"final","text":"我看一下目录"}',
];

/** 临时目录（文件形状的夹具）。 */
const tempRoots: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stratix-secretref-guard-'));
  tempRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

/** 造一个端点（配置 JSON ⇒ 解析后的端点）。 */
function endpointFrom(config: Record<string, unknown>): DshModelEndpoint {
  const parsed = parseDshModelEndpoint(JSON.stringify(config));
  if (!parsed.ok) throw new Error(`端点配置不该被拒：${parsed.error}`);
  return parsed.endpoint;
}

/** 端点的最小配置（其余字段照 dsh 端点配置的必填项）。 */
function baseConfig(apiKeyEnv: unknown): Record<string, unknown> {
  return {
    provider: 'openai-gateway',
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    model: 'stub-model-1',
    apiKeyEnv,
  };
}

/** 把整条事件流 JSON 化（事件序列化出口）。 */
function serializeEvents(events: readonly TransportEvent[]): string {
  return JSON.stringify(events);
}

describe('凭据红线守卫：值只许进子进程环境，不许进 argv / 日志 / 回执 / 事件', () => {
  test('file 形状：值落在子进程环境，四条出口全干净', async () => {
    const dir = makeTempDir();
    const secretFile = path.join(dir, 'token');
    writeFileSync(secretFile, `${SENTINEL}\n`, 'utf-8');
    const patchDir = path.join(dir, 'dsh');

    const endpoint = endpointFrom(
      baseConfig({ kind: 'file', path: secretFile, targetEnv: 'STRATIX_GUARD_KEY' })
    );
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const logLines: string[] = [];
    const transport = createCliTransport(
      createDshAdapter({ dshRunner: 'local', dshModelEndpoint: endpoint, dshPatchDir: patchDir }),
      { factory: fake.factory, logger: (line) => logLines.push(line) }
    );

    const events = await collect(transport.spawn('列目录', { runId: 'run-guard-1' }));

    // —— 非空转前提：这一轮真的跑了、真的受理了 ——
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'accepted')).toBe(true);

    // —— 出口 1：argv ——
    const argv = JSON.stringify(fake.calls[0].args);
    expect(argv).not.toContain(SENTINEL);
    expect(fake.calls[0].args.join(' ')).not.toContain(SENTINEL);

    // —— 出口 2：日志输出 ——
    expect(logLines.join('\n')).not.toContain(SENTINEL);

    // —— 出口 3：回执 JSON ——
    const accepted = events.find((event) => event.type === 'accepted');
    expect(accepted).toBeDefined();
    const receipt =
      accepted !== undefined && accepted.type === 'accepted' ? accepted.receipt : undefined;
    expect(receipt).toBeDefined();
    expect(JSON.stringify(receipt)).not.toContain(SENTINEL);

    // —— 出口 4：事件序列化 ——
    expect(serializeEvents(events)).not.toContain(SENTINEL);

    // —— 唯一允许的通道：子进程环境（值**确实**在那儿 ⇒ 上面四条不是空转）——
    const env = fake.spawnOptions[0].env ?? {};
    expect(env['STRATIX_GUARD_KEY']).toBe(SENTINEL);

    // —— 覆盖层文件里也只有通道名，没有值 ——
    const patchPath = fake.calls[0].args[fake.calls[0].args.indexOf('--patch') + 1];
    const patchContent = readFileSync(patchPath, 'utf-8');
    expect(patchContent).toContain('apiKeyEnv: STRATIX_GUARD_KEY');
    expect(patchContent).not.toContain(SENTINEL);
  });

  test('exec 形状（假解析口）：值落在子进程环境，四条出口全干净', async () => {
    const dir = makeTempDir();
    const patchDir = path.join(dir, 'dsh');

    const endpoint = endpointFrom(
      baseConfig({ kind: 'exec', command: 'secret-tool', args: ['lookup'], targetEnv: 'STRATIX_GUARD_KEY' })
    );
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const logLines: string[] = [];
    const transport = createCliTransport(
      createDshAdapter({
        dshRunner: 'local',
        dshModelEndpoint: endpoint,
        dshPatchDir: patchDir,
        // 假解析口（值从命令 stdout 来；测试不真跑命令）。
        resolveSecret: async () => ({ ok: true, value: SENTINEL }),
      }),
      { factory: fake.factory, logger: (line) => logLines.push(line) }
    );

    const events = await collect(transport.spawn('列目录', { runId: 'run-guard-2' }));

    expect(JSON.stringify(fake.calls[0].args)).not.toContain(SENTINEL);
    expect(logLines.join('\n')).not.toContain(SENTINEL);
    expect(serializeEvents(events)).not.toContain(SENTINEL);
    const accepted = events.find((event) => event.type === 'accepted');
    const receipt =
      accepted !== undefined && accepted.type === 'accepted' ? accepted.receipt : undefined;
    expect(JSON.stringify(receipt)).not.toContain(SENTINEL);
    // 非空转：值确实到了唯一允许的通道。
    expect((fake.spawnOptions[0].env ?? {})['STRATIX_GUARD_KEY']).toBe(SENTINEL);
  });

  test('exec 失败路径：命令吐了值再非 0 退出 ⇒ 错误文案与 error 事件里也不许有值', async () => {
    const dir = makeTempDir();
    const patchDir = path.join(dir, 'dsh');

    const endpoint = endpointFrom(
      baseConfig({
        kind: 'exec',
        command: process.execPath,
        args: ['-e', `process.stdout.write(${JSON.stringify(SENTINEL)}); process.exit(3)`],
        targetEnv: 'STRATIX_GUARD_KEY',
      })
    );
    const fake = createFakeProcessFactory({ stdout: RUN_LINES });
    const logLines: string[] = [];
    const transport = createCliTransport(
      createDshAdapter({ dshRunner: 'local', dshModelEndpoint: endpoint, dshPatchDir: patchDir }),
      { factory: fake.factory, logger: (line) => logLines.push(line) }
    );

    const events = await collect(transport.spawn('列目录', { runId: 'run-guard-3' }));

    // 准备阶段失败 ⇒ 一条 error 事件（不许假成功）。
    expect(events.length).toBeGreaterThan(0);
    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    expect(serializeEvents(events)).not.toContain(SENTINEL);
    expect(logLines.join('\n')).not.toContain(SENTINEL);
    // 失败原因要说清楚（不是「没有原因」），但**不带值**。
    if (error !== undefined && error.type === 'error') {
      expect(error.message).toContain('凭据');
    }
    // 值没解析出来 ⇒ 子进程压根没被拉起（不许拿空凭据裸跑）。
    expect(fake.calls.length).toBe(0);
  });
});
