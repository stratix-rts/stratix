/**
 * 单测：**SecretRef 解析服务**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * 覆盖五块：
 *   1. **形状解析**（parse.ts）：字符串 ⇒ `env` 形状；四种 kind 的合法形状；
 *      拒绝矩阵（kind 不认识 / 字段缺失 / 类型不对 / 未知键）；**错误文案不回显取值**；
 *   2. **`env` 形状取值**：命中 / 未设置（not_found）/ 空值（empty_value）；逐字兼容（不 trim）；
 *   3. **`file` 形状取值**：临时文件**首行**（trim）；文件不存在；空文件；
 *      **相对路径的基准写死为 baseDir**（注入 baseDir 断言，不随 cwd 漂移）；
 *   4. **`exec` 形状取值**：假执行器（**不真跑命令**）—— stdout 取值 / 非 0 退出 / 超时；
 *      超时上限有界（执行器收到的 timeoutMs 必被夹在上限内）；
 *   5. **`store` 形状取值**：注册表里的后端能取值；**后端不在 ⇒ 报 capability 缺失**
 *      （不猜、不静默降级 —— 不许回落成读文件或读环境变量）。
 *
 * 夹具纪律：**不真读用户凭据** —— 文件用临时目录、命令用假执行器、后端用假 provider。
 * 另有一条**真机 exec 口径**用例（node -e）：验「超时报错不悬挂」（生产执行器那条路径）。
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

import {
  createNodeSecretExecRunner,
  createSecretStoreRegistry,
  parseSecretRef,
  resolveSecretRef,
  DEFAULT_SECRET_EXEC_TIMEOUT_MS,
  MAX_SECRET_EXEC_TIMEOUT_MS,
  SECRET_REF_KINDS,
  type SecretRefExecRequest,
  type SecretRefExecResult,
  type SecretStoreProvider,
} from '../services/secretref';

/** 哨兵串：凭据值。出现即说明「值漏到了不该去的地方」或「错误文案回显了取值」。 */
const SENTINEL = 'sk-SENTINEL-SECRET-VALUE';

/** 临时目录（文件形状的夹具）。 */
const tempRoots: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stratix-secretref-'));
  tempRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// 1. 形状解析
// ============================================================================

