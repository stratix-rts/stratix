/**
 * 单测：**opencode adapter --attach 漂移修复**的守卫（@since task_1797422322017_17）。
 *
 * 背景（A-R2 task_1797401755288_30 实测）：本机 opencode 2.5.1 的 `run` 子命令没有
 *   `--attach`；attach 到 server 的实测旗标是 `--server <url>`（GLOBAL FLAGS 实读），
 *   adapter 一度拼 `--attach <url>` ⇒ attach 路径在 2.5.1 上必失败。
 *
 * 本文件钉三件事：
 *   1. fixture 钉实测：run help 样例必须与真机 2.5.1 的 help 面一致（有 --server、无 --attach）；
 *      并**追加**当前版本（2.6.4，task_1797632946535_6 采集）的真机 help 面 —— 版本换了，
 *      漂移守卫也得跟着换锚；
 *   2. buildArgs：attachUrl 场景产出实测旗标 `--server <url>`（不许回漂到 --attach）；
 *   3. 降级路径（attachUrl=null / 不给）：命令形态不含 attach/server 旗标（对上层透明不回归）。
 *
 * resume 一致性由 adapter-capability-contract.test.ts 契约钉死（resumeFlag='--session'，
 * 逐字断言在案）；本文件补 opencode 特有断言：探针 sessionId 进 argv 时前一个 token 是 --session。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  CAPABILITY_SESSION_PROBE,
  ADAPTER_CAPABILITY_DECLARATIONS,
} from '../adapters/capability-registry';
import { compatFixture, opencodeE2eFixture } from '../adapters/capability';
import { createOpencodeAdapter, OPENCODE_ADAPTER_CAPABILITY } from '../adapters/opencode';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const RUN_HELP_FIXTURE = compatFixture('opencode-2.5.1-run-help.txt');
const VERSION_FIXTURE = compatFixture('opencode-2.5.1-version.txt');
/**
 * 当前版本的真机样例（task_1797632946535_6 采集的 opencode **2.6.4**）。
 * why 要两份：2.5.1 那份钉的是「历史上修过的那次漂移」，2.6.4 那份钉「现在这台机上
 *   的真实 help 面」—— 版本换了，漂移守卫也得跟着换锚（旗标名没变，但形状与端口变了）。
 */
const CURRENT_RUN_HELP_FIXTURE = opencodeE2eFixture('opencode-2.6.4-run-help.txt');
const CURRENT_VERSION_FIXTURE = opencodeE2eFixture('opencode-2.6.4-version.txt');

/** 读仓内证据文件（不存在 ⇒ 断言处直接炸，信息比「返回空串」清楚）。 */
function readEvidence(relativePath: string): string {
  const absolute = path.join(REPO_ROOT, relativePath);
  if (!fs.existsSync(absolute)) {
    throw new Error(`证据文件不存在：${relativePath}`);
  }
  return fs.readFileSync(absolute, 'utf8');
}

describe('opencode attach 漂移修复守卫（task_1797422322017_17）', () => {
  test('fixture 钉实测：2.5.1 run help 有 --server、无 --attach，会话旗标是 --session', () => {
    const help = readEvidence(RUN_HELP_FIXTURE);
    expect(help).toContain('--server string');
    expect(help).not.toMatch(/--attach/);
    expect(help).toContain('--session, -s string');
  });

  test('历史 2.5.1 版本样例仍在仓内（那次漂移的证据不删）', () => {
    const version = readEvidence(VERSION_FIXTURE);
    expect(version.trim()).toContain('2.5.1');
  });

  test('当前版本（2.6.4）的真机样例：run help 仍有 --server、无 --attach；版本面与声明一致', () => {
    const help = readEvidence(CURRENT_RUN_HELP_FIXTURE);
    expect(help).toContain('--server string');
    expect(help).not.toMatch(/--attach/);
    expect(help).toContain('--session, -s string');
    // 2.6.4 的受管服务端口不是 2.5.x 时代的 4096（实测默认 49374，见 fixture 目录 README）。
    const version = readEvidence(CURRENT_VERSION_FIXTURE);
    expect(version.trim()).toContain(OPENCODE_ADAPTER_CAPABILITY.cliVersion);
  });

  test('buildArgs：attachUrl 场景产出实测旗标 --server <url>，不回漂到 --attach', () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: true, url: 'http://127.0.0.1:4096' }),
    });
    const args = adapter.buildArgs('你好', { attachUrl: 'http://127.0.0.1:4096' });
    const idx = args.indexOf('--server');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('http://127.0.0.1:4096');
    expect(args).not.toContain('--attach');
  });

  test('buildArgs：降级路径（attachUrl=null）不含 --server / --attach（对上层透明）', () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    });
    const args = adapter.buildArgs('你好', { attachUrl: null });
    expect(args).not.toContain('--server');
    expect(args).not.toContain('--attach');
    // 其余形态逐字不回归（run --format json + prompt）。
    expect(args).toEqual(['run', '--format', 'json', '你好']);
  });

  test('buildArgs：不给 attachUrl（undefined）同样走一次性 run 形态', () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    });
    const args = adapter.buildArgs('你好', {});
    expect(args).not.toContain('--server');
    expect(args).not.toContain('--attach');
    expect(args).toEqual(['run', '--format', 'json', '你好']);
  });

  test('prepare：探测成功 → attachUrl=serve url；探测失败 → null（降级语义零变化）', async () => {
    const okProbe = createOpencodeAdapter({
      probeServe: async () => ({ ok: true, url: 'http://127.0.0.1:4096' }),
    });
    const prepared = await okProbe.prepare?.({});
    expect(prepared?.attachUrl).toBe('http://127.0.0.1:4096');

    const failProbe = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    });
    const degraded = await failProbe.prepare?.({});
    expect(degraded?.attachUrl).toBeNull();
  });

  test('resume 一致性：探针 sessionId 进 argv，前一个 token 是 --session', () => {
    const adapter = createOpencodeAdapter({
      probeServe: async () => ({ ok: false, url: null }),
    });
    const args = adapter.buildArgs('probe', { sessionId: CAPABILITY_SESSION_PROBE });
    const idx = args.indexOf(CAPABILITY_SESSION_PROBE);
    expect(idx).toBeGreaterThan(0);
    expect(args[idx - 1]).toBe('--session');
    expect(args[idx - 1]).toBe(ADAPTER_CAPABILITY_DECLARATIONS.opencode.resumeFlag);
    expect(ADAPTER_CAPABILITY_DECLARATIONS.opencode.resume).toBe('session-id-flag');
  });
});
