/**
 * 文件职责：`target-repo-resolver`（目标仓解析的**共享单源**）的契约级用例。
 *
 * why 需要这份独立用例（@since task_1798751677513_7 · R3）：
 *   受理面 / 合并面 / 续 WIP 面 / 交付读面**四张脸**都从这一个模块取「这份单该落在哪本仓」，
 *   所以它的失败码是整条链的**共同底线**：
 *   「world 未登记 ⇒ 静默回退 server」这条事故形态一旦在这里漏一个分支，
 *   四个面就会各自把 world 单物化进主仓 / 并回主仓。
 *
 * 覆盖（每条 = 一个结构化失败码 / 一条正路）：
 *   - `target_repo_instance_required`：world 声明但没给承接 instance；
 *   - `target_repo_instance_unregistered`：没注册表读口 / instance 查不到 / 项目已归档；
 *   - `target_repo_checkout_unusable`：登记了但检出不可用（不存在 / 不是 git 仓）；
 *   - `target_repo_checkout_mismatch`：登记检出的**就是主仓本身**（= 静默回退 server 的形态）；
 *   - server / docs 线的既有语义逐字不变（未登记 instance 不在 server 线判死）。
 *
 * why 用**真 git 仓**而不是 mock 探针：缺省检出探针判的是「目录存在且是 git 仓」，
 *   mock 掉它 = 把「真检出到底能不能用」这件事从证据里抹掉；这里用临时真仓（真 `git init`），
 *   不可用那一档用**真目录但非 git 仓**来造。
 *
 * 断言纪律：只断言**结构化字段**（`ok` / `code` / `checkoutPath` / `targetRepo`），
 *   不断言 `reason` 文案（文案是给人看的，不是契约）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { DEFAULT_PROJECT_ID } from '../../../app/services/project-data-paths';
import {
  registeredProjectForInstance,
  resolveTargetRepoCheckout,
  resolveTargetRepoOfInstance,
  sameCheckoutPath,
  serverCheckoutPath,
  targetRepoOfInstance,
} from '../target-repo-resolver';
import type {
  TargetRepoProjectFact,
  TargetRepoRegistryReader,
} from '../target-repo-resolver';

const SERVER_ROOT = '/srv/stratix-main';
const WORLD_ROOT = '/srv/stratix-world';

function registryOf(projects: readonly TargetRepoProjectFact[]): TargetRepoRegistryReader {
  return { list: () => projects };
}

describe('target-repo-resolver · 目标仓解析的共享单源', () => {
  let tmpRoot = '';

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-target-repo-resolver-'));
    // 真 git 仓（检出可用性探针判的是「目录存在且是 git 仓」）。
    for (const dir of [path.join(tmpRoot, 'server'), path.join(tmpRoot, 'world')]) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('git', ['init', '-b', 'master', dir], { stdio: 'ignore' });
    }
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('world 线 · 四个结构化失败码', () => {
    it('没给承接 instance ⇒ target_repo_instance_required（不回退主仓）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: null,
        registry: registryOf([]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_instance_required');
      expect(result.checkoutPath).toBeNull();
    });

    it('宿主没有项目注册表读口 ⇒ target_repo_instance_unregistered（不回退主仓）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: null,
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_instance_unregistered');
      expect(result.checkoutPath).toBeNull();
    });

    it('承接 instance 在注册表里查不到 ⇒ target_repo_instance_unregistered', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_instance_unregistered');
      expect(result.projectId).toBeNull();
    });

    it('承接项目已归档 ⇒ target_repo_instance_unregistered（不用归档检出）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: path.join(tmpRoot, 'world'), status: 'archived' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_instance_unregistered');
    });

    it('登记检出不存在的目录 ⇒ target_repo_checkout_unusable', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: path.join(tmpRoot, 'no-such-checkout'), status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_checkout_unusable');
    });

    it('登记检出是**普通目录**（不是 git 仓）⇒ target_repo_checkout_unusable', () => {
      const plain = path.join(tmpRoot, 'plain-dir');
      fs.mkdirSync(plain, { recursive: true });
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: plain, status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_checkout_unusable');
    });

    it('登记检出的**就是主仓本身** ⇒ target_repo_checkout_mismatch（静默回退 server 的形态）', () => {
      // 主仓用**真 git 仓**：检出可用性先判、类型不匹配后判 —— 主仓不可用时先落
      //   `target_repo_checkout_unusable`（判「拿到的检出根本不能用」更贴事实）。
      const serverRoot = path.join(tmpRoot, 'server');
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: serverRoot, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: serverRoot, status: 'active' },
        ]),
        serverRoot,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_checkout_mismatch');
    });
  });

  describe('world 线 · 正路', () => {
    it('承接 instance 登记到**另一份真 git 仓** ⇒ 解析出那份检出（不落主仓）', () => {
      const worldRoot = path.join(tmpRoot, 'world');
      const result = resolveTargetRepoCheckout({
        targetRepo: 'world',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: worldRoot, status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      expect(result.targetRepo).toBe('world');
      expect(result.projectId).toBe('wsp_world');
      expect(result.checkoutPath).toBe(worldRoot);
      expect(result.instanceId).toBe('wsp_world');
    });
  });

  describe('server / docs 线 · 既有语义逐字不变', () => {
    it('server + 未登记的 instance ⇒ 照主仓走（不在 server 线判死）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'server',
        instanceId: 'wsp_never_registered',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      expect(result.targetRepo).toBe('server');
      expect(result.checkoutPath).toBe(SERVER_ROOT);
    });

    it('server + instance 登记到**另一份检出** ⇒ target_repo_checkout_mismatch（声明与承接副本矛盾）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'server',
        instanceId: 'wsp_world',
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: path.join(tmpRoot, 'world'), status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.code).toBe('target_repo_checkout_mismatch');
    });

    it('docs 线与 server 线同一款口径（物化根 = 主仓）', () => {
      const result = resolveTargetRepoCheckout({
        targetRepo: 'docs',
        instanceId: null,
        registry: registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
        ]),
        serverRoot: SERVER_ROOT,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      expect(result.targetRepo).toBe('docs');
      expect(result.checkoutPath).toBe(SERVER_ROOT);
    });
  });

  describe('按承接 instance 反推目标仓（合并面 / 续 WIP 面的读口）', () => {
    it('命中默认项目 ⇒ server', () => {
      const resolved = resolveTargetRepoOfInstance(
        registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
        ]),
        'wsp_sandbox',
        SERVER_ROOT,
      );
      expect(resolved.targetRepo).toBe('server');
      expect(resolved.checkoutPath).toBe(SERVER_ROOT);
      expect(resolved.projectId).toBe(DEFAULT_PROJECT_ID);
    });

    it('命中另一个项目 ⇒ world（检出 = 那本仓）', () => {
      const worldRoot = path.join(tmpRoot, 'world');
      const resolved = resolveTargetRepoOfInstance(
        registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: worldRoot, status: 'active' },
        ]),
        'wsp_world',
        SERVER_ROOT,
      );
      expect(resolved.targetRepo).toBe('world');
      expect(resolved.checkoutPath).toBe(worldRoot);
    });

    it('world 的登记检出**就是主仓** ⇒ 判不了（targetRepo=null，不许当正常 world 放行）', () => {
      const resolved = resolveTargetRepoOfInstance(
        registryOf([
          { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
          { projectId: 'wsp_world', checkoutPath: SERVER_ROOT, status: 'active' },
        ]),
        'wsp_world',
        SERVER_ROOT,
      );
      expect(resolved.targetRepo).toBeNull();
      expect(resolved.checkoutPath).toBeNull();
    });

    it('查不到 / 没给 instance ⇒ 判不了（targetRepo=null）', () => {
      expect(targetRepoOfInstance(registryOf([]), 'wsp_world')).toBeNull();
      expect(targetRepoOfInstance(registryOf([]), null)).toBeNull();
      expect(targetRepoOfInstance(null, 'wsp_world')).toBeNull();
    });
  });

  describe('旧别名口径（写口显式映射，不做前缀通配）', () => {
    it('wsp_sandbox / wsp_demo ⇒ 显式映射到 stratix', () => {
      const registry = registryOf([
        { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
      ]);
      expect(registeredProjectForInstance(registry, 'wsp_sandbox')?.projectId).toBe(DEFAULT_PROJECT_ID);
      expect(registeredProjectForInstance(registry, 'wsp_demo')?.projectId).toBe(DEFAULT_PROJECT_ID);
    });

    it('未登记的 wsp_* 名前缀**不许**通配到 stratix（那正是 world 单落进主仓的形态）', () => {
      const registry = registryOf([
        { projectId: DEFAULT_PROJECT_ID, checkoutPath: SERVER_ROOT, status: 'active' },
      ]);
      expect(registeredProjectForInstance(registry, 'wsp_world_42')).toBeNull();
      expect(registeredProjectForInstance(registry, 'wsp_sandbox_extra')).toBeNull();
    });
  });

  describe('同一份检出判定（派单面 / 合并面 / 续 WIP 面共用的那把尺）', () => {
    it('尾斜杠与相对路径归一到同一份', () => {
      expect(sameCheckoutPath('/srv/stratix-main', '/srv/stratix-main/')).toBe(true);
      expect(sameCheckoutPath('/srv/stratix-main', '/srv/./stratix-main')).toBe(true);
      expect(sameCheckoutPath('/srv/stratix-main', '/srv/stratix-world')).toBe(false);
    });

    it('空 / null 一律判否（判不出 ≠ 同一份）', () => {
      expect(sameCheckoutPath(null, '/srv/stratix-main')).toBe(false);
      expect(sameCheckoutPath('/srv/stratix-main', null)).toBe(false);
      expect(sameCheckoutPath('', '')).toBe(false);
    });
  });

  describe('主仓根读口', () => {
    it('显式 serverRoot 优先于注册表里的 stratix 条目', () => {
      expect(serverCheckoutPath(registryOf([
        { projectId: DEFAULT_PROJECT_ID, checkoutPath: '/registry/stratix', status: 'active' },
      ]), '/explicit/stratix')).toBe('/explicit/stratix');
    });

    it('都没有 ⇒ null（判不了，不猜）', () => {
      expect(serverCheckoutPath(null)).toBeNull();
      expect(serverCheckoutPath(registryOf([]))).toBeNull();
    });
  });
});