describe('parseSecretRef：接受矩阵', () => {
  test('字符串 ⇒ env 形状（旧形状的等价写法）', () => {
    const result = parseSecretRef('STRATIX_X');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ref).toEqual({ kind: 'env', name: 'STRATIX_X' });
  });

  test('四个 kind 都在词表里（词表钉死）', () => {
    expect(SECRET_REF_KINDS).toEqual(['env', 'file', 'exec', 'store']);
  });

  test('file 形状：path + 可选 targetEnv', () => {
    const result = parseSecretRef({ kind: 'file', path: '/run/secrets/x', targetEnv: 'STRATIX_X' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ref).toEqual({ kind: 'file', path: '/run/secrets/x', targetEnv: 'STRATIX_X' });
  });

  test('exec 形状：command + args + timeoutMs', () => {
    const result = parseSecretRef({
      kind: 'exec',
      command: 'secret-tool',
      args: ['lookup', 'service', 'x'],
      timeoutMs: 1500,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ref).toEqual({
      kind: 'exec',
      command: 'secret-tool',
      args: ['lookup', 'service', 'x'],
      timeoutMs: 1500,
    });
  });

  test('store 形状：key + 可选 provider', () => {
    const result = parseSecretRef({ kind: 'store', key: 'svc', provider: 'libsecret' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ref).toEqual({ kind: 'store', key: 'svc', provider: 'libsecret' });
  });
});

describe('parseSecretRef：拒绝矩阵（错误文案不回显取值）', () => {
  const expectRejected = (input: unknown): string => {
    const result = parseSecretRef(input);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该通过');
    expect(result.error.code).toBe('invalid_ref');
    expect(result.error.message).not.toContain(SENTINEL);
    return result.error.message;
  };

  test('kind 不认识 ⇒ 报「kind 只能是 …」', () => {
    expect(expectRejected({ kind: 'vault', key: SENTINEL })).toContain('kind');
  });

  test('file 形状缺 path ⇒ 拒', () => {
    expect(expectRejected({ kind: 'file' })).toContain('path');
  });

  test('exec 形状的 args 不是字符串数组 ⇒ 拒', () => {
    expect(expectRejected({ kind: 'exec', command: 'x', args: [1, 2] })).toContain('args');
  });

  test('exec 形状的 timeoutMs 不是正整数 ⇒ 拒', () => {
    expect(expectRejected({ kind: 'exec', command: 'x', timeoutMs: 0 })).toContain('timeoutMs');
  });

  test('未知键 ⇒ **点名那个键**（手滑把密钥写进引用对象必须在配置处被拒）', () => {
    const message = expectRejected({ kind: 'file', path: '/x', apiKey: SENTINEL });
    expect(message).toContain('apiKey');
  });

  test('targetEnv 不是环境变量名 ⇒ 拒', () => {
    expect(expectRejected({ kind: 'file', path: '/x', targetEnv: 'a-b' })).toContain('targetEnv');
  });

  test('非对象（非字符串）⇒ 拒', () => {
    expect(expectRejected(42)).toContain('SecretRef');
    expect(expectRejected(null)).toContain('SecretRef');
    expect(expectRejected(['env'])).toContain('SecretRef');
  });
});

// ============================================================================
// 2. env 形状取值
// ============================================================================

describe('resolveSecretRef：env 形状', () => {
  test('命中 ⇒ 原值（逐字兼容：不 trim）', async () => {
    const result = await resolveSecretRef(
      { kind: 'env', name: 'STRATIX_X' },
      { env: { STRATIX_X: ' padded-value ' } }
    );
    expect(result).toEqual({ ok: true, value: ' padded-value ' });
  });

  test('未设置 ⇒ not_found', async () => {
    const result = await resolveSecretRef({ kind: 'env', name: 'STRATIX_MISSING' }, { env: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
    expect(result.error.message).not.toContain(SENTINEL);
  });

  test('只有空白 ⇒ empty_value', async () => {
    const result = await resolveSecretRef({ kind: 'env', name: 'STRATIX_X' }, { env: { STRATIX_X: '   ' } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('empty_value');
  });
});

// ============================================================================
// 3. file 形状取值
// ============================================================================

describe('resolveSecretRef：file 形状', () => {
  test('读**首行**并 trim（后面的行不算数）', async () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'token');
    writeFileSync(file, `${SENTINEL}\nsecond-line\n`, 'utf-8');
    const result = await resolveSecretRef({ kind: 'file', path: file });
    expect(result).toEqual({ ok: true, value: SENTINEL });
  });

  test('首行两侧空白被 trim 掉', async () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'token');
    writeFileSync(file, `  ${SENTINEL}  \n`, 'utf-8');
    const result = await resolveSecretRef({ kind: 'file', path: file });
    expect(result).toEqual({ ok: true, value: SENTINEL });
  });

  test('文件不存在 ⇒ not_found（文案带路径，不带取值）', async () => {
    const dir = makeTempDir();
    const result = await resolveSecretRef({ kind: 'file', path: path.join(dir, 'missing') });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
    expect(result.error.message).not.toContain(SENTINEL);
  });

  test('空文件 ⇒ empty_value', async () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'empty');
    writeFileSync(file, '\n', 'utf-8');
    const result = await resolveSecretRef({ kind: 'file', path: file });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('empty_value');
  });

  test('**相对路径按 baseDir 解析**（基准写死，不随 cwd 漂移）', async () => {
    const dir = makeTempDir();
    writeFileSync(path.join(dir, 'token'), `${SENTINEL}\n`, 'utf-8');
    const result = await resolveSecretRef({ kind: 'file', path: 'token' }, { baseDir: dir });
    expect(result).toEqual({ ok: true, value: SENTINEL });
  });

  test('相对路径在别的基准目录下解析不到（证明基准真的被写死）', async () => {
    const dir = makeTempDir();
    const result = await resolveSecretRef({ kind: 'file', path: 'token' }, { baseDir: dir });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
  });
});

// ============================================================================
// 4. exec 形状取值（假执行器）
// ============================================================================

