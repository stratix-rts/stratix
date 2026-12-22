/**
 * 单测：**dsh 第二层沙箱的 policy 接线覆盖层**（@since task_1797973256428_18 · R3）。
 *
 * 续作背景：R1（task_1797964724440_7）已把 `extraWritableDirs` 渲染成 N 对 `--add-dir <dir>`，
 *   但真机探针（task_1797969177253_1，runtime 54c2e605）同一目标路径仍 EROFS +
 *   `FS_SANDBOX_DENIED` —— dsh-headless 0.3.0-rc.4 对 `--add-dir` 有硬校验
 *   （`lib/index.js:294-297`：requested roots 必须出现在 sandbox-policy 的
 *   `additionalWritableRoots` 里，而 policy 的该字段要靠 profile 链上的接线行
 *   `inject: [headlessStartup]` + `additionalWritableRoots: !!js ctx.…` 从 startup 服务取值）。
 *   生产 `~/.dsh/profiles/{acp,headless,web}` 用户层都没有该行（父会话 grep 计数 0）⇒
 *   `--add-dir` 给出的根进不了 policy ⇒ bwrap 二层照旧只读。
 *
 * 修法（本单）：dsh 官方组合机制 `--patch <path>`（可重复、按 id 整体替换前层 config）推一层
 *   **逐字镜像** headless bundle sandbox-policy 行的覆盖层（dsh-sandbox-patch.ts），
 *   与 `--add-dir` 成对出现；不复制 DSH_HOME（会话存储分裂 ⇒ --session-id 恢复链断）、
 *   不碰 ~/.dsh 机器配置。
 *
 * 三条守卫（mission 钦定）：
 *   ① 带 extraWritableDirs ⇒ 落盘有效覆盖层（含接线行）+ argv 推 `--patch`（且成对顺序成立）；
 *   ② 不带 ⇒ **逐字不变**：不落盘、argv 与 R1 前逐字节相同；
 *   ③ 接线行内容与 dsh 版本语义对齐 —— 用真 bundle 行的**只读 fixture**逐字段断言。
 *
 * 边界：IO 只落 `os.tmpdir()` 的临时目录 —— 绝不写真实 `~/.dsh`、绝不写真检出。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDshAdapter } from '../adapters/dsh';
import {
  DSH_SANDBOX_PATCH_FILE,
  renderDshSandboxPatch,
} from '../dsh-sandbox-patch';
import type { DshModelEndpoint } from '../dsh-endpoint';
import type { SpawnOptions } from '../transport';

/** 临时根落在真正的系统 /tmp（prepare 的 statSync / ensure 的落盘都要打真盘）。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 本文件造过的临时目录（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, prefix));
  roots.push(dir);
  return dir;
}

/** 版本化 fixture：dsh-headless 0.3.0-rc.4 bundle 的 sandbox-policy 行（只读考据件）。 */
const BUNDLE_ROW_FIXTURE = path.join(
  __dirname,
  '..',
  'adapters',
  '__fixtures__',
  'task_1797973256428_18',
  'dsh-headless-0.3.0-rc.4-sandbox-policy-row.yml',
);

/**
 * 跑 prepare 并拿回 runtime 会用的那份 options（`CliAdapter.prepare` 在类型上是可选的 ——
 * dsh adapter 实现了它；断言存在再调用，避免非空断言散落）。
 */
async function prepared(
  adapter: ReturnType<typeof createDshAdapter>,
  options: SpawnOptions = {},
): Promise<SpawnOptions> {
  expect(adapter.prepare).toBeDefined();
  return (await adapter.prepare?.(options)) ?? options;
}

