/**
 * 文件职责：**smoke-server-pack --tarball 入参守卫**负例/正例冒烟测试（task_1797652260041_3）。
 *
 * 钉的是守卫契约（派单 SPEC：缺参假通过修复）：
 *   1. 三种坏入参 —— `--tarball` 缺参 / 解析后路径不存在 / 后缀非 `.tgz` —— 都必须
 *      **立即 exit 非零**，打印一行用法与实际收到的值，且**不进入**任何后续步骤
 *      （stdout 里不得出现「步骤1」—— 隔离安装/require/起服务都不许被触发）；
 *   2. 正例：真实存在的 `.tgz` 通过守卫进入隔离安装步骤 —— 用假 tarball 让 npm 报
 *      TAR_BAD_ARCHIVE（脚本的安装失败分支 exit 3），证明守卫不误杀合法入参。
 *
 * why 用子进程真跑而不 import：`scripts/repo-split/*.mjs` 是 ESM，jest 的
 * moduleFileExtensions 不含 mjs、ts-jest 的 transform 也不吃 .mjs（与 cli-face.test.ts
 * 同口径）—— 只能子进程跑脚本本体，断言退出码与 stderr/stdout 文案。
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'repo-split', 'smoke-server-pack.mjs');

let tmpRoot = '';

function runSmoke(extraArgs: string[], timeoutMs = 30_000) {
  return spawnSync(process.execPath, [SCRIPT, ...extraArgs], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
}

/** 守卫拒绝的公共特征：一行用法 + 一行点名 --tarball 守卫与实际收到的值。 */
function expectGuardRejection(result: ReturnType<typeof runSmoke>, reasonKeyword: string): void {
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('用法：node scripts/repo-split/smoke-server-pack.mjs --tarball');
  expect(result.stderr).toContain('--tarball 参数守卫');
  expect(result.stderr).toContain(reasonKeyword);
  // 守卫必须「立即」拒绝：任何后续步骤的 stdout 都不许出现
  expect(result.stdout).not.toContain('步骤1');
}

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task_1797652260041_3_smoke-'));
});

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('smoke-server-pack --tarball 入参守卫（负例）', () => {
  it('--tarball 完全缺参：exit 非零 + 用法与实收值 + 不进任何步骤', () => {
    const result = runSmoke([]);
    expectGuardRejection(result, '参数守卫：缺参');
    expect(result.stderr).toContain('(空)');
  });

  it('--tarball 给了旗标但没值 / 值为空串：同样按缺参拒绝', () => {
    const noValue = runSmoke(['--tarball']);
    expectGuardRejection(noValue, '参数守卫：缺参');
    const emptyValue = runSmoke(['--tarball', '']);
    expectGuardRejection(emptyValue, '参数守卫：缺参');
  });

  it('--tarball 解析后路径不存在：exit 非零 + 点名解析后的路径', () => {
    const missing = path.join(tmpRoot, 'no-such-file.tgz');
    const result = runSmoke(['--tarball', missing, '--work-dir', path.join(tmpRoot, 'wd-missing')]);
    expectGuardRejection(result, '解析后路径不存在');
    expect(result.stderr).toContain(missing);
  });

  it('--tarball 后缀非 .tgz：exit 非零 + 点名解析后的路径', () => {
    const notTgz = path.join(tmpRoot, 'pack.tar');
    fs.writeFileSync(notTgz, 'not a tgz');
    const result = runSmoke(['--tarball', notTgz, '--work-dir', path.join(tmpRoot, 'wd-notgz')]);
    expectGuardRejection(result, '后缀非 .tgz');
    expect(result.stderr).toContain(notTgz);
  });
});

describe('smoke-server-pack --tarball 入参守卫（正例）', () => {
  it('存在的 .tgz 通过守卫进入隔离安装：假包走安装失败分支（exit 3），守卫不误杀', () => {
    const fakeTgz = path.join(tmpRoot, 'fake.tgz');
    fs.writeFileSync(fakeTgz, 'not a real tarball');
    const workDir = path.join(tmpRoot, 'wd-positive');
    // npm 对坏 tarball 秒败（实测 ~0.3s TAR_BAD_ARCHIVE），120s 余量足够；jest 单例超时单独放宽
    const result = runSmoke(['--tarball', fakeTgz, '--work-dir', workDir], 120_000);
    expect(result.stderr).not.toContain('参数守卫');
    expect(result.stdout).toContain('步骤1：隔离安装');
    // 安装失败分支的退出码是 3（脚本内 install.status !== 0 ⇒ exit 3）
    expect(result.status).toBe(3);
  }, 150_000);
});