describe('resolveSecretRef：exec 形状', () => {
  /** 记下执行器收到的请求（断言「超时上限有界」「不经 shell 的参数逐个给」）。 */
  const makeExec = (
    outcome: SecretRefExecResult
  ): { run: (request: SecretRefExecRequest) => Promise<SecretRefExecResult>; calls: SecretRefExecRequest[] } => {
    const calls: SecretRefExecRequest[] = [];
    return {
      calls,
      run: async (request: SecretRefExecRequest): Promise<SecretRefExecResult> => {
        calls.push(request);
        return outcome;
      },
    };
  };

  test('stdout 取值（trim 后）', async () => {
    const exec = makeExec({ ok: true, stdout: `${SENTINEL}\n` });
    const result = await resolveSecretRef(
      { kind: 'exec', command: 'secret-tool', args: ['lookup'] },
      { execCommand: exec.run }
    );
    expect(result).toEqual({ ok: true, value: SENTINEL });
    expect(exec.calls[0].command).toBe('secret-tool');
    expect(exec.calls[0].args).toEqual(['lookup']);
  });

  test('非 0 退出 ⇒ exec_failed（**文案不带 stdout**）', async () => {
    const exec = makeExec({ ok: false, code: 'exec_failed', exitCode: 3 });
    const result = await resolveSecretRef(
      { kind: 'exec', command: 'secret-tool' },
      { execCommand: exec.run }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('exec_failed');
    expect(result.error.message).not.toContain(SENTINEL);
  });

  test('超时 ⇒ exec_timeout（不悬挂）', async () => {
    const exec = makeExec({ ok: false, code: 'exec_timeout', exitCode: null });
    const result = await resolveSecretRef(
      { kind: 'exec', command: 'secret-tool' },
      { execCommand: exec.run }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('exec_timeout');
  });

  test('命令没输出 ⇒ empty_value', async () => {
    const exec = makeExec({ ok: true, stdout: '   \n' });
    const result = await resolveSecretRef(
      { kind: 'exec', command: 'secret-tool' },
      { execCommand: exec.run }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('empty_value');
  });

  test('超时值被夹在上限内（引用写 10 分钟也不放行）', async () => {
    const exec = makeExec({ ok: true, stdout: SENTINEL });
    await resolveSecretRef(
      { kind: 'exec', command: 'secret-tool', timeoutMs: 10 * 60 * 1000 },
      { execCommand: exec.run }
    );
    expect(exec.calls[0].timeoutMs).toBe(MAX_SECRET_EXEC_TIMEOUT_MS);
  });

  test('缺省超时 = 解析服务的缺省值', async () => {
    const exec = makeExec({ ok: true, stdout: SENTINEL });
    await resolveSecretRef({ kind: 'exec', command: 'secret-tool' }, { execCommand: exec.run });
    expect(exec.calls[0].timeoutMs).toBe(DEFAULT_SECRET_EXEC_TIMEOUT_MS);
  });
});

// ============================================================================
// 5. store 形状取值（可插拔后端）
// ============================================================================

describe('resolveSecretRef：store 形状', () => {
  /** 假后端（返回值固定；不碰系统钥匙串）。 */
  const provider = (id: string, value: string): SecretStoreProvider => ({
    id,
    get: async () => ({ ok: true, value }),
  });

  test('注册表里的后端能取值', async () => {
    const registry = createSecretStoreRegistry();
    registry.register(provider('fake', SENTINEL), { default: true });
    const result = await resolveSecretRef(
      { kind: 'store', key: 'svc' },
      { storeRegistry: registry }
    );
    expect(result).toEqual({ ok: true, value: SENTINEL });
  });

  test('后端不在 ⇒ **capability 缺失**（不猜、不静默降级）', async () => {
    const registry = createSecretStoreRegistry();
    const result = await resolveSecretRef(
      { kind: 'store', key: 'svc', provider: 'libsecret' },
      { storeRegistry: registry }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('capability_unavailable');
    expect(result.error.message).toContain('capability');
    expect(result.error.message).not.toContain(SENTINEL);
  });

  test('注册表为空 ⇒ 同样报 capability 缺失（不许回落成读文件/读环境变量）', async () => {
    const registry = createSecretStoreRegistry();
    const result = await resolveSecretRef({ kind: 'store', key: 'svc' }, { storeRegistry: registry });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('capability_unavailable');
  });

  test('后端自己报的错原样透出（结构化，不吞）', async () => {
    const registry = createSecretStoreRegistry();
    registry.register(
      {
        id: 'fake',
        get: async () => ({ ok: false, error: { code: 'not_found', message: '后端里没这个键' } }),
      },
      { default: true }
    );
    const result = await resolveSecretRef({ kind: 'store', key: 'svc' }, { storeRegistry: registry });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
  });
});

// ============================================================================
// 6. 真机 exec 口径（生产执行器）：超时报错不悬挂
// ============================================================================

describe('node 执行器：真机口径（node -e，不碰用户凭据）', () => {
  const run = createNodeSecretExecRunner();

  test('正常退出 ⇒ 取到 stdout', async () => {
    const outcome = await run({
      command: process.execPath,
      args: ['-e', `process.stdout.write(${JSON.stringify(SENTINEL)})`],
      timeoutMs: 5000,
    });
    expect(outcome).toEqual({ ok: true, stdout: SENTINEL });
  });

  test('挂住的命令 ⇒ 超时报错（**不悬挂**：命令被杀掉，函数有界返回）', async () => {
    const startedAt = Date.now();
    const outcome = await run({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      timeoutMs: 300,
    });
    const elapsed = Date.now() - startedAt;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('exec_timeout');
    // 有界返回：远早于命令自己结束（30s）。
    expect(elapsed).toBeLessThan(10000);
  });

  test('命令不存在 ⇒ exec_failed（不抛异常、不带输出）', async () => {
    const outcome = await run({
      command: 'stratix-no-such-binary-xyz',
      args: [],
      timeoutMs: 5000,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('exec_failed');
  });
});
