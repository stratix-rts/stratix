/**
 * 文件职责：service 侧**探测记录的生产消费面**守卫（@since task_1797894913622_12）——
 *   验「探测 → 记录面（onRecord）→ 落盘 + Manifest 的 auth 观测化」这条**生产链**真的通了：
 *   ① 记录落盘：<dataDir>/agent-probes/<kind>.json 里能读到 auth 观测与逐阶段耗时 / 降级路径；
 *   ② Manifest 的 auth 字段从静态 unknown 变成**观测值**（指示面在位 ⇒ verified）；
 *   ③ 已装但**没观测到**指示面 ⇒ 保持 unknown（不许被「猜」成 verified）；
 *   ④ 落盘档案里**没有凭据值**（只有名与状态）。
 *
 * 输入：假 execFn（不真拉进程）+ 注入的存在性判定器 / 环境 / home 目录（不真碰用户家目录）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 真调外部 CLI —— 探测是慢操作且依赖本机环境，测试必须自足；
 *   2. 往用户真实数据目录写档案 —— dataDir 指向临时目录；
 *   3. 把本机登录态当夹具 —— 观测输入一律注入，结果不随测试机漂移。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { ExecOutcome } from '../../app/services/agent-detector';
import { createStore } from '../../core/store';

import { startAgentDetection } from '../service/agent-detection';

/** 唯一贯穿用例的秘密值（只在测试进程内存与临时目录里出现）。 */
const SECRET_VALUE = 'sk-supersecret-1797894913622-VALUE';

/**
 * 假 execFn：claude-code 命中（which + 版本命令），其余一律「没装」。
 * why 形状与真实探测一致：先 which 定位，再跑 <path> --version。
 */
const fakeExec = async (command: string, args: readonly string[]): Promise<ExecOutcome> => {
  if (command === 'which') {
    if (args[0] === 'claude') return { code: 0, stdout: '/usr/local/bin/claude\n', stderr: '', timedOut: false };
    return { code: 1, stdout: '', stderr: 'not found', timedOut: false };
  }
  if (command === '/usr/local/bin/claude') {
    return { code: 0, stdout: '2.1.354\n', stderr: '', timedOut: false };
  }
  return { code: 1, stdout: '', stderr: 'not found', timedOut: false };
};

/** 临时数据根（档案落在这里，不碰用户真实数据目录）。 */
function tempDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-agent-probe-'));
}

describe('service 侧探测记录生产消费面（落盘 + auth 观测化）', () => {
  it('记录落盘：auth 观测 + 逐阶段耗时 / 降级路径进档案（且不含凭据值）', async () => {
    const dataDir = tempDataDir();
    const detection = startAgentDetection(createStore(), {
      execFn: fakeExec,
      logger: () => {},
      dataDir,
      // 观测输入注入：~/.claude.json 在位 + ANTHROPIC_API_KEY 名在位（值只在内存里）。
      existsFn: (candidate) => candidate === '/home/u/.claude.json',
      env: { ANTHROPIC_API_KEY: SECRET_VALUE },
      homeDir: '/home/u',
    });
    await detection.wait();

    const file = path.join(dataDir, 'agent-probes', 'claude-code.json');
    expect(fs.existsSync(file)).toBe(true);
    const raw = fs.readFileSync(file, 'utf8');
    const persisted = JSON.parse(raw) as {
      kind: string;
      auth: { status: string; presentFiles: string[]; presentEnvVars: string[]; note: string };
      stages: { stage: string; durationMs: number; outcome: string; reason: string | null; fallback: string | null }[];
    };

    // ① auth 观测落盘：只有**名**与状态，没有值。
    expect(persisted.kind).toBe('claude-code');
    expect(persisted.auth.status).toBe('indicator-present');
    expect(persisted.auth.presentFiles).toEqual(['~/.claude.json']);
    expect(persisted.auth.presentEnvVars).toEqual(['ANTHROPIC_API_KEY']);
    expect(raw).not.toContain(SECRET_VALUE);

    // ② 逐阶段耗时 / 降级路径也落盘。
    expect(persisted.stages.map((stage) => stage.stage)).toEqual(['locate', 'version', 'auth']);
    expect(persisted.stages.every((stage) => typeof stage.durationMs === 'number')).toBe(true);

    detection.stop();
  });

  it('Manifest 的 auth 面观测化：指示面在位 ⇒ verified（值 = 观测结论）', async () => {
    const detection = startAgentDetection(createStore(), {
      execFn: fakeExec,
      logger: () => {},
      dataDir: tempDataDir(),
      existsFn: (candidate) => candidate === '/home/u/.claude.json',
      env: {},
      homeDir: '/home/u',
    });
    await detection.wait();

    const claude = detection.manifests.find((manifest) => manifest.kind === 'claude-code');
    expect(claude?.auth).toMatchObject({ status: 'verified', value: 'indicator-present' });
    expect(claude?.auth.note ?? '').toContain('存在 ≠ 凭据有效 ≠ 已登录');

    detection.stop();
  });

  it('已装但没观测到指示面 ⇒ 保持 unknown（不许被「猜」成 verified）', async () => {
    const detection = startAgentDetection(createStore(), {
      execFn: fakeExec,
      logger: () => {},
      dataDir: tempDataDir(),
      existsFn: () => false,
      env: {},
      homeDir: '/home/u',
    });
    await detection.wait();

    const claude = detection.manifests.find((manifest) => manifest.kind === 'claude-code');
    expect(claude?.auth).toMatchObject({ status: 'unknown', value: null });

    detection.stop();
  });

  it('未装 ⇒ 认证面不适用（unsupported）；静态 blocked 不被观测覆盖', async () => {
    const detection = startAgentDetection(createStore(), {
      execFn: fakeExec,
      logger: () => {},
      dataDir: tempDataDir(),
      existsFn: () => true,
      env: {},
      homeDir: '/home/u',
    });
    await detection.wait();

    const byKind = new Map(detection.manifests.map((manifest) => [manifest.kind, manifest]));
    // 没装的那家：认证面不适用（与 launchPath 的 not-installed 同口径）。
    expect(byKind.get('kimi')?.auth).toMatchObject({ status: 'unsupported', value: null });
    // minimax 的静态 blocked 是更强的实测事实（mcode exec 仍要求登录）⇒ 观测不覆盖它。
    expect(byKind.get('minimax')?.auth.status).toBe('blocked');
    expect(byKind.get('minimax')?.auth.value).toBeNull();

    detection.stop();
  });
});