afterEach(() => {
  for (const dir of roots.splice(0).reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 最小合法端点（让 patch 层出现，供 --patch 层序断言用）。 */
const ENDPOINT: DshModelEndpoint = {
  provider: 'stratix-newapi',
  api: 'openai-completions',
  baseURL: 'https://newapi.example.internal/v1',
  model: 'glm-5.3-flash',
  apiKeyEnv: 'STRATIX_NEWAPI_KEY',
};

describe('① 带 extraWritableDirs ⇒ 落盘有效覆盖层 + argv 推 --patch（成对）', () => {
  test('prepare 落盘 sandbox-roots.patch.yml，内容含接线三要素', async () => {
    const dir = tempDir('dsh-sbpatch-roots-');
    const patchDir = tempDir('dsh-sbpatch-dir-');
    const adapter = createDshAdapter({ dshPatchDir: patchDir });
    await prepared(adapter, { extraWritableDirs: [dir] });

    const target = path.join(patchDir, DSH_SANDBOX_PATCH_FILE);
    expect(fs.existsSync(target)).toBe(true);
    const content = fs.readFileSync(target, 'utf8');
    // 接线三要素：行 id、startup 依赖注入、roots 从 ctx 读（不字面量进文件）。
    expect(content).toContain('- id: sandbox-policy');
    expect(content).toContain('inject: [headlessStartup]');
    expect(content).toContain('additionalWritableRoots: !!js ctx.headlessStartup.additionalWritableRoots');
    // 路径不字面量进覆盖层：roots 由 dsh 侧 startup 服务从 --add-dir 解析。
    expect(content).not.toContain(dir);
  });

  test('argv 推 `--patch <sandbox 层>`，且排在端点 / MCP 层之后、--add-dir 对与 --json 之前', async () => {
    const dir = tempDir('dsh-sbpatch-roots-');
    const patchDir = tempDir('dsh-sbpatch-dir-');
    const adapter = createDshAdapter({ dshPatchDir: patchDir, dshModelEndpoint: ENDPOINT });
    const effective = await prepared(adapter, { extraWritableDirs: [dir] });
    const args = adapter.buildArgs('回复 pong', effective);

    const sandboxPatch = path.join(patchDir, DSH_SANDBOX_PATCH_FILE);
    const endpointPatch = path.join(patchDir, 'model-endpoint.patch.yml');
    expect(args).toContain('--patch');
    expect(args.filter((arg) => arg === '--patch')).toHaveLength(2);
    // 层序：端点层在前、沙箱层在后（--patch 可重复，顺序固定）。
    expect(args.indexOf('--patch', args.indexOf(endpointPatch))).toBeGreaterThan(-1);
    expect(args.indexOf(sandboxPatch)).toBeGreaterThan(args.indexOf(endpointPatch));
    // 成对：--add-dir 对落在沙箱层之后、--json 之前（启动器旗标区，任务文本仍是最后一个位置参数）。
    const addDirIndex = args.indexOf('--add-dir');
    const jsonIndex = args.indexOf('--json');
    expect(addDirIndex).toBeGreaterThan(args.indexOf(sandboxPatch));
    expect(addDirIndex).toBeLessThan(jsonIndex);
    expect(args[addDirIndex + 1]).toBe(dir);
    // 任务文本仍收尾。
    expect(args[args.length - 1]).toBe('回复 pong');
  });

  test('路径全被过滤（非法/不存在）⇒ 不落盘不推层（空列表与不带字段同口径）', async () => {
    const patchDir = tempDir('dsh-sbpatch-dir-');
    const adapter = createDshAdapter({ dshPatchDir: patchDir });
    await prepared(adapter, { extraWritableDirs: ['relative/dir', '/proc/self'] });
    expect(fs.existsSync(path.join(patchDir, DSH_SANDBOX_PATCH_FILE))).toBe(false);
    expect(adapter.buildArgs('go', {})).not.toContain('--patch');
  });

  test('重复 spawn 幂等：文件 mtime 不变（同内容不重写）', async () => {
    const dir = tempDir('dsh-sbpatch-roots-');
    const patchDir = tempDir('dsh-sbpatch-dir-');
    const adapter = createDshAdapter({ dshPatchDir: patchDir });
    await prepared(adapter, { extraWritableDirs: [dir] });
    const target = path.join(patchDir, DSH_SANDBOX_PATCH_FILE);
    const before = fs.statSync(target).mtimeMs;
    await prepared(adapter, { extraWritableDirs: [dir] });
    expect(fs.statSync(target).mtimeMs).toBe(before);
  });
});

describe('② 不带 extraWritableDirs ⇒ env/argv 逐字不变（R1 前回归锚）', () => {
  test('argv 与基线逐字相同：无 --patch 增量、无 --add-dir、patch 层文件不落盘', async () => {
    const patchDir = tempDir('dsh-sbpatch-dir-');
    const baseline = createDshAdapter().buildArgs('回复 pong');
    const adapter = createDshAdapter({ dshPatchDir: patchDir });
    const effective = await prepared(adapter, {});
    expect(adapter.buildArgs('回复 pong', effective)).toEqual(baseline);
    expect(fs.existsSync(path.join(patchDir, DSH_SANDBOX_PATCH_FILE))).toBe(false);
  });

  test('带端点 + 不带 extraWritableDirs ⇒ argv 与 R1 前逐字相同（只有端点层）', async () => {
    const patchDir = tempDir('dsh-sbpatch-dir-');
    // 基线同参（同 patchDir / 端点）但**不跑 prepare** —— 隔离的本单增量只剩沙箱层。
    const baseline = createDshAdapter({ dshPatchDir: patchDir, dshModelEndpoint: ENDPOINT }).buildArgs('go');
    const adapter = createDshAdapter({ dshPatchDir: patchDir, dshModelEndpoint: ENDPOINT });
    const effective = await prepared(adapter, {});
    expect(adapter.buildArgs('go', effective)).toEqual(baseline);
    expect(fs.existsSync(path.join(patchDir, DSH_SANDBOX_PATCH_FILE))).toBe(false);
  });

  test('env 传递零改动：prepare 返回的 env 与输入合并后逐字相同（本修法不碰 env）', async () => {
    const dir = tempDir('dsh-sbpatch-roots-');
    const adapter = createDshAdapter({ dshPatchDir: tempDir('dsh-sbpatch-dir-') });
    const effective = await prepared(adapter, {
      env: { FOO: 'bar', DEEPSEEK_API_KEY: 'k' },
      extraWritableDirs: [dir],
    });
    expect(effective.env).toMatchObject({ FOO: 'bar', DEEPSEEK_API_KEY: 'k' });
    // 沙箱接线不经环境变量：env 里没有 DSH_HOME 覆写、没有新增变量。
    expect(effective.env?.DSH_HOME).toBeUndefined();
    expect(Object.keys(effective.env ?? {}).sort()).toEqual(['DEEPSEEK_API_KEY', 'FOO'].sort());
  });
});

describe('③ 接线行与 dsh 0.3.0-rc.4 bundle 语义对齐（真 bundle 行只读 fixture 断言）', () => {
  test('渲染产物与 bundle 的 sandbox-policy 行逐字段同构（id / inject / config 三键）', () => {
    const fixture = fs.readFileSync(BUNDLE_ROW_FIXTURE, 'utf8');
    const rendered = renderDshSandboxPatch();

    // 逐字段抽取 bundle 行（注释行除外）与渲染产物比对 —— 内容常量、语义逐字镜像。
    const meaningful = (text: string): string[] =>
      text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
    const fixtureLines = meaningful(fixture);
    const renderedLines = meaningful(rendered);

    expect(renderedLines).toEqual(fixtureLines);
  });

  test('渲染产物钉死三要素（防未来手滑改坏接线）', () => {
    const rendered = renderDshSandboxPatch();
    const lines = rendered.split('\n').map((line) => line.trim()).filter(Boolean);
    expect(lines).toContain('- id: sandbox-policy');
    expect(lines).toContain('inject: [headlessStartup]');
    expect(lines).toContain('mode: !!js process.env.DSH_PERMISSION_MODE ?? \'workspace-write\'');
    expect(lines).toContain('workspaceRoot: !!js process.cwd()');
    expect(lines).toContain('additionalWritableRoots: !!js ctx.headlessStartup.additionalWritableRoots');
  });
});
